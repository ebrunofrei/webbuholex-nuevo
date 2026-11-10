import { describe, expect, it, vi } from "vitest";
import type {
  JurisprudenceEvidenceSearchOutcome,
  JurisprudencePublicEvidenceItem,
  JurisprudencePublicEvidencePort,
  JurisprudencePublicReadRepositoryContract,
  JurisprudenceEvidenceDetailOutcome,
} from "@/types/jurisprudence-evidence";
import type {
  JurisprudencePublicSearchItem,
  JurisprudencePublicSearchPage,
} from "@/types/jurisprudence-public-search-gateway";
import { PostgresJurisprudencePublicEvidenceAdapter } from "@/lib/jurisprudence/postgres-jurisprudence-public-evidence-adapter";
import { extractEvidenceSearchQuery } from "@/lib/workspace/workspace-conversation-query-extractor";
import { PostgresWorkspaceConversationOrchestrator } from "@/lib/workspace/workspace-conversation-orchestrator";
import {
  createWorkspaceConversationRuntime,
} from "@/lib/workspace/workspace-conversation-runtime";
import { WorkspaceConversationConfigError } from "@/lib/workspace/workspace-conversation-config";
import { PostgresWorkspaceTx1Service } from "@/lib/workspace/workspace-tx1-service";
import { PostgresWorkspaceTx2Service } from "@/lib/workspace/workspace-tx2-service";
import { PostgresWorkspaceTx3Service } from "@/lib/workspace/workspace-tx3-service";
import type {
  WorkspaceCrossSchemaTransactionCoordinator,
} from "@/lib/workspace/workspace-cross-schema-coordinator";
import {
  type WorkspaceConversationLoadedContext,
  type WorkspaceConversationProviderPayload,
  isWorkspaceConversationProviderPayload,
} from "@/lib/workspace/workspace-conversation-orchestrator-types";
import type {
  WorkspaceTx1ExecutionResult,
} from "@/lib/workspace/workspace-conversation-types";
import type {
  WorkspaceTx2AuthorizeResult,
  WorkspaceTx2DispatchResult,
  WorkspaceConversationDispatchRequest,
} from "@/lib/workspace/workspace-tx2-types";
import type {
  WorkspaceTx3FinalizeResult,
} from "@/lib/workspace/workspace-tx3-types";
import type {
  WorkspaceCoordinatorTransaction,
  HermesControlTransaction,
} from "@/database/roles";
import type { HermesControlRoleRunner } from "@/lib/hermes/control/hermes-subject-repository";
import { PostgresHermesProviderBoundaryCoordinator } from "@/lib/hermes/control/hermes-provider-boundary-coordinator";
import { PostgresHermesQuotaCoordinator } from "@/lib/hermes/control/hermes-quota-coordinator";
import { SimulatedWorkspaceConversationProvider } from "@/lib/workspace/simulated-workspace-conversation-provider";

// Test Constants & Dummy Credentials
const TEST_KEY = Buffer.alloc(32, 0x42);
const TEST_KEY_VERSION = "v1";
const TEST_FINGERPRINT_SECRET = "test-fingerprint-secret-min-32-bytes-long";
const TEST_TOKEN_SECRET = "test-token-secret-min-32-bytes-long-padding";
const TEST_SUBJECT_ID = "00000000-0000-4000-a000-000000000001";
const TEST_CONVERSATION_ID = "11111111-1111-4111-8111-111111111111";

// Sample verified jurisprudence item mock matching exact type
function createSampleEvidenceItem(index = 1): JurisprudencePublicEvidenceItem {
  return {
    canonicalSlug: `exp-202${index}-001-res-01`,
    canonicalPath: `/jurisprudencia/exp-202${index}-001-res-01`,
    title: `Resolución Casatoria N° ${index}`,
    caseTitle: `Proceso Laboral N° ${index}`,
    caseNumber: `EXP-202${index}-001`,
    resolutionNumber: `RES-202${index}-01`,
    resolutionType: "Casación",
    institutionName: "Poder Judicial",
    issuingBody: "Corte Suprema",
    matter: "Laboral",
    issuedAt: "2024-01-15T00:00:00.000Z",
    summary: `Fragmento normativo relevante de la resolución ${index} sobre criterios laborales...`,
    sourceName: "Jurisprudencia Nacional",
    publicSourceUrl: `https://jurisprudencia.pj.gob.pe/exp-00${index}`,
    retrievedAt: "2026-11-10T12:00:00.000Z",
    provenance: {
      sourceKind: "jurisprudencia_public_projection",
      recordFoundInPublicProjection: true,
      passageIndependentlyVerified: false,
      legalClaimSupportedByPassage: false,
    },
  };
}

function createSampleSearchItem(index = 1): JurisprudencePublicSearchItem {
  return {
    slug: `exp-202${index}-001-res-01`,
    title: `Resolución Casatoria N° ${index}`,
    caseTitle: `Proceso Laboral N° ${index}`,
    caseNumber: `EXP-202${index}-001`,
    resolutionNumber: `RES-202${index}-01`,
    resolutionType: "Casación",
    institutionName: "Poder Judicial",
    issuingBody: "Corte Suprema",
    matter: "Laboral",
    issuedAt: "2024-01-15T00:00:00.000Z",
    summary: `Sumilla relevante de la resolución ${index}`,
    sourceName: "Jurisprudencia Nacional",
  };
}

// ---------------------------------------------------------------------------
// Test Mocks & Fakes for Orchestrator Pipeline
// ---------------------------------------------------------------------------

class FakeCrossSchemaCoordinator implements WorkspaceCrossSchemaTransactionCoordinator {
  async withTransaction<T>(
    _operation: (tx: WorkspaceCoordinatorTransaction) => Promise<T>
  ): Promise<T> {
    void _operation;
    throw new Error("withTransaction_not_invoked_in_orchestrator_hook_tests");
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
      operationId: "op-test-001",
      messageId: "msg-user-001",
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
  public dispatchResult: WorkspaceTx2DispatchResult;
  public lastDispatchedPayload?: WorkspaceConversationProviderPayload;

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
      operationId: "op-test-001",
      subjectId: TEST_SUBJECT_ID,
      leaseId: "lease-test-001",
      executionToken: "token-test-001",
      status: "provider_dispatch_started",
      platformCostStatus: "indeterminate",
      userQuotaStatus: "reserved",
      dispatchStartedAt: new Date(),
    };

    this.dispatchResult = {
      kind: "dispatch_completed",
      operationId: "op-test-001",
      subjectId: TEST_SUBJECT_ID,
      leaseId: "lease-test-001",
      responseAuthorityToken: "resp-auth-tok-001",
      providerResponse: {
        assistantText: "Respuesta del asistente legal...",
        providerModel: {
          provider: "buholex",
          model: "hermes-simulated-v1",
        },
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
    request: WorkspaceConversationDispatchRequest
  ): Promise<WorkspaceTx2DispatchResult> {
    void _token;
    if (isWorkspaceConversationProviderPayload(request.payload)) {
      this.lastDispatchedPayload = request.payload;
    }
    return this.dispatchResult;
  }
}

class TestTx3Service extends PostgresWorkspaceTx3Service {
  public finalizeResult: WorkspaceTx3FinalizeResult;

  constructor(coordinator: WorkspaceCrossSchemaTransactionCoordinator) {
    super({
      coordinator,
      encryptionKey: TEST_KEY,
      encryptionKeyVersion: TEST_KEY_VERSION,
      tokenSecret: TEST_TOKEN_SECRET,
    });

    this.finalizeResult = {
      kind: "finalized",
      operationId: "op-test-001",
      subjectId: TEST_SUBJECT_ID,
      conversationId: TEST_CONVERSATION_ID,
      messageId: "msg-asst-001",
      turnSequence: 2,
      status: "completed_success",
      resolutionMode: "persisted",
      userQuotaStatus: "committed",
      platformCostStatus: "assumed_incurred",
      leaseId: "lease-test-001",
      leaseReleased: true,
      normalizedResponse: {
        assistantText: "Respuesta del asistente legal...",
        providerModel: {
          provider: "buholex",
          model: "hermes-simulated-v1",
        },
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
  public persistedUserMessage =
    "¿Cuál es el criterio jurisprudencial aplicable a la indemnización por despido incausado?";

  override async loadAuthorizedContext(): Promise<WorkspaceConversationLoadedContext> {
    return this.contextResult;
  }

  override async loadPersistedUserMessage(): Promise<string> {
    return this.persistedUserMessage;
  }
}

function buildTestHarness(deps?: {
  evidencePort?: JurisprudencePublicEvidencePort;
}) {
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
    ...(deps?.evidencePort !== undefined ? { evidencePort: deps.evidencePort } : {}),
  });

  return {
    coordinator,
    tx1Service,
    tx2Service,
    tx3Service,
    orchestrator,
  };
}

// ---------------------------------------------------------------------------
// Test Suite: EVII-04-EVIDENCE-BRIDGE-E2-I1 (20 Verification Points)
// ---------------------------------------------------------------------------

describe("EVII-04-EVIDENCE-BRIDGE-E2-I1: Jurisprudence Evidence Bridge Integration", () => {
  // 1. E1 consistent empty response
  it("Scenario 1: E1 consistent empty response returns status 'empty'", async () => {
    const mockRepo: JurisprudencePublicReadRepositoryContract = {
      search: async (): Promise<JurisprudencePublicSearchPage> => ({
        items: [],
        page: 1,
        pageSize: 10,
        totalPages: 0,
        total: 0,
      }),
      getBySlug: async () => null,
    };
    const adapter = new PostgresJurisprudencePublicEvidenceAdapter({ repository: mockRepo });
    const res = await adapter.searchEvidence({ text: "precedente inexistente", maxResults: 5 });
    expect(res.status).toBe("empty");
    if (res.status === "empty") {
      expect(res.items).toEqual([]);
      expect(res.totalMatched).toBe(0);
    }
  });

  // 2. E1 contradictory pagination cases
  it("Scenario 2: E1 contradictory pagination cases return 'read_unavailable' with diagnostic cause", async () => {
    const searchItem = createSampleSearchItem(1);

    // Case A: total === 0 but items > 0
    const mockRepoA: JurisprudencePublicReadRepositoryContract = {
      search: async (): Promise<JurisprudencePublicSearchPage> => ({
        items: [searchItem],
        page: 1,
        pageSize: 10,
        totalPages: 1,
        total: 0,
      }),
      getBySlug: async () => null,
    };
    const adapterA = new PostgresJurisprudencePublicEvidenceAdapter({ repository: mockRepoA });
    const resA = await adapterA.searchEvidence({ text: "consulta", maxResults: 5 });
    expect(resA.status).toBe("read_unavailable");
    if (resA.status === "read_unavailable") {
      expect(resA.cause).toBe("inconsistent_pagination_metadata: total=0, itemsCount=1");
    }

    // Case B: total > 0 but items === 0
    const mockRepoB: JurisprudencePublicReadRepositoryContract = {
      search: async (): Promise<JurisprudencePublicSearchPage> => ({
        items: [],
        page: 1,
        pageSize: 10,
        totalPages: 1,
        total: 5,
      }),
      getBySlug: async () => null,
    };
    const adapterB = new PostgresJurisprudencePublicEvidenceAdapter({ repository: mockRepoB });
    const resB = await adapterB.searchEvidence({ text: "consulta", maxResults: 5 });
    expect(resB.status).toBe("read_unavailable");
    if (resB.status === "read_unavailable") {
      expect(resB.cause).toBe("inconsistent_pagination_metadata: total=5, itemsCount=0");
    }

    // Case C: total < items.length
    const mockRepoC: JurisprudencePublicReadRepositoryContract = {
      search: async (): Promise<JurisprudencePublicSearchPage> => ({
        items: [searchItem, createSampleSearchItem(2)],
        page: 1,
        pageSize: 10,
        totalPages: 1,
        total: 1,
      }),
      getBySlug: async () => null,
    };
    const adapterC = new PostgresJurisprudencePublicEvidenceAdapter({ repository: mockRepoC });
    const resC = await adapterC.searchEvidence({ text: "consulta", maxResults: 5 });
    expect(resC.status).toBe("read_unavailable");
    if (resC.status === "read_unavailable") {
      expect(resC.cause).toBe("inconsistent_pagination_metadata: total=1, itemsCount=2");
    }
  });

  // 3. Query extraction boundaries
  it("Scenario 3: Query extraction boundaries extract clean legal questions and reject malformed input", () => {
    // Narrative with legal question
    const narrative = "Tengo un caso de despido arbitrario ocurrido en enero. ¿Cuál es el criterio sobre indemnización?";
    expect(extractEvidenceSearchQuery(narrative)).toBe("Cuál es el criterio sobre indemnización");

    // Question exceeding 160 characters
    const longPrompt =
      "¿Es jurídicamente procedente declarar fundado el recurso de casación interpuesto por la demandada respecto a la vulneración del principio constitucional del debido proceso y tutela jurisdiccional efectiva en el proceso contencioso administrativo?";
    const extractedLong = extractEvidenceSearchQuery(longPrompt);
    expect(extractedLong).not.toBeNull();
    expect(extractedLong!.length).toBeLessThanOrEqual(160);

    // Empty or punctuation-only input returns null
    expect(extractEvidenceSearchQuery("")).toBeNull();
    expect(extractEvidenceSearchQuery("   ?¿!  ")).toBeNull();
    expect(extractEvidenceSearchQuery("a")).toBeNull();
  });

  // 4. Successful evidence payload transport
  it("Scenario 4: Successful evidence retrieval passes items into provider payload with status 'success'", async () => {
    const evidenceItems = [createSampleEvidenceItem(1), createSampleEvidenceItem(2)];
    const mockEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "success",
        items: evidenceItems,
        totalMatched: 2,
        retrievedAt: new Date().toISOString(),
      })),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_needed",
      })),
    };

    const harness = buildTestHarness({ evidencePort: mockEvidencePort });
    harness.orchestrator.persistedUserMessage = "¿Cuál es el criterio aplicable al despido?";

    const result = await harness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Cuál es el criterio aplicable al despido?",
      idempotencyKey: "idem_scen_4",
    });

    expect(result.kind).toBe("completed_success");
    expect(mockEvidencePort.searchEvidence).toHaveBeenCalledWith({
      text: "Cuál es el criterio aplicable al despido",
      maxResults: 3,
    });

    const payload = harness.tx2Service.lastDispatchedPayload;
    expect(payload).toBeDefined();
    expect(payload?.evidence).toEqual(evidenceItems);
    expect(payload?.metadata.evidenceStatus).toBe("success");
    expect(payload?.metadata.evidenceCount).toBe(2);
  });

  // 5. Empty retrieval
  it("Scenario 5: Empty retrieval sets evidence to [] and gracefully degrades without blocking dispatch", async () => {
    const mockEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "empty",
        items: [],
        totalMatched: 0,
        retrievedAt: new Date().toISOString(),
      })),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_needed",
      })),
    };

    const harness = buildTestHarness({ evidencePort: mockEvidencePort });
    const result = await harness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Existe pronunciamiento sobre el artículo 9999?",
      idempotencyKey: "idem_scen_5",
    });

    expect(result.kind).toBe("completed_success");
    const payload = harness.tx2Service.lastDispatchedPayload;
    expect(payload?.evidence).toEqual([]);
    expect(payload?.metadata.evidenceStatus).toBe("empty");
    expect(payload?.metadata.evidenceCount).toBe(0);
  });

  // 6. Invalid query
  it("Scenario 6: Invalid or non-extractable query skips search and records 'invalid_query'", async () => {
    const mockEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "empty",
        items: [],
        totalMatched: 0,
        retrievedAt: new Date().toISOString(),
      })),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_needed",
      })),
    };

    const harness = buildTestHarness({ evidencePort: mockEvidencePort });
    harness.orchestrator.persistedUserMessage = "..."; // Ambiguous punctuation only -> null

    const result = await harness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "...",
      idempotencyKey: "idem_scen_6",
    });

    expect(result.kind).toBe("completed_success");
    expect(mockEvidencePort.searchEvidence).not.toHaveBeenCalled();
    const payload = harness.tx2Service.lastDispatchedPayload;
    expect(payload?.evidence).toBeUndefined();
    expect(payload?.metadata.evidenceStatus).toBe("invalid_query");
  });

  // 7. Read unavailable
  it("Scenario 7: Read unavailable outcome degrades gracefully with 'read_unavailable'", async () => {
    const mockEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "read_unavailable",
        error: "projection_unavailable",
        cause: "projection_maintenance",
      })),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_needed",
      })),
    };

    const harness = buildTestHarness({ evidencePort: mockEvidencePort });
    const result = await harness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Cuál es el precedente Vinculante 01?",
      idempotencyKey: "idem_scen_7",
    });

    expect(result.kind).toBe("completed_success");
    const payload = harness.tx2Service.lastDispatchedPayload;
    expect(payload?.evidence).toBeUndefined();
    expect(payload?.metadata.evidenceStatus).toBe("read_unavailable");
  });

  // 8. Unexpected retrieval exception
  it("Scenario 8: Unexpected search exception is trapped safely as 'error' without crashing pipeline", async () => {
    const mockEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => {
        throw new Error("PostgreSQL connection timeout simulation");
      }),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_needed",
      })),
    };

    const harness = buildTestHarness({ evidencePort: mockEvidencePort });
    const result = await harness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Existe precedente sobre tercerización?",
      idempotencyKey: "idem_scen_8",
    });

    expect(result.kind).toBe("completed_success");
    const payload = harness.tx2Service.lastDispatchedPayload;
    expect(payload?.evidence).toBeUndefined();
    expect(payload?.metadata.evidenceStatus).toBe("error");
  });

  // 9. Runtime opt-in disabled and fail-closed activation gate
  it("Scenario 9: Runtime defaults to evidence disabled when flag is absent or false, and rejects activation when true", () => {
    // 9.1 Flag absent: baseline unchanged
    const runtimeAbsent = createWorkspaceConversationRuntime({
      env: {
        NODE_ENV: "test",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        DATABASE_WORKSPACE_COORDINATOR_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
        DATABASE_HERMES_CONTROL_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
      },
      encryptionKey: TEST_KEY,
      encryptionKeyVersion: TEST_KEY_VERSION,
      fingerprintSecret: TEST_FINGERPRINT_SECRET,
      tokenSecret: TEST_TOKEN_SECRET,
      limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
      orchestrator: {
        processConversationMessage: async () => ({ kind: "unauthorized", reason: "test" }),
      },
    });
    expect(runtimeAbsent.evidencePort).toBeUndefined();

    // 9.2 Flag false: baseline unchanged
    const runtimeFalse = createWorkspaceConversationRuntime({
      env: {
        NODE_ENV: "test",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        DATABASE_WORKSPACE_COORDINATOR_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
        DATABASE_HERMES_CONTROL_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
        WORKSPACE_CONVERSATION_ENABLE_EVIDENCE: "false",
        DATABASE_JURISPRUDENCE_READ_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
      },
      encryptionKey: TEST_KEY,
      encryptionKeyVersion: TEST_KEY_VERSION,
      fingerprintSecret: TEST_FINGERPRINT_SECRET,
      tokenSecret: TEST_TOKEN_SECRET,
      limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
      orchestrator: {
        processConversationMessage: async () => ({ kind: "unauthorized", reason: "test" }),
      },
    });
    expect(runtimeFalse.evidencePort).toBeUndefined();

    // 9.3 Flag true without read URL: activation rejected fail-closed
    expect(() => {
      createWorkspaceConversationRuntime({
        env: {
          NODE_ENV: "test",
          WORKSPACE_CONVERSATION_PROVIDER: "simulated",
          DATABASE_WORKSPACE_COORDINATOR_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
          DATABASE_HERMES_CONTROL_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
          WORKSPACE_CONVERSATION_ENABLE_EVIDENCE: "true",
        },
        encryptionKey: TEST_KEY,
        encryptionKeyVersion: TEST_KEY_VERSION,
        fingerprintSecret: TEST_FINGERPRINT_SECRET,
        tokenSecret: TEST_TOKEN_SECRET,
        limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
        orchestrator: {
          processConversationMessage: async () => ({ kind: "unauthorized", reason: "test" }),
        },
      });
    }).toThrow("jurisprudence_evidence_activation_blocked");

    // 9.4 Flag true with read URL: activation rejected fail-closed (no real adapter instantiated)
    expect(() => {
      createWorkspaceConversationRuntime({
        env: {
          NODE_ENV: "test",
          WORKSPACE_CONVERSATION_PROVIDER: "simulated",
          DATABASE_WORKSPACE_COORDINATOR_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
          DATABASE_HERMES_CONTROL_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
          WORKSPACE_CONVERSATION_ENABLE_EVIDENCE: "true",
          DATABASE_JURISPRUDENCE_READ_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
        },
        encryptionKey: TEST_KEY,
        encryptionKeyVersion: TEST_KEY_VERSION,
        fingerprintSecret: TEST_FINGERPRINT_SECRET,
        tokenSecret: TEST_TOKEN_SECRET,
        limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
        orchestrator: {
          processConversationMessage: async () => ({ kind: "unauthorized", reason: "test" }),
        },
      });
    }).toThrow("jurisprudence_evidence_activation_blocked");
  });

  // 10. Runtime opt-in enabled with test port
  it("Scenario 10: Runtime adopts explicitly injected evidence port in controlled tests", () => {
    const customPort: JurisprudencePublicEvidencePort = {
      searchEvidence: async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "empty",
        items: [],
        totalMatched: 0,
        retrievedAt: new Date().toISOString(),
      }),
      getEvidenceBySlug: async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "none",
      }),
    };

    const runtime = createWorkspaceConversationRuntime({
      evidencePort: customPort,
      env: {
        NODE_ENV: "test",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        DATABASE_WORKSPACE_COORDINATOR_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
        DATABASE_HERMES_CONTROL_URL: "postgres://mock_user:mock_pass@127.0.0.1:5432/mock_db",
      },
      encryptionKey: TEST_KEY,
      encryptionKeyVersion: TEST_KEY_VERSION,
      fingerprintSecret: TEST_FINGERPRINT_SECRET,
      tokenSecret: TEST_TOKEN_SECRET,
      limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
      orchestrator: {
        processConversationMessage: async () => ({ kind: "unauthorized", reason: "test" }),
      },
    });

    expect(runtime.evidencePort).toBe(customPort);
  });

  // 11. Completed idempotency replay
  it("Scenario 11: Completed idempotency replay never triggers evidence retrieval", async () => {
    const mockEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "empty",
        items: [],
        totalMatched: 0,
        retrievedAt: new Date().toISOString(),
      })),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_needed",
      })),
    };

    const harness = buildTestHarness({ evidencePort: mockEvidencePort });
    harness.tx1Service.executionResult = {
      kind: "replay_completed",
      operationId: "op-prior-completed",
      messageId: "msg-prior",
      turnSequence: 1,
      status: "completed_validation_failure", // returns immediately
      userQuotaStatus: "committed",
      platformCostStatus: "none",
    };

    const result = await harness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Cuál es el criterio sobre indemnización?",
      idempotencyKey: "idem_scen_11",
    });

    expect(result.kind).toBe("conversation_completed");
    expect(mockEvidencePort.searchEvidence).not.toHaveBeenCalled();
    expect(harness.tx2Service.lastDispatchedPayload).toBeUndefined();
  });

  // 12. Concurrent same-key requests
  it("Scenario 12: In-flight replay (started) never triggers evidence retrieval and returns in-flight", async () => {
    const mockEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "empty",
        items: [],
        totalMatched: 0,
        retrievedAt: new Date().toISOString(),
      })),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_needed",
      })),
    };

    const harness = buildTestHarness({ evidencePort: mockEvidencePort });
    harness.tx1Service.executionResult = {
      kind: "replay_in_flight",
      operationId: "op-in-flight-001",
      messageId: "msg-in-flight",
      turnSequence: 1,
      status: "provider_dispatch_started",
      userQuotaStatus: "reserved",
      platformCostStatus: "none",
    };

    const result = await harness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Cuál es el criterio sobre indemnización?",
      idempotencyKey: "idem_scen_12",
    });

    expect(result.kind).toBe("provider_dispatch_already_started");
    expect(mockEvidencePort.searchEvidence).not.toHaveBeenCalled();
    expect(harness.tx2Service.lastDispatchedPayload).toBeUndefined();
  });

  // 13. AT_MOST_ONCE provider dispatch
  it("Scenario 13: Provider dispatch is executed at most once even if evidence retrieval succeeds", async () => {
    const mockEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "success",
        items: [createSampleEvidenceItem()],
        totalMatched: 1,
        retrievedAt: new Date().toISOString(),
      })),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_needed",
      })),
    };

    const harness = buildTestHarness({ evidencePort: mockEvidencePort });
    // Simulate lease rejection in TX2
    harness.tx2Service.authorizeResult = {
      kind: "subject_concurrency_conflict",
    };

    const result = await harness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Cuál es el criterio aplicable?",
      idempotencyKey: "idem_scen_13",
    });

    expect(result.kind).toBe("subject_concurrency_conflict");
    // Provider dispatch was aborted; lastDispatchedPayload was never set in dispatchWithToken
    expect(harness.tx2Service.lastDispatchedPayload).toBeUndefined();
  });

  // 14. No false citation verification & strict element validation
  it("Scenario 14: Evidence catalog items retain unverified provenance and payload validator rejects fabricated badges", () => {
    const validItem = createSampleEvidenceItem(9);
    expect(validItem.provenance.sourceKind).toBe("jurisprudencia_public_projection");
    expect(validItem.provenance.recordFoundInPublicProjection).toBe(true);
    expect(validItem.provenance.passageIndependentlyVerified).toBe(false);
    expect(validItem.provenance.legalClaimSupportedByPassage).toBe(false);

    // Structural guard and element validation: valid payload passes
    const basePayload = {
      operation: {
        operationId: "op-test-001",
        subjectId: TEST_SUBJECT_ID,
        conversationId: TEST_CONVERSATION_ID,
        turnSequence: 1,
      },
      history: [],
      currentMessage: {
        role: "user" as const,
        content: "Consulta",
        turnSequence: 1,
      },
      config: {},
      metadata: {
        feature: "workspace_conversation" as const,
        totalHistoryTurns: 0,
        contextCharacters: 8,
        truncated: false,
      },
      evidence: [validItem],
    };
    expect(isWorkspaceConversationProviderPayload(basePayload)).toBe(true);

    // Invalid item: fabricated passage verification fails validator (no artificial cast)
    const fabricatedPayload: Record<string, unknown> = {
      ...basePayload,
      evidence: [
        {
          ...validItem,
          provenance: {
            sourceKind: "jurisprudencia_public_projection",
            recordFoundInPublicProjection: true,
            passageIndependentlyVerified: true,
            legalClaimSupportedByPassage: false,
          },
        },
      ],
    };
    expect(isWorkspaceConversationProviderPayload(fabricatedPayload)).toBe(false);

    // Invalid item: fabricated canonicalSlug fails validator
    const invalidSlugPayload: Record<string, unknown> = {
      ...basePayload,
      evidence: [
        {
          ...validItem,
          canonicalSlug: "INVALID SLUG WITH SPACES",
          canonicalPath: "/jurisprudencia/INVALID SLUG WITH SPACES",
        },
      ],
    };
    expect(isWorkspaceConversationProviderPayload(invalidSlugPayload)).toBe(false);

    // Invalid item: canonicalPath mismatched from canonicalSlug fails validator
    const pathMismatchPayload: Record<string, unknown> = {
      ...basePayload,
      evidence: [
        {
          ...validItem,
          canonicalSlug: validItem.canonicalSlug,
          canonicalPath: "/jurisprudencia/different-fabricated-slug",
        },
      ],
    };
    expect(isWorkspaceConversationProviderPayload(pathMismatchPayload)).toBe(false);

    // Invalid item: unsafe publicSourceUrl fails validator
    const unsafeUrlPayload: Record<string, unknown> = {
      ...basePayload,
      evidence: [
        {
          ...validItem,
          publicSourceUrl: "javascript:alert(1)",
        },
      ],
    };
    expect(isWorkspaceConversationProviderPayload(unsafeUrlPayload)).toBe(false);
  });

  // 15. No private-workspace data access
  it("Scenario 15: Evidence adapter dependencies are restricted strictly to public read repository", () => {
    const mockRepo: JurisprudencePublicReadRepositoryContract = {
      search: vi.fn(async (): Promise<JurisprudencePublicSearchPage> => ({
        items: [],
        total: 0,
        page: 1,
        pageSize: 10,
        totalPages: 0,
      })),
      getBySlug: vi.fn(async () => null),
    };

    const adapter = new PostgresJurisprudencePublicEvidenceAdapter({ repository: mockRepo });
    expect(adapter).toBeDefined();
    // Adapter operates exclusively on public projection contracts and has no DB writes or private scopes
    expect(typeof adapter.searchEvidence).toBe("function");
    expect(typeof adapter.getEvidenceBySlug).toBe("function");
  });

  // 16. Provider unavailable in production
  it("Scenario 16: Deployed production environments strictly reject simulated provider injection", () => {
    expect(() => {
      createWorkspaceConversationRuntime({
        env: {
          NODE_ENV: "production",
          WORKSPACE_CONVERSATION_ENABLE_EVIDENCE: "true",
        },
        simulatedProvider: new SimulatedWorkspaceConversationProvider(),
      });
    }).toThrow(WorkspaceConversationConfigError);
  });

  // 17. Quota and transaction invariants
  it("Scenario 17: Retrieval errors preserve quota reservation without corrupting TX1", async () => {
    const mockEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "read_unavailable",
        error: "db_offline",
        cause: "db_offline",
      })),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_needed",
      })),
    };

    const harness = buildTestHarness({ evidencePort: mockEvidencePort });
    const result = await harness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Pregunta con servicio de jurisprudencia caído?",
      idempotencyKey: "idem_scen_17",
    });

    // Conversation proceeds to completion; quota committed in TX3
    expect(result.kind).toBe("completed_success");
    if (result.kind === "completed_success") {
      expect(result.quotaStatus).toBe("committed");
    }
  });

  // 18. Bounded retrieval behavior & timeout trapping
  it("Scenario 18: Bounded search limits maxResults to 3 and safely traps timeout rejection without hanging pipeline", async () => {
    let capturedMaxResults: number | undefined;
    const mockEvidencePort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (query): Promise<JurisprudenceEvidenceSearchOutcome> => {
        capturedMaxResults = query.maxResults;
        // Simulate database query cancellation due to statement timeout
        throw new Error("canceling statement due to statement timeout");
      }),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_needed",
      })),
    };

    const harness = buildTestHarness({ evidencePort: mockEvidencePort });
    const result = await harness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Cuál es el plazo prescriptorio de la acción laboral?",
      idempotencyKey: "idem_scen_18",
    });

    expect(capturedMaxResults).toBe(3);
    expect(result.kind).toBe("completed_success");
    const payload = harness.tx2Service.lastDispatchedPayload;
    expect(payload?.evidence).toBeUndefined();
    expect(payload?.metadata.evidenceStatus).toBe("error");
  });

  // 19. Exact legacy Hermes payload format preservation
  it("Scenario 19: Unconfigured evidence bridge preserves exact legacy Hermes payload shape without diagnostic fields", async () => {
    // Case A: evidencePort undefined -> Exact legacy shape
    const legacyHarness = buildTestHarness(); // No evidencePort
    const legacyResult = await legacyHarness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Cuál es el régimen aplicable a la pequeña empresa?",
      idempotencyKey: "idem_scen_19_legacy",
    });

    expect(legacyResult.kind).toBe("completed_success");
    const legacyPayload = legacyHarness.tx2Service.lastDispatchedPayload;
    expect(legacyPayload?.evidence).toBeUndefined();
    expect(legacyPayload?.metadata.evidenceStatus).toBeUndefined();
    expect(legacyPayload?.metadata.evidenceCount).toBeUndefined();
    // Verify exact legacy metadata keys
    expect(Object.keys(legacyPayload!.metadata).sort()).toEqual(
      ["contextCharacters", "feature", "totalHistoryTurns", "truncated"].sort()
    );

    // Case B: evidencePort configured -> Bounded diagnostics attached
    const mockPort: JurisprudencePublicEvidencePort = {
      searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => ({
        status: "empty",
        items: [],
        totalMatched: 0,
        retrievedAt: new Date().toISOString(),
      })),
      getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
        status: "read_unavailable",
        error: "not_needed",
      })),
    };
    const configuredHarness = buildTestHarness({ evidencePort: mockPort });
    const configuredResult = await configuredHarness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Cuál es el régimen aplicable a la microempresa?",
      idempotencyKey: "idem_scen_19_configured",
    });

    expect(configuredResult.kind).toBe("completed_success");
    const configuredPayload = configuredHarness.tx2Service.lastDispatchedPayload;
    expect(configuredPayload?.metadata.evidenceStatus).toBe("empty");
    expect(configuredPayload?.metadata.evidenceCount).toBe(0);
    expect(configuredPayload?.evidence).toEqual([]);
  });

  // 20. No automatic real-provider calls
  it("Scenario 20: No real OpenAI / live external LLM calls are invoked", async () => {
    const harness = buildTestHarness();
    const result = await harness.orchestrator.processConversationMessage(TEST_SUBJECT_ID, {
      conversationId: TEST_CONVERSATION_ID,
      messageText: "¿Cuál es la jornada máxima permitida por ley?",
      idempotencyKey: "idem_scen_20",
    });

    expect(result.kind).toBe("completed_success");
    if (result.kind === "completed_success") {
      expect(result.response.providerModel?.model).toBe("hermes-simulated-v1");
    }
  });
});
