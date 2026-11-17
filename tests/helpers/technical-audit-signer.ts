/**
 * OFFLINE TECHNICAL AUDIT REPORT SIGNING AND VERIFICATION UTILITY (Ed25519)
 *
 * TASK: EVII-04-COGNITIVE-02-C3-C2-SIG-01-R2
 *
 * Implements a bounded, isolated, offline utility for signing and verifying
 * technical audit reports using Ed25519 and SHA-256.
 *
 * ARCHITECTURAL SAFETY & ISOLATION INVARIANTS:
 * 1. STRICT SEPARATION FROM OPERATIONAL AUTHORIZATION:
 *    - Purpose is strictly 'TECHNICAL_AUDIT_REPORT_SIGNATURE'.
 *    - Execution authority is strictly 'NONE_AUDIT_ONLY'.
 *    - Never confers authority to create/run/stop/remove containers or volumes,
 *      connect to PostgreSQL, apply migrations, or activate Evidence Bridge.
 *    - Incompatible with OperatorAuthorizer and AuthorizationSessionGrantPayload.
 * 2. AUTHENTICATED KEY IDENTITY & DERIVATION:
 *    - keyId is derived deterministically from the SHA-256 fingerprint of the
 *      SPKI DER encoding of the Ed25519 public key.
 *    - keyId is bound INSIDE the signed canonical payload and envelope.
 *    - Verifier cryptographically verifies keyId match against the actual public key.
 * 3. DETERMINISTIC CANONICAL ENVELOPE & CLOSED SCHEMAS:
 *    - Closed schemas (.strict()) reject any unexpected or smuggled properties.
 *    - Document integrity is anchored by SHA-256 of the exact original document bytes.
 *    - Supports binary Uint8Array/Buffer and raw UTF-8 string without normalization.
 *    - Canonical payload binds phaseId, auditName, commitHead, dictamen,
 *      documentSha256, keyId, issuedAt, and context metadata.
 *    - Re-canonicalization enforcement rejects whitespace, key-order, or
 *      duplicate-key tampering.
 * 4. PUBLIC KEY BOUNDARY & FAIL-CLOSED INPUT HANDLING:
 *    - Verification strictly requires public key material and explicitly rejects
 *      private key PEMs and private KeyObjects.
 *    - Validates document inputs fail-closed returning typed diagnostic errors
 *      without unhandled runtime exceptions.
 * 5. STRICT TYPE SAFETY:
 *    - Zero 'as any', 'as unknown as', '@ts-ignore', '@ts-expect-error', or
 *      eslint suppressions.
 */

import crypto from "node:crypto";
import { z } from "zod";

// =========================================================================
// SECTION I: CONSTANTS & PROTOCOL SPECIFICATION
// =========================================================================

export const AUDIT_SIGNATURE_SCHEMA_VERSION = "buholex-audit-sig-v1.1" as const;
export const AUDIT_SIGNATURE_ALGORITHM = "Ed25519" as const;
export const AUDIT_DIGEST_ALGORITHM = "SHA-256" as const;
export const AUDIT_SIGNATURE_PURPOSE = "TECHNICAL_AUDIT_REPORT_SIGNATURE" as const;
export const AUDIT_EXECUTION_AUTHORITY = "NONE_AUDIT_ONLY" as const;
export const AUDIT_KEY_ID_PREFIX = "ed25519-spki-sha256:" as const;

export class TechnicalAuditSignerError extends Error {
  readonly diagnosticCode: string;

  constructor(message: string, diagnosticCode: string) {
    super(`[${diagnosticCode}] ${message}`);
    this.name = "TechnicalAuditSignerError";
    this.diagnosticCode = diagnosticCode;
    Object.setPrototypeOf(this, TechnicalAuditSignerError.prototype);
  }
}

// =========================================================================
// SECTION II: SCHEMAS & INTERFACES (STRICT / CLOSED)
// =========================================================================

export interface TechnicalAuditDocument {
  readonly phaseId: string;
  readonly auditName: string;
  readonly dictamen: string;
  readonly commitHead: string;
  readonly issuedAt?: string | undefined;
  readonly documentContent: string | Uint8Array;
}

export const technicalAuditDocumentSchema = z
  .object({
    phaseId: z
      .string()
      .min(3)
      .max(128)
      .regex(/^[a-zA-Z0-9_\-\.:]+$/, "phaseId contains invalid characters"),
    auditName: z.string().min(3).max(256),
    dictamen: z
      .string()
      .min(3)
      .max(128)
      .regex(/^[A-Z0-9_]+$/, "dictamen must be uppercase alphanumeric and underscores"),
    commitHead: z
      .string()
      .regex(/^[a-fA-F0-9]{40}$/, "commitHead must be a 40-character hexadecimal Git commit SHA"),
    issuedAt: z.string().datetime({ offset: true }).optional(),
    documentContent: z.custom<string | Uint8Array>((val) => {
      if (typeof val === "string") return val.length > 0;
      if (val instanceof Uint8Array || Buffer.isBuffer(val)) return val.length > 0;
      return false;
    }, "documentContent must be a non-empty string or Uint8Array/Buffer"),
  })
  .strict();

export interface AuditSignatureContext {
  readonly repositoryCanonical: string;
  readonly branch: string;
  readonly signerRole: string;
  readonly notes?: string | undefined;
}

export const auditSignatureContextSchema = z
  .object({
    repositoryCanonical: z.string().min(1).max(256),
    branch: z.string().min(1).max(128),
    signerRole: z.string().min(1).max(128),
    notes: z.string().max(1024).optional(),
  })
  .strict();

export interface CanonicalAuditSignaturePayload {
  readonly schemaVersion: typeof AUDIT_SIGNATURE_SCHEMA_VERSION;
  readonly purpose: typeof AUDIT_SIGNATURE_PURPOSE;
  readonly executionAuthority: typeof AUDIT_EXECUTION_AUTHORITY;
  readonly phaseId: string;
  readonly auditName: string;
  readonly commitHead: string;
  readonly dictamen: string;
  readonly documentSha256: string;
  readonly keyId: string;
  readonly issuedAt: string;
  readonly context: AuditSignatureContext;
}

export const canonicalAuditSignaturePayloadSchema = z
  .object({
    schemaVersion: z.literal(AUDIT_SIGNATURE_SCHEMA_VERSION),
    purpose: z.literal(AUDIT_SIGNATURE_PURPOSE),
    executionAuthority: z.literal(AUDIT_EXECUTION_AUTHORITY),
    phaseId: z
      .string()
      .min(3)
      .max(128)
      .regex(/^[a-zA-Z0-9_\-\.:]+$/),
    auditName: z.string().min(3).max(256),
    commitHead: z.string().regex(/^[a-fA-F0-9]{40}$/),
    dictamen: z
      .string()
      .min(3)
      .max(128)
      .regex(/^[A-Z0-9_]+$/),
    documentSha256: z
      .string()
      .regex(/^[a-fA-F0-9]{64}$/, "documentSha256 must be a 64-character hexadecimal SHA-256 digest"),
    keyId: z
      .string()
      .regex(/^ed25519-spki-sha256:[a-fA-F0-9]{64}$/, "keyId must be ed25519-spki-sha256:<64-hex>"),
    issuedAt: z.string().datetime({ offset: true }),
    context: auditSignatureContextSchema,
  })
  .strict();

export interface TechnicalAuditSignatureEnvelope {
  readonly schemaVersion: typeof AUDIT_SIGNATURE_SCHEMA_VERSION;
  readonly purpose: typeof AUDIT_SIGNATURE_PURPOSE;
  readonly executionAuthority: typeof AUDIT_EXECUTION_AUTHORITY;
  readonly algorithm: typeof AUDIT_SIGNATURE_ALGORITHM;
  readonly digestAlgorithm: typeof AUDIT_DIGEST_ALGORITHM;
  readonly keyId: string;
  readonly canonicalPayloadJson: string;
  readonly signatureHex: string;
}

export const technicalAuditSignatureEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(AUDIT_SIGNATURE_SCHEMA_VERSION),
    purpose: z.literal(AUDIT_SIGNATURE_PURPOSE),
    executionAuthority: z.literal(AUDIT_EXECUTION_AUTHORITY),
    algorithm: z.literal(AUDIT_SIGNATURE_ALGORITHM),
    digestAlgorithm: z.literal(AUDIT_DIGEST_ALGORITHM),
    keyId: z
      .string()
      .regex(/^ed25519-spki-sha256:[a-fA-F0-9]{64}$/, "keyId must be ed25519-spki-sha256:<64-hex>"),
    canonicalPayloadJson: z.string().min(10, "canonicalPayloadJson cannot be empty"),
    signatureHex: z
      .string()
      .regex(/^[a-fA-F0-9]{128}$/, "signatureHex must be a 128-character hexadecimal Ed25519 signature"),
  })
  .strict();

// =========================================================================
// SECTION III: DETERMINISTIC KEY IDENTITY & DOCUMENT HASHING
// =========================================================================

/**
 * Derives the deterministic key identifier from an Ed25519 public key.
 *
 * Format: "ed25519-spki-sha256:" followed by the 64-character hexadecimal
 * SHA-256 fingerprint of the SubjectPublicKeyInfo (SPKI) DER representation.
 */
export function derivePublicKeyId(publicKey: crypto.KeyObject): string {
  if (publicKey.type !== "public") {
    throw new TechnicalAuditSignerError(
      "Key must be a public key to derive keyId",
      "PUBLIC_KEY_INVALID"
    );
  }
  if (publicKey.asymmetricKeyType !== "ed25519") {
    throw new TechnicalAuditSignerError(
      `Unsupported key algorithm '${publicKey.asymmetricKeyType ?? "unknown"}': expected 'ed25519'`,
      "ALGORITHM_MISMATCH"
    );
  }
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const sha256 = crypto.createHash("sha256").update(spkiDer).digest("hex");
  return `${AUDIT_KEY_ID_PREFIX}${sha256}`;
}

/**
 * Computes the exact SHA-256 hexadecimal digest of original document bytes.
 *
 * For binary Uint8Array or Buffer, digests the raw bytes directly without conversion.
 * For string, encodes directly to UTF-8 bytes without normalization (LF/CRLF, BOM, Unicode NFC/NFD
 * are strictly preserved as-is).
 *
 * Fails closed with TechnicalAuditSignerError if content is null, undefined, or unsupported.
 */
export function computeDocumentSha256(content: unknown): string {
  if (typeof content === "string") {
    return crypto.createHash("sha256").update(Buffer.from(content, "utf8")).digest("hex");
  }
  if (content instanceof Uint8Array || Buffer.isBuffer(content)) {
    return crypto.createHash("sha256").update(content).digest("hex");
  }
  throw new TechnicalAuditSignerError(
    "Document content must be a non-empty string or Uint8Array/Buffer",
    "INVALID_DOCUMENT_INPUT"
  );
}

/**
 * Deterministically serializes a canonical audit signature payload with sorted keys.
 * Enforces lexicographical key ordering and strict JSON representation to avoid
 * serialization ambiguity.
 */
export function canonicalizeAuditPayload(payload: CanonicalAuditSignaturePayload): string {
  const sortedContext: Record<string, unknown> = {
    branch: payload.context.branch,
  };
  if (payload.context.notes !== undefined) {
    sortedContext.notes = payload.context.notes;
  }
  sortedContext.repositoryCanonical = payload.context.repositoryCanonical;
  sortedContext.signerRole = payload.context.signerRole;

  const sortedRoot: Record<string, unknown> = {
    auditName: payload.auditName,
    commitHead: payload.commitHead.toLowerCase(),
    context: sortedContext,
    dictamen: payload.dictamen,
    documentSha256: payload.documentSha256.toLowerCase(),
    executionAuthority: payload.executionAuthority,
    issuedAt: payload.issuedAt,
    keyId: payload.keyId,
    phaseId: payload.phaseId,
    purpose: payload.purpose,
    schemaVersion: payload.schemaVersion,
  };

  return JSON.stringify(sortedRoot);
}

// =========================================================================
// SECTION IV: SIGNING OPERATIONS
// =========================================================================

export interface SignAuditReportOptions {
  readonly document: TechnicalAuditDocument;
  readonly privateKey: crypto.KeyObject | string | unknown;
  readonly keyId?: string | undefined;
  readonly passphrase?: string | undefined;
  readonly context?: Partial<AuditSignatureContext> | Record<string, unknown> | undefined;
  readonly issuedAt?: string | undefined;
}

/**
 * Signs a technical audit report using an Ed25519 private key.
 *
 * SAFETY INVARIANTS:
 * 1. Derives public key and keyId deterministically from private key.
 * 2. If caller passes explicit keyId, verifies exact match with derived keyId.
 * 3. Incorporates derived keyId into the signed canonical payload.
 * 4. Fully validates canonical payload against canonicalAuditSignaturePayloadSchema
 *    prior to serialization and signing.
 * 5. Returns a detached signature envelope with closed schema.
 * 6. Never exposes or logs private key material or passphrases.
 */
export function signAuditReport(options: SignAuditReportOptions): TechnicalAuditSignatureEnvelope {
  // 1. Validate document input
  const docResult = technicalAuditDocumentSchema.safeParse(options.document);
  if (!docResult.success) {
    throw new TechnicalAuditSignerError(
      `Invalid technical audit document: ${docResult.error.issues[0]?.message ?? "validation failed"}`,
      "DOCUMENT_VALIDATION_FAILED"
    );
  }
  const doc = docResult.data;

  // 2. Resolve and validate private key object
  let privateKeyObject: crypto.KeyObject;
  try {
    if (typeof options.privateKey === "string") {
      if (options.privateKey.trim().length === 0) {
        throw new Error("Private key string is empty");
      }
      if (options.passphrase !== undefined) {
        privateKeyObject = crypto.createPrivateKey({
          key: options.privateKey,
          format: "pem",
          passphrase: options.passphrase,
        });
      } else {
        privateKeyObject = crypto.createPrivateKey(options.privateKey);
      }
    } else if (options.privateKey instanceof crypto.KeyObject) {
      privateKeyObject = options.privateKey;
    } else {
      throw new Error("Private key must be a PEM string or crypto.KeyObject");
    }
  } catch {
    throw new TechnicalAuditSignerError(
      "Failed to resolve private key: must be a valid Ed25519 private key",
      "PRIVATE_KEY_INVALID"
    );
  }

  if (privateKeyObject.type !== "private") {
    throw new TechnicalAuditSignerError(
      "Supplied key is not a private key",
      "PRIVATE_KEY_INVALID"
    );
  }

  if (privateKeyObject.asymmetricKeyType !== "ed25519") {
    throw new TechnicalAuditSignerError(
      `Unsupported key algorithm '${privateKeyObject.asymmetricKeyType ?? "unknown"}': strictly required 'ed25519'`,
      "ALGORITHM_UNSUPPORTED"
    );
  }

  // 3. Derive public key and deterministic keyId
  let derivedPublicKey: crypto.KeyObject;
  try {
    derivedPublicKey = crypto.createPublicKey(privateKeyObject);
  } catch {
    throw new TechnicalAuditSignerError(
      "Failed to derive public key from private key",
      "PUBLIC_KEY_DERIVATION_FAILED"
    );
  }

  const derivedKeyId = derivePublicKeyId(derivedPublicKey);

  // If explicit keyId supplied, require exact match
  if (options.keyId !== undefined && options.keyId !== derivedKeyId) {
    throw new TechnicalAuditSignerError(
      `Supplied keyId '${options.keyId}' does not match derived public key fingerprint '${derivedKeyId}'`,
      "KEY_ID_MISMATCH"
    );
  }

  // 4. Compute document digest on raw original bytes
  const documentSha256 = computeDocumentSha256(doc.documentContent);

  // 5. Construct and validate canonical payload before signing
  if (
    doc.issuedAt !== undefined &&
    options.issuedAt !== undefined &&
    doc.issuedAt !== options.issuedAt
  ) {
    throw new TechnicalAuditSignerError(
      `Document issuedAt '${doc.issuedAt}' does not match options.issuedAt '${options.issuedAt}'`,
      "ISSUED_AT_MISMATCH"
    );
  }

  const effectiveIssuedAt = doc.issuedAt ?? options.issuedAt ?? new Date().toISOString();

  // Validate context using auditSignatureContextSchema
  const rawContext = {
    repositoryCanonical: options.context?.repositoryCanonical ?? "C:\\Projects\\Buholex-rev\\WebBuholex",
    branch: options.context?.branch ?? "main",
    signerRole: options.context?.signerRole ?? "TECHNICAL_AUDITOR",
    notes: options.context?.notes,
    ...options.context,
  };

  const contextValidation = auditSignatureContextSchema.safeParse(rawContext);
  if (!contextValidation.success) {
    throw new TechnicalAuditSignerError(
      `Invalid audit context: ${contextValidation.error.issues[0]?.message ?? "context validation failed"}`,
      "INVALID_PAYLOAD_STRUCTURE"
    );
  }

  const canonicalPayload: CanonicalAuditSignaturePayload = {
    schemaVersion: AUDIT_SIGNATURE_SCHEMA_VERSION,
    purpose: AUDIT_SIGNATURE_PURPOSE,
    executionAuthority: AUDIT_EXECUTION_AUTHORITY,
    phaseId: doc.phaseId,
    auditName: doc.auditName,
    commitHead: doc.commitHead.toLowerCase(),
    dictamen: doc.dictamen,
    documentSha256: documentSha256.toLowerCase(),
    keyId: derivedKeyId,
    issuedAt: effectiveIssuedAt,
    context: contextValidation.data,
  };

  // Enforce full schema validation prior to serialization (Section IV)
  const payloadValidation = canonicalAuditSignaturePayloadSchema.safeParse(canonicalPayload);
  if (!payloadValidation.success) {
    throw new TechnicalAuditSignerError(
      `Invalid canonical payload structure: ${payloadValidation.error.issues[0]?.message ?? "validation failed"}`,
      "INVALID_PAYLOAD_STRUCTURE"
    );
  }

  const canonicalPayloadJson = canonicalizeAuditPayload(payloadValidation.data);

  // 6. Sign canonical payload bytes using Ed25519
  let signatureBuffer: Buffer;
  try {
    signatureBuffer = crypto.sign(
      null,
      Buffer.from(canonicalPayloadJson, "utf8"),
      privateKeyObject
    );
  } catch {
    throw new TechnicalAuditSignerError(
      "Cryptographic signing operation failed",
      "SIGNING_OPERATION_FAILED"
    );
  }

  const signatureHex = signatureBuffer.toString("hex");

  const envelope: TechnicalAuditSignatureEnvelope = {
    schemaVersion: AUDIT_SIGNATURE_SCHEMA_VERSION,
    purpose: AUDIT_SIGNATURE_PURPOSE,
    executionAuthority: AUDIT_EXECUTION_AUTHORITY,
    algorithm: AUDIT_SIGNATURE_ALGORITHM,
    digestAlgorithm: AUDIT_DIGEST_ALGORITHM,
    keyId: derivedKeyId,
    canonicalPayloadJson,
    signatureHex,
  };

  // Final envelope validation
  technicalAuditSignatureEnvelopeSchema.parse(envelope);

  return envelope;
}

// =========================================================================
// SECTION V: VERIFICATION OPERATIONS
// =========================================================================

export interface ExpectedAuditConstraints {
  readonly expectedPhaseId?: string | undefined;
  readonly expectedCommitHead?: string | undefined;
  readonly expectedDictamen?: string | undefined;
  readonly expectedKeyId?: string | undefined;
  readonly expectedIssuedAt?: string | undefined;
}

export interface VerifyAuditSignatureOptions {
  readonly envelope: TechnicalAuditSignatureEnvelope | Record<string, unknown>;
  readonly document: TechnicalAuditDocument | string | Uint8Array | unknown;
  readonly publicKey: crypto.KeyObject | string | unknown;
  readonly expectedConstraints?: ExpectedAuditConstraints | undefined;
}

export interface AuditVerificationSuccess {
  readonly valid: true;
  readonly phaseId: string;
  readonly auditName: string;
  readonly commitHead: string;
  readonly dictamen: string;
  readonly documentSha256: string;
  readonly keyId: string;
  readonly issuedAt: string;
  readonly context: AuditSignatureContext;
}

export interface AuditVerificationFailure {
  readonly valid: false;
  readonly reason: string;
  readonly diagnosticCode: string;
}

export type AuditVerificationResult =
  | AuditVerificationSuccess
  | AuditVerificationFailure;

/**
 * Pure verification function for technical audit signatures.
 * Never throws on input verification failure; returns typed AuditVerificationResult.
 */
export function verifyAuditSignature(
  options: VerifyAuditSignatureOptions
): AuditVerificationResult {
  // 1. Fail-closed document input pre-validation (Section IX)
  if (options.document === null || options.document === undefined) {
    return {
      valid: false,
      reason: "Document input cannot be null or undefined",
      diagnosticCode: "INVALID_DOCUMENT_INPUT",
    };
  }

  // 2. Envelope schema validation (closed schema enforcement)
  const envelopeResult = technicalAuditSignatureEnvelopeSchema.safeParse(options.envelope);
  if (!envelopeResult.success) {
    return {
      valid: false,
      reason: `Envelope format invalid: ${envelopeResult.error.issues[0]?.message ?? "malformed envelope"}`,
      diagnosticCode: "ENVELOPE_SCHEMA_INVALID",
    };
  }
  const envelope = envelopeResult.data;

  // 3. Parse and validate canonical payload JSON (closed schema enforcement)
  let rawParsedPayload: unknown;
  try {
    rawParsedPayload = JSON.parse(envelope.canonicalPayloadJson);
  } catch {
    return {
      valid: false,
      reason: "canonicalPayloadJson is not valid JSON",
      diagnosticCode: "CANONICAL_PAYLOAD_UNPARSABLE",
    };
  }

  const payloadResult = canonicalAuditSignaturePayloadSchema.safeParse(rawParsedPayload);
  if (!payloadResult.success) {
    return {
      valid: false,
      reason: `Canonical payload schema mismatch: ${payloadResult.error.issues[0]?.message ?? "invalid payload"}`,
      diagnosticCode: "CANONICAL_PAYLOAD_INVALID",
    };
  }
  const payload = payloadResult.data;

  // 4. Strict canonical serialization integrity check (anti-ambiguity defense)
  const expectedCanonicalJson = canonicalizeAuditPayload(payload);
  if (expectedCanonicalJson !== envelope.canonicalPayloadJson) {
    return {
      valid: false,
      reason: "canonicalPayloadJson does not match strict deterministic serialization",
      diagnosticCode: "CANONICAL_SERIALIZATION_MISMATCH",
    };
  }

  // 5. Envelope keyId vs Payload keyId match
  if (envelope.keyId !== payload.keyId) {
    return {
      valid: false,
      reason: `Envelope keyId '${envelope.keyId}' does not match signed payload keyId '${payload.keyId}'`,
      diagnosticCode: "KEY_ID_MISMATCH",
    };
  }

  // 6. Document handling (structured metadata semantics vs raw content)
  let rawContent: unknown;

  const isStructured =
    typeof options.document === "object" &&
    options.document !== null &&
    !Array.isArray(options.document) &&
    !(options.document instanceof Uint8Array) &&
    !Buffer.isBuffer(options.document) &&
    "documentContent" in options.document;

  if (isStructured) {
    // Structured document: validate schema and contrast metadata (Section VII)
    const structuredDocResult = technicalAuditDocumentSchema.safeParse(options.document);
    if (!structuredDocResult.success) {
      return {
        valid: false,
        reason: `Structured document format invalid: ${structuredDocResult.error.issues[0]?.message ?? "validation failed"}`,
        diagnosticCode: "DOCUMENT_SCHEMA_INVALID",
      };
    }
    const doc = structuredDocResult.data;

    if (doc.phaseId !== payload.phaseId) {
      return {
        valid: false,
        reason: `Structured document phaseId '${doc.phaseId}' does not match signed payload phaseId '${payload.phaseId}'`,
        diagnosticCode: "PHASE_ID_MISMATCH",
      };
    }

    if (doc.commitHead.toLowerCase() !== payload.commitHead.toLowerCase()) {
      return {
        valid: false,
        reason: `Structured document commitHead '${doc.commitHead}' does not match signed payload commitHead '${payload.commitHead}'`,
        diagnosticCode: "COMMIT_HEAD_MISMATCH",
      };
    }

    if (doc.dictamen !== payload.dictamen) {
      return {
        valid: false,
        reason: `Structured document dictamen '${doc.dictamen}' does not match signed payload dictamen '${payload.dictamen}'`,
        diagnosticCode: "DICTAMEN_MISMATCH",
      };
    }

    if (doc.auditName !== payload.auditName) {
      return {
        valid: false,
        reason: `Structured document auditName '${doc.auditName}' does not match signed payload auditName '${payload.auditName}'`,
        diagnosticCode: "AUDIT_NAME_MISMATCH",
      };
    }

    if (doc.issuedAt !== undefined && doc.issuedAt !== payload.issuedAt) {
      return {
        valid: false,
        reason: `Structured document issuedAt '${doc.issuedAt}' does not match signed payload issuedAt '${payload.issuedAt}'`,
        diagnosticCode: "ISSUED_AT_MISMATCH",
      };
    }

    rawContent = doc.documentContent;
  } else {
    rawContent = options.document;
  }

  // 7. Document digest calculation and verification
  let actualSha256: string;
  try {
    actualSha256 = computeDocumentSha256(rawContent);
  } catch (caught) {
    const msg = caught instanceof Error ? caught.message : String(caught);
    return {
      valid: false,
      reason: `Failed to compute document hash: ${msg}`,
      diagnosticCode: "INVALID_DOCUMENT_INPUT",
    };
  }

  if (actualSha256.toLowerCase() !== payload.documentSha256.toLowerCase()) {
    return {
      valid: false,
      reason: `Document SHA-256 digest mismatch: expected '${payload.documentSha256}', computed '${actualSha256}'`,
      diagnosticCode: "DOCUMENT_DIGEST_MISMATCH",
    };
  }

  // 8. Public key boundary validation (Section VIII)
  if (options.publicKey === null || options.publicKey === undefined) {
    return {
      valid: false,
      reason: "Public key input cannot be null or undefined",
      diagnosticCode: "PUBLIC_KEY_INVALID",
    };
  }

  let publicKeyObject: crypto.KeyObject;
  try {
    if (typeof options.publicKey === "string") {
      const pemStr = options.publicKey.trim();
      // Explicitly reject private PEM representations
      if (
        pemStr.includes("PRIVATE KEY") ||
        pemStr.includes("ENCRYPTED PRIVATE KEY") ||
        pemStr.includes("EC PRIVATE KEY")
      ) {
        return {
          valid: false,
          reason: "Private key PEM supplied where public key was expected; rejected at public key boundary",
          diagnosticCode: "PUBLIC_KEY_INVALID",
        };
      }
      if (!pemStr.includes("-----BEGIN PUBLIC KEY-----")) {
        return {
          valid: false,
          reason: "Public key PEM must be an SPKI public key (-----BEGIN PUBLIC KEY-----)",
          diagnosticCode: "PUBLIC_KEY_INVALID",
        };
      }
      publicKeyObject = crypto.createPublicKey(pemStr);
    } else if (options.publicKey instanceof crypto.KeyObject) {
      publicKeyObject = options.publicKey;
    } else {
      return {
        valid: false,
        reason: "Public key must be an SPKI PEM string or crypto.KeyObject",
        diagnosticCode: "PUBLIC_KEY_INVALID",
      };
    }
  } catch {
    return {
      valid: false,
      reason: "Failed to parse public key material",
      diagnosticCode: "PUBLIC_KEY_INVALID",
    };
  }

  if (publicKeyObject.type !== "public") {
    return {
      valid: false,
      reason: "Configured key is not a public key",
      diagnosticCode: "PUBLIC_KEY_INVALID",
    };
  }

  if (publicKeyObject.asymmetricKeyType !== "ed25519") {
    return {
      valid: false,
      reason: `Unsupported public key algorithm '${publicKeyObject.asymmetricKeyType ?? "unknown"}'; expected 'ed25519'`,
      diagnosticCode: "ALGORITHM_MISMATCH",
    };
  }

  // 9. Public key identity verification against keyId
  let derivedPublicKeyId: string;
  try {
    derivedPublicKeyId = derivePublicKeyId(publicKeyObject);
  } catch {
    return {
      valid: false,
      reason: "Failed to compute public key fingerprint",
      diagnosticCode: "PUBLIC_KEY_INVALID",
    };
  }

  if (derivedPublicKeyId !== envelope.keyId) {
    return {
      valid: false,
      reason: `Public key fingerprint '${derivedPublicKeyId}' does not match envelope keyId '${envelope.keyId}'`,
      diagnosticCode: "KEY_ID_MISMATCH",
    };
  }

  // 10. Expected constraints checks
  const constraints = options.expectedConstraints;
  if (constraints) {
    if (constraints.expectedPhaseId !== undefined && payload.phaseId !== constraints.expectedPhaseId) {
      return {
        valid: false,
        reason: `Phase ID mismatch: expected '${constraints.expectedPhaseId}', got '${payload.phaseId}'`,
        diagnosticCode: "PHASE_ID_MISMATCH",
      };
    }

    if (
      constraints.expectedCommitHead !== undefined &&
      payload.commitHead.toLowerCase() !== constraints.expectedCommitHead.toLowerCase()
    ) {
      return {
        valid: false,
        reason: `Commit HEAD mismatch: expected '${constraints.expectedCommitHead}', got '${payload.commitHead}'`,
        diagnosticCode: "COMMIT_HEAD_MISMATCH",
      };
    }

    if (constraints.expectedDictamen !== undefined && payload.dictamen !== constraints.expectedDictamen) {
      return {
        valid: false,
        reason: `Dictamen mismatch: expected '${constraints.expectedDictamen}', got '${payload.dictamen}'`,
        diagnosticCode: "DICTAMEN_MISMATCH",
      };
    }

    if (constraints.expectedKeyId !== undefined && derivedPublicKeyId !== constraints.expectedKeyId) {
      return {
        valid: false,
        reason: `Key ID mismatch: expected '${constraints.expectedKeyId}', got '${derivedPublicKeyId}'`,
        diagnosticCode: "KEY_ID_MISMATCH",
      };
    }

    if (constraints.expectedIssuedAt !== undefined && payload.issuedAt !== constraints.expectedIssuedAt) {
      return {
        valid: false,
        reason: `Issued at mismatch: expected '${constraints.expectedIssuedAt}', got '${payload.issuedAt}'`,
        diagnosticCode: "ISSUED_AT_MISMATCH",
      };
    }
  }

  // 11. Cryptographic Ed25519 signature verification
  let isSignatureValid: boolean;
  try {
    isSignatureValid = crypto.verify(
      null,
      Buffer.from(envelope.canonicalPayloadJson, "utf8"),
      publicKeyObject,
      Buffer.from(envelope.signatureHex, "hex")
    );
  } catch {
    return {
      valid: false,
      reason: "Cryptographic signature evaluation failed",
      diagnosticCode: "SIGNATURE_VERIFICATION_FAILED",
    };
  }

  if (!isSignatureValid) {
    return {
      valid: false,
      reason: "Ed25519 digital signature verification failed for payload bytes",
      diagnosticCode: "SIGNATURE_VERIFICATION_FAILED",
    };
  }

  return {
    valid: true,
    phaseId: payload.phaseId,
    auditName: payload.auditName,
    commitHead: payload.commitHead,
    dictamen: payload.dictamen,
    documentSha256: payload.documentSha256,
    keyId: envelope.keyId,
    issuedAt: payload.issuedAt,
    context: payload.context,
  };
}

/**
 * Asserts that an audit signature is cryptographically valid and matches constraints.
 * Throws TechnicalAuditSignerError on failure.
 */
export function assertValidAuditSignature(
  options: VerifyAuditSignatureOptions
): AuditVerificationSuccess {
  const result = verifyAuditSignature(options);
  if (!result.valid) {
    throw new TechnicalAuditSignerError(result.reason, result.diagnosticCode);
  }
  return result;
}

// =========================================================================
// SECTION VI: TEST KEY GENERATION HELPER (EPHEMERAL / SYNTHETIC ONLY)
// =========================================================================

export interface EphemeralTestKeyPair {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
  readonly publicKey: crypto.KeyObject;
  readonly privateKey: crypto.KeyObject;
}

/**
 * Generates an ephemeral in-memory Ed25519 keypair for automated unit and security tests.
 *
 * WARNING:
 * STRICTLY FOR TESTING PURPOSES. NEVER USE FOR REAL PRODUCTION AUDIT SIGNING.
 * REAL OPERATOR PRIVATE KEYS MUST REMAIN EXTERNAL AND BE SUPPLIED INTERACTIVELY.
 */
export function generateEphemeralTestKeyPair(): EphemeralTestKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });

  const publicKeyPem = typeof publicPem === "string" ? publicPem : publicPem.toString("utf8");
  const privateKeyPem = typeof privatePem === "string" ? privatePem : privatePem.toString("utf8");

  const keyId = derivePublicKeyId(publicKey);

  return {
    keyId,
    publicKeyPem,
    privateKeyPem,
    publicKey,
    privateKey,
  };
}
