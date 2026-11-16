/**
 * EVII-04-COGNITIVE-02-C3-B1: Evidence Bridge Resilience & Offline Verification Suite
 *
 * Provides typed, offline, deterministic unit tests for pool governance, concurrency,
 * timeout handling, resource cleanup, and fail-closed degradation of the Evidence Bridge.
 *
 * Covers required cases A through J:
 * Case A. Saturación de semáforo (single-slot bounding).
 * Case B. Expiración de waiter (waiter timeout and eviction).
 * Case C. Transferencia de slot al siguiente waiter activo.
 * Case D. Error durante ejecución de consulta.
 * Case E. Liberación garantizada de slot mediante block finally.
 * Case F. Solicitudes concurrentes secuenciadas deterministamente.
 * Case G. Ausencia de filtración de estado lógico entre turnos sucesivos.
 * Case H. Degradación a read_unavailable en el adaptador ante saturación de pool.
 * Case I. No propagación de fallos de evidencia al flujo conversacional principal.
 * Case J. Comportamiento de dependencias inyectadas frente al gate sin activación productiva.
 */

import { describe, expect, it, vi } from "vitest";
import {
  JurisprudenceEvidencePoolGuard,
} from "@/lib/jurisprudence/jurisprudence-evidence-pool-guard";
import { PostgresJurisprudencePublicEvidenceAdapter } from "@/lib/jurisprudence/postgres-jurisprudence-public-evidence-adapter";
import type {
  JurisprudencePublicEvidencePort,
  JurisprudencePublicReadRepositoryContract,
  JurisprudenceEvidenceSearchOutcome,
  JurisprudenceEvidenceDetailOutcome,
} from "@/types/jurisprudence-evidence";
import type {
  JurisprudencePublicSearchPage,
  JurisprudencePublicSearchQuery,
} from "@/types/jurisprudence-public-search-gateway";
import {
  createWorkspaceConversationRuntime,
} from "@/lib/workspace/workspace-conversation-runtime";
import { WorkspaceConversationConfigError } from "@/lib/workspace/workspace-conversation-config";
import { PostgresWorkspaceConversationOrchestrator } from "@/lib/workspace/workspace-conversation-orchestrator";
import { PostgresWorkspaceTx1Service } from "@/lib/workspace/workspace-tx1-service";
import { PostgresWorkspaceTx2Service } from "@/lib/workspace/workspace-tx2-service";
import { PostgresWorkspaceTx3Service } from "@/lib/workspace/workspace-tx3-service";
import type { WorkspaceCrossSchemaTransactionCoordinator } from "@/lib/workspace/workspace-cross-schema-coordinator";
import type {
  WorkspaceConversationLoadedContext,
} from "@/lib/workspace/workspace-conversation-orchestrator-types";
import type { WorkspaceTx1ExecutionResult } from "@/lib/workspace/workspace-conversation-types";
import type {
  WorkspaceTx2AuthorizeResult,
  WorkspaceTx2DispatchResult,
  WorkspaceConversationDispatchRequest,
} from "@/lib/workspace/workspace-tx2-types";
import type { WorkspaceTx3FinalizeResult } from "@/lib/workspace/workspace-tx3-types";
import type {
  WorkspaceCoordinatorTransaction,
  HermesControlTransaction,
} from "@/database/roles";
import type { HermesControlRoleRunner } from "@/lib/hermes/control/hermes-subject-repository";
import { PostgresHermesProviderBoundaryCoordinator } from "@/lib/hermes/control/hermes-provider-boundary-coordinator";
import { PostgresHermesQuotaCoordinator } from "@/lib/hermes/control/hermes-quota-coordinator";
import { SimulatedWorkspaceConversationProvider } from "@/lib/workspace/simulated-workspace-conversation-provider";

// Test Constants
const TEST_KEY = Buffer.alloc(32, 0x42);
const TEST_KEY_VERSION = "v1";
const TEST_FINGERPRINT_SECRET = "test-fingerprint-secret-min-32-bytes-long";
const TEST_TOKEN_SECRET = "test-token-secret-min-32-bytes-long-padding";
const TEST_SUBJECT_ID = "00000000-0000-4000-a000-000000000001";
const TEST_CONVERSATION_ID = "11111111-1111-4111-8111-111111111111";

// ---------------------------------------------------------------------------
// Typed Mocks & Doubles
// ---------------------------------------------------------------------------

class FakeCrossSchemaCoordinator implements WorkspaceCrossSchemaTransactionCoordinator {
  async withTransaction<T>(
    _operation: (tx: WorkspaceCoordinatorTransaction) => Promise<T>
  ): Promise<T> {
    void _operation;
    throw new Error("withTransaction_not_invoked_in_offline_tests");
  }
}

class FakeTestRepository implements JurisprudencePublicReadRepositoryContract {
  public searchHandler: (query: JurisprudencePublicSearchQuery) => Promise<JurisprudencePublicSearchPage>;

  constructor() {
    this.searchHandler = async () => ({
      items: [],
      total: 0,
      page: 1,
      pageSize: 5,
      totalPages: 1,
    });
  }

  async search(query: JurisprudencePublicSearchQuery): Promise<JurisprudencePublicSearchPage> {
    return this.searchHandler(query);
  }

  async getBySlug(): Promise<null> {
    return null;
  }
}

class TestTx1Service extends PostgresWorkspaceTx1Service {
  public executionResult: WorkspaceTx1ExecutionResult;

  constructor(coordinator: WorkspaceCrossSchemaTransactionCoordinator) {
    super({
      coordinator,
      encryptionKey: TEST_KEY,
      encryptionKeyVersion: TEST_KEY_VERSION,
      fingerprintSecret: TEST_FINGERPRINT_SECRET,
    });
    this.executionResult = {
      kind: "persisted",
      operationId: "op-resilience-001",
      messageId: "msg-user-resilience-001",
      turnSequence: 1,
      status: "reserved",
      userQuotaStatus: "reserved",
      platformCostStatus: "none",
      quotaPeriodStart: new Date(),
      quotaPeriodEnd: new Date(),
      createdAt: new Date(),
    };
  }

  override async executeTx1(): Promise<WorkspaceTx1ExecutionResult> {
    return this.executionResult;
  }
}

class TestTx2Service extends PostgresWorkspaceTx2Service {
  public authorizeResult: WorkspaceTx2AuthorizeResult;
  public dispatchResult: Extract<WorkspaceTx2DispatchResult, { kind: "dispatch_completed" }>;

  constructor(coordinator: WorkspaceCrossSchemaTransactionCoordinator) {
    const fakeRoleRunner: HermesControlRoleRunner = async <T>(
      _cb: (tx: HermesControlTransaction) => Promise<T>
    ): Promise<T> => {
      void _cb;
      throw new Error("fakeRoleRunner_not_invoked_in_tests");
    };
    const boundaryCoordinator = new PostgresHermesProviderBoundaryCoordinator({ roleRunner: fakeRoleRunner });
    const quotaCoordinator = new PostgresHermesQuotaCoordinator({ roleRunner: fakeRoleRunner });
    const dummyProvider = new SimulatedWorkspaceConversationProvider({ responseText: "Simulado" });

    super({
      coordinator,
      boundaryCoordinator,
      quotaCoordinator,
      providerPort: dummyProvider,
      limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
      tokenSecret: TEST_TOKEN_SECRET,
    });

    this.authorizeResult = {
      kind: "authorized",
      operationId: "op-resilience-001",
      subjectId: TEST_SUBJECT_ID,
      leaseId: "lease-resilience-001",
      executionToken: "token-resilience-001",
      status: "provider_dispatch_started",
      platformCostStatus: "indeterminate",
      userQuotaStatus: "reserved",
      dispatchStartedAt: new Date(),
    };

    this.dispatchResult = {
      kind: "dispatch_completed",
      operationId: "op-resilience-001",
      subjectId: TEST_SUBJECT_ID,
      leaseId: "lease-resilience-001",
      responseAuthorityToken: "resp-auth-tok-resilience-001",
      providerResponse: {
        assistantText: "Respuesta orientativa del asistente",
        providerModel: { provider: "buholex", model: "hermes-simulated-v1" },
        citations: [],
        technicalMetadata: {},
      },
    };
  }

  override async authorizeDispatch(): Promise<WorkspaceTx2AuthorizeResult> {
    return this.authorizeResult;
  }

  override async dispatchWithToken(
    _token: string,
    _request: WorkspaceConversationDispatchRequest
  ): Promise<WorkspaceTx2DispatchResult> {
    void _token;
    void _request;
    return this.dispatchResult;
  }
}

class TestTx3Service extends PostgresWorkspaceTx3Service {
  public finalizeResult: Extract<WorkspaceTx3FinalizeResult, { kind: "finalized" }>;

  constructor(coordinator: WorkspaceCrossSchemaTransactionCoordinator) {
    super({
      coordinator,
      encryptionKey: TEST_KEY,
      encryptionKeyVersion: TEST_KEY_VERSION,
      tokenSecret: TEST_TOKEN_SECRET,
    });

    this.finalizeResult = {
      kind: "finalized",
      operationId: "op-resilience-001",
      subjectId: TEST_SUBJECT_ID,
      conversationId: TEST_CONVERSATION_ID,
      messageId: "msg-asst-resilience-001",
      turnSequence: 2,
      status: "completed_success",
      resolutionMode: "persisted",
      userQuotaStatus: "committed",
      platformCostStatus: "assumed_incurred",
      leaseId: "lease-resilience-001",
      leaseReleased: true,
      normalizedResponse: {
        assistantText: "Respuesta orientativa del asistente",
        providerModel: { provider: "buholex", model: "hermes-simulated-v1" },
        citations: [],
        technicalMetadata: {},
      },
      completedAt: new Date(),
    };
  }

  override async finalizeResponse(): Promise<WorkspaceTx3FinalizeResult> {
    return this.finalizeResult;
  }
}

class TestableOrchestrator extends PostgresWorkspaceConversationOrchestrator {
  public contextResult: WorkspaceConversationLoadedContext = {
    history: [],
    totalHistoryTurns: 0,
    contextCharacters: 0,
    truncated: false,
  };
  public persistedUserMessage = "¿Cuál es el plazo para interponer recurso de casación laboral?";

  override async loadAuthorizedContext(): Promise<WorkspaceConversationLoadedContext> {
    return this.contextResult;
  }

  override async loadPersistedUserMessage(): Promise<string> {
    return this.persistedUserMessage;
  }
}

// ---------------------------------------------------------------------------
// Unit Suite: Cases A through J
// ---------------------------------------------------------------------------

describe("EVII-04-COGNITIVE-02-C3-B1: Evidence Bridge Resilience Offline Suite", () => {
  // Case A: Saturación de semáforo
  it("Case A: Saturación de semáforo - limits concurrent slot occupancy to strictly maxSlots (1)", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);
    expect(guard.state.isBusy).toBe(false);
    expect(guard.state.activeSlots).toBe(0);

    let releaseSlot1: (() => void) | undefined;
    const slot1AcquiredPromise = new Promise<void>((resolve) => {
      void guard.acquire(1000).then((rel) => {
        releaseSlot1 = rel;
        resolve();
      });
    });

    await slot1AcquiredPromise;
    expect(guard.state.isBusy).toBe(true);
    expect(guard.state.activeSlots).toBe(1);

    // Second acquire must NOT be granted immediately; enters waiter queue
    let slot2Granted = false;
    const slot2Promise = guard.acquire(200).then((rel) => {
      slot2Granted = true;
      rel();
    });

    expect(guard.state.waitingCount).toBe(1);
    expect(slot2Granted).toBe(false);

    // Release slot 1 to allow waiter 2 to complete
    if (releaseSlot1) releaseSlot1();
    await slot2Promise;

    expect(guard.state.activeSlots).toBe(0);
    expect(guard.state.waitingCount).toBe(0);
  });

  // Case B: Expiración de waiter
  it("Case B: Expiración de waiter - timed-out waiter is rejected and evicted from queue cleanly", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);
    const releaseFirst = await guard.acquire(1000);

    // Second waiter with a fast timeout (30ms)
    const waiterPromise = guard.acquire(30);

    await expect(waiterPromise).rejects.toThrow("evidence_pool_acquisition_timeout");
    expect(guard.state.waitingCount).toBe(0);
    expect(guard.state.activeSlots).toBe(1);

    releaseFirst();
    expect(guard.state.activeSlots).toBe(0);
  });

  // Case C: Transferencia de slot al siguiente waiter activo
  it("Case C: Transferencia de slot - slot transfers directly to next active waiter without resetting to 0", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);
    const releaseSlotA = await guard.acquire(1000);

    let waiterBAcquired = false;
    let releaseSlotB: (() => void) | undefined;
    const waiterBPromise = guard.acquire(500).then((rel) => {
      waiterBAcquired = true;
      releaseSlotB = rel;
    });

    expect(waiterBAcquired).toBe(false);
    expect(guard.state.activeSlots).toBe(1);
    expect(guard.state.waitingCount).toBe(1);

    // Release Slot A: Slot B receives it directly
    releaseSlotA();
    await waiterBPromise;

    expect(waiterBAcquired).toBe(true);
    expect(guard.state.activeSlots).toBe(1); // Slot remained held by B
    expect(guard.state.waitingCount).toBe(0);

    if (releaseSlotB) releaseSlotB();
    expect(guard.state.activeSlots).toBe(0);
  });

  // Case D: Error durante ejecución
  it("Case D: Error durante ejecución - operation exception is propagated while releasing slot", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);

    const failingOp = guard.run(async () => {
      throw new Error("simulated_postgres_socket_failure");
    }, 1000);

    await expect(failingOp).rejects.toThrow("simulated_postgres_socket_failure");
    expect(guard.state.activeSlots).toBe(0);
    expect(guard.state.isBusy).toBe(false);
  });

  // Case E: Liberación mediante finally
  it("Case E: Liberación mediante finally - slot is strictly released on both success and rejection", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);

    // Success path
    const successResult = await guard.run(async () => "val_ok", 500);
    expect(successResult).toBe("val_ok");
    expect(guard.state.activeSlots).toBe(0);

    // Rejection path
    await expect(
      guard.run(async () => {
        throw new TypeError("unexpected_type_error");
      }, 500)
    ).rejects.toThrow("unexpected_type_error");

    expect(guard.state.activeSlots).toBe(0);
  });

  // Case F: Solicitudes concurrentes
  it("Case F: Solicitudes concurrentes - parallel executions are serialized deterministically without overlapping", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);
    const executionOrder: number[] = [];
    let concurrentMax = 0;

    const runTask = (id: number, delayMs: number) =>
      guard.run(async () => {
        concurrentMax = Math.max(concurrentMax, guard.state.activeSlots);
        await new Promise((r) => setTimeout(r, delayMs));
        executionOrder.push(id);
      }, 2000);

    await Promise.all([runTask(1, 30), runTask(2, 20), runTask(3, 10)]);

    expect(concurrentMax).toBe(1); // Never exceeded 1 slot
    expect(executionOrder).toEqual([1, 2, 3]); // First-come first-served queue
    expect(guard.state.activeSlots).toBe(0);
  });

  // Case G: Ausencia de filtración de estado lógico entre turnos
  it("Case G: Ausencia de filtración - stale release tokens from prior turns are inert and cannot corrupt state", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);
    const releaseGen0 = await guard.acquire(1000);

    // Trigger reset (simulating turn boundary reset or timeout reset)
    guard.resetForTesting();
    expect(guard.state.activeSlots).toBe(0);

    // Calling releaseGen0 from old generation must do nothing (no decrement below 0)
    releaseGen0();
    expect(guard.state.activeSlots).toBe(0);

    // Fresh acquire works cleanly
    const releaseGen1 = await guard.acquire(1000);
    expect(guard.state.activeSlots).toBe(1);
    releaseGen1();
    expect(guard.state.activeSlots).toBe(0);
  });

  // Case H: Degradación read_unavailable en el adaptador ante saturación de pool
  it("Case H: Degradación read_unavailable - pool timeout expires naturally and adapter maps error cleanly", async () => {
    const mockRepo = new FakeTestRepository();
    const busyGuard = new JurisprudenceEvidencePoolGuard(1);

    // 1. Hold the single slot and retain the release token
    const releaseSlot = await busyGuard.acquire(1000);
    expect(busyGuard.state.activeSlots).toBe(1);

    try {
      // 2. Real timer timeout test: attempt acquisition with fast timeout (30ms) on saturated pool
      const realTimeoutPromise = busyGuard.acquire(30);
      await expect(realTimeoutPromise).rejects.toThrow("evidence_pool_acquisition_timeout");
      expect(busyGuard.state.waitingCount).toBe(0);

      // 3. Adapter error-mapping test: verify adapter catches pool acquisition timeout and degrades safely
      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: mockRepo,
        poolGuard: busyGuard,
      });

      // Spy specifically validates adapter mapping logic when pool timeout occurs
      const acquireSpy = vi
        .spyOn(busyGuard, "acquire")
        .mockRejectedValueOnce(new Error("evidence_pool_acquisition_timeout"));

      const outcome = await adapter.searchEvidence({
        text: "casación laboral despido",
      });

      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.cause).toBe("evidence_pool_acquisition_timeout");
        expect(outcome.error).toContain("No fue posible consultar la proyección pública");
      }

      acquireSpy.mockRestore();
    } finally {
      // 4. Guaranteed cleanup: release slot in finally block
      releaseSlot();
    }

    // 5. Verify clean post-condition
    expect(busyGuard.state.activeSlots).toBe(0);
    expect(busyGuard.state.waitingCount).toBe(0);
  });

  // Case I: No propagación de errores de evidencia al flujo principal
  it("Case I: No propagación - evidence failure degrades safely to UNVERIFIED_CLAIM without interrupting orchestrator turn", async () => {
    const failingPort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "read_unavailable",
        error: "Database pool exhausted",
        cause: "evidence_pool_acquisition_timeout",
      })),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_implemented",
      })),
    };

    const coordinator = new FakeCrossSchemaCoordinator();
    const tx1Service = new TestTx1Service(coordinator);
    const tx2Service = new TestTx2Service(coordinator);
    const tx3Service = new TestTx3Service(coordinator);

    const orchestrator = new TestableOrchestrator({
      tx1Service,
      tx2Service,
      tx3Service,
      coordinator,
      encryptionKey: TEST_KEY,
      encryptionKeyVersion: TEST_KEY_VERSION,
      evidencePort: failingPort,
    });

    const result = await orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Cuál es el criterio jurisprudencial de la Casación 123-2020?",
      idempotencyKey: "idem_resilience_case_i",
    });

    expect(result.kind).toBe("completed_success");
    if (result.kind === "completed_success") {
      expect(result.isReplay).toBe(false);
      expect(result.response.assistantText).toBeDefined();
      // Zero citations or unverified citations; conversation completed without throwing
      expect(result.response.citations).toEqual([]);
    }
  });

  // Case J: Comportamiento de dependencias inyectadas frente al gate
  it("Case J: Gate behavior - runtime creation fails closed when WORKSPACE_CONVERSATION_ENABLE_EVIDENCE=true", () => {
    // 1. Production attempt with gate=true throws blocked error
    expect(() => {
      createWorkspaceConversationRuntime({
        env: {
          NODE_ENV: "test",
          WORKSPACE_CONVERSATION_ENABLE_EVIDENCE: "true",
          DATABASE_WORKSPACE_COORDINATOR_URL: "postgresql://mock:mock@localhost:5432/mock",
          DATABASE_HERMES_CONTROL_URL: "postgresql://mock:mock@localhost:5432/mock",
          DATABASE_WORKSPACE_PRIVATE_URL: "postgresql://mock:mock@localhost:5432/mock",
        },
        encryptionKey: TEST_KEY,
        encryptionKeyVersion: TEST_KEY_VERSION,
        fingerprintSecret: TEST_FINGERPRINT_SECRET,
        tokenSecret: TEST_TOKEN_SECRET,
        limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
      });
    }).toThrow(WorkspaceConversationConfigError);

    // 2. Production attempt with gate=false does NOT throw, evidencePort is undefined
    const runtime = createWorkspaceConversationRuntime({
      env: {
        NODE_ENV: "test",
        WORKSPACE_CONVERSATION_ENABLE_EVIDENCE: "false",
        DATABASE_WORKSPACE_COORDINATOR_URL: "postgresql://mock:mock@localhost:5432/mock",
        DATABASE_HERMES_CONTROL_URL: "postgresql://mock:mock@localhost:5432/mock",
        DATABASE_WORKSPACE_PRIVATE_URL: "postgresql://mock:mock@localhost:5432/mock",
      },
      encryptionKey: TEST_KEY,
      encryptionKeyVersion: TEST_KEY_VERSION,
      fingerprintSecret: TEST_FINGERPRINT_SECRET,
      tokenSecret: TEST_TOKEN_SECRET,
      limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
      orchestrator: new TestableOrchestrator({
        tx1Service: new TestTx1Service(new FakeCrossSchemaCoordinator()),
        tx2Service: new TestTx2Service(new FakeCrossSchemaCoordinator()),
        tx3Service: new TestTx3Service(new FakeCrossSchemaCoordinator()),
        coordinator: new FakeCrossSchemaCoordinator(),
        encryptionKey: TEST_KEY,
        encryptionKeyVersion: TEST_KEY_VERSION,
      }),
    });

    expect(runtime).toBeDefined();
    expect(runtime.orchestrator).toBeDefined();
    expect(runtime.evidencePort).toBeUndefined();
  });

  // Case J (Structural Factory Bypass): Factory composes orchestrator with evidencePort even when gate=false
  it("Case J (Structural Factory Bypass): Factory composes orchestrator with evidencePort despite WORKSPACE_CONVERSATION_ENABLE_EVIDENCE=false", () => {
    // Audit Finding (C3-A0 / C3-B1-R2):
    // When WORKSPACE_CONVERSATION_ENABLE_EVIDENCE="false", the gate check only prevents runtime creation
    // when the flag is "true". If dependencies.evidencePort is passed, the factory:
    // 1. Does NOT throw or reject the injection.
    // 2. Passes evidencePort into its internal construction of PostgresWorkspaceConversationOrchestrator.
    // 3. Exposes evidencePort on the returned runtime interface.
    const injectedEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "empty",
        items: [],
        totalMatched: 0,
        retrievedAt: new Date().toISOString(),
      })),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_implemented",
      })),
    };

    const coordinator = new FakeCrossSchemaCoordinator();
    const tx1Service = new TestTx1Service(coordinator);
    const tx2Service = new TestTx2Service(coordinator);
    const tx3Service = new TestTx3Service(coordinator);

    // Factory composition: dependencies.orchestrator is OMITTED to verify factory internal construction
    const runtime = createWorkspaceConversationRuntime({
      env: {
        NODE_ENV: "test",
        WORKSPACE_CONVERSATION_ENABLE_EVIDENCE: "false", // Gate is disabled
        DATABASE_WORKSPACE_COORDINATOR_URL: "postgresql://mock:mock@localhost:5432/mock",
        DATABASE_HERMES_CONTROL_URL: "postgresql://mock:mock@localhost:5432/mock",
        DATABASE_WORKSPACE_PRIVATE_URL: "postgresql://mock:mock@localhost:5432/mock",
      },
      encryptionKey: TEST_KEY,
      encryptionKeyVersion: TEST_KEY_VERSION,
      fingerprintSecret: TEST_FINGERPRINT_SECRET,
      tokenSecret: TEST_TOKEN_SECRET,
      limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
      tx1Service,
      tx2Service,
      tx3Service,
      coordinator,
      evidencePort: injectedEvidencePort,
    });

    // Structural verification:
    expect(runtime.evidencePort).toBe(injectedEvidencePort);
    expect(runtime.orchestrator).toBeInstanceOf(PostgresWorkspaceConversationOrchestrator);
  });

  // Case J (Direct Orchestrator Operational Flow): Orchestrator holding evidencePort executes searchEvidence
  it("Case J (Direct Orchestrator Operational Flow): Direct orchestrator execution with evidencePort invokes searchEvidence", async () => {
    // Disambiguation (C3-B1-R2):
    // This test verifies the intrinsic operational behavior of an orchestrator that holds evidencePort.
    // It is explicitly distinguished from factory-level wiring attribution.
    let evidenceSearchCalled = false;
    const injectedEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => {
        evidenceSearchCalled = true;
        return {
          status: "empty",
          items: [],
          totalMatched: 0,
          retrievedAt: new Date().toISOString(),
        };
      }),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_implemented",
      })),
    };

    const coordinator = new FakeCrossSchemaCoordinator();
    const tx1Service = new TestTx1Service(coordinator);
    const tx2Service = new TestTx2Service(coordinator);
    const tx3Service = new TestTx3Service(coordinator);

    const testOrchestrator = new TestableOrchestrator({
      tx1Service,
      tx2Service,
      tx3Service,
      coordinator,
      encryptionKey: TEST_KEY,
      encryptionKeyVersion: TEST_KEY_VERSION,
      evidencePort: injectedEvidencePort,
    });

    const turnResult = await testOrchestrator.processConversationMessage(
      TEST_SUBJECT_ID,
      {
        conversationId: TEST_CONVERSATION_ID,
        messageText: "¿Cuál es el criterio de Casación 999-2022?",
        idempotencyKey: "idem_direct_orchestrator_demo",
      }
    );

    expect(turnResult.kind).toBe("completed_success");
    expect(evidenceSearchCalled).toBe(true);
    expect(injectedEvidencePort.searchEvidence).toHaveBeenCalledTimes(1);
  });
});
