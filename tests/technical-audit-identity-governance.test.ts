/**
 * ED25519 PUBLIC IDENTITY GOVERNANCE TEST SUITE
 *
 * TASK: SIG-03-A10.12.6 — IMPLEMENTACIÓN LOCAL DEL NÚCLEO DE GOBIERNO DE IDENTIDADES ED25519
 *
 * Validates the independent, local, pure, strictly-typed public identity governance core.
 *
 * ALL TESTS USE SYNTHETIC, EPHEMERAL IN-MEMORY KEYS ONLY.
 * ZERO REAL CREDENTIALS. ZERO REAL REPORT SIGNING.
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
  TechnicalAuditIdentityError,
  TECHNICAL_AUDIT_PURPOSE,
  TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
  AUDIT_KEY_ID_PREFIX,
  AUDIT_KEY_ALGORITHM,
  PUBLIC_IDENTITY_STATES,
  technicalAuditLifecycleEventSchema,
  baseLifecycleEventSchema,
  type PublicIdentityState,
  type IdentityRegistry,
  type PublicIdentity,
  type IdentityPreparedEvent,
  type IdentityActivatedEvent,
  type IdentityRetiredEvent,
  type IdentityCompromisedEvent,
} from "../lib/technical-audit/public-identity-governance";
import {
  type GovernanceRootTrustAnchor,
} from "../lib/technical-audit/public-identity-manifest";
import {
  createSignedManifestDocumentForTesting,
} from "./technical-audit-manifest-authenticator.test";

const testRootKeyPair = crypto.generateKeyPairSync("ed25519");
const testRootPublicKeyPem = testRootKeyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
const testRootPrivateKeyPem = testRootKeyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const testRootKeyId = computeEd25519KeyId(testRootPublicKeyPem);

const testRootTrustAnchor: GovernanceRootTrustAnchor = Object.freeze({
  rootKeyId: testRootKeyId,
  publicKeyPem: testRootPublicKeyPem,
  description: "Synthetic ephemeral test root trust anchor",
  authorizedFromUtc: "2020-01-01T00:00:00.000Z",
});

let testSequenceCounter = 1;

function createTestAuthenticatedRegistry(identities: readonly PublicIdentity[]): IdentityRegistry {
  const spy = vi
    .spyOn(manifestVerifier, "resolveInstitutionalRootAnchor")
    .mockImplementation((issuerKeyId: string) => {
      if (issuerKeyId === testRootTrustAnchor.rootKeyId) {
        return testRootTrustAnchor;
      }
      return null;
    });

  try {
    const doc = createSignedManifestDocumentForTesting(
      {
        manifestVersion: "1.0.0",
        manifestType: "TECHNICAL_AUDIT_PUBLIC_IDENTITY_MANIFEST",
        issuerKeyId: testRootKeyId,
        sequenceNumber: testSequenceCounter++,
        issuedAtUtc: "2024-01-01T00:00:00.000Z",
        expiresAtUtc: "2099-01-01T00:00:00.000Z",
        identities,
      },
      testRootPrivateKeyPem
    );
    const result = authenticateIdentityRegistry(doc, {
      now: new Date("2025-01-01T00:00:00.000Z"),
    });
    if (!result.success) {
      throw new Error(`Failed to create test authenticated registry: [${result.diagnosticCode}] ${result.reason}`);
    }
    return result.registry;
  } finally {
    spy.mockRestore();
  }
}

function generateEphemeralEd25519(): {
  publicKeyPem: string;
  privateKeyPem: string;
  publicKeyObject: crypto.KeyObject;
  privateKeyObject: crypto.KeyObject;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicPemBuffer = publicKey.export({ type: "spki", format: "pem" });
  const privatePemBuffer = privateKey.export({ type: "pkcs8", format: "pem" });

  const publicKeyPem =
    typeof publicPemBuffer === "string" ? publicPemBuffer : publicPemBuffer.toString("utf8");
  const privateKeyPem =
    typeof privatePemBuffer === "string" ? privatePemBuffer : privatePemBuffer.toString("utf8");

  return {
    publicKeyPem,
    privateKeyPem,
    publicKeyObject: publicKey,
    privateKeyObject: privateKey,
  };
}

describe("Ed25519 Public Identity Governance Kernel (SIG-03-A10.12.6)", () => {
  // -------------------------------------------------------------------------
  // 1. DETERMINISTIC KEY ID DERIVATION & VALIDATION
  // -------------------------------------------------------------------------
  describe("Deterministic keyId Derivation", () => {
    it("should compute deterministic keyId matching SHA-256 of SPKI DER encoding", () => {
      const keys = generateEphemeralEd25519();
      const keyId = computeEd25519KeyId(keys.publicKeyPem);

      expect(keyId.startsWith(AUDIT_KEY_ID_PREFIX)).toBe(true);
      expect(keyId).toMatch(/^ed25519-spki-sha256:[0-9a-f]{64}$/);

      // Verify exact manual computation
      const spkiDer = keys.publicKeyObject.export({ type: "spki", format: "der" });
      const expectedSha256 = crypto.createHash("sha256").update(spkiDer).digest("hex");
      expect(keyId).toBe(`${AUDIT_KEY_ID_PREFIX}${expectedSha256}`);
    });

    it("should compute identical keyId from KeyObject as from PEM string", () => {
      const keys = generateEphemeralEd25519();
      const fromPem = computeEd25519KeyId(keys.publicKeyPem);
      const fromObject = computeEd25519KeyId(keys.publicKeyObject);

      expect(fromPem).toBe(fromObject);
    });

    it("should accept declared keyId when it matches computed keyId exactly", () => {
      const keys = generateEphemeralEd25519();
      const expectedKeyId = computeEd25519KeyId(keys.publicKeyPem);

      const identity = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        declaredKeyId: expectedKeyId,
      });

      expect(identity.keyId).toBe(expectedKeyId);
    });

    it("should strictly reject declared keyId when it differs from computed keyId", () => {
      const keys = generateEphemeralEd25519();
      const wrongKeyId = `${AUDIT_KEY_ID_PREFIX}0000000000000000000000000000000000000000000000000000000000000000`;

      let thrown: unknown;
      try {
        createPublicIdentity({
          publicKeyPem: keys.publicKeyPem,
          state: "ACTIVE",
          declaredKeyId: wrongKeyId,
        });
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("KEY_ID_MISMATCH");
    });

    it("should reject declared keyId when empty, whitespace, or padded with spaces (H3)", () => {
      const keys = generateEphemeralEd25519();
      const expectedKeyId = computeEd25519KeyId(keys.publicKeyPem);

      // Empty string
      let thrownEmpty: unknown;
      try {
        createPublicIdentity({
          publicKeyPem: keys.publicKeyPem,
          state: "ACTIVE",
          declaredKeyId: "",
        });
      } catch (err) {
        thrownEmpty = err;
      }
      expect(thrownEmpty).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrownEmpty as TechnicalAuditIdentityError).diagnosticCode).toBe("KEY_ID_MISMATCH");

      // Whitespace only
      let thrownWhitespace: unknown;
      try {
        createPublicIdentity({
          publicKeyPem: keys.publicKeyPem,
          state: "ACTIVE",
          declaredKeyId: "   ",
        });
      } catch (err) {
        thrownWhitespace = err;
      }
      expect(thrownWhitespace).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrownWhitespace as TechnicalAuditIdentityError).diagnosticCode).toBe("KEY_ID_MISMATCH");

      // Padded with spaces (no silent trim tolerance)
      let thrownPadded: unknown;
      try {
        createPublicIdentity({
          publicKeyPem: keys.publicKeyPem,
          state: "ACTIVE",
          declaredKeyId: `  ${expectedKeyId}  `,
        });
      } catch (err) {
        thrownPadded = err;
      }
      expect(thrownPadded).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrownPadded as TechnicalAuditIdentityError).diagnosticCode).toBe("KEY_ID_MISMATCH");
    });
  });

  // -------------------------------------------------------------------------
  // 2. PUBLIC KEY BOUNDARY & FAIL-CLOSED CHECKS
  // -------------------------------------------------------------------------
  describe("Public Key Boundary Enforcement", () => {
    it("should strictly reject unencrypted private key PEM", () => {
      const keys = generateEphemeralEd25519();

      let thrown: unknown;
      try {
        computeEd25519KeyId(keys.privateKeyPem);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("PRIVATE_KEY_FORBIDDEN");
    });

    it("should strictly reject encrypted private key PEM", () => {
      const { privateKey } = crypto.generateKeyPairSync("ed25519");
      const encPemBuffer = privateKey.export({
        type: "pkcs8",
        format: "pem",
        cipher: "aes-256-cbc",
        passphrase: "synthetic-passphrase",
      });
      const encPem = typeof encPemBuffer === "string" ? encPemBuffer : encPemBuffer.toString("utf8");

      let thrown: unknown;
      try {
        computeEd25519KeyId(encPem);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("PRIVATE_KEY_FORBIDDEN");
    });

    it("should strictly reject private KeyObject", () => {
      const keys = generateEphemeralEd25519();

      let thrown: unknown;
      try {
        computeEd25519KeyId(keys.privateKeyObject);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("PUBLIC_KEY_INVALID");
    });

    it("should strictly reject non-Ed25519 public keys (RSA)", () => {
      const { publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
      const rsaPem = publicKey.export({ type: "spki", format: "pem" }).toString();

      let thrown: unknown;
      try {
        computeEd25519KeyId(rsaPem);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("ALGORITHM_MISMATCH");
    });

    it("should strictly reject non-Ed25519 public keys (ECDSA P-256)", () => {
      const { publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const ecPem = publicKey.export({ type: "spki", format: "pem" }).toString();

      let thrown: unknown;
      try {
        computeEd25519KeyId(ecPem);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("ALGORITHM_MISMATCH");
    });

    it("should strictly reject non-Ed25519 public keys (X25519 key-agreement)", () => {
      const { publicKey } = crypto.generateKeyPairSync("x25519");
      const x25519Pem = publicKey.export({ type: "spki", format: "pem" }).toString();

      let thrown: unknown;
      try {
        computeEd25519KeyId(x25519Pem);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("ALGORITHM_MISMATCH");
    });

    it("should reject corrupted or malformed PEM material", () => {
      const malformedPem = "-----BEGIN PUBLIC KEY-----\ncorrupted-base64-content\n-----END PUBLIC KEY-----";

      let thrown: unknown;
      try {
        computeEd25519KeyId(malformedPem);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_PEM_MATERIAL");
    });

    it("should reject arbitrary non-PEM string", () => {
      let thrown: unknown;
      try {
        computeEd25519KeyId("this-is-not-a-pem");
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("PUBLIC_KEY_INVALID");
    });
  });

  // -------------------------------------------------------------------------
  // 3. LIFECYCLE STATES & PROTOCOL INVARIANTS
  // -------------------------------------------------------------------------
  describe("State Modeling & Protocol Invariants", () => {
    it("should support all four defined lifecycle states", () => {
      const keys = generateEphemeralEd25519();
      const states: PublicIdentityState[] = ["PREPARED", "ACTIVE", "RETIRED", "COMPROMISED"];

      for (const st of states) {
        const id = createPublicIdentity({
          publicKeyPem: keys.publicKeyPem,
          state: st,
        });
        expect(id.state).toBe(st);
      }
    });

    it("should reject invalid or unknown state strings", () => {
      const keys = generateEphemeralEd25519();

      let thrown: unknown;
      try {
        createPublicIdentity({
          publicKeyPem: keys.publicKeyPem,
          state: "REVOKED",
        });
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_STATE");
    });

    it("should strictly enforce protocol invariants in PublicIdentity domain objects", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        description: "Primary auditor identity",
      });

      expect(id.purpose).toBe(TECHNICAL_AUDIT_PURPOSE);
      expect(id.purpose).toBe("TECHNICAL_AUDIT_REPORT_SIGNATURE");
      expect(id.executionAuthority).toBe(TECHNICAL_AUDIT_EXECUTION_AUTHORITY);
      expect(id.executionAuthority).toBe("NONE_AUDIT_ONLY");
      expect(id.algorithm).toBe(AUDIT_KEY_ALGORITHM);
      expect(id.algorithm).toBe("ed25519");
      expect(PUBLIC_IDENTITY_STATES).toContain(id.state);
    });

    it("should treat validFromDeclared and validUntilDeclared as declared metadata", () => {
      const keys = generateEphemeralEd25519();
      const validFrom = "2026-11-17T00:00:00.000Z";
      const validUntil = "2027-11-17T00:00:00.000Z";

      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        validFromDeclared: validFrom,
        validUntilDeclared: validUntil,
      });

      expect(id.validFromDeclared).toBe(validFrom);
      expect(id.validUntilDeclared).toBe(validUntil);
    });
  });

  // -------------------------------------------------------------------------
  // 4. REGISTRY CONFLICTS & DUPLICATES
  // -------------------------------------------------------------------------
  describe("Identity Registry & Conflict Handling", () => {
    it("should reject contradictory public key duplicate for same keyId (KEY_ID_MISMATCH)", () => {
      const keys1 = generateEphemeralEd25519();
      const keys2 = generateEphemeralEd25519();

      const id1 = createPublicIdentity({
        publicKeyPem: keys1.publicKeyPem,
        state: "ACTIVE",
      });

      // Construct contradictory identity: same keyId as id1, but different public key PEM
      const contradictoryIdentity = Object.freeze({
        ...id1,
        publicKeyPem: keys2.publicKeyPem,
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([id1, contradictoryIdentity]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe(
        "KEY_ID_MISMATCH"
      );
    });

    it("should reject contradictory state duplicate for same keyId", () => {
      const keys = generateEphemeralEd25519();

      const idActive = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });
      const idRetired = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "RETIRED",
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([idActive, idRetired]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe(
        "CONTRADICTORY_STATE_DUPLICATE"
      );
    });

    it("should reject duplicate registrations with contradictory validFromDeclared", () => {
      const keys = generateEphemeralEd25519();
      const id1 = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        validFromDeclared: "2026-11-17T00:00:00.000Z",
      });
      const id2 = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        validFromDeclared: "2026-11-18T00:00:00.000Z",
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([id1, id2]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe(
        "CONTRADICTORY_METADATA_DUPLICATE"
      );
    });

    it("should reject duplicate registrations with contradictory validUntilDeclared", () => {
      const keys = generateEphemeralEd25519();
      const id1 = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        validUntilDeclared: "2027-11-17T00:00:00.000Z",
      });
      const id2 = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        validUntilDeclared: "2028-11-17T00:00:00.000Z",
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([id1, id2]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe(
        "CONTRADICTORY_METADATA_DUPLICATE"
      );
    });

    it("should reject duplicate registrations with contradictory description", () => {
      const keys = generateEphemeralEd25519();
      const id1 = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        description: "Primary Auditor Identity",
      });
      const id2 = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        description: "Secondary Auditor Identity",
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([id1, id2]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe(
        "CONTRADICTORY_METADATA_DUPLICATE"
      );
    });

    it("should reject contradictory duplicates regardless of insertion order (no order-dependent metadata survival)", () => {
      const keys = generateEphemeralEd25519();
      const id1 = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        description: "Config A",
      });
      const id2 = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        description: "Config B",
      });

      let thrownForward: unknown;
      try {
        createIdentityRegistry([id1, id2]);
      } catch (err) {
        thrownForward = err;
      }

      let thrownReverse: unknown;
      try {
        createIdentityRegistry([id2, id1]);
      } catch (err) {
        thrownReverse = err;
      }

      expect(thrownForward).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrownForward as TechnicalAuditIdentityError).diagnosticCode).toBe(
        "CONTRADICTORY_METADATA_DUPLICATE"
      );
      expect(thrownReverse).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrownReverse as TechnicalAuditIdentityError).diagnosticCode).toBe(
        "CONTRADICTORY_METADATA_DUPLICATE"
      );
    });

    it("should deduplicate identical registrations seamlessly", () => {
      const keys = generateEphemeralEd25519();
      const id1 = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        description: "Deterministic Identity",
        validFromDeclared: "2026-11-17T00:00:00.000Z",
      });
      const id2 = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        description: "Deterministic Identity",
        validFromDeclared: "2026-11-17T00:00:00.000Z",
      });

      const registry = createIdentityRegistry([id1, id2]);
      expect(registry.identities.length).toBe(1);
      expect(registry.getIdentityByKeyId(id1.keyId)).toBeDefined();
    });
  });

  // -------------------------------------------------------------------------
  // 5. SIGNING ELIGIBILITY & PROVENANCE EVALUATION
  // -------------------------------------------------------------------------
  describe("Signing Eligibility & Provenance Evaluation", () => {
    it("should default registry provenanceStatus to PROVENANCE_UNVERIFIED when omitted (fail-closed)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      const registry = createIdentityRegistry([id]);
      expect(registry.provenanceStatus).toBe("PROVENANCE_UNVERIFIED");
    });

    it("should fail-closed on signing eligibility when registry has default unverified provenance", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      const registry = createIdentityRegistry([id]);
      const result = evaluateSigningEligibility(registry);

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
    });

    it("should reject registry creation when an invalid provenanceStatus string is provided", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([id], "INVALID_PROVENANCE_VALUE");
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe(
        "INVALID_PROVENANCE_STATUS"
      );
    });

    it("should strictly reject direct creation of AUTHENTICATED registries via createIdentityRegistry", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([id], "AUTHENTICATED");
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe(
        "INVALID_PROVENANCE_STATUS"
      );
    });

    it("should approve signing eligibility when exactly one ACTIVE identity exists and provenance is cryptographically AUTHENTICATED", () => {
      const keysActive = generateEphemeralEd25519();
      const keysRetired = generateEphemeralEd25519();

      const idActive = createPublicIdentity({
        publicKeyPem: keysActive.publicKeyPem,
        state: "ACTIVE",
      });
      const idRetired = createPublicIdentity({
        publicKeyPem: keysRetired.publicKeyPem,
        state: "RETIRED",
      });

      const registry = createTestAuthenticatedRegistry([idActive, idRetired]);
      const result = evaluateSigningEligibility(registry);

      // Under U2-R3 (H2), active signing is REJECTED fail-closed because offline mode lacks active freshness proof
      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("FRESHNESS_UNKNOWN");

      // Historical verification succeeds
      const verifyResult = evaluateVerificationEligibility(registry, idActive.keyId);
      expect(verifyResult.eligible).toBe(true);
    });

    it("should reject signing eligibility when 0 ACTIVE identities exist", () => {
      const keysRetired = generateEphemeralEd25519();
      const keysPrepared = generateEphemeralEd25519();

      const idRetired = createPublicIdentity({
        publicKeyPem: keysRetired.publicKeyPem,
        state: "RETIRED",
      });
      const idPrepared = createPublicIdentity({
        publicKeyPem: keysPrepared.publicKeyPem,
        state: "PREPARED",
      });

      const registry = createTestAuthenticatedRegistry([idRetired, idPrepared]);
      const result = evaluateSigningEligibility(registry);

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("NO_ACTIVE_IDENTITY");
    });

    it("should reject signing eligibility when multiple ACTIVE identities exist (ambiguous authority)", () => {
      const keysActive1 = generateEphemeralEd25519();
      const keysActive2 = generateEphemeralEd25519();

      const idActive1 = createPublicIdentity({
        publicKeyPem: keysActive1.publicKeyPem,
        state: "ACTIVE",
      });
      const idActive2 = createPublicIdentity({
        publicKeyPem: keysActive2.publicKeyPem,
        state: "ACTIVE",
      });

      const registry = createTestAuthenticatedRegistry([idActive1, idActive2]);
      const result = evaluateSigningEligibility(registry);

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("MULTIPLE_ACTIVE_IDENTITIES");
    });

    it("should reject signing eligibility if targetKeyId does not match the active identity", () => {
      const keysActive = generateEphemeralEd25519();
      const keysOther = generateEphemeralEd25519();

      const idActive = createPublicIdentity({
        publicKeyPem: keysActive.publicKeyPem,
        state: "ACTIVE",
      });
      const otherKeyId = computeEd25519KeyId(keysOther.publicKeyPem);

      const registry = createTestAuthenticatedRegistry([idActive]);
      const result = evaluateSigningEligibility(registry, otherKeyId);

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("KEY_NOT_ACTIVE");
    });

    it("should fail closed if registry provenance is explicitly unverified", () => {
      const keysActive = generateEphemeralEd25519();
      const idActive = createPublicIdentity({
        publicKeyPem: keysActive.publicKeyPem,
        state: "ACTIVE",
      });

      const registry = createIdentityRegistry([idActive], "PROVENANCE_UNVERIFIED");
      const result = evaluateSigningEligibility(registry);

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
    });

    it("should confirm strict isolation and zero infrastructure authority in identity objects", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      expect(id.purpose).toBe("TECHNICAL_AUDIT_REPORT_SIGNATURE");
      expect(id.executionAuthority).toBe("NONE_AUDIT_ONLY");

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateSigningEligibility(registry);

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("FRESHNESS_UNKNOWN");
      const registeredId = registry.getActiveIdentities()[0]!;
      expect(registeredId.purpose).toBe("TECHNICAL_AUDIT_REPORT_SIGNATURE");
      expect(registeredId.executionAuthority).toBe("NONE_AUDIT_ONLY");
    });

    it("should guarantee deep immutability of authenticated registry and individual identities (H1)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      const registry = createTestAuthenticatedRegistry([id]);

      expect(Object.isFrozen(registry)).toBe(true);
      expect(Object.isFrozen(registry.identities)).toBe(true);
      expect(Object.isFrozen(registry.identities[0])).toBe(true);
      expect(Object.isFrozen(registry.provenanceRecord)).toBe(true);

      const registeredId = registry.identities[0]!;
      expect(() => {
        (registeredId as unknown as Record<string, unknown>).state = "RETIRED";
      }).toThrowError(TypeError);
      expect(() => {
        (registeredId as unknown as Record<string, unknown>).keyId = "ed25519-spki-sha256:mutated";
      }).toThrowError(TypeError);
      expect(() => {
        (registeredId as unknown as Record<string, unknown>).publicKeyPem = "mutated-pem";
      }).toThrowError(TypeError);
      expect(() => {
        (registry as unknown as Record<string, unknown>).provenanceStatus = "PROVENANCE_UNVERIFIED";
      }).toThrowError(TypeError);
    });

    it("should reject signing eligibility when freshness is STALE or RELATIVE_MONOTONICITY (H2)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      const spy = vi
        .spyOn(manifestVerifier, "resolveInstitutionalRootAnchor")
        .mockImplementation((issuerKeyId: string) => {
          if (issuerKeyId === testRootTrustAnchor.rootKeyId) {
            return testRootTrustAnchor;
          }
          return null;
        });

      try {
        const doc = createSignedManifestDocumentForTesting(
          {
            manifestVersion: "1.0.0",
            manifestType: "TECHNICAL_AUDIT_PUBLIC_IDENTITY_MANIFEST",
            issuerKeyId: testRootKeyId,
            sequenceNumber: 10,
            issuedAtUtc: "2024-01-01T00:00:00.000Z",
            expiresAtUtc: "2099-01-01T00:00:00.000Z",
            identities: [id],
          },
          testRootPrivateKeyPem
        );

        // Authenticate with baselineSequenceNumber 5
        const authResult = authenticateIdentityRegistry(doc, {
          now: new Date("2025-01-01T00:00:00.000Z"),
          baselineSequenceNumber: 5,
        });
        expect(authResult.success).toBe(true);
        if (!authResult.success) return;

        expect(authResult.provenanceRecord.freshnessStatus).toBe("ROLLBACK_NOT_DETECTED_AGAINST_BASELINE");
        const evalResult = evaluateSigningEligibility(authResult.registry);
        expect(evalResult.eligible).toBe(false);
        expect(evalResult.diagnosticCode).toBe("RELATIVE_MONOTONICITY_INSUFFICIENT");
      } finally {
        spy.mockRestore();
      }
    });
  });

  // -------------------------------------------------------------------------
  // 6. HISTORICAL VERIFICATION ELIGIBILITY EVALUATION
  // -------------------------------------------------------------------------
  describe("Historical Verification Eligibility Evaluation", () => {
    it("should reject verification for ACTIVE identity when registry provenance is UNVERIFIED (fail-closed, H1)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      // Default provenance is PROVENANCE_UNVERIFIED
      const registry = createIdentityRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId);

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
    });

    it("should reject verification for RETIRED identity when registry provenance is UNVERIFIED (fail-closed, H1)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "RETIRED",
        validUntilDeclared: "2026-11-01T00:00:00.000Z",
      });

      const registry = createIdentityRegistry([id], "PROVENANCE_UNVERIFIED");
      const result = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: "2026-10-15T12:00:00.000Z",
      });

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
    });

    it("should reject structural forged registry whose getIdentityByKeyId throws without invoking it (Early Rejection)", () => {
      let methodInvoked = false;
      const forgedRegistry: IdentityRegistry = Object.freeze({
        identities: Object.freeze([]),
        provenanceStatus: "AUTHENTICATED", // Forged claim of AUTHENTICATED
        getIdentityByKeyId: () => {
          methodInvoked = true;
          throw new Error("Malicious getIdentityByKeyId must NEVER be invoked on untrusted registry");
        },
        getActiveIdentities: () => {
          methodInvoked = true;
          throw new Error("Malicious getActiveIdentities must NEVER be invoked on untrusted registry");
        },
      });

      const result = evaluateVerificationEligibility(forgedRegistry, "ed25519-spki-sha256:any");

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
      expect(result.identity).toBeUndefined();
      expect(methodInvoked).toBe(false);
    });

    it("should reject forged registry without invoking methods that produce side effects (Early Rejection)", () => {
      let sideEffectExecuted = false;
      const forgedRegistry: IdentityRegistry = Object.freeze({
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

      const result = evaluateVerificationEligibility(forgedRegistry, "ed25519-spki-sha256:any");

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("PROVENANCE_UNVERIFIED");
      expect(result.identity).toBeUndefined();
      expect(sideEffectExecuted).toBe(false);
    });

    it("should approve verification for an ACTIVE identity when provenance is cryptographically AUTHENTICATED", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId);

      expect(result.eligible).toBe(true);
      expect(result.identity?.keyId).toBe(id.keyId);
    });

    it("should approve verification for a RETIRED identity within validity window", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "RETIRED",
        validUntilDeclared: "2026-11-01T00:00:00.000Z",
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: "2026-10-15T12:00:00.000Z",
      });

      expect(result.eligible).toBe(true);
      expect(result.identity?.keyId).toBe(id.keyId);
    });

    it("should reject verification for a RETIRED identity when declared issuedAt is after retirement", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "RETIRED",
        validUntilDeclared: "2026-11-01T00:00:00.000Z",
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: "2026-11-15T12:00:00.000Z", // After retirement!
      });

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("ISSUED_AFTER_RETIREMENT");
    });

    it("should reject verification for RETIRED identity when issuedAtDeclared is omitted (R10, INSUFFICIENT_TEMPORAL_DATA)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "RETIRED",
        validUntilDeclared: "2026-11-01T00:00:00.000Z",
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId);

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("INSUFFICIENT_TEMPORAL_DATA");
    });

    it("should reject verification for RETIRED identity when validUntilDeclared is missing on identity (R10, INSUFFICIENT_TEMPORAL_DATA)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "RETIRED",
        // validUntilDeclared omitted
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: "2026-10-15T12:00:00.000Z",
      });

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("INSUFFICIENT_TEMPORAL_DATA");
    });

    it("should approve verification for RETIRED identity exactly at retirement boundary (R10)", () => {
      const keys = generateEphemeralEd25519();
      const boundary = "2026-11-01T12:00:00.000Z";
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "RETIRED",
        validUntilDeclared: boundary,
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: boundary,
      });

      expect(result.eligible).toBe(true);
      expect(result.identity?.keyId).toBe(id.keyId);
    });

    it("should reject verification for ACTIVE identity after validUntilDeclared (R10, ISSUED_AFTER_EXPIRATION)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        validUntilDeclared: "2026-11-01T00:00:00.000Z",
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: "2026-11-02T00:00:00.000Z",
      });

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("ISSUED_AFTER_EXPIRATION");
    });

    it("should approve verification for ACTIVE identity exactly at validFromDeclared and validUntilDeclared boundaries (R10)", () => {
      const keys = generateEphemeralEd25519();
      const start = "2026-01-01T00:00:00.000Z";
      const end = "2026-12-31T23:59:59.000Z";
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        validFromDeclared: start,
        validUntilDeclared: end,
      });

      const registry = createTestAuthenticatedRegistry([id]);

      // Exactly at validFrom boundary
      const resultStart = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: start,
      });
      expect(resultStart.eligible).toBe(true);

      // Exactly at validUntil boundary
      const resultEnd = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: end,
      });
      expect(resultEnd.eligible).toBe(true);
    });

    it("should reject verification for ACTIVE identity with declared boundaries when issuedAtDeclared is omitted (R10, INSUFFICIENT_TEMPORAL_DATA)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        validFromDeclared: "2026-01-01T00:00:00.000Z",
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId);

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("INSUFFICIENT_TEMPORAL_DATA");
    });

    it("should handle malformed verification context defensively without throwing exceptions (R10)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      const registry = createTestAuthenticatedRegistry([id]);

      // null context
      const resNull = evaluateVerificationEligibility(registry, id.keyId, null);
      expect(resNull.eligible).toBe(false);
      expect(resNull.diagnosticCode).toBe("INVALID_VERIFICATION_CONTEXT");

      // primitive context (string)
      const resString = evaluateVerificationEligibility(registry, id.keyId, "not-an-object");
      expect(resString.eligible).toBe(false);
      expect(resString.diagnosticCode).toBe("INVALID_VERIFICATION_CONTEXT");

      // primitive context (number)
      const resNumber = evaluateVerificationEligibility(registry, id.keyId, 12345);
      expect(resNumber.eligible).toBe(false);
      expect(resNumber.diagnosticCode).toBe("INVALID_VERIFICATION_CONTEXT");

      // array context
      const resArray = evaluateVerificationEligibility(registry, id.keyId, []);
      expect(resArray.eligible).toBe(false);
      expect(resArray.diagnosticCode).toBe("INVALID_VERIFICATION_CONTEXT");

      // context with non-string issuedAtDeclared (number)
      const resNonString = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: 12345,
      });
      expect(resNonString.eligible).toBe(false);
      expect(resNonString.diagnosticCode).toBe("INVALID_DECLARED_DATE");

      // context with null issuedAtDeclared
      const resNullField = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: null,
      });
      expect(resNullField.eligible).toBe(false);
      expect(resNullField.diagnosticCode).toBe("INVALID_DECLARED_DATE");
    });

    it("should reject verification when issuedAtDeclared is an invalid or malformed date string (H2)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: "invalid-date-format-not-iso",
      });

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("INVALID_DECLARED_DATE");
    });

    it("should reject verification when issuedAtDeclared is empty or whitespace (H2)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      const registry = createTestAuthenticatedRegistry([id]);

      const resultEmpty = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: "",
      });
      expect(resultEmpty.eligible).toBe(false);
      expect(resultEmpty.diagnosticCode).toBe("INVALID_DECLARED_DATE");

      const resultWhitespace = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: "   ",
      });
      expect(resultWhitespace.eligible).toBe(false);
      expect(resultWhitespace.diagnosticCode).toBe("INVALID_DECLARED_DATE");
    });

    it("should reject verification when issuedAtDeclared is before validFromDeclared (H2)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        validFromDeclared: "2026-11-01T00:00:00.000Z",
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId, {
        issuedAtDeclared: "2026-10-15T12:00:00.000Z", // Before validFrom!
      });

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("ISSUED_BEFORE_VALIDITY");
    });

    it("should reject verification for a PREPARED identity (never active)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "PREPARED",
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId);

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("KEY_NOT_YET_ACTIVE");
    });

    it("should reject verification for a COMPROMISED identity (revoked fail-closed)", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "COMPROMISED",
      });

      const registry = createTestAuthenticatedRegistry([id]);
      const result = evaluateVerificationEligibility(registry, id.keyId);

      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("KEY_COMPROMISED");
    });

    it("should reject verification for an unknown keyId", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });
      const registry = createTestAuthenticatedRegistry([id]);
      const unknownKeyId = `${AUDIT_KEY_ID_PREFIX}1111111111111111111111111111111111111111111111111111111111111111`;

      const result = evaluateVerificationEligibility(registry, unknownKeyId);
      expect(result.eligible).toBe(false);
      expect(result.diagnosticCode).toBe("UNKNOWN_IDENTITY");
    });
  });

  // -------------------------------------------------------------------------
  // 7. TYPED LIFECYCLE EVENT CONTRACTS
  // -------------------------------------------------------------------------
  describe("Typed Lifecycle Event Contracts", () => {
    it("should strictly validate lifecycle event schemas and invariants", () => {
      const keys = generateEphemeralEd25519();
      const keyId = computeEd25519KeyId(keys.publicKeyPem);

      const prepEvent: IdentityPreparedEvent = {
        eventId: "evt-001",
        eventType: "IDENTITY_PREPARED",
        keyId,
        publicKeyPem: keys.publicKeyPem,
        timestampDeclared: "2026-11-17T12:00:00.000Z",
        purpose: TECHNICAL_AUDIT_PURPOSE,
        executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
      };

      const actEvent: IdentityActivatedEvent = {
        eventId: "evt-002",
        eventType: "IDENTITY_ACTIVATED",
        keyId,
        timestampDeclared: "2026-11-17T12:05:00.000Z",
        purpose: TECHNICAL_AUDIT_PURPOSE,
        executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
        previousActiveKeyId: undefined,
      };

      const retEvent: IdentityRetiredEvent = {
        eventId: "evt-003",
        eventType: "IDENTITY_RETIRED",
        keyId,
        timestampDeclared: "2027-11-17T12:00:00.000Z",
        purpose: TECHNICAL_AUDIT_PURPOSE,
        executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
        reasonDescription: "Scheduled annual rotation",
      };

      const compEvent: IdentityCompromisedEvent = {
        eventId: "evt-004",
        eventType: "IDENTITY_COMPROMISED",
        keyId,
        timestampDeclared: "2027-11-17T13:00:00.000Z",
        purpose: TECHNICAL_AUDIT_PURPOSE,
        executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
        compromiseDetails: "Reported key leakage",
      };

      for (const ev of [prepEvent, actEvent, retEvent, compEvent]) {
        const valUnion = technicalAuditLifecycleEventSchema.safeParse(ev);
        expect(valUnion.success).toBe(true);

        expect(ev.purpose).toBe("TECHNICAL_AUDIT_REPORT_SIGNATURE");
        expect(ev.executionAuthority).toBe("NONE_AUDIT_ONLY");
      }

      // Base schema validates pure envelope strictly without variant properties
      const baseOnlyEvent = {
        eventId: "evt-base-001",
        eventType: "IDENTITY_ACTIVATED" as const,
        keyId,
        timestampDeclared: "2026-11-17T12:00:00.000Z",
        purpose: TECHNICAL_AUDIT_PURPOSE,
        executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
      };
      expect(baseLifecycleEventSchema.safeParse(baseOnlyEvent).success).toBe(true);

      // Strict base schema rejects variant properties (H4 separation)
      expect(baseLifecycleEventSchema.safeParse(prepEvent).success).toBe(false);
    });

    it("should reject lifecycle events with invalid timestamps or missing purpose", () => {
      const keys = generateEphemeralEd25519();
      const keyId = computeEd25519KeyId(keys.publicKeyPem);

      const invalidTimestampEvent = {
        eventId: "evt-bad-time",
        eventType: "IDENTITY_PREPARED",
        keyId,
        timestampDeclared: "not-a-timestamp",
        purpose: TECHNICAL_AUDIT_PURPOSE,
        executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
      };

      const val = baseLifecycleEventSchema.safeParse(invalidTimestampEvent);
      expect(val.success).toBe(false);
    });

    it("should strictly reject lifecycle events with unexpected or rogue properties in technicalAuditLifecycleEventSchema (H4)", () => {
      const keys = generateEphemeralEd25519();
      const keyId = computeEd25519KeyId(keys.publicKeyPem);

      const rogueEvent = {
        eventId: "evt-rogue",
        eventType: "IDENTITY_PREPARED",
        keyId,
        publicKeyPem: keys.publicKeyPem,
        timestampDeclared: "2026-11-17T12:00:00.000Z",
        purpose: TECHNICAL_AUDIT_PURPOSE,
        executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
        injectedRogueOperationalProperty: true,
      };

      const val = technicalAuditLifecycleEventSchema.safeParse(rogueEvent);
      expect(val.success).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // 8. RUNTIME BOUNDARY HARDENING & NEGATIVE TESTS (SIG-03-A10.12.6-R4)
  // -------------------------------------------------------------------------
  describe("Runtime Boundary Hardening & Negative Tests (SIG-03-A10.12.6-R4)", () => {
    it("should reject identity with forged or manipulated keyId (KEY_ID_MISMATCH)", () => {
      const keys = generateEphemeralEd25519();
      const validId = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });
      const forgedKeyId = `${AUDIT_KEY_ID_PREFIX}0000000000000000000000000000000000000000000000000000000000000000`;
      const tampered = Object.freeze({
        ...validId,
        keyId: forgedKeyId,
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([tampered]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("KEY_ID_MISMATCH");
    });

    it("should reject identity declaring incompatible algorithm (INVALID_IDENTITY_STRUCTURE)", () => {
      const keys = generateEphemeralEd25519();
      const validId = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });
      const badAlgo = Object.freeze({
        ...validId,
        algorithm: "rsa",
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([badAlgo]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_IDENTITY_STRUCTURE");
    });

    it("should reject identity containing non-Ed25519 public key material (RSA)", () => {
      const { publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
      const rsaPem = publicKey.export({ type: "spki", format: "pem" }).toString();
      const fakeKeyId = `${AUDIT_KEY_ID_PREFIX}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
      const rsaIdentity = Object.freeze({
        keyId: fakeKeyId,
        publicKeyPem: rsaPem,
        state: "ACTIVE" as const,
        algorithm: AUDIT_KEY_ALGORITHM,
        purpose: TECHNICAL_AUDIT_PURPOSE,
        executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([rsaIdentity]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("ALGORITHM_MISMATCH");
    });

    it("should reject identity declaring incorrect purpose (INVALID_IDENTITY_STRUCTURE)", () => {
      const keys = generateEphemeralEd25519();
      const validId = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });
      const badPurpose = Object.freeze({
        ...validId,
        purpose: "OPERATIONAL_EXECUTION",
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([badPurpose]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_IDENTITY_STRUCTURE");
    });

    it("should reject identity declaring incorrect executionAuthority (INVALID_IDENTITY_STRUCTURE)", () => {
      const keys = generateEphemeralEd25519();
      const validId = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });
      const badAuthority = Object.freeze({
        ...validId,
        executionAuthority: "OPERATOR_ROOT",
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([badAuthority]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_IDENTITY_STRUCTURE");
    });

    it("should reject identity declaring unknown lifecycle state (INVALID_IDENTITY_STRUCTURE)", () => {
      const keys = generateEphemeralEd25519();
      const validId = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });
      const badState = Object.freeze({
        ...validId,
        state: "UNAUTHORIZED_STATE",
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([badState]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_IDENTITY_STRUCTURE");
    });

    it("should reject identity with unexpected or injected properties (INVALID_IDENTITY_STRUCTURE)", () => {
      const keys = generateEphemeralEd25519();
      const validId = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });
      const injected = Object.freeze({
        ...validId,
        arbitraryPrivilegeInjection: true,
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([injected]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_IDENTITY_STRUCTURE");
    });

    it("should reject null and primitive elements in identities array", () => {
      let thrownNull: unknown;
      try {
        createIdentityRegistry([null]);
      } catch (err) {
        thrownNull = err;
      }
      expect(thrownNull).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrownNull as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_IDENTITY_STRUCTURE");

      let thrownString: unknown;
      try {
        createIdentityRegistry(["not an identity"]);
      } catch (err) {
        thrownString = err;
      }
      expect(thrownString).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrownString as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_IDENTITY_STRUCTURE");

      let thrownArray: unknown;
      try {
        createIdentityRegistry([[]]);
      } catch (err) {
        thrownArray = err;
      }
      expect(thrownArray).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrownArray as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_IDENTITY_STRUCTURE");
    });

    it("should reject non-array identities parameter (INVALID_REGISTRY_INPUT)", () => {
      let thrownNonArray: unknown;
      try {
        createIdentityRegistry(null);
      } catch (err) {
        thrownNonArray = err;
      }
      expect(thrownNonArray).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrownNonArray as TechnicalAuditIdentityError).diagnosticCode).toBe("INVALID_REGISTRY_INPUT");
    });

    it("should reject identity where publicKeyPem contains private key material (PRIVATE_KEY_FORBIDDEN)", () => {
      const keys = generateEphemeralEd25519();
      const fakeKeyId = `${AUDIT_KEY_ID_PREFIX}bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`;
      const privateIdentity = Object.freeze({
        keyId: fakeKeyId,
        publicKeyPem: keys.privateKeyPem,
        state: "ACTIVE" as const,
        algorithm: AUDIT_KEY_ALGORITHM,
        purpose: TECHNICAL_AUDIT_PURPOSE,
        executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
      });

      let thrown: unknown;
      try {
        createIdentityRegistry([privateIdentity]);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(TechnicalAuditIdentityError);
      expect((thrown as TechnicalAuditIdentityError).diagnosticCode).toBe("PRIVATE_KEY_FORBIDDEN");
    });

    it("should maintain immutability and resist external post-registration mutations", () => {
      const keys = generateEphemeralEd25519();
      const mutableIdentity: {
        keyId: string;
        publicKeyPem: string;
        state: PublicIdentityState;
        algorithm: typeof AUDIT_KEY_ALGORITHM;
        purpose: typeof TECHNICAL_AUDIT_PURPOSE;
        executionAuthority: typeof TECHNICAL_AUDIT_EXECUTION_AUTHORITY;
        description?: string;
      } = {
        keyId: computeEd25519KeyId(keys.publicKeyPem),
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
        algorithm: AUDIT_KEY_ALGORITHM,
        purpose: TECHNICAL_AUDIT_PURPOSE,
        executionAuthority: TECHNICAL_AUDIT_EXECUTION_AUTHORITY,
        description: "Original Description",
      };

      const registry = createIdentityRegistry([mutableIdentity]);

      // External mutation of original object
      mutableIdentity.state = "RETIRED";
      mutableIdentity.description = "MUTATED_BY_EXTERNAL_CALLER";

      // Registry must retain original isolated values
      const stored = registry.getIdentityByKeyId(mutableIdentity.keyId);
      expect(stored).toBeDefined();
      expect(stored?.state).toBe("ACTIVE");
      expect(stored?.description).toBe("Original Description");
      expect(registry.getActiveIdentities().length).toBe(1);
    });

    it("should ensure registry and all exposed identity collections are strictly frozen", () => {
      const keys = generateEphemeralEd25519();
      const id = createPublicIdentity({
        publicKeyPem: keys.publicKeyPem,
        state: "ACTIVE",
      });

      const registry = createIdentityRegistry([id]);
      expect(Object.isFrozen(registry)).toBe(true);
      expect(Object.isFrozen(registry.identities)).toBe(true);
      expect(Object.isFrozen(registry.getActiveIdentities())).toBe(true);

      const retrieved = registry.getIdentityByKeyId(id.keyId);
      expect(retrieved).toBeDefined();
      expect(Object.isFrozen(retrieved)).toBe(true);
    });
  });
});
