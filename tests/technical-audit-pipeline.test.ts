/**
 * COMPOSITE TECHNICAL AUDIT PIPELINE TEST SUITE
 *
 * TASK: SIG-03-A10.12.7-U3-A2-R2 — COMPOSITE PIPELINE SOURCE AUDIT REMEDIATION
 *
 * Validates the integrated technical audit verification pipeline across
 * cryptographic integrity, institutional identity manifest authentication,
 * and governance lifecycle policies.
 *
 * INVARIANTS TESTED:
 * 1. Cryptographic Ed25519 integrity vs institutional provenance separation.
 * 2. SPKI DER binding and mismatch detection.
 * 3. Lifecycle eligibility (PREPARED, ACTIVE, RETIRED, COMPROMISED).
 * 4. Declared time semantics (strictly DECLARED_TIME_ONLY, zero TSA).
 * 5. Value object semantics (results are non-transferable data).
 * 6. Empty production root catalog invariant.
 * 7. Strict options validation and zero casts.
 *
 * ZERO 'as any', ZERO 'as unknown as', ZERO '@ts-ignore', ZERO '@ts-expect-error',
 * ZERO 'eslint-disable'.
 */

import crypto from "node:crypto";
import { describe, it, expect, vi, afterEach } from "vitest";
import * as manifestVerifier from "../lib/technical-audit/public-identity-manifest.js";
import {
  verifyTechnicalAuditPipeline,
  AUDIT_SIGNATURE_SCHEMA_VERSION,
  AUDIT_SIGNATURE_PURPOSE,
  AUDIT_EXECUTION_AUTHORITY,
  type VerifyAuditPipelineOptions,
  type InstitutionallyAuthenticatedAndValidResult,
  type TechnicalAuditIntegratedVerificationResult,
} from "../lib/technical-audit/technical-audit-pipeline.js";
import {
  signAuditReport,
  computeDocumentSha256,
  type TechnicalAuditDocument,
  type TechnicalAuditSignatureEnvelope,
} from "../lib/technical-audit/technical-audit-signer.js";
import {
  computeEd25519KeyId,
  createPublicIdentity,
  evaluateVerificationEligibility,
  type PublicIdentity,
  type IdentityRegistry,
} from "../lib/technical-audit/public-identity-governance.js";
import {
  MANIFEST_DOMAIN_PREFIX,
  MANIFEST_CANONICALIZATION,
  sanitizePayloadForJcs,
  type GovernanceRootTrustAnchor,
  type PublicIdentityManifestPayload,
  type SignedPublicIdentityManifestDocument,
} from "../lib/technical-audit/public-identity-manifest.js";
import { canonicalizeJcs } from "../lib/technical-audit/rfc8785-jcs.js";

// =========================================================================
// SYNTHETIC TEST INFRASTRUCTURE (EPHEMERAL IN-MEMORY ONLY)
// =========================================================================

interface TestKeyPair {
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
  readonly keyId: string;
}

function generateTestKeyPair(): TestKeyPair {
  const kp = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = kp.publicKey.export({ type: "spki", format: "pem" }).toString();
  const privateKeyPem = kp.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const keyId = computeEd25519KeyId(publicKeyPem);
  return { publicKeyPem, privateKeyPem, keyId };
}

const rootKeyPair = generateTestKeyPair();
const syntheticRootAnchor: GovernanceRootTrustAnchor = Object.freeze({
  rootKeyId: rootKeyPair.keyId,
  publicKeyPem: rootKeyPair.publicKeyPem,
  description: "Synthetic ephemeral test root trust anchor",
  authorizedFromUtc: "2020-01-01T00:00:00.000Z",
});

let testSequenceCounter = 100;

function createSignedManifestForTesting(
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

function createTestManifest(
  identities: readonly PublicIdentity[],
  options?: {
    readonly issuerKeyId?: string;
    readonly privateKeyPem?: string;
    readonly sequenceNumber?: number;
    readonly issuedAtUtc?: string;
    readonly expiresAtUtc?: string;
  }
): SignedPublicIdentityManifestDocument {
  const issuerKeyId = options?.issuerKeyId ?? syntheticRootAnchor.rootKeyId;
  const privateKeyPem = options?.privateKeyPem ?? rootKeyPair.privateKeyPem;
  const sequenceNumber = options?.sequenceNumber ?? testSequenceCounter++;
  const issuedAtUtc = options?.issuedAtUtc ?? "2024-01-01T00:00:00.000Z";
  const expiresAtUtc = options?.expiresAtUtc ?? "2099-01-01T00:00:00.000Z";

  return createSignedManifestForTesting(
    {
      manifestVersion: "1.0.0",
      manifestType: "TECHNICAL_AUDIT_PUBLIC_IDENTITY_MANIFEST",
      issuerKeyId,
      sequenceNumber,
      issuedAtUtc,
      expiresAtUtc,
      identities,
    },
    privateKeyPem
  );
}

function createSampleDocument(): TechnicalAuditDocument {
  return {
    phaseId: "SIG-03-A10.12.7-U3-A2-R0",
    auditName: "COMPOSITE_VERIFICATION_PIPELINE_TEST",
    dictamen: "VERIFIED",
    commitHead: "305d7cdaaf19b816dd05e8f3e0a7153d57d512b4",
    documentContent: "# Technical Audit Report Content\nAll tests passed.\n",
    issuedAt: "2026-05-01T12:00:00.000Z",
  };
}

describe("Technical Audit Verification Pipeline (SIG-03-A10.12.7-U3-A2-R2)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // -----------------------------------------------------------------------
  // 01. Firma válida sin manifiesto (Mode A)
  // -----------------------------------------------------------------------
  it("01. Valid signature without manifest returns CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
    });

    expect(result.outcome).toBe("CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED");
    if (result.outcome === "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED") {
      expect(result.cryptographicValidity).toBe("VALID");
      expect(result.institutionalProvenance).toBe("UNVERIFIED");
      expect(result.provenanceEvidence).toBe("NOT_PROVIDED");
      expect(result.temporalEvidenceLevel).toBe("DECLARED_TIME_ONLY");
      expect(result.diagnosticCode).toBe("PROVENANCE_NOT_PROVIDED");
      expect(result.cryptographicBasis).toBe("CALLER_SUPPLIED_KEY");
      expect(result.keyId).toBe(keyPair.keyId);
      expect(result.dictamen).toBe("VERIFIED");
    }
  });

  // -----------------------------------------------------------------------
  // 02. Firma inválida (evaluated signature failure)
  // -----------------------------------------------------------------------
  it("02. Tampered signature bytes return VERIFICATION_FAILED with INVALID cryptographic validity", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const originalEnvelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    // Tamper signatureHex
    const tamperedHex =
      originalEnvelope.signatureHex.slice(0, -4) +
      (originalEnvelope.signatureHex.endsWith("0000") ? "1111" : "0000");
    const tamperedEnvelope: TechnicalAuditSignatureEnvelope = {
      ...originalEnvelope,
      signatureHex: tamperedHex,
    };

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope: tamperedEnvelope,
      publicKey: keyPair.publicKeyPem,
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.cryptographicValidity).toBe("INVALID");
      expect(result.diagnosticCode).toBe("SIGNATURE_VERIFICATION_FAILED");
      expect(result.temporalEvidenceLevel).toBe("NOT_AVAILABLE");
    }
  });

  // -----------------------------------------------------------------------
  // 03. Documento alterado (evaluated digest failure)
  // -----------------------------------------------------------------------
  it("03. Tampered document content returns VERIFICATION_FAILED with INVALID cryptographic validity", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const tamperedDoc: TechnicalAuditDocument = {
      ...document,
      documentContent: "# Tampered Content!\n",
    };

    const result = verifyTechnicalAuditPipeline({
      document: tamperedDoc,
      envelope,
      publicKey: keyPair.publicKeyPem,
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.cryptographicValidity).toBe("INVALID");
      expect(result.diagnosticCode).toBe("DOCUMENT_DIGEST_MISMATCH");
    }
  });

  // -----------------------------------------------------------------------
  // 04. Envelope corrupto (structural failure -> NOT_EVALUATED)
  // -----------------------------------------------------------------------
  it("04. Corrupted envelope structure returns VERIFICATION_FAILED with NOT_EVALUATED cryptographic validity", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();

    const corruptEnvelope = {
      schemaVersion: "invalid-version",
      purpose: AUDIT_SIGNATURE_PURPOSE,
      executionAuthority: AUDIT_EXECUTION_AUTHORITY,
      algorithm: "Ed25519",
      digestAlgorithm: "SHA-256",
      keyId: keyPair.keyId,
      canonicalPayloadJson: "{}",
      signatureHex: "00".repeat(64),
    };

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope: corruptEnvelope,
      publicKey: keyPair.publicKeyPem,
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
      expect(result.diagnosticCode).toBe("ENVELOPE_SCHEMA_INVALID");
    }
  });

  // -----------------------------------------------------------------------
  // 05. Clave pública del llamador inválida (precondition failure -> NOT_EVALUATED)
  // -----------------------------------------------------------------------
  it("05. Invalid caller public key material returns VERIFICATION_FAILED with NOT_EVALUATED cryptographic validity", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: "--- NOT A REAL PEM ---",
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
      expect(result.diagnosticCode).toBe("PUBLIC_KEY_INVALID");
    }
  });

  // -----------------------------------------------------------------------
  // 06. Manifiesto ausente (explicit undefined/null)
  // -----------------------------------------------------------------------
  it("06. Explicit undefined manifest returns CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
      manifestDocument: undefined,
    });

    expect(result.outcome).toBe("CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED");
    if (result.outcome === "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED") {
      expect(result.provenanceEvidence).toBe("NOT_PROVIDED");
    }
  });

  // -----------------------------------------------------------------------
  // 07. Manifiesto bajo raíz desconocida (Production Catalog Empty)
  // -----------------------------------------------------------------------
  it("07. Manifest under unprovisioned root anchor returns UNKNOWN_ROOT_ANCHOR with degraded provenance", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });

    // Unmocked: production catalog is empty -> UNKNOWN_ROOT_ANCHOR
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED");
    if (result.outcome === "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED") {
      expect(result.cryptographicValidity).toBe("VALID");
      expect(result.institutionalProvenance).toBe("UNVERIFIED");
      expect(result.provenanceEvidence).toBe("AUTHENTICATION_FAILED");
      expect(result.diagnosticCode).toBe("UNKNOWN_ROOT_ANCHOR");
    }
  });

  // -----------------------------------------------------------------------
  // 08. Manifiesto malformado
  // -----------------------------------------------------------------------
  it("08. Malformed manifest with caller key returns CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED, without caller key returns VERIFICATION_FAILED", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    // With caller key
    const resultWithKey = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
      manifestDocument: "malformed-not-json-string",
    });
    expect(resultWithKey.outcome).toBe("CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED");
    if (resultWithKey.outcome === "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED") {
      expect(resultWithKey.provenanceEvidence).toBe("AUTHENTICATION_FAILED");
    }

    // Without caller key
    const resultWithoutKey = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: "malformed-not-json-string",
    });
    expect(resultWithoutKey.outcome).toBe("VERIFICATION_FAILED");
    if (resultWithoutKey.outcome === "VERIFICATION_FAILED") {
      expect(resultWithoutKey.cryptographicValidity).toBe("NOT_EVALUATED");
      expect(resultWithoutKey.diagnosticCode).toBe(
        "PUBLIC_KEY_UNRESOLVABLE_WITHOUT_AUTHENTICATED_MANIFEST"
      );
    }
  });

  // -----------------------------------------------------------------------
  // 09. Manifiesto no autenticado con clave externa válida
  // -----------------------------------------------------------------------
  it("09. Unauthenticated manifest with valid external key preserves cryptographic validity", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const manifest = { payload: { issuerKeyId: "ed25519-spki-sha256:" + "0".repeat(64) } };

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED");
    expect(result.cryptographicValidity).toBe("VALID");
    if (result.outcome === "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED") {
      expect(result.cryptographicBasis).toBe("CALLER_SUPPLIED_KEY");
      expect(result.provenanceEvidence).toBe("AUTHENTICATION_FAILED");
    }
  });

  // -----------------------------------------------------------------------
  // 10. Manifiesto no autenticado sin clave verificadora
  // -----------------------------------------------------------------------
  it("10. Unauthenticated manifest without caller key returns PUBLIC_KEY_UNRESOLVABLE_WITHOUT_AUTHENTICATED_MANIFEST", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const manifest = { payload: { issuerKeyId: "ed25519-spki-sha256:" + "0".repeat(64) } };

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
      expect(result.diagnosticCode).toBe(
        "PUBLIC_KEY_UNRESOLVABLE_WITHOUT_AUTHENTICATED_MANIFEST"
      );
    }
  });

  // -----------------------------------------------------------------------
  // 11. Identidad inexistente en registro autenticado sintético
  // -----------------------------------------------------------------------
  it("11. Identity absent from authenticated manifest returns INSTITUTIONAL_VERIFICATION_REJECTED with UNKNOWN_IDENTITY", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPairSigner = generateTestKeyPair();
    const keyPairOther = generateTestKeyPair();

    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPairSigner.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    // Manifest contains ONLY keyPairOther
    const identityOther = createPublicIdentity({
      publicKeyPem: keyPairOther.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identityOther]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPairSigner.publicKeyPem,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("INSTITUTIONAL_VERIFICATION_REJECTED");
    if (result.outcome === "INSTITUTIONAL_VERIFICATION_REJECTED") {
      expect(result.institutionalProvenance).toBe("AUTHENTICATED");
      expect(result.provenanceEvidence).toBe("AUTHENTICATED_BUT_POLICY_REJECTED");
      expect(result.diagnosticCode).toBe("UNKNOWN_IDENTITY");
    }
  });

  // -----------------------------------------------------------------------
  // 12. Identidad PREPARED
  // -----------------------------------------------------------------------
  it("12. PREPARED identity returns INSTITUTIONAL_VERIFICATION_REJECTED with KEY_NOT_YET_ACTIVE", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "PREPARED",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("INSTITUTIONAL_VERIFICATION_REJECTED");
    if (result.outcome === "INSTITUTIONAL_VERIFICATION_REJECTED") {
      expect(result.cryptographicValidity).toBe("VALID");
      expect(result.diagnosticCode).toBe("KEY_NOT_YET_ACTIVE");
      expect(result.provenanceEvidence).toBe("AUTHENTICATED_BUT_POLICY_REJECTED");
    }
  });

  // -----------------------------------------------------------------------
  // 13. Identidad COMPROMISED
  // -----------------------------------------------------------------------
  it("13. COMPROMISED identity returns INSTITUTIONAL_VERIFICATION_REJECTED with KEY_COMPROMISED", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "COMPROMISED",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("INSTITUTIONAL_VERIFICATION_REJECTED");
    if (result.outcome === "INSTITUTIONAL_VERIFICATION_REJECTED") {
      expect(result.cryptographicValidity).toBe("VALID");
      expect(result.diagnosticCode).toBe("KEY_COMPROMISED");
      expect(result.provenanceEvidence).toBe("AUTHENTICATED_BUT_POLICY_REJECTED");
    }
  });

  // -----------------------------------------------------------------------
  // 14. Identidad RETIRED con fecha elegible
  // -----------------------------------------------------------------------
  it("14. RETIRED identity with valid declared date returns INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document: TechnicalAuditDocument = {
      ...createSampleDocument(),
      issuedAt: "2025-05-01T00:00:00.000Z",
    };
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "RETIRED",
      validFromDeclared: "2024-01-01T00:00:00.000Z",
      validUntilDeclared: "2025-12-31T23:59:59.000Z",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    if (result.outcome === "INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN") {
      expect(result.cryptographicValidity).toBe("VALID");
      expect(result.institutionalProvenance).toBe("AUTHENTICATED");
      expect(result.provenanceEvidence).toBe("AUTHENTICATED_FRESHNESS_UNPROVEN");
      expect(result.cryptographicBasis).toBe("AUTHENTICATED_IDENTITY_KEY");
      expect(result.eligibility).toBe("ELIGIBLE");
      expect(result.temporalEvidenceLevel).toBe("DECLARED_TIME_ONLY");
    }
  });

  // -----------------------------------------------------------------------
  // 15. Identidad RETIRED con fecha no elegible (issued after retirement)
  // -----------------------------------------------------------------------
  it("15. RETIRED identity issued after retirement returns ISSUED_AFTER_RETIREMENT", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document: TechnicalAuditDocument = {
      ...createSampleDocument(),
      issuedAt: "2026-06-01T00:00:00.000Z",
    };
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "RETIRED",
      validFromDeclared: "2024-01-01T00:00:00.000Z",
      validUntilDeclared: "2025-12-31T23:59:59.000Z",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("INSTITUTIONAL_VERIFICATION_REJECTED");
    if (result.outcome === "INSTITUTIONAL_VERIFICATION_REJECTED") {
      expect(result.cryptographicValidity).toBe("VALID");
      expect(result.diagnosticCode).toBe("ISSUED_AFTER_RETIREMENT");
    }
  });

  // -----------------------------------------------------------------------
  // 16. Temporal Semantics Separation: RETIRED without retirement boundary
  // -----------------------------------------------------------------------
  it("16a. RETIRED identity without validUntilDeclared returns INSUFFICIENT_TEMPORAL_DATA with VALID cryptographic validity", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    // Retired identity lacking validUntilDeclared boundary
    const identityWithoutRetirementBoundary = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "RETIRED",
      validFromDeclared: "2024-01-01T00:00:00.000Z",
      validUntilDeclared: undefined,
    });
    const manifest = createTestManifest([identityWithoutRetirementBoundary]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("INSTITUTIONAL_VERIFICATION_REJECTED");
    if (result.outcome === "INSTITUTIONAL_VERIFICATION_REJECTED") {
      expect(result.cryptographicValidity).toBe("VALID");
      expect(result.institutionalProvenance).toBe("AUTHENTICATED");
      expect(result.provenanceEvidence).toBe("AUTHENTICATED_BUT_POLICY_REJECTED");
      expect(result.diagnosticCode).toBe("INSUFFICIENT_TEMPORAL_DATA");
    }
  });

  it("16b. Envelope with malformed payload date fails closed at envelope schema layer", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();

    const malformedDateEnvelope: TechnicalAuditSignatureEnvelope = {
      schemaVersion: AUDIT_SIGNATURE_SCHEMA_VERSION,
      purpose: AUDIT_SIGNATURE_PURPOSE,
      executionAuthority: AUDIT_EXECUTION_AUTHORITY,
      algorithm: "Ed25519",
      digestAlgorithm: "SHA-256",
      keyId: keyPair.keyId,
      canonicalPayloadJson: JSON.stringify({
        schemaVersion: AUDIT_SIGNATURE_SCHEMA_VERSION,
        purpose: AUDIT_SIGNATURE_PURPOSE,
        executionAuthority: AUDIT_EXECUTION_AUTHORITY,
        phaseId: "SIG-03-A10.12.7-U3-A2-R0",
        auditName: "TEST",
        commitHead: "305d7cdaaf19b816dd05e8f3e0a7153d57d512b4",
        dictamen: "VERIFIED",
        documentSha256: computeDocumentSha256("# Technical Audit Report Content\nAll tests passed.\n"),
        keyId: keyPair.keyId,
        issuedAt: "not-a-valid-iso-date",
        context: { repositoryCanonical: "C:\\Projects\\Buholex-rev\\WebBuholex", branch: "main", signerRole: "TECHNICAL_AUDITOR" },
      }),
      signatureHex: "00".repeat(64),
    };

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope: malformedDateEnvelope,
      publicKey: keyPair.publicKeyPem,
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
      expect(result.diagnosticCode).toBe("CANONICAL_PAYLOAD_INVALID");
    }
  });

  // -----------------------------------------------------------------------
  // 17. Evidencia temporal no independiente (strictly DECLARED_TIME_ONLY)
  // -----------------------------------------------------------------------
  it("17. temporalEvidenceLevel is always DECLARED_TIME_ONLY and never INDEPENDENT_TIME_EVIDENCE", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    expect(result.temporalEvidenceLevel).toBe("DECLARED_TIME_ONLY");
    expect(result.temporalEvidenceLevel).not.toBe("INDEPENDENT_TIME_EVIDENCE");
  });

  // -----------------------------------------------------------------------
  // 18. Clave externa distinta de clave institucional autenticada (SPKI mismatch)
  // -----------------------------------------------------------------------
  it("18. Caller key differing from authenticated identity SPKI returns PUBLIC_KEY_MISMATCH", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPairSigner = generateTestKeyPair();
    const keyPairCaller = generateTestKeyPair();

    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPairSigner.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPairSigner.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPairCaller.publicKeyPem, // DIFFERENT KEY
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("INSTITUTIONAL_VERIFICATION_REJECTED");
    if (result.outcome === "INSTITUTIONAL_VERIFICATION_REJECTED") {
      expect(result.diagnosticCode).toBe("PUBLIC_KEY_MISMATCH");
      expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
      expect(result.provenanceEvidence).toBe("AUTHENTICATED_BUT_POLICY_REJECTED");
    }
  });

  // -----------------------------------------------------------------------
  // 19. keyId incorrecto (precondition check -> NOT_EVALUATED)
  // -----------------------------------------------------------------------
  it("19. Envelope keyId mismatch against public key returns KEY_ID_MISMATCH with NOT_EVALUATED cryptographic validity", () => {
    const keyPair = generateTestKeyPair();
    const keyPairOther = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    // Verify against keyPairOther
    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPairOther.publicKeyPem,
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
      expect(result.diagnosticCode).toBe("KEY_ID_MISMATCH");
    }
  });

  // -----------------------------------------------------------------------
  // 20. Firma inválida contra clave institucional (evaluated -> INVALID)
  // -----------------------------------------------------------------------
  it("20. Mathematically invalid signature against institutional key returns SIGNATURE_VERIFICATION_FAILED with INVALID cryptographic validity", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const originalEnvelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    // Tamper signatureHex
    const tamperedHex =
      originalEnvelope.signatureHex.slice(0, -4) +
      (originalEnvelope.signatureHex.endsWith("0000") ? "1111" : "0000");
    const tamperedEnvelope: TechnicalAuditSignatureEnvelope = {
      ...originalEnvelope,
      signatureHex: tamperedHex,
    };

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope: tamperedEnvelope,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.cryptographicValidity).toBe("INVALID");
      expect(result.diagnosticCode).toBe("SIGNATURE_VERIFICATION_FAILED");
    }
  });

  // -----------------------------------------------------------------------
  // 21. Falsificación de resultados: Value Objects vs live execution
  // -----------------------------------------------------------------------
  it("21. Synthetic forged result conforms structurally but confers zero capability and cannot survive raw artifact re-verification", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    // 1. An adversary constructs a synthetic result asserting full authenticity without casts
    const syntheticForgedResult: InstitutionallyAuthenticatedAndValidResult = {
      outcome: "INSTITUTIONALLY_AUTHENTICATED_AND_VALID",
      cryptographicValidity: "VALID",
      cryptographicBasis: "AUTHENTICATED_IDENTITY_KEY",
      institutionalProvenance: "AUTHENTICATED",
      provenanceEvidence: "AUTHENTICATED_AND_POLICY_ELIGIBLE",
      eligibility: "ELIGIBLE",
      temporalEvidenceLevel: "DECLARED_TIME_ONLY",
      phaseId: document.phaseId,
      auditName: document.auditName,
      commitHead: document.commitHead,
      dictamen: document.dictamen,
      documentSha256: computeDocumentSha256(document.documentContent),
      keyId: keyPair.keyId,
      issuedAt: "2026-05-01T12:00:00.000Z",
      context: {
        repositoryCanonical: "C:\\Projects\\Buholex-rev\\WebBuholex",
        branch: "main",
        signerRole: "TECHNICAL_AUDITOR",
      },
      identity,
      provenanceRecord: {
        authenticated: true,
        issuerRootKeyId: rootKeyPair.keyId,
        sequenceNumber: 1,
        issuedAtUtc: "2024-01-01T00:00:00.000Z",
        expiresAtUtc: "2099-01-01T00:00:00.000Z",
        verifiedAtUtc: "2026-05-01T12:00:00.000Z",
        canonicalPayloadSha256: "0".repeat(64),
        signatureBase64: Buffer.from("0".repeat(64)).toString("base64"),
        freshnessStatus: "FRESHNESS_UNKNOWN",
      },
    };

    // 2. Structurally it matches the interface, proving TypeScript duck typing does not prevent forgery
    expect(syntheticForgedResult.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_AND_VALID");

    // 3. A relying party that merely inspects syntheticForgedResult without verification would trust unverified data
    // To establish trust, the relying party MUST execute the pipeline on the original artifacts
    // 4. In the production environment (without mocks), the real pipeline evaluates the artifacts and rejects the synthetic root
    const liveVerification = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });

    expect(liveVerification.outcome).not.toBe("INSTITUTIONALLY_AUTHENTICATED_AND_VALID");
    expect(liveVerification.outcome).toBe("VERIFICATION_FAILED");
    if (liveVerification.outcome === "VERIFICATION_FAILED") {
      expect(liveVerification.diagnosticCode).toBe(
        "PUBLIC_KEY_UNRESOLVABLE_WITHOUT_AUTHENTICATED_MANIFEST"
      );
    }
  });

  // -----------------------------------------------------------------------
  // 22. Registro estructural falsificado: no supera evaluación de gobernanza
  // -----------------------------------------------------------------------
  it("22. Forged registry object outside WeakSet fails fail-closed with PROVENANCE_UNVERIFIED without casts", () => {
    const keyPair = generateTestKeyPair();
    const forgedRegistry: IdentityRegistry = {
      identities: [],
      provenanceStatus: "AUTHENTICATED",
      getIdentityByKeyId: () => undefined,
      getActiveIdentities: () => [],
    };

    const eligibility = evaluateVerificationEligibility(forgedRegistry, keyPair.keyId);

    expect(eligibility.eligible).toBe(false);
    expect(eligibility.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
  });

  // -----------------------------------------------------------------------
  // 23. Catálogo real vacío: ningún resultado institucional favorable
  // -----------------------------------------------------------------------
  it("23. Empty production catalog never yields INSTITUTIONALLY_AUTHENTICATED_AND_VALID without mocks", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    // Zero spies, zero mocks: production catalog has 0 entries
    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });

    expect(result.outcome).not.toBe("INSTITUTIONALLY_AUTHENTICATED_AND_VALID");
    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.diagnosticCode).toBe(
        "PUBLIC_KEY_UNRESOLVABLE_WITHOUT_AUTHENTICATED_MANIFEST"
      );
    }
  });

  // -----------------------------------------------------------------------
  // 24. Fallo hostil o excepción: rechazo sin elevación de confianza
  // -----------------------------------------------------------------------
  it("24. Hostile input throwing exceptions is caught fail-closed as UNEXPECTED_VERIFICATION_ERROR without casts", () => {
    const hostileOptions: VerifyAuditPipelineOptions = {
      document: createSampleDocument(),
      envelope: {},
      get manifestDocument(): string {
        throw new Error("Hostile getter exception");
      },
    };

    const result = verifyTechnicalAuditPipeline(hostileOptions);

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
      expect(result.diagnosticCode).toBe("UNEXPECTED_VERIFICATION_ERROR");
      expect(result.reason).toContain("Hostile getter exception");
    }
  });

  // -----------------------------------------------------------------------
  // 25. Preservación de protocolo LEGACY v1.1
  // -----------------------------------------------------------------------
  it("25. Legacy buholex-audit-sig-v1.1 envelopes remain fully verifiable", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    expect(envelope.schemaVersion).toBe("buholex-audit-sig-v1.1");
    expect(envelope.algorithm).toBe("Ed25519");
    expect(envelope.digestAlgorithm).toBe("SHA-256");

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
    });

    expect(result.outcome).toBe("CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED");
    expect(result.cryptographicValidity).toBe("VALID");
  });

  // -----------------------------------------------------------------------
  // 26. No alteración de campos purpose ni executionAuthority
  // -----------------------------------------------------------------------
  it("26. Purpose and executionAuthority remain strictly immutable and non-authorizing", () => {
    expect(AUDIT_SIGNATURE_PURPOSE).toBe("TECHNICAL_AUDIT_REPORT_SIGNATURE");
    expect(AUDIT_EXECUTION_AUTHORITY).toBe("NONE_AUDIT_ONLY");

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const validEnvelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    expect(validEnvelope.purpose).toBe("TECHNICAL_AUDIT_REPORT_SIGNATURE");
    expect(validEnvelope.executionAuthority).toBe("NONE_AUDIT_ONLY");
  });

  // -----------------------------------------------------------------------
  // 27. Coherencia exhaustiva de outcome, cryptographicValidity y provenanceEvidence
  // -----------------------------------------------------------------------
  it("27. Exhaustive consistency of outcome, cryptographicValidity, and provenanceEvidence", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    // 1. Valid Mode A
    const resA = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
    });
    expect(resA.outcome).toBe("CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED");
    expect(resA.cryptographicValidity).toBe("VALID");
    expect(resA.provenanceEvidence).toBe("NOT_PROVIDED");

    // 2. Invalid signature
    const resBadSig = verifyTechnicalAuditPipeline({
      document,
      envelope: { ...envelope, signatureHex: "00".repeat(64) },
      publicKey: keyPair.publicKeyPem,
    });
    expect(resBadSig.outcome).toBe("VERIFICATION_FAILED");
    expect(resBadSig.cryptographicValidity).toBe("INVALID");
  });

  // -----------------------------------------------------------------------
  // 28. Verificación diferenciada contra clave del llamador vs clave institucional
  // -----------------------------------------------------------------------
  it("28. Differentiated cryptographic basis: CALLER_SUPPLIED_KEY vs AUTHENTICATED_IDENTITY_KEY", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    // Mode A (Caller Key)
    const resultCaller = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
    });
    if (resultCaller.outcome === "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED") {
      expect(resultCaller.cryptographicBasis).toBe("CALLER_SUPPLIED_KEY");
    }

    // Mode B (Authenticated Identity Key)
    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const resultInstitutional = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });
    if (resultInstitutional.outcome === "INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN") {
      expect(resultInstitutional.cryptographicBasis).toBe("AUTHENTICATED_IDENTITY_KEY");
    }
  });

  // -----------------------------------------------------------------------
  // 29. Ausencia de mutaciones sobre entradas y protección de resultados
  // -----------------------------------------------------------------------
  it("29. Inputs are not mutated and returned results are frozen", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const originalDocJson = JSON.stringify(document);

    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });
    const originalEnvJson = JSON.stringify(envelope);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
    });

    expect(JSON.stringify(document)).toBe(originalDocJson);
    expect(JSON.stringify(envelope)).toBe(originalEnvJson);
    expect(Object.isFrozen(result)).toBe(true);
  });

  // -----------------------------------------------------------------------
  // 30. Inexistencia de autoridad operativa conferida por el pipeline
  // -----------------------------------------------------------------------
  it("30. Pipeline result confers zero operational authority (NONE_AUDIT_ONLY invariant)", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");

    // 1. Protocol invariants
    expect(AUDIT_SIGNATURE_PURPOSE).toBe("TECHNICAL_AUDIT_REPORT_SIGNATURE");
    expect(AUDIT_EXECUTION_AUTHORITY).toBe("NONE_AUDIT_ONLY");

    // 2. Verified envelope binding
    expect(envelope.purpose).toBe("TECHNICAL_AUDIT_REPORT_SIGNATURE");
    expect(envelope.executionAuthority).toBe("NONE_AUDIT_ONLY");

    // 3. Immutability & absence of executable functions on result Value Object
    expect(Object.isFrozen(result)).toBe(true);
    for (const val of Object.values(result)) {
      expect(typeof val).not.toBe("function");
    }

    // 4. Zero operational credentials or handles
    expect("execute" in result).toBe(false);
    expect("grant" in result).toBe(false);
    expect("token" in result).toBe(false);
  });

  // -----------------------------------------------------------------------
  // 31–34. Strict manifestOptions validation (Correction A)
  // -----------------------------------------------------------------------
  it("31. Null manifestOptions fails closed with INVALID_MANIFEST_OPTIONS", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: null,
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.diagnosticCode).toBe("INVALID_MANIFEST_OPTIONS");
      expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
    }
  });

  it("32. manifestOptions with unexpected property fails closed with INVALID_MANIFEST_OPTIONS", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const optionsWithUnexpectedProperty = {
      now: "2025-01-01T00:00:00.000Z",
      injectedMaliciousProperty: "escalate",
    };

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: optionsWithUnexpectedProperty,
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.diagnosticCode).toBe("INVALID_MANIFEST_OPTIONS");
      expect(result.reason).toContain("Unexpected property 'injectedMaliciousProperty'");
    }
  });

  it("33. manifestOptions with invalid date string fails closed with INVALID_MANIFEST_OPTIONS", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        now: "not-a-valid-date",
      },
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.diagnosticCode).toBe("INVALID_MANIFEST_OPTIONS");
      expect(result.reason).toContain("not a valid strict ISO 8601 calendar date-time with offset");
    }
  });

  it("34. manifestOptions with negative sequence number fails closed with INVALID_MANIFEST_OPTIONS", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        baselineSequenceNumber: -5,
      },
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.diagnosticCode).toBe("INVALID_MANIFEST_OPTIONS");
      expect(result.reason).toContain("baselineSequenceNumber must be a non-negative integer");
    }
  });

  it("35. Valid manifestOptions with Date object is successfully processed", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        now: new Date("2025-01-01T00:00:00.000Z"),
        allowExpired: false,
      },
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    expect(result.cryptographicValidity).toBe("VALID");
    expect(result.institutionalProvenance).toBe("AUTHENTICATED");
  });

  // =======================================================================
  // SIG-03-A10.12.7-U3-A2-R4: TEMPORAL OPTIONS & FRESHNESS TRUST HARDENING
  // Scenarios 01 to 15 (Section VI)
  // =======================================================================

  // 36. Scenario 1: Valid ISO date string
  it("36. (R4-01) Valid ISO date string with offset is accepted and verifies successfully", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        now: "2025-06-01T12:00:00.000Z",
      },
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    expect(result.cryptographicValidity).toBe("VALID");
    expect(result.institutionalProvenance).toBe("AUTHENTICATED");
    expect(result.temporalEvidenceLevel).toBe("DECLARED_TIME_ONLY");
  });

  // 37. Scenario 2: Partial or ambiguous date strings fail closed
  it("37. (R4-02) Partial or ambiguous date strings fail closed with INVALID_MANIFEST_OPTIONS", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const invalidDateStrings = [
      "2025-06",
      "2025-06-01",
      "2025-06-01T12:00",
      "2025-06-01T12:00:00",
    ];

    for (const partialDate of invalidDateStrings) {
      const result = verifyTechnicalAuditPipeline({
        document,
        envelope,
        manifestDocument: manifest,
        manifestOptions: {
          now: partialDate,
        },
      });

      expect(result.outcome).toBe("VERIFICATION_FAILED");
      if (result.outcome === "VERIFICATION_FAILED") {
        expect(result.diagnosticCode).toBe("INVALID_MANIFEST_OPTIONS");
        expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
        expect(result.reason).toContain("not a valid strict ISO 8601 calendar date-time with offset");
      }
    }
  });

  // 38. Scenario 3: Impossible calendar dates fail closed
  it("38. (R4-03) Impossible calendar dates fail closed with INVALID_MANIFEST_OPTIONS", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const impossibleDates = [
      "2024-02-31T00:00:00.000Z",
      "2023-02-29T00:00:00.000Z",
      "2025-04-31T12:00:00.000Z",
      "2025-13-01T00:00:00.000Z",
      "2025-00-10T00:00:00.000Z",
      "2025-01-32T00:00:00.000Z",
    ];

    for (const impossibleDate of impossibleDates) {
      const result = verifyTechnicalAuditPipeline({
        document,
        envelope,
        manifestDocument: manifest,
        manifestOptions: {
          now: impossibleDate,
        },
      });

      expect(result.outcome).toBe("VERIFICATION_FAILED");
      if (result.outcome === "VERIFICATION_FAILED") {
        expect(result.diagnosticCode).toBe("INVALID_MANIFEST_OPTIONS");
        expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
        expect(result.reason).toContain("not a valid strict ISO 8601 calendar date-time with offset");
      }
    }
  });

  // 39. Scenario 4: Invalid Date object fails closed
  it("39. (R4-04) Invalid Date object fails closed with INVALID_MANIFEST_OPTIONS", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        now: new Date("not-a-valid-date"),
      },
    });

    expect(result.outcome).toBe("VERIFICATION_FAILED");
    if (result.outcome === "VERIFICATION_FAILED") {
      expect(result.diagnosticCode).toBe("INVALID_MANIFEST_OPTIONS");
      expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
      expect(result.reason).toContain("Date is invalid (NaN)");
    }
  });

  // 40. Scenario 5 & 6: Caller Date defensive copying & mutation immunity
  it("40. (R4-05 & R4-06) Caller Date is defensively copied and external mutation has zero effect", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const callerDate = new Date("2025-06-01T12:00:00.000Z");
    const initialTime = callerDate.getTime();

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        now: callerDate,
      },
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");

    // Mutate caller Date after passing it
    callerDate.setTime(0);
    expect(callerDate.getTime()).toBe(0);
    expect(callerDate.getTime()).not.toBe(initialTime);

    // Verify previously returned result Value Object is completely immutable and unaltered
    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    expect(Object.isFrozen(result)).toBe(true);
  });

  // 41. Scenario 7: now option omitted or undefined uses default system time
  it("41. (R4-07) now option omitted or undefined uses default system time and succeeds", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        now: undefined,
      },
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    expect(result.temporalEvidenceLevel).toBe("DECLARED_TIME_ONLY");
  });

  // 42. Scenario 8: Valid sequence baseline
  it("42. (R4-08) Valid sequence baseline is accepted when manifest sequence meets or exceeds baseline", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity], { sequenceNumber: 100 });

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        baselineSequenceNumber: 50,
      },
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    if (result.outcome === "INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN") {
      expect(result.provenanceRecord.sequenceNumber).toBe(100);
    }
  });

  // 43. Scenario 9: Invalid baselineSequenceNumber fails closed
  it("43. (R4-09) Invalid baselineSequenceNumber (negative or floating point) fails closed", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const invalidBaselines = [-5, 10.5, NaN, Infinity];

    for (const badSeq of invalidBaselines) {
      const result = verifyTechnicalAuditPipeline({
        document,
        envelope,
        manifestDocument: manifest,
        manifestOptions: {
          baselineSequenceNumber: badSeq,
        },
      });

      expect(result.outcome).toBe("VERIFICATION_FAILED");
      if (result.outcome === "VERIFICATION_FAILED") {
        expect(result.diagnosticCode).toBe("INVALID_MANIFEST_OPTIONS");
        expect(result.cryptographicValidity).toBe("NOT_EVALUATED");
        expect(result.reason).toContain("baselineSequenceNumber must be a non-negative integer");
      }
    }
  });

  // 44. Scenario 10: Caller baseline does not confer independent time evidence
  it("44. (R4-10) Caller baseline does not confer independent time evidence (strictly DECLARED_TIME_ONLY)", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity], { sequenceNumber: 200 });

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        now: "2025-06-01T12:00:00.000Z",
        baselineSequenceNumber: 100,
      },
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    expect(result.temporalEvidenceLevel).toBe("DECLARED_TIME_ONLY");
    expect(result.temporalEvidenceLevel).not.toBe("INDEPENDENT_TIME_EVIDENCE");
  });

  // 45. Scenario 11: requireFreshnessProof: true fails closed with FRESHNESS_REQUIRED_BUT_UNPROVEN in local offline mode
  it("45. (R4-11) requireFreshnessProof: true fails closed with FRESHNESS_REQUIRED_BUT_UNPROVEN in local offline mode", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    // Path 1: Without caller key (fails closed because public key cannot be resolved from unauthenticated manifest)
    const resultWithoutKey = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        requireFreshnessProof: true,
      },
    });

    expect(resultWithoutKey.outcome).toBe("VERIFICATION_FAILED");
    if (resultWithoutKey.outcome === "VERIFICATION_FAILED") {
      expect(resultWithoutKey.cryptographicValidity).toBe("NOT_EVALUATED");
      expect(resultWithoutKey.diagnosticCode).toBe(
        "PUBLIC_KEY_UNRESOLVABLE_WITHOUT_AUTHENTICATED_MANIFEST"
      );
      expect(resultWithoutKey.reason).toContain("FRESHNESS_REQUIRED_BUT_UNPROVEN");
    }

    // Path 2: With caller key (cryptographically valid but institutional provenance unverified due to FRESHNESS_REQUIRED_BUT_UNPROVEN)
    const resultWithKey = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
      manifestDocument: manifest,
      manifestOptions: {
        requireFreshnessProof: true,
      },
    });

    expect(resultWithKey.outcome).toBe("CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED");
    if (resultWithKey.outcome === "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED") {
      expect(resultWithKey.cryptographicValidity).toBe("VALID");
      expect(resultWithKey.diagnosticCode).toBe("FRESHNESS_REQUIRED_BUT_UNPROVEN");
      expect(resultWithKey.provenanceEvidence).toBe("AUTHENTICATION_FAILED");
    }
  });

  // 46. Scenario 12: requireFreshnessProof: false succeeds without demanding active proof
  it("46. (R4-12) requireFreshnessProof: false succeeds without demanding active proof", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        requireFreshnessProof: false,
      },
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    expect(result.institutionalProvenance).toBe("AUTHENTICATED");
  });

  // 47. Scenario 13: allowExpired: true on expired manifest returns INSTITUTIONALLY_AUTHENTICATED_HISTORICAL_ONLY
  it("47. (R4-13 & R6-01) allowExpired: true on expired manifest returns INSTITUTIONALLY_AUTHENTICATED_HISTORICAL_ONLY with STALE freshness", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const expiredManifest = createTestManifest([identity], {
      issuedAtUtc: "2020-01-01T00:00:00.000Z",
      expiresAtUtc: "2021-01-01T00:00:00.000Z",
    });

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: expiredManifest,
      manifestOptions: {
        now: "2025-01-01T00:00:00.000Z",
        allowExpired: true,
      },
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_HISTORICAL_ONLY");
    expect(result.outcome).not.toBe("INSTITUTIONALLY_AUTHENTICATED_AND_VALID");
    if (result.outcome === "INSTITUTIONALLY_AUTHENTICATED_HISTORICAL_ONLY") {
      expect(result.provenanceEvidence).toBe("AUTHENTICATED_HISTORICAL_ONLY");
      expect(result.provenanceRecord.freshnessStatus).toBe("STALE");
      expect(result.cryptographicValidity).toBe("VALID");
      expect(result.institutionalProvenance).toBe("AUTHENTICATED");
      expect(result.temporalEvidenceLevel).toBe("DECLARED_TIME_ONLY");
    }
  });

  // 48. Scenario 14: allowExpired: false on expired manifest fails with EXPIRED_MANIFEST
  it("48. (R4-14) allowExpired: false on expired manifest fails with EXPIRED_MANIFEST", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const expiredManifest = createTestManifest([identity], {
      issuedAtUtc: "2020-01-01T00:00:00.000Z",
      expiresAtUtc: "2021-01-01T00:00:00.000Z",
    });

    // Path 1: Without caller key
    const resultWithoutKey = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: expiredManifest,
      manifestOptions: {
        now: "2025-01-01T00:00:00.000Z",
        allowExpired: false,
      },
    });

    expect(resultWithoutKey.outcome).toBe("VERIFICATION_FAILED");
    if (resultWithoutKey.outcome === "VERIFICATION_FAILED") {
      expect(resultWithoutKey.cryptographicValidity).toBe("NOT_EVALUATED");
      expect(resultWithoutKey.diagnosticCode).toBe(
        "PUBLIC_KEY_UNRESOLVABLE_WITHOUT_AUTHENTICATED_MANIFEST"
      );
      expect(resultWithoutKey.reason).toContain("EXPIRED_MANIFEST");
    }

    // Path 2: With caller key
    const resultWithKey = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
      manifestDocument: expiredManifest,
      manifestOptions: {
        now: "2025-01-01T00:00:00.000Z",
        allowExpired: false,
      },
    });

    expect(resultWithKey.outcome).toBe("CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED");
    if (resultWithKey.outcome === "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED") {
      expect(resultWithKey.cryptographicValidity).toBe("VALID");
      expect(resultWithKey.diagnosticCode).toBe("EXPIRED_MANIFEST");
      expect(resultWithKey.provenanceEvidence).toBe("AUTHENTICATION_FAILED");
    }
  });

  // 49. Scenario 15: Empty production catalog rejects any combination of temporal options without mocks
  it("49. (R4-15) Empty production catalog rejects any combination of temporal options without mocks", () => {
    // Ensure NO mocks are active on resolveInstitutionalRootAnchor
    vi.restoreAllMocks();

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const temporalOptionsCombinations = [
      { now: "2025-01-01T00:00:00.000Z" },
      { now: new Date("2025-01-01T00:00:00.000Z"), allowExpired: true },
      { baselineSequenceNumber: 0, requireFreshnessProof: false },
      { now: "2025-06-01T12:00:00.000Z", baselineSequenceNumber: 50, allowExpired: false },
    ];

    for (const opts of temporalOptionsCombinations) {
      // Without caller key
      const resultWithoutKey = verifyTechnicalAuditPipeline({
        document,
        envelope,
        manifestDocument: manifest,
        manifestOptions: opts,
      });

      expect(resultWithoutKey.outcome).toBe("VERIFICATION_FAILED");
      if (resultWithoutKey.outcome === "VERIFICATION_FAILED") {
        expect(resultWithoutKey.diagnosticCode).toBe(
          "PUBLIC_KEY_UNRESOLVABLE_WITHOUT_AUTHENTICATED_MANIFEST"
        );
        expect(resultWithoutKey.cryptographicValidity).toBe("NOT_EVALUATED");
        expect(resultWithoutKey.reason).toContain("UNKNOWN_ROOT_ANCHOR");
      }

      // With caller key
      const resultWithKey = verifyTechnicalAuditPipeline({
        document,
        envelope,
        publicKey: keyPair.publicKeyPem,
        manifestDocument: manifest,
        manifestOptions: opts,
      });

      expect(resultWithKey.outcome).toBe("CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED");
      if (resultWithKey.outcome === "CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED") {
        expect(resultWithKey.cryptographicValidity).toBe("VALID");
        expect(resultWithKey.diagnosticCode).toBe("UNKNOWN_ROOT_ANCHOR");
        expect(resultWithKey.provenanceEvidence).toBe("AUTHENTICATION_FAILED");
      }
    }
  });

  // =======================================================================
  // SIG-03-A10.12.7-U3-A2-R6: HISTORICAL PROVENANCE VS CURRENT TRUST BOUNDARY
  // Tests 50 to 55 (Section VIII)
  // =======================================================================

  // 50. Non-stale provenance with unknown freshness (no baseline supplied)
  it("50. (R6-03 & R6-04 & R6-06) Non-stale manifest without baseline produces FRESHNESS_UNKNOWN and DECLARED_TIME_ONLY under default host time", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    if (result.outcome === "INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN") {
      expect(result.provenanceRecord.freshnessStatus).toBe("FRESHNESS_UNKNOWN");
      expect(result.provenanceEvidence).toBe("AUTHENTICATED_FRESHNESS_UNPROVEN");
      expect(result.temporalEvidenceLevel).toBe("DECLARED_TIME_ONLY");
      expect(result.temporalEvidenceLevel).not.toBe("INDEPENDENT_TIME_EVIDENCE");
    }
  });

  // 51. Caller baseline does not confer independent anti-rollback certification
  it("51. (R6-07 & R8-02) Caller baseline yields ROLLBACK_NOT_DETECTED_AGAINST_BASELINE and INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN without certified anti-rollback claim", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity], { sequenceNumber: 150 });

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        baselineSequenceNumber: 100,
      },
    });

    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    if (result.outcome === "INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN") {
      expect(result.provenanceRecord.freshnessStatus).toBe(
        "ROLLBACK_NOT_DETECTED_AGAINST_BASELINE"
      );
      expect(result.provenanceEvidence).toBe("AUTHENTICATED_FRESHNESS_UNPROVEN");
      expect(result.provenanceRecord.freshnessStatus).not.toBe("FRESH");
      expect(result.temporalEvidenceLevel).toBe("DECLARED_TIME_ONLY");
    }
  });

  // 52. Consumer safety guard rejecting historical-only outcomes
  it("52. (R6-08) Consumer requiring current institutional authorization rejects historical-only outcome", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const expiredManifest = createTestManifest([identity], {
      issuedAtUtc: "2020-01-01T00:00:00.000Z",
      expiresAtUtc: "2021-01-01T00:00:00.000Z",
    });

    const historicalResult = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: expiredManifest,
      manifestOptions: {
        now: "2025-01-01T00:00:00.000Z",
        allowExpired: true,
      },
    });

    // Guard function simulating a relying party requiring current authorization
    function requireCurrentInstitutionalAuthorization(
      verification: TechnicalAuditIntegratedVerificationResult
    ): boolean {
      return verification.outcome === "INSTITUTIONALLY_AUTHENTICATED_AND_VALID";
    }

    expect(historicalResult.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_HISTORICAL_ONLY");
    expect(requireCurrentInstitutionalAuthorization(historicalResult)).toBe(false);

    // Also verify strict consumer rejects unproven freshness (FRESHNESS_UNKNOWN and baseline-relative)
    const activeManifest = createTestManifest([identity]);
    const unprovenResult = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: activeManifest,
    });
    expect(unprovenResult.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    expect(requireCurrentInstitutionalAuthorization(unprovenResult)).toBe(false);

    const baselineResult = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: activeManifest,
      manifestOptions: {
        baselineSequenceNumber: 10,
      },
    });
    expect(baselineResult.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    expect(requireCurrentInstitutionalAuthorization(baselineResult)).toBe(false);
  });

  // 53. COMPROMISED key in STALE manifest remains rejected fail-closed
  it("53. (R6-09) COMPROMISED identity in STALE manifest with allowExpired=true is still rejected with KEY_COMPROMISED", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "COMPROMISED",
    });
    const expiredManifest = createTestManifest([identity], {
      issuedAtUtc: "2020-01-01T00:00:00.000Z",
      expiresAtUtc: "2021-01-01T00:00:00.000Z",
    });

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: expiredManifest,
      manifestOptions: {
        now: "2025-01-01T00:00:00.000Z",
        allowExpired: true,
      },
    });

    expect(result.outcome).toBe("INSTITUTIONAL_VERIFICATION_REJECTED");
    if (result.outcome === "INSTITUTIONAL_VERIFICATION_REJECTED") {
      expect(result.diagnosticCode).toBe("KEY_COMPROMISED");
      expect(result.provenanceEvidence).toBe("AUTHENTICATED_BUT_POLICY_REJECTED");
    }
  });

  // 54. Strengthened Date defensive copy: Live mutation during execution
  it("54. (R6-11) Live mutation of caller Date during pipeline execution does not affect isolated internal evaluation", () => {
    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const identity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([identity]);

    const callerDate = new Date("2025-06-01T12:00:00.000Z");
    const initialTime = callerDate.getTime();
    let observedNowInManifestVerifier: unknown = undefined;

    // Spy on verifyManifestCryptographicProof to observe the options passed and mutate callerDate DURING execution
    const originalVerifyProof = manifestVerifier.verifyManifestCryptographicProof;
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    vi.spyOn(manifestVerifier, "verifyManifestCryptographicProof").mockImplementation((doc, rootAnchor, opts) => {
      observedNowInManifestVerifier = opts?.now;
      // Adversarially mutate callerDate while pipeline execution is in flight!
      callerDate.setTime(0);
      return originalVerifyProof(doc, rootAnchor, opts);
    });

    const result = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: manifest,
      manifestOptions: {
        now: callerDate,
      },
    });

    // 1. Caller's Date object was mutated in flight to timestamp 0 (1970)
    expect(callerDate.getTime()).toBe(0);

    // 2. The options received by U2 did NOT reuse callerDate reference
    expect(observedNowInManifestVerifier).not.toBe(callerDate);
    expect(observedNowInManifestVerifier instanceof Date).toBe(true);
    if (observedNowInManifestVerifier instanceof Date) {
      expect(observedNowInManifestVerifier.getTime()).toBe(initialTime);
    }

    // 3. The pipeline completed successfully against 2025, not failing with 1970
    expect(result.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    if (result.outcome === "INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN") {
      expect(result.provenanceRecord.verifiedAtUtc).toBe(
        new Date(initialTime).toISOString()
      );
    }
  });

  // 55. Exhaustive discriminant validation across outcomes
  it("55. (R6-12 & R8-15) Exhaustive discriminant validation across distinct outcomes", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const activeIdentity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const currentManifest = createTestManifest([activeIdentity]);
    const expiredManifest = createTestManifest([activeIdentity], {
      issuedAtUtc: "2020-01-01T00:00:00.000Z",
      expiresAtUtc: "2021-01-01T00:00:00.000Z",
    });

    // 1. VERIFICATION_FAILED
    const r1 = verifyTechnicalAuditPipeline({
      document,
      envelope: { ...envelope, signatureHex: "11".repeat(64) },
      publicKey: keyPair.publicKeyPem,
    });
    expect(r1.outcome).toBe("VERIFICATION_FAILED");
    expect(r1.cryptographicValidity).toBe("INVALID");
    expect(r1.institutionalProvenance).toBe("NOT_EVALUATED");
    expect(r1.temporalEvidenceLevel).toBe("NOT_AVAILABLE");

    // 2. CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED
    const r2 = verifyTechnicalAuditPipeline({
      document,
      envelope,
      publicKey: keyPair.publicKeyPem,
    });
    expect(r2.outcome).toBe("CRYPTOGRAPHICALLY_VALID_PROVENANCE_UNVERIFIED");
    expect(r2.cryptographicValidity).toBe("VALID");
    expect(r2.institutionalProvenance).toBe("UNVERIFIED");
    expect(r2.cryptographicBasis).toBe("CALLER_SUPPLIED_KEY");

    // 3. INSTITUTIONAL_VERIFICATION_REJECTED
    const preparedIdentity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "PREPARED",
    });
    const preparedManifest = createTestManifest([preparedIdentity]);
    const r3 = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: preparedManifest,
    });
    expect(r3.outcome).toBe("INSTITUTIONAL_VERIFICATION_REJECTED");
    expect(r3.institutionalProvenance).toBe("AUTHENTICATED");
    expect(r3.provenanceEvidence).toBe("AUTHENTICATED_BUT_POLICY_REJECTED");

    // 4. INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN
    const r4 = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: currentManifest,
    });
    expect(r4.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
    expect(r4.institutionalProvenance).toBe("AUTHENTICATED");
    expect(r4.provenanceEvidence).toBe("AUTHENTICATED_FRESHNESS_UNPROVEN");
    if (r4.outcome === "INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN") {
      expect(r4.provenanceRecord.freshnessStatus).toBe("FRESHNESS_UNKNOWN");
    }

    // 5. INSTITUTIONALLY_AUTHENTICATED_HISTORICAL_ONLY
    const r5 = verifyTechnicalAuditPipeline({
      document,
      envelope,
      manifestDocument: expiredManifest,
      manifestOptions: {
        now: "2025-01-01T00:00:00.000Z",
        allowExpired: true,
      },
    });
    expect(r5.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_HISTORICAL_ONLY");
    expect(r5.institutionalProvenance).toBe("AUTHENTICATED");
    expect(r5.provenanceEvidence).toBe("AUTHENTICATED_HISTORICAL_ONLY");
    if (r5.outcome === "INSTITUTIONALLY_AUTHENTICATED_HISTORICAL_ONLY") {
      expect(r5.provenanceRecord.freshnessStatus).toBe("STALE");
    }

    // 6. Ordinary success is strictly unreachable with offline evidence
    expect(r1.outcome).not.toBe("INSTITUTIONALLY_AUTHENTICATED_AND_VALID");
    expect(r2.outcome).not.toBe("INSTITUTIONALLY_AUTHENTICATED_AND_VALID");
    expect(r3.outcome).not.toBe("INSTITUTIONALLY_AUTHENTICATED_AND_VALID");
    expect(r4.outcome).not.toBe("INSTITUTIONALLY_AUTHENTICATED_AND_VALID");
    expect(r5.outcome).not.toBe("INSTITUTIONALLY_AUTHENTICATED_AND_VALID");
  });

  // 56. (R8-16) Unproven freshness trust boundary: Ordinary current-trust success is unreachable offline
  it("56. (R8-16) Full matrix of caller-supplied temporal options cannot reach ordinary current-trust success in offline mode", () => {
    vi.spyOn(manifestVerifier, "resolveInstitutionalRootAnchor").mockImplementation(
      (issuerKeyId: string) =>
        issuerKeyId === syntheticRootAnchor.rootKeyId ? syntheticRootAnchor : null
    );

    const keyPair = generateTestKeyPair();
    const document = createSampleDocument();
    const envelope = signAuditReport({
      document,
      privateKey: keyPair.privateKeyPem,
      issuedAt: document.issuedAt,
    });

    const activeIdentity = createPublicIdentity({
      publicKeyPem: keyPair.publicKeyPem,
      state: "ACTIVE",
    });
    const manifest = createTestManifest([activeIdentity], { sequenceNumber: 200 });

    const temporalOptionVariations = [
      {},
      { now: "2025-06-01T12:00:00.000Z" },
      { now: new Date("2025-06-01T12:00:00.000Z") },
      { baselineSequenceNumber: 100 },
      { now: "2025-06-01T12:00:00.000Z", baselineSequenceNumber: 100 },
      { requireFreshnessProof: false },
      { now: "2025-06-01T12:00:00.000Z", requireFreshnessProof: false },
      { baselineSequenceNumber: 100, requireFreshnessProof: false },
      { now: "2025-06-01T12:00:00.000Z", baselineSequenceNumber: 100, requireFreshnessProof: false },
    ];

    for (const opts of temporalOptionVariations) {
      const res = verifyTechnicalAuditPipeline({
        document,
        envelope,
        manifestDocument: manifest,
        manifestOptions: opts,
      });

      // Under all offline configurations, result MUST be INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN
      expect(res.outcome).toBe("INSTITUTIONALLY_AUTHENTICATED_FRESHNESS_UNPROVEN");
      expect(res.outcome).not.toBe("INSTITUTIONALLY_AUTHENTICATED_AND_VALID");
      expect(res.temporalEvidenceLevel).toBe("DECLARED_TIME_ONLY");
      expect(res.temporalEvidenceLevel).not.toBe("INDEPENDENT_TIME_EVIDENCE");
    }
  });
});
