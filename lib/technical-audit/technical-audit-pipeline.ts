/**
 * COMPOSITE TECHNICAL AUDIT VERIFICATION PIPELINE
 *
 * TASK: SIG-03-A10.12.7-U3-A2-R2 — COMPOSITE PIPELINE SOURCE AUDIT REMEDIATION
 *
 * Integrates mathematical Ed25519 signature verification with institutional
 * identity manifest authentication and lifecycle governance evaluation.
 *
 * ARCHITECTURAL SAFETY & TRUST BOUNDARY INVARIANTS:
 * 1. STRICT SEPARATION FROM OPERATIONAL AUTHORIZATION:
 *    - Purpose is invariant: 'TECHNICAL_AUDIT_REPORT_SIGNATURE'.
 *    - Execution authority is invariant: 'NONE_AUDIT_ONLY'.
 *    - Never confers authority for Docker, PostgreSQL, migrations, or Evidence Bridge.
 * 2. TWO DISJUNCT VERIFICATION MODES:
 *    - Mode A (Cryptographic Only): When manifestDocument is absent, verifies
 *      signature strictly against caller-supplied key; returns outcome
 *      'CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED' with provenanceEvidence 'NOT_PROVIDED'.
 *    - Mode B (Institutional Claim): When manifestDocument is present, authenticates
 *      manifest via root catalog, resolves identity, enforces SPKI DER equality,
 *      verifies signature, and evaluates lifecycle eligibility.
 * 3. BINARY SPKI DER BINDING:
 *    - Rejects keyId string spoofing by extracting and comparing raw SubjectPublicKeyInfo
 *      DER bytes between caller key and authenticated identity key.
 * 4. DECLARED TIME SEMANTICS (ZERO TSA ASSUMPTION):
 *    - envelope.issuedAt is strictly a self-declared timestamp.
 *    - temporalEvidenceLevel is 'DECLARED_TIME_ONLY' (or 'NOT_AVAILABLE' on failure).
 *    - Never emits 'INDEPENDENT_TIME_EVIDENCE'.
 * 5. VALUE OBJECT SEMANTICS (NON-TRANSFERABLE TRUST):
 *    - Verification results are plain immutable data (Value Objects).
 *    - Institutional trust resides solely in the live execution of verifyTechnicalAuditPipeline.
 * 6. FAIL-CLOSED DEFENSIVE WRAPPER:
 *    - Pure, immutable, and fail-closed against hostile inputs or unhandled runtime exceptions.
 * 7. STRICT TYPE SAFETY & ZERO CASTS:
 *    - Zero 'as any', zero 'as unknown as', zero '@ts-ignore', zero '@ts-expect-error',
 *      zero 'eslint-disable'. Zero unsafe type assertions.
 */

import crypto from "node:crypto";
import { z } from "zod";
import {
  AUDIT_SIGNATURE_SCHEMA_VERSION,
  AUDIT_SIGNATURE_PURPOSE,
  AUDIT_EXECUTION_AUTHORITY,
  AUDIT_SIGNATURE_ALGORITHM,
  AUDIT_DIGEST_ALGORITHM,
  verifyAuditSignature,
  technicalAuditSignatureEnvelopeSchema,
  type TechnicalAuditDocument,
  type TechnicalAuditSignatureEnvelope,
  type AuditSignatureContext,
  type ExpectedAuditConstraints,
} from "./technical-audit-signer.js";
import {
  authenticateIdentityRegistry,
  evaluateVerificationEligibility,
  type AuthenticateRegistryOptions,
} from "./public-identity-governance.js";
import type {
  PublicIdentity,
  ProvenanceAuthenticationRecord,
} from "./public-identity-manifest.js";

// Re-export protocol constants for consumer ergonomics
export {
  AUDIT_SIGNATURE_SCHEMA_VERSION,
  AUDIT_SIGNATURE_PURPOSE,
  AUDIT_EXECUTION_AUTHORITY,
  AUDIT_SIGNATURE_ALGORITHM,
  AUDIT_DIGEST_ALGORITHM,
};

// =========================================================================
// SECTION I: PIPELINE INPUTS & OPTIONS
// =========================================================================

export interface VerifyAuditPipelineOptions {
  /** Document input (TechnicalAuditDocument, raw string, or Uint8Array/Buffer) */
  readonly document: TechnicalAuditDocument | string | Uint8Array;
  /** Signature envelope v1.1 */
  readonly envelope: TechnicalAuditSignatureEnvelope | Record<string, unknown>;
  /** Optional caller-supplied public key material (PEM string or KeyObject) */
  readonly publicKey?: crypto.KeyObject | string | undefined;
  /** Optional institutional public identity manifest document (JSON string or parsed object) */
  readonly manifestDocument?: string | Record<string, unknown> | undefined;
  /** Optional registry authentication options */
  readonly manifestOptions?: AuthenticateRegistryOptions | null | undefined;
  /** Optional expected constraints on audit envelope fields */
  readonly expectedConstraints?: ExpectedAuditConstraints | undefined;
}

// =========================================================================
// SECTION II: EVIDENCE CLASSIFICATION & DISCRIMINATED RESULTS
// =========================================================================

export type TemporalEvidenceLevel =
  | "DECLARED_TIME_ONLY"
  | "INDEPENDENT_TIME_EVIDENCE"
  | "NOT_AVAILABLE";

export type InstitutionalProvenanceEvidence =
  | "NOT_PROVIDED"
  | "AUTHENTICATION_FAILED"
  | "AUTHENTICATED_BUT_POLICY_REJECTED"
  | "AUTHENTICATED_AND_POLICY_ELIGIBLE"
  | "AUTHENTICATED_HISTORICAL_ONLY"
  | "AUTHENTICATED_FRESHNESS_UNPROVEN";

export type PipelineCryptographicValidity = "VALID" | "INVALID" | "NOT_EVALUATED";

export type PipelineCryptographicBasis =
  | "CALLER_SUPPLIED_KEY"
  | "AUTHENTICATED_IDENTITY_KEY"
  | "NOT_EVALUATED";

export type PipelineInstitutionalProvenance =
  | "AUTHENTICATED"
  | "UNVERIFIED"
  | "NOT_EVALUATED";

/**
 * OUTCOME 1: Verification Failed (Cryptographic, Structural, or Unresolvable Key Failure)
 */
export interface VerificationFailedResult {
  readonly outcome: "VERIFICATION_FAILED";
  readonly cryptographicValidity: "INVALID" | "NOT_EVALUATED";
  readonly cryptographicBasis: "NOT_EVALUATED";
  readonly institutionalProvenance: "NOT_EVALUATED";
  readonly provenanceEvidence: "NOT_PROVIDED" | "AUTHENTICATION_FAILED" | "AUTHENTICATED_BUT_POLICY_REJECTED";
  readonly temporalEvidenceLevel: "NOT_AVAILABLE";
  readonly diagnosticCode: string;
  readonly reason: string;
}

/**
 * OUTCOME 2: Cryptographically Valid Signature but Institutional Provenance Unverified
 */
export interface CryptographicallyValidProvenanceUnverifiedResult {
  readonly outcome: "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED";
  readonly cryptographicValidity: "VALID";
  readonly cryptographicBasis: "CALLER_SUPPLIED_KEY";
  readonly institutionalProvenance: "UNVERIFIED";
  readonly provenanceEvidence: "NOT_PROVIDED" | "AUTHENTICATION_FAILED";
  readonly temporalEvidenceLevel: "DECLARED_TIME_ONLY" | "NOT_AVAILABLE";
  readonly phaseId: string;
  readonly auditName: string;
  readonly commitHead: string;
  readonly dictamen: string;
  readonly documentSha256: string;
  readonly keyId: string;
  readonly issuedAt: string;
  readonly context: AuditSignatureContext;
  readonly diagnosticCode: string;
  readonly reason: string;
}

/**
 * OUTCOME 3: Institutional Verification Expressly Rejected by Governance Policy or Key Mismatch
 */
export interface InstitutionalVerificationRejectedResult {
  readonly outcome: "INSTITUTIONAL_VERIFICATION_REJECTED";
  readonly cryptographicValidity: "VALID" | "NOT_EVALUATED";
  readonly cryptographicBasis: "AUTHENTICATED_IDENTITY_KEY" | "CALLER_SUPPLIED_KEY" | "NOT_EVALUATED";
  readonly institutionalProvenance: "AUTHENTICATED";
  readonly provenanceEvidence: "AUTHENTICATED_BUT_POLICY_REJECTED";
  readonly temporalEvidenceLevel: "DECLARED_TIME_ONLY" | "NOT_AVAILABLE";
  readonly diagnosticCode: string;
  readonly reason: string;
  readonly provenanceRecord: ProvenanceAuthenticationRecord;
  readonly identity?: PublicIdentity | undefined;
  readonly phaseId?: string | undefined;
  readonly auditName?: string | undefined;
  readonly commitHead?: string | undefined;
  readonly dictamen?: string | undefined;
  readonly documentSha256?: string | undefined;
  readonly keyId?: string | undefined;
  readonly issuedAt?: string | undefined;
  readonly context?: AuditSignatureContext | undefined;
}

/**
 * OUTCOME 4: Institutionally Authenticated, Cryptographically Valid, and Policy Eligible
 */
export interface InstitutionallyAuthenticatedAndValidResult {
  readonly outcome: "INSTITUTIONALLY_AUTHENTICATED_AND_VALID";
  readonly cryptographicValidity: "VALID";
  readonly cryptographicBasis: "AUTHENTICATED_IDENTITY_KEY";
  readonly institutionalProvenance: "AUTHENTICATED";
  readonly provenanceEvidence: "AUTHENTICATED_AND_POLICY_ELIGIBLE";
  readonly eligibility: "ELIGIBLE";
  readonly temporalEvidenceLevel: "DECLARED_TIME_ONLY";
  readonly phaseId: string;
  readonly auditName: string;
  readonly commitHead: string;
  readonly dictamen: string;
  readonly documentSha256: string;
  readonly keyId: string;
  readonly issuedAt: string;
  readonly context: AuditSignatureContext;
  readonly identity: PublicIdentity;
  readonly provenanceRecord: ProvenanceAuthenticationRecord;
}

/**
 * OUTCOME 5: Institutionally Authenticated, Cryptographically Valid, Historical Only (STALE Manifest)
 */
export interface InstitutionallyAuthenticatedHistoricalOnlyResult {
  readonly outcome: "INSTITUTIONALLY_AUTHENTICATED_HISTORICAL_ONLY";
  readonly cryptographicValidity: "VALID";
  readonly cryptographicBasis: "AUTHENTICATED_IDENTITY_KEY";
  readonly institutionalProvenance: "AUTHENTICATED";
  readonly provenanceEvidence: "AUTHENTICATED_HISTORICAL_ONLY";
  readonly eligibility: "ELIGIBLE";
  readonly temporalEvidenceLevel: "DECLARED_TIME_ONLY";
  readonly phaseId: string;
  readonly auditName: string;
  readonly commitHead: string;
  readonly dictamen: string;
  readonly documentSha256: string;
  readonly keyId: string;
  readonly issuedAt: string;
  readonly context: AuditSignatureContext;
  readonly identity: PublicIdentity;
  readonly provenanceRecord: ProvenanceAuthenticationRecord;
}

/**
 * OUTCOME 6: Institutionally Authenticated and Cryptographically Valid, but Freshness Unproven
 */
export interface InstitutionallyAuthenticatedFreshnessUnprovenResult {
  readonly outcome: "INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN";
  readonly cryptographicValidity: "VALID";
  readonly cryptographicBasis: "AUTHENTICATED_IDENTITY_KEY";
  readonly institutionalProvenance: "AUTHENTICATED";
  readonly provenanceEvidence: "AUTHENTICATED_FRESHNESS_UNPROVEN";
  readonly eligibility: "ELIGIBLE";
  readonly temporalEvidenceLevel: "DECLARED_TIME_ONLY";
  readonly phaseId: string;
  readonly auditName: string;
  readonly commitHead: string;
  readonly dictamen: string;
  readonly documentSha256: string;
  readonly keyId: string;
  readonly issuedAt: string;
  readonly context: AuditSignatureContext;
  readonly identity: PublicIdentity;
  readonly provenanceRecord: ProvenanceAuthenticationRecord;
}

export type TechnicalAuditIntegratedVerificationResult =
  | VerificationFailedResult
  | CryptographicallyValidProvenanceUnverifiedResult
  | InstitutionalVerificationRejectedResult
  | InstitutionallyAuthenticatedAndValidResult
  | InstitutionallyAuthenticatedHistoricalOnlyResult
  | InstitutionallyAuthenticatedFreshnessUnprovenResult;

// =========================================================================
// SECTION III: INTERNAL HELPERS & VALIDATORS
// =========================================================================

interface SpkiDerExtractionResult {
  readonly spkiDer?: Buffer | undefined;
  readonly errorDiagnostic?: string | undefined;
  readonly errorReason?: string | undefined;
}

function extractEd25519SpkiDer(keyInput: unknown): SpkiDerExtractionResult {
  let keyObj: crypto.KeyObject;
  try {
    if (typeof keyInput === "string") {
      keyObj = crypto.createPublicKey(keyInput);
    } else if (keyInput instanceof crypto.KeyObject) {
      keyObj = keyInput;
    } else {
      return {
        errorDiagnostic: "PUBLIC_KEY_INVALID",
        errorReason: "Supplied public key must be an Ed25519 PEM string or crypto.KeyObject",
      };
    }
  } catch (err) {
    return {
      errorDiagnostic: "PUBLIC_KEY_INVALID",
      errorReason: err instanceof Error ? err.message : "Failed to parse public key material",
    };
  }

  if (keyObj.type !== "public") {
    return {
      errorDiagnostic: "PUBLIC_KEY_INVALID",
      errorReason: "Supplied key must be a public key, not a private or secret key",
    };
  }

  if (keyObj.asymmetricKeyType !== "ed25519") {
    return {
      errorDiagnostic: "ALGORITHM_MISMATCH",
      errorReason: `Unsupported key algorithm '${keyObj.asymmetricKeyType ?? "unknown"}': expected 'ed25519'`,
    };
  }

  try {
    const spkiDer = keyObj.export({ type: "spki", format: "der" });
    return { spkiDer };
  } catch (err) {
    return {
      errorDiagnostic: "PUBLIC_KEY_EXPORT_FAILED",
      errorReason: err instanceof Error ? err.message : "Failed to export SPKI DER from public key",
    };
  }
}

function isIsoDateTime(val: unknown): boolean {
  if (typeof val !== "string" || val.length === 0) return false;
  const isoCheck = z.string().datetime({ offset: true }).safeParse(val);
  if (!isoCheck.success) return false;
  const parsedMs = Date.parse(val);
  if (Number.isNaN(parsedMs)) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T/.exec(val);
  if (!match) return false;
  const yearStr = match[1];
  const monthStr = match[2];
  const dayStr = match[3];
  if (yearStr === undefined || monthStr === undefined || dayStr === undefined) {
    return false;
  }
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);
  const day = parseInt(dayStr, 10);
  if (month < 1 || month > 12) return false;
  const daysInMonths: readonly number[] = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const monthMax = daysInMonths[month] ?? 0;
  const maxDays = month === 2 && isLeapYear ? 29 : monthMax;
  return day >= 1 && day <= maxDays;
}

/**
 * Determines cryptographic validity based strictly on whether mathematical
 * verification was actually evaluated or failed beforehand due to structural/precondition errors.
 */
function determineCryptoValidity(
  diagnosticCode: string
): "INVALID" | "NOT_EVALUATED" {
  if (
    diagnosticCode === "SIGNATURE_VERIFICATION_FAILED" ||
    diagnosticCode === "DOCUMENT_DIGEST_MISMATCH"
  ) {
    return "INVALID";
  }
  return "NOT_EVALUATED";
}

interface ManifestOptionsValidationResult {
  readonly valid: boolean;
  readonly options?: AuthenticateRegistryOptions | undefined;
  readonly diagnosticCode?: string | undefined;
  readonly reason?: string | undefined;
}

/**
 * Strictly validates and normalizes AuthenticateRegistryOptions without any casts.
 * Rejects unexpected properties, hostile prototypes, invalid types, and malformed dates.
 */
function validateAuthenticateRegistryOptions(
  raw: unknown
): ManifestOptionsValidationResult {
  if (raw === undefined) {
    return { valid: true, options: undefined };
  }

  if (raw === null) {
    return {
      valid: false,
      diagnosticCode: "INVALID_MANIFEST_OPTIONS",
      reason: "manifestOptions cannot be null; must be an object or undefined",
    };
  }

  if (typeof raw !== "object" || Array.isArray(raw)) {
    return {
      valid: false,
      diagnosticCode: "INVALID_MANIFEST_OPTIONS",
      reason: "manifestOptions must be a plain object",
    };
  }

  try {
    const proto = Object.getPrototypeOf(raw);
    if (proto !== Object.prototype && proto !== null) {
      return {
        valid: false,
        diagnosticCode: "INVALID_MANIFEST_OPTIONS",
        reason: "manifestOptions must be a plain object without custom prototype",
      };
    }

    const allowedKeys = new Set([
      "now",
      "baselineSequenceNumber",
      "baselinePayloadSha256",
      "requireFreshnessProof",
      "allowExpired",
    ]);

    const objKeys = Object.keys(raw);
    for (const key of objKeys) {
      if (!allowedKeys.has(key)) {
        return {
          valid: false,
          diagnosticCode: "INVALID_MANIFEST_OPTIONS",
          reason: `Unexpected property '${key}' in manifestOptions`,
        };
      }
    }

    let nowVal: Date | string | undefined = undefined;
    if ("now" in raw) {
      const val = raw.now;
      if (val !== undefined) {
        if (val instanceof Date) {
          const time = val.getTime();
          if (Number.isNaN(time)) {
            return {
              valid: false,
              diagnosticCode: "INVALID_MANIFEST_OPTIONS",
              reason: "manifestOptions.now Date is invalid (NaN)",
            };
          }
          nowVal = new Date(time);
        } else if (typeof val === "string") {
          if (!isIsoDateTime(val)) {
            return {
              valid: false,
              diagnosticCode: "INVALID_MANIFEST_OPTIONS",
              reason: `manifestOptions.now string '${val}' is not a valid strict ISO 8601 calendar date-time with offset`,
            };
          }
          nowVal = val;
        } else {
          return {
            valid: false,
            diagnosticCode: "INVALID_MANIFEST_OPTIONS",
            reason: "manifestOptions.now must be a Date or ISO date string",
          };
        }
      }
    }

    let baselineSeqVal: number | undefined = undefined;
    if ("baselineSequenceNumber" in raw) {
      const val = raw.baselineSequenceNumber;
      if (val !== undefined) {
        if (typeof val !== "number" || !Number.isInteger(val) || val < 0) {
          return {
            valid: false,
            diagnosticCode: "INVALID_MANIFEST_OPTIONS",
            reason: "manifestOptions.baselineSequenceNumber must be a non-negative integer",
          };
        }
        baselineSeqVal = val;
      }
    }

    let baselineShaVal: string | undefined = undefined;
    if ("baselinePayloadSha256" in raw) {
      const val = raw.baselinePayloadSha256;
      if (val !== undefined) {
        if (typeof val !== "string" || !/^[a-fA-F0-9]{64}$/.test(val)) {
          return {
            valid: false,
            diagnosticCode: "INVALID_MANIFEST_OPTIONS",
            reason: "manifestOptions.baselinePayloadSha256 must be a 64-hex SHA-256 string",
          };
        }
        baselineShaVal = val;
      }
    }

    let requireFreshnessVal: boolean | undefined = undefined;
    if ("requireFreshnessProof" in raw) {
      const val = raw.requireFreshnessProof;
      if (val !== undefined) {
        if (typeof val !== "boolean") {
          return {
            valid: false,
            diagnosticCode: "INVALID_MANIFEST_OPTIONS",
            reason: "manifestOptions.requireFreshnessProof must be a boolean",
          };
        }
        requireFreshnessVal = val;
      }
    }

    let allowExpiredVal: boolean | undefined = undefined;
    if ("allowExpired" in raw) {
      const val = raw.allowExpired;
      if (val !== undefined) {
        if (typeof val !== "boolean") {
          return {
            valid: false,
            diagnosticCode: "INVALID_MANIFEST_OPTIONS",
            reason: "manifestOptions.allowExpired must be a boolean",
          };
        }
        allowExpiredVal = val;
      }
    }

    const validated: AuthenticateRegistryOptions = Object.freeze({
      now: nowVal,
      baselineSequenceNumber: baselineSeqVal,
      baselinePayloadSha256: baselineShaVal,
      requireFreshnessProof: requireFreshnessVal,
      allowExpired: allowExpiredVal,
    });

    return { valid: true, options: validated };
  } catch (err: unknown) {
    return {
      valid: false,
      diagnosticCode: "INVALID_MANIFEST_OPTIONS",
      reason: err instanceof Error ? err.message : "Error validating manifestOptions",
    };
  }
}

// =========================================================================
// SECTION IV: COMPOSITE VERIFICATION PIPELINE
// =========================================================================

/**
 * Executes composite verification across cryptographic integrity, institutional
 * identity manifest authentication, and governance lifecycle policy.
 *
 * Fail-closed: Never throws unhandled exceptions; returns strictly-typed
 * TechnicalAuditIntegratedVerificationResult.
 */
export function verifyTechnicalAuditPipeline(
  options: VerifyAuditPipelineOptions
): TechnicalAuditIntegratedVerificationResult {
  try {
    // 1. Guard against non-object options input
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
      return Object.freeze({
        outcome: "VERIFICATION_FAILED",
        cryptographicValidity: "NOT_EVALUATED",
        cryptographicBasis: "NOT_EVALUATED",
        institutionalProvenance: "NOT_EVALUATED",
        provenanceEvidence: "NOT_PROVIDED",
        temporalEvidenceLevel: "NOT_AVAILABLE",
        diagnosticCode: "INVALID_PIPELINE_OPTIONS",
        reason: "Options parameter must be a non-null object",
      });
    }

    const hasManifest =
      options.manifestDocument !== undefined && options.manifestDocument !== null;

    // =======================================================================
    // MODE A: CRYPTOGRAPHIC ONLY (No Manifest Provided)
    // =======================================================================
    if (!hasManifest) {
      if (options.publicKey === undefined || options.publicKey === null) {
        return Object.freeze({
          outcome: "VERIFICATION_FAILED",
          cryptographicValidity: "NOT_EVALUATED",
          cryptographicBasis: "NOT_EVALUATED",
          institutionalProvenance: "NOT_EVALUATED",
          provenanceEvidence: "NOT_PROVIDED",
          temporalEvidenceLevel: "NOT_AVAILABLE",
          diagnosticCode: "PUBLIC_KEY_REQUIRED",
          reason: "No public key was supplied to verify the signature in cryptographic-only mode",
        });
      }

      const cryptoResult = verifyAuditSignature({
        envelope: options.envelope,
        document: options.document,
        publicKey: options.publicKey,
        expectedConstraints: options.expectedConstraints,
      });

      if (!cryptoResult.valid) {
        return Object.freeze({
          outcome: "VERIFICATION_FAILED",
          cryptographicValidity: determineCryptoValidity(cryptoResult.diagnosticCode),
          cryptographicBasis: "NOT_EVALUATED",
          institutionalProvenance: "NOT_EVALUATED",
          provenanceEvidence: "NOT_PROVIDED",
          temporalEvidenceLevel: "NOT_AVAILABLE",
          diagnosticCode: cryptoResult.diagnosticCode,
          reason: cryptoResult.reason,
        });
      }

      return Object.freeze({
        outcome: "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED",
        cryptographicValidity: "VALID",
        cryptographicBasis: "CALLER_SUPPLIED_KEY",
        institutionalProvenance: "UNVERIFIED",
        provenanceEvidence: "NOT_PROVIDED",
        temporalEvidenceLevel: isIsoDateTime(cryptoResult.issuedAt)
          ? "DECLARED_TIME_ONLY"
          : "NOT_AVAILABLE",
        phaseId: cryptoResult.phaseId,
        auditName: cryptoResult.auditName,
        commitHead: cryptoResult.commitHead,
        dictamen: cryptoResult.dictamen,
        documentSha256: cryptoResult.documentSha256,
        keyId: cryptoResult.keyId,
        issuedAt: cryptoResult.issuedAt,
        context: cryptoResult.context,
        diagnosticCode: "PROVENANCE_NOT_PROVIDED",
        reason:
          "Signature is cryptographically valid against caller-supplied key, but no institutional manifest was provided to authenticate provenance",
      });
    }

    // =======================================================================
    // MODE B: INSTITUTIONAL CLAIM (Manifest Provided)
    // =======================================================================
    const optValidation = validateAuthenticateRegistryOptions(options.manifestOptions);
    if (!optValidation.valid) {
      return Object.freeze({
        outcome: "VERIFICATION_FAILED",
        cryptographicValidity: "NOT_EVALUATED",
        cryptographicBasis: "NOT_EVALUATED",
        institutionalProvenance: "NOT_EVALUATED",
        provenanceEvidence: "AUTHENTICATION_FAILED",
        temporalEvidenceLevel: "NOT_AVAILABLE",
        diagnosticCode: optValidation.diagnosticCode ?? "INVALID_MANIFEST_OPTIONS",
        reason: optValidation.reason ?? "Invalid manifestOptions supplied",
      });
    }

    const authResult = authenticateIdentityRegistry(
      options.manifestDocument,
      optValidation.options
    );

    // B.1: Manifest Authentication Failed
    if (!authResult.success) {
      if (options.publicKey !== undefined && options.publicKey !== null) {
        const cryptoResult = verifyAuditSignature({
          envelope: options.envelope,
          document: options.document,
          publicKey: options.publicKey,
          expectedConstraints: options.expectedConstraints,
        });

        if (!cryptoResult.valid) {
          return Object.freeze({
            outcome: "VERIFICATION_FAILED",
            cryptographicValidity: determineCryptoValidity(cryptoResult.diagnosticCode),
            cryptographicBasis: "NOT_EVALUATED",
            institutionalProvenance: "NOT_EVALUATED",
            provenanceEvidence: "AUTHENTICATION_FAILED",
            temporalEvidenceLevel: "NOT_AVAILABLE",
            diagnosticCode: cryptoResult.diagnosticCode,
            reason: cryptoResult.reason,
          });
        }

        return Object.freeze({
          outcome: "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED",
          cryptographicValidity: "VALID",
          cryptographicBasis: "CALLER_SUPPLIED_KEY",
          institutionalProvenance: "UNVERIFIED",
          provenanceEvidence: "AUTHENTICATION_FAILED",
          temporalEvidenceLevel: isIsoDateTime(cryptoResult.issuedAt)
            ? "DECLARED_TIME_ONLY"
            : "NOT_AVAILABLE",
          phaseId: cryptoResult.phaseId,
          auditName: cryptoResult.auditName,
          commitHead: cryptoResult.commitHead,
          dictamen: cryptoResult.dictamen,
          documentSha256: cryptoResult.documentSha256,
          keyId: cryptoResult.keyId,
          issuedAt: cryptoResult.issuedAt,
          context: cryptoResult.context,
          diagnosticCode: authResult.diagnosticCode,
          reason: `Institutional manifest authentication failed (${authResult.diagnosticCode}): ${authResult.reason}. Signature is valid only against caller-supplied key without institutional provenance.`,
        });
      }

      return Object.freeze({
        outcome: "VERIFICATION_FAILED",
        cryptographicValidity: "NOT_EVALUATED",
        cryptographicBasis: "NOT_EVALUATED",
        institutionalProvenance: "NOT_EVALUATED",
        provenanceEvidence: "AUTHENTICATION_FAILED",
        temporalEvidenceLevel: "NOT_AVAILABLE",
        diagnosticCode: "PUBLIC_KEY_UNRESOLVABLE_WITHOUT_AUTHENTICATED_MANIFEST",
        reason: `Cannot resolve public key for signature verification: institutional manifest authentication failed (${authResult.diagnosticCode}: ${authResult.reason}) and no caller public key was supplied`,
      });
    }

    // B.2: Manifest Authentication Succeeded
    const envelopeValidation = technicalAuditSignatureEnvelopeSchema.safeParse(
      options.envelope
    );
    if (!envelopeValidation.success) {
      return Object.freeze({
        outcome: "VERIFICATION_FAILED",
        cryptographicValidity: "NOT_EVALUATED",
        cryptographicBasis: "NOT_EVALUATED",
        institutionalProvenance: "NOT_EVALUATED",
        provenanceEvidence: "AUTHENTICATED_BUT_POLICY_REJECTED",
        temporalEvidenceLevel: "NOT_AVAILABLE",
        diagnosticCode: "ENVELOPE_SCHEMA_INVALID",
        reason: `Envelope schema validation failed: ${envelopeValidation.error.issues[0]?.message ?? "invalid envelope structure"}`,
      });
    }
    const envelope = envelopeValidation.data;

    // Resolve identity by keyId inside authenticated registry
    const identity = authResult.registry.getIdentityByKeyId(envelope.keyId);

    if (identity === undefined) {
      if (options.publicKey !== undefined && options.publicKey !== null) {
        const cryptoResult = verifyAuditSignature({
          envelope: options.envelope,
          document: options.document,
          publicKey: options.publicKey,
          expectedConstraints: options.expectedConstraints,
        });

        if (cryptoResult.valid) {
          return Object.freeze({
            outcome: "INSTITUTIONAL_VERIFICATION_REJECTED",
            cryptographicValidity: "VALID",
            cryptographicBasis: "CALLER_SUPPLIED_KEY",
            institutionalProvenance: "AUTHENTICATED",
            provenanceEvidence: "AUTHENTICATED_BUT_POLICY_REJECTED",
            temporalEvidenceLevel: isIsoDateTime(cryptoResult.issuedAt)
              ? "DECLARED_TIME_ONLY"
              : "NOT_AVAILABLE",
            diagnosticCode: "UNKNOWN_IDENTITY",
            reason: `Key identifier '${envelope.keyId}' is not present in the authenticated institutional identity registry`,
            provenanceRecord: authResult.provenanceRecord,
            phaseId: cryptoResult.phaseId,
            auditName: cryptoResult.auditName,
            commitHead: cryptoResult.commitHead,
            dictamen: cryptoResult.dictamen,
            documentSha256: cryptoResult.documentSha256,
            keyId: cryptoResult.keyId,
            issuedAt: cryptoResult.issuedAt,
            context: cryptoResult.context,
          });
        }

        return Object.freeze({
          outcome: "VERIFICATION_FAILED",
          cryptographicValidity: determineCryptoValidity(cryptoResult.diagnosticCode),
          cryptographicBasis: "NOT_EVALUATED",
          institutionalProvenance: "NOT_EVALUATED",
          provenanceEvidence: "AUTHENTICATED_BUT_POLICY_REJECTED",
          temporalEvidenceLevel: "NOT_AVAILABLE",
          diagnosticCode: cryptoResult.diagnosticCode,
          reason: cryptoResult.reason,
        });
      }

      return Object.freeze({
        outcome: "INSTITUTIONAL_VERIFICATION_REJECTED",
        cryptographicValidity: "NOT_EVALUATED",
        cryptographicBasis: "NOT_EVALUATED",
        institutionalProvenance: "AUTHENTICATED",
        provenanceEvidence: "AUTHENTICATED_BUT_POLICY_REJECTED",
        temporalEvidenceLevel: "NOT_AVAILABLE",
        diagnosticCode: "UNKNOWN_IDENTITY",
        reason: `Key identifier '${envelope.keyId}' is not present in the authenticated institutional identity registry, and no caller key was supplied to verify cryptographic validity`,
        provenanceRecord: authResult.provenanceRecord,
      });
    }

    // Extract SPKI DER of authenticated identity public key
    const identityKeySpki = extractEd25519SpkiDer(identity.publicKeyPem);
    if (!identityKeySpki.spkiDer) {
      return Object.freeze({
        outcome: "VERIFICATION_FAILED",
        cryptographicValidity: "NOT_EVALUATED",
        cryptographicBasis: "NOT_EVALUATED",
        institutionalProvenance: "NOT_EVALUATED",
        provenanceEvidence: "AUTHENTICATED_BUT_POLICY_REJECTED",
        temporalEvidenceLevel: "NOT_AVAILABLE",
        diagnosticCode: identityKeySpki.errorDiagnostic ?? "PUBLIC_KEY_INVALID",
        reason: identityKeySpki.errorReason ?? "Invalid public key in institutional identity",
      });
    }

    // If caller ALSO supplied a public key, enforce strict binary SPKI DER equality
    if (options.publicKey !== undefined && options.publicKey !== null) {
      const callerKeySpki = extractEd25519SpkiDer(options.publicKey);
      if (!callerKeySpki.spkiDer) {
        return Object.freeze({
          outcome: "VERIFICATION_FAILED",
          cryptographicValidity: "NOT_EVALUATED",
          cryptographicBasis: "NOT_EVALUATED",
          institutionalProvenance: "NOT_EVALUATED",
          provenanceEvidence: "AUTHENTICATED_BUT_POLICY_REJECTED",
          temporalEvidenceLevel: "NOT_AVAILABLE",
          diagnosticCode: callerKeySpki.errorDiagnostic ?? "PUBLIC_KEY_INVALID",
          reason: callerKeySpki.errorReason ?? "Supplied caller public key is invalid",
        });
      }

      if (!callerKeySpki.spkiDer.equals(identityKeySpki.spkiDer)) {
        return Object.freeze({
          outcome: "INSTITUTIONAL_VERIFICATION_REJECTED",
          cryptographicValidity: "NOT_EVALUATED",
          cryptographicBasis: "NOT_EVALUATED",
          institutionalProvenance: "AUTHENTICATED",
          provenanceEvidence: "AUTHENTICATED_BUT_POLICY_REJECTED",
          temporalEvidenceLevel: "NOT_AVAILABLE",
          diagnosticCode: "PUBLIC_KEY_MISMATCH",
          reason:
            "Supplied caller public key SPKI DER does not match authenticated institutional identity public key",
          provenanceRecord: authResult.provenanceRecord,
          identity,
        });
      }
    }

    // Verify mathematical signature against authenticated identity key
    const cryptoResult = verifyAuditSignature({
      envelope: options.envelope,
      document: options.document,
      publicKey: identity.publicKeyPem,
      expectedConstraints: options.expectedConstraints,
    });

    if (!cryptoResult.valid) {
      return Object.freeze({
        outcome: "VERIFICATION_FAILED",
        cryptographicValidity: determineCryptoValidity(cryptoResult.diagnosticCode),
        cryptographicBasis: "NOT_EVALUATED",
        institutionalProvenance: "NOT_EVALUATED",
        provenanceEvidence: "AUTHENTICATED_BUT_POLICY_REJECTED",
        temporalEvidenceLevel: "NOT_AVAILABLE",
        diagnosticCode: cryptoResult.diagnosticCode,
        reason: cryptoResult.reason,
      });
    }

    // Evaluate governance lifecycle eligibility
    const eligibility = evaluateVerificationEligibility(
      authResult.registry,
      envelope.keyId,
      {
        issuedAtDeclared: cryptoResult.issuedAt,
      }
    );

    if (!eligibility.eligible) {
      return Object.freeze({
        outcome: "INSTITUTIONAL_VERIFICATION_REJECTED",
        cryptographicValidity: "VALID",
        cryptographicBasis: "AUTHENTICATED_IDENTITY_KEY",
        institutionalProvenance: "AUTHENTICATED",
        provenanceEvidence: "AUTHENTICATED_BUT_POLICY_REJECTED",
        temporalEvidenceLevel: isIsoDateTime(cryptoResult.issuedAt)
          ? "DECLARED_TIME_ONLY"
          : "NOT_AVAILABLE",
        diagnosticCode: eligibility.diagnosticCode ?? "GOVERNANCE_POLICY_REJECTED",
        reason:
          eligibility.reason ??
          "Identity is not eligible for historical verification under institutional governance policy",
        provenanceRecord: authResult.provenanceRecord,
        identity,
        phaseId: cryptoResult.phaseId,
        auditName: cryptoResult.auditName,
        commitHead: cryptoResult.commitHead,
        dictamen: cryptoResult.dictamen,
        documentSha256: cryptoResult.documentSha256,
        keyId: cryptoResult.keyId,
        issuedAt: cryptoResult.issuedAt,
        context: cryptoResult.context,
      });
    }

    // Check if manifest is STALE (historical retrospective verification only)
    if (authResult.provenanceRecord.freshnessStatus === "STALE") {
      return Object.freeze({
        outcome: "INSTITUTIONALLY_AUTHENTICATED_HISTORICAL_ONLY",
        cryptographicValidity: "VALID",
        cryptographicBasis: "AUTHENTICATED_IDENTITY_KEY",
        institutionalProvenance: "AUTHENTICATED",
        provenanceEvidence: "AUTHENTICATED_HISTORICAL_ONLY",
        eligibility: "ELIGIBLE",
        temporalEvidenceLevel: "DECLARED_TIME_ONLY",
        phaseId: cryptoResult.phaseId,
        auditName: cryptoResult.auditName,
        commitHead: cryptoResult.commitHead,
        dictamen: cryptoResult.dictamen,
        documentSha256: cryptoResult.documentSha256,
        keyId: cryptoResult.keyId,
        issuedAt: cryptoResult.issuedAt,
        context: cryptoResult.context,
        identity,
        provenanceRecord: authResult.provenanceRecord,
      });
    }

    // In local offline mode without external verifiable time authority / ledger,
    // independent current trust cannot be established. All authenticated non-stale
    // manifests (FRESHNESS_UNKNOWN, ROLLBACK_NOT_DETECTED_AGAINST_BASELINE, or offline FRESH)
    // map to INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN.
    // The ordinary success outcome (INSTITUTIONALLY_AUTHENTICATED_AND_VALID) remains
    // unreachable with currently available offline evidence to prevent fabricating current trust.
    return Object.freeze({
      outcome: "INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN",
      cryptographicValidity: "VALID",
      cryptographicBasis: "AUTHENTICATED_IDENTITY_KEY",
      institutionalProvenance: "AUTHENTICATED",
      provenanceEvidence: "AUTHENTICATED_FRESHNESS_UNPROVEN",
      eligibility: "ELIGIBLE",
      temporalEvidenceLevel: "DECLARED_TIME_ONLY",
      phaseId: cryptoResult.phaseId,
      auditName: cryptoResult.auditName,
      commitHead: cryptoResult.commitHead,
      dictamen: cryptoResult.dictamen,
      documentSha256: cryptoResult.documentSha256,
      keyId: cryptoResult.keyId,
      issuedAt: cryptoResult.issuedAt,
      context: cryptoResult.context,
      identity,
      provenanceRecord: authResult.provenanceRecord,
    });
  } catch (err: unknown) {
    let hasManifest = false;
    try {
      hasManifest =
        options !== null &&
        typeof options === "object" &&
        "manifestDocument" in options &&
        options.manifestDocument !== undefined &&
        options.manifestDocument !== null;
    } catch {
      hasManifest = false;
    }

    return Object.freeze({
      outcome: "VERIFICATION_FAILED",
      cryptographicValidity: "NOT_EVALUATED",
      cryptographicBasis: "NOT_EVALUATED",
      institutionalProvenance: "NOT_EVALUATED",
      provenanceEvidence: hasManifest ? "AUTHENTICATION_FAILED" : "NOT_PROVIDED",
      temporalEvidenceLevel: "NOT_AVAILABLE",
      diagnosticCode: "UNEXPECTED_VERIFICATION_ERROR",
      reason:
        err instanceof Error
          ? err.message
          : "Unexpected verification error occurred in pipeline",
    });
  }
}
