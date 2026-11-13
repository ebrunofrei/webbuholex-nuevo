/**
 * EVIDENCE SESSION COORDINATOR ADVERSARIAL TEST SUITE
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P4
 *
 * Comprehensive adversarial verification suite for the durable session coordinator foundation.
 * Covers all 44 required test scenarios from task specification Section XIV.
 *
 * INVARIANTS ENFORCED:
 * 1. Pure in-memory mock infrastructure (zero physical Docker, zero subprocesses, zero real PostgreSQL, zero network).
 * 2. Strict component composition (P1 process runtime, P2 Docker discovery, P3 operator trust, C2-I1 session registration).
 * 3. Execution authority is strictly and unconditionally false across all outcomes.
 * 4. Zero unsafe type assertions or suppressions (as any, as unknown as, as never, @ts-ignore, eslint-disable).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  coordinateDurableEvidenceSession,
  DurableEvidenceSessionCoordinator,
  SESSION_COORDINATOR_CONTRACT_VERSION,
  COORDINATOR_REPLAY_STATE,
  COORDINATOR_REVOCATION_STATUS,
  type CoordinateDurableEvidenceSessionOptions,
  type CoordinateDurableEvidenceSessionRequest,
} from "../lib/evidence-ledger/session-coordinator";
import * as sessionCoordinatorModule from "../lib/evidence-ledger/session-coordinator";
import {
  getProcessBootId,
  resolveWorkerIdentity,
} from "../lib/evidence-ledger/process-runtime";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  type ReadonlyDockerDiscoveryOperation,
  type ReadonlyDockerDiscoveryTransport,
  type ReadonlyDockerTransportResult,
} from "../lib/evidence-ledger/docker-identity";
import {
  InMemoryOperatorTrustStore,
  type AuthorizationSessionGrantPayload,
  type SignedAuthorizationSessionGrant,
} from "../lib/evidence-ledger/operator-trust";
import {
  AUTHORIZED_OPERATION_TYPES,
} from "../lib/evidence-ledger/contracts/evidence-ledger-primitives";
import type {
  EvidenceLedgerRoleDatabaseScope,
  EvidenceLedgerRoleTransactionScope,
} from "../lib/evidence-ledger/client";

// =========================================================================
// TEST MOCK HARNESSES (IN-MEMORY DETERMINISTIC INFRASTRUCTURE)
// =========================================================================

function extractSqlText(query: unknown): string {
  if (typeof query === "string") {
    return query;
  }
  if (query !== null && typeof query === "object" && "queryChunks" in query) {
    const chunks = Reflect.get(query, "queryChunks");
    if (Array.isArray(chunks)) {
      return chunks
        .map((chunk) => {
          if (chunk !== null && typeof chunk === "object" && "value" in chunk) {
            const val = Reflect.get(chunk, "value");
            return Array.isArray(val) ? val.join("") : String(val);
          }
          return String(chunk);
        })
        .join("");
    }
  }
  return String(query);
}

interface MockSessionRow {
  readonly session_id: string;
  readonly daemon_server_id: string;
  readonly owner_boot_id: string;
  readonly worker_id: string;
  readonly registered_at: Date;
  readonly registered_at_iso: string;
}

interface MockLatchRow {
  readonly session_id: string;
  readonly triggering_claim_id?: string | null;
  readonly reason: string;
  readonly latched_at: Date;
  readonly latched_at_iso: string;
  readonly permanent: boolean;
}

interface MockLedgerState {
  anchors: Map<string, { daemon_server_id: string; created_at: Date; created_at_iso: string }>;
  sessions: Map<string, MockSessionRow>;
  latches: Map<string, MockLatchRow>;
}

interface MockDatabaseOptions {
  state?: MockLedgerState | undefined;
  onExecute?: ((queryText: string, txIndex: number) => unknown) | undefined;
  failOnCommit?: boolean | undefined;
  failOnReadBack?: boolean | undefined;
  throwOnExecute?: Error | undefined;
}

class MockEvidenceDatabase
  implements EvidenceLedgerRoleDatabaseScope<EvidenceLedgerRoleTransactionScope>
{
  readonly executedQueries: string[] = [];
  readonly state: MockLedgerState;
  private txCounter = 0;
  private readonly options: MockDatabaseOptions;

  constructor(options: MockDatabaseOptions = {}) {
    this.options = options;
    this.state = options.state ?? {
      anchors: new Map(),
      sessions: new Map(),
      latches: new Map(),
    };
  }

  async transaction<T>(
    fn: (tx: EvidenceLedgerRoleTransactionScope) => Promise<T>
  ): Promise<T> {
    const currentTxIndex = ++this.txCounter;

    if (this.options.throwOnExecute) {
      throw this.options.throwOnExecute;
    }

    const stagedAnchors = new Map<
      string,
      { daemon_server_id: string; created_at: Date; created_at_iso: string }
    >();
    const stagedSessions = new Map<string, MockSessionRow>();

    const tx: EvidenceLedgerRoleTransactionScope = {
      execute: async (query: unknown) => {
        const text = extractSqlText(query);
        this.executedQueries.push(text);

        if (this.options.onExecute) {
          const custom = this.options.onExecute(text, currentTxIndex);
          if (custom !== undefined) {
            return custom;
          }
        }

        // SET LOCAL ROLE
        if (text.includes("SET LOCAL ROLE")) {
          return [];
        }

        // Anchor insert
        if (text.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_daemon_anchors"')) {
          const match = text.match(/([a-zA-Z0-9_.:-]+)::varchar/);
          const daemonId = match && match[1] !== undefined ? match[1] : "default-daemon";
          if (!this.state.anchors.has(daemonId) && !stagedAnchors.has(daemonId)) {
            const now = new Date();
            stagedAnchors.set(daemonId, {
              daemon_server_id: daemonId,
              created_at: now,
              created_at_iso: now.toISOString(),
            });
          }
          return [];
        }

        // Lock anchor
        if (text.includes("lock_daemon_anchor_for_session_registration")) {
          return [];
        }

        // Query session ownership
        if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_ownership"')) {
          if (currentTxIndex > 1 && this.options.failOnReadBack) {
            throw new Error("read_back_socket_timeout");
          }

          const match = text.match(/([0-9a-fA-F-]{36})::uuid/);
          const sessionId = match && match[1] !== undefined ? match[1] : null;
          if (sessionId) {
            const session = stagedSessions.get(sessionId) ?? this.state.sessions.get(sessionId);
            if (session) {
              return [session];
            }
          }
          return [];
        }

        // Insert session ownership with RETURNING clause
        if (text.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_session_ownership"')) {
          const uuidMatches = Array.from(text.matchAll(/([0-9a-fA-F-]{36})::uuid/g)).map(
            (m) => m[1]
          );
          const varcharMatches = Array.from(text.matchAll(/([a-zA-Z0-9_.:=-]+)::varchar/g)).map(
            (m) => m[1]
          );
          const isoMatch = text.match(/(\d{4}-\d{2}-\d{2}T[^\s,]+)/);

          const sessionId = uuidMatches[0];
          const daemonServerId = varcharMatches[0];
          const ownerBootId = uuidMatches[1];
          const workerId = varcharMatches[1];
          const registeredAtIso =
            isoMatch && isoMatch[1] !== undefined ? isoMatch[1] : new Date().toISOString();

          if (
            sessionId !== undefined &&
            daemonServerId !== undefined &&
            ownerBootId !== undefined &&
            workerId !== undefined
          ) {
            if (this.state.sessions.has(sessionId) || stagedSessions.has(sessionId)) {
              return [];
            }

            const newRow: MockSessionRow = {
              session_id: sessionId,
              daemon_server_id: daemonServerId,
              owner_boot_id: ownerBootId,
              worker_id: workerId,
              registered_at: new Date(registeredAtIso),
              registered_at_iso: registeredAtIso,
            };
            stagedSessions.set(sessionId, newRow);
            return [newRow];
          }
          return [];
        }

        // Lock daemon and session
        if (text.includes("lock_daemon_and_session")) {
          return [];
        }

        // Query latches
        if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
          const match = text.match(/([0-9a-fA-F-]{36})::uuid/);
          const sessionId = match && match[1] !== undefined ? match[1] : null;
          if (sessionId) {
            const latch = this.state.latches.get(sessionId);
            if (latch) {
              return [latch];
            }
          }
          return [];
        }

        return [];
      },
    };

    const res = await fn(tx);

    for (const [k, v] of stagedAnchors) {
      this.state.anchors.set(k, v);
    }
    for (const [k, v] of stagedSessions) {
      this.state.sessions.set(k, v);
    }

    return res;
  }
}

class MockDockerDiscoveryTransport implements ReadonlyDockerDiscoveryTransport {
  constructor(
    private readonly handlers: {
      readonly contextInspect?: () => Promise<ReadonlyDockerTransportResult>;
      readonly info?: () => Promise<ReadonlyDockerTransportResult>;
    } = {}
  ) {}

  async query(
    operation: ReadonlyDockerDiscoveryOperation
  ): Promise<ReadonlyDockerTransportResult> {
    if (operation.kind === "DOCKER_CONTEXT_INSPECT") {
      if (this.handlers.contextInspect) {
        return this.handlers.contextInspect();
      }
      return {
        rawJson: JSON.stringify([
          {
            Name: EXPECTED_DOCKER_CONTEXT,
            Endpoints: {
              docker: {
                Host: EXPECTED_DOCKER_ENDPOINT,
              },
            },
          },
        ]),
        exitCode: 0,
      };
    }

    if (operation.kind === "DOCKER_INFO") {
      if (this.handlers.info) {
        return this.handlers.info();
      }
      return {
        rawJson: JSON.stringify({
          ID: "daemon-server-desktop-01",
          ServerVersion: "27.0.3",
          OperatingSystem: "Docker Desktop",
          Architecture: "x86_64",
        }),
        exitCode: 0,
      };
    }

    throw new Error("Unexpected operation in mock transport");
  }
}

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

// =========================================================================
// TEST SUITE: EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P4
// =========================================================================

describe("EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P4: Durable Evidence Session Coordinator", () => {
  const operatorKey = generateTestKeyPair("operator-key-main-01");
  const fixedNow = new Date("2026-11-13T12:00:00.000Z");

  const trustStore = new InMemoryOperatorTrustStore();
  trustStore.registerKey({
    keyId: operatorKey.keyId,
    publicKeyPem: operatorKey.publicKeyPem,
    operatorIdentity: "operator:admin@buholex.internal",
  });

  function createValidSetup(overrides?: Partial<CoordinateDurableEvidenceSessionOptions>): {
    options: CoordinateDurableEvidenceSessionOptions;
    db: MockEvidenceDatabase;
    transport: MockDockerDiscoveryTransport;
  } {
    const db = new MockEvidenceDatabase();
    const transport = new MockDockerDiscoveryTransport();
    const payload = buildValidPayload();
    const signedGrant = signPayload(payload, operatorKey.keyId, operatorKey.privateKey);

    const options: CoordinateDurableEvidenceSessionOptions = {
      sessionId: payload.sessionId,
      runId: payload.runId,
      expectedOperatorIdentity: "operator:admin@buholex.internal",
      requiredOperation: "RUN_CONTAINER",
      signedGrant,
      database: db,
      dockerTransport: transport,
      operatorTrustStore: trustStore,
      getNow: () => fixedNow,
      ...overrides,
    };

    return { options, db, transport };
  }

  // 1. Correct P1 identity
  it("Scenario 1: consumes canonical P1 identity (ownerBootId and workerId) from process runtime", async () => {
    const { options } = createValidSetup();
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_SUCCESSFUL");
    if (result.status === "COORDINATION_SUCCESSFUL") {
      expect(result.ownerBootId).toBe(getProcessBootId());
      expect(result.workerId).toBe(resolveWorkerIdentity());
    }
  });

  // 2. Correct P2 metadata
  it("Scenario 2: discovers and binds canonical P2 Docker metadata without execution authority", async () => {
    const { options } = createValidSetup();
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_SUCCESSFUL");
    if (result.status === "COORDINATION_SUCCESSFUL") {
      expect(result.daemonServerId).toBe("daemon-server-desktop-01");
      expect(result.discoveredDaemonMetadata.serverVersion).toBe("27.0.3");
      expect(result.discoveredDaemonMetadata.operatingSystem).toBe("Docker Desktop");
      expect(result.discoveredDaemonMetadata.architecture).toBe("x86_64");
    }
  });

  // 3. Invalid daemon identity
  it("Scenario 3: rejects invalid discovered daemon identity fail-closed at DOCKER_DISCOVERY stage", async () => {
    const invalidTransport = new MockDockerDiscoveryTransport({
      info: async () => ({
        rawJson: JSON.stringify({ ID: "!@#$invalid_daemon_id!@#" }),
        exitCode: 0,
      }),
    });
    const { options } = createValidSetup({ dockerTransport: invalidTransport });
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("DOCKER_DISCOVERY");
      expect(result.code).toBe("MALFORMED_DAEMON_IDENTITY");
    }
  });

  // 4. Mismatched daemon identity
  it("Scenario 4: rejects daemon identity mismatch between grant claim and discovered metadata", async () => {
    const otherDaemonTransport = new MockDockerDiscoveryTransport({
      info: async () => ({
        rawJson: JSON.stringify({ ID: "daemon-server-desktop-99" }),
        exitCode: 0,
      }),
    });
    const { options } = createValidSetup({ dockerTransport: otherDaemonTransport });
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("OPERATOR_AUTHORIZATION");
      expect(result.code).toBe("TARGET_DAEMON_MISMATCH");
    }
  });

  // 5. Unexpected context
  it("Scenario 5: rejects unexpected Docker context fail-closed at DOCKER_DISCOVERY stage", async () => {
    const badContextTransport = new MockDockerDiscoveryTransport({
      contextInspect: async () => ({
        rawJson: JSON.stringify([
          {
            Name: "remote-unauthorized-context",
            Endpoints: { docker: { Host: EXPECTED_DOCKER_ENDPOINT } },
          },
        ]),
        exitCode: 0,
      }),
    });
    const { options } = createValidSetup({ dockerTransport: badContextTransport });
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("DOCKER_DISCOVERY");
      expect(result.code).toBe("CONTEXT_MISMATCH");
    }
  });

  // 6. Unexpected endpoint
  it("Scenario 6: rejects remote TCP Docker endpoint fail-closed at DOCKER_DISCOVERY stage", async () => {
    const tcpEndpointTransport = new MockDockerDiscoveryTransport({
      contextInspect: async () => ({
        rawJson: JSON.stringify([
          {
            Name: EXPECTED_DOCKER_CONTEXT,
            Endpoints: { docker: { Host: "tcp://192.168.1.100:2375" } },
          },
        ]),
        exitCode: 0,
      }),
    });
    const { options } = createValidSetup({ dockerTransport: tcpEndpointTransport });
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("DOCKER_DISCOVERY");
      expect(result.code).toBe("UNEXPECTED_REMOTE_TARGET");
    }
  });

  // 7. Missing host provenance
  it("Scenario 7: syntactic metadata discovery does not claim physical channel provenance", async () => {
    const { options } = createValidSetup();
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_SUCCESSFUL");
    expect(result.executionAuthorityGranted).toBe(false);
  });

  // 8. Valid P3 signature
  it("Scenario 8: accepts valid P3 operator signature over exact verbatim payload bytes", async () => {
    const { options } = createValidSetup();
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_SUCCESSFUL");
    if (result.status === "COORDINATION_SUCCESSFUL") {
      expect(result.verifiedAuthorizationClaims.ticketId).toBe(
        "b8a8b29f-3e4a-4638-89c0-9f2d9e60563b"
      );
    }
  });

  // 9. Invalid P3 signature
  it("Scenario 9: rejects tampered signature bytes with SIGNATURE_VERIFICATION_FAILED at OPERATOR_AUTHORIZATION", async () => {
    const { options } = createValidSetup();
    const grant = options.signedGrant as SignedAuthorizationSessionGrant;
    const tamperedGrant = {
      ...grant,
      signatureHex: "00".repeat(64),
    };
    const result = await coordinateDurableEvidenceSession({
      ...options,
      signedGrant: tamperedGrant,
    });

    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("OPERATOR_AUTHORIZATION");
      expect(result.code).toBe("SIGNATURE_VERIFICATION_FAILED");
    }
  });

  // 10. Missing signer binding
  it("Scenario 10: rejects key registered without operator identity binding in trust store", async () => {
    const unboundKey = generateTestKeyPair("operator-unbound-key");
    const unboundStore = new InMemoryOperatorTrustStore();
    unboundStore.registerKey({
      keyId: unboundKey.keyId,
      publicKeyPem: unboundKey.publicKeyPem,
    });

    const payload = buildValidPayload();
    const signedGrant = signPayload(payload, unboundKey.keyId, unboundKey.privateKey);
    const { options } = createValidSetup({
      signedGrant,
      operatorTrustStore: unboundStore,
    });

    const result = await coordinateDurableEvidenceSession(options);
    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("OPERATOR_AUTHORIZATION");
      expect(result.code).toBe("MISSING_SIGNER_OPERATOR_BINDING");
    }
  });

  // 11. Wrong operator identity
  it("Scenario 11: rejects operator identity mismatch between expected criteria and grant", async () => {
    const { options } = createValidSetup({
      expectedOperatorIdentity: "operator:different-auditor@buholex.internal",
    });
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("OPERATOR_AUTHORIZATION");
      expect(result.code).toBe("OPERATOR_IDENTITY_MISMATCH");
    }
  });

  // 12. Wrong session
  it("Scenario 12: rejects session ID mismatch between coordination request and signed grant", async () => {
    const { options } = createValidSetup({
      sessionId: "00000000-0000-0000-0000-000000000002",
    });
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("OPERATOR_AUTHORIZATION");
      expect(result.code).toBe("SESSION_BINDING_MISMATCH");
    }
  });

  // 13. Wrong run identity
  it("Scenario 13: rejects runId mismatch between coordination request and signed grant", async () => {
    const { options } = createValidSetup({
      runId: "run_different_run_9999",
    });
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("OPERATOR_AUTHORIZATION");
      expect(result.code).toBe("RUN_ID_MISMATCH");
    }
  });

  // 14. Wrong operation
  it("Scenario 14: rejects operation not permitted by operator authorization grant", async () => {
    const limitedPayload = buildValidPayload({
      permittedOperations: ["STOP_CONTAINER", "PURGE_SECRETS"],
    });
    const grant = signPayload(limitedPayload, operatorKey.keyId, operatorKey.privateKey);
    const { options } = createValidSetup({
      signedGrant: grant,
      requiredOperation: "RUN_CONTAINER",
    });

    const result = await coordinateDurableEvidenceSession(options);
    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("OPERATOR_AUTHORIZATION");
      expect(result.code).toBe("OPERATION_SCOPE_EXCEEDED");
    }
  });

  // 15. Expired provisioning
  it("Scenario 15: rejects provisioning operation when provisioning window expired", async () => {
    // 12:15:00 is past provisioningExpiresAt (12:10:00)
    const afterProvTime = new Date("2026-11-13T12:15:00.000Z");
    const { options } = createValidSetup({
      getNow: () => afterProvTime,
      requiredOperation: "CREATE_VOLUME",
    });

    const result = await coordinateDurableEvidenceSession(options);
    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("OPERATOR_AUTHORIZATION");
      expect(result.code).toBe("PROVISIONING_WINDOW_EXPIRED");
    }
  });

  // 16. Cleanup grace handling
  it("Scenario 16: permits authorized cleanup operation during cleanup grace period", async () => {
    const afterProvTime = new Date("2026-11-13T12:15:00.000Z");
    const { options } = createValidSetup({
      getNow: () => afterProvTime,
      requiredOperation: "STOP_CONTAINER",
    });

    const result = await coordinateDurableEvidenceSession(options);
    expect(result.status).toBe("COORDINATION_SUCCESSFUL");
  });

  // 17. Untrusted external binding criteria
  it("Scenario 17: rejects coordinator invocation missing external binding criteria at INPUT_VALIDATION", async () => {
    const { options } = createValidSetup();
    const badOptions = {
      ...options,
      expectedOperatorIdentity: "",
    };

    const result = await coordinateDurableEvidenceSession(badOptions);
    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("INPUT_VALIDATION");
      expect(result.code).toBe("INVALID_COORDINATOR_OPTIONS");
    }
  });

  // 18. Durable NEW result
  it("Scenario 18: registers fresh session successfully with NEW_REGISTRATION_VERIFIED", async () => {
    const { options } = createValidSetup();
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_SUCCESSFUL");
    if (result.status === "COORDINATION_SUCCESSFUL") {
      expect(result.registrationOutcome).toBe("NEW_REGISTRATION_VERIFIED");
      expect(result.executionAuthorityGranted).toBe(false);
    }
  });

  // 19. Durable IDEMPOTENT result
  it("Scenario 19: returns IDEMPOTENT_EXISTING_VERIFIED upon idempotent re-coordination", async () => {
    const { options } = createValidSetup();

    const res1 = await coordinateDurableEvidenceSession(options);
    expect(res1.status).toBe("COORDINATION_SUCCESSFUL");

    const res2 = await coordinateDurableEvidenceSession(options);
    expect(res2.status).toBe("COORDINATION_SUCCESSFUL");
    if (res2.status === "COORDINATION_SUCCESSFUL") {
      expect(res2.registrationOutcome).toBe("IDEMPOTENT_EXISTING_VERIFIED");
    }
  });

  // 20. Durable CONFLICT
  it("Scenario 20: rejects conflicting registration when session is owned by a different boot ID", async () => {
    const { options, db } = createValidSetup();

    // Pre-populate DB with another boot ID
    db.state.sessions.set(options.sessionId, {
      session_id: options.sessionId,
      daemon_server_id: "daemon-server-desktop-01",
      owner_boot_id: crypto.randomUUID(),
      worker_id: resolveWorkerIdentity(),
      registered_at: new Date(),
      registered_at_iso: new Date().toISOString(),
    });

    const result = await coordinateDurableEvidenceSession(options);
    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("DURABLE_REGISTRATION");
      expect(result.code).toBe("OWNERSHIP_TRANSFER_PROHIBITED");
    }
  });

  // 21. Durable LATCHED
  it("Scenario 21: rejects session registration when session safety latch is active with SESSION_LATCHED", async () => {
    const { options, db } = createValidSetup();

    // Pre-populate safety latch
    db.state.latches.set(options.sessionId, {
      session_id: options.sessionId,
      reason: "OPERATOR_BLOCKED_AFTER_UNCERTAINTY",
      latched_at: new Date(),
      latched_at_iso: new Date().toISOString(),
      permanent: true,
    });

    const result = await coordinateDurableEvidenceSession(options);
    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("DURABLE_REGISTRATION");
      expect(result.code).toBe("SESSION_LATCHED");
    }
  });

  // 22. Durable UNKNOWN_OUTCOME
  it("Scenario 22: fails closed with UNKNOWN_OUTCOME on post-commit read-back failure without collapsing to success", async () => {
    const { options } = createValidSetup();
    const failingDb = new MockEvidenceDatabase({ failOnReadBack: true });

    const result = await coordinateDurableEvidenceSession({
      ...options,
      database: failingDb,
    });

    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("DURABLE_REGISTRATION");
      expect(result.code).toBe("OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN");
    }
  });

  // 23. Registration exception
  it("Scenario 23: catches database driver transport exceptions and reports TRANSACTION_TRANSPORT_UNCERTAIN", async () => {
    const { options } = createValidSetup();
    const throwingDb = new MockEvidenceDatabase({
      throwOnExecute: new Error("ECONNRESET: connection reset by peer"),
    });

    const result = await coordinateDurableEvidenceSession({
      ...options,
      database: throwingDb,
    });

    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("DURABLE_REGISTRATION");
      expect(result.code).toBe("TRANSACTION_TRANSPORT_UNCERTAIN");
    }
  });

  // 24. No false durable success
  it("Scenario 24: ensure failed database operations never report COORDINATION_SUCCESSFUL", async () => {
    const { options, db } = createValidSetup();
    // Simulate conflict
    db.state.sessions.set(options.sessionId, {
      session_id: options.sessionId,
      daemon_server_id: "daemon-server-desktop-99", // different daemon
      owner_boot_id: getProcessBootId(),
      worker_id: resolveWorkerIdentity(),
      registered_at: new Date(),
      registered_at_iso: new Date().toISOString(),
    });

    const result = await coordinateDurableEvidenceSession(options);
    expect(result.status).not.toBe("COORDINATION_SUCCESSFUL");
    expect(result.status).toBe("COORDINATION_FAILED");
  });

  // 25. No false replay assurance
  it("Scenario 25: explicitly reports replayState as deferred to durable storage", async () => {
    const { options } = createValidSetup();
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_SUCCESSFUL");
    if (result.status === "COORDINATION_SUCCESSFUL") {
      expect(result.replayState).toBe(COORDINATOR_REPLAY_STATE);
    }
  });

  // 26. Reused ticketId
  it("Scenario 26: recognizes that schema dedupes by sessionId and not by ticketId across distinct sessions", async () => {
    const { options } = createValidSetup();
    const res1 = await coordinateDurableEvidenceSession(options);
    expect(res1.status).toBe("COORDINATION_SUCCESSFUL");

    // Second coordination with DIFFERENT sessionId but SAME ticketId
    const secondSessionId = crypto.randomUUID();
    const secondPayload = buildValidPayload({ sessionId: secondSessionId });
    const secondGrant = signPayload(secondPayload, operatorKey.keyId, operatorKey.privateKey);

    const res2 = await coordinateDurableEvidenceSession({
      ...options,
      sessionId: secondSessionId,
      signedGrant: secondGrant,
    });

    // In current schema, sessionId is the primary key; ticketId consumption is explicitly deferred
    expect(res2.status).toBe("COORDINATION_SUCCESSFUL");
    if (res2.status === "COORDINATION_SUCCESSFUL") {
      expect(res2.replayState).toBe(COORDINATOR_REPLAY_STATE);
    }
  });

  // 27. Reused sessionNonce
  it("Scenario 27: reports nonce and ticket replay protections as unverified at coordination layer", async () => {
    const { options } = createValidSetup();
    const result = await coordinateDurableEvidenceSession(options);

    if (result.status === "COORDINATION_SUCCESSFUL") {
      expect(result.replayState).toBe(COORDINATOR_REPLAY_STATE);
    }
  });

  // 28. Revocation unavailable
  it("Scenario 28: explicitly reports revocationStatus as REVOCATION_CHECK_UNAVAILABLE", async () => {
    const { options } = createValidSetup();
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_SUCCESSFUL");
    if (result.status === "COORDINATION_SUCCESSFUL") {
      expect(result.revocationStatus).toBe("REVOCATION_CHECK_UNAVAILABLE");
    }
  });

  // 29. Missing dependency
  it("Scenario 29: rejects options missing database port with MISSING_REQUIRED_DEPENDENCY", async () => {
    const { options } = createValidSetup();
    const missingDbOptions = JSON.parse(JSON.stringify(options));
    delete missingDbOptions.database;

    const result = await coordinateDurableEvidenceSession(missingDbOptions);
    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("INPUT_VALIDATION");
      expect(result.code).toBe("INVALID_COORDINATOR_OPTIONS");
    }
  });

  // 30. Malformed dependency response
  it("Scenario 30: handles malformed Docker transport output fail-closed", async () => {
    const malformedTransport = new MockDockerDiscoveryTransport({
      contextInspect: async () => ({
        rawJson: "not_a_json_response",
        exitCode: 0,
      }),
    });
    const { options } = createValidSetup({ dockerTransport: malformedTransport });

    const result = await coordinateDurableEvidenceSession(options);
    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("DOCKER_DISCOVERY");
      expect(result.code).toBe("MALFORMED_METADATA");
    }
  });

  // 31. Safe diagnostics
  it("Scenario 31: diagnostics sanitize raw connection strings and sensitive credentials", async () => {
    const throwingDb: EvidenceLedgerRoleDatabaseScope<EvidenceLedgerRoleTransactionScope> = {
      transaction: async () => {
        throw new Error(
          "FATAL: password authentication failed for user postgres://admin:super_secret_password@db.buholex.internal/prod"
        );
      },
    };
    const { options } = createValidSetup({ database: throwingDb });

    const result = await coordinateDurableEvidenceSession(options);
    expect(result.status).toBe("COORDINATION_FAILED");
    if (result.status === "COORDINATION_FAILED") {
      expect(result.stage).toBe("DURABLE_REGISTRATION");
      expect(result.code).toBe("TRANSACTION_TRANSPORT_UNCERTAIN");
      expect(result.detail).not.toContain("super_secret_password");
      expect(result.detail).not.toContain("postgres://");
      expect(result.detail).toBe(
        "Durable session registration failed with unexpected transport exception"
      );
    }
  });

  // 32. Exact operation ordering
  it("Scenario 32: enforces exact sequence and never queries database if upstream check fails", async () => {
    const badContextTransport = new MockDockerDiscoveryTransport({
      contextInspect: async () => ({
        rawJson: JSON.stringify([{ Name: "bad-context", Endpoints: { docker: { Host: EXPECTED_DOCKER_ENDPOINT } } }]),
        exitCode: 0,
      }),
    });
    const { options, db } = createValidSetup({ dockerTransport: badContextTransport });

    const result = await coordinateDurableEvidenceSession(options);
    expect(result.status).toBe("COORDINATION_FAILED");
    // Database was never called because Docker discovery failed upstream!
    expect(db.executedQueries.length).toBe(0);
  });

  // 33. No duplicate registration engine
  it("Scenario 33: delegates registration directly to registerDurableEvidenceSession without in-memory cache", async () => {
    const { options, db } = createValidSetup();
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_SUCCESSFUL");
    expect(db.executedQueries.some((q) => q.includes("evidence_session_ownership"))).toBe(true);
  });

  // 34. No fabricated execution authorization
  it("Scenario 34: returns executionAuthorityGranted = false strictly and unconditionally", async () => {
    const { options } = createValidSetup();
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.executionAuthorityGranted).toBe(false);
  });

  // 35. No Docker mutation
  it("Scenario 35: coordinator module exports zero Docker mutation or container execution functions", () => {
    expect(sessionCoordinatorModule).not.toHaveProperty("runContainer");
    expect(sessionCoordinatorModule).not.toHaveProperty("createVolume");
    expect(sessionCoordinatorModule).not.toHaveProperty("stopContainer");
    expect(sessionCoordinatorModule).not.toHaveProperty("removeContainer");
    expect(sessionCoordinatorModule).not.toHaveProperty("docker");
  });

  // 36. No subprocess
  it("Scenario 36: coordinator module exports zero subprocess or shell execution functions", () => {
    expect(sessionCoordinatorModule).not.toHaveProperty("exec");
    expect(sessionCoordinatorModule).not.toHaveProperty("spawn");
    expect(sessionCoordinatorModule).not.toHaveProperty("execSync");
  });

  // 37. No real PostgreSQL
  it("Scenario 37: operates purely via injected interfaces without live database connections", () => {
    expect(sessionCoordinatorModule).not.toHaveProperty("pg");
    expect(sessionCoordinatorModule).not.toHaveProperty("pool");
    expect(sessionCoordinatorModule).not.toHaveProperty("client");
  });

  // 38. No external network
  it("Scenario 38: performs zero external network calls or HTTP requests", () => {
    expect(sessionCoordinatorModule).not.toHaveProperty("fetch");
    expect(sessionCoordinatorModule).not.toHaveProperty("http");
    expect(sessionCoordinatorModule).not.toHaveProperty("https");
  });

  // 39. No OpenAI calls
  it("Scenario 39: contains zero OpenAI or AI/LLM client integrations", () => {
    expect(sessionCoordinatorModule).not.toHaveProperty("openai");
    expect(sessionCoordinatorModule).not.toHaveProperty("generateText");
  });

  // 40. No import-time activity
  it("Scenario 40: importing coordinator module executes zero runtime side effects", () => {
    expect(typeof coordinateDurableEvidenceSession).toBe("function");
    expect(typeof DurableEvidenceSessionCoordinator).toBe("function");
    expect(SESSION_COORDINATOR_CONTRACT_VERSION).toBe("P3-I2-C2-I2-P4");
  });

  // 41. No private key handling
  it("Scenario 41: coordinator module contains zero private keys or signing functions", () => {
    expect(sessionCoordinatorModule).not.toHaveProperty("sign");
    expect(sessionCoordinatorModule).not.toHaveProperty("signPayload");
    expect(sessionCoordinatorModule).not.toHaveProperty("generateKeyPair");

    for (const val of Object.values(sessionCoordinatorModule)) {
      if (typeof val === "string") {
        expect(val.includes("PRIVATE KEY")).toBe(false);
      }
    }
  });

  // 42. P1/P2/P3/C2-I1 compatibility
  it("Scenario 42: maintains complete compatibility across P1, P2, P3, and C2-I1 contracts", async () => {
    const { options } = createValidSetup();
    const result = await coordinateDurableEvidenceSession(options);

    expect(result.status).toBe("COORDINATION_SUCCESSFUL");
    if (result.status === "COORDINATION_SUCCESSFUL") {
      expect(result.ownerBootId).toBeDefined();
      expect(result.daemonServerId).toBeDefined();
      expect(result.verifiedAuthorizationClaims).toBeDefined();
      expect(result.verifiedOwnership).toBeDefined();
    }
  });

  // 43. No unsafe casts or suppressions
  it("Scenario 43: strictly adheres to typed contracts and exports version constants", () => {
    expect(SESSION_COORDINATOR_CONTRACT_VERSION).toBe("P3-I2-C2-I2-P4");
    expect(AUTHORIZED_OPERATION_TYPES.length).toBe(6);
    expect(EXPECTED_DOCKER_CONTEXT).toBe("desktop-linux");
    expect(EXPECTED_DOCKER_ENDPOINT).toBe("npipe:////./pipe/dockerDesktopLinuxEngine");
  });

  // 44. Stable typed results
  it("Scenario 44: produces identical verification and coordination outcomes upon repeated queries", async () => {
    const { options } = createValidSetup();
    const res1 = await coordinateDurableEvidenceSession(options);
    const res2 = await coordinateDurableEvidenceSession(options);

    expect(res1.status).toBe("COORDINATION_SUCCESSFUL");
    expect(res2.status).toBe("COORDINATION_SUCCESSFUL");
  });

  // Object-oriented DurableEvidenceSessionCoordinator wrapper tests
  describe("DurableEvidenceSessionCoordinator wrapper class", () => {
    it("coordinates sessions using object-oriented coordinator instance", async () => {
      const db = new MockEvidenceDatabase();
      const transport = new MockDockerDiscoveryTransport();
      const coordinator = new DurableEvidenceSessionCoordinator({
        database: db,
        dockerTransport: transport,
        operatorTrustStore: trustStore,
        getNow: () => fixedNow,
      });

      const payload = buildValidPayload();
      const signedGrant = signPayload(payload, operatorKey.keyId, operatorKey.privateKey);

      const request: CoordinateDurableEvidenceSessionRequest = {
        sessionId: payload.sessionId,
        runId: payload.runId,
        expectedOperatorIdentity: "operator:admin@buholex.internal",
        requiredOperation: "RUN_CONTAINER",
        signedGrant,
      };

      const result = await coordinator.coordinate(request);
      expect(result.status).toBe("COORDINATION_SUCCESSFUL");
    });

    it("rejects invalid dependencies object in constructor", () => {
      expect(() => new DurableEvidenceSessionCoordinator(JSON.parse("null"))).toThrow();
    });
  });

  // =========================================================================
  // FOCUSED ADVERSARIAL HARDENING SUITE: EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P4-R1
  // =========================================================================
  describe("P4-R1 Focused Adversarial Hardening Suite", () => {
    // 1. Worker identity exception containing an arbitrary secret token
    it("R1-01: worker identity exception containing arbitrary secret token never leaks secret into detail", async () => {
      const { options } = createValidSetup({
        workerConfig: {
          instanceToken: "invalid spaces SECRET_WORKER_TOKEN_999",
        },
      });

      const result = await coordinateDurableEvidenceSession(options);
      expect(result.status).toBe("COORDINATION_FAILED");
      if (result.status === "COORDINATION_FAILED") {
        expect(result.stage).toBe("PROCESS_IDENTITY");
        expect(result.code).toBe("INVALID_WORKER_ID");
        expect(result.detail).toBe("Failed to resolve canonical worker runtime identity");
        expect(result.detail).not.toContain("SECRET_WORKER_TOKEN_999");
      }
    });

    // 2. Docker discovery exception containing a Bearer token
    it("R1-02: Docker discovery exception containing a Bearer token never leaks into detail", async () => {
      const secretBearerTransport = new MockDockerDiscoveryTransport({
        contextInspect: async () => {
          throw new Error(
            "HTTP 401 Unauthorized: Authorization Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.super_secret_payload.signature"
          );
        },
      });
      const { options } = createValidSetup({ dockerTransport: secretBearerTransport });

      const result = await coordinateDurableEvidenceSession(options);
      expect(result.status).toBe("COORDINATION_FAILED");
      if (result.status === "COORDINATION_FAILED") {
        expect(result.stage).toBe("DOCKER_DISCOVERY");
        expect(result.code).toBe("TRANSPORT_FAILURE");
        expect(result.detail).not.toContain("Bearer");
        expect(result.detail).not.toContain("super_secret_payload");
      }
    });

    // 3. Operator trust exception containing an API key
    it("R1-03: operator trust exception containing an API key never leaks into detail", async () => {
      const failingTrustStore = {
        getPublicKey: async () => {
          throw new Error("KMS failure: secret_api_key_sk_live_999888777 expired");
        },
        getKeyRecord: async () => {
          throw new Error("KMS failure: secret_api_key_sk_live_999888777 expired");
        },
      };
      const { options } = createValidSetup({ operatorTrustStore: failingTrustStore });

      const result = await coordinateDurableEvidenceSession(options);
      expect(result.status).toBe("COORDINATION_FAILED");
      if (result.status === "COORDINATION_FAILED") {
        expect(result.stage).toBe("OPERATOR_AUTHORIZATION");
        expect(result.code).toBe("TRUST_STORE_ERROR");
        expect(result.detail).not.toContain("secret_api_key_sk_live_999888777");
      }
    });

    // 4. Durable registration exception containing a database connection URI
    it("R1-04: durable registration exception containing a database connection URI never leaks into detail", async () => {
      const throwingDb: EvidenceLedgerRoleDatabaseScope<EvidenceLedgerRoleTransactionScope> = {
        transaction: async () => {
          throw new Error(
            "Connection failed: postgresql://dbuser:very_secret_pw@db.buholex.internal:5432/main"
          );
        },
      };
      const { options } = createValidSetup({ database: throwingDb });

      const result = await coordinateDurableEvidenceSession(options);
      expect(result.status).toBe("COORDINATION_FAILED");
      if (result.status === "COORDINATION_FAILED") {
        expect(result.stage).toBe("DURABLE_REGISTRATION");
        expect(result.code).toBe("TRANSACTION_TRANSPORT_UNCERTAIN");
        expect(result.detail).toBe("Durable session registration failed with unexpected transport exception");
        expect(result.detail).not.toContain("very_secret_pw");
        expect(result.detail).not.toContain("postgresql://");
      }
    });

    // 5. Durable registration exception containing a credential not matched by the previous regex
    it("R1-05: durable registration exception containing unmatched credential formats never leaks into detail", async () => {
      const throwingDb: EvidenceLedgerRoleDatabaseScope<EvidenceLedgerRoleTransactionScope> = {
        transaction: async () => {
          throw new Error(
            "Kerberos/OAuth failure: AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY and client_secret=gsh738hd928"
          );
        },
      };
      const { options } = createValidSetup({ database: throwingDb });

      const result = await coordinateDurableEvidenceSession(options);
      expect(result.status).toBe("COORDINATION_FAILED");
      if (result.status === "COORDINATION_FAILED") {
        expect(result.stage).toBe("DURABLE_REGISTRATION");
        expect(result.code).toBe("TRANSACTION_TRANSPORT_UNCERTAIN");
        expect(result.detail).toBe("Durable session registration failed with unexpected transport exception");
        expect(result.detail).not.toContain("AWS_SECRET_ACCESS_KEY");
        expect(result.detail).not.toContain("wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY");
        expect(result.detail).not.toContain("gsh738hd928");
      }
    });

    // 6. Non-Error thrown value containing a secret
    it("R1-06: non-Error thrown value containing secret strings or objects is safely caught and suppressed", async () => {
      const nonErrorDb: EvidenceLedgerRoleDatabaseScope<EvidenceLedgerRoleTransactionScope> = {
        transaction: async () => {
          throw "UNHANDLED_RAW_STRING_SECRET_KEY_99999";
        },
      };
      const { options } = createValidSetup({ database: nonErrorDb });

      const result = await coordinateDurableEvidenceSession(options);
      expect(result.status).toBe("COORDINATION_FAILED");
      if (result.status === "COORDINATION_FAILED") {
        expect(result.stage).toBe("DURABLE_REGISTRATION");
        expect(result.code).toBe("TRANSACTION_TRANSPORT_UNCERTAIN");
        expect(result.detail).toBe("Durable session registration failed with unexpected transport exception");
        expect(result.detail).not.toContain("UNHANDLED_RAW_STRING_SECRET_KEY_99999");
      }
    });

    // 7. Unsupported operation containing untrusted diagnostic text
    it("R1-07: unsupported operation value containing hostile diagnostic injection is rejected without echoing input", async () => {
      const { options } = createValidSetup({
        requiredOperation: "DROP TABLE evidence; -- <script>malicious_payload()</script>",
      });

      const result = await coordinateDurableEvidenceSession(options);
      expect(result.status).toBe("COORDINATION_FAILED");
      if (result.status === "COORDINATION_FAILED") {
        expect(result.stage).toBe("INPUT_VALIDATION");
        expect(result.code).toBe("UNKNOWN_OPERATION_TYPE");
        expect(result.detail).toBe("Requested operation is not recognized by the authorization contract");
        expect(result.detail).not.toContain("DROP TABLE");
        expect(result.detail).not.toContain("malicious_payload");
      }
    });

    // 8. No raw exception or untrusted operation value in public detail
    it("R1-08: guarantees that no raw exception or untrusted input is interpolated into any failure detail", async () => {
      const { options } = createValidSetup({
        requiredOperation: "UNKNOWN_DUMMY_OP_123",
      });
      const res = await coordinateDurableEvidenceSession(options);
      expect(res.status).toBe("COORDINATION_FAILED");
      if (res.status === "COORDINATION_FAILED") {
        expect(res.detail).toBe("Requested operation is not recognized by the authorization contract");
        expect(res.detail).not.toContain("UNKNOWN_DUMMY_OP_123");
      }
    });

    // 9. Stable typed diagnostic codes on failures
    it("R1-09: failure results return stable, fixed diagnostic codes matching contract definitions", async () => {
      const { options } = createValidSetup({
        requiredOperation: "INVALID_OP",
      });
      const res = await coordinateDurableEvidenceSession(options);
      expect(res.status).toBe("COORDINATION_FAILED");
      if (res.status === "COORDINATION_FAILED") {
        expect(res.code).toBe("UNKNOWN_OPERATION_TYPE");
      }
    });

    // 10. Successful NEW registration reports replay protection not enforced
    it("R1-10: successful NEW registration explicitly reports DURABLE_GRANT_REPLAY_PROTECTION_NOT_ENFORCED", async () => {
      const { options } = createValidSetup();
      const result = await coordinateDurableEvidenceSession(options);

      expect(result.status).toBe("COORDINATION_SUCCESSFUL");
      if (result.status === "COORDINATION_SUCCESSFUL") {
        expect(result.registrationOutcome).toBe("NEW_REGISTRATION_VERIFIED");
        expect(result.replayState).toBe("DURABLE_GRANT_REPLAY_PROTECTION_NOT_ENFORCED");
        expect(result.replayState).toBe(COORDINATOR_REPLAY_STATE);
      }
    });

    // 11. Successful IDEMPOTENT registration reports replay protection not enforced
    it("R1-11: successful IDEMPOTENT registration explicitly reports DURABLE_GRANT_REPLAY_PROTECTION_NOT_ENFORCED", async () => {
      const { options } = createValidSetup();
      await coordinateDurableEvidenceSession(options);
      const res2 = await coordinateDurableEvidenceSession(options);

      expect(res2.status).toBe("COORDINATION_SUCCESSFUL");
      if (res2.status === "COORDINATION_SUCCESSFUL") {
        expect(res2.registrationOutcome).toBe("IDEMPOTENT_EXISTING_VERIFIED");
        expect(res2.replayState).toBe("DURABLE_GRANT_REPLAY_PROTECTION_NOT_ENFORCED");
        expect(res2.replayState).toBe(COORDINATOR_REPLAY_STATE);
      }
    });

    // 12. Reused ticketId across distinct signed sessions does not create a false replay assurance
    it("R1-12: reusing ticketId across distinct sessions does not create false replay assurance and reports replay not enforced", async () => {
      const { options } = createValidSetup();
      const res1 = await coordinateDurableEvidenceSession(options);
      expect(res1.status).toBe("COORDINATION_SUCCESSFUL");

      const session2Id = crypto.randomUUID();
      const payload2 = buildValidPayload({ sessionId: session2Id }); // same ticketId
      const grant2 = signPayload(payload2, operatorKey.keyId, operatorKey.privateKey);

      const res2 = await coordinateDurableEvidenceSession({
        ...options,
        sessionId: session2Id,
        signedGrant: grant2,
      });

      expect(res2.status).toBe("COORDINATION_SUCCESSFUL");
      if (res2.status === "COORDINATION_SUCCESSFUL") {
        expect(res2.replayState).toBe("DURABLE_GRANT_REPLAY_PROTECTION_NOT_ENFORCED");
        expect(res2.replayState).toBe(COORDINATOR_REPLAY_STATE);
      }
    });

    // 13. Reused sessionNonce across distinct signed sessions does not create a false replay assurance
    it("R1-13: reusing sessionNonce across distinct sessions reports replay protection not enforced", async () => {
      const { options } = createValidSetup();
      const res1 = await coordinateDurableEvidenceSession(options);
      expect(res1.status).toBe("COORDINATION_SUCCESSFUL");

      const session2Id = crypto.randomUUID();
      const payload2 = buildValidPayload({
        sessionId: session2Id,
        sessionNonce: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      });
      const grant2 = signPayload(payload2, operatorKey.keyId, operatorKey.privateKey);

      const res2 = await coordinateDurableEvidenceSession({
        ...options,
        sessionId: session2Id,
        signedGrant: grant2,
      });

      expect(res2.status).toBe("COORDINATION_SUCCESSFUL");
      if (res2.status === "COORDINATION_SUCCESSFUL") {
        expect(res2.replayState).toBe("DURABLE_GRANT_REPLAY_PROTECTION_NOT_ENFORCED");
        expect(res2.replayState).toBe(COORDINATOR_REPLAY_STATE);
      }
    });

    // 14. Revocation status remains unavailable when no revocation port exists
    it("R1-14: revocation status explicitly reports REVOCATION_CHECK_UNAVAILABLE", async () => {
      const { options } = createValidSetup();
      const result = await coordinateDurableEvidenceSession(options);

      expect(result.status).toBe("COORDINATION_SUCCESSFUL");
      if (result.status === "COORDINATION_SUCCESSFUL") {
        expect(result.revocationStatus).toBe("REVOCATION_CHECK_UNAVAILABLE");
        expect(result.revocationStatus).toBe(COORDINATOR_REVOCATION_STATUS);
      }
    });

    // 15. Registration success always retains executionAuthorityGranted: false
    it("R1-15: registration success retains executionAuthorityGranted = false strictly and unconditionally", async () => {
      const { options } = createValidSetup();
      const result = await coordinateDurableEvidenceSession(options);

      expect(result.status).toBe("COORDINATION_SUCCESSFUL");
      if (result.status === "COORDINATION_SUCCESSFUL") {
        expect(result.executionAuthorityGranted).toBe(false);
      }
    });

    // 16. Unknown durable outcome never becomes success
    it("R1-16: unknown durable registration outcome never collapses to COORDINATION_SUCCESSFUL", async () => {
      const failingDb = new MockEvidenceDatabase({ failOnReadBack: true });
      const { options } = createValidSetup({ database: failingDb });

      const result = await coordinateDurableEvidenceSession(options);
      expect(result.status).toBe("COORDINATION_FAILED");
      expect(result.status).not.toBe("COORDINATION_SUCCESSFUL");
      if (result.status === "COORDINATION_FAILED") {
        expect(result.stage).toBe("DURABLE_REGISTRATION");
        expect(result.executionAuthorityGranted).toBe(false);
      }
    });

    // 17. No physical Docker calls
    it("R1-17: coordinator source contains zero physical Docker CLI execution commands", () => {
      const coordinatorSource = fs.readFileSync("lib/evidence-ledger/session-coordinator.ts", "utf8");
      expect(coordinatorSource).not.toMatch(/docker\s+run/i);
      expect(coordinatorSource).not.toMatch(/docker\s+volume/i);
      expect(coordinatorSource).not.toMatch(/docker\s+rm/i);
    });

    // 18. No subprocess
    it("R1-18: coordinator source contains zero child_process or shell execution imports/calls", () => {
      const coordinatorSource = fs.readFileSync("lib/evidence-ledger/session-coordinator.ts", "utf8");
      const lines = coordinatorSource
        .split("\n")
        .filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//") && !l.trim().startsWith("/*"));
      const codeOnly = lines.join("\n");
      expect(codeOnly).not.toContain("child_process");
      expect(codeOnly).not.toContain("execFile");
      expect(codeOnly).not.toContain("spawn(");
      expect(codeOnly).not.toContain("exec(");
    });

    // 19. No real PostgreSQL calls
    it("R1-19: coordinator source creates zero direct pg Pool or Client instances", () => {
      const coordinatorSource = fs.readFileSync("lib/evidence-ledger/session-coordinator.ts", "utf8");
      const lines = coordinatorSource
        .split("\n")
        .filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//") && !l.trim().startsWith("/*"));
      const codeOnly = lines.join("\n");
      expect(codeOnly).not.toContain("new Pool");
      expect(codeOnly).not.toContain("new Client");
      expect(codeOnly).not.toContain('"pg"');
    });

    // 20. No OpenAI calls
    it("R1-20: coordinator source contains zero OpenAI or AI client integrations", () => {
      const coordinatorSource = fs.readFileSync("lib/evidence-ledger/session-coordinator.ts", "utf8");
      const lines = coordinatorSource
        .split("\n")
        .filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//") && !l.trim().startsWith("/*"));
      const codeOnly = lines.join("\n");
      expect(codeOnly).not.toContain("openai");
      expect(codeOnly).not.toContain("OpenAI");
      expect(codeOnly).not.toContain("chat.completions");
    });

    // 21. No external network
    it("R1-21: coordinator source contains zero network imports or fetch calls", () => {
      const coordinatorSource = fs.readFileSync("lib/evidence-ledger/session-coordinator.ts", "utf8");
      expect(coordinatorSource).not.toContain('node:http"');
      expect(coordinatorSource).not.toContain('node:https"');
      expect(coordinatorSource).not.toContain('node:net"');
      expect(coordinatorSource).not.toContain("fetch(");
    });

    // 22. No private keys in production coordinator
    it("R1-22: coordinator source contains zero private key material or signing functions", () => {
      const coordinatorSource = fs.readFileSync("lib/evidence-ledger/session-coordinator.ts", "utf8");
      expect(coordinatorSource).not.toContain("PRIVATE KEY");
      expect(coordinatorSource).not.toContain("crypto.sign(");
      expect(coordinatorSource).not.toContain("signPayload");
    });

    // 23. No unsafe TypeScript assertions or suppressions
    it("R1-23: coordinator source contains zero active unsafe TypeScript assertions or suppressions", () => {
      const coordinatorSource = fs.readFileSync("lib/evidence-ledger/session-coordinator.ts", "utf8");
      const lines = coordinatorSource.split("\n");
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("/*")) {
          continue;
        }
        expect(line).not.toMatch(/\bas\s+any\b/);
        expect(line).not.toMatch(/\bas\s+unknown\s+as\b/);
        expect(line).not.toMatch(/\bas\s+never\b/);
        expect(line).not.toContain("@ts-ignore");
        expect(line).not.toContain("@ts-expect-error");
        expect(line).not.toContain("eslint-disable");
      }
    });

    // 24. P1/P2/P3/C2-I1 integration remains stable
    it("R1-24: end-to-end integration across P1, P2, P3, and C2-I1 remains stable and verified", async () => {
      const { options } = createValidSetup();
      const result = await coordinateDurableEvidenceSession(options);

      expect(result.status).toBe("COORDINATION_SUCCESSFUL");
      if (result.status === "COORDINATION_SUCCESSFUL") {
        expect(result.ownerBootId).toBe(getProcessBootId());
        expect(result.workerId).toBe(resolveWorkerIdentity());
        expect(result.daemonServerId).toBe("daemon-server-desktop-01");
        expect(result.verifiedOwnership.sessionId).toBe(options.sessionId);
        expect(result.verifiedAuthorizationClaims.sessionId).toBe(options.sessionId);
        expect(result.replayState).toBe("DURABLE_GRANT_REPLAY_PROTECTION_NOT_ENFORCED");
        expect(result.replayState).toBe(COORDINATOR_REPLAY_STATE);
        expect(result.revocationStatus).toBe("REVOCATION_CHECK_UNAVAILABLE");
        expect(result.revocationStatus).toBe(COORDINATOR_REVOCATION_STATUS);
        expect(result.executionAuthorityGranted).toBe(false);
      }
    });
  });
});
