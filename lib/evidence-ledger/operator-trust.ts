/**
 * ED25519 OPERATOR TRUST STORE AND AUTHORIZATION VERIFIER FOUNDATION
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P3-R1
 *
 * Scoped, public-key-only Ed25519 verification foundation for Evidence Bridge
 * operator authorization artifacts. Verifies digital signatures over canonical
 * payload bytes, validates schema structure, bounds claims, and enforces
 * deterministic temporal validity against an independently configured trust store.
 *
 * ARCHITECTURAL & SAFETY INVARIANTS:
 * 1. ZERO EFFECTFUL OPERATIONS: Contains zero child_process executions, zero
 *    live Docker calls, zero SQL queries, and zero network calls.
 * 2. PUBLIC-KEY ONLY TRUST STORE: Holds and recognizes only public Ed25519 keys.
 *    Rejects private or secret KeyObjects. Rejects inline attacker-supplied keys.
 *    Preserves key-to-operator identity bindings. Never fetches remote keys.
 * 3. STRICT CRYPTOGRAPHIC VERIFICATION: Verifies Ed25519 signatures over exact
 *    canonical UTF-8 payload bytes using Node.js crypto.verify. Rejects malformed,
 *    truncated, or non-hex signatures.
 * 4. SIGNED JSON INTEGRITY: Detects and rejects ambiguous duplicate JSON property
 *    names and conflicting security claims within signed payload bytes.
 * 5. OPERATION-BOUND CONTEXT VERIFICATION: Explicitly separates pure cryptographic
 *    verification from operation-bound verification. Operation-bound verification
 *    strictly mandates external criteria (daemon, session, run, operator, operation).
 * 6. OPERATION-AWARE TEMPORAL VALIDATION: Differentiates provisioning operations
 *    (CREATE_VOLUME, RUN_CONTAINER) which expire at provisioningExpiresAt from
 *    teardown/cleanup operations which are permitted during cleanupGracePeriodExpiresAt.
 * 7. CLOCK FAIL-CLOSED SAFETY: Injected clock boundary is evaluated safely. Invalid
 *    dates, non-Date returns, or thrown exceptions fail closed without unhandled errors.
 * 8. NO EXECUTION AUTHORITY CONFERRED: Successful verification certifies only that
 *    cryptographic and claim constraints passed. Emits `executionAuthorityGranted: false`.
 *    Replay protection is explicitly deferred to durable storage in P4.
 * 9. SAFE DIAGNOSTICS & FAIL-CLOSED: Failures produce typed failure codes and stable,
 *    fixed explanatory diagnostics. Zero untrusted tokens, raw credentials, or
 *    crypto exceptions are exposed.
 * 10. STRICT TYPE DISCIPLINE: Zero type assertions (as any, as unknown as, as never),
 *     compiler directives (@ts-ignore, @ts-expect-error), or linter suppressions.
 */

import crypto from "node:crypto";
import {
  AUTHORIZATION_SCHEMA_VERSION,
  AUTHORIZED_OPERATION_TYPES,
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  authorizationSessionGrantPayloadSchema,
  signedAuthorizationSessionGrantSchema,
  type AuthorizationSessionGrantPayload,
  type AuthorizedOperationType,
  type SignedAuthorizationSessionGrant,
} from "./contracts/evidence-ledger-primitives";

export const OPERATOR_TRUST_CONTRACT_VERSION = "P3-I2-C2-I2-P3" as const;

export {
  AUTHORIZATION_SCHEMA_VERSION,
  AUTHORIZED_OPERATION_TYPES,
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  type AuthorizationSessionGrantPayload,
  type AuthorizedOperationType,
  type SignedAuthorizationSessionGrant,
};

export const DEFAULT_MAX_CLOCK_SKEW_MS = 30000; // 30 seconds
export const DEFAULT_MAX_PROVISIONING_TTL_MS = 600000; // 10 minutes
export const DEFAULT_MAX_SESSION_TTL_MS = 1500000; // 25 minutes

export const HARD_CEILING_CLOCK_SKEW_MS = 30000;
export const HARD_CEILING_PROVISIONING_TTL_MS = 600000;
export const HARD_CEILING_SESSION_TTL_MS = 1500000;

export const PROVISIONING_OPERATIONS = [
  "CREATE_VOLUME",
  "RUN_CONTAINER",
] as const satisfies readonly AuthorizedOperationType[];

export const CLEANUP_OPERATIONS = [
  "STOP_CONTAINER",
  "REMOVE_CONTAINER",
  "REMOVE_VOLUME",
  "PURGE_SECRETS",
] as const satisfies readonly AuthorizedOperationType[];

/**
 * Custom error class for trust store management and key configuration.
 */
export class OperatorTrustError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`[${code}] ${message}`);
    this.name = "OperatorTrustError";
    this.code = code;
  }
}

/**
 * Entry for configuring trusted public verification keys in the trust store.
 */
export interface OperatorTrustStoreEntry {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly operatorIdentity?: string | undefined;
  readonly comment?: string | undefined;
}

/**
 * Immutable registered key record stored in the trust store.
 */
export interface TrustedOperatorKeyRecord {
  readonly keyId: string;
  readonly keyObject: crypto.KeyObject;
  readonly operatorIdentity?: string | undefined;
  readonly comment?: string | undefined;
}

/**
 * Interface for resolving trusted public keys and associated operator identities.
 */
export interface OperatorTrustStore {
  getPublicKey(
    keyId: string
  ): Promise<crypto.KeyObject | string | undefined> | crypto.KeyObject | string | undefined;
  getKeyRecord?(
    keyId: string
  ): Promise<TrustedOperatorKeyRecord | undefined> | TrustedOperatorKeyRecord | undefined;
}

/**
 * In-memory operator trust store containing independently configured public Ed25519 keys.
 * Preserves key-to-operator identity bindings, strictly prohibits private key material,
 * and rejects duplicate conflicting key records.
 */
export class InMemoryOperatorTrustStore implements OperatorTrustStore {
  private readonly _records = new Map<string, TrustedOperatorKeyRecord>();

  constructor(entries?: readonly OperatorTrustStoreEntry[]) {
    if (entries) {
      for (const entry of entries) {
        this.addKey(entry);
      }
    }
  }

  addKey(entry: OperatorTrustStoreEntry): void {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new OperatorTrustError(
        "INVALID_TRUST_STORE_ENTRY",
        "Trust store entry must be a non-null object"
      );
    }
    if (
      typeof entry.keyId !== "string" ||
      !/^[a-zA-Z0-9_-]{8,128}$/.test(entry.keyId)
    ) {
      throw new OperatorTrustError(
        "INVALID_KEY_ID",
        "keyId must be 8-128 alphanumeric characters (hyphens and underscores permitted)"
      );
    }
    if (
      typeof entry.publicKeyPem !== "string" ||
      entry.publicKeyPem.trim().length === 0
    ) {
      throw new OperatorTrustError(
        "MISSING_PUBLIC_KEY",
        "publicKeyPem must be a non-empty string"
      );
    }

    if (entry.publicKeyPem.includes("PRIVATE KEY")) {
      throw new OperatorTrustError(
        "PRIVATE_KEY_PROHIBITED",
        "Configured key material contains a private key; private keys are strictly prohibited in the trust store"
      );
    }

    let keyObject: crypto.KeyObject;
    try {
      keyObject = crypto.createPublicKey(entry.publicKeyPem);
    } catch {
      throw new OperatorTrustError(
        "MALFORMED_PUBLIC_KEY",
        "Public key PEM material failed to parse as valid cryptographic key"
      );
    }

    if (keyObject.type !== "public") {
      throw new OperatorTrustError(
        "PRIVATE_KEY_PROHIBITED",
        "Configured key is not a public key; private keys are strictly prohibited in the trust store"
      );
    }

    if (keyObject.asymmetricKeyType !== "ed25519") {
      throw new OperatorTrustError(
        "UNSUPPORTED_KEY_ALGORITHM",
        "Public key must use the ed25519 asymmetric algorithm"
      );
    }

    if (
      entry.operatorIdentity !== undefined &&
      (typeof entry.operatorIdentity !== "string" ||
        !/^[a-zA-Z0-9_.:@-]{3,128}$/.test(entry.operatorIdentity))
    ) {
      throw new OperatorTrustError(
        "INVALID_OPERATOR_IDENTITY",
        "operatorIdentity format invalid: must be 3-128 characters matching canonical charset"
      );
    }

    const existing = this._records.get(entry.keyId);
    if (existing !== undefined) {
      const existingDer = existing.keyObject.export({ type: "spki", format: "der" });
      const newDer = keyObject.export({ type: "spki", format: "der" });
      if (!existingDer.equals(newDer)) {
        throw new OperatorTrustError(
          "DUPLICATE_KEY_CONFLICT",
          `Conflicting public key already registered for keyId '${entry.keyId}'`
        );
      }
      if (existing.operatorIdentity !== entry.operatorIdentity) {
        throw new OperatorTrustError(
          "DUPLICATE_KEY_CONFLICT",
          `Conflicting operatorIdentity binding already registered for keyId '${entry.keyId}'`
        );
      }
      return;
    }

    this._records.set(
      entry.keyId,
      Object.freeze({
        keyId: entry.keyId,
        keyObject,
        operatorIdentity: entry.operatorIdentity,
        comment: entry.comment,
      })
    );
  }

  registerKey(entry: OperatorTrustStoreEntry): void {
    this.addKey(entry);
  }

  getPublicKey(keyId: string): crypto.KeyObject | undefined {
    if (typeof keyId !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/.test(keyId)) {
      return undefined;
    }
    return this._records.get(keyId)?.keyObject;
  }

  getKeyRecord(keyId: string): TrustedOperatorKeyRecord | undefined {
    if (typeof keyId !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/.test(keyId)) {
      return undefined;
    }
    return this._records.get(keyId);
  }

  hasKey(keyId: string): boolean {
    if (typeof keyId !== "string") {
      return false;
    }
    return this._records.has(keyId);
  }

  get size(): number {
    return this._records.size;
  }
}

/**
 * Scans a JSON string for duplicate property names within any JSON object context.
 *
 * GUARANTEE CLARIFICATION (P3-R1-S06 / P3-R2):
 * Duplicate property rejection detects and prevents duplicate key overwrite attacks
 * where parsers silently accept the first or last duplicate property value.
 *
 * NOTE: Duplicate property rejection does NOT establish complete canonical JSON serialization
 * (such as RFC 8785 JSON Canonicalization Scheme / JCS). It does not enforce key sorting,
 * whitespace removal, number formatting, or UTF-8 NFC normalization.
 *
 * In Evidence Bridge, digital signature verification is evaluated strictly over the exact,
 * verbatim UTF-8 payloadJson byte sequence signed by the operator, without in-memory
 * re-serialization or normalization.
 *
 * If complete canonical JSON serialization is required by higher-level protocols,
 * it remains a future contract dependency for Phase 4.
 *
 * Returns the first duplicated property name detected, or null if all property names are unique.
 */
export function detectDuplicateJsonKeys(jsonString: string): string | null {
  const len = jsonString.length;
  let i = 0;
  const objectStack: Set<string>[] = [];

  function skipWhitespace(): void {
    while (i < len) {
      const c = jsonString.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) {
        i++;
      } else {
        break;
      }
    }
  }

  function readString(): string | null {
    if (jsonString[i] !== '"') return null;
    i++;
    let result = "";
    while (i < len) {
      const ch = jsonString[i];
      if (ch === '"') {
        i++;
        return result;
      }
      if (ch === "\\") {
        i++;
        if (i >= len) return null;
        const esc = jsonString[i];
        if (esc === '"' || esc === "\\" || esc === "/") {
          result += esc;
        } else if (esc === "b") {
          result += "\b";
        } else if (esc === "f") {
          result += "\f";
        } else if (esc === "n") {
          result += "\n";
        } else if (esc === "r") {
          result += "\r";
        } else if (esc === "t") {
          result += "\t";
        } else if (esc === "u") {
          const hex = jsonString.slice(i + 1, i + 5);
          if (hex.length === 4 && /^[0-9a-fA-F]{4}$/.test(hex)) {
            result += String.fromCharCode(parseInt(hex, 16));
            i += 4;
          } else {
            result += "u" + hex;
          }
        } else {
          result += esc;
        }
        i++;
      } else {
        result += ch;
        i++;
      }
    }
    return null;
  }

  while (i < len) {
    skipWhitespace();
    if (i >= len) break;
    const ch = jsonString[i];

    if (ch === "{") {
      objectStack.push(new Set<string>());
      i++;
      continue;
    }

    if (ch === "}") {
      objectStack.pop();
      i++;
      continue;
    }

    if (ch === "[") {
      i++;
      continue;
    }

    if (ch === "]") {
      i++;
      continue;
    }

    if (ch === '"') {
      const strVal = readString();
      if (strVal === null) {
        return null; // Malformed JSON, let JSON.parse report it
      }
      skipWhitespace();
      if (i < len && jsonString[i] === ":") {
        i++; // skip ':'
        const currentObj = objectStack[objectStack.length - 1];
        if (currentObj !== undefined) {
          if (currentObj.has(strVal)) {
            return strVal;
          }
          currentObj.add(strVal);
        }
      }
      continue;
    }

    i++;
  }

  return null;
}

/**
 * Failure diagnostic codes for operator authorization verification.
 */
export type OperatorAuthorizationFailureCode =
  | "INVALID_OPTIONS"
  | "MISSING_BINDING_CRITERIA"
  | "MALFORMED_ENVELOPE"
  | "UNKNOWN_SIGNING_KEY"
  | "TRUST_STORE_ERROR"
  | "MALFORMED_PUBLIC_KEY"
  | "INVALID_KEY_TYPE"
  | "UNSUPPORTED_KEY_ALGORITHM"
  | "SIGNER_OPERATOR_MISMATCH"
  | "MISSING_SIGNER_OPERATOR_BINDING"
  | "MALFORMED_KEY_RECORD"
  | "KEY_ID_MISMATCH"
  | "MALFORMED_SIGNATURE"
  | "SIGNATURE_VERIFICATION_FAILED"
  | "MALFORMED_PAYLOAD"
  | "DUPLICATE_JSON_KEYS"
  | "INVALID_PAYLOAD_STRUCTURE"
  | "UNSUPPORTED_SCHEMA_VERSION"
  | "TARGET_DAEMON_MISMATCH"
  | "TARGET_CONTEXT_MISMATCH"
  | "TARGET_ENDPOINT_MISMATCH"
  | "SESSION_BINDING_MISMATCH"
  | "RUN_ID_MISMATCH"
  | "OPERATOR_IDENTITY_MISMATCH"
  | "OPERATION_SCOPE_EXCEEDED"
  | "UNKNOWN_OPERATION_TYPE"
  | "INVALID_TIMESTAMP"
  | "INVALID_CLOCK_BOUNDARY"
  | "CHRONOLOGY_VIOLATION"
  | "TTL_CEILING_EXCEEDED"
  | "NOT_YET_VALID"
  | "EXPIRED_AUTHORIZATION"
  | "PROVISIONING_WINDOW_EXPIRED"
  | "CLEANUP_WINDOW_EXPIRED";

/**
 * Discriminated result of operator authorization verification.
 */
export type OperatorAuthorizationVerificationResult =
  | {
      readonly status: "VERIFICATION_SUCCESSFUL";
      readonly verifiedClaims: Readonly<AuthorizationSessionGrantPayload>;
      readonly keyId: string;
      readonly verifiedAt: string;
      readonly isProvisioningActive: boolean;
      readonly isCleanupGracePeriodActive: boolean;
      readonly replayState: "REPLAY_PROTECTION_DEFERRED_TO_P4";
      readonly executionAuthorityGranted: false;
    }
  | {
      readonly status: "VERIFICATION_FAILED";
      readonly code: OperatorAuthorizationFailureCode;
      readonly detail: string;
      readonly keyId?: string | undefined;
      readonly executionAuthorityGranted: false;
    };

/**
 * Options for pure cryptographic verification of an operator authorization grant.
 */
export interface VerifyOperatorAuthorizationOptions {
  readonly grant: unknown;
  readonly trustStore: OperatorTrustStore;
  readonly expectedDaemonServerId?: string | undefined;
  readonly expectedSessionId?: string | undefined;
  readonly expectedRunId?: string | undefined;
  readonly expectedOperatorIdentity?: string | undefined;
  readonly requiredOperation?: AuthorizedOperationType | string | undefined;
  readonly clockSkewToleranceMs?: number | undefined;
  readonly getNow?: (() => unknown) | undefined;
}

/**
 * Options for operation-bound verification requiring complete operational binding context.
 */
export interface VerifyOperationBoundAuthorizationOptions {
  readonly grant: unknown;
  readonly trustStore: OperatorTrustStore;
  readonly expectedDaemonServerId: string;
  readonly expectedSessionId: string;
  readonly expectedRunId: string;
  readonly expectedOperatorIdentity: string;
  readonly requiredOperation: AuthorizedOperationType | string;
  readonly clockSkewToleranceMs?: number | undefined;
  readonly getNow?: (() => unknown) | undefined;
}

/**
 * Type-safe clock evaluator that catches errors, non-Date returns, and NaN dates.
 */
function safelyEvaluateClock(
  getNow?: (() => unknown) | undefined
): { success: true; date: Date } | { success: false } {
  try {
    const raw = getNow ? getNow() : new Date();
    if (!(raw instanceof Date)) {
      return { success: false };
    }
    if (Number.isNaN(raw.getTime())) {
      return { success: false };
    }
    return { success: true, date: raw };
  } catch {
    return { success: false };
  }
}

/**
 * Runtime options validator enforcing exact shape without excess properties or type assertions.
 */
function isValidVerifyOptions(
  val: unknown
): val is VerifyOperatorAuthorizationOptions {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    return false;
  }
  const allowedKeys = new Set([
    "grant",
    "trustStore",
    "expectedDaemonServerId",
    "expectedSessionId",
    "expectedRunId",
    "expectedOperatorIdentity",
    "requiredOperation",
    "clockSkewToleranceMs",
    "getNow",
  ]);
  for (const key of Object.keys(val)) {
    if (!allowedKeys.has(key)) {
      return false;
    }
  }
  if (!("grant" in val) || !("trustStore" in val)) {
    return false;
  }
  const trustStore = val.trustStore;
  if (
    trustStore === null ||
    typeof trustStore !== "object" ||
    Array.isArray(trustStore)
  ) {
    return false;
  }
  if (
    !("getPublicKey" in trustStore) ||
    typeof trustStore.getPublicKey !== "function"
  ) {
    return false;
  }
  if (
    "expectedDaemonServerId" in val &&
    val.expectedDaemonServerId !== undefined &&
    typeof val.expectedDaemonServerId !== "string"
  ) {
    return false;
  }
  if (
    "expectedSessionId" in val &&
    val.expectedSessionId !== undefined &&
    typeof val.expectedSessionId !== "string"
  ) {
    return false;
  }
  if (
    "expectedRunId" in val &&
    val.expectedRunId !== undefined &&
    typeof val.expectedRunId !== "string"
  ) {
    return false;
  }
  if (
    "expectedOperatorIdentity" in val &&
    val.expectedOperatorIdentity !== undefined &&
    typeof val.expectedOperatorIdentity !== "string"
  ) {
    return false;
  }
  if (
    "requiredOperation" in val &&
    val.requiredOperation !== undefined &&
    typeof val.requiredOperation !== "string"
  ) {
    return false;
  }
  if (
    "clockSkewToleranceMs" in val &&
    val.clockSkewToleranceMs !== undefined
  ) {
    if (
      typeof val.clockSkewToleranceMs !== "number" ||
      !Number.isFinite(val.clockSkewToleranceMs) ||
      val.clockSkewToleranceMs < 0 ||
      val.clockSkewToleranceMs > HARD_CEILING_CLOCK_SKEW_MS
    ) {
      return false;
    }
  }
  if (
    "getNow" in val &&
    val.getNow !== undefined &&
    typeof val.getNow !== "function"
  ) {
    return false;
  }
  return true;
}

function isAuthorizedOperationType(op: string): op is AuthorizedOperationType {
  return (
    op === "CREATE_VOLUME" ||
    op === "RUN_CONTAINER" ||
    op === "STOP_CONTAINER" ||
    op === "REMOVE_CONTAINER" ||
    op === "REMOVE_VOLUME" ||
    op === "PURGE_SECRETS"
  );
}

function isProvisioningOperation(op: AuthorizedOperationType): boolean {
  return op === "CREATE_VOLUME" || op === "RUN_CONTAINER";
}

function isCleanupOperation(op: AuthorizedOperationType): boolean {
  return (
    op === "STOP_CONTAINER" ||
    op === "REMOVE_CONTAINER" ||
    op === "REMOVE_VOLUME" ||
    op === "PURGE_SECRETS"
  );
}

function isRecordObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

/**
 * Pure cryptographic verification function for operator authorization grants.
 *
 * Enforces Ed25519 signature verification over exact verbatim payloadJson UTF-8 bytes
 * as signed by the operator (without in-memory re-serialization or normalization),
 * validates schema conformance, detects duplicate JSON property names,
 * verifies signer identity compatibility, checks temporal freshness, and
 * produces a strictly typed, fail-closed result.
 */
export async function verifyOperatorAuthorizationGrant(
  options: VerifyOperatorAuthorizationOptions
): Promise<OperatorAuthorizationVerificationResult> {
  // 1. Strict runtime options validation
  if (!isValidVerifyOptions(options)) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "INVALID_OPTIONS",
      detail: "Invalid verification options: unknown fields or malformed structure",
      executionAuthorityGranted: false,
    });
  }

  // 2. Parse and validate signed grant envelope
  const envelopeParse = signedAuthorizationSessionGrantSchema.safeParse(
    options.grant
  );
  if (!envelopeParse.success) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MALFORMED_ENVELOPE",
      detail: "Signed authorization envelope failed schema validation",
      executionAuthorityGranted: false,
    });
  }
  const grant = envelopeParse.data;

  // 3. Resolve public key from injected trust store
  let rawKey: crypto.KeyObject | string | undefined;
  let keyRecord: TrustedOperatorKeyRecord | undefined;
  try {
    if (typeof options.trustStore.getKeyRecord === "function") {
      keyRecord = await options.trustStore.getKeyRecord(grant.keyId);
    }
    rawKey = keyRecord ? keyRecord.keyObject : await options.trustStore.getPublicKey(grant.keyId);
  } catch {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "TRUST_STORE_ERROR",
      detail: "Trust store threw error during public key resolution",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (!rawKey) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "UNKNOWN_SIGNING_KEY",
      detail: "Signing key identifier is not recognized by trust store",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  let publicKeyObject: crypto.KeyObject;
  try {
    if (typeof rawKey === "string") {
      publicKeyObject = crypto.createPublicKey(rawKey);
    } else if (rawKey instanceof crypto.KeyObject) {
      publicKeyObject = rawKey;
    } else {
      return Object.freeze({
        status: "VERIFICATION_FAILED",
        code: "MALFORMED_PUBLIC_KEY",
        detail: "Trust store returned an unsupported key object shape",
        keyId: grant.keyId,
        executionAuthorityGranted: false,
      });
    }
  } catch {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MALFORMED_PUBLIC_KEY",
      detail: "Trust store public key failed to parse as valid cryptographic key",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (publicKeyObject.type !== "public") {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "INVALID_KEY_TYPE",
      detail: "Trust store resolved key is not a public key",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (publicKeyObject.asymmetricKeyType !== "ed25519") {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "UNSUPPORTED_KEY_ALGORITHM",
      detail: "Trust store public key algorithm is not ed25519",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // 4. Ed25519 cryptographic signature verification over EXACT verbatim payload UTF-8 bytes
  const payloadBytes = Buffer.from(grant.payloadJson, "utf8");
  const signatureBytes = Buffer.from(grant.signatureHex, "hex");

  if (signatureBytes.length !== 64) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MALFORMED_SIGNATURE",
      detail: "Signature bytes length does not equal required 64 bytes for Ed25519",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  let isSignatureValid: boolean;
  try {
    isSignatureValid = crypto.verify(
      null,
      payloadBytes,
      publicKeyObject,
      signatureBytes
    );
  } catch {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MALFORMED_SIGNATURE",
      detail: "Cryptographic signature verification threw error on input bytes",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (!isSignatureValid) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "SIGNATURE_VERIFICATION_FAILED",
      detail: "Cryptographic signature verification failed for payload bytes",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // 5. Detect duplicate property names in signed payloadJson
  const duplicateKey = detectDuplicateJsonKeys(grant.payloadJson);
  if (duplicateKey !== null) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "DUPLICATE_JSON_KEYS",
      detail: "Signed payload contains duplicate JSON property names",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // 6. Parse JSON payload and validate runtime schema
  let rawPayload: unknown;
  try {
    rawPayload = JSON.parse(grant.payloadJson);
  } catch {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MALFORMED_PAYLOAD",
      detail: "Signed payloadJson is not valid JSON",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  const payloadParse = authorizationSessionGrantPayloadSchema.safeParse(rawPayload);
  if (!payloadParse.success) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "INVALID_PAYLOAD_STRUCTURE",
      detail: "Signed payload failed schema validation",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }
  const payload = payloadParse.data;

  if (payload.schemaVersion !== AUTHORIZATION_SCHEMA_VERSION) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "UNSUPPORTED_SCHEMA_VERSION",
      detail: "Unsupported authorization schema version",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // 7. Signer Identity Binding: enforce key-to-operator association if configured in store
  if (keyRecord && keyRecord.operatorIdentity !== undefined) {
    if (payload.operatorIdentity !== keyRecord.operatorIdentity) {
      return Object.freeze({
        status: "VERIFICATION_FAILED",
        code: "OPERATOR_IDENTITY_MISMATCH",
        detail: "Signer key is bound to a different operator identity than asserted in payload",
        keyId: grant.keyId,
        executionAuthorityGranted: false,
      });
    }
  }

  // 8. Target and Operational Claim Bindings
  if (
    options.expectedDaemonServerId !== undefined &&
    payload.targetDaemonServerId !== options.expectedDaemonServerId
  ) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "TARGET_DAEMON_MISMATCH",
      detail: "Authorization targetDaemonServerId does not match expected daemon",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (payload.targetDockerContext !== EXPECTED_DOCKER_CONTEXT) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "TARGET_CONTEXT_MISMATCH",
      detail: "Authorization targetDockerContext does not match canonical context",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (payload.targetDockerEndpoint !== EXPECTED_DOCKER_ENDPOINT) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "TARGET_ENDPOINT_MISMATCH",
      detail: "Authorization targetDockerEndpoint does not match canonical endpoint",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (
    options.expectedSessionId !== undefined &&
    payload.sessionId !== options.expectedSessionId
  ) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "SESSION_BINDING_MISMATCH",
      detail: "Authorization sessionId does not match expected session",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (
    options.expectedRunId !== undefined &&
    payload.runId !== options.expectedRunId
  ) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "RUN_ID_MISMATCH",
      detail: "Authorization runId does not match expected run",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (
    options.expectedOperatorIdentity !== undefined &&
    payload.operatorIdentity !== options.expectedOperatorIdentity
  ) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "OPERATOR_IDENTITY_MISMATCH",
      detail: "Authorization operatorIdentity does not match expected operator",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (
    options.requiredOperation !== undefined &&
    (!isAuthorizedOperationType(options.requiredOperation) ||
      !payload.permittedOperations.includes(options.requiredOperation))
  ) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "OPERATION_SCOPE_EXCEEDED",
      detail: "Requested operation is not permitted by authorization grant",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // 9. Fail-Closed Clock Evaluation
  const clockResult = safelyEvaluateClock(options.getNow);
  if (!clockResult.success) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "INVALID_CLOCK_BOUNDARY",
      detail: "Injected clock boundary failed to provide a valid Date",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }
  const now = clockResult.date;
  const nowMs = now.getTime();
  const clockSkewToleranceMs =
    options.clockSkewToleranceMs ?? DEFAULT_MAX_CLOCK_SKEW_MS;

  const issuedAtMs = new Date(payload.issuedAt).getTime();
  const provisioningExpiresAtMs = new Date(
    payload.provisioningExpiresAt
  ).getTime();
  const cleanupGracePeriodExpiresAtMs = new Date(
    payload.cleanupGracePeriodExpiresAt
  ).getTime();

  if (
    Number.isNaN(issuedAtMs) ||
    Number.isNaN(provisioningExpiresAtMs) ||
    Number.isNaN(cleanupGracePeriodExpiresAtMs)
  ) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "INVALID_TIMESTAMP",
      detail: "Authorization timestamp failed to parse as valid time",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // Chronological ordering
  if (provisioningExpiresAtMs < issuedAtMs) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "CHRONOLOGY_VIOLATION",
      detail: "provisioningExpiresAt is earlier than issuedAt",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (cleanupGracePeriodExpiresAtMs < provisioningExpiresAtMs) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "CHRONOLOGY_VIOLATION",
      detail: "cleanupGracePeriodExpiresAt is earlier than provisioningExpiresAt",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // Maximum TTL bounds checks
  if (
    provisioningExpiresAtMs - issuedAtMs >
    HARD_CEILING_PROVISIONING_TTL_MS
  ) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "TTL_CEILING_EXCEEDED",
      detail: "Provisioning TTL exceeds allowed ceiling",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (
    cleanupGracePeriodExpiresAtMs - issuedAtMs >
    HARD_CEILING_SESSION_TTL_MS
  ) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "TTL_CEILING_EXCEEDED",
      detail: "Session TTL exceeds allowed ceiling",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // Future issuance check beyond clock skew tolerance
  if (issuedAtMs > nowMs + clockSkewToleranceMs) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "NOT_YET_VALID",
      detail: "Authorization issuedAt is in the future beyond allowed clock skew",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // Entirely expired check
  if (nowMs > cleanupGracePeriodExpiresAtMs) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "EXPIRED_AUTHORIZATION",
      detail: "Authorization has expired past cleanup grace period",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  const isProvisioningActive = nowMs <= provisioningExpiresAtMs;
  const isCleanupGracePeriodActive = nowMs <= cleanupGracePeriodExpiresAtMs;

  // 10. Successful Verification (Grants zero execution authority)
  return Object.freeze({
    status: "VERIFICATION_SUCCESSFUL",
    verifiedClaims: Object.freeze(payload),
    keyId: grant.keyId,
    verifiedAt: now.toISOString(),
    isProvisioningActive,
    isCleanupGracePeriodActive,
    replayState: "REPLAY_PROTECTION_DEFERRED_TO_P4",
    executionAuthorityGranted: false,
  });
}

/**
 * Operation-bound authorization verification.
 *
 * Strictly enforces complete operational context binding (daemon, session, run,
 * operator, operation) originating from the trusted coordinator. Enforces operation-specific
 * temporal validity windows (provisioning vs cleanup) and signer identity binding.
 */
export async function verifyOperationBoundAuthorization(
  options: VerifyOperationBoundAuthorizationOptions
): Promise<OperatorAuthorizationVerificationResult> {
  // 1. Enforce mandatory external binding criteria
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options) ||
    typeof options.expectedDaemonServerId !== "string" ||
    options.expectedDaemonServerId.length === 0 ||
    typeof options.expectedSessionId !== "string" ||
    options.expectedSessionId.length === 0 ||
    typeof options.expectedRunId !== "string" ||
    options.expectedRunId.length === 0 ||
    typeof options.expectedOperatorIdentity !== "string" ||
    options.expectedOperatorIdentity.length === 0 ||
    typeof options.requiredOperation !== "string" ||
    options.requiredOperation.length === 0
  ) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MISSING_BINDING_CRITERIA",
      detail: "Operation-bound verification requires complete external binding criteria",
      executionAuthorityGranted: false,
    });
  }

  // 2. Validate requiredOperation against known operation types
  if (!isAuthorizedOperationType(options.requiredOperation)) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "UNKNOWN_OPERATION_TYPE",
      detail: "Requested operation type is not recognized by authorization contract",
      executionAuthorityGranted: false,
    });
  }
  const validatedOperation: AuthorizedOperationType = options.requiredOperation;

  // 3. Validate grant envelope structure first to safely obtain keyId
  const envelopeParse = signedAuthorizationSessionGrantSchema.safeParse(options.grant);
  if (!envelopeParse.success) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MALFORMED_ENVELOPE",
      detail: "Signed authorization envelope failed schema validation",
      executionAuthorityGranted: false,
    });
  }
  const grant = envelopeParse.data;

  // 4. Enforce mandatory getKeyRecord capability on trust store
  if (
    options.trustStore === null ||
    typeof options.trustStore !== "object" ||
    Array.isArray(options.trustStore) ||
    typeof options.trustStore.getKeyRecord !== "function"
  ) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MISSING_SIGNER_OPERATOR_BINDING",
      detail: "Trust store does not support getKeyRecord; operation-bound verification requires a trusted key record",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // 5. Authoritatively resolve TrustedOperatorKeyRecord
  let rawRecord: unknown;
  try {
    rawRecord = await options.trustStore.getKeyRecord(grant.keyId);
  } catch {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "TRUST_STORE_ERROR",
      detail: "Trust store threw error resolving key record",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // Reject absent key record
  if (rawRecord === undefined) {
    let hasRawKey = false;
    try {
      if (typeof options.trustStore.getPublicKey === "function") {
        hasRawKey = (await options.trustStore.getPublicKey(grant.keyId)) !== undefined;
      }
    } catch {
      // ignore
    }
    if (hasRawKey) {
      return Object.freeze({
        status: "VERIFICATION_FAILED",
        code: "MISSING_SIGNER_OPERATOR_BINDING",
        detail: "Trust store provides public key but lacks trusted operator record",
        keyId: grant.keyId,
        executionAuthorityGranted: false,
      });
    }
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "UNKNOWN_SIGNING_KEY",
      detail: "Signing key identifier is not recognized by trust store",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // Reject null or non-object record
  if (!isRecordObject(rawRecord)) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MALFORMED_KEY_RECORD",
      detail: "Trust store returned a null or non-object key record",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // Validate keyId format
  if (typeof rawRecord.keyId !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/.test(rawRecord.keyId)) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MALFORMED_KEY_RECORD",
      detail: "Trust store key record has invalid or missing keyId",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // Verify keyId matches signed envelope
  if (rawRecord.keyId !== grant.keyId) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "KEY_ID_MISMATCH",
      detail: "Trust store key record keyId does not match envelope keyId",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // Verify public key object
  let publicKeyObject: crypto.KeyObject;
  if (rawRecord.keyObject instanceof crypto.KeyObject) {
    publicKeyObject = rawRecord.keyObject;
  } else if (typeof rawRecord.keyObject === "string") {
    try {
      publicKeyObject = crypto.createPublicKey(rawRecord.keyObject);
    } catch {
      return Object.freeze({
        status: "VERIFICATION_FAILED",
        code: "MALFORMED_PUBLIC_KEY",
        detail: "Trust store key record contains an unparseable public key",
        keyId: grant.keyId,
        executionAuthorityGranted: false,
      });
    }
  } else {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MALFORMED_PUBLIC_KEY",
      detail: "Trust store key record contains an invalid keyObject",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (publicKeyObject.type !== "public") {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "INVALID_KEY_TYPE",
      detail: "Trust store key record keyObject is not a public key",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (publicKeyObject.asymmetricKeyType !== "ed25519") {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "UNSUPPORTED_KEY_ALGORITHM",
      detail: "Trust store key record algorithm is not ed25519",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // Enforce operatorIdentity binding in key record
  if (
    typeof rawRecord.operatorIdentity !== "string" ||
    rawRecord.operatorIdentity.length === 0 ||
    !/^[a-zA-Z0-9_.:@-]{3,128}$/.test(rawRecord.operatorIdentity)
  ) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "MISSING_SIGNER_OPERATOR_BINDING",
      detail: "Signer key in trust store lacks required operator identity binding",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }
  const boundOperatorIdentity = rawRecord.operatorIdentity;

  // Enforce expected operator identity matches bound operator identity
  if (boundOperatorIdentity !== options.expectedOperatorIdentity) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "OPERATOR_IDENTITY_MISMATCH",
      detail: "Signer key is bound to a different operator identity than expected operator",
      keyId: grant.keyId,
      executionAuthorityGranted: false,
    });
  }

  // Key consistency check: if getPublicKey is also available on trust store, ensure it agrees
  if (typeof options.trustStore.getPublicKey === "function") {
    try {
      const pubKey = await options.trustStore.getPublicKey(grant.keyId);
      if (pubKey) {
        let pubKeyObj: crypto.KeyObject | undefined;
        if (typeof pubKey === "string") {
          pubKeyObj = crypto.createPublicKey(pubKey);
        } else if (pubKey instanceof crypto.KeyObject) {
          pubKeyObj = pubKey;
        }
        if (pubKeyObj) {
          const der1 = publicKeyObject.export({ type: "spki", format: "der" });
          const der2 = pubKeyObj.export({ type: "spki", format: "der" });
          if (!der1.equals(der2)) {
            return Object.freeze({
              status: "VERIFICATION_FAILED",
              code: "TRUST_STORE_ERROR",
              detail: "Contradictory public key material detected between getPublicKey and getKeyRecord",
              keyId: grant.keyId,
              executionAuthorityGranted: false,
            });
          }
        }
      }
    } catch {
      return Object.freeze({
        status: "VERIFICATION_FAILED",
        code: "TRUST_STORE_ERROR",
        detail: "Trust store getPublicKey failed during consistency check",
        keyId: grant.keyId,
        executionAuthorityGranted: false,
      });
    }
  }

  // Construct authoritative single-record trust store adapter for underlying verification
  const authoritativeRecord: TrustedOperatorKeyRecord = {
    keyId: rawRecord.keyId,
    keyObject: publicKeyObject,
    operatorIdentity: boundOperatorIdentity,
    comment: typeof rawRecord.comment === "string" ? rawRecord.comment : undefined,
  };

  const authoritativeTrustStore: OperatorTrustStore = {
    getPublicKey: () => authoritativeRecord.keyObject,
    getKeyRecord: () => authoritativeRecord,
  };

  // 6. Perform cryptographic and claim verification using authoritative store
  const cryptoResult = await verifyOperatorAuthorizationGrant({
    grant: options.grant,
    trustStore: authoritativeTrustStore,
    expectedDaemonServerId: options.expectedDaemonServerId,
    expectedSessionId: options.expectedSessionId,
    expectedRunId: options.expectedRunId,
    expectedOperatorIdentity: options.expectedOperatorIdentity,
    requiredOperation: validatedOperation,
    clockSkewToleranceMs: options.clockSkewToleranceMs,
    getNow: options.getNow,
  });

  if (cryptoResult.status !== "VERIFICATION_SUCCESSFUL") {
    return cryptoResult;
  }

  // 5. Operation-Aware Temporal Boundary Enforcement
  if (isProvisioningOperation(validatedOperation) && !cryptoResult.isProvisioningActive) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "PROVISIONING_WINDOW_EXPIRED",
      detail: "Provisioning window expired; new resource creation operations are blocked",
      keyId: cryptoResult.keyId,
      executionAuthorityGranted: false,
    });
  }

  if (isCleanupOperation(validatedOperation) && !cryptoResult.isCleanupGracePeriodActive) {
    return Object.freeze({
      status: "VERIFICATION_FAILED",
      code: "CLEANUP_WINDOW_EXPIRED",
      detail: "Cleanup grace period expired; teardown operations are blocked",
      keyId: cryptoResult.keyId,
      executionAuthorityGranted: false,
    });
  }

  return cryptoResult;
}

/**
 * Object-oriented verifier wrapper bound to an OperatorTrustStore instance.
 */
export class OperatorAuthorizationVerifier {
  constructor(private readonly _trustStore: OperatorTrustStore) {
    if (
      !_trustStore ||
      typeof _trustStore !== "object" ||
      typeof _trustStore.getPublicKey !== "function"
    ) {
      throw new OperatorTrustError(
        "INVALID_TRUST_STORE",
        "OperatorAuthorizationVerifier requires a valid OperatorTrustStore instance"
      );
    }
  }

  async verify(
    grant: unknown,
    claimsCriteria?: Omit<
      VerifyOperatorAuthorizationOptions,
      "grant" | "trustStore"
    >
  ): Promise<OperatorAuthorizationVerificationResult> {
    return verifyOperatorAuthorizationGrant({
      grant,
      trustStore: this._trustStore,
      ...claimsCriteria,
    });
  }

  async verifyOperationBound(
    criteria: Omit<VerifyOperationBoundAuthorizationOptions, "trustStore">
  ): Promise<OperatorAuthorizationVerificationResult> {
    return verifyOperationBoundAuthorization({
      ...criteria,
      trustStore: this._trustStore,
    });
  }
}
