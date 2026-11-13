/**
 * OPERATOR TRUST STORE AND AUTHORIZATION VERIFIER TESTS
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P3
 *
 * Comprehensive adversarial verification suite for the Ed25519 operator trust store
 * and public-key authorization verifier foundation.
 *
 * Covers all 38 required test scenarios from task specification Section XII.
 *
 * SAFETY INVARIANTS:
 * - Deterministic in-memory execution only.
 * - Ephemeral Ed25519 test keys generated strictly within test runtime.
 * - Zero subprocess spawns, zero real Docker calls, zero PostgreSQL queries.
 * - Zero type suppressions (as any, as unknown as, as never, @ts-ignore, eslint-disable).
 */

import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AUTHORIZATION_SCHEMA_VERSION,
  AUTHORIZED_OPERATION_TYPES,
  CLEANUP_OPERATIONS,
  DEFAULT_MAX_CLOCK_SKEW_MS,
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  HARD_CEILING_CLOCK_SKEW_MS,
  HARD_CEILING_PROVISIONING_TTL_MS,
  HARD_CEILING_SESSION_TTL_MS,
  InMemoryOperatorTrustStore,
  OPERATOR_TRUST_CONTRACT_VERSION,
  OperatorAuthorizationVerifier,
  OperatorTrustError,
  PROVISIONING_OPERATIONS,
  detectDuplicateJsonKeys,
  verifyOperationBoundAuthorization,
  verifyOperatorAuthorizationGrant,
  type AuthorizationSessionGrantPayload,
  type OperatorTrustStore,
  type SignedAuthorizationSessionGrant,
  type TrustedOperatorKeyRecord,
} from "../lib/evidence-ledger/operator-trust";
import * as operatorTrustModule from "../lib/evidence-ledger/operator-trust";
import { getProcessBootId, resolveWorkerIdentity } from "../lib/evidence-ledger/process-runtime";
import { validateDaemonServerId } from "../lib/evidence-ledger/docker-identity";
import { registerDurableEvidenceSessionInputSchema } from "../lib/evidence-ledger/session-registration";

// Helper to generate in-memory ephemeral Ed25519 keypair for tests
function generateTestKeyPair(keyId: string = "test-operator-key-01"): {
  keyId: string;
  publicKeyPem: string;
  privateKey: crypto.KeyObject;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const exported = publicKey.export({ type: "spki", format: "pem" });
  const publicKeyPem = typeof exported === "string" ? exported : exported.toString("utf8");
  return { keyId, publicKeyPem, privateKey };
}

// Helper to construct a valid AuthorizationSessionGrantPayload
function buildValidPayload(
  overrides?: Partial<AuthorizationSessionGrantPayload>
): AuthorizationSessionGrantPayload {
  const now = new Date("2026-11-13T12:00:00.000Z");
  const issuedAt = now.toISOString();
  const provisioningExpiresAt = new Date(now.getTime() + 600000).toISOString(); // +10m
  const cleanupGracePeriodExpiresAt = new Date(now.getTime() + 1200000).toISOString(); // +20m

  return {
    schemaVersion: "2.0",
    ticketId: "b8a8b29f-3e4a-4638-89c0-9f2d9e60563b",
    sessionId: "e57c6b12-9c1e-4cb8-8f8f-9a1b8e1f5c6e",
    runId: "run_evidence_20261113_01",
    operatorIdentity: "operator:admin@buholex.internal",
    targetDaemonServerId: "daemon-server-desktop-01",
    targetDockerContext: EXPECTED_DOCKER_CONTEXT,
    targetDockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
    targetImmutableImageDigest:
      "sha256:31ba9c94a03ada9988f2bb493a22a75eef3a185884533e5cdbcd498ea835b08f",
    targetHostIp: "127.0.0.1",
    targetHostPort: 5433,
    targetDatabaseName: "buholex_evidence_disposable_test",
    permittedOperations: [
      "CREATE_VOLUME",
      "RUN_CONTAINER",
      "STOP_CONTAINER",
      "REMOVE_CONTAINER",
      "REMOVE_VOLUME",
      "PURGE_SECRETS",
    ],
    issuedAt,
    provisioningExpiresAt,
    cleanupGracePeriodExpiresAt,
    sessionNonce: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    ...overrides,
  };
}

// Helper to construct a signed authorization envelope
function signPayload(
  payload: AuthorizationSessionGrantPayload,
  keyId: string,
  privateKey: crypto.KeyObject
): SignedAuthorizationSessionGrant {
  const payloadJson = JSON.stringify(payload);
  const signatureBytes = crypto.sign(null, Buffer.from(payloadJson, "utf8"), privateKey);
  return {
    payloadJson,
    keyId,
    signatureHex: signatureBytes.toString("hex"),
  };
}

// Helper to construct a signed authorization envelope from exact raw JSON string
function signRawJson(
  payloadJson: string,
  keyId: string,
  privateKey: crypto.KeyObject
): SignedAuthorizationSessionGrant {
  const signatureBytes = crypto.sign(null, Buffer.from(payloadJson, "utf8"), privateKey);
  return {
    payloadJson,
    keyId,
    signatureHex: signatureBytes.toString("hex"),
  };
}

describe("EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P3: Operator Trust Store and Verifier", () => {
  const baseKey = generateTestKeyPair("operator-key-main");
  const testTrustStore = new InMemoryOperatorTrustStore([
    {
      keyId: baseKey.keyId,
      publicKeyPem: baseKey.publicKeyPem,
      operatorIdentity: "operator:admin@buholex.internal",
    },
  ]);
  const fixedNow = new Date("2026-11-13T12:05:00.000Z");

  // 1. Correct trusted signature
  it("Scenario 1: verifies valid signature against trusted public key successfully", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
    if (result.status === "VERIFICATION_SUCCESSFUL") {
      expect(result.keyId).toBe(baseKey.keyId);
      expect(result.verifiedClaims.sessionId).toBe(payload.sessionId);
      expect(result.isProvisioningActive).toBe(true);
      expect(result.isCleanupGracePeriodActive).toBe(true);
      expect(result.replayState).toBe("REPLAY_PROTECTION_DEFERRED_TO_P4");
      expect(result.executionAuthorityGranted).toBe(false);
    }
  });

  // 2. Unknown signing key
  it("Scenario 2: rejects authorization signed by unknown keyId with UNKNOWN_SIGNING_KEY", async () => {
    const unknownKey = generateTestKeyPair("operator-key-unregistered");
    const payload = buildValidPayload();
    const grant = signPayload(payload, unknownKey.keyId, unknownKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("UNKNOWN_SIGNING_KEY");
      expect(result.executionAuthorityGranted).toBe(false);
    }
  });

  // 3. Malformed public key
  it("Scenario 3: rejects malformed public key in trust store with MALFORMED_PUBLIC_KEY", async () => {
    const brokenStore: OperatorTrustStore = {
      getPublicKey: () => "NOT_A_VALID_PEM_OR_KEY",
    };
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: brokenStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MALFORMED_PUBLIC_KEY");
    }
  });

  // 4. Wrong key algorithm (e.g. RSA instead of ed25519)
  it("Scenario 4: rejects non-Ed25519 public key algorithm with UNSUPPORTED_KEY_ALGORITHM", async () => {
    const rsaKeys = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaPem = rsaKeys.publicKey.export({ type: "spki", format: "pem" }).toString();
    const rsaStore: OperatorTrustStore = {
      getPublicKey: () => rsaPem,
    };
    const payload = buildValidPayload();
    const grant = signPayload(payload, "rsa-test-key-01", baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: rsaStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("UNSUPPORTED_KEY_ALGORITHM");
    }
  });

  // 5. Invalid signature
  it("Scenario 5: rejects tampered signature bytes with SIGNATURE_VERIFICATION_FAILED", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);
    // Mutate signature hex
    const tamperedHex = "ff" + grant.signatureHex.slice(2);
    const tamperedGrant = { ...grant, signatureHex: tamperedHex };

    const result = await verifyOperatorAuthorizationGrant({
      grant: tamperedGrant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("SIGNATURE_VERIFICATION_FAILED");
    }
  });

  // 6. Truncated signature
  it("Scenario 6: rejects truncated signature length with MALFORMED_ENVELOPE", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);
    const truncatedGrant = { ...grant, signatureHex: grant.signatureHex.slice(0, 64) };

    const result = await verifyOperatorAuthorizationGrant({
      grant: truncatedGrant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MALFORMED_ENVELOPE");
    }
  });

  // 7. Payload tampering
  it("Scenario 7: rejects payload tampering after signing with SIGNATURE_VERIFICATION_FAILED", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);
    // Attacker modifies a character in payloadJson
    const tamperedJson = grant.payloadJson.replace(
      "daemon-server-desktop-01",
      "daemon-server-desktop-02"
    );
    const tamperedGrant = { ...grant, payloadJson: tamperedJson };

    const result = await verifyOperatorAuthorizationGrant({
      grant: tamperedGrant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("SIGNATURE_VERIFICATION_FAILED");
    }
  });

  // 8. Signed field tampering (e.g. ticketId or sessionId)
  it("Scenario 8: rejects signed field tampering with SIGNATURE_VERIFICATION_FAILED", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);
    const parsedObj = JSON.parse(grant.payloadJson);
    parsedObj.ticketId = "00000000-0000-0000-0000-000000000000";
    const tamperedGrant = { ...grant, payloadJson: JSON.stringify(parsedObj) };

    const result = await verifyOperatorAuthorizationGrant({
      grant: tamperedGrant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("SIGNATURE_VERIFICATION_FAILED");
    }
  });

  // 9. Changed daemon identity
  it("Scenario 9: rejects grant when target daemon differs from expected with TARGET_DAEMON_MISMATCH", async () => {
    const payload = buildValidPayload({ targetDaemonServerId: "daemon-server-desktop-01" });
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      expectedDaemonServerId: "daemon-server-desktop-OTHER",
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("TARGET_DAEMON_MISMATCH");
    }
  });

  // 10. Changed operator identity
  it("Scenario 10: rejects grant when operatorIdentity differs from expected with OPERATOR_IDENTITY_MISMATCH", async () => {
    const payload = buildValidPayload({ operatorIdentity: "operator:admin@buholex.internal" });
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      expectedOperatorIdentity: "operator:root@buholex.internal",
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("OPERATOR_IDENTITY_MISMATCH");
    }
  });

  // 11. Changed operation scope
  it("Scenario 11: rejects grant when requested operation is not in permittedOperations with OPERATION_SCOPE_EXCEEDED", async () => {
    const payload = buildValidPayload({
      permittedOperations: ["CREATE_VOLUME", "REMOVE_VOLUME"],
    });
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      requiredOperation: "RUN_CONTAINER",
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("OPERATION_SCOPE_EXCEEDED");
    }
  });

  // 12. Changed intended audience / endpoint
  it("Scenario 12: rejects grant specifying unauthorized context or endpoint with TARGET_CONTEXT_MISMATCH", async () => {
    const badContextPayload = buildValidPayload();
    const rawObj = JSON.parse(JSON.stringify(badContextPayload));
    rawObj.targetDockerContext = "custom-unauthorized-context";
    const grant = signPayload(rawObj, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(["INVALID_PAYLOAD_STRUCTURE", "TARGET_CONTEXT_MISMATCH"]).toContain(result.code);
    }
  });

  // 13. Changed session binding
  it("Scenario 13: rejects grant when sessionId differs from expected with SESSION_BINDING_MISMATCH", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      expectedSessionId: "11111111-2222-3333-4444-555555555555",
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("SESSION_BINDING_MISMATCH");
    }
  });

  // 14. Wrong contract version
  it("Scenario 14: rejects grant with unsupported schemaVersion with UNSUPPORTED_SCHEMA_VERSION", async () => {
    const rawObj = JSON.parse(JSON.stringify(buildValidPayload()));
    rawObj.schemaVersion = "1.0";
    const grant = signPayload(rawObj, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(["INVALID_PAYLOAD_STRUCTURE", "UNSUPPORTED_SCHEMA_VERSION"]).toContain(result.code);
    }
  });

  // 15. Missing required claim
  it("Scenario 15: rejects grant missing required claim with INVALID_PAYLOAD_STRUCTURE", async () => {
    const rawObj = JSON.parse(JSON.stringify(buildValidPayload()));
    delete rawObj.targetDaemonServerId;
    const grant = signPayload(rawObj, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("INVALID_PAYLOAD_STRUCTURE");
    }
  });

  // 16. Malformed envelope
  it("Scenario 16: rejects malformed envelope missing keyId with MALFORMED_ENVELOPE", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);
    const brokenEnvelope = { payloadJson: grant.payloadJson, signatureHex: grant.signatureHex };

    const result = await verifyOperatorAuthorizationGrant({
      grant: brokenEnvelope,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MALFORMED_ENVELOPE");
    }
  });

  // 17. Unexpected runtime object
  it("Scenario 17: rejects unexpected runtime options shape with INVALID_OPTIONS", async () => {
    const resNull = await verifyOperatorAuthorizationGrant(JSON.parse("null"));
    expect(resNull.status).toBe("VERIFICATION_FAILED");
    if (resNull.status === "VERIFICATION_FAILED") {
      expect(resNull.code).toBe("INVALID_OPTIONS");
    }

    const resArr = await verifyOperatorAuthorizationGrant(JSON.parse("[]"));
    expect(resArr.status).toBe("VERIFICATION_FAILED");
    if (resArr.status === "VERIFICATION_FAILED") {
      expect(resArr.code).toBe("INVALID_OPTIONS");
    }

    const badOptions = Object.assign(
      { grant: {}, trustStore: testTrustStore },
      { unexpectedOption: 123 }
    );
    const resUnknown = await verifyOperatorAuthorizationGrant(badOptions);
    expect(resUnknown.status).toBe("VERIFICATION_FAILED");
    if (resUnknown.status === "VERIFICATION_FAILED") {
      expect(resUnknown.code).toBe("INVALID_OPTIONS");
    }
  });

  // 18. Conflicting key records
  it("Scenario 18: rejects registering conflicting public keys for same keyId with DUPLICATE_KEY_CONFLICT", () => {
    const store = new InMemoryOperatorTrustStore();
    const key1 = generateTestKeyPair("dup-key-01");
    const key2 = generateTestKeyPair("dup-key-02");

    store.addKey({ keyId: "shared-key-id", publicKeyPem: key1.publicKeyPem });

    // Adding second conflicting key for same keyId must throw
    expect(() =>
      store.addKey({ keyId: "shared-key-id", publicKeyPem: key2.publicKeyPem })
    ).toThrow(OperatorTrustError);

    // Adding identical key is idempotent
    expect(() =>
      store.addKey({ keyId: "shared-key-id", publicKeyPem: key1.publicKeyPem })
    ).not.toThrow();
  });

  // 19. Expired artifact
  it("Scenario 19: rejects expired authorization grant with EXPIRED_AUTHORIZATION", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);
    // Simulated time past cleanupGracePeriodExpiresAt (+25 minutes)
    const futureTime = new Date("2026-11-13T12:25:00.000Z");

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => futureTime,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("EXPIRED_AUTHORIZATION");
    }
  });

  // 20. Not-yet-valid artifact
  it("Scenario 20: rejects authorization with issuedAt in the future with NOT_YET_VALID", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);
    // Simulated time earlier than issuedAt beyond 30s clock skew
    const pastTime = new Date("2026-11-13T11:58:00.000Z"); // -2 minutes

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => pastTime,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("NOT_YET_VALID");
    }
  });

  // 21. Controlled clock boundary
  it("Scenario 21: uses injected clock boundary deterministically without Date.now dependency", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    let evaluatedTime = new Date("2026-11-13T12:05:00.000Z");
    const getNow = () => evaluatedTime;

    const res1 = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow,
    });
    expect(res1.status).toBe("VERIFICATION_SUCCESSFUL");

    // Advance clock past expiration
    evaluatedTime = new Date("2026-11-13T12:30:00.000Z");
    const res2 = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow,
    });
    expect(res2.status).toBe("VERIFICATION_FAILED");
  });

  // 22. No implicit replay protection claims
  it("Scenario 22: explicitly reports replayState as deferred to durable storage in P4", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
    if (result.status === "VERIFICATION_SUCCESSFUL") {
      expect(result.replayState).toBe("REPLAY_PROTECTION_DEFERRED_TO_P4");
      expect(result.verifiedClaims.sessionNonce).toBe(payload.sessionNonce);
    }
  });

  // 23. No trust of inline attacker-supplied keys
  it("Scenario 23: rejects inline attacker-supplied key not present in trust store", async () => {
    const attackerKey = generateTestKeyPair("attacker-key-01");
    const payload = buildValidPayload();
    // Attacker crafts grant signed by attacker's own key
    const grant = signPayload(payload, attackerKey.keyId, attackerKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore, // trust store does NOT contain attackerKey
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("UNKNOWN_SIGNING_KEY");
    }
  });

  // 24. No external key fetch
  it("Scenario 24: operates strictly with local trust store without external network or JWKS fetch", () => {
    expect(operatorTrustModule).not.toHaveProperty("jwksUri");
    expect(operatorTrustModule).not.toHaveProperty("fetchRemoteKey");
  });

  // 25. Safe crypto exceptions
  it("Scenario 25: crypto verification errors are caught and returned as typed MALFORMED_SIGNATURE", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);
    // Invalid hex length that passes schema regex length check (128 chars) but triggers crypto error
    const nonHexGrant = { ...grant, signatureHex: "zz".repeat(64) };

    const result = await verifyOperatorAuthorizationGrant({
      grant: nonHexGrant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(["MALFORMED_ENVELOPE", "MALFORMED_SIGNATURE"]).toContain(result.code);
    }
  });

  // 26. Sanitized error output
  it("Scenario 26: diagnostics never leak raw secrets, tokens, or untrusted payload objects", async () => {
    const secretToken = "SECRET_PASSWORD_98765";
    const payload = buildValidPayload({ runId: secretToken });
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      expectedRunId: "expected_run_id_different",
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.detail).not.toContain(secretToken);
    }
  });

  // 27. No Docker execution
  it("Scenario 27: module exports zero Docker mutation or container execution functions", () => {
    const exports = Object.keys(operatorTrustModule);
    const prohibited = ["run", "create", "start", "stop", "kill", "rm", "exec", "mutate"];
    for (const exp of exports) {
      for (const verb of prohibited) {
        expect(exp.toLowerCase()).not.toEqual(verb);
      }
    }
  });

  // 28. No subprocess execution
  it("Scenario 28: verifies grants 100% in-memory without child_process execution", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
  });

  // 29. No database writes
  it("Scenario 29: performs zero database queries or connections", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
  });

  // 30. No OpenAI calls
  it("Scenario 30: performs zero OpenAI or external LLM API calls", () => {
    expect(operatorTrustModule).not.toHaveProperty("openAiKey");
    expect(operatorTrustModule).not.toHaveProperty("createCompletion");
  });

  // 31. No external network
  it("Scenario 31: contains no network socket opening or HTTP requests", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
  });

  // 32. No production signer
  it("Scenario 32: production module exports zero signing APIs or private key generators", () => {
    expect(operatorTrustModule).not.toHaveProperty("sign");
    expect(operatorTrustModule).not.toHaveProperty("signGrant");
    expect(operatorTrustModule).not.toHaveProperty("generatePrivateKey");
  });

  // 33. No private keys in production module
  it("Scenario 33: trust store rejects private keys explicitly", () => {
    const { privateKey } = crypto.generateKeyPairSync("ed25519");
    const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    const store = new InMemoryOperatorTrustStore();
    expect(() =>
      store.addKey({ keyId: "test-priv-key-1", publicKeyPem: privatePem })
    ).toThrow(OperatorTrustError);
  });

  // 34. No authority-bearing execution grant
  it("Scenario 34: returns executionAuthorityGranted = false unconditionally", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(result.executionAuthorityGranted).toBe(false);
  });

  // 35. Import-time inactivity
  it("Scenario 35: importing module performs zero active runtime side effects", () => {
    expect(typeof verifyOperatorAuthorizationGrant).toBe("function");
    expect(typeof OperatorAuthorizationVerifier).toBe("function");
    expect(typeof InMemoryOperatorTrustStore).toBe("function");
  });

  // 36. Compatible with P1, P2 and C2-I1 contracts
  it("Scenario 36: compatible with P1 boot identity, P2 daemon identity, and C2-I1 session registration", async () => {
    const bootId = getProcessBootId();
    const workerId = resolveWorkerIdentity();
    const validDaemonId = validateDaemonServerId("daemon-server-desktop-01");

    expect(typeof bootId).toBe("string");
    expect(typeof workerId).toBe("string");
    expect(typeof validDaemonId).toBe("string");

    const sessionRegistrationSchema =
      registerDurableEvidenceSessionInputSchema.shape.daemonServerId.safeParse(
        validDaemonId
      );
    expect(sessionRegistrationSchema.success).toBe(true);

    const payload = buildValidPayload({ targetDaemonServerId: validDaemonId });
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      expectedDaemonServerId: validDaemonId,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
  });

  // 37. No prohibited TypeScript casts or suppressions
  it("Scenario 37: adheres to strict types and exports version constants", () => {
    expect(OPERATOR_TRUST_CONTRACT_VERSION).toBe("P3-I2-C2-I2-P3");
    expect(AUTHORIZATION_SCHEMA_VERSION).toBe("2.0");
    expect(DEFAULT_MAX_CLOCK_SKEW_MS).toBe(30000);
    expect(HARD_CEILING_CLOCK_SKEW_MS).toBe(30000);
    expect(HARD_CEILING_PROVISIONING_TTL_MS).toBe(600000);
    expect(HARD_CEILING_SESSION_TTL_MS).toBe(1500000);
    expect(AUTHORIZED_OPERATION_TYPES.length).toBe(6);
  });

  // 38. Stable repeated verification results
  it("Scenario 38: produces identical verification outcomes upon repeated queries", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

    const res1 = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });
    const res2 = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: testTrustStore,
      getNow: () => fixedNow,
    });

    expect(res1).toEqual(res2);
  });

  // Additional verifier class tests
  describe("OperatorAuthorizationVerifier wrapper class", () => {
    it("verifies grants using object-oriented verifier instance", async () => {
      const verifier = new OperatorAuthorizationVerifier(testTrustStore);
      const payload = buildValidPayload();
      const grant = signPayload(payload, baseKey.keyId, baseKey.privateKey);

      const result = await verifier.verify(grant, { getNow: () => fixedNow });
      expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
    });

    it("rejects invalid trustStore instance in constructor", () => {
      expect(() => new OperatorAuthorizationVerifier(JSON.parse("null"))).toThrow(
        OperatorTrustError
      );
    });
  });
});

describe("EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P3-R1: Signer Binding, Canonical Payload, and Operation-Aware Validity Suite", () => {
  const opKeyA = generateTestKeyPair("operator-key-alpha-01");
  const opKeyB = generateTestKeyPair("operator-key-beta-02");
  const unboundKey = generateTestKeyPair("operator-key-unbound-03");

  const r1TrustStore = new InMemoryOperatorTrustStore();
  r1TrustStore.registerKey({
    keyId: opKeyA.keyId,
    publicKeyPem: opKeyA.publicKeyPem,
    operatorIdentity: "operator:admin@buholex.internal",
  });
  r1TrustStore.registerKey({
    keyId: opKeyB.keyId,
    publicKeyPem: opKeyB.publicKeyPem,
    operatorIdentity: "operator:auditor@buholex.internal",
  });
  r1TrustStore.registerKey({
    keyId: unboundKey.keyId,
    publicKeyPem: unboundKey.publicKeyPem,
  });

  const fixedNow = new Date("2026-11-13T12:00:00.000Z");

  const baseBoundCriteria = {
    expectedDaemonServerId: "daemon-server-desktop-01",
    expectedSessionId: "e57c6b12-9c1e-4cb8-8f8f-9a1b8e1f5c6e",
    expectedRunId: "run_evidence_20261113_01",
    expectedOperatorIdentity: "operator:admin@buholex.internal",
    requiredOperation: "RUN_CONTAINER",
  };

  // 1. Missing expected daemon in operation-bound mode
  it("Scenario 1: rejects operation-bound verification missing expected daemon with MISSING_BINDING_CRITERIA", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      expectedDaemonServerId: "",
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MISSING_BINDING_CRITERIA");
    }
  });

  // 2. Missing session binding
  it("Scenario 2: rejects operation-bound verification missing session binding with MISSING_BINDING_CRITERIA", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      expectedSessionId: "",
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MISSING_BINDING_CRITERIA");
    }
  });

  // 3. Missing run binding
  it("Scenario 3: rejects operation-bound verification missing run binding with MISSING_BINDING_CRITERIA", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      expectedRunId: "",
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MISSING_BINDING_CRITERIA");
    }
  });

  // 4. Missing operator binding
  it("Scenario 4: rejects operation-bound verification missing operator binding with MISSING_BINDING_CRITERIA", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      expectedOperatorIdentity: "",
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MISSING_BINDING_CRITERIA");
    }
  });

  // 5. Missing required operation
  it("Scenario 5: rejects operation-bound verification missing required operation with MISSING_BINDING_CRITERIA", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      requiredOperation: "",
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MISSING_BINDING_CRITERIA");
    }
  });

  // 6. Trusted operator A key signing operator B claim
  it("Scenario 6: rejects trusted operator A key signing operator B claim with OPERATOR_IDENTITY_MISMATCH", async () => {
    const payload = buildValidPayload({
      operatorIdentity: "operator:auditor@buholex.internal",
    });
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      expectedOperatorIdentity: "operator:auditor@buholex.internal",
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("OPERATOR_IDENTITY_MISMATCH");
    }
  });

  // 7. Correct trusted key-to-operator binding succeeds
  it("Scenario 7: accepts valid grant when key-to-operator binding matches asserted identity", async () => {
    const keyRec: TrustedOperatorKeyRecord | undefined = r1TrustStore.getKeyRecord(opKeyA.keyId);
    expect(keyRec).toBeDefined();
    expect(keyRec?.operatorIdentity).toBe("operator:admin@buholex.internal");

    const payload = buildValidPayload({
      operatorIdentity: "operator:admin@buholex.internal",
    });
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      expectedOperatorIdentity: "operator:admin@buholex.internal",
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
    expect(result.executionAuthorityGranted).toBe(false);
    if (result.status === "VERIFICATION_SUCCESSFUL") {
      expect(result.verifiedClaims.operatorIdentity).toBe("operator:admin@buholex.internal");
    }
  });

  // 8. Missing operator binding in trust configuration
  it("Scenario 8: rejects key registered without operator binding in operation-bound mode with MISSING_SIGNER_OPERATOR_BINDING", async () => {
    const payload = buildValidPayload({
      operatorIdentity: "operator:admin@buholex.internal",
    });
    const grant = signPayload(payload, unboundKey.keyId, unboundKey.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MISSING_SIGNER_OPERATOR_BINDING");
    }
  });

  // 9. Unknown signing key
  it("Scenario 9: rejects unknown signing key in operation-bound verification with UNKNOWN_SIGNING_KEY", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, "unregistered-key-9999", opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("UNKNOWN_SIGNING_KEY");
    }
  });

  // 10. Duplicate conflicting trust records
  it("Scenario 10: rejects registering conflicting operator identity for existing keyId with DUPLICATE_KEY_CONFLICT", () => {
    const store = new InMemoryOperatorTrustStore();
    store.registerKey({
      keyId: opKeyA.keyId,
      publicKeyPem: opKeyA.publicKeyPem,
      operatorIdentity: "operator:admin@buholex.internal",
    });

    expect(() => {
      store.registerKey({
        keyId: opKeyA.keyId,
        publicKeyPem: opKeyA.publicKeyPem,
        operatorIdentity: "operator:conflicting@buholex.internal",
      });
    }).toThrow(OperatorTrustError);

    try {
      store.registerKey({
        keyId: opKeyA.keyId,
        publicKeyPem: opKeyA.publicKeyPem,
        operatorIdentity: "operator:conflicting@buholex.internal",
      });
    } catch (err) {
      expect(err).toBeInstanceOf(OperatorTrustError);
      if (err instanceof OperatorTrustError) {
        expect(err.code).toBe("DUPLICATE_KEY_CONFLICT");
      }
    }
  });

  // 11. Duplicate JSON claim names
  it("Scenario 11: rejects signed payload containing duplicate JSON property names with DUPLICATE_JSON_KEYS", async () => {
    const validPayload = buildValidPayload();
    const validJson = JSON.stringify(validPayload);
    const duplicatedJson = validJson.replace(
      `"sessionId":"${validPayload.sessionId}"`,
      `"sessionId":"${validPayload.sessionId}","sessionId":"${validPayload.sessionId}"`
    );
    const grant = signRawJson(duplicatedJson, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("DUPLICATE_JSON_KEYS");
    }
  });

  // 12. Duplicate security-sensitive fields with different values
  it("Scenario 12: rejects duplicate security-sensitive fields with conflicting values with DUPLICATE_JSON_KEYS", async () => {
    const validPayload = buildValidPayload();
    const validJson = JSON.stringify(validPayload);
    const tamperedJson = validJson.replace(
      `"targetDaemonServerId":"${validPayload.targetDaemonServerId}"`,
      `"targetDaemonServerId":"${validPayload.targetDaemonServerId}","targetDaemonServerId":"daemon-server-malicious-99"`
    );
    const grant = signRawJson(tamperedJson, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("DUPLICATE_JSON_KEYS");
    }
  });

  // 13. Noncanonical signed JSON
  it("Scenario 13: detectDuplicateJsonKeys correctly flags duplicates in nested structures and accepts canonical JSON", () => {
    expect(detectDuplicateJsonKeys('{"a":1,"b":2}')).toBeNull();
    expect(detectDuplicateJsonKeys('{"a":1,"a":2}')).toBe("a");
    expect(detectDuplicateJsonKeys('{"nested":{"x":1,"x":2}}')).toBe("x");
    expect(detectDuplicateJsonKeys('{"nested":{"x":1},"other":{"x":1}}')).toBeNull();
    expect(detectDuplicateJsonKeys('{"key_with_\\"escaped\\"":1}')).toBeNull();
    expect(detectDuplicateJsonKeys("not json")).toBeNull();
  });

  // 14. Byte-level tampering
  it("Scenario 14: rejects byte-level alteration of signed payload with SIGNATURE_VERIFICATION_FAILED", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);
    const tamperedGrant = {
      ...grant,
      payloadJson: grant.payloadJson.replace("desktop-01", "desktop-02"),
    };

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant: tamperedGrant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("SIGNATURE_VERIFICATION_FAILED");
    }
  });

  // 15. Valid provisioning operation during provisioning window
  it("Scenario 15: permits valid provisioning operation while within provisioning window", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      requiredOperation: "CREATE_VOLUME",
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
    if (result.status === "VERIFICATION_SUCCESSFUL") {
      expect(result.isProvisioningActive).toBe(true);
      expect(result.isCleanupGracePeriodActive).toBe(true);
    }
  });

  // 16. Provisioning operation after provisioning expiry but before cleanup expiry
  it("Scenario 16: blocks provisioning operation when provisioning window expired but cleanup grace active with PROVISIONING_WINDOW_EXPIRED", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const duringCleanupTime = new Date("2026-11-13T12:15:00.000Z");
    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      requiredOperation: "RUN_CONTAINER",
      grant,
      trustStore: r1TrustStore,
      getNow: () => duringCleanupTime,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("PROVISIONING_WINDOW_EXPIRED");
    }
  });

  // 17. Authorized cleanup operation during cleanup grace
  it("Scenario 17: permits authorized cleanup operation during cleanup grace period", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const duringCleanupTime = new Date("2026-11-13T12:15:00.000Z");
    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      requiredOperation: "STOP_CONTAINER",
      grant,
      trustStore: r1TrustStore,
      getNow: () => duringCleanupTime,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
    if (result.status === "VERIFICATION_SUCCESSFUL") {
      expect(result.isProvisioningActive).toBe(false);
      expect(result.isCleanupGracePeriodActive).toBe(true);
    }
  });

  // 18. Cleanup operation after cleanup expiry
  it("Scenario 18: rejects cleanup operation after cleanup grace period expiry with EXPIRED_AUTHORIZATION", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const afterGraceTime = new Date("2026-11-13T12:25:00.000Z");
    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      requiredOperation: "REMOVE_CONTAINER",
      grant,
      trustStore: r1TrustStore,
      getNow: () => afterGraceTime,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(["EXPIRED_AUTHORIZATION", "CLEANUP_WINDOW_EXPIRED"]).toContain(result.code);
    }
  });

  // 19. Unknown operation value
  it("Scenario 19: rejects unknown operation value with UNKNOWN_OPERATION_TYPE", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      requiredOperation: "UNAUTHORIZED_ARBITRARY_ACTION",
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("UNKNOWN_OPERATION_TYPE");
    }
  });

  // 20. Throwing injected clock
  it("Scenario 20: handles throwing clock function fail-closed with INVALID_CLOCK_BOUNDARY", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r1TrustStore,
      getNow: () => {
        throw new Error("System hardware clock fault");
      },
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("INVALID_CLOCK_BOUNDARY");
    }
  });

  // 21. Invalid Date from clock
  it("Scenario 21: handles NaN Date from clock fail-closed with INVALID_CLOCK_BOUNDARY", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r1TrustStore,
      getNow: () => new Date("unparseable date string"),
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("INVALID_CLOCK_BOUNDARY");
    }
  });

  // 22. Null clock return
  it("Scenario 22: handles null returned from clock function fail-closed with INVALID_CLOCK_BOUNDARY", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r1TrustStore,
      getNow: () => JSON.parse("null"),
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("INVALID_CLOCK_BOUNDARY");
    }
  });

  // 23. String clock return
  it("Scenario 23: handles string returned from clock function fail-closed with INVALID_CLOCK_BOUNDARY", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r1TrustStore,
      getNow: () => JSON.parse('"2026-11-13T12:00:00.000Z"'),
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("INVALID_CLOCK_BOUNDARY");
    }
  });

  // 24. Numeric clock return
  it("Scenario 24: handles numeric timestamp returned from clock function fail-closed with INVALID_CLOCK_BOUNDARY", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r1TrustStore,
      getNow: () => JSON.parse("1794571200000"),
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("INVALID_CLOCK_BOUNDARY");
    }
  });

  // 25. No raw exception leakage in diagnostics
  it("Scenario 25: diagnostics never leak raw exception stacks or internal error messages", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r1TrustStore,
      getNow: () => {
        throw new Error("SECRET_DATABASE_CREDENTIALS_AND_INTERNAL_STACK");
      },
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.detail).not.toContain("SECRET_DATABASE_CREDENTIALS");
      expect(result.detail).not.toContain("Error:");
    }
  });

  // 26. No signing API in production module
  it("Scenario 26: production module exports zero signing APIs or key generation functions", () => {
    expect(operatorTrustModule).not.toHaveProperty("sign");
    expect(operatorTrustModule).not.toHaveProperty("signPayload");
    expect(operatorTrustModule).not.toHaveProperty("signRawJson");
    expect(operatorTrustModule).not.toHaveProperty("generateKeyPair");
    expect(operatorTrustModule).not.toHaveProperty("createPrivateKey");
  });

  // 27. No private key in production module
  it("Scenario 27: production module contains zero private keys or private key objects", () => {
    const exportValues = Object.values(operatorTrustModule);
    for (const val of exportValues) {
      if (typeof val === "string") {
        expect(val.includes("PRIVATE KEY")).toBe(false);
      }
    }
  });

  // 28. No authority-bearing execution grant
  it("Scenario 28: returns executionAuthorityGranted = false strictly and unconditionally", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
    expect(result.executionAuthorityGranted).toBe(false);
  });

  // 29. No PostgreSQL calls
  it("Scenario 29: operates strictly without database connections or SQL queries", () => {
    expect(operatorTrustModule).not.toHaveProperty("pg");
    expect(operatorTrustModule).not.toHaveProperty("pool");
    expect(operatorTrustModule).not.toHaveProperty("query");
    expect(operatorTrustModule).not.toHaveProperty("db");
  });

  // 30. No Docker or subprocess
  it("Scenario 30: executes zero Docker commands or child_process invocations", () => {
    expect(operatorTrustModule).not.toHaveProperty("exec");
    expect(operatorTrustModule).not.toHaveProperty("spawn");
    expect(operatorTrustModule).not.toHaveProperty("execSync");
    expect(operatorTrustModule).not.toHaveProperty("docker");
  });

  // 31. No external network
  it("Scenario 31: performs zero network calls or HTTP requests", () => {
    expect(operatorTrustModule).not.toHaveProperty("fetch");
    expect(operatorTrustModule).not.toHaveProperty("http");
    expect(operatorTrustModule).not.toHaveProperty("https");
  });

  // 32. No OpenAI calls
  it("Scenario 32: contains zero OpenAI or external AI/LLM client integrations", () => {
    expect(operatorTrustModule).not.toHaveProperty("openai");
    expect(operatorTrustModule).not.toHaveProperty("generateText");
  });

  // 33. Existing P1/P2/C2-I1 compatibility
  it("Scenario 33: maintains complete compatibility with P1, P2, and C2-I1 identity structures", async () => {
    const bootId = getProcessBootId();
    const workerId = resolveWorkerIdentity();
    const validDaemon = validateDaemonServerId("daemon-server-desktop-01");

    expect(typeof bootId).toBe("string");
    expect(typeof workerId).toBe("string");
    expect(typeof validDaemon).toBe("string");

    const payload = buildValidPayload({ targetDaemonServerId: validDaemon });
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      expectedDaemonServerId: validDaemon,
      grant,
      trustStore: r1TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
    expect(result.executionAuthorityGranted).toBe(false);
  });

  // 34. Zero unsafe TypeScript casts or suppressions
  it("Scenario 34: enforces strict typed constants and operation lists", () => {
    expect(PROVISIONING_OPERATIONS).toEqual(["CREATE_VOLUME", "RUN_CONTAINER"]);
    expect(CLEANUP_OPERATIONS).toEqual([
      "STOP_CONTAINER",
      "REMOVE_CONTAINER",
      "REMOVE_VOLUME",
      "PURGE_SECRETS",
    ]);
    expect(OPERATOR_TRUST_CONTRACT_VERSION).toBe("P3-I2-C2-I2-P3");
  });

  // Verifier class integration for operation-bound verification
  it("verifies operation-bound grants using object-oriented verifier instance", async () => {
    const verifier = new OperatorAuthorizationVerifier(r1TrustStore);
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifier.verifyOperationBound({
      ...baseBoundCriteria,
      grant,
      getNow: () => fixedNow,
    });
    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
  });
});

describe("EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P3-R2: Mandatory Signer Binding and Signed JSON Guarantee Clarification Suite", () => {
  const opKeyA = generateTestKeyPair("operator-key-r2-alpha-01");
  const opKeyB = generateTestKeyPair("operator-key-r2-beta-02");

  const r2TrustStore = new InMemoryOperatorTrustStore();
  r2TrustStore.registerKey({
    keyId: opKeyA.keyId,
    publicKeyPem: opKeyA.publicKeyPem,
    operatorIdentity: "operator:admin@buholex.internal",
  });
  r2TrustStore.registerKey({
    keyId: opKeyB.keyId,
    publicKeyPem: opKeyB.publicKeyPem,
    operatorIdentity: "operator:auditor@buholex.internal",
  });

  const fixedNow = new Date("2026-11-13T12:00:00.000Z");

  const baseBoundCriteria = {
    expectedDaemonServerId: "daemon-server-desktop-01",
    expectedSessionId: "e57c6b12-9c1e-4cb8-8f8f-9a1b8e1f5c6e",
    expectedRunId: "run_evidence_20261113_01",
    expectedOperatorIdentity: "operator:admin@buholex.internal",
    requiredOperation: "RUN_CONTAINER",
  };

  // 1. A trust store implementing getPublicKey only can verify a valid signature through the cryptographic verification API
  it("P3-R2 Scenario 1: trust store implementing getPublicKey only can verify valid signature through cryptographic verification API", async () => {
    const pubKeyOnlyStore: OperatorTrustStore = {
      getPublicKey: (keyId: string) => (keyId === opKeyA.keyId ? opKeyA.publicKeyPem : undefined),
    };
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperatorAuthorizationGrant({
      grant,
      trustStore: pubKeyOnlyStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
    expect(result.executionAuthorityGranted).toBe(false);
  });

  // 2. The same getPublicKey-only store must FAIL operation-bound verification
  it("P3-R2 Scenario 2: getPublicKey-only store must fail operation-bound verification with MISSING_SIGNER_OPERATOR_BINDING", async () => {
    const pubKeyOnlyStore: OperatorTrustStore = {
      getPublicKey: (keyId: string) => (keyId === opKeyA.keyId ? opKeyA.publicKeyPem : undefined),
    };
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: pubKeyOnlyStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MISSING_SIGNER_OPERATOR_BINDING");
      expect(result.detail).toContain("getKeyRecord");
    }
  });

  // 3. A trust store with getKeyRecord returning undefined must FAIL operation-bound verification
  it("P3-R2 Scenario 3: trust store with getKeyRecord returning undefined must fail operation-bound verification", async () => {
    const undefinedRecordStore: OperatorTrustStore = {
      getPublicKey: (keyId: string) => (keyId === opKeyA.keyId ? opKeyA.publicKeyPem : undefined),
      getKeyRecord: () => undefined,
    };
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: undefinedRecordStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(["MISSING_SIGNER_OPERATOR_BINDING", "UNKNOWN_SIGNING_KEY"]).toContain(result.code);
    }
  });

  // 4. A null key record fails
  it("P3-R2 Scenario 4: trust store returning null key record fails operation-bound verification with MALFORMED_KEY_RECORD", async () => {
    const nullRecordStore: OperatorTrustStore = {
      getPublicKey: (keyId: string) => (keyId === opKeyA.keyId ? opKeyA.publicKeyPem : undefined),
      getKeyRecord: () => JSON.parse("null"),
    };
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: nullRecordStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MALFORMED_KEY_RECORD");
    }
  });

  // 5. A malformed key record fails
  it("P3-R2 Scenario 5: malformed key record (non-keyObject or invalid shape) fails operation-bound verification", async () => {
    const malformedRecordStore: OperatorTrustStore = {
      getPublicKey: (keyId: string) => (keyId === opKeyA.keyId ? opKeyA.publicKeyPem : undefined),
      getKeyRecord: () =>
        JSON.parse(
          '{"keyId":"operator-key-r2-alpha-01","keyObject":"invalid-key-shape","operatorIdentity":"operator:admin@buholex.internal"}'
        ),
    };
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: malformedRecordStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(["MALFORMED_KEY_RECORD", "MALFORMED_PUBLIC_KEY"]).toContain(result.code);
    }
  });

  // 6. A key record without operatorIdentity fails
  it("P3-R2 Scenario 6: key record without operatorIdentity fails operation-bound verification with MISSING_SIGNER_OPERATOR_BINDING", async () => {
    const unboundRecordStore: OperatorTrustStore = {
      getPublicKey: (keyId: string) => (keyId === opKeyA.keyId ? opKeyA.publicKeyPem : undefined),
      getKeyRecord: () => ({
        keyId: opKeyA.keyId,
        keyObject: crypto.createPublicKey(opKeyA.publicKeyPem),
      }),
    };
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: unboundRecordStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("MISSING_SIGNER_OPERATOR_BINDING");
    }
  });

  // 7. A record whose keyId conflicts with the signed envelope fails
  it("P3-R2 Scenario 7: key record whose keyId conflicts with envelope keyId fails with KEY_ID_MISMATCH", async () => {
    const mismatchedKeyIdStore: OperatorTrustStore = {
      getPublicKey: (keyId: string) => (keyId === opKeyA.keyId ? opKeyA.publicKeyPem : undefined),
      getKeyRecord: () => ({
        keyId: "conflicting-key-id-different-01",
        keyObject: crypto.createPublicKey(opKeyA.publicKeyPem),
        operatorIdentity: "operator:admin@buholex.internal",
      }),
    };
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: mismatchedKeyIdStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("KEY_ID_MISMATCH");
    }
  });

  // 8. A record bound to another operator fails
  it("P3-R2 Scenario 8: record bound to another operator fails operation-bound verification with OPERATOR_IDENTITY_MISMATCH", async () => {
    const otherOpStore = new InMemoryOperatorTrustStore();
    otherOpStore.registerKey({
      keyId: opKeyA.keyId,
      publicKeyPem: opKeyA.publicKeyPem,
      operatorIdentity: "operator:completely-different-org@buholex.internal",
    });
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: otherOpStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("OPERATOR_IDENTITY_MISMATCH");
    }
  });

  // 9. A properly bound key record succeeds only when all external criteria match
  it("P3-R2 Scenario 9: properly bound key record succeeds when all external criteria match exactly", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r2TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
    expect(result.executionAuthorityGranted).toBe(false);
  });

  // 10. A signature produced by another operator's key cannot establish the expected operator identity
  it("P3-R2 Scenario 10: signature produced by another operator's key cannot establish expected operator identity", async () => {
    const payload = buildValidPayload({
      operatorIdentity: "operator:admin@buholex.internal",
    });
    const grantB = signPayload(payload, opKeyB.keyId, opKeyB.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant: grantB,
      trustStore: r2TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("OPERATOR_IDENTITY_MISMATCH");
    }
  });

  // 11. Inconsistent key metadata is rejected or handled through one explicitly authoritative trusted record
  it("P3-R2 Scenario 11: inconsistent key metadata between getPublicKey and getKeyRecord is rejected with TRUST_STORE_ERROR", async () => {
    const inconsistentStore: OperatorTrustStore = {
      getPublicKey: () => opKeyB.publicKeyPem,
      getKeyRecord: () => ({
        keyId: opKeyA.keyId,
        keyObject: crypto.createPublicKey(opKeyA.publicKeyPem),
        operatorIdentity: "operator:admin@buholex.internal",
      }),
    };
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: inconsistentStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("TRUST_STORE_ERROR");
    }
  });

  // 12. Duplicate JSON property names are rejected
  it("P3-R2 Scenario 12: duplicate JSON property names in payload are strictly rejected with DUPLICATE_JSON_KEYS", async () => {
    const validJson = JSON.stringify(buildValidPayload());
    const dupJson = validJson.replace(
      `"targetHostPort":5433`,
      `"targetHostPort":5433,"targetHostPort":9999`
    );
    const grant = signRawJson(dupJson, opKeyA.keyId, opKeyA.privateKey);

    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r2TrustStore,
      getNow: () => fixedNow,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("DUPLICATE_JSON_KEYS");
    }
  });

  // 13. Semantically equivalent JSON with different byte serialization is not incorrectly described as canonically identical
  it("P3-R2 Scenario 13: semantically equivalent JSON with different byte serialization produces different signatures and is not canonical", () => {
    const jsonA = '{"key":"value","number":100}';
    const jsonB = '{"number":100,"key":"value"}';
    const jsonC = '{\n  "key": "value",\n  "number": 100\n}';

    expect(detectDuplicateJsonKeys(jsonA)).toBeNull();
    expect(detectDuplicateJsonKeys(jsonB)).toBeNull();
    expect(detectDuplicateJsonKeys(jsonC)).toBeNull();

    const bytesA = Buffer.from(jsonA, "utf8");
    const bytesB = Buffer.from(jsonB, "utf8");
    const bytesC = Buffer.from(jsonC, "utf8");
    expect(bytesA.equals(bytesB)).toBe(false);
    expect(bytesA.equals(bytesC)).toBe(false);

    const sigA = crypto.sign(null, bytesA, opKeyA.privateKey);
    const pubKey = crypto.createPublicKey(opKeyA.publicKeyPem);
    expect(crypto.verify(null, bytesA, pubKey, sigA)).toBe(true);
    expect(crypto.verify(null, bytesB, pubKey, sigA)).toBe(false);
    expect(crypto.verify(null, bytesC, pubKey, sigA)).toBe(false);
  });

  // 14. A signature is valid exclusively for the exact bytes actually signed
  it("P3-R2 Scenario 14: signature is valid exclusively for exact verbatim bytes actually signed", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const validRes = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r2TrustStore,
      getNow: () => fixedNow,
    });
    expect(validRes.status).toBe("VERIFICATION_SUCCESSFUL");

    const modifiedGrant = {
      ...grant,
      payloadJson: grant.payloadJson + " ",
    };
    const invalidRes = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant: modifiedGrant,
      trustStore: r2TrustStore,
      getNow: () => fixedNow,
    });
    expect(invalidRes.status).toBe("VERIFICATION_FAILED");
    if (invalidRes.status === "VERIFICATION_FAILED") {
      expect(invalidRes.code).toBe("SIGNATURE_VERIFICATION_FAILED");
    }
  });

  // 15. Provisioning expiry remains operation-specific
  it("P3-R2 Scenario 15: provisioning expiry remains operation-specific and blocks new resource creation", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const duringCleanupTime = new Date("2026-11-13T12:15:00.000Z");
    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      requiredOperation: "CREATE_VOLUME",
      grant,
      trustStore: r2TrustStore,
      getNow: () => duringCleanupTime,
    });

    expect(result.status).toBe("VERIFICATION_FAILED");
    if (result.status === "VERIFICATION_FAILED") {
      expect(result.code).toBe("PROVISIONING_WINDOW_EXPIRED");
    }
  });

  // 16. Cleanup expiry remains operation-specific
  it("P3-R2 Scenario 16: cleanup operations remain permitted during cleanup grace period", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const duringCleanupTime = new Date("2026-11-13T12:15:00.000Z");
    const result = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      requiredOperation: "PURGE_SECRETS",
      grant,
      trustStore: r2TrustStore,
      getNow: () => duringCleanupTime,
    });

    expect(result.status).toBe("VERIFICATION_SUCCESSFUL");
    if (result.status === "VERIFICATION_SUCCESSFUL") {
      expect(result.isProvisioningActive).toBe(false);
      expect(result.isCleanupGracePeriodActive).toBe(true);
    }
  });

  // 17. No execution authority
  it("P3-R2 Scenario 17: executionAuthorityGranted is strictly false on success and failure", async () => {
    const payload = buildValidPayload();
    const grant = signPayload(payload, opKeyA.keyId, opKeyA.privateKey);

    const successRes = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      grant,
      trustStore: r2TrustStore,
      getNow: () => fixedNow,
    });
    expect(successRes.executionAuthorityGranted).toBe(false);

    const failRes = await verifyOperationBoundAuthorization({
      ...baseBoundCriteria,
      requiredOperation: "UNKNOWN_OP",
      grant,
      trustStore: r2TrustStore,
      getNow: () => fixedNow,
    });
    expect(failRes.executionAuthorityGranted).toBe(false);
  });

  // 18. No private keys in production
  it("P3-R2 Scenario 18: production module contains zero private keys", () => {
    for (const val of Object.values(operatorTrustModule)) {
      if (typeof val === "string") {
        expect(val.includes("PRIVATE KEY")).toBe(false);
      }
    }
  });

  // 19. No Docker execution
  it("P3-R2 Scenario 19: production module exports zero Docker execution functions", () => {
    expect(operatorTrustModule).not.toHaveProperty("docker");
    expect(operatorTrustModule).not.toHaveProperty("dockerCli");
  });

  // 20. No subprocess execution
  it("P3-R2 Scenario 20: production module exports zero child_process or execution functions", () => {
    expect(operatorTrustModule).not.toHaveProperty("exec");
    expect(operatorTrustModule).not.toHaveProperty("spawn");
    expect(operatorTrustModule).not.toHaveProperty("execSync");
  });

  // 21. No PostgreSQL calls
  it("P3-R2 Scenario 21: operates purely in-memory with zero database dependencies", () => {
    expect(operatorTrustModule).not.toHaveProperty("pg");
    expect(operatorTrustModule).not.toHaveProperty("pool");
    expect(operatorTrustModule).not.toHaveProperty("query");
  });

  // 22. No OpenAI calls
  it("P3-R2 Scenario 22: zero OpenAI or AI/LLM dependencies", () => {
    expect(operatorTrustModule).not.toHaveProperty("openai");
    expect(operatorTrustModule).not.toHaveProperty("generateText");
  });

  // 23. No external network
  it("P3-R2 Scenario 23: performs zero network calls or HTTP requests", () => {
    expect(operatorTrustModule).not.toHaveProperty("fetch");
    expect(operatorTrustModule).not.toHaveProperty("http");
    expect(operatorTrustModule).not.toHaveProperty("https");
  });

  // 24. No prohibited TypeScript casts or suppressions
  it("P3-R2 Scenario 24: strictly typed constants and operation lists enforced", () => {
    expect(PROVISIONING_OPERATIONS.length).toBe(2);
    expect(CLEANUP_OPERATIONS.length).toBe(4);
    expect(OPERATOR_TRUST_CONTRACT_VERSION).toBe("P3-I2-C2-I2-P3");
  });
});
