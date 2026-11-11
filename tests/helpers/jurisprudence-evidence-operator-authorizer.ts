/**
 * MOCK-ONLY OPERATOR AUTHORIZATION AND IN-MEMORY DISPATCH CLAIM FOUNDATION
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I2-P1-R2
 *
 * Implements strictly in-memory, mock-only operator authorization and dispatch
 * claim semantics for future disposable Docker PostgreSQL evidence execution.
 *
 * SAFETY INVARIANTS:
 * 1. ZERO EFFECTFUL OPERATIONS: Contains no subprocess execution, no SQL,
 *    no network I/O, no filesystem disk writes, and no SQLite dependencies.
 * 2. CRYPTOGRAPHIC VERIFICATION: Enforces Ed25519 digital signature verification
 *    over exact signed payload bytes using Node.js crypto.
 * 3. NO EMBEDDED PRIVATE KEYS: Production helper code never holds, loads,
 *    or generates private keys. Public keys are injected via an OperatorTrustStore.
 *    Rejects private or secret KeyObjects configured as public keys.
 * 4. STRICT SCOPE BINDING: Binds sessions to immutable daemon Server.ID,
 *    approved Docker context (desktop-linux), named pipe endpoint, port 5433,
 *    and exact image digest.
 * 5. INSTANCE-BOUND PROVENANCE: Verified sessions are tracked via private,
 *    instance-scoped WeakSets. Cross-authorizer session injection is rejected
 *    with UNTRUSTED_SESSION_PROVENANCE.
 * 6. ATOMIC AUTHORIZATION ADMISSION: All decisive checks (scope, permissions,
 *    expiry, revocation, latches, idempotency) are evaluated inside the session lock.
 * 7. SCOPE RUNTIME VALIDATION & CROSS-RUN ISOLATION: Strict discriminated union
 *    schema validation rejects unknown fields, control characters, and cross-run
 *    target substitution.
 * 8. PRIVILEGED TRANSITION AUTHORITY: Knowing a claim ID alone confers zero
 *    transition authority. Transitions require non-forgeable, instance-issued
 *    DispatchTransitionAuthority tokens.
 * 9. UNCERTAIN STORAGE SAFETY: Distinguishes confirmed no-write from write uncertainty.
 *    Unknown storage outcomes permanently latch the session and prohibit retries.
 * 10. EXACT EXPIRY CEILINGS: Clock skew max 30s, provisioning max 10m, session/cleanup
 *     max exactly 25m (1,500,000 ms). Configurations exceeding ceilings are rejected.
 * 11. STRICT TYPE SAFETY: Zero unsafe type assertions, zero compiler suppressions,
 *     zero linter suppressions.
 */

import crypto from "node:crypto";
import { z } from "zod";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
} from "./jurisprudence-evidence-docker-controller";
import {
  EVIDENCE_TEST_ALLOWED_HOST,
  EVIDENCE_TEST_ALLOWED_PORT_NUM,
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX,
  EVIDENCE_TEST_DOCKER_VOLUME_PREFIX,
} from "./jurisprudence-evidence-test-harness";

// =========================================================================
// SECTION I: CONSTANTS & ERROR CLASSIFICATION
// =========================================================================

export const AUTHORIZATION_SCHEMA_VERSION = "2.0" as const;

export const AUTHORIZED_OPERATION_TYPES = [
  "CREATE_VOLUME",
  "RUN_CONTAINER",
  "STOP_CONTAINER",
  "REMOVE_CONTAINER",
  "REMOVE_VOLUME",
  "PURGE_SECRETS",
] as const;

export type AuthorizedOperationType = (typeof AUTHORIZED_OPERATION_TYPES)[number];

export const DISPATCH_CLAIM_STATUSES = [
  "UNCLAIMED",
  "CLAIMED",
  "DISPATCH_BOUNDARY_ENTERED",
  "OUTCOME_UNKNOWN",
  "SUCCEEDED",
  "FAILED_CONFIRMED",
  "BLOCKED",
] as const;

export type DispatchClaimStatus = (typeof DISPATCH_CLAIM_STATUSES)[number];

export const DEFAULT_CLOCK_SKEW_TOLERANCE_MS = 30000; // 30 seconds
export const DEFAULT_MAX_PROVISIONING_TTL_MS = 600000; // 10 minutes
export const DEFAULT_MAX_SESSION_TTL_MS = 1500000; // 25 minutes (exact ceiling)

export const APPROVED_MAX_CLOCK_SKEW_MS = 30000; // 30 seconds hard ceiling
export const APPROVED_MAX_PROVISIONING_TTL_MS = 600000; // 10 minutes hard ceiling
export const APPROVED_MAX_SESSION_TTL_MS = 1500000; // 25 minutes hard ceiling

export class OperatorAuthorizationError extends Error {
  readonly diagnosticCode: string;

  constructor(message: string, diagnosticCode: string) {
    super(`[${diagnosticCode}] ${message}`);
    this.name = "OperatorAuthorizationError";
    this.diagnosticCode = diagnosticCode;
    Object.setPrototypeOf(this, OperatorAuthorizationError.prototype);
  }
}

// Storage outcome classification
export type StorageWriteOutcome =
  | "CONFIRMED_WRITTEN"
  | "CONFIRMED_NOT_WRITTEN"
  | "WRITE_OUTCOME_UNKNOWN";

export class LedgerStorageError extends Error {
  readonly writeOutcome: StorageWriteOutcome;
  readonly diagnosticCode: string;

  constructor(
    message: string,
    writeOutcome: StorageWriteOutcome,
    diagnosticCode: string = "STORAGE_ADAPTER_ERROR"
  ) {
    super(`[${diagnosticCode}] ${message}`);
    this.name = "LedgerStorageError";
    this.writeOutcome = writeOutcome;
    this.diagnosticCode = diagnosticCode;
    Object.setPrototypeOf(this, LedgerStorageError.prototype);
  }
}

// =========================================================================
// SECTION II: RUNTIME SCHEMAS FOR AUTHORIZATION GRANTS
// =========================================================================

export interface AuthorizationSessionGrantPayload {
  readonly schemaVersion: typeof AUTHORIZATION_SCHEMA_VERSION;
  readonly ticketId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly operatorIdentity: string;
  readonly targetDaemonServerId: string;
  readonly targetDockerContext: typeof EXPECTED_DOCKER_CONTEXT;
  readonly targetDockerEndpoint: typeof EXPECTED_DOCKER_ENDPOINT;
  readonly targetImmutableImageDigest: string;
  readonly targetHostIp: typeof EVIDENCE_TEST_ALLOWED_HOST;
  readonly targetHostPort: typeof EVIDENCE_TEST_ALLOWED_PORT_NUM;
  readonly targetDatabaseName: typeof EVIDENCE_TEST_ALLOWED_DATABASE;
  readonly permittedOperations: readonly AuthorizedOperationType[];
  readonly issuedAt: string;
  readonly provisioningExpiresAt: string;
  readonly cleanupGracePeriodExpiresAt: string;
  readonly sessionNonce: string;
}

export const authorizationSessionGrantPayloadSchema: z.ZodType<AuthorizationSessionGrantPayload> = z
  .object({
    schemaVersion: z.literal(AUTHORIZATION_SCHEMA_VERSION),
    ticketId: z.string().uuid(),
    sessionId: z.string().uuid(),
    runId: z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9_-]{7,63}$/i,
        "runId must be 8-64 alphanumeric characters (hyphens and underscores allowed)"
      ),
    operatorIdentity: z
      .string()
      .min(3)
      .max(128)
      .regex(/^[a-zA-Z0-9_.:@-]+$/, "operatorIdentity contains invalid characters"),
    targetDaemonServerId: z
      .string()
      .min(8)
      .max(128)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{7,127}$/, "targetDaemonServerId format invalid"),
    targetDockerContext: z.literal(EXPECTED_DOCKER_CONTEXT),
    targetDockerEndpoint: z.literal(EXPECTED_DOCKER_ENDPOINT),
    targetImmutableImageDigest: z
      .string()
      .regex(/^sha256:[a-fA-F0-9]{64}$/, "targetImmutableImageDigest must be sha256:<64-hex>"),
    targetHostIp: z.literal(EVIDENCE_TEST_ALLOWED_HOST),
    targetHostPort: z.literal(EVIDENCE_TEST_ALLOWED_PORT_NUM),
    targetDatabaseName: z.literal(EVIDENCE_TEST_ALLOWED_DATABASE),
    permittedOperations: z
      .array(z.enum(AUTHORIZED_OPERATION_TYPES))
      .min(1)
      .refine(
        (ops) => new Set(ops).size === ops.length,
        "Duplicate operation types in permittedOperations are rejected"
      ),
    issuedAt: z.string().datetime({ offset: true }),
    provisioningExpiresAt: z.string().datetime({ offset: true }),
    cleanupGracePeriodExpiresAt: z.string().datetime({ offset: true }),
    sessionNonce: z
      .string()
      .min(32)
      .max(128)
      .regex(/^[a-fA-F0-9]+$/, "sessionNonce must be hex string (min 32 chars)"),
  })
  .strict();

export const signedAuthorizationSessionGrantSchema = z
  .object({
    payloadJson: z.string().min(1),
    keyId: z.string().min(8).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    signatureHex: z
      .string()
      .length(128, "signatureHex must be exactly 128 hex characters (64 bytes for Ed25519)")
      .regex(/^[a-fA-F0-9]{128}$/, "signatureHex must be valid hex"),
  })
  .strict();

export type SignedAuthorizationSessionGrant = z.infer<
  typeof signedAuthorizationSessionGrantSchema
>;

// =========================================================================
// SECTION III: VERIFIED SESSION AND DISPATCH CLAIM TYPES
// =========================================================================

export interface VerifiedAuthorizationSession {
  readonly grant: Readonly<AuthorizationSessionGrantPayload>;
  readonly keyId: string;
  readonly verifiedAt: string;
  readonly isProvisioningValid: boolean;
  readonly isCleanupValid: boolean;
  readonly isRevoked: boolean;
}

// Strict runtime schema for AuthorizedOperationScope preventing unknown fields & control characters
export const authorizedOperationScopeSchema = z.discriminatedUnion("operationType", [
  z
    .object({
      operationType: z.literal("CREATE_VOLUME"),
      volumeName: z
        .string()
        .regex(
          /^buholex_evidence_disposable_vol_[a-z0-9][a-z0-9_-]{7,63}$/i,
          "volumeName format invalid"
        ),
    })
    .strict(),
  z
    .object({
      operationType: z.literal("REMOVE_VOLUME"),
      volumeName: z
        .string()
        .regex(
          /^buholex_evidence_disposable_vol_[a-z0-9][a-z0-9_-]{7,63}$/i,
          "volumeName format invalid"
        ),
    })
    .strict(),
  z
    .object({
      operationType: z.literal("RUN_CONTAINER"),
      containerName: z
        .string()
        .regex(
          /^buholex_evidence_disposable_[a-z0-9][a-z0-9_-]{7,63}$/i,
          "containerName format invalid"
        ),
      volumeName: z
        .string()
        .regex(
          /^buholex_evidence_disposable_vol_[a-z0-9][a-z0-9_-]{7,63}$/i,
          "volumeName format invalid"
        ),
      immutableImageDigest: z
        .string()
        .regex(/^sha256:[a-fA-F0-9]{64}$/, "immutableImageDigest must be sha256:<64-hex>"),
    })
    .strict(),
  z
    .object({
      operationType: z.literal("STOP_CONTAINER"),
      containerId: z
        .string()
        .regex(/^[a-fA-F0-9]{64}$/, "containerId must be full 64-hex string"),
      containerName: z
        .string()
        .regex(
          /^buholex_evidence_disposable_[a-z0-9][a-z0-9_-]{7,63}$/i,
          "containerName format invalid"
        ),
    })
    .strict(),
  z
    .object({
      operationType: z.literal("REMOVE_CONTAINER"),
      containerId: z
        .string()
        .regex(/^[a-fA-F0-9]{64}$/, "containerId must be full 64-hex string"),
      containerName: z
        .string()
        .regex(
          /^buholex_evidence_disposable_[a-z0-9][a-z0-9_-]{7,63}$/i,
          "containerName format invalid"
        ),
    })
    .strict(),
  z
    .object({
      operationType: z.literal("PURGE_SECRETS"),
      secretDirectoryPath: z
        .string()
        .min(1)
        .max(260)
        .refine(
          (p) => !/[\x00-\x1F\x7F]/.test(p) && !p.includes(".."),
          "secretDirectoryPath contains invalid characters"
        ),
    })
    .strict(),
]);

export type AuthorizedOperationScope = z.infer<typeof authorizedOperationScopeSchema>;

export function deriveCanonicalTargetIdentity(scope: AuthorizedOperationScope): string {
  switch (scope.operationType) {
    case "CREATE_VOLUME":
    case "REMOVE_VOLUME":
      return `vol:${scope.volumeName}`;
    case "RUN_CONTAINER":
      return `container:${scope.containerName}:${scope.volumeName}:${scope.immutableImageDigest}`;
    case "STOP_CONTAINER":
    case "REMOVE_CONTAINER":
      return `container:${scope.containerId}:${scope.containerName}`;
    case "PURGE_SECRETS":
      return `secret:${scope.secretDirectoryPath}`;
  }
}

export function extractRunSuffix(scope: AuthorizedOperationScope): string | undefined {
  if (scope.operationType === "CREATE_VOLUME" || scope.operationType === "REMOVE_VOLUME") {
    return scope.volumeName.slice(EVIDENCE_TEST_DOCKER_VOLUME_PREFIX.length);
  }
  if (
    scope.operationType === "RUN_CONTAINER" ||
    scope.operationType === "STOP_CONTAINER" ||
    scope.operationType === "REMOVE_CONTAINER"
  ) {
    return scope.containerName.slice(EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX.length);
  }
  return undefined;
}

export interface DispatchOperationIdentity {
  readonly sessionId: string;
  readonly ticketId: string;
  readonly operationType: AuthorizedOperationType;
  readonly resourceGeneration: number;
  readonly targetResourceIdentity: string;
  readonly idempotencyKey: string;
}

export interface ClaimTransitionRecord {
  readonly fromStatus: DispatchClaimStatus;
  readonly toStatus: DispatchClaimStatus;
  readonly timestamp: string;
  readonly details?: string | undefined;
}

export interface DispatchClaim {
  readonly claimId: string;
  readonly operation: Readonly<DispatchOperationIdentity>;
  readonly status: DispatchClaimStatus;
  readonly claimedAt: string;
  readonly transitionHistory: readonly ClaimTransitionRecord[];
}

export interface DispatchTransitionAuthority {
  readonly claimId: string;
  readonly sessionId: string;
  readonly ticketId: string;
}

export interface ClaimDispatchResult {
  readonly claim: DispatchClaim;
  readonly transitionAuthority: DispatchTransitionAuthority;
}

export function computeIdempotencyKey(
  sessionId: string,
  operationType: AuthorizedOperationType,
  resourceGeneration: number,
  targetResourceIdentity: string
): string {
  const input = `${sessionId}:${operationType}:${resourceGeneration}:${targetResourceIdentity}`;
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

// =========================================================================
// SECTION IV: CLAIM STATE MACHINE TRANSITIONS
// =========================================================================

const VALID_CLAIM_TRANSITIONS: Readonly<
  Record<DispatchClaimStatus, readonly DispatchClaimStatus[]>
> = {
  UNCLAIMED: ["CLAIMED"],
  CLAIMED: ["DISPATCH_BOUNDARY_ENTERED", "FAILED_CONFIRMED", "BLOCKED"],
  DISPATCH_BOUNDARY_ENTERED: [
    "SUCCEEDED",
    "FAILED_CONFIRMED",
    "OUTCOME_UNKNOWN",
    "BLOCKED",
  ],
  OUTCOME_UNKNOWN: ["BLOCKED"], // Critical safety: unknown outcome can ONLY transition to BLOCKED!
  SUCCEEDED: [], // Terminal success for this individual claim
  FAILED_CONFIRMED: [], // Terminal failure for this individual claim
  BLOCKED: [], // Terminal safety latch
};

export function canTransitionClaimStatus(
  fromStatus: DispatchClaimStatus,
  toStatus: DispatchClaimStatus
): boolean {
  const allowed = VALID_CLAIM_TRANSITIONS[fromStatus];
  return allowed.includes(toStatus);
}

// =========================================================================
// SECTION V: INJECTABLE TRUST STORE AND REGISTRY INTERFACES
// =========================================================================

export type KeyStoreLookupResult =
  | string
  | crypto.KeyObject
  | undefined
  | Promise<string | crypto.KeyObject | undefined>;

export interface OperatorTrustStore {
  getPublicKey(keyId: string): KeyStoreLookupResult;
}

export type RevocationCheckResult = boolean | Promise<boolean>;

export interface RevocationRegistry {
  isRevoked(identifier: string): RevocationCheckResult;
}

export interface InMemoryDispatchClaimLedgerStorage {
  saveClaim(claim: DispatchClaim): Promise<void> | void;
  getClaim(claimId: string): Promise<DispatchClaim | undefined> | DispatchClaim | undefined;
  getClaimByIdempotencyKey(key: string): Promise<DispatchClaim | undefined> | DispatchClaim | undefined;
  listClaimsBySession(sessionId: string): Promise<readonly DispatchClaim[]> | readonly DispatchClaim[];
}

/**
 * FUTURE DURABLE LEDGER CONTRACT (SPECIFICATION ONLY)
 *
 * For future P2-I2-P3 durable filesystem / multi-process implementation.
 * Must require atomic compare-and-set and persistent dispatch claims.
 * NOT IMPLEMENTED in P2-I2-P1-R2.
 */
export interface FutureDurableDispatchClaimLedger {
  readonly kind: "future_durable_ledger_specification_only";
  atomicCompareAndClaim(
    expectedPreviousHash: string,
    claim: DispatchClaim
  ): Promise<{ success: boolean; newHash: string }>;
  recoverJournal(journalPath: string): Promise<readonly DispatchClaim[]>;
}

// =========================================================================
// SECTION VI: ASYNC KEY MUTEX (LEAK-FREE CONCURRENCY)
// =========================================================================

export class AsyncKeyMutex {
  private readonly _locks = new Map<string, Promise<void>>();
  private readonly _lockQueues = new Map<string, number>();

  async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previousPromise = this._locks.get(key) ?? Promise.resolve();
    const currentWaiters = (this._lockQueues.get(key) ?? 0) + 1;
    this._lockQueues.set(key, currentWaiters);

    let releaseNext: () => void = () => {};
    const currentPromise = new Promise<void>((resolve) => {
      releaseNext = resolve;
    });

    const tailPromise = previousPromise.then(() => currentPromise);
    this._locks.set(key, tailPromise);

    await previousPromise;
    try {
      return await fn();
    } finally {
      releaseNext();
      const remainingWaiters = (this._lockQueues.get(key) ?? 1) - 1;
      if (remainingWaiters <= 0) {
        this._locks.delete(key);
        this._lockQueues.delete(key);
      } else {
        this._lockQueues.set(key, remainingWaiters);
      }
    }
  }

  get activeMutexCount(): number {
    return this._locks.size;
  }

  getQueueDepth(key: string): number {
    return this._lockQueues.get(key) ?? 0;
  }
}

// =========================================================================
// SECTION VII: OPERATOR AUTHORIZER CLASS
// =========================================================================

export interface OperatorAuthorizerOptions {
  readonly trustStore: OperatorTrustStore;
  readonly revocationRegistry?: RevocationRegistry | undefined;
  readonly clockSkewToleranceMs?: number | undefined;
  readonly maxProvisioningTtlMs?: number | undefined;
  readonly maxSessionTtlMs?: number | undefined;
  readonly getNow?: (() => Date) | undefined;
}

function validatePolicyOption(
  value: number | undefined,
  defaultValue: number,
  maxCeiling: number,
  paramName: string
): number {
  if (value === undefined) {
    return defaultValue;
  }
  if (!Number.isInteger(value) || !Number.isFinite(value) || value <= 0) {
    throw new OperatorAuthorizationError(
      `Invalid policy configuration for '${paramName}': must be a positive finite integer`,
      "INVALID_POLICY_CONFIGURATION"
    );
  }
  if (value > maxCeiling) {
    throw new OperatorAuthorizationError(
      `Policy configuration for '${paramName}' exceeds approved ceiling of ${maxCeiling} ms`,
      "INVALID_POLICY_CONFIGURATION"
    );
  }
  return value;
}

export class OperatorAuthorizer {
  private readonly _trustStore: OperatorTrustStore;
  private readonly _revocationRegistry?: RevocationRegistry | undefined;
  private readonly _clockSkewToleranceMs: number;
  private readonly _maxProvisioningTtlMs: number;
  private readonly _maxSessionTtlMs: number;
  private readonly _getNow: () => Date;

  // Instance-bound WeakSet preventing cross-authorizer session acceptance
  private readonly _verifiedSessionRegistry = new WeakSet<object>();

  constructor(options: OperatorAuthorizerOptions) {
    this._trustStore = options.trustStore;
    this._revocationRegistry = options.revocationRegistry;

    this._clockSkewToleranceMs = validatePolicyOption(
      options.clockSkewToleranceMs,
      DEFAULT_CLOCK_SKEW_TOLERANCE_MS,
      APPROVED_MAX_CLOCK_SKEW_MS,
      "clockSkewToleranceMs"
    );
    this._maxProvisioningTtlMs = validatePolicyOption(
      options.maxProvisioningTtlMs,
      DEFAULT_MAX_PROVISIONING_TTL_MS,
      APPROVED_MAX_PROVISIONING_TTL_MS,
      "maxProvisioningTtlMs"
    );
    this._maxSessionTtlMs = validatePolicyOption(
      options.maxSessionTtlMs,
      DEFAULT_MAX_SESSION_TTL_MS,
      APPROVED_MAX_SESSION_TTL_MS,
      "maxSessionTtlMs"
    );

    this._getNow = options.getNow ?? (() => new Date());
  }

  isSessionAuthentic(session: unknown): boolean {
    return (
      typeof session === "object" &&
      session !== null &&
      this._verifiedSessionRegistry.has(session)
    );
  }

  assertSessionAuthentic(session: unknown): asserts session is VerifiedAuthorizationSession {
    if (!this.isSessionAuthentic(session)) {
      throw new OperatorAuthorizationError(
        "Untrusted session provenance: session was not verified by this OperatorAuthorizer instance",
        "UNTRUSTED_SESSION_PROVENANCE"
      );
    }
  }

  /**
   * Cryptographically verifies an operator authorization grant.
   *
   * Verifies Ed25519 signature over exact payload bytes against injected trust store.
   * Performs deep schema validation, temporal bounds validation, and revocation check.
   */
  async verifySessionGrant(
    grantInput: unknown
  ): Promise<VerifiedAuthorizationSession> {
    const grantParsed = signedAuthorizationSessionGrantSchema.safeParse(grantInput);
    if (!grantParsed.success) {
      throw new OperatorAuthorizationError(
        "Signed grant format invalid: schema validation rejected signature envelope",
        "SCHEMA_VALIDATION_FAILED"
      );
    }
    const grant = grantParsed.data;

    // 1. Resolve public key from trust store
    let rawPublicKey: string | crypto.KeyObject | undefined;
    try {
      rawPublicKey = await this._trustStore.getPublicKey(grant.keyId);
    } catch {
      throw new OperatorAuthorizationError(
        "Trust store failed to resolve public key for keyId",
        "KEY_RETRIEVAL_FAILED"
      );
    }

    if (!rawPublicKey) {
      throw new OperatorAuthorizationError(
        "Untrusted or unknown keyId in trust store",
        "UNTRUSTED_KEY_ID"
      );
    }

    let publicKeyObject: crypto.KeyObject;
    try {
      if (typeof rawPublicKey === "string") {
        publicKeyObject = crypto.createPublicKey(rawPublicKey);
      } else {
        publicKeyObject = rawPublicKey;
      }
    } catch {
      throw new OperatorAuthorizationError(
        "Public key in trust store is malformed or invalid",
        "PUBLIC_KEY_INVALID"
      );
    }

    if (publicKeyObject.type !== "public") {
      throw new OperatorAuthorizationError(
        "Configured trust store key is not a public key",
        "PUBLIC_KEY_INVALID"
      );
    }

    if (publicKeyObject.asymmetricKeyType !== "ed25519") {
      throw new OperatorAuthorizationError(
        "Public key has unsupported asymmetric algorithm; expected 'ed25519'",
        "PUBLIC_KEY_INVALID"
      );
    }

    // 2. Cryptographic signature verification over EXACT payload bytes
    const payloadBytes = Buffer.from(grant.payloadJson, "utf8");
    const signatureBytes = Buffer.from(grant.signatureHex, "hex");

    let isSignatureValid: boolean;
    try {
      isSignatureValid = crypto.verify(
        null,
        payloadBytes,
        publicKeyObject,
        signatureBytes
      );
    } catch {
      throw new OperatorAuthorizationError(
        "Cryptographic signature verification threw error on input bytes",
        "MALFORMED_SIGNATURE"
      );
    }

    if (!isSignatureValid) {
      throw new OperatorAuthorizationError(
        "Ed25519 signature verification failed for payload bytes",
        "SIGNATURE_VERIFICATION_FAILED"
      );
    }

    // 3. Parse JSON and validate runtime schema
    let rawPayload: unknown;
    try {
      rawPayload = JSON.parse(grant.payloadJson);
    } catch {
      throw new OperatorAuthorizationError(
        "Failed to parse payloadJson as valid JSON",
        "SCHEMA_VALIDATION_FAILED"
      );
    }

    const payloadValidation = authorizationSessionGrantPayloadSchema.safeParse(rawPayload);
    if (!payloadValidation.success) {
      throw new OperatorAuthorizationError(
        "Grant payload failed schema validation: invalid structure or prohibited fields",
        "SCHEMA_VALIDATION_FAILED"
      );
    }
    const payload = payloadValidation.data;

    // 4. Temporal bounds validation
    const now = this._getNow();
    const nowMs = now.getTime();
    const issuedAtMs = new Date(payload.issuedAt).getTime();
    const provisioningExpiresAtMs = new Date(payload.provisioningExpiresAt).getTime();
    const cleanupGracePeriodExpiresAtMs = new Date(
      payload.cleanupGracePeriodExpiresAt
    ).getTime();

    if (Number.isNaN(issuedAtMs)) {
      throw new OperatorAuthorizationError("Invalid issuedAt timestamp", "TEMPORAL_VALIDATION_FAILED");
    }
    if (Number.isNaN(provisioningExpiresAtMs)) {
      throw new OperatorAuthorizationError(
        "Invalid provisioningExpiresAt timestamp",
        "TEMPORAL_VALIDATION_FAILED"
      );
    }
    if (Number.isNaN(cleanupGracePeriodExpiresAtMs)) {
      throw new OperatorAuthorizationError(
        "Invalid cleanupGracePeriodExpiresAt timestamp",
        "TEMPORAL_VALIDATION_FAILED"
      );
    }

    // Chronological ordering
    if (provisioningExpiresAtMs < issuedAtMs) {
      throw new OperatorAuthorizationError(
        "provisioningExpiresAt is earlier than issuedAt",
        "TEMPORAL_VALIDATION_FAILED"
      );
    }
    if (cleanupGracePeriodExpiresAtMs < provisioningExpiresAtMs) {
      throw new OperatorAuthorizationError(
        "cleanupGracePeriodExpiresAt is earlier than provisioningExpiresAt",
        "TEMPORAL_VALIDATION_FAILED"
      );
    }

    // Maximum TTL bounds
    if (provisioningExpiresAtMs - issuedAtMs > this._maxProvisioningTtlMs) {
      throw new OperatorAuthorizationError(
        "Provisioning TTL exceeds allowed ceiling",
        "TEMPORAL_VALIDATION_FAILED"
      );
    }
    if (cleanupGracePeriodExpiresAtMs - issuedAtMs > this._maxSessionTtlMs) {
      throw new OperatorAuthorizationError(
        "Session TTL exceeds allowed ceiling",
        "TEMPORAL_VALIDATION_FAILED"
      );
    }

    // Future issuance check
    if (issuedAtMs > nowMs + this._clockSkewToleranceMs) {
      throw new OperatorAuthorizationError(
        "Grant issuedAt timestamp is in the future beyond allowed clock skew",
        "TEMPORAL_VALIDATION_FAILED"
      );
    }

    // Entirely expired check
    if (nowMs > cleanupGracePeriodExpiresAtMs) {
      throw new OperatorAuthorizationError(
        "Grant has completely expired past cleanup grace period",
        "TEMPORAL_VALIDATION_FAILED"
      );
    }

    // 5. Revocation check
    if (this._revocationRegistry) {
      const isTicketRevoked = await this._revocationRegistry.isRevoked(payload.ticketId);
      const isSessionRevoked = await this._revocationRegistry.isRevoked(payload.sessionId);
      if (isTicketRevoked || isSessionRevoked) {
        throw new OperatorAuthorizationError(
          "Authorization ticket or session has been revoked",
          "AUTHORIZATION_REVOKED"
        );
      }
    }

    const isProvisioningValid = nowMs <= provisioningExpiresAtMs;
    const isCleanupValid = nowMs <= cleanupGracePeriodExpiresAtMs;

    const frozenGrant: Readonly<AuthorizationSessionGrantPayload> = Object.freeze({
      ...payload,
      permittedOperations: Object.freeze([...payload.permittedOperations]),
    });

    const verifiedSession: VerifiedAuthorizationSession = Object.freeze({
      grant: frozenGrant,
      keyId: grant.keyId,
      verifiedAt: now.toISOString(),
      isProvisioningValid,
      isCleanupValid,
      isRevoked: false,
    });

    // Register authentic instance in private instance-bound WeakSet
    this._verifiedSessionRegistry.add(verifiedSession);

    return verifiedSession;
  }

  /**
   * Asserts whether a specific operation type is permitted under an active verified session.
   * Evaluated inside the session lock during admission.
   */
  async assertOperationAuthorized(
    session: VerifiedAuthorizationSession,
    operationType: AuthorizedOperationType
  ): Promise<void> {
    this.assertSessionAuthentic(session);

    if (this._revocationRegistry) {
      const isTicketRevoked = await this._revocationRegistry.isRevoked(session.grant.ticketId);
      const isSessionRevoked = await this._revocationRegistry.isRevoked(session.grant.sessionId);
      if (isTicketRevoked || isSessionRevoked) {
        throw new OperatorAuthorizationError(
          "Authorization for session is revoked",
          "AUTHORIZATION_REVOKED"
        );
      }
    }

    if (!session.grant.permittedOperations.includes(operationType)) {
      throw new OperatorAuthorizationError(
        "Requested operation is not permitted by session grant",
        "OPERATION_NOT_PERMITTED"
      );
    }

    const now = this._getNow().getTime();
    const provisioningExpiresAt = new Date(session.grant.provisioningExpiresAt).getTime();
    const cleanupGracePeriodExpiresAt = new Date(
      session.grant.cleanupGracePeriodExpiresAt
    ).getTime();

    const isProvisioningOp =
      operationType === "CREATE_VOLUME" || operationType === "RUN_CONTAINER";

    if (isProvisioningOp && now > provisioningExpiresAt) {
      throw new OperatorAuthorizationError(
        "Provisioning authorization window expired; new resource creation is blocked",
        "PROVISIONING_AUTHORIZATION_EXPIRED"
      );
    }

    const isTeardownOp =
      operationType === "STOP_CONTAINER" ||
      operationType === "REMOVE_CONTAINER" ||
      operationType === "REMOVE_VOLUME" ||
      operationType === "PURGE_SECRETS";

    if (isTeardownOp && now > cleanupGracePeriodExpiresAt) {
      throw new OperatorAuthorizationError(
        "Cleanup grace period expired; destructive operations are blocked",
        "CLEANUP_AUTHORIZATION_EXPIRED"
      );
    }
  }

  /**
   * Validates target resource parameters against session claims, discriminated union schema,
   * control-character rejection, and signed session run identity binding.
   *
   * IMPORTANT: Signed naming scope validation is strictly logical and cryptographic authorization
   * within this in-memory foundation. It is NOT physical Docker daemon ownership proof.
   * Independent Docker post-creation ownership verification belongs to the physical controller.
   */
  validateOperationScope(
    session: VerifiedAuthorizationSession,
    scopeInput: unknown
  ): asserts scopeInput is AuthorizedOperationScope {
    this.assertSessionAuthentic(session);

    const parseResult = authorizedOperationScopeSchema.safeParse(scopeInput);
    if (!parseResult.success) {
      throw new OperatorAuthorizationError(
        "Target resource parameters do not match authorized operation scope",
        "SCOPE_MISMATCH"
      );
    }
    const scope = parseResult.data;

    if (scope.operationType === "PURGE_SECRETS") {
      throw new OperatorAuthorizationError(
        "PURGE_SECRETS claim admission is disabled in this increment until a canonical secret path ownership contract is approved; path syntax alone never grants deletion authority",
        "SECRET_PATH_OWNERSHIP_UNVERIFIED"
      );
    }

    // Strict signed run identity binding
    const expectedRunId = session.grant.runId;
    const expectedVolumeName = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${expectedRunId}`;
    const expectedContainerName = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${expectedRunId}`;

    if (scope.operationType === "CREATE_VOLUME" || scope.operationType === "REMOVE_VOLUME") {
      if (scope.volumeName !== expectedVolumeName) {
        throw new OperatorAuthorizationError(
          "Target resource volumeName does not match signed session run binding",
          "SCOPE_MISMATCH"
        );
      }
    } else if (scope.operationType === "RUN_CONTAINER") {
      if (scope.containerName !== expectedContainerName) {
        throw new OperatorAuthorizationError(
          "Target resource containerName does not match signed session run binding",
          "SCOPE_MISMATCH"
        );
      }
      if (scope.volumeName !== expectedVolumeName) {
        throw new OperatorAuthorizationError(
          "Target resource volumeName does not match signed session run binding",
          "SCOPE_MISMATCH"
        );
      }
      if (scope.immutableImageDigest !== session.grant.targetImmutableImageDigest) {
        throw new OperatorAuthorizationError(
          "Target resource parameters do not match authorized operation scope",
          "SCOPE_MISMATCH"
        );
      }
    } else if (scope.operationType === "STOP_CONTAINER" || scope.operationType === "REMOVE_CONTAINER") {
      if (scope.containerName !== expectedContainerName) {
        throw new OperatorAuthorizationError(
          "Target resource containerName does not match signed session run binding",
          "SCOPE_MISMATCH"
        );
      }
    }
  }
}

// =========================================================================
// SECTION VIII: IN-MEMORY DISPATCH CLAIM LEDGER
// =========================================================================

// Private binding stored in ledger-instance WeakMap; public fields are never trusted alone
interface InternalTransitionAuthorityBinding {
  readonly claimId: string;
  readonly sessionId: string;
  readonly ticketId: string;
}

export interface ClaimDispatchParams {
  readonly session: VerifiedAuthorizationSession;
  readonly scope: unknown;
  readonly resourceGeneration: number;
  readonly dispatchClaimId?: string | undefined;
}

export class InMemoryDispatchClaimLedger {
  private readonly _authorizer: OperatorAuthorizer;
  private readonly _storage?: InMemoryDispatchClaimLedgerStorage | undefined;
  private readonly _claimsById = new Map<string, DispatchClaim>();
  private readonly _claimIdByIdempotencyKey = new Map<string, string>();
  private readonly _mutex = new AsyncKeyMutex();
  private readonly _sessionLatches = new Set<string>();
  private readonly _storageUncertainSessions = new Set<string>();
  private readonly _sessionTargetRunSuffixes = new Map<string, string>();
  private readonly _issuedAuthorities = new WeakMap<
    object,
    Readonly<InternalTransitionAuthorityBinding>
  >();

  constructor(
    authorizer: OperatorAuthorizer,
    storage?: InMemoryDispatchClaimLedgerStorage
  ) {
    this._authorizer = authorizer;
    this._storage = storage;
  }

  get activeMutexCount(): number {
    return this._mutex.activeMutexCount;
  }

  getQueuedOperationCount(sessionId: string): number {
    return this._mutex.getQueueDepth(`session:${sessionId}`);
  }

  /**
   * Claims an individual physical dispatch within an authorized session.
   *
   * Enforces atomic admission inside the session lock:
   * 1. Verified instance-bound session provenance via authorizer.
   * 2. Scope validation (runtime schema, naming rules, cross-run check, secret path check).
   * 3. Current permission, expiration, and revocation rechecked inside lock.
   * 4. Session run-suffix binding preventing target substitution.
   * 5. Permanent uncertainty latch check (latched session rejects all claims).
   * 6. Idempotency and duplicate claimId checks.
   * 7. Storage persistence: rollback on CONFIRMED_NOT_WRITTEN, permanent latch on WRITE_OUTCOME_UNKNOWN.
   */
  async claimDispatch(params: ClaimDispatchParams): Promise<ClaimDispatchResult> {
    const { session, scope, resourceGeneration } = params;

    const sessionLockKey = `session:${session.grant.sessionId}`;

    return await this._mutex.runExclusive(sessionLockKey, async () => {
      // 1. Verify instance-bound session provenance inside mutex
      this._authorizer.assertSessionAuthentic(session);

      // 2. Validate operation scope inside mutex
      this._authorizer.validateOperationScope(session, scope);

      // 3. Verify current permission, expiry, and revocation inside mutex
      await this._authorizer.assertOperationAuthorized(session, scope.operationType);

      // 4. Validate resource generation
      if (
        !Number.isInteger(resourceGeneration) ||
        !Number.isFinite(resourceGeneration) ||
        resourceGeneration < 1
      ) {
        throw new OperatorAuthorizationError(
          "Invalid resourceGeneration: must be a positive finite integer >= 1",
          "INVALID_RESOURCE_GENERATION"
        );
      }

      const targetResourceIdentity = deriveCanonicalTargetIdentity(scope);

      // 5. Enforce session-bound run suffix to prevent cross-run target substitution
      const runSuffix = extractRunSuffix(scope);
      let isFirstSuffixBinding = false;
      if (runSuffix) {
        const boundSuffix = this._sessionTargetRunSuffixes.get(session.grant.sessionId);
        if (boundSuffix && boundSuffix !== runSuffix) {
          throw new OperatorAuthorizationError(
            "Target resource parameters do not match authorized operation scope",
            "SCOPE_MISMATCH"
          );
        }
        if (!boundSuffix) {
          this._sessionTargetRunSuffixes.set(session.grant.sessionId, runSuffix);
          isFirstSuffixBinding = true;
        }
      }

      // 6. Check session latch (set when any claim enters OUTCOME_UNKNOWN or BLOCKED from uncertainty)
      if (
        this._sessionLatches.has(session.grant.sessionId) ||
        this._storageUncertainSessions.has(session.grant.sessionId)
      ) {
        throw new OperatorAuthorizationError(
          "Cannot claim new dispatch: session is permanently latched due to prior uncertain outcome",
          "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED"
        );
      }

      // 7. Check existing claims in session for any unresolved outcome, OUTCOME_UNKNOWN history, or post-boundary BLOCKED
      const sessionClaims = await this.listClaims(session.grant.sessionId);
      const latchedClaim = sessionClaims.find((c) => {
        if (c.status === "OUTCOME_UNKNOWN" || c.status === "DISPATCH_BOUNDARY_ENTERED") {
          return true;
        }
        return c.transitionHistory.some(
          (t) =>
            t.fromStatus === "OUTCOME_UNKNOWN" ||
            t.toStatus === "OUTCOME_UNKNOWN" ||
            (t.fromStatus === "DISPATCH_BOUNDARY_ENTERED" && t.toStatus === "BLOCKED")
        );
      });

      if (latchedClaim) {
        this._sessionLatches.add(session.grant.sessionId);
        throw new OperatorAuthorizationError(
          "Cannot claim new dispatch: session has an unresolved or safety-latched claim",
          "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED"
        );
      }

      const claimId = params.dispatchClaimId ?? crypto.randomUUID();
      if (!z.string().uuid().safeParse(claimId).success) {
        throw new OperatorAuthorizationError(
          "dispatchClaimId must be a valid UUID",
          "INVALID_CLAIM_ID"
        );
      }

      // 8. Check duplicate dispatch claim ID
      if (this._claimsById.has(claimId)) {
        throw new OperatorAuthorizationError(
          "dispatchClaimId has already been used",
          "DUPLICATE_DISPATCH_CLAIM_ID"
        );
      }

      // 9. Check duplicate logical operation (idempotency key collision)
      const idempotencyKey = computeIdempotencyKey(
        session.grant.sessionId,
        scope.operationType,
        resourceGeneration,
        targetResourceIdentity
      );

      const existingClaimId = this._claimIdByIdempotencyKey.get(idempotencyKey);
      if (existingClaimId) {
        throw new OperatorAuthorizationError(
          "Duplicate logical operation rejected: operation is already claimed in this session and generation",
          "DUPLICATE_LOGICAL_OPERATION_REJECTED"
        );
      }

      const operationIdentity: DispatchOperationIdentity = Object.freeze({
        sessionId: session.grant.sessionId,
        ticketId: session.grant.ticketId,
        operationType: scope.operationType,
        resourceGeneration,
        targetResourceIdentity,
        idempotencyKey,
      });

      const nowIso = new Date().toISOString();
      const initialTransition: ClaimTransitionRecord = Object.freeze({
        fromStatus: "UNCLAIMED",
        toStatus: "CLAIMED",
        timestamp: nowIso,
        details: "Dispatch claimed in memory ledger",
      });

      const newClaim: DispatchClaim = Object.freeze({
        claimId,
        operation: operationIdentity,
        status: "CLAIMED",
        claimedAt: nowIso,
        transitionHistory: Object.freeze([initialTransition]),
      });

      // Optimistic in-memory update
      this._claimsById.set(claimId, newClaim);
      this._claimIdByIdempotencyKey.set(idempotencyKey, claimId);

      // Storage update with failure classification
      if (this._storage) {
        try {
          await this._storage.saveClaim(newClaim);
        } catch (err: unknown) {
          if (err instanceof LedgerStorageError && err.writeOutcome === "CONFIRMED_NOT_WRITTEN") {
            // Confirmed no-write: safe in-memory rollback
            this._claimsById.delete(claimId);
            this._claimIdByIdempotencyKey.delete(idempotencyKey);
            if (isFirstSuffixBinding) {
              this._sessionTargetRunSuffixes.delete(session.grant.sessionId);
            }
            throw new OperatorAuthorizationError(
              "Storage adapter confirmed write rejected before persistence",
              "STORAGE_ADAPTER_ERROR"
            );
          }
          // Write outcome unknown or unclassified exception: FAIL CLOSED
          // Retain claim record, retain suffix binding, and set permanent uncertainty latch
          this._sessionLatches.add(session.grant.sessionId);
          this._storageUncertainSessions.add(session.grant.sessionId);
          throw new OperatorAuthorizationError(
            "Storage write outcome is unknown; session is permanently latched",
            "STORAGE_WRITE_UNCERTAIN"
          );
        }
      }

      const authority: DispatchTransitionAuthority = Object.freeze({
        claimId,
        sessionId: session.grant.sessionId,
        ticketId: session.grant.ticketId,
      });
      this._issuedAuthorities.set(
        authority,
        Object.freeze({
          claimId,
          sessionId: session.grant.sessionId,
          ticketId: session.grant.ticketId,
        })
      );

      return Object.freeze({
        claim: newClaim,
        transitionAuthority: authority,
      });
    });
  }

  /**
   * Advances the status of an existing dispatch claim in accordance with state machine rules.
   *
   * Requires opaque DispatchTransitionAuthority registered in this ledger's private WeakMap.
   * Synchronized under session lock. Re-reads current claim and revalidates authority inside mutex.
   * Permits OUTCOME_UNKNOWN -> BLOCKED administrative terminalization while keeping session permanently latched.
   */
  async transitionClaim(
    authority: DispatchTransitionAuthority,
    targetStatus: DispatchClaimStatus,
    details?: string
  ): Promise<DispatchClaim> {
    if (typeof authority !== "object" || authority === null) {
      throw new OperatorAuthorizationError(
        "Unauthorized transition authority: invalid authority reference",
        "UNAUTHORIZED_TRANSITION_AUTHORITY"
      );
    }

    const binding = this._issuedAuthorities.get(authority);
    if (
      !binding ||
      authority.claimId !== binding.claimId ||
      authority.sessionId !== binding.sessionId ||
      authority.ticketId !== binding.ticketId
    ) {
      throw new OperatorAuthorizationError(
        "Unauthorized transition authority: authority was not issued by this ledger or was tampered with",
        "UNAUTHORIZED_TRANSITION_AUTHORITY"
      );
    }

    const sessionLockKey = `session:${binding.sessionId}`;

    return await this._mutex.runExclusive(sessionLockKey, async () => {
      // Re-verify private binding inside session lock
      const currentBinding = this._issuedAuthorities.get(authority);
      if (
        !currentBinding ||
        currentBinding !== binding ||
        authority.claimId !== currentBinding.claimId ||
        authority.sessionId !== currentBinding.sessionId ||
        authority.ticketId !== currentBinding.ticketId
      ) {
        throw new OperatorAuthorizationError(
          "Unauthorized transition authority: authority failed verification inside session lock",
          "UNAUTHORIZED_TRANSITION_AUTHORITY"
        );
      }

      // 1. Re-read the current claim inside the session mutex using private binding
      const currentClaim = this._claimsById.get(currentBinding.claimId);
      if (!currentClaim) {
        throw new OperatorAuthorizationError(
          "Claim ID not found in ledger",
          "CLAIM_NOT_FOUND"
        );
      }

      // 2. Revalidate private binding against current claim inside mutex
      if (
        currentBinding.sessionId !== currentClaim.operation.sessionId ||
        currentBinding.ticketId !== currentClaim.operation.ticketId ||
        currentBinding.claimId !== currentClaim.claimId
      ) {
        throw new OperatorAuthorizationError(
          "Transition authority does not match target claim session",
          "UNAUTHORIZED_TRANSITION_AUTHORITY"
        );
      }

      // 3. Check permanent storage write uncertainty latch
      if (this._storageUncertainSessions.has(currentClaim.operation.sessionId)) {
        throw new OperatorAuthorizationError(
          "Session is permanently latched due to prior uncertain storage outcome",
          "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED"
        );
      }

      // 4. Reconcile permanent session latch with OUTCOME_UNKNOWN -> BLOCKED terminalization
      if (this._sessionLatches.has(currentClaim.operation.sessionId)) {
        const isUncertainTerminalization =
          currentClaim.status === "OUTCOME_UNKNOWN" &&
          (targetStatus === "BLOCKED" || targetStatus === "OUTCOME_UNKNOWN");
        const isAlreadyBlockedIdempotent =
          currentClaim.status === "BLOCKED" && targetStatus === "BLOCKED";

        if (!isUncertainTerminalization && !isAlreadyBlockedIdempotent) {
          if (currentClaim.status === "OUTCOME_UNKNOWN") {
            throw new OperatorAuthorizationError(
              "Cannot transition claim from OUTCOME_UNKNOWN: unknown outcomes can only transition to BLOCKED",
              "UNKNOWN_OUTCOME_RETRIAL_BLOCKED"
            );
          }
          throw new OperatorAuthorizationError(
            "Session is permanently latched due to prior uncertain outcome",
            "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED"
          );
        }
      }

      // 5. Idempotent return if already in target status
      if (currentClaim.status === targetStatus) {
        return currentClaim;
      }

      // 6. Evaluate state transitions against CURRENT committed status
      if (!canTransitionClaimStatus(currentClaim.status, targetStatus)) {
        if (currentClaim.status === "OUTCOME_UNKNOWN") {
          throw new OperatorAuthorizationError(
            "Cannot transition claim from OUTCOME_UNKNOWN: unknown outcomes can only transition to BLOCKED",
            "UNKNOWN_OUTCOME_RETRIAL_BLOCKED"
          );
        }
        throw new OperatorAuthorizationError(
          "Illegal claim status transition",
          "ILLEGAL_CLAIM_TRANSITION"
        );
      }

      const nowIso = new Date().toISOString();
      const transitionRecord: ClaimTransitionRecord = Object.freeze({
        fromStatus: currentClaim.status,
        toStatus: targetStatus,
        timestamp: nowIso,
        details,
      });

      // 7. Construct transition history from the latest committed state
      const updatedClaim: DispatchClaim = Object.freeze({
        ...currentClaim,
        status: targetStatus,
        transitionHistory: Object.freeze([
          ...currentClaim.transitionHistory,
          transitionRecord,
        ]),
      });

      // 8. Latch session if entering OUTCOME_UNKNOWN or BLOCKED from uncertainty or dispatch boundary (never cleared)
      if (
        targetStatus === "OUTCOME_UNKNOWN" ||
        (targetStatus === "BLOCKED" &&
          (currentClaim.status === "OUTCOME_UNKNOWN" ||
            currentClaim.status === "DISPATCH_BOUNDARY_ENTERED"))
      ) {
        this._sessionLatches.add(currentClaim.operation.sessionId);
      }

      // 9. Optimistic in-memory update
      this._claimsById.set(currentBinding.claimId, updatedClaim);

      // 10. Storage update with failure classification
      if (this._storage) {
        try {
          await this._storage.saveClaim(updatedClaim);
        } catch (err: unknown) {
          if (err instanceof LedgerStorageError && err.writeOutcome === "CONFIRMED_NOT_WRITTEN") {
            // Revert in-memory status to previous committed state
            this._claimsById.set(currentBinding.claimId, currentClaim);
            throw new OperatorAuthorizationError(
              "Storage adapter confirmed write rejected before persistence",
              "STORAGE_ADAPTER_ERROR"
            );
          }
          // Write outcome unknown or unclassified exception: Latch session permanently!
          this._sessionLatches.add(currentClaim.operation.sessionId);
          this._storageUncertainSessions.add(currentClaim.operation.sessionId);
          throw new OperatorAuthorizationError(
            "Storage transition write outcome is unknown; session is permanently latched",
            "STORAGE_WRITE_UNCERTAIN"
          );
        }
      }

      return updatedClaim;
    });
  }

  async getClaim(claimId: string): Promise<DispatchClaim | undefined> {
    return this._claimsById.get(claimId);
  }

  async getClaimByIdempotencyKey(
    idempotencyKey: string
  ): Promise<DispatchClaim | undefined> {
    const claimId = this._claimIdByIdempotencyKey.get(idempotencyKey);
    if (!claimId) return undefined;
    return this._claimsById.get(claimId);
  }

  async listClaims(sessionId?: string): Promise<readonly DispatchClaim[]> {
    const all = Array.from(this._claimsById.values());
    if (!sessionId) {
      return Object.freeze(all);
    }
    return Object.freeze(all.filter((c) => c.operation.sessionId === sessionId));
  }
}
