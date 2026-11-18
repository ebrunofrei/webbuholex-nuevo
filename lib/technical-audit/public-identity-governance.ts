/**
 * ED25519 PUBLIC IDENTITY GOVERNANCE KERNEL
 *
 * TASK: SIG-03-A10.12.6 — IMPLEMENTACIÓN LOCAL DEL NÚCLEO DE GOBIERNO DE IDENTIDADES ED25519
 *
 * Independent, local, pure, and strictly-typed core to represent, validate, and evaluate
 * Ed25519 public identities intended exclusively for TECHNICAL_AUDIT_REPORT_SIGNATURE.
 *
 * ARCHITECTURAL SAFETY & ISOLATION INVARIANTS:
 * 1. STRICT SEPARATION FROM OPERATIONAL AUTHORIZATION:
 *    - Purpose is invariant: 'TECHNICAL_AUDIT_REPORT_SIGNATURE'.
 *    - Execution authority is invariant: 'NONE_AUDIT_ONLY'.
 *    - Never confers authority for containers, Docker, PostgreSQL, migrations, or Evidence Bridge.
 *    - Incompatible with OperatorAuthorizer and Evidence Ledger operator trust contracts.
 * 2. AUTHENTICATED KEY IDENTITY & DETERMINISTIC DERIVATION:
 *    - keyId is derived deterministically from the SHA-256 fingerprint of the SPKI DER encoding.
 *    - Format: "ed25519-spki-sha256:<64 lowercase hex>".
 *    - Rejects any declared keyId that does not strictly match the computed keyId.
 * 3. STRICT PUBLIC KEY BOUNDARY & FAIL-CLOSED VALIDATION:
 *    - Accepts exclusively valid Ed25519 public keys.
 *    - Strictly rejects private keys, encrypted private keys, and non-Ed25519 algorithms.
 *    - Strictly rejects corrupted or unparseable PEM material.
 * 4. LIFECYCLE STATES & DUAL-TRACK EVALUATION:
 *    - Models four explicit states: PREPARED, ACTIVE, RETIRED, COMPROMISED.
 *    - Strictly separates signing eligibility (forward-looking) from historical verifiability (backward-looking).
 *    - Rejects signing if there is not exactly one ACTIVE identity in the trusted registry.
 *    - Retired identities remain eligible for historical verification of pre-retirement signatures.
 *    - Compromised identities are completely revoked from both signing and verification trust.
 * 5. UNTRUSTED PROVENANCE & DECLARED TIME SEMANTICS:
 *    - External event logs and unverified collections cannot be presumed authentic.
 *    - issuedAt and validity timestamps are treated as declared dates, never as certified proof.
 * 6. ZERO SIDE EFFECTS & IMMUTABILITY:
 *    - Pure functions and immutable data structures only.
 *    - Zero automated mutations, zero timers, zero external persistence, zero network.
 * 7. STRICT TYPE SAFETY:
 *    - Zero 'as any', zero 'as unknown as', zero '@ts-ignore', zero '@ts-expect-error',
 *      zero 'eslint-disable'.
 */

import crypto from "node:crypto";
import { z } from "zod";

// =========================================================================
// SECTION I: CONSTANTS & PROTOCOL INVARIANTS
// =========================================================================

export const TECHNICAL_AUDIT_PURPOSE = "TECHNICAL_AUDIT_REPORT_SIGNATURE" as const;
export const TECHNICAL_AUDIT_EXECUTION_AUTHORITY = "NONE_AUDIT_ONLY" as const;
export const AUDIT_KEY_ID_PREFIX = "ed25519-spki-sha256:" as const;
export const AUDIT_KEY_ALGORITHM = "ed25519" as const;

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

export interface CreatePublicIdentityInput {
  readonly publicKeyPem: string;
  readonly state: PublicIdentityState | string;
  readonly declaredKeyId?: string | undefined;
  readonly description?: string | undefined;
  readonly validFromDeclared?: string | undefined;
  readonly validUntilDeclared?: string | undefined;
}

// =========================================================================
// SECTION IV: DETERMINISTIC KEY ID & PUBLIC KEY VALIDATION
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

    // Strict public key boundary check: reject private keys immediately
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

  // Validate asymmetric algorithm
  if (publicKeyObject.asymmetricKeyType !== "ed25519") {
    throw new TechnicalAuditIdentityError(
      `Unsupported key algorithm '${publicKeyObject.asymmetricKeyType ?? "unknown"}': expected 'ed25519'`,
      "ALGORITHM_MISMATCH"
    );
  }

  // Export SPKI DER bytes and compute SHA-256 fingerprint
  const spkiDer = publicKeyObject.export({ type: "spki", format: "der" });
  const fingerprintHex = crypto.createHash("sha256").update(spkiDer).digest("hex");

  return `${AUDIT_KEY_ID_PREFIX}${fingerprintHex}`;
}

/**
 * Creates, validates, and freezes a PublicIdentity domain object.
 *
 * Enforces:
 * - Public key validity and Ed25519 algorithm.
 * - Exact match between declared and computed keyId.
 * - Valid state from enumeration.
 * - Protocol invariants: purpose and executionAuthority.
 */
export function createPublicIdentity(input: CreatePublicIdentityInput): PublicIdentity {
  // Validate state
  const stateResult = publicIdentityStateSchema.safeParse(input.state);
  if (!stateResult.success) {
    throw new TechnicalAuditIdentityError(
      `Unknown or invalid identity state '${input.state}'`,
      "INVALID_STATE"
    );
  }

  // Compute deterministic keyId from public key material
  const computedKeyId = computeEd25519KeyId(input.publicKeyPem);

  // If a declared keyId was supplied, enforce exact strict match (H3: no trim, no empty/whitespace tolerance)
  if (input.declaredKeyId !== undefined) {
    if (input.declaredKeyId !== computedKeyId) {
      throw new TechnicalAuditIdentityError(
        `Declared keyId '${input.declaredKeyId}' does not match computed SPKI fingerprint '${computedKeyId}' exactly`,
        "KEY_ID_MISMATCH"
      );
    }
  }

  // Canonicalize public key PEM string
  const keyObj = crypto.createPublicKey(input.publicKeyPem.trim());
  const canonicalPemBuffer = keyObj.export({ type: "spki", format: "pem" });
  const canonicalPem =
    typeof canonicalPemBuffer === "string" ? canonicalPemBuffer : canonicalPemBuffer.toString("utf8");

  const identity: PublicIdentity = Object.freeze({
    keyId: computedKeyId,
    publicKeyPem: canonicalPem,
    state: stateResult.data,
    algorithm: AUDIT_KEY_ALGORITHM,
    purpose: TECHNICAL_AUDIT_PURPOSE,
    executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
    description: input.description?.trim(),
    validFromDeclared: input.validFromDeclared,
    validUntilDeclared: input.validUntilDeclared,
  });

  const validation = publicIdentitySchema.safeParse(identity);
  if (!validation.success) {
    throw new TechnicalAuditIdentityError(
      `Public identity schema validation failed: ${validation.error.issues[0]?.message ?? "invalid"}`,
      "SCHEMA_VALIDATION_FAILED"
    );
  }

  return identity;
}

// =========================================================================
// SECTION V: IDENTITY REGISTRY & PROVENANCE BOUNDARY
// =========================================================================

export type RegistryProvenanceStatus = "AUTHENTICATED" | "PROVENANCE_UNVERIFIED";

export const REGISTRY_PROVENANCE_STATUSES: readonly RegistryProvenanceStatus[] = [
  "AUTHENTICATED",
  "PROVENANCE_UNVERIFIED",
] as const;

export const registryProvenanceStatusSchema = z.enum(["AUTHENTICATED", "PROVENANCE_UNVERIFIED"]);

export interface IdentityRegistry {
  readonly identities: readonly PublicIdentity[];
  readonly provenanceStatus: RegistryProvenanceStatus;
  readonly getIdentityByKeyId: (keyId: string) => PublicIdentity | undefined;
  readonly getActiveIdentities: () => readonly PublicIdentity[];
}

/**
 * Creates an immutable IdentityRegistry containing a collection of public identities.
 *
 * Runtime Hardening & Governance Boundaries:
 * 1. Treats all incoming elements as UNTRUSTED runtime data, regardless of static TypeScript typing.
 * 2. Enforces strict structural schema validation (rejects null, non-objects, missing fields,
 *    and extra unexpected properties).
 * 3. Recalculates deterministic keyId from Ed25519 SPKI DER material, rejecting private keys,
 *    corrupt PEMs, and non-Ed25519 algorithms fail-closed.
 * 4. Demands exact match between declared keyId and computed keyId (rejects tampered or forged IDs).
 * 5. Validates lifecycle state, purpose (TECHNICAL_AUDIT_REPORT_SIGNATURE) and
 *    executionAuthority (NONE_AUDIT_ONLY).
 * 6. Constructs isolated, deeply frozen defensive copies to prevent any external post-construction
 *    mutations from compromising the registry or its governance evaluations.
 * 7. Default provenance status is strictly "PROVENANCE_UNVERIFIED" (fail-closed, Rule H1).
 *    Omitting provenanceStatus never produces "AUTHENTICATED".
 * 8. "AUTHENTICATED" is currently a declarative status asserted by the caller within
 *    this local domain model. It does NOT constitute independent cryptographic proof of
 *    origin or chain of custody (which is deferred to a future phase).
 * 9. Rejects contradictory keyId duplicates:
 *    - Differing public key PEM content -> CONTRADICTORY_KEY_DUPLICATE
 *    - Differing lifecycle state -> CONTRADICTORY_STATE_DUPLICATE
 *    - Differing declared temporal boundaries or metadata (validFromDeclared,
 *      validUntilDeclared, description, algorithm, purpose, executionAuthority) ->
 *      CONTRADICTORY_METADATA_DUPLICATE (Rule H2).
 * 10. Truly identical duplicates are deduplicated seamlessly without order-dependent
 *     metadata survival.
 */
export function createIdentityRegistry(
  identities: readonly PublicIdentity[] | readonly unknown[] | unknown,
  provenanceStatus: RegistryProvenanceStatus | string = "PROVENANCE_UNVERIFIED"
): IdentityRegistry {
  if (
    provenanceStatus !== "AUTHENTICATED" &&
    provenanceStatus !== "PROVENANCE_UNVERIFIED"
  ) {
    throw new TechnicalAuditIdentityError(
      `Invalid registry provenance status '${String(provenanceStatus)}'`,
      "INVALID_PROVENANCE_STATUS"
    );
  }

  if (!Array.isArray(identities)) {
    throw new TechnicalAuditIdentityError(
      "Identities parameter must be an array",
      "INVALID_REGISTRY_INPUT"
    );
  }

  const byKeyId = new Map<string, PublicIdentity>();

  for (let i = 0; i < identities.length; i++) {
    const rawIdentity = identities[i];

    // 1. Reject null / non-object / array
    if (rawIdentity === null || typeof rawIdentity !== "object" || Array.isArray(rawIdentity)) {
      throw new TechnicalAuditIdentityError(
        `Identity at index ${i} is null or not a valid object`,
        "INVALID_IDENTITY_STRUCTURE"
      );
    }

    // 2. Validate strict runtime schema (rejects extra unexpected properties, missing fields, invalid formats)
    const schemaResult = publicIdentitySchema.safeParse(rawIdentity);
    if (!schemaResult.success) {
      const firstIssue = schemaResult.error.issues[0];
      const issuePath = firstIssue?.path.join(".") ?? "identity";
      const issueMsg = firstIssue?.message ?? "schema validation failed";
      throw new TechnicalAuditIdentityError(
        `Identity at index ${i} failed structural validation at '${issuePath}': ${issueMsg}`,
        "INVALID_IDENTITY_STRUCTURE"
      );
    }

    const validated = schemaResult.data;

    // 3. Recalculate deterministic keyId from public key material (re-enforces SPKI DER, rejecting private keys & non-Ed25519 algorithms)
    const recomputedKeyId = computeEd25519KeyId(validated.publicKeyPem);

    // 4. Enforce exact match with declared keyId
    if (recomputedKeyId !== validated.keyId) {
      throw new TechnicalAuditIdentityError(
        `Identity keyId '${validated.keyId}' does not match recomputed Ed25519 SPKI fingerprint '${recomputedKeyId}'`,
        "KEY_ID_MISMATCH"
      );
    }

    // 5. Canonicalize PEM representation for determinism
    const keyObj = crypto.createPublicKey(validated.publicKeyPem.trim());
    const canonicalPemBuffer = keyObj.export({ type: "spki", format: "pem" });
    const canonicalPem =
      typeof canonicalPemBuffer === "string" ? canonicalPemBuffer : canonicalPemBuffer.toString("utf8");

    // 6. Construct deep, isolated, frozen defensive copy (immune to external mutations)
    const isolatedIdentity: PublicIdentity = Object.freeze({
      keyId: recomputedKeyId,
      publicKeyPem: canonicalPem,
      state: validated.state,
      algorithm: AUDIT_KEY_ALGORITHM,
      purpose: TECHNICAL_AUDIT_PURPOSE,
      executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
      description: validated.description?.trim(),
      validFromDeclared: validated.validFromDeclared,
      validUntilDeclared: validated.validUntilDeclared,
    });

    // 7. Deduplication & contradiction checks (Rules H1 & H2)
    const existing = byKeyId.get(isolatedIdentity.keyId);
    if (existing !== undefined) {
      // 7a. Verify public key PEM equivalence (defense in depth)
      if (existing.publicKeyPem.trim() !== isolatedIdentity.publicKeyPem.trim()) {
        throw new TechnicalAuditIdentityError(
          `Contradictory public key duplicate detected for keyId '${isolatedIdentity.keyId}'`,
          "CONTRADICTORY_KEY_DUPLICATE"
        );
      }

      // 7b. Verify lifecycle state equivalence
      if (existing.state !== isolatedIdentity.state) {
        throw new TechnicalAuditIdentityError(
          `Contradictory state duplicate detected for keyId '${isolatedIdentity.keyId}' ('${existing.state}' vs '${isolatedIdentity.state}')`,
          "CONTRADICTORY_STATE_DUPLICATE"
        );
      }

      // 7c. Verify metadata equivalence
      const existingValidFrom = existing.validFromDeclared ?? undefined;
      const incomingValidFrom = isolatedIdentity.validFromDeclared ?? undefined;
      if (existingValidFrom !== incomingValidFrom) {
        throw new TechnicalAuditIdentityError(
          `Contradictory validFromDeclared duplicate detected for keyId '${isolatedIdentity.keyId}' ('${String(existingValidFrom)}' vs '${String(incomingValidFrom)}')`,
          "CONTRADICTORY_METADATA_DUPLICATE"
        );
      }

      const existingValidUntil = existing.validUntilDeclared ?? undefined;
      const incomingValidUntil = isolatedIdentity.validUntilDeclared ?? undefined;
      if (existingValidUntil !== incomingValidUntil) {
        throw new TechnicalAuditIdentityError(
          `Contradictory validUntilDeclared duplicate detected for keyId '${isolatedIdentity.keyId}' ('${String(existingValidUntil)}' vs '${String(incomingValidUntil)}')`,
          "CONTRADICTORY_METADATA_DUPLICATE"
        );
      }

      const existingDesc = existing.description?.trim() ?? undefined;
      const incomingDesc = isolatedIdentity.description?.trim() ?? undefined;
      if (existingDesc !== incomingDesc) {
        throw new TechnicalAuditIdentityError(
          `Contradictory description duplicate detected for keyId '${isolatedIdentity.keyId}' ('${String(existingDesc)}' vs '${String(incomingDesc)}')`,
          "CONTRADICTORY_METADATA_DUPLICATE"
        );
      }

      if (
        existing.algorithm !== isolatedIdentity.algorithm ||
        existing.purpose !== isolatedIdentity.purpose ||
        existing.executionAuthority !== isolatedIdentity.executionAuthority
      ) {
        throw new TechnicalAuditIdentityError(
          `Contradictory protocol invariant duplicate detected for keyId '${isolatedIdentity.keyId}'`,
          "CONTRADICTORY_METADATA_DUPLICATE"
        );
      }

      // Completely identical duplicate: continue without modifying existing
      continue;
    }

    byKeyId.set(isolatedIdentity.keyId, isolatedIdentity);
  }

  const frozenIdentities = Object.freeze(Array.from(byKeyId.values()));

  return Object.freeze({
    identities: frozenIdentities,
    provenanceStatus: provenanceStatus as RegistryProvenanceStatus,
    getIdentityByKeyId(keyId: string): PublicIdentity | undefined {
      return byKeyId.get(keyId);
    },
    getActiveIdentities(): readonly PublicIdentity[] {
      return Object.freeze(frozenIdentities.filter((id) => id.state === "ACTIVE"));
    },
  });
}

// =========================================================================
// SECTION VI: DUAL-TRACK EVALUATION: SIGNING VS VERIFICATION
// =========================================================================

export interface SigningEligibilityResult {
  readonly eligible: boolean;
  readonly activeIdentity?: PublicIdentity | undefined;
  readonly diagnosticCode?: string | undefined;
  readonly reason?: string | undefined;
}

export interface VerificationEligibilityContext {
  readonly issuedAtDeclared?: string | undefined;
}

export interface VerificationEligibilityResult {
  readonly eligible: boolean;
  readonly identity?: PublicIdentity | undefined;
  readonly diagnosticCode?: string | undefined;
  readonly reason?: string | undefined;
}

/**
 * Evaluates whether the trusted registry is eligible to issue a NEW technical audit signature.
 *
 * Governance Rules:
 * 1. Provenance must be strictly "AUTHENTICATED"; unverified collections are rejected fail-closed.
 *    IMPORTANT: "AUTHENTICATED" is currently a declarative status asserted by the caller within
 *    this local domain model. It does NOT constitute independent cryptographic proof of origin
 *    or chain of custody (which is deferred to a future phase).
 * 2. Exactly one identity must have state === "ACTIVE".
 *    - 0 active identities -> NO_ACTIVE_IDENTITY.
 *    - >1 active identities -> MULTIPLE_ACTIVE_IDENTITIES (ambiguous authority).
 * 3. If targetKeyId is specified, it must match the single active identity.
 */
export function evaluateSigningEligibility(
  registry: IdentityRegistry,
  targetKeyId?: string
): SigningEligibilityResult {
  // Provenance guard: strictly requires AUTHENTICATED (fail-closed for any unverified or unexpected status)
  if (registry.provenanceStatus !== "AUTHENTICATED") {
    return {
      eligible: false,
      diagnosticCode: "PROVENANCE_UNVERIFIED",
      reason: "Registry provenance has not been authenticated; cannot authorize new signatures",
    };
  }

  const activeIdentities = registry.getActiveIdentities();

  if (activeIdentities.length === 0) {
    return {
      eligible: false,
      diagnosticCode: "NO_ACTIVE_IDENTITY",
      reason: "Trusted registry has zero active identities; no key is authorized to sign new documents",
    };
  }

  if (activeIdentities.length > 1) {
    return {
      eligible: false,
      diagnosticCode: "MULTIPLE_ACTIVE_IDENTITIES",
      reason: `Trusted registry has ${activeIdentities.length} active identities; ambiguous signing authority is strictly forbidden`,
    };
  }

  const active = activeIdentities[0]!;

  if (targetKeyId !== undefined && targetKeyId.trim().length > 0) {
    if (targetKeyId.trim() !== active.keyId) {
      return {
        eligible: false,
        diagnosticCode: "KEY_NOT_ACTIVE",
        reason: `Target key '${targetKeyId}' is not the single active identity ('${active.keyId}') authorized for new signatures`,
      };
    }
  }

  return {
    eligible: true,
    activeIdentity: active,
  };
}

/**
 * Evaluates whether an identity in the trusted registry is eligible to VERIFY an audit signature.
 *
 * Architectural & Cryptographic Boundaries:
 * 1. Mathematical vs Institutional Separation:
 *    - Mathematical verification (pure Ed25519 signature bytes matching document payload) is
 *      executed by TechnicalAuditSigner using crypto.verify.
 *    - This function evaluates ONLY institutional trust and governance eligibility.
 * 2. Signing vs Verification Separation:
 *    - evaluateSigningEligibility governs the authority to issue NEW signatures (strict single ACTIVE key).
 *    - evaluateVerificationEligibility governs the acceptance of historical signatures.
 * 3. Compromised Keys:
 *    - A COMPROMISED key may remain mathematically verifiable against pre-compromise signatures,
 *      but institutional trust is revoked fail-closed (KEY_COMPROMISED) because without an RFC 3161
 *      cryptographic timestamp authority (TSA), backdating cannot be disproved.
 * 4. Temporal Consistency & Declared Boundaries (R10):
 *    - RETIRED identities require BOTH issuedAtDeclared in context AND validUntilDeclared on the
 *      identity; otherwise rejected fail-closed with INSUFFICIENT_TEMPORAL_DATA.
 *    - ACTIVE identities with declared boundaries (validFromDeclared or validUntilDeclared) require
 *      issuedAtDeclared in context; otherwise rejected with INSUFFICIENT_TEMPORAL_DATA.
 *    - ACTIVE identities without declared boundaries retain open temporal validity while in ACTIVE state.
 *    - Strict boundary checks:
 *      * issuedAtDeclared < validFromDeclared -> ISSUED_BEFORE_VALIDITY
 *      * issuedAtDeclared > validUntilDeclared (ACTIVE) -> ISSUED_AFTER_EXPIRATION
 *      * issuedAtDeclared > validUntilDeclared (RETIRED) -> ISSUED_AFTER_RETIREMENT
 *      * Exact boundary dates (issuedAtDeclared === validFromDeclared or validUntilDeclared) are valid.
 *    - CRITICAL: issuedAtDeclared is an uncertified declared date from the document envelope, NOT
 *      independent cryptographic proof of time. If independent timestamping is absent, the actual
 *      historical time of signing is not cryptographically proven.
 * 5. Prepared Keys:
 *    - Ineligible for historical verification (has never held signing authority).
 * 6. Defensive Runtime Validation:
 *    - context must be an object when provided; malformed context produces INVALID_VERIFICATION_CONTEXT
 *      or INVALID_DECLARED_DATE without unhandled runtime exceptions.
 */
export function evaluateVerificationEligibility(
  registry: IdentityRegistry,
  keyId: string,
  context?: VerificationEligibilityContext | unknown
): VerificationEligibilityResult {
  // Provenance guard (H1): fail-closed if registry provenance is not AUTHENTICATED
  if (registry.provenanceStatus !== "AUTHENTICATED") {
    const identity = registry.getIdentityByKeyId(keyId);
    return {
      eligible: false,
      identity,
      diagnosticCode: "PROVENANCE_UNVERIFIED",
      reason: "Registry provenance has not been authenticated; cannot establish institutional verification eligibility",
    };
  }

  const identity = registry.getIdentityByKeyId(keyId);

  if (identity === undefined) {
    return {
      eligible: false,
      diagnosticCode: "UNKNOWN_IDENTITY",
      reason: `Key identifier '${keyId}' is not present in the trusted identity registry`,
    };
  }

  // Compromised keys are revoked fail-closed
  if (identity.state === "COMPROMISED") {
    return {
      eligible: false,
      identity,
      diagnosticCode: "KEY_COMPROMISED",
      reason: `Identity '${keyId}' is marked as COMPROMISED; signature verification is revoked and distrusted`,
    };
  }

  // Prepared keys have never been authorized
  if (identity.state === "PREPARED") {
    return {
      eligible: false,
      identity,
      diagnosticCode: "KEY_NOT_YET_ACTIVE",
      reason: `Identity '${keyId}' is in PREPARED state and has never been authorized to issue signatures`,
    };
  }

  // Defensive context validation (Runtime Boundary Hardening)
  let parsedIssuedAtTimestamp: number | undefined;
  let rawIssuedAtString: string | undefined;

  if (context !== undefined) {
    if (context === null || typeof context !== "object" || Array.isArray(context)) {
      return {
        eligible: false,
        identity,
        diagnosticCode: "INVALID_VERIFICATION_CONTEXT",
        reason: "Verification context must be an object when provided",
      };
    }

    const contextObj = context as Record<string, unknown>;
    const rawIssuedAt = contextObj.issuedAtDeclared;

    if (rawIssuedAt !== undefined) {
      if (typeof rawIssuedAt !== "string") {
        return {
          eligible: false,
          identity,
          diagnosticCode: "INVALID_DECLARED_DATE",
          reason: "Declared issuance date (issuedAtDeclared) must be a string",
        };
      }

      if (rawIssuedAt.trim().length === 0) {
        return {
          eligible: false,
          identity,
          diagnosticCode: "INVALID_DECLARED_DATE",
          reason: "Declared issuance date must not be empty or whitespace",
        };
      }

      const isoDateResult = z.string().datetime({ offset: true }).safeParse(rawIssuedAt);
      const parsedTime = Date.parse(rawIssuedAt);

      if (!isoDateResult.success || Number.isNaN(parsedTime)) {
        return {
          eligible: false,
          identity,
          diagnosticCode: "INVALID_DECLARED_DATE",
          reason: `Declared issuance date '${rawIssuedAt}' is not a valid ISO 8601 date-time`,
        };
      }

      parsedIssuedAtTimestamp = parsedTime;
      rawIssuedAtString = rawIssuedAt;
    }
  }

  // Active keys: evaluate declared boundaries if present
  if (identity.state === "ACTIVE") {
    const hasTemporalBoundaries =
      identity.validFromDeclared !== undefined || identity.validUntilDeclared !== undefined;

    if (hasTemporalBoundaries) {
      if (parsedIssuedAtTimestamp === undefined || rawIssuedAtString === undefined) {
        return {
          eligible: false,
          identity,
          diagnosticCode: "INSUFFICIENT_TEMPORAL_DATA",
          reason: "Active identity defines declared temporal boundaries; issuedAtDeclared is required in context to verify temporal eligibility",
        };
      }

      if (identity.validFromDeclared !== undefined) {
        const validFromTime = Date.parse(identity.validFromDeclared);
        if (!Number.isNaN(validFromTime) && parsedIssuedAtTimestamp < validFromTime) {
          return {
            eligible: false,
            identity,
            diagnosticCode: "ISSUED_BEFORE_VALIDITY",
            reason: `Declared issuance date '${rawIssuedAtString}' is before the identity validity start date '${identity.validFromDeclared}'`,
          };
        }
      }

      if (identity.validUntilDeclared !== undefined) {
        const validUntilTime = Date.parse(identity.validUntilDeclared);
        if (!Number.isNaN(validUntilTime) && parsedIssuedAtTimestamp > validUntilTime) {
          return {
            eligible: false,
            identity,
            diagnosticCode: "ISSUED_AFTER_EXPIRATION",
            reason: `Declared issuance date '${rawIssuedAtString}' is after the identity expiration date '${identity.validUntilDeclared}'`,
          };
        }
      }
    }

    return {
      eligible: true,
      identity,
    };
  }

  // Retired keys: eligible for historical verification of pre-retirement documents
  if (identity.state === "RETIRED") {
    // 1. Require valid issuedAtDeclared
    if (parsedIssuedAtTimestamp === undefined || rawIssuedAtString === undefined) {
      return {
        eligible: false,
        identity,
        diagnosticCode: "INSUFFICIENT_TEMPORAL_DATA",
        reason: "Retired identity verification requires declared issuance date (issuedAtDeclared) to establish historical eligibility",
      };
    }

    // 2. Require valid validUntilDeclared on the identity
    if (identity.validUntilDeclared === undefined) {
      return {
        eligible: false,
        identity,
        diagnosticCode: "INSUFFICIENT_TEMPORAL_DATA",
        reason: "Retired identity lacks declared retirement boundary (validUntilDeclared); cannot evaluate temporal eligibility",
      };
    }

    const retiredTime = Date.parse(identity.validUntilDeclared);
    if (Number.isNaN(retiredTime)) {
      return {
        eligible: false,
        identity,
        diagnosticCode: "INSUFFICIENT_TEMPORAL_DATA",
        reason: "Retired identity contains an unparseable validUntilDeclared timestamp",
      };
    }

    // 3. Apply validFromDeclared if present
    if (identity.validFromDeclared !== undefined) {
      const validFromTime = Date.parse(identity.validFromDeclared);
      if (!Number.isNaN(validFromTime) && parsedIssuedAtTimestamp < validFromTime) {
        return {
          eligible: false,
          identity,
          diagnosticCode: "ISSUED_BEFORE_VALIDITY",
          reason: `Declared issuance date '${rawIssuedAtString}' is before the identity validity start date '${identity.validFromDeclared}'`,
        };
      }
    }

    // 4. Reject if issuedAtDeclared is strictly after validUntilDeclared
    if (parsedIssuedAtTimestamp > retiredTime) {
      return {
        eligible: false,
        identity,
        diagnosticCode: "ISSUED_AFTER_RETIREMENT",
        reason: `Declared issuance date '${rawIssuedAtString}' is after the identity retirement date '${identity.validUntilDeclared}'`,
      };
    }

    // Within boundaries: eligible for historical verification
    return {
      eligible: true,
      identity,
    };
  }

  return {
    eligible: false,
    identity,
    diagnosticCode: "UNSUPPORTED_STATE",
    reason: `Identity has unsupported state '${identity.state}'`,
  };
}

// =========================================================================
// SECTION VII: TYPED LIFECYCLE EVENT CONTRACTS (PURE SPECIFICATION)
// =========================================================================

export type TechnicalAuditLifecycleEventType =
  | "IDENTITY_PREPARED"
  | "IDENTITY_ACTIVATED"
  | "IDENTITY_RETIRED"
  | "IDENTITY_COMPROMISED";

export interface BaseLifecycleEvent {
  readonly eventId: string;
  readonly eventType: TechnicalAuditLifecycleEventType;
  readonly keyId: string;
  readonly timestampDeclared: string;
  readonly purpose: typeof TECHNICAL_AUDIT_PURPOSE;
  readonly executionAuthority: typeof TECHNICAL_AUDIT_EXECUTION_AUTHORITY;
  readonly notes?: string | undefined;
}

export interface IdentityPreparedEvent extends BaseLifecycleEvent {
  readonly eventType: "IDENTITY_PREPARED";
  readonly publicKeyPem: string;
}

export interface IdentityActivatedEvent extends BaseLifecycleEvent {
  readonly eventType: "IDENTITY_ACTIVATED";
  readonly previousActiveKeyId?: string | undefined;
}

export interface IdentityRetiredEvent extends BaseLifecycleEvent {
  readonly eventType: "IDENTITY_RETIRED";
  readonly reasonDescription?: string | undefined;
}

export interface IdentityCompromisedEvent extends BaseLifecycleEvent {
  readonly eventType: "IDENTITY_COMPROMISED";
  readonly compromiseDetails?: string | undefined;
}

export type TechnicalAuditLifecycleEvent =
  | IdentityPreparedEvent
  | IdentityActivatedEvent
  | IdentityRetiredEvent
  | IdentityCompromisedEvent;

export const identityPreparedEventSchema = z
  .object({
    eventId: z.string().min(1).max(128),
    eventType: z.literal("IDENTITY_PREPARED"),
    keyId: z.string().regex(/^ed25519-spki-sha256:[0-9a-f]{64}$/),
    timestampDeclared: z.string().datetime({ offset: true }),
    purpose: z.literal(TECHNICAL_AUDIT_PURPOSE),
    executionAuthority: z.literal(TECHNICAL_AUDIT_EXECUTION_AUTHORITY),
    publicKeyPem: z.string().min(1),
    notes: z.string().max(1024).optional(),
  })
  .strict();

export const identityActivatedEventSchema = z
  .object({
    eventId: z.string().min(1).max(128),
    eventType: z.literal("IDENTITY_ACTIVATED"),
    keyId: z.string().regex(/^ed25519-spki-sha256:[0-9a-f]{64}$/),
    timestampDeclared: z.string().datetime({ offset: true }),
    purpose: z.literal(TECHNICAL_AUDIT_PURPOSE),
    executionAuthority: z.literal(TECHNICAL_AUDIT_EXECUTION_AUTHORITY),
    previousActiveKeyId: z.string().regex(/^ed25519-spki-sha256:[0-9a-f]{64}$/).optional(),
    notes: z.string().max(1024).optional(),
  })
  .strict();

export const identityRetiredEventSchema = z
  .object({
    eventId: z.string().min(1).max(128),
    eventType: z.literal("IDENTITY_RETIRED"),
    keyId: z.string().regex(/^ed25519-spki-sha256:[0-9a-f]{64}$/),
    timestampDeclared: z.string().datetime({ offset: true }),
    purpose: z.literal(TECHNICAL_AUDIT_PURPOSE),
    executionAuthority: z.literal(TECHNICAL_AUDIT_EXECUTION_AUTHORITY),
    reasonDescription: z.string().max(512).optional(),
    notes: z.string().max(1024).optional(),
  })
  .strict();

export const identityCompromisedEventSchema = z
  .object({
    eventId: z.string().min(1).max(128),
    eventType: z.literal("IDENTITY_COMPROMISED"),
    keyId: z.string().regex(/^ed25519-spki-sha256:[0-9a-f]{64}$/),
    timestampDeclared: z.string().datetime({ offset: true }),
    purpose: z.literal(TECHNICAL_AUDIT_PURPOSE),
    executionAuthority: z.literal(TECHNICAL_AUDIT_EXECUTION_AUTHORITY),
    compromiseDetails: z.string().max(512).optional(),
    notes: z.string().max(1024).optional(),
  })
  .strict();

export const technicalAuditLifecycleEventSchema = z.discriminatedUnion("eventType", [
  identityPreparedEventSchema,
  identityActivatedEventSchema,
  identityRetiredEventSchema,
  identityCompromisedEventSchema,
]);

/**
 * Auxiliary schema defining exclusively the common envelope fields shared across lifecycle events.
 *
 * CAUTION: This schema validates exclusively the base envelope fields and rejects subtype fields.
 * To authoritatively validate concrete polymorphic lifecycle events and strictly
 * reject unexpected properties, consumers MUST use technicalAuditLifecycleEventSchema.
 */
export const auxiliaryBaseLifecycleEventSchema = z
  .object({
    eventId: z.string().min(1).max(128),
    eventType: z.enum(["IDENTITY_PREPARED", "IDENTITY_ACTIVATED", "IDENTITY_RETIRED", "IDENTITY_COMPROMISED"]),
    keyId: z.string().regex(/^ed25519-spki-sha256:[0-9a-f]{64}$/),
    timestampDeclared: z.string().datetime({ offset: true }),
    purpose: z.literal(TECHNICAL_AUDIT_PURPOSE),
    executionAuthority: z.literal(TECHNICAL_AUDIT_EXECUTION_AUTHORITY),
    notes: z.string().max(1024).optional(),
  })
  .strict();

export const baseLifecycleEventSchema = auxiliaryBaseLifecycleEventSchema;
