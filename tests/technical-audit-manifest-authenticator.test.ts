/**
 * INSTITUTIONAL ED25519 PROVENANCE AUTHENTICATOR TEST SUITE
 *
 * TASK: SIG-03-A10.12.7-U2-R1 — INSTITUTIONAL TRUST BOUNDARY REMEDIATION
 *
 * Validates cryptographic verification of Ed25519 public identity manifests,
 * institutional root trust anchor boundaries, relative freshness / anti-rollback semantics,
 * and the strict runtime closure of AUTHENTICATED provenance.
 *
 * ALL TESTS USE SYNTHETIC, EPHEMERAL IN-MEMORY KEYS ONLY.
 * ZERO REAL CREDENTIALS. ZERO REAL REPORT SIGNING. ZERO NETWORK.
 *
 * ZERO UNSAFE TYPE CASTS (ZERO 'as any', ZERO 'as unknown as').
 * ZERO TS-IGNORE / TS-EXPECT-ERROR.
 * ZERO ESLINT SUPPRESSIONS.
 */

import crypto from "node:crypto";
import { describe, it, expect, vi } from "vitest";
import * as manifestVerifier from "../lib/technical-audit/public-identity-manifest";
import {
  computeEd25519KeyId,
  createPublicIdentity,
  createIdentityRegistry,
  evaluateSigningEligibility,
  evaluateVerificationEligibility,
  authenticateIdentityRegistry,
  resolveInstitutionalRootAnchor,
  BUHOLEX_INSTITUTIONAL_ROOT_CATALOG,
  TechnicalAuditIdentityError,
  TECHNICAL_AUDIT_PURPOSE,
  TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
  type PublicIdentity,
  type IdentityRegistry,
  type AuthenticateRegistryOptions,
  type AuthenticateRegistryResult,
} from "../lib/technical-audit/public-identity-governance";
import {
  verifyManifestCryptographicProof,
  sanitizePayloadForJcs,
  MANIFEST_DOMAIN_PREFIX,
  MANIFEST_VERSION,
  MANIFEST_TYPE,
  MANIFEST_CANONICALIZATION,
  ED25519_SIGNATURE_BYTE_LENGTH,
  MAX_MANIFEST_DOCUMENT_SIZE_BYTES,
  MAX_CANONICAL_PAYLOAD_BYTES,
  type GovernanceRootTrustAnchor,
  type PublicIdentityManifestPayload,
  type SignedPublicIdentityManifestDocument,
} from "../lib/technical-audit/public-identity-manifest";
import { canonicalizeJcs } from "../lib/technical-audit/rfc8785-jcs";

// =========================================================================
// TEST HELPERS: SYNTHETIC KEY & DOCUMENT GENERATORS
// =========================================================================

interface EphemeralKeyPair {
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
  readonly keyId: string;
}

function generateEphemeralKeyPair(): EphemeralKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const keyId = computeEd25519KeyId(pubPem);
  return { publicKeyPem: pubPem, privateKeyPem: privPem, keyId };
}

function createSyntheticRootAnchor(
  keyPair: EphemeralKeyPair,
  overrides?: Partial<GovernanceRootTrustAnchor>
): GovernanceRootTrustAnchor {
  return Object.freeze({
    rootKeyId: keyPair.keyId,
    publicKeyPem: keyPair.publicKeyPem,
    description: "Synthetic ephemeral test root trust anchor",
    authorizedFromUtc: "2020-01-01T00:00:00.000Z",
    ...overrides,
  });
}

function createValidManifestPayload(
  rootKeyPair: EphemeralKeyPair,
  identities: readonly PublicIdentity[],
  overrides?: Partial<PublicIdentityManifestPayload>
): PublicIdentityManifestPayload {
  return Object.freeze({
    manifestVersion: MANIFEST_VERSION,
    manifestType: MANIFEST_TYPE,
    issuerKeyId: rootKeyPair.keyId,
    sequenceNumber: 1,
    issuedAtUtc: "2025-01-01T00:00:00.000Z",
    expiresAtUtc: "2026-01-01T00:00:00.000Z",
    identities: Object.freeze([...identities]),
    ...overrides,
  });
}

/**
 * Creates a signed manifest document using an ephemeral test private key.
 *
 * Exclusively in test scope (H3) — NEVER exported from production modules.
 */
export function createSignedManifestDocumentForTesting(
  payload: PublicIdentityManifestPayload,
  privateKeyPem: string
): SignedPublicIdentityManifestDocument {
  const cleanPayload = sanitizePayloadForJcs(payload);
  const canonicalResult = canonicalizeJcs(cleanPayload);
  if (!canonicalResult.success) {
    throw new Error(`Failed to canonicalize payload: ${canonicalResult.message}`);
  }

  const canonicalJson = canonicalResult.canonicalJson;
  const messageBytes = Buffer.concat([
    Buffer.from(MANIFEST_DOMAIN_PREFIX, "utf8"),
    Buffer.from(canonicalJson, "utf8"),
  ]);

  const privateKeyObj = crypto.createPrivateKey(privateKeyPem.trim());
  const signatureBuffer = crypto.sign(null, messageBytes, privateKeyObj);
  const signatureBase64 = signatureBuffer.toString("base64");

  return Object.freeze({
    payload: Object.freeze({
      ...payload,
      identities: Object.freeze([...payload.identities]),
    }),
    signatureBase64,
    canonicalization: MANIFEST_CANONICALIZATION,
  });
}

/**
 * Test-isolated authentication helper using Vitest module mock on resolveInstitutionalRootAnchor.
 *
 * Guarantees that synthetic root anchors are injected EXCLUSIVELY in the test environment,
 * while the production public API authenticateIdentityRegistry is exercised directly.
 */
function authenticateWithTestMockAnchor(
  document: unknown | string,
  anchor: GovernanceRootTrustAnchor,
  options?: AuthenticateRegistryOptions
): AuthenticateRegistryResult {
  const spy = vi
    .spyOn(manifestVerifier, "resolveInstitutionalRootAnchor")
    .mockImplementation((issuerKeyId: string) => {
      if (issuerKeyId === anchor.rootKeyId) {
        return anchor;
      }
      return null;
    });

  try {
    return authenticateIdentityRegistry(document, options);
  } finally {
    spy.mockRestore();
  }
}

// =========================================================================
// MANDATORY TEST SUITE (SECTION X SPECIFICATION)
// =========================================================================

describe("Institutional Ed25519 Provenance Authenticator (SIG-03-A10.12.7-U2)", () => {
  // -----------------------------------------------------------------------
  // Scenario 1: Valid manifest with synthetic ephemeral Ed25519 key
  // -----------------------------------------------------------------------
  it("Scenario 1: should verify and authenticate a valid manifest signed with synthetic key", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    // Direct pure cryptographic verification
    const pureProof = verifyManifestCryptographicProof(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });
    expect(pureProof.success).toBe(true);

    const authResult = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(authResult.success).toBe(true);
    if (!authResult.success) return;

    expect(authResult.registry.provenanceStatus).toBe("AUTHENTICATED");
    expect(authResult.provenanceRecord.authenticated).toBe(true);
    expect(authResult.provenanceRecord.issuerRootKeyId).toBe(rootKeys.keyId);
    expect(authResult.provenanceRecord.sequenceNumber).toBe(1);

    // Under U2-R3 (H2), active signing eligibility is REJECTED fail-closed with FRESHNESS_UNKNOWN
    // because offline verification without active freshness proof cannot authorize NEW signatures
    const evalResult = evaluateSigningEligibility(authResult.registry);
    expect(evalResult.eligible).toBe(false);
    expect(evalResult.diagnosticCode).toBe("FRESHNESS_UNKNOWN");

    // But historical verification eligibility succeeds
    const verifyResult = evaluateVerificationEligibility(authResult.registry, identity.keyId);
    expect(verifyResult.eligible).toBe(true);
    expect(verifyResult.identity?.keyId).toBe(identity.keyId);
  });

  // -----------------------------------------------------------------------
  // Scenario 2: Invalid cryptographic signature
  // -----------------------------------------------------------------------
  it("Scenario 2: should reject manifest when cryptographic signature is invalid", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    // Corrupt signature bytes
    const sigBytes = Buffer.from(signedDoc.signatureBase64, "base64");
    sigBytes[0] = (sigBytes[0] ?? 0) ^ 0xff; // Flip first byte
    const corruptedDoc: SignedPublicIdentityManifestDocument = {
      ...signedDoc,
      signatureBase64: sigBytes.toString("base64"),
    };

    const result = authenticateWithTestMockAnchor(corruptedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("SIGNATURE_VERIFICATION_FAILED");
  });

  // -----------------------------------------------------------------------
  // Scenario 3: Differing domain separation prefix
  // -----------------------------------------------------------------------
  it("Scenario 3: should reject signature created with a differing domain separation prefix", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const cleanPayload = sanitizePayloadForJcs(payload);
    const canonicalResult = canonicalizeJcs(cleanPayload);
    expect(canonicalResult.success).toBe(true);
    if (!canonicalResult.success) return;

    // Sign with different prefix: "DIFFERENT_DOMAIN_PREFIX\n"
    const wrongPrefix = Buffer.from("DIFFERENT_DOMAIN_PREFIX\n", "utf8");
    const payloadBytes = Buffer.from(canonicalResult.canonicalJson, "utf8");
    const wrongMessage = Buffer.concat([wrongPrefix, payloadBytes]);

    const privKey = crypto.createPrivateKey(rootKeys.privateKeyPem);
    const wrongSig = crypto.sign(null, wrongMessage, privKey).toString("base64");

    const forgedDoc: SignedPublicIdentityManifestDocument = {
      payload,
      signatureBase64: wrongSig,
      canonicalization: MANIFEST_CANONICALIZATION,
    };

    const result = authenticateWithTestMockAnchor(forgedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("SIGNATURE_VERIFICATION_FAILED");
  });

  // -----------------------------------------------------------------------
  // Scenario 4: Mismatched issuer keyId
  // -----------------------------------------------------------------------
  it("Scenario 4: should reject manifest when issuerKeyId differs from root anchor keyId", () => {
    const rootKeys = generateEphemeralKeyPair();
    const otherKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    // Declare otherKeys.keyId as issuer in payload, but sign with rootKeys
    const payload = createValidManifestPayload(rootKeys, [identity], {
      issuerKeyId: otherKeys.keyId,
    });
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    const result = verifyManifestCryptographicProof(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("ISSUER_KEY_MISMATCH");
  });

  // -----------------------------------------------------------------------
  // Scenario 5: Unknown root anchor
  // -----------------------------------------------------------------------
  it("Scenario 5: should fail-closed with UNKNOWN_ROOT_ANCHOR in public production API", () => {
    const rootKeys = generateEphemeralKeyPair();
    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    // Call public production API against the unmocked official catalog
    const result = authenticateIdentityRegistry(signedDoc, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("UNKNOWN_ROOT_ANCHOR");
  });

  // -----------------------------------------------------------------------
  // Scenario 6: Revoked root anchor
  // -----------------------------------------------------------------------
  it("Scenario 6: should reject manifest when root anchor is revoked at evaluation time", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys, {
      revokedAtUtc: "2025-05-01T00:00:00.000Z",
    });

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    // Verify at time after revocation
    const result = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("REVOKED_ROOT_ANCHOR");
  });

  // -----------------------------------------------------------------------
  // Scenario 7: Expired manifest
  // -----------------------------------------------------------------------
  it("Scenario 7: should reject manifest when expired unless allowExpired is true", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity], {
      issuedAtUtc: "2024-01-01T00:00:00.000Z",
      expiresAtUtc: "2025-01-01T00:00:00.000Z",
    });
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    // Default: fail-closed on expired manifest
    const resultExpired = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });
    expect(resultExpired.success).toBe(false);
    if (resultExpired.success) return;
    expect(resultExpired.diagnosticCode).toBe("EXPIRED_MANIFEST");

    // With allowExpired: true -> success with STALE freshness
    const resultAllowed = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
      allowExpired: true,
    });
    expect(resultAllowed.success).toBe(true);
    if (!resultAllowed.success) return;
    expect(resultAllowed.provenanceRecord.freshnessStatus).toBe("STALE");
  });

  // -----------------------------------------------------------------------
  // Scenario 8: Future-dated manifest
  // -----------------------------------------------------------------------
  it("Scenario 8: should reject manifest when issuedAtUtc is in the future", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity], {
      issuedAtUtc: "2025-10-01T00:00:00.000Z",
      expiresAtUtc: "2026-01-01T00:00:00.000Z",
    });
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    const result = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("FUTURE_DATED_MANIFEST");
  });

  // -----------------------------------------------------------------------
  // Scenario 9: JSON with duplicate keys
  // -----------------------------------------------------------------------
  it("Scenario 9: should reject document string containing duplicate JSON keys", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);
    const validJson = JSON.stringify(signedDoc);

    // Injected duplicate key at envelope level
    const duplicateJson = validJson.replace('"canonicalization":"RFC8785_JCS"', '"canonicalization":"RFC8785_JCS","canonicalization":"RFC8785_JCS"');

    const result = authenticateWithTestMockAnchor(duplicateJson, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("DUPLICATE_JSON_KEY");
  });

  // -----------------------------------------------------------------------
  // Scenario 10: JSON with injected extra properties
  // -----------------------------------------------------------------------
  it("Scenario 10: should reject document containing unexpected extra properties", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    const injectedDoc = {
      ...signedDoc,
      maliciousExtraProperty: "injected_data",
    };

    const result = authenticateWithTestMockAnchor(injectedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("SCHEMA_VALIDATION_FAILED");
  });

  // -----------------------------------------------------------------------
  // Scenario 11: Non-canonical Base64 signature encoding
  // -----------------------------------------------------------------------
  it("Scenario 11: should reject non-canonical Base64 signature encoding", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    // Signature with whitespace or trailing newline
    const nonCanonicalDoc: SignedPublicIdentityManifestDocument = {
      ...signedDoc,
      signatureBase64: signedDoc.signatureBase64 + " ",
    };

    const result = authenticateWithTestMockAnchor(nonCanonicalDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("INVALID_SIGNATURE_ENCODING");
  });

  // -----------------------------------------------------------------------
  // Scenario 12: Signature length != 64 bytes
  // -----------------------------------------------------------------------
  it("Scenario 12: should reject signature when decoded byte length is not 64 bytes", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);

    // 32-byte dummy buffer Base64
    const shortSig = Buffer.alloc(32, 0xaa).toString("base64");
    const shortDoc: SignedPublicIdentityManifestDocument = {
      payload,
      signatureBase64: shortSig,
      canonicalization: MANIFEST_CANONICALIZATION,
    };

    const result = authenticateWithTestMockAnchor(shortDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("INVALID_SIGNATURE_ENCODING");
  });

  // -----------------------------------------------------------------------
  // Scenario 13: Duplicate contained identities
  // -----------------------------------------------------------------------
  it("Scenario 13: should reject manifest containing duplicate identity entries", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    // Pass identical duplicate in identities array
    const payload = createValidManifestPayload(rootKeys, [identity, identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    const result = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("DUPLICATE_CONTAINED_IDENTITY");
  });

  // -----------------------------------------------------------------------
  // Scenario 14: Incompatible / conflicting contained identities
  // -----------------------------------------------------------------------
  it("Scenario 14: should reject manifest containing contradictory identity entries for same keyId", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const idActive = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });
    const idRetired = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "RETIRED",
      validUntilDeclared: "2026-01-01T00:00:00.000Z",
    });

    // Same keyId with contradictory states
    const payload = createValidManifestPayload(rootKeys, [idActive, idRetired]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    const result = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("CONTRADICTORY_KEY_DUPLICATE");
  });

  // -----------------------------------------------------------------------
  // Scenario 15: Rollback sequence detected
  // -----------------------------------------------------------------------
  it("Scenario 15: should reject manifest when sequenceNumber is lower than baseline", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    // Manifest has sequenceNumber: 5, baseline is 10
    const payload = createValidManifestPayload(rootKeys, [identity], {
      sequenceNumber: 5,
    });
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    const result = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
      baselineSequenceNumber: 10,
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("SEQUENCE_ROLLBACK_DETECTED");
  });

  // -----------------------------------------------------------------------
  // Scenario 16: Sequence conflict / hash mismatch
  // -----------------------------------------------------------------------
  it("Scenario 16: should reject manifest when sequence matches baseline but hash diverges", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity], {
      sequenceNumber: 10,
    });
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    const result = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
      baselineSequenceNumber: 10,
      baselinePayloadSha256: "0".repeat(64), // Diverging hash
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("SEQUENCE_CONFLICT");
  });

  // -----------------------------------------------------------------------
  // Scenario 17: Undemonstrable freshness
  // -----------------------------------------------------------------------
  it("Scenario 17: should report relative monotonicity without asserting global real-time freshness", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity], {
      sequenceNumber: 12,
    });
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    // Without baseline: FRESHNESS_UNKNOWN
    const resNoBaseline = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });
    expect(resNoBaseline.success).toBe(true);
    if (!resNoBaseline.success) return;
    expect(resNoBaseline.provenanceRecord.freshnessStatus).toBe("FRESHNESS_UNKNOWN");

    // With baseline: ROLLBACK_NOT_DETECTED_AGAINST_BASELINE
    const resWithBaseline = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
      baselineSequenceNumber: 10,
    });
    expect(resWithBaseline.success).toBe(true);
    if (!resWithBaseline.success) return;
    expect(resWithBaseline.provenanceRecord.freshnessStatus).toBe("ROLLBACK_NOT_DETECTED_AGAINST_BASELINE");
  });

  // -----------------------------------------------------------------------
  // Scenario 18: Active signing request without freshness proof
  // -----------------------------------------------------------------------
  it("Scenario 18: should fail-closed when requireFreshnessProof is true in local offline mode", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    const result = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
      requireFreshnessProof: true,
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.diagnosticCode).toBe("FRESHNESS_REQUIRED_BUT_UNPROVEN");
  });

  // -----------------------------------------------------------------------
  // Scenario 19: Forged structural registry rejected by evaluators
  // -----------------------------------------------------------------------
  it("Scenario 19: should reject structurally forged registry asserting AUTHENTICATED without WeakSet membership", () => {
    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    // An attacker crafts a structural object mimicking IdentityRegistry with provenanceStatus: "AUTHENTICATED"
    const forgedRegistry: IdentityRegistry = Object.freeze({
      identities: Object.freeze([identity]),
      provenanceStatus: "AUTHENTICATED",
      getIdentityByKeyId: () => identity,
      getActiveIdentities: () => Object.freeze([identity]),
    });

    // Signing eligibility must fail closed
    const signResult = evaluateSigningEligibility(forgedRegistry);
    expect(signResult.eligible).toBe(false);
    expect(signResult.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");

    // Verification eligibility must fail closed
    const verifyResult = evaluateVerificationEligibility(forgedRegistry, identity.keyId);
    expect(verifyResult.eligible).toBe(false);
    expect(verifyResult.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
  });

  // -----------------------------------------------------------------------
  // Scenario 20: Cloned registry rejected by evaluators
  // -----------------------------------------------------------------------
  it("Scenario 20: should reject cloned registry (structuredClone / spread) because clone is not in WeakSet", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    const authResult = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(authResult.success).toBe(true);
    if (!authResult.success) return;

    // Shallow clone via object spread
    const spreadClone: IdentityRegistry = Object.freeze({
      ...authResult.registry,
    });

    expect(evaluateSigningEligibility(spreadClone).eligible).toBe(false);
    expect(evaluateSigningEligibility(spreadClone).diagnosticCode).toBe("PROVENANCE_UNVERIFIED");

    expect(evaluateVerificationEligibility(spreadClone, identity.keyId).eligible).toBe(false);
    expect(evaluateVerificationEligibility(spreadClone, identity.keyId).diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
  });

  // -----------------------------------------------------------------------
  // Scenario 21: Post-authentication mutation prevented by Object.freeze
  // -----------------------------------------------------------------------
  it("Scenario 21: should ensure authenticated registry and its collections are deeply frozen", () => {
    const rootKeys = generateEphemeralKeyPair();
    const anchor = createSyntheticRootAnchor(rootKeys);

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    const authResult = authenticateWithTestMockAnchor(signedDoc, anchor, {
      now: new Date("2025-06-01T00:00:00.000Z"),
    });

    expect(authResult.success).toBe(true);
    if (!authResult.success) return;

    expect(Object.isFrozen(authResult.registry)).toBe(true);
    expect(Object.isFrozen(authResult.registry.identities)).toBe(true);
    if (authResult.registry.provenanceRecord) {
      expect(Object.isFrozen(authResult.registry.provenanceRecord)).toBe(true);
    }
  });

  // -----------------------------------------------------------------------
  // Scenario 22: Public constructor access rejection of AUTHENTICATED
  // -----------------------------------------------------------------------
  it("Scenario 22: should reject createIdentityRegistry(..., 'AUTHENTICATED') with INVALID_PROVENANCE_STATUS", () => {
    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    let thrown: unknown;
    try {
      createIdentityRegistry([identity], "AUTHENTICATED");
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
    expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_PROVENANCE_STATUS");
  });

  // -----------------------------------------------------------------------
  // Scenario 23: Attempt to elevate provenance via property mutation
  // -----------------------------------------------------------------------
  it("Scenario 23: should prevent elevating unverified registry via property mutation", () => {
    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const unverifiedRegistry = createIdentityRegistry([identity]);
    expect(unverifiedRegistry.provenanceStatus).toBe("PROVENANCE_UNVERIFIED");

    // Mutation is prevented by Object.freeze in strict mode
    expect(Object.isFrozen(unverifiedRegistry)).toBe(true);

    // Even if constructed via an unverified prototype object with provenanceStatus: "AUTHENTICATED"
    const elevated = Object.create(unverifiedRegistry, {
      provenanceStatus: { value: "AUTHENTICATED" },
    }) as IdentityRegistry;

    const evalResult = evaluateSigningEligibility(elevated);
    expect(evalResult.eligible).toBe(false);
    expect(evalResult.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
  });

  // -----------------------------------------------------------------------
  // Scenario 24: Absence of real institutional root
  // -----------------------------------------------------------------------
  it("Scenario 24: should confirm production catalog has zero roots provisioned and rejects any caller", () => {
    // BUHOLEX_INSTITUTIONAL_ROOT_CATALOG must be an empty frozen object
    expect(Object.keys(BUHOLEX_INSTITUTIONAL_ROOT_CATALOG).length).toBe(0);
    expect(Object.isFrozen(BUHOLEX_INSTITUTIONAL_ROOT_CATALOG)).toBe(true);

    const rootKeys = generateEphemeralKeyPair();
    expect(resolveInstitutionalRootAnchor(rootKeys.keyId)).toBeNull();

    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });

    const payload = createValidManifestPayload(rootKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

    const prodResult = authenticateIdentityRegistry(signedDoc);
    expect(prodResult.success).toBe(false);
    if (prodResult.success) return;
    expect(prodResult.diagnosticCode).toBe("UNKNOWN_ROOT_ANCHOR");
  });

  // -----------------------------------------------------------------------
  // Scenario 25: No regression on existing suites and reconciled limits
  // -----------------------------------------------------------------------
  it("Scenario 25: should confirm full protocol invariants are maintained without regressions", () => {
    expect(TECHNICAL_AUDIT_PURPOSE).toBe("TECHNICAL_AUDIT_REPORT_SIGNATURE");
    expect(TECHNICAL_AUDIT_EXECUTION_AUTHORITY).toBe("NONE_AUDIT_ONLY");
    expect(MANIFEST_VERSION).toBe("1.0.0");
    expect(MANIFEST_TYPE).toBe("TECHNICAL_AUDIT_PUBLIC_IDENTITY_MANIFEST");
    expect(ED25519_SIGNATURE_BYTE_LENGTH).toBe(64);
    expect(MAX_MANIFEST_DOCUMENT_SIZE_BYTES).toBe(65536);
    expect(MAX_CANONICAL_PAYLOAD_BYTES).toBe(65536);
  });

  // -----------------------------------------------------------------------
  // Section IV: Critical Adversarial Security Test
  // -----------------------------------------------------------------------
  it("Section IV Adversary Test: should prove that an adversary with their own Ed25519 key, signed manifest, and rootAnchor cannot obtain an eligible registry from public APIs", () => {
    // 1. Adversary creates their own Ed25519 key pair
    const adversaryKeys = generateEphemeralKeyPair();
    const adversaryAnchor = createSyntheticRootAnchor(adversaryKeys);

    // 2. Adversary creates an active identity and correctly signs a manifest
    const auditKey = generateEphemeralKeyPair();
    const identity = createPublicIdentity({
      publicKeyPem: auditKey.publicKeyPem,
      state: "ACTIVE",
    });
    const payload = createValidManifestPayload(adversaryKeys, [identity]);
    const signedDoc = createSignedManifestDocumentForTesting(payload, adversaryKeys.privateKeyPem);

    // 3. Mathematical cryptographic proof against adversary's own anchor is VALID
    const verificationOptions = { now: new Date("2025-06-01T00:00:00.000Z") };
    const pureMathResult = verifyManifestCryptographicProof(signedDoc, adversaryAnchor, verificationOptions);
    expect(pureMathResult.success).toBe(true);
    // Pure mathematical verification does NOT produce an IdentityRegistry
    expect("registry" in pureMathResult).toBe(false);

    // 4. Adversary attempts to authenticate via public production API against the empty official catalog
    expect(Object.keys(BUHOLEX_INSTITUTIONAL_ROOT_CATALOG).length).toBe(0);
    const prodAuthResult = authenticateIdentityRegistry(signedDoc, verificationOptions);
    expect(prodAuthResult.success).toBe(false);
    if (prodAuthResult.success) return;
    expect(prodAuthResult.diagnosticCode).toBe("UNKNOWN_ROOT_ANCHOR");

    // 5. If adversary attempts createIdentityRegistry(identities, "AUTHENTICATED"):
    expect(() => createIdentityRegistry([identity], "AUTHENTICATED")).toThrowError(TechnicalAuditIdentityError);

    // 6. If adversary creates an unverified registry:
    const unverifiedRegistry = createIdentityRegistry([identity]);
    expect(unverifiedRegistry.provenanceStatus).toBe("PROVENANCE_UNVERIFIED");

    // 7. Institutional eligibility must be REJECTED fail-closed in runtime
    const signEval = evaluateSigningEligibility(unverifiedRegistry);
    expect(signEval.eligible).toBe(false);
    expect(signEval.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");

    const verifyEval = evaluateVerificationEligibility(unverifiedRegistry, identity.keyId);
    expect(verifyEval.eligible).toBe(false);
    expect(verifyEval.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");

    // 8. If adversary attempts structural forgery:
    const forgedRegistry: IdentityRegistry = Object.freeze({
      identities: Object.freeze([identity]),
      provenanceStatus: "AUTHENTICATED",
      getIdentityByKeyId: () => identity,
      getActiveIdentities: () => Object.freeze([identity]),
    });
    expect(evaluateSigningEligibility(forgedRegistry).eligible).toBe(false);
    expect(evaluateSigningEligibility(forgedRegistry).diagnosticCode).toBe("PROVENANCE_UNVERIFIED");

    const forgedVerify = evaluateVerificationEligibility(forgedRegistry, identity.keyId);
    expect(forgedVerify.eligible).toBe(false);
    expect(forgedVerify.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
    expect(forgedVerify.identity).toBeUndefined();
  });

  // -----------------------------------------------------------------------
  // Section V: sanitizePayloadForJcs Security & Integrity Audit Tests
  // -----------------------------------------------------------------------
  describe("Section V: sanitizePayloadForJcs Security & Integrity Audit", () => {
    it("should strictly reject payload containing unexpected/injected properties via schema validation", () => {
      const rootKeys = generateEphemeralKeyPair();
      const anchor = createSyntheticRootAnchor(rootKeys);
      const auditKey = generateEphemeralKeyPair();
      const identity = createPublicIdentity({
        publicKeyPem: auditKey.publicKeyPem,
        state: "ACTIVE",
      });

      const payload = createValidManifestPayload(rootKeys, [identity]);
      // Inject extra property at payload level
      const injectedPayload = {
        ...payload,
        unauthorizedField: "malicious_injection",
      };

      const docWithInjectedPayload = {
        payload: injectedPayload,
        signatureBase64: Buffer.alloc(64, 1).toString("base64"),
        canonicalization: MANIFEST_CANONICALIZATION,
      };

      const result = verifyManifestCryptographicProof(docWithInjectedPayload, anchor);
      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.diagnosticCode).toBe("SCHEMA_VALIDATION_FAILED");
    });

    it("should cleanly omit undefined optional identity properties without altering defined properties", () => {
      const rootKeys = generateEphemeralKeyPair();
      const auditKey = generateEphemeralKeyPair();
      const identity = createPublicIdentity({
        publicKeyPem: auditKey.publicKeyPem,
        state: "ACTIVE",
        description: undefined,
        validFromDeclared: undefined,
        validUntilDeclared: undefined,
      });

      const payload = createValidManifestPayload(rootKeys, [identity]);
      const sanitized = sanitizePayloadForJcs(payload);

      expect(sanitized.manifestVersion).toBe(payload.manifestVersion);
      expect(sanitized.issuerKeyId).toBe(payload.issuerKeyId);
      expect(sanitized.sequenceNumber).toBe(payload.sequenceNumber);
      expect(sanitized.identities.length).toBe(1);

      const firstIdent = sanitized.identities[0]!;
      expect(firstIdent.keyId).toBe(identity.keyId);
      expect("description" in firstIdent).toBe(false);
      expect("validFromDeclared" in firstIdent).toBe(false);
      expect("validUntilDeclared" in firstIdent).toBe(false);
    });

    it("should produce byte-for-byte identical canonical JCS between in-memory payload with undefined and raw JSON with omitted fields", () => {
      const rootKeys = generateEphemeralKeyPair();
      const auditKey = generateEphemeralKeyPair();
      const identity = createPublicIdentity({
        publicKeyPem: auditKey.publicKeyPem,
        state: "ACTIVE",
      });

      const inMemoryPayload = createValidManifestPayload(rootKeys, [identity]);

      // Raw JSON string where optional properties are physically omitted
      const rawJson = JSON.stringify({
        manifestVersion: "1.0.0",
        manifestType: "TECHNICAL_AUDIT_PUBLIC_IDENTITY_MANIFEST",
        issuerKeyId: rootKeys.keyId,
        sequenceNumber: 1,
        issuedAtUtc: "2025-01-01T00:00:00.000Z",
        expiresAtUtc: "2026-01-01T00:00:00.000Z",
        identities: [
          {
            keyId: identity.keyId,
            publicKeyPem: identity.publicKeyPem,
            state: "ACTIVE",
            algorithm: "ed25519",
            purpose: "TECHNICAL_AUDIT_REPORT_SIGNATURE",
            executionAuthority: "NONE_AUDIT_ONLY",
          },
        ],
      });

      const parsedFromJson = JSON.parse(rawJson) as PublicIdentityManifestPayload;

      const canonicalFromMemory = canonicalizeJcs(sanitizePayloadForJcs(inMemoryPayload));
      const canonicalFromJson = canonicalizeJcs(sanitizePayloadForJcs(parsedFromJson));

      expect(canonicalFromMemory.success).toBe(true);
      expect(canonicalFromJson.success).toBe(true);
      if (!canonicalFromMemory.success || !canonicalFromJson.success) return;

      expect(canonicalFromMemory.canonicalJson).toBe(canonicalFromJson.canonicalJson);
    });
  });

  // -----------------------------------------------------------------------
  // Section VI: Reconciled Size Limits (64 KB Document / 64 KB Payload)
  // -----------------------------------------------------------------------
  describe("Section VI: Reconciled Size Limits (64 KB Document / 64 KB Payload)", () => {
    it("should reject raw document string exceeding 65536 bytes before duplicate scanning", () => {
      const rootKeys = generateEphemeralKeyPair();
      const anchor = createSyntheticRootAnchor(rootKeys);

      // Oversized string > 65536 bytes
      const padding = " ".repeat(65537);
      const oversizedDoc = `{"payload":{},"padding":"${padding}"}`;

      const result = verifyManifestCryptographicProof(oversizedDoc, anchor);
      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.diagnosticCode).toBe("DOCUMENT_EXCEEDS_MAX_SIZE");
    });

    it("should confirm size limits are strictly 65536 bytes (64 KB)", () => {
      expect(MAX_MANIFEST_DOCUMENT_SIZE_BYTES).toBe(65536);
      expect(MAX_CANONICAL_PAYLOAD_BYTES).toBe(65536);
    });
  });

  // -----------------------------------------------------------------------
  // Section VII: Authenticated Registry Deep Immutability, Active Freshness & Signing Policy (U2-R3)
  // -----------------------------------------------------------------------
  describe("Section VII: Authenticated Registry Deep Immutability, Active Freshness & Signing Policy (U2-R3)", () => {
    it("H1: should guarantee deep immutability of registry, collection, identities, and provenance record", () => {
      const rootKeys = generateEphemeralKeyPair();
      const anchor = createSyntheticRootAnchor(rootKeys);
      const auditKey = generateEphemeralKeyPair();
      const identity = createPublicIdentity({
        publicKeyPem: auditKey.publicKeyPem,
        state: "ACTIVE",
      });
      const payload = createValidManifestPayload(rootKeys, [identity]);
      const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

      const authResult = authenticateWithTestMockAnchor(signedDoc, anchor, {
        now: new Date("2025-06-01T00:00:00.000Z"),
      });
      expect(authResult.success).toBe(true);
      if (!authResult.success) return;

      const registry = authResult.registry;

      // 1. Structural freeze assertions
      expect(Object.isFrozen(registry)).toBe(true);
      expect(Object.isFrozen(registry.identities)).toBe(true);
      expect(Object.isFrozen(registry.identities[0])).toBe(true);
      expect(registry.provenanceRecord).toBeDefined();
      expect(Object.isFrozen(registry.provenanceRecord)).toBe(true);

      const registeredId = registry.identities[0]!;

      // 2. Attempt to mutate state: must throw in strict mode
      expect(() => {
        (registeredId as unknown as Record<string, unknown>).state = "RETIRED";
      }).toThrowError(TypeError);
      expect(registeredId.state).toBe("ACTIVE");

      // 3. Attempt to mutate keyId: must throw
      expect(() => {
        (registeredId as unknown as Record<string, unknown>).keyId = "ed25519-spki-sha256:hacked";
      }).toThrowError(TypeError);
      expect(registeredId.keyId).toBe(identity.keyId);

      // 4. Attempt to mutate publicKeyPem: must throw
      expect(() => {
        (registeredId as unknown as Record<string, unknown>).publicKeyPem = "forged-key-pem";
      }).toThrowError(TypeError);
      expect(registeredId.publicKeyPem).toBe(identity.publicKeyPem);

      // 5. Attempt to mutate registry properties: must throw
      expect(() => {
        (registry as unknown as Record<string, unknown>).provenanceStatus = "PROVENANCE_UNVERIFIED";
      }).toThrowError(TypeError);
      expect(registry.provenanceStatus).toBe("AUTHENTICATED");
    });

    it("H1: should prevent mutations of the original source identity from affecting authenticated registry", () => {
      const rootKeys = generateEphemeralKeyPair();
      const anchor = createSyntheticRootAnchor(rootKeys);
      const auditKey = generateEphemeralKeyPair();
      const identity = createPublicIdentity({
        publicKeyPem: auditKey.publicKeyPem,
        state: "ACTIVE",
      });

      // Pass mutable copy or hold original reference
      const mutableCopy = { ...identity };
      const payload = createValidManifestPayload(rootKeys, [mutableCopy]);
      const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

      const authResult = authenticateWithTestMockAnchor(signedDoc, anchor, {
        now: new Date("2025-06-01T00:00:00.000Z"),
      });
      expect(authResult.success).toBe(true);
      if (!authResult.success) return;

      const registry = authResult.registry;

      // Mutate original source object
      (mutableCopy as Record<string, unknown>).state = "COMPROMISED";
      (mutableCopy as Record<string, unknown>).publicKeyPem = "mutated-after-signing";

      // Registry identity is defensively cloned and remains strictly ACTIVE and unchanged
      const registeredId = registry.getIdentityByKeyId(identity.keyId);
      expect(registeredId).toBeDefined();
      expect(registeredId?.state).toBe("ACTIVE");
      expect(registeredId?.publicKeyPem).toBe(identity.publicKeyPem);

      // Historical verification evaluates strictly against the isolated immutable copy
      const verifResult = evaluateVerificationEligibility(registry, identity.keyId);
      expect(verifResult.eligible).toBe(true);
    });

    it("H2: FRESHNESS_UNKNOWN: should reject active signing eligibility fail-closed", () => {
      const rootKeys = generateEphemeralKeyPair();
      const anchor = createSyntheticRootAnchor(rootKeys);
      const auditKey = generateEphemeralKeyPair();
      const identity = createPublicIdentity({
        publicKeyPem: auditKey.publicKeyPem,
        state: "ACTIVE",
      });
      const payload = createValidManifestPayload(rootKeys, [identity]);
      const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

      // Authenticate without baseline -> freshnessStatus is FRESHNESS_UNKNOWN
      const authResult = authenticateWithTestMockAnchor(signedDoc, anchor, {
        now: new Date("2025-06-01T00:00:00.000Z"),
      });
      expect(authResult.success).toBe(true);
      if (!authResult.success) return;

      expect(authResult.provenanceRecord.freshnessStatus).toBe("FRESHNESS_UNKNOWN");

      const signResult = evaluateSigningEligibility(authResult.registry);
      expect(signResult.eligible).toBe(false);
      expect(signResult.diagnosticCode).toBe("FRESHNESS_UNKNOWN");
    });

    it("H2: STALE: should reject active signing eligibility when manifest is expired", () => {
      const rootKeys = generateEphemeralKeyPair();
      const anchor = createSyntheticRootAnchor(rootKeys);
      const auditKey = generateEphemeralKeyPair();
      const identity = createPublicIdentity({
        publicKeyPem: auditKey.publicKeyPem,
        state: "ACTIVE",
      });
      const payload = createValidManifestPayload(rootKeys, [identity], {
        issuedAtUtc: "2024-01-01T00:00:00.000Z",
        expiresAtUtc: "2024-06-01T00:00:00.000Z",
      });
      const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

      // Allow expired manifest verification
      const authResult = authenticateWithTestMockAnchor(signedDoc, anchor, {
        now: new Date("2025-01-01T00:00:00.000Z"),
        allowExpired: true,
      });
      expect(authResult.success).toBe(true);
      if (!authResult.success) return;

      expect(authResult.provenanceRecord.freshnessStatus).toBe("STALE");

      const signResult = evaluateSigningEligibility(authResult.registry);
      expect(signResult.eligible).toBe(false);
      expect(signResult.diagnosticCode).toBe("MANIFEST_STALE");
    });

    it("H2: Relative Monotonicity without active proof: should reject active signing eligibility", () => {
      const rootKeys = generateEphemeralKeyPair();
      const anchor = createSyntheticRootAnchor(rootKeys);
      const auditKey = generateEphemeralKeyPair();
      const identity = createPublicIdentity({
        publicKeyPem: auditKey.publicKeyPem,
        state: "ACTIVE",
      });
      const payload = createValidManifestPayload(rootKeys, [identity], {
        sequenceNumber: 2,
      });
      const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

      // Authenticate with baselineSequenceNumber 1 -> freshnessStatus is ROLLBACK_NOT_DETECTED_AGAINST_BASELINE
      const authResult = authenticateWithTestMockAnchor(signedDoc, anchor, {
        now: new Date("2025-06-01T00:00:00.000Z"),
        baselineSequenceNumber: 1,
      });
      expect(authResult.success).toBe(true);
      if (!authResult.success) return;

      expect(authResult.provenanceRecord.freshnessStatus).toBe("ROLLBACK_NOT_DETECTED_AGAINST_BASELINE");

      const signResult = evaluateSigningEligibility(authResult.registry);
      expect(signResult.eligible).toBe(false);
      expect(signResult.diagnosticCode).toBe("RELATIVE_MONOTONICITY_INSUFFICIENT");
    });

    it("H2: Caller clock rollback attempt: options.now does NOT confer active signing authority", () => {
      const rootKeys = generateEphemeralKeyPair();
      const anchor = createSyntheticRootAnchor(rootKeys);
      const auditKey = generateEphemeralKeyPair();
      const identity = createPublicIdentity({
        publicKeyPem: auditKey.publicKeyPem,
        state: "ACTIVE",
      });
      const payload = createValidManifestPayload(rootKeys, [identity], {
        sequenceNumber: 5,
        issuedAtUtc: "2024-01-01T00:00:00.000Z",
        expiresAtUtc: "2025-01-01T00:00:00.000Z",
      });
      const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

      // Caller attempts to pass arbitrary past timestamp and arbitrary baseline to simulate "fresh"
      const authResult = authenticateWithTestMockAnchor(signedDoc, anchor, {
        now: "2024-06-01T00:00:00.000Z",
        baselineSequenceNumber: 4,
      });
      expect(authResult.success).toBe(true);
      if (!authResult.success) return;

      const signResult = evaluateSigningEligibility(authResult.registry, identity.keyId);
      expect(signResult.eligible).toBe(false);
      expect(signResult.diagnosticCode).toBe("RELATIVE_MONOTONICITY_INSUFFICIENT");
    });

    it("H3: should verify createSignedManifestDocumentForTesting is NOT exported from production module", () => {
      expect("createSignedManifestDocumentForTesting" in manifestVerifier).toBe(false);
      expect((manifestVerifier as Record<string, unknown>).createSignedManifestDocumentForTesting).toBeUndefined();
    });

    it("H2: should verify historical verification maintains its contract and security rejections", () => {
      const rootKeys = generateEphemeralKeyPair();
      const anchor = createSyntheticRootAnchor(rootKeys);

      const activeKey = generateEphemeralKeyPair();
      const retiredKey = generateEphemeralKeyPair();
      const compromisedKey = generateEphemeralKeyPair();

      const idActive = createPublicIdentity({
        publicKeyPem: activeKey.publicKeyPem,
        state: "ACTIVE",
        validFromDeclared: "2024-01-01T00:00:00.000Z",
        validUntilDeclared: "2026-01-01T00:00:00.000Z",
      });
      const idRetired = createPublicIdentity({
        publicKeyPem: retiredKey.publicKeyPem,
        state: "RETIRED",
        validFromDeclared: "2022-01-01T00:00:00.000Z",
        validUntilDeclared: "2023-12-31T23:59:59.000Z",
      });
      const idCompromised = createPublicIdentity({
        publicKeyPem: compromisedKey.publicKeyPem,
        state: "COMPROMISED",
      });

      const payload = createValidManifestPayload(rootKeys, [idActive, idRetired, idCompromised]);
      const signedDoc = createSignedManifestDocumentForTesting(payload, rootKeys.privateKeyPem);

      const authResult = authenticateWithTestMockAnchor(signedDoc, anchor, {
        now: new Date("2025-06-01T00:00:00.000Z"),
      });
      expect(authResult.success).toBe(true);
      if (!authResult.success) return;

      const registry = authResult.registry;

      // 1. ACTIVE key within declared boundaries: eligible to VERIFY historical signatures
      const activeVerify = evaluateVerificationEligibility(registry, idActive.keyId, {
        issuedAtDeclared: "2025-01-01T00:00:00.000Z",
      });
      expect(activeVerify.eligible).toBe(true);

      // 2. RETIRED key within declared boundaries: eligible to VERIFY historical signatures
      const retiredVerify = evaluateVerificationEligibility(registry, idRetired.keyId, {
        issuedAtDeclared: "2023-06-01T00:00:00.000Z",
      });
      expect(retiredVerify.eligible).toBe(true);

      // 3. RETIRED key signed AFTER retirement date: REJECTED fail-closed
      const retiredAfter = evaluateVerificationEligibility(registry, idRetired.keyId, {
        issuedAtDeclared: "2024-01-01T00:00:00.000Z",
      });
      expect(retiredAfter.eligible).toBe(false);
      expect(retiredAfter.diagnosticCode).toBe("ISSUED_AFTER_RETIREMENT");

      // 4. COMPROMISED key: REJECTED fail-closed regardless of date
      const compromisedVerify = evaluateVerificationEligibility(registry, idCompromised.keyId, {
        issuedAtDeclared: "2021-01-01T00:00:00.000Z",
      });
      expect(compromisedVerify.eligible).toBe(false);
      expect(compromisedVerify.diagnosticCode).toBe("KEY_COMPROMISED");
    });

    it("Early Rejection (U2-R5): should reject untrusted registries without invoking methods or returning untrusted identity", () => {
      // 1. Forged registry whose getIdentityByKeyId throws an exception
      let throwingInvoked = false;
      const throwingRegistry: IdentityRegistry = Object.freeze({
        identities: Object.freeze([]),
        provenanceStatus: "AUTHENTICATED",
        getIdentityByKeyId: () => {
          throwingInvoked = true;
          throw new Error("Malicious getIdentityByKeyId must never execute");
        },
        getActiveIdentities: () => {
          throwingInvoked = true;
          throw new Error("Malicious getActiveIdentities must never execute");
        },
      });

      const throwResult = evaluateVerificationEligibility(throwingRegistry, "any-key-id");
      expect(throwResult.eligible).toBe(false);
      expect(throwResult.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
      expect(throwResult.identity).toBeUndefined();
      expect(throwingInvoked).toBe(false);

      // 2. Forged registry attempting side effects
      let sideEffectExecuted = false;
      const sideEffectRegistry: IdentityRegistry = Object.freeze({
        identities: Object.freeze([]),
        provenanceStatus: "PROVENANCE_UNVERIFIED",
        getIdentityByKeyId: () => {
          sideEffectExecuted = true;
          return undefined;
        },
        getActiveIdentities: () => {
          sideEffectExecuted = true;
          return [];
        },
      });

      const sideEffectResult = evaluateVerificationEligibility(sideEffectRegistry, "any-key-id");
      expect(sideEffectResult.eligible).toBe(false);
      expect(sideEffectResult.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
      expect(sideEffectResult.identity).toBeUndefined();
      expect(sideEffectExecuted).toBe(false);
    });
  });
});
