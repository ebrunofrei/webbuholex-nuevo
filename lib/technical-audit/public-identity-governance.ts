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
import * as manifestVerifier from "./public-identity-manifest.js";
import {
  TECHNICAL_AUDIT_PURPOSE,
  TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
  AUDIT_KEY_ID_PREFIX,
  AUDIT_KEY_ALGORITHM,
  PUBLIC_IDENTITY_STATES,
  TechnicalAuditIdentityError,
  publicIdentityStateSchema,
  publicIdentitySchema,
  computeEd25519KeyId,
  verifyManifestCryptographicProof,
  BUHOLEX_INSTITUTIONAL_ROOT_CATALOG,
  resolveInstitutionalRootAnchor,
  MAX_MANIFEST_DOCUMENT_SIZE_BYTES,
  MAX_CANONICAL_PAYLOAD_BYTES,
  type PublicIdentity,
  type PublicIdentityState,
  type GovernanceRootTrustAnchor,
  type ProvenanceAuthenticationRecord,
  type VerifyManifestOptions,
} from "./public-identity-manifest.js";
import { detectDuplicateJsonKeys, parseStrictJson } from "./rfc8785-jcs.js";

// Re-export core invariants, types, and schemas for external consumers
export {
  TECHNICAL_AUDIT_PURPOSE,
  TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
  AUDIT_KEY_ID_PREFIX,
  AUDIT_KEY_ALGORITHM,
  PUBLIC_IDENTITY_STATES,
  TechnicalAuditIdentityError,
  publicIdentityStateSchema,
  publicIdentitySchema,
  computeEd25519KeyId,
  BUHOLEX_INSTITUTIONAL_ROOT_CATALOG,
  resolveInstitutionalRootAnchor,
  MAX_MANIFEST_DOCUMENT_SIZE_BYTES,
  MAX_CANONICAL_PAYLOAD_BYTES,
  type PublicIdentity,
  type PublicIdentityState,
  type GovernanceRootTrustAnchor,
};

export interface CreatePublicIdentityInput {
  readonly publicKeyPem: string;
  readonly state: PublicIdentityState | string;
  readonly declaredKeyId?: string | undefined;
  readonly description?: string | undefined;
  readonly validFromDeclared?: string | undefined;
  readonly validUntilDeclared?: string | undefined;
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
  readonly provenanceRecord?: ProvenanceAuthenticationRecord | undefined;
  readonly getIdentityByKeyId: (keyId: string) => PublicIdentity | undefined;
  readonly getActiveIdentities: () => readonly PublicIdentity[];
}

/**
 * Module-private WeakSet holding authentic registries constructed strictly
 * via verified institutional cryptographic manifests.
 *
 * Prevents elevation of privilege via structural forgery, cloning, or property mutation.
 */
const authenticatedRegistryInstances = new WeakSet<IdentityRegistry>();

/**
 * Deep clones and freezes an individual PublicIdentity domain object.
 * Guarantees zero references to external mutable objects (H1).
 */
function cloneAndFreezePublicIdentity(id: PublicIdentity): PublicIdentity {
  return Object.freeze({
    keyId: id.keyId,
    publicKeyPem: id.publicKeyPem,
    state: id.state,
    algorithm: id.algorithm,
    purpose: id.purpose,
    executionAuthority: id.executionAuthority,
    ...(id.description !== undefined ? { description: id.description } : {}),
    ...(id.validFromDeclared !== undefined ? { validFromDeclared: id.validFromDeclared } : {}),
    ...(id.validUntilDeclared !== undefined ? { validUntilDeclared: id.validUntilDeclared } : {}),
  });
}

/**
 * Deep clones and freezes a ProvenanceAuthenticationRecord (H1).
 */
function cloneAndFreezeProvenanceRecord(
  record: ProvenanceAuthenticationRecord
): ProvenanceAuthenticationRecord {
  return Object.freeze({
    authenticated: record.authenticated,
    issuerRootKeyId: record.issuerRootKeyId,
    sequenceNumber: record.sequenceNumber,
    issuedAtUtc: record.issuedAtUtc,
    expiresAtUtc: record.expiresAtUtc,
    verifiedAtUtc: record.verifiedAtUtc,
    canonicalPayloadSha256: record.canonicalPayloadSha256,
    signatureBase64: record.signatureBase64,
    freshnessStatus: record.freshnessStatus,
  });
}

/**
 * Internal factory creating an authenticated IdentityRegistry and recording it
 * in the private WeakSet.
 *
 * Implements strict deep immutability (H1):
 * 1. Independent defensive clones of every validated identity.
 * 2. Individual Object.freeze on each identity.
 * 3. Object.freeze on the identities collection array.
 * 4. Object.freeze on the provenance record and the registry object.
 * 5. Registry Map, getters, and methods consume exclusively the isolated, immutable instances.
 *
 * Not exported: only accessible through verified manifest authenticators.
 */
function createAuthenticatedRegistryInternal(
  identities: readonly PublicIdentity[],
  provenanceRecord: ProvenanceAuthenticationRecord
): IdentityRegistry {
  const isolatedIdentities: PublicIdentity[] = [];
  const byKeyId = new Map<string, PublicIdentity>();

  for (let i = 0; i < identities.length; i++) {
    const sourceIdent = identities[i]!;
    if (!byKeyId.has(sourceIdent.keyId)) {
      const frozenIdent = cloneAndFreezePublicIdentity(sourceIdent);
      byKeyId.set(frozenIdent.keyId, frozenIdent);
      isolatedIdentities.push(frozenIdent);
    }
  }

  const frozenIdentities = Object.freeze(isolatedIdentities);
  const frozenProvenanceRecord = cloneAndFreezeProvenanceRecord(provenanceRecord);

  const registry: IdentityRegistry = Object.freeze({
    identities: frozenIdentities,
    provenanceStatus: "AUTHENTICATED" as const,
    provenanceRecord: frozenProvenanceRecord,
    getIdentityByKeyId(keyId: string): PublicIdentity | undefined {
      return byKeyId.get(keyId);
    },
    getActiveIdentities(): readonly PublicIdentity[] {
      return Object.freeze(frozenIdentities.filter((id) => id.state === "ACTIVE"));
    },
  });

  authenticatedRegistryInstances.add(registry);
  return registry;
}

export type AuthenticateRegistryOptions = VerifyManifestOptions;

export type AuthenticateRegistryResult =
  | {
      readonly success: true;
      readonly registry: IdentityRegistry;
      readonly provenanceRecord: ProvenanceAuthenticationRecord;
    }
  | {
      readonly success: false;
      readonly diagnosticCode: string;
      readonly reason: string;
    };

function authenticateRegistryWithAnchorInternal(
  document: unknown | string,
  rootAnchor: GovernanceRootTrustAnchor,
  options?: AuthenticateRegistryOptions
): AuthenticateRegistryResult {
  const verificationResult = verifyManifestCryptographicProof(document, rootAnchor, options);
  if (!verificationResult.success) {
    return {
      success: false,
      diagnosticCode: verificationResult.diagnosticCode,
      reason: verificationResult.reason,
    };
  }

  const registry = createAuthenticatedRegistryInternal(
    verificationResult.manifest.identities,
    verificationResult.provenanceRecord
  );

  return {
    success: true,
    registry,
    provenanceRecord: verificationResult.provenanceRecord,
  };
}

/**
 * Authenticates an Ed25519 public identity registry from an institutional signed manifest document.
 *
 * Uses strictly the official institutional root catalog (BUHOLEX_INSTITUTIONAL_ROOT_CATALOG).
 * In accordance with Phase U2, since no production root is provisioned yet, calls to this API
 * fail-closed with UNKNOWN_ROOT_ANCHOR.
 */
export function authenticateIdentityRegistry(
  document: unknown | string,
  options?: AuthenticateRegistryOptions
): AuthenticateRegistryResult {
  if (document === null || document === undefined) {
    return {
      success: false,
      diagnosticCode: "DOCUMENT_NULL_OR_EMPTY",
      reason: "Manifest document is null or undefined",
    };
  }

  let rawIssuerKeyId: unknown;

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

    const dupCheck = detectDuplicateJsonKeys(trimmed);
    if (!dupCheck.success) {
      return {
        success: false,
        diagnosticCode: "MALFORMED_JSON",
        reason: `Failed to scan JSON for duplicates: ${dupCheck.message}`,
      };
    }
    if (dupCheck.hasDuplicates) {
      return {
        success: false,
        diagnosticCode: "DUPLICATE_JSON_KEY",
        reason: `Manifest document contains duplicate JSON key '${dupCheck.duplicateKey}' at '${dupCheck.objectPath}'`,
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

    const parsedObj = parseResult.value;
    if (typeof parsedObj === "object" && parsedObj !== null && "payload" in parsedObj) {
      const payloadObj = (parsedObj as { payload?: unknown }).payload;
      if (typeof payloadObj === "object" && payloadObj !== null && "issuerKeyId" in payloadObj) {
        rawIssuerKeyId = (payloadObj as { issuerKeyId?: unknown }).issuerKeyId;
      }
    }
  } else if (typeof document === "object") {
    if ("payload" in document) {
      const payloadObj = (document as { payload?: unknown }).payload;
      if (typeof payloadObj === "object" && payloadObj !== null && "issuerKeyId" in payloadObj) {
        rawIssuerKeyId = (payloadObj as { issuerKeyId?: unknown }).issuerKeyId;
      }
    }
  } else {
    return {
      success: false,
      diagnosticCode: "SCHEMA_VALIDATION_FAILED",
      reason: "Document must be a JSON string or object",
    };
  }

  if (typeof rawIssuerKeyId !== "string" || !rawIssuerKeyId.startsWith(AUDIT_KEY_ID_PREFIX)) {
    return {
      success: false,
      diagnosticCode: "UNKNOWN_ROOT_ANCHOR",
      reason: "Document lacks a valid issuerKeyId to resolve an institutional root trust anchor",
    };
  }

  const rootAnchor = manifestVerifier.resolveInstitutionalRootAnchor(rawIssuerKeyId);
  if (!rootAnchor) {
    return {
      success: false,
      diagnosticCode: "UNKNOWN_ROOT_ANCHOR",
      reason: `Institutional root trust anchor '${rawIssuerKeyId}' is not provisioned in the production catalog`,
    };
  }

  return authenticateRegistryWithAnchorInternal(document, rootAnchor, options);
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
 * 8. Direct declaration of "AUTHENTICATED" via createIdentityRegistry is strictly prohibited.
 *    Any attempt to pass "AUTHENTICATED" throws INVALID_PROVENANCE_STATUS.
 *    Provenance must be established cryptographically via institutional manifest authentication.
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
  if (provenanceStatus === "AUTHENTICATED") {
    throw new TechnicalAuditIdentityError(
      "Direct creation of AUTHENTICATED registries is prohibited; provenance must be cryptographically authenticated via institutional manifest",
      "INVALID_PROVENANCE_STATUS"
    );
  }

  if (provenanceStatus !== "PROVENANCE_UNVERIFIED") {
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
    provenanceStatus: "PROVENANCE_UNVERIFIED",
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

export type SigningEligibilityDiagnosticCode =
  | "PROVENANCE_UNVERIFIED"
  | "PROVENANCE_RECORD_MISSING"
  | "NO_ACTIVE_IDENTITY"
  | "MULTIPLE_ACTIVE_IDENTITIES"
  | "KEY_NOT_ACTIVE"
  | "FRESHNESS_UNKNOWN"
  | "MANIFEST_STALE"
  | "RELATIVE_MONOTONICITY_INSUFFICIENT"
  | "ACTIVE_FRESHNESS_PROOF_REQUIRED";

export interface SigningEligibilityResult {
  readonly eligible: boolean;
  readonly activeIdentity?: PublicIdentity | undefined;
  readonly diagnosticCode?: SigningEligibilityDiagnosticCode | string | undefined;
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
 * Governance Rules (Phase U2-R3):
 * 1. Provenance must be strictly "AUTHENTICATED" and tracked in the module-private WeakSet.
 * 2. Exactly one identity must have state === "ACTIVE".
 *    - 0 active identities -> NO_ACTIVE_IDENTITY.
 *    - >1 active identities -> MULTIPLE_ACTIVE_IDENTITIES (ambiguous authority).
 * 3. If targetKeyId is specified, it must match the single active identity.
 * 4. Active Freshness Guard (H2):
 *    - An AUTHENTICATED provenance alone does NOT prove sufficient freshness to issue a NEW signature.
 *    - If freshnessStatus === "FRESHNESS_UNKNOWN" -> FRESHNESS_UNKNOWN.
 *    - If freshnessStatus === "STALE" -> MANIFEST_STALE.
 *    - If freshnessStatus === "ROLLBACK_NOT_DETECTED_AGAINST_BASELINE" -> RELATIVE_MONOTONICITY_INSUFFICIENT.
 *      (Relative sequence monotonicity against a local baseline is NOT global active recency proof).
 *    - Any other unproven freshness -> ACTIVE_FRESHNESS_PROOF_REQUIRED.
 *    - Caller-supplied options (now, baselineSequenceNumber, allowExpired) CANNOT substitute institutional proof.
 *    - Since Phase U2 local offline mode does not provide an active freshness service or persistent trusted
 *      state, issuing a NEW signature is fail-closed rejected (executionAuthority = NONE_AUDIT_ONLY).
 */
export function evaluateSigningEligibility(
  registry: IdentityRegistry,
  targetKeyId?: string
): SigningEligibilityResult {
  // 1. Provenance guard: strictly requires AUTHENTICATED and membership in authenticatedRegistryInstances
  if (
    registry.provenanceStatus !== "AUTHENTICATED" ||
    !authenticatedRegistryInstances.has(registry)
  ) {
    return {
      eligible: false,
      diagnosticCode: "PROVENANCE_UNVERIFIED",
      reason: "Registry provenance has not been authenticated; cannot authorize new signatures",
    };
  }

  // 2. Active identity count checks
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

  // 3. Target key check
  if (targetKeyId !== undefined && targetKeyId.trim().length > 0) {
    if (targetKeyId.trim() !== active.keyId) {
      return {
        eligible: false,
        diagnosticCode: "KEY_NOT_ACTIVE",
        reason: `Target key '${targetKeyId}' is not the single active identity ('${active.keyId}') authorized for new signatures`,
      };
    }
  }

  // 4. Provenance Record & Active Freshness Guard (H2)
  if (registry.provenanceRecord === undefined || registry.provenanceRecord === null) {
    return {
      eligible: false,
      diagnosticCode: "PROVENANCE_RECORD_MISSING",
      reason: "Registry lacks provenance authentication record; cannot evaluate freshness for new signatures",
    };
  }

  const freshness = registry.provenanceRecord.freshnessStatus;
  if (freshness === "FRESHNESS_UNKNOWN") {
    return {
      eligible: false,
      diagnosticCode: "FRESHNESS_UNKNOWN",
      reason: "Manifest freshness is unknown; active institutional proof of freshness is required to issue new signatures",
    };
  }

  if (freshness === "STALE") {
    return {
      eligible: false,
      diagnosticCode: "MANIFEST_STALE",
      reason: "Manifest is stale or expired; cannot authorize new signatures",
    };
  }

  if (freshness === "ROLLBACK_NOT_DETECTED_AGAINST_BASELINE") {
    return {
      eligible: false,
      diagnosticCode: "RELATIVE_MONOTONICITY_INSUFFICIENT",
      reason: "Relative sequence monotonicity against a local baseline does not constitute active institutional freshness proof required for new signatures",
    };
  }

  // Fail-closed against any unproven active freshness
  return {
    eligible: false,
    diagnosticCode: "ACTIVE_FRESHNESS_PROOF_REQUIRED",
    reason: "Institutional proof of active freshness is required to issue new signatures; cannot authorize in offline verification mode",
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
  // Provenance guard (Early Rejection): fail-closed immediately if registry is not authenticated in private WeakSet
  // Never invoke methods (getIdentityByKeyId, getActiveIdentities) on untrusted/unauthenticated registry objects
  if (
    !authenticatedRegistryInstances.has(registry) ||
    registry.provenanceStatus !== "AUTHENTICATED"
  ) {
    return {
      eligible: false,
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
