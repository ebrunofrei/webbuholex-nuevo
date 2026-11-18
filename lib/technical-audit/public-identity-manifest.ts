/**
 * PUBLIC IDENTITY MANIFEST CRYPTOGRAPHIC VERIFIER
 *
 * TASK: SIG-03-A10.12.7-U2-R1 — INSTITUTIONAL TRUST BOUNDARY REMEDIATION
 *
 * Independent, local, pure, and strictly-typed cryptographic verifier for
 * Ed25519 public identity manifests in technical audit reports.
 *
 * ARCHITECTURAL SAFETY & INTEGRITY INVARIANTS:
 * 1. STRICT DOMAIN SEPARATION:
 *    - Prefix: "BUHOLEX_TECHNICAL_AUDIT_MANIFEST_ED25519_V1\n".
 *    - Cryptographically prevents signature reuse across disparate contexts.
 * 2. DETERMINISTIC CANONICALIZATION:
 *    - Uses strictly RFC 8785 JSON Canonicalization Scheme (JCS) via rfc8785-jcs.ts.
 * 3. STRICT PUBLIC ROOT TRUST ANCHORS:
 *    - Root keyId derived deterministically via SHA-256 over SPKI DER.
 *    - Official root catalog is empty in production; resolver queries official catalog only.
 *    - Fails closed on unknown, unprovisioned, expired, or revoked root anchors.
 * 4. DETACHED ED25519 SIGNATURE INTEGRITY:
 *    - Signature must be strictly 64 bytes binary, encoded in canonical Base64.
 * 5. UNIDIRECTIONAL ARCHITECTURE & ZERO CIRCULAR DEPENDENCIES:
 *    - public-identity-manifest.ts is the foundational layer for identities and manifests.
 *    - public-identity-governance.ts depends on public-identity-manifest.ts; manifest.ts has zero imports from governance.ts.
 * 6. RECONCILED SIZE BOUNDARIES:
 *    - MAX_MANIFEST_DOCUMENT_SIZE_BYTES = 65536 (64 KB raw document envelope).
 *    - MAX_CANONICAL_PAYLOAD_BYTES = 65536 (64 KB canonical JCS payload).
 *    - Enforced prior to expensive parsing or duplicate scanning.
 * 7. FORMAL OPTIONAL PROPERTY NORMALIZATION:
 *    - sanitizePayloadForJcs normalizes only the 3 formally defined optional identity properties.
 *    - Never normalizes or suppresses unknown or injected properties (rejected fail-closed via schema).
 * 8. STRICT TYPE SAFETY:
 *    - Zero 'as any', zero 'as unknown as', zero '@ts-ignore', zero '@ts-expect-error',
 *      zero 'eslint-disable'.
 */

import crypto from "node:crypto";
import { z } from "zod";
import {
  canonicalizeJcs,
  detectDuplicateJsonKeys,
  parseStrictJson,
} from "./rfc8785-jcs.js";

// =========================================================================
// SECTION I: CONSTANTS & PROTOCOL INVARIANTS
// =========================================================================

export const TECHNICAL_AUDIT_PURPOSE = "TECHNICAL_AUDIT_REPORT_SIGNATURE" as const;
export const TECHNICAL_AUDIT_EXECUTION_AUTHORITY = "NONE_AUDIT_ONLY" as const;
export const AUDIT_KEY_ID_PREFIX = "ed25519-spki-sha256:" as const;
export const AUDIT_KEY_ALGORITHM = "ed25519" as const;

export const MANIFEST_VERSION = "1.0.0" as const;
export const MANIFEST_TYPE = "TECHNICAL_AUDIT_PUBLIC_IDENTITY_MANIFEST" as const;
export const MANIFEST_DOMAIN_PREFIX = "BUHOLEX_TECHNICAL_AUDIT_MANIFEST_ED25519_V1\n" as const;
export const MANIFEST_CANONICALIZATION = "RFC8785_JCS" as const;
export const ED25519_SIGNATURE_BYTE_LENGTH = 64 as const;

/**
 * Hard architectural limits for manifest documents and JCS canonical payloads.
 *
 * Reconciled with RFC 8785 JCS parser maximum byte limit (MAX_JCS_PAYLOAD_BYTES = 65536).
 * 1. MAX_MANIFEST_DOCUMENT_SIZE_BYTES: Complete raw document envelope (UTF-8 bytes).
 * 2. MAX_CANONICAL_PAYLOAD_BYTES: Canonicalized JCS payload bytes.
 * 3. MAX_IDENTITIES_COUNT: Maximum identity domain objects contained in manifest.
 */
export const MAX_MANIFEST_DOCUMENT_SIZE_BYTES = 65536 as const; // 64 KB envelope limit
export const MAX_CANONICAL_PAYLOAD_BYTES = 65536 as const; // 64 KB canonical JCS limit
export const MAX_IDENTITIES_COUNT = 100 as const;

const BASE64_CANONICAL_REGEX = /^[A-Za-z0-9+/]{86}==$/;

export type PublicIdentityState = "PREPARED" | "ACTIVE" | "RETIRED" | "COMPROMISED";

export const PUBLIC_IDENTITY_STATES: readonly PublicIdentityState[] = [
  "PREPARED",
  "ACTIVE",
  "RETIRED",
  "COMPROMISED",
] as const;

// =========================================================================
// SECTION II: ERROR CLASSIFICATION
// =========================================================================

export class TechnicalAuditIdentityError extends Error {
  readonly diagnosticCode: string;

  constructor(message: string, diagnosticCode: string) {
    super(`[${diagnosticCode}] ${message}`);
    this.name = "TechnicalAuditIdentityError";
    this.diagnosticCode = diagnosticCode;
    Object.setPrototypeOf(this, TechnicalAuditIdentityError.prototype);
  }
}

// =========================================================================
// SECTION III: SCHEMAS & INTERFACES (STRICT / CLOSED)
// =========================================================================

export interface PublicIdentity {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly state: PublicIdentityState;
  readonly algorithm: typeof AUDIT_KEY_ALGORITHM;
  readonly purpose: typeof TECHNICAL_AUDIT_PURPOSE;
  readonly executionAuthority: typeof TECHNICAL_AUDIT_EXECUTION_AUTHORITY;
  readonly description?: string | undefined;
  readonly validFromDeclared?: string | undefined;
  readonly validUntilDeclared?: string | undefined;
}

export const publicIdentityStateSchema = z.enum(["PREPARED", "ACTIVE", "RETIRED", "COMPROMISED"]);

export const publicIdentitySchema = z
  .object({
    keyId: z
      .string()
      .regex(/^ed25519-spki-sha256:[0-9a-f]{64}$/, "keyId must be in format ed25519-spki-sha256:<64 hex>"),
    publicKeyPem: z.string().min(1),
    state: publicIdentityStateSchema,
    algorithm: z.literal(AUDIT_KEY_ALGORITHM),
    purpose: z.literal(TECHNICAL_AUDIT_PURPOSE),
    executionAuthority: z.literal(TECHNICAL_AUDIT_EXECUTION_AUTHORITY),
    description: z.string().max(512).optional(),
    validFromDeclared: z.string().datetime({ offset: true }).optional(),
    validUntilDeclared: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export const publicIdentityManifestPayloadSchema = z
  .object({
    manifestVersion: z.literal(MANIFEST_VERSION),
    manifestType: z.literal(MANIFEST_TYPE),
    issuerKeyId: z
      .string()
      .regex(/^ed25519-spki-sha256:[0-9a-f]{64}$/, "issuerKeyId must match format ed25519-spki-sha256:<64 hex>"),
    sequenceNumber: z
      .number()
      .int("sequenceNumber must be an integer")
      .positive("sequenceNumber must be positive")
      .max(Number.MAX_SAFE_INTEGER, "sequenceNumber exceeds MAX_SAFE_INTEGER"),
    issuedAtUtc: z.string().datetime({ offset: true }),
    expiresAtUtc: z.string().datetime({ offset: true }),
    identities: z
      .array(publicIdentitySchema)
      .min(1, "identities array must contain at least one identity")
      .max(MAX_IDENTITIES_COUNT, "identities array exceeds maximum cardinality limit")
      .readonly(),
  })
  .strict();

export const signedPublicIdentityManifestDocumentSchema = z
  .object({
    payload: publicIdentityManifestPayloadSchema,
    signatureBase64: z.string().min(1, "signatureBase64 must not be empty"),
    canonicalization: z.literal(MANIFEST_CANONICALIZATION),
  })
  .strict();

export const governanceRootTrustAnchorSchema = z
  .object({
    rootKeyId: z
      .string()
      .regex(/^ed25519-spki-sha256:[0-9a-f]{64}$/, "rootKeyId must match format ed25519-spki-sha256:<64 hex>"),
    publicKeyPem: z.string().min(1, "publicKeyPem must not be empty"),
    description: z.string().max(512).optional(),
    authorizedFromUtc: z.string().datetime({ offset: true }),
    revokedAtUtc: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export type PublicIdentityManifestPayload = z.infer<typeof publicIdentityManifestPayloadSchema>;
export type SignedPublicIdentityManifestDocument = z.infer<typeof signedPublicIdentityManifestDocumentSchema>;
export type GovernanceRootTrustAnchor = z.infer<typeof governanceRootTrustAnchorSchema>;

export type ManifestFreshnessStatus =
  | "FRESH"
  | "ROLLBACK_NOT_DETECTED_AGAINST_BASELINE"
  | "FRESHNESS_UNKNOWN"
  | "FRESHNESS_REQUIRED_BUT_UNPROVEN"
  | "STALE";

export interface ProvenanceAuthenticationRecord {
  readonly authenticated: true;
  readonly issuerRootKeyId: string;
  readonly sequenceNumber: number;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly verifiedAtUtc: string;
  readonly canonicalPayloadSha256: string;
  readonly signatureBase64: string;
  readonly freshnessStatus: ManifestFreshnessStatus;
}

export type ManifestVerificationDiagnosticCode =
  | "DOCUMENT_NULL_OR_EMPTY"
  | "DOCUMENT_EXCEEDS_MAX_SIZE"
  | "DUPLICATE_JSON_KEY"
  | "MALFORMED_JSON"
  | "SCHEMA_VALIDATION_FAILED"
  | "INVALID_SIGNATURE_ENCODING"
  | "INVALID_SIGNATURE_LENGTH"
  | "UNKNOWN_ROOT_ANCHOR"
  | "ROOT_KEY_ID_MISMATCH"
  | "ISSUER_KEY_MISMATCH"
  | "REVOKED_ROOT_ANCHOR"
  | "ROOT_NOT_YET_AUTHORIZED"
  | "INVALID_TEMPORAL_BOUNDARIES"
  | "FUTURE_DATED_MANIFEST"
  | "EXPIRED_MANIFEST"
  | "SIGNATURE_VERIFICATION_FAILED"
  | "SEQUENCE_ROLLBACK_DETECTED"
  | "SEQUENCE_CONFLICT"
  | "FRESHNESS_REQUIRED_BUT_UNPROVEN"
  | "DUPLICATE_CONTAINED_IDENTITY"
  | "CONTRADICTORY_KEY_DUPLICATE"
  | "INVALID_CONTAINED_IDENTITY";

export type ManifestVerificationResult =
  | {
      readonly success: true;
      readonly manifest: PublicIdentityManifestPayload;
      readonly canonicalPayload: string;
      readonly canonicalPayloadSha256: string;
      readonly signatureBase64: string;
      readonly freshnessStatus: ManifestFreshnessStatus;
      readonly provenanceRecord: ProvenanceAuthenticationRecord;
    }
  | {
      readonly success: false;
      readonly diagnosticCode: ManifestVerificationDiagnosticCode;
      readonly reason: string;
    };

export interface VerifyManifestOptions {
  readonly now?: Date | string | undefined;
  readonly baselineSequenceNumber?: number | undefined;
  readonly baselinePayloadSha256?: string | undefined;
  readonly requireFreshnessProof?: boolean | undefined;
  readonly allowExpired?: boolean | undefined;
}

// =========================================================================
// SECTION IV: DETERMINISTIC KEY ID DERIVATION
// =========================================================================

/**
 * Computes the deterministic keyId from an Ed25519 public key.
 *
 * Requirements:
 * - Accepts strictly public keys.
 * - Enforces Ed25519 algorithm.
 * - Computes SHA-256 over the SPKI DER encoding.
 * - Returns "ed25519-spki-sha256:<64 lowercase hex>".
 */
export function computeEd25519KeyId(publicKeyInput: string | crypto.KeyObject): string {
  let publicKeyObject: crypto.KeyObject;

  if (typeof publicKeyInput === "string") {
    const trimmed = publicKeyInput.trim();

    if (
      trimmed.includes("PRIVATE KEY") ||
      trimmed.includes("ENCRYPTED PRIVATE KEY") ||
      trimmed.includes("EC PRIVATE KEY")
    ) {
      throw new TechnicalAuditIdentityError(
        "Private key material supplied where public key was expected; rejected at public key boundary",
        "PRIVATE_KEY_FORBIDDEN"
      );
    }

    if (!trimmed.includes("-----BEGIN PUBLIC KEY-----")) {
      throw new TechnicalAuditIdentityError(
        "Public key must be in SPKI PEM format (-----BEGIN PUBLIC KEY-----)",
        "PUBLIC_KEY_INVALID"
      );
    }

    try {
      publicKeyObject = crypto.createPublicKey(trimmed);
    } catch {
      throw new TechnicalAuditIdentityError(
        "Failed to parse public key material as valid PEM",
        "INVALID_PEM_MATERIAL"
      );
    }
  } else if (publicKeyInput instanceof crypto.KeyObject) {
    if (publicKeyInput.type !== "public") {
      throw new TechnicalAuditIdentityError(
        `KeyObject must be of type 'public', received '${publicKeyInput.type}'`,
        "PUBLIC_KEY_INVALID"
      );
    }
    publicKeyObject = publicKeyInput;
  } else {
    throw new TechnicalAuditIdentityError(
      "Public key input must be a PEM string or crypto.KeyObject",
      "PUBLIC_KEY_INVALID"
    );
  }

  if (publicKeyObject.asymmetricKeyType !== AUDIT_KEY_ALGORITHM) {
    throw new TechnicalAuditIdentityError(
      `Unsupported key algorithm '${publicKeyObject.asymmetricKeyType ?? "unknown"}': expected '${AUDIT_KEY_ALGORITHM}'`,
      "ALGORITHM_MISMATCH"
    );
  }

  const spkiDer = publicKeyObject.export({ type: "spki", format: "der" });
  const fingerprintHex = crypto.createHash("sha256").update(spkiDer).digest("hex");

  return `${AUDIT_KEY_ID_PREFIX}${fingerprintHex}`;
}

// =========================================================================
// SECTION V: OFFICIAL INSTITUTIONAL ROOT CATALOG & RESOLVER
// =========================================================================

/**
 * Static institutional catalog of authorized root trust anchors.
 *
 * In accordance with Phase U2, zero real roots are provisioned in this phase.
 * In production, the catalog remains strictly empty.
 */
export const BUHOLEX_INSTITUTIONAL_ROOT_CATALOG: Readonly<Record<string, GovernanceRootTrustAnchor>> =
  Object.freeze({});

/**
 * Resolves an institutional root trust anchor by issuer keyId from the official catalog.
 *
 * In production, this function queries strictly BUHOLEX_INSTITUTIONAL_ROOT_CATALOG.
 * Testing suites isolate synthetic anchor injection exclusively via test environment mocks (vi.spyOn).
 */
export function resolveInstitutionalRootAnchor(
  issuerKeyId: string
): GovernanceRootTrustAnchor | null {
  if (typeof issuerKeyId !== "string" || !issuerKeyId.startsWith(AUDIT_KEY_ID_PREFIX)) {
    return null;
  }
  const anchor = BUHOLEX_INSTITUTIONAL_ROOT_CATALOG[issuerKeyId];
  return anchor ?? null;
}

// =========================================================================
// SECTION VI: FORMAL PAYLOAD SERIALIZATION NORMALIZATION
// =========================================================================

/**
 * Normalizes only formally admitted optional properties of identities (description,
 * validFromDeclared, validUntilDeclared) when present with undefined values in memory.
 *
 * Requirements:
 * - Operates strictly on already validated PublicIdentityManifestPayload objects.
 * - Does not alter payload structure, version, issuerKeyId, sequence, or dates.
 * - Does not silently strip unknown or unauthorized properties (enforced prior via Zod .strict()).
 * - Preserves exact semantic meaning and ensures byte-for-byte canonical equivalence
 *   between in-memory domain objects and parsed JSON text.
 */
export function sanitizePayloadForJcs(payload: PublicIdentityManifestPayload): PublicIdentityManifestPayload {
  const cleanIdentities: readonly PublicIdentity[] = Object.freeze(
    payload.identities.map((identity) => {
      const cleanIdentity: PublicIdentity = Object.freeze({
        keyId: identity.keyId,
        publicKeyPem: identity.publicKeyPem,
        state: identity.state,
        algorithm: identity.algorithm,
        purpose: identity.purpose,
        executionAuthority: identity.executionAuthority,
        ...(identity.description !== undefined ? { description: identity.description } : {}),
        ...(identity.validFromDeclared !== undefined ? { validFromDeclared: identity.validFromDeclared } : {}),
        ...(identity.validUntilDeclared !== undefined ? { validUntilDeclared: identity.validUntilDeclared } : {}),
      });
      return cleanIdentity;
    })
  );

  return Object.freeze({
    ...payload,
    identities: cleanIdentities,
  });
}

// =========================================================================
// SECTION VII: PURE CRYPTOGRAPHIC VERIFICATION
// =========================================================================

/**
 * Pure cryptographic verification of a public identity manifest document.
 *
 * Verifies:
 * 1. Document size boundaries prior to processing (MAX_MANIFEST_DOCUMENT_SIZE_BYTES).
 * 2. Document parsing and rejection of duplicate JSON keys.
 * 3. Strict document schema validation (no unexpected properties).
 * 4. Canonical standard Base64 encoding of exactly 64-byte Ed25519 signature.
 * 5. Root trust anchor keyId fingerprint integrity.
 * 6. Matching of manifest issuerKeyId with root anchor rootKeyId.
 * 7. Temporal validity of root trust anchor (authorizedFromUtc <= now < revokedAtUtc).
 * 8. Temporal validity of manifest (issuedAtUtc <= now <= expiresAtUtc).
 * 9. Sequence monotonicity against baseline (anti-rollback).
 * 10. Sequence conflict / hash match check.
 * 11. Contained identity validity and absence of duplicates.
 * 12. RFC 8785 canonicalization of payload and canonical byte length limit.
 * 13. Ed25519 signature verification over domain-prefixed canonical bytes.
 */
export function verifyManifestCryptographicProof(
  document: unknown | string,
  rootAnchor: GovernanceRootTrustAnchor,
  options?: VerifyManifestOptions
): ManifestVerificationResult {
  // 1. Guard against null / undefined / empty
  if (document === null || document === undefined) {
    return {
      success: false,
      diagnosticCode: "DOCUMENT_NULL_OR_EMPTY",
      reason: "Manifest document is null or undefined",
    };
  }

  let rawDocumentObj: unknown;

  if (typeof document === "string") {
    const trimmed = document.trim();
    if (trimmed.length === 0) {
      return {
        success: false,
        diagnosticCode: "DOCUMENT_NULL_OR_EMPTY",
        reason: "Manifest document string is empty or whitespace",
      };
    }

    const utf8ByteLength = Buffer.byteLength(trimmed, "utf8");
    if (utf8ByteLength > MAX_MANIFEST_DOCUMENT_SIZE_BYTES) {
      return {
        success: false,
        diagnosticCode: "DOCUMENT_EXCEEDS_MAX_SIZE",
        reason: `Manifest document size (${utf8ByteLength} bytes) exceeds maximum limit of ${MAX_MANIFEST_DOCUMENT_SIZE_BYTES} bytes`,
      };
    }

    // Duplicate JSON key detection
    const duplicateCheck = detectDuplicateJsonKeys(trimmed);
    if (!duplicateCheck.success) {
      return {
        success: false,
        diagnosticCode: "MALFORMED_JSON",
        reason: `Failed to scan JSON for duplicates: ${duplicateCheck.message}`,
      };
    }

    if (duplicateCheck.hasDuplicates) {
      return {
        success: false,
        diagnosticCode: "DUPLICATE_JSON_KEY",
        reason: `Manifest document contains duplicate JSON key '${duplicateCheck.duplicateKey}' at '${duplicateCheck.objectPath}'`,
      };
    }

    const parseResult = parseStrictJson(trimmed);
    if (!parseResult.success) {
      return {
        success: false,
        diagnosticCode: "MALFORMED_JSON",
        reason: `Failed to parse manifest JSON strictly: ${parseResult.message}`,
      };
    }

    rawDocumentObj = parseResult.value;
  } else if (typeof document === "object") {
    rawDocumentObj = document;
  } else {
    return {
      success: false,
      diagnosticCode: "SCHEMA_VALIDATION_FAILED",
      reason: `Manifest document must be a JSON string or object, received '${typeof document}'`,
    };
  }

  // 2. Structural schema validation (rejects extra/unexpected properties)
  const docSchemaResult = signedPublicIdentityManifestDocumentSchema.safeParse(rawDocumentObj);
  if (!docSchemaResult.success) {
    const firstIssue = docSchemaResult.error.issues[0];
    const pathStr = firstIssue?.path.join(".") ?? "document";
    return {
      success: false,
      diagnosticCode: "SCHEMA_VALIDATION_FAILED",
      reason: `Manifest document schema validation failed at '${pathStr}': ${firstIssue?.message ?? "invalid"}`,
    };
  }

  const validatedDoc = docSchemaResult.data;
  const payload = validatedDoc.payload;

  // 3. Signature Base64 format and length validation
  if (!BASE64_CANONICAL_REGEX.test(validatedDoc.signatureBase64)) {
    return {
      success: false,
      diagnosticCode: "INVALID_SIGNATURE_ENCODING",
      reason: "Signature is not in canonical Base64 encoding format for a 64-byte signature",
    };
  }

  const sigBuffer = Buffer.from(validatedDoc.signatureBase64, "base64");
  if (sigBuffer.length !== ED25519_SIGNATURE_BYTE_LENGTH) {
    return {
      success: false,
      diagnosticCode: "INVALID_SIGNATURE_LENGTH",
      reason: `Signature must be exactly ${ED25519_SIGNATURE_BYTE_LENGTH} bytes, received ${sigBuffer.length}`,
    };
  }

  if (sigBuffer.toString("base64") !== validatedDoc.signatureBase64) {
    return {
      success: false,
      diagnosticCode: "INVALID_SIGNATURE_ENCODING",
      reason: "Signature Base64 contains non-canonical padding or characters",
    };
  }

  // 4. Root trust anchor validation
  const anchorValidation = governanceRootTrustAnchorSchema.safeParse(rootAnchor);
  if (!anchorValidation.success) {
    return {
      success: false,
      diagnosticCode: "UNKNOWN_ROOT_ANCHOR",
      reason: `Root trust anchor failed schema validation: ${anchorValidation.error.issues[0]?.message ?? "invalid"}`,
    };
  }

  let computedRootKeyId: string;
  try {
    computedRootKeyId = computeEd25519KeyId(rootAnchor.publicKeyPem);
  } catch (err) {
    return {
      success: false,
      diagnosticCode: "ROOT_KEY_ID_MISMATCH",
      reason: `Failed to compute SPKI fingerprint from root anchor public key: ${err instanceof Error ? err.message : "invalid key"}`,
    };
  }

  if (computedRootKeyId !== rootAnchor.rootKeyId) {
    return {
      success: false,
      diagnosticCode: "ROOT_KEY_ID_MISMATCH",
      reason: `Root anchor rootKeyId '${rootAnchor.rootKeyId}' does not match computed SPKI fingerprint '${computedRootKeyId}'`,
    };
  }

  // 5. Issuer keyId match
  if (payload.issuerKeyId !== rootAnchor.rootKeyId) {
    return {
      success: false,
      diagnosticCode: "ISSUER_KEY_MISMATCH",
      reason: `Manifest issuerKeyId '${payload.issuerKeyId}' does not match root trust anchor '${rootAnchor.rootKeyId}'`,
    };
  }

  // Resolve reference time 'now'
  let nowMs: number;
  if (options?.now !== undefined) {
    if (typeof options.now === "string") {
      nowMs = Date.parse(options.now);
      if (Number.isNaN(nowMs)) {
        return {
          success: false,
          diagnosticCode: "INVALID_TEMPORAL_BOUNDARIES",
          reason: `Provided 'now' option '${options.now}' is not a valid ISO date`,
        };
      }
    } else if (options.now instanceof Date) {
      nowMs = options.now.getTime();
      if (Number.isNaN(nowMs)) {
        return {
          success: false,
          diagnosticCode: "INVALID_TEMPORAL_BOUNDARIES",
          reason: "Provided 'now' Date is invalid (NaN)",
        };
      }
    } else {
      return {
        success: false,
        diagnosticCode: "INVALID_TEMPORAL_BOUNDARIES",
        reason: "Provided 'now' option must be a Date or ISO string",
      };
    }
  } else {
    nowMs = Date.now();
  }

  // 6. Root anchor temporal validity
  const anchorAuthorizedFromMs = Date.parse(rootAnchor.authorizedFromUtc);
  if (Number.isNaN(anchorAuthorizedFromMs) || nowMs < anchorAuthorizedFromMs) {
    return {
      success: false,
      diagnosticCode: "ROOT_NOT_YET_AUTHORIZED",
      reason: `Root trust anchor is not authorized yet (authorizedFromUtc: '${rootAnchor.authorizedFromUtc}')`,
    };
  }

  if (rootAnchor.revokedAtUtc !== undefined) {
    const anchorRevokedAtMs = Date.parse(rootAnchor.revokedAtUtc);
    if (!Number.isNaN(anchorRevokedAtMs) && nowMs >= anchorRevokedAtMs) {
      return {
        success: false,
        diagnosticCode: "REVOKED_ROOT_ANCHOR",
        reason: `Root trust anchor was revoked at '${rootAnchor.revokedAtUtc}'`,
      };
    }
  }

  // 7. Manifest temporal validity
  const manifestIssuedAtMs = Date.parse(payload.issuedAtUtc);
  const manifestExpiresAtMs = Date.parse(payload.expiresAtUtc);

  if (
    Number.isNaN(manifestIssuedAtMs) ||
    Number.isNaN(manifestExpiresAtMs) ||
    manifestIssuedAtMs >= manifestExpiresAtMs
  ) {
    return {
      success: false,
      diagnosticCode: "INVALID_TEMPORAL_BOUNDARIES",
      reason: `Manifest expiration time ('${payload.expiresAtUtc}') must be strictly after issuance time ('${payload.issuedAtUtc}')`,
    };
  }

  if (manifestIssuedAtMs > nowMs) {
    return {
      success: false,
      diagnosticCode: "FUTURE_DATED_MANIFEST",
      reason: `Manifest issuance date ('${payload.issuedAtUtc}') is in the future`,
    };
  }

  const isExpired = nowMs > manifestExpiresAtMs;
  if (isExpired && !options?.allowExpired) {
    return {
      success: false,
      diagnosticCode: "EXPIRED_MANIFEST",
      reason: `Manifest expired at '${payload.expiresAtUtc}'`,
    };
  }

  // 8. Sequence monotonicity & anti-rollback
  if (options?.baselineSequenceNumber !== undefined) {
    if (payload.sequenceNumber < options.baselineSequenceNumber) {
      return {
        success: false,
        diagnosticCode: "SEQUENCE_ROLLBACK_DETECTED",
        reason: `Manifest sequence number ${payload.sequenceNumber} is lower than baseline sequence number ${options.baselineSequenceNumber}`,
      };
    }
  }

  // 9. Contained identities validation
  const seenKeyIds = new Map<string, PublicIdentity>();
  for (let i = 0; i < payload.identities.length; i++) {
    const ident = payload.identities[i]!;

    let computedIdentKeyId: string;
    try {
      computedIdentKeyId = computeEd25519KeyId(ident.publicKeyPem);
    } catch {
      return {
        success: false,
        diagnosticCode: "INVALID_CONTAINED_IDENTITY",
        reason: `Contained identity at index ${i} has invalid Ed25519 public key material`,
      };
    }

    if (computedIdentKeyId !== ident.keyId) {
      return {
        success: false,
        diagnosticCode: "INVALID_CONTAINED_IDENTITY",
        reason: `Contained identity at index ${i} declared keyId '${ident.keyId}' does not match computed '${computedIdentKeyId}'`,
      };
    }

    if (
      ident.algorithm !== AUDIT_KEY_ALGORITHM ||
      ident.purpose !== TECHNICAL_AUDIT_PURPOSE ||
      ident.executionAuthority !== TECHNICAL_AUDIT_EXECUTION_AUTHORITY
    ) {
      return {
        success: false,
        diagnosticCode: "INVALID_CONTAINED_IDENTITY",
        reason: `Contained identity at index ${i} violates protocol invariants (purpose, algorithm, or authority)`,
      };
    }

    const existingIdent = seenKeyIds.get(ident.keyId);
    if (existingIdent !== undefined) {
      const isKeyEqual = existingIdent.publicKeyPem.trim() === ident.publicKeyPem.trim();
      const isStateEqual = existingIdent.state === ident.state;
      const isFromEqual = existingIdent.validFromDeclared === ident.validFromDeclared;
      const isUntilEqual = existingIdent.validUntilDeclared === ident.validUntilDeclared;
      const isDescEqual = existingIdent.description === ident.description;

      if (isKeyEqual && isStateEqual && isFromEqual && isUntilEqual && isDescEqual) {
        return {
          success: false,
          diagnosticCode: "DUPLICATE_CONTAINED_IDENTITY",
          reason: `Manifest contains duplicate identity entry for keyId '${ident.keyId}'`,
        };
      }

      return {
        success: false,
        diagnosticCode: "CONTRADICTORY_KEY_DUPLICATE",
        reason: `Manifest contains contradictory identity entries for keyId '${ident.keyId}'`,
      };
    }

    seenKeyIds.set(ident.keyId, ident);
  }

  // 10. Canonicalization using RFC 8785 JCS & payload limit enforcement
  const cleanPayload = sanitizePayloadForJcs(payload);
  const canonicalResult = canonicalizeJcs(cleanPayload);
  if (!canonicalResult.success) {
    return {
      success: false,
      diagnosticCode: "SCHEMA_VALIDATION_FAILED",
      reason: `Failed to canonicalize manifest payload with RFC 8785: ${canonicalResult.message}`,
    };
  }

  const canonicalJson = canonicalResult.canonicalJson;
  const canonicalPayloadBytes = Buffer.from(canonicalJson, "utf8");

  if (canonicalPayloadBytes.byteLength > MAX_CANONICAL_PAYLOAD_BYTES) {
    return {
      success: false,
      diagnosticCode: "DOCUMENT_EXCEEDS_MAX_SIZE",
      reason: `Canonical manifest payload size (${canonicalPayloadBytes.byteLength} bytes) exceeds limit of ${MAX_CANONICAL_PAYLOAD_BYTES} bytes`,
    };
  }

  const canonicalPayloadSha256 = crypto
    .createHash("sha256")
    .update(canonicalPayloadBytes)
    .digest("hex");

  // Check sequence conflict (same sequence number but diverging payload hash)
  if (
    options?.baselineSequenceNumber !== undefined &&
    payload.sequenceNumber === options.baselineSequenceNumber &&
    options.baselinePayloadSha256 !== undefined &&
    canonicalPayloadSha256 !== options.baselinePayloadSha256
  ) {
    return {
      success: false,
      diagnosticCode: "SEQUENCE_CONFLICT",
      reason: `Manifest sequence number ${payload.sequenceNumber} matches baseline sequence number but payload hash diverges ('${canonicalPayloadSha256}' vs '${options.baselinePayloadSha256}')`,
    };
  }

  // 11. Ed25519 signature verification over domain-prefixed canonical bytes
  const messageBytes = Buffer.concat([
    Buffer.from(MANIFEST_DOMAIN_PREFIX, "utf8"),
    canonicalPayloadBytes,
  ]);

  let isSignatureValid = false;
  try {
    const rootPublicKeyObj = crypto.createPublicKey(rootAnchor.publicKeyPem.trim());
    isSignatureValid = crypto.verify(null, messageBytes, rootPublicKeyObj, sigBuffer);
  } catch {
    isSignatureValid = false;
  }

  if (!isSignatureValid) {
    return {
      success: false,
      diagnosticCode: "SIGNATURE_VERIFICATION_FAILED",
      reason: "Cryptographic signature verification failed against root trust anchor",
    };
  }

  // 12. Freshness proof check
  if (options?.requireFreshnessProof) {
    return {
      success: false,
      diagnosticCode: "FRESHNESS_REQUIRED_BUT_UNPROVEN",
      reason: "Active freshness proof was required but cannot be demonstrated in local offline mode",
    };
  }

  let freshnessStatus: ManifestFreshnessStatus;
  if (isExpired) {
    freshnessStatus = "STALE";
  } else if (options?.baselineSequenceNumber !== undefined) {
    freshnessStatus = "ROLLBACK_NOT_DETECTED_AGAINST_BASELINE";
  } else {
    freshnessStatus = "FRESHNESS_UNKNOWN";
  }

  const provenanceRecord: ProvenanceAuthenticationRecord = Object.freeze({
    authenticated: true,
    issuerRootKeyId: rootAnchor.rootKeyId,
    sequenceNumber: payload.sequenceNumber,
    issuedAtUtc: payload.issuedAtUtc,
    expiresAtUtc: payload.expiresAtUtc,
    verifiedAtUtc: new Date(nowMs).toISOString(),
    canonicalPayloadSha256,
    signatureBase64: validatedDoc.signatureBase64,
    freshnessStatus,
  });

  return {
    success: true,
    manifest: payload,
    canonicalPayload: canonicalJson,
    canonicalPayloadSha256,
    signatureBase64: validatedDoc.signatureBase64,
    freshnessStatus,
    provenanceRecord,
  };
}
