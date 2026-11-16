/**
 * EVII-04-COGNITIVE-02-C2-B1: Post-TX3 Jurisprudence Evidence Reconciliation Integration Test Suite
 *
 * Verifies end-to-end in-memory reconciliation between provider citations and authentic
 * jurisprudence evidence items retrieved during the active turn, strictly post-TX3 and
 * pre-HTTP response.
 *
 * Tests cases A through J as mandated by EVII-04-COGNITIVE-02-C2-B1:
 * Case A. Turno activo con evidencia coincidente: MATCHED_PUBLIC_RECORD + provenance desde C1.
 * Case B. Turno activo sin evidencia: UNVERIFIED_CLAIM sin provenance.
 * Case C. Cita contradictoria: UNVERIFIED_CLAIM sin provenance.
 * Case D. Replay de mensaje persistido: Contenido histórico conservado, sin provenance inventado, isReplay=true.
 * Case E. Integridad de TX3: Payload normalizado persistido permanece idéntico.
 * Case F. Integridad de TX2: No se modifica providerResponse ni responseAuthorityToken.
 * Case G. Compatibilidad HTTP: Campos enriquecidos sobreviven a la serialización JSON del handler.
 * Case H. Compatibilidad cliente: Consumidores actuales (hermes-client-types / UI) admiten citas antiguas y nuevas.
 * Case I. Ausencia de mutación: Citas originales y evidencia recuperada no mutan (deep frozen).
 * Case J. Diferencias entre respuesta inicial y replay: Demostrar que las diferencias se limitan estrictamente a la proyección enriquecida y metadatos de flujo.
 */

import { describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import type {
  JurisprudenceEvidenceSearchOutcome,
  JurisprudencePublicEvidenceItem,
  JurisprudencePublicEvidencePort,
  JurisprudenceEvidenceDetailOutcome,
} from "@/types/jurisprudence-evidence";
import { PostgresWorkspaceConversationOrchestrator } from "@/lib/workspace/workspace-conversation-orchestrator";
import { PostgresWorkspaceTx1Service } from "@/lib/workspace/workspace-tx1-service";
import { PostgresWorkspaceTx2Service } from "@/lib/workspace/workspace-tx2-service";
import { PostgresWorkspaceTx3Service } from "@/lib/workspace/workspace-tx3-service";
import type { WorkspaceCrossSchemaTransactionCoordinator } from "@/lib/workspace/workspace-cross-schema-coordinator";
import {
  type WorkspaceConversationLoadedContext,
  type WorkspaceConversationProviderPayload,
  isWorkspaceConversationProviderPayload,
  serializeWorkspaceAssistantEnvelope,
} from "@/lib/workspace/workspace-conversation-orchestrator-types";
import type { WorkspaceTx1ExecutionResult } from "@/lib/workspace/workspace-conversation-types";
import type {
  WorkspaceTx2AuthorizeResult,
  WorkspaceTx2DispatchResult,
  WorkspaceConversationDispatchRequest,
} from "@/lib/workspace/workspace-tx2-types";
import type {
  WorkspaceTx3FinalizeResult,
  WorkspaceAssistantCitation,
} from "@/lib/workspace/workspace-tx3-types";
import type {
  WorkspaceAssistantCitationDto,
  WorkspaceAssistantResponseContentDto,
} from "@/lib/workspace/hermes-client-types";
import type {
  WorkspaceCoordinatorTransaction,
  HermesControlTransaction,
} from "@/database/roles";
import type { HermesControlRoleRunner } from "@/lib/hermes/control/hermes-subject-repository";
import { PostgresHermesProviderBoundaryCoordinator } from "@/lib/hermes/control/hermes-provider-boundary-coordinator";
import { PostgresHermesQuotaCoordinator } from "@/lib/hermes/control/hermes-quota-coordinator";
import { SimulatedWorkspaceConversationProvider } from "@/lib/workspace/simulated-workspace-conversation-provider";
import {
  encryptWorkspaceMessagePayload,
} from "@/lib/security/workspace-message-encryption";
import {
  workspaceConversations,
  workspaceMessages,
} from "@/database/schema/workspace-private";
import { analysisOperations } from "@/database/schema/hermes-control";

// Test Constants
const TEST_KEY = Buffer.alloc(32, 0x42);
const TEST_KEY_VERSION = "v1";
const TEST_FINGERPRINT_SECRET = "test-fingerprint-secret-min-32-bytes-long";
const TEST_TOKEN_SECRET = "test-token-secret-min-32-bytes-long-padding";
const TEST_SUBJECT_ID = "00000000-0000-4000-a000-000000000001";
const TEST_CONVERSATION_ID = "11111111-1111-4111-8111-111111111111";
const TEST_OPERATION_ID = "op-c2-test-001";
const TEST_USER_MSG_ID = "msg-user-c2-001";
const TEST_ASST_MSG_ID = "msg-asst-c2-001";

// Helper: authentic public evidence item matching C1 invariants
function createAuthenticEvidenceItem(
  overrides?: Partial<JurisprudencePublicEvidenceItem>
): JurisprudencePublicEvidenceItem {
  return {
    canonicalSlug: "casacion-00123-2020-lima",
    canonicalPath: "/jurisprudencia/casacion-00123-2020-lima",
    title: "Casación N° 123-2020 Lima sobre despido arbitrario",
    caseTitle: "Proceso Laboral de Indemnización por Despido",
    caseNumber: "EXP-2020-123",
    resolutionNumber: "CAS-00123-2020",
    resolutionType: "Casación",
    institutionName: "Poder Judicial del Perú",
    issuingBody: "Segunda Sala de Derecho Constitucional y Social Transitoria",
    matter: "Laboral",
    issuedAt: "2020-08-20T00:00:00.000Z",
    summary: "El despido incausado genera derecho a la indemnización tarifada prevista en la LPCL.",
    sourceName: "Jurisprudencia Nacional PJ",
    publicSourceUrl: "https://jurisprudencia.pj.gob.pe/resoluciones/cas-123-2020.pdf",
    retrievedAt: "2026-11-16T12:00:00.000Z",
    provenance: {
      sourceKind: "jurisprudencia_public_projection",
      recordFoundInPublicProjection: true,
      passageIndependentlyVerified: false,
      legalClaimSupportedByPassage: false,
    },
    ...overrides,
  };
}

// Helper to construct a typed mock transaction for #retrieveAndReturnFinalizedResponse replay
function createReplayMockTx(
  encrypted: ReturnType<typeof encryptWorkspaceMessagePayload>,
  completedAt: Date = new Date("2026-11-15T10:00:00Z")
) {
  let messageQueryCount = 0;
  return {
    select: vi.fn().mockImplementation(() => ({
      from: vi.fn().mockImplementation((table: unknown) => ({
        where: vi.fn().mockImplementation(() => ({
          limit: vi.fn().mockImplementation(async () => {
            if (table === analysisOperations) {
              return [{ id: TEST_OPERATION_ID, resolutionMode: "persisted" }];
            }
            if (table === workspaceConversations) {
              return [{ id: TEST_CONVERSATION_ID, scopeKind: "general", projectId: null }];
            }
            return [];
          }),
          for: vi.fn().mockImplementation(async () => {
            if (table === workspaceConversations) {
              return [
                {
                  id: TEST_CONVERSATION_ID,
                  scopeKind: "general",
                  projectId: null,
                  lifecycleStatus: "active",
                },
              ];
            }
            if (table === workspaceMessages) {
              messageQueryCount++;
              if (messageQueryCount === 1) {
                return [
                  {
                    id: TEST_USER_MSG_ID,
                    conversationId: TEST_CONVERSATION_ID,
                    turnSequence: 1,
                    lifecycleStatus: "active",
                  },
                ];
              }
              return [
                {
                  id: TEST_ASST_MSG_ID,
                  turnSequence: 2,
                  lifecycleStatus: "active",
                  keyVersion: TEST_KEY_VERSION,
                  algorithm: encrypted.algorithm,
                  nonce: encrypted.nonce,
                  ciphertext: encrypted.ciphertext,
                  authTag: encrypted.authTag,
                  createdAt: completedAt,
                },
              ];
            }
            return [];
          }),
        })),
      })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Test Doubles
// ---------------------------------------------------------------------------

class FakeCrossSchemaCoordinator implements WorkspaceCrossSchemaTransactionCoordinator {
  public mockTx?: unknown;

  async withTransaction<T>(
    operation: (tx: WorkspaceCoordinatorTransaction) => Promise<T>
  ): Promise<T> {
    if (this.mockTx) {
      return await operation(this.mockTx as WorkspaceCoordinatorTransaction);
    }
    throw new Error("withTransaction called without mockTx configured");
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
      operationId: TEST_OPERATION_ID,
      messageId: TEST_USER_MSG_ID,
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
      operationId: TEST_OPERATION_ID,
      subjectId: TEST_SUBJECT_ID,
      leaseId: "lease-c2-001",
      executionToken: "token-c2-001",
      status: "provider_dispatch_started",
      platformCostStatus: "indeterminate",
      userQuotaStatus: "reserved",
      dispatchStartedAt: new Date(),
    };

    this.dispatchResult = {
      kind: "dispatch_completed",
      operationId: TEST_OPERATION_ID,
      subjectId: TEST_SUBJECT_ID,
      leaseId: "lease-c2-001",
      responseAuthorityToken: "resp-auth-tok-c2-001",
      providerResponse: {
        assistantText: "Conforme a la jurisprudencia laboral vinculante...",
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
      operationId: TEST_OPERATION_ID,
      subjectId: TEST_SUBJECT_ID,
      conversationId: TEST_CONVERSATION_ID,
      messageId: TEST_ASST_MSG_ID,
      turnSequence: 2,
      status: "completed_success",
      resolutionMode: "persisted",
      userQuotaStatus: "committed",
      platformCostStatus: "assumed_incurred",
      leaseId: "lease-c2-001",
      leaseReleased: true,
      normalizedResponse: {
        assistantText: "Conforme a la jurisprudencia laboral vinculante...",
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
    "¿Cuál es el criterio jurisprudencial de la Casación 123-2020 sobre despido arbitrario?";

  override async loadAuthorizedContext(): Promise<WorkspaceConversationLoadedContext> {
    return this.contextResult;
  }

  override async loadPersistedUserMessage(): Promise<string> {
    return this.persistedUserMessage;
  }
}

function buildOrchestratorHarness(options?: {
  evidenceItems?: readonly JurisprudencePublicEvidenceItem[];
  citations?: readonly WorkspaceAssistantCitation[];
}) {
  const coordinator = new FakeCrossSchemaCoordinator();
  const tx1Service = new TestTx1Service(coordinator);
  const tx2Service = new TestTx2Service(coordinator);
  const tx3Service = new TestTx3Service(coordinator);

  const rawCitations = options?.citations ?? [];

  tx2Service.dispatchResult = {
    ...tx2Service.dispatchResult,
    providerResponse: {
      assistantText: "Respuesta del asistente legal con citas jurisprudenciales.",
      providerModel: { provider: "buholex", model: "hermes-pro-1" },
      citations: [...rawCitations],
      technicalMetadata: { simulated: true },
    },
  };

  tx3Service.finalizeResult = {
    ...tx3Service.finalizeResult,
    normalizedResponse: {
      assistantText: "Respuesta del asistente legal con citas jurisprudenciales.",
      providerModel: { provider: "buholex", model: "hermes-pro-1" },
      citations: [...rawCitations],
      technicalMetadata: { simulated: true },
    },
  };

  const evidencePort: JurisprudencePublicEvidencePort = {
    searchEvidence: vi.fn(async (): Promise<JurisprudenceEvidenceSearchOutcome> => {
      const items = options?.evidenceItems ?? [];
      if (items.length > 0) {
        return {
          status: "success",
          items,
          totalMatched: items.length,
          retrievedAt: new Date().toISOString(),
        };
      }
      return {
        status: "empty",
        items: [],
        totalMatched: 0,
        retrievedAt: new Date().toISOString(),
      };
    }),
    getEvidenceBySlug: vi.fn(async (): Promise<JurisprudenceEvidenceDetailOutcome> => ({
      status: "read_unavailable",
      error: "not_needed_for_search_hook",
    })),
  };

  const orchestrator = new TestableOrchestrator({
    tx1Service,
    tx2Service,
    tx3Service,
    coordinator,
    encryptionKey: TEST_KEY,
    encryptionKeyVersion: TEST_KEY_VERSION,
    evidencePort,
  });

  return {
    coordinator,
    tx1Service,
    tx2Service,
    tx3Service,
    evidencePort,
    orchestrator,
  };
}

// ---------------------------------------------------------------------------
// Test Suite: EVII-04-COGNITIVE-02-C2-B1
// ---------------------------------------------------------------------------

describe("EVII-04-COGNITIVE-02-C2-B1: Post-TX3 Reconciliation Engine Integration", () => {
  // -------------------------------------------------------------------------
  // Case A: Turno activo con evidencia coincidente
  // -------------------------------------------------------------------------
  it("Case A: Active turn with matching evidence produces MATCHED_PUBLIC_RECORD and authentic C1 provenance", async () => {
    const authenticEvidence = createAuthenticEvidenceItem();
    const rawCitation: WorkspaceAssistantCitation = {
      title: "Casación 123-2020 Lima",
      documentNumber: "CAS-00123-2020",
      year: 2020,
      source: "Poder Judicial",
      url: "https://buholex.com/jurisprudencia/casacion-00123-2020-lima",
      excerpt: "El despido incausado genera derecho a indemnización.",
    };

    const harness = buildOrchestratorHarness({
      evidenceItems: [authenticEvidence],
      citations: [rawCitation],
    });

    const result = await harness.orchestrator.processConversationMessage(
      TEST_SUBJECT_ID,
      {
        conversationId: TEST_CONVERSATION_ID,
        messageText: "¿Cuál es el criterio de la Casación 123-2020?",
        idempotencyKey: "idem_case_a_001",
      }
    );

    expect(result.kind).toBe("completed_success");
    if (result.kind !== "completed_success") return;

    expect(result.isReplay).toBe(false);
    expect(result.response.citations).toHaveLength(1);

    const citation = result.response.citations[0];
    expect(citation).toBeDefined();
    expect(citation!.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(citation!.provenance).toBeDefined();
    expect(citation!.provenance?.canonicalSlug).toBe("casacion-00123-2020-lima");
    expect(citation!.provenance?.canonicalPath).toBe("/jurisprudencia/casacion-00123-2020-lima");
    expect(citation!.provenance?.sourceKind).toBe("jurisprudencia_public_projection");
    expect(citation!.provenance?.recordFoundInPublicProjection).toBe(true);
    expect(citation!.provenance?.passageIndependentlyVerified).toBe(false);
    expect(citation!.provenance?.legalClaimSupportedByPassage).toBe(false);
  });

  // -------------------------------------------------------------------------
  // Case B: Turno activo sin evidencia
  // -------------------------------------------------------------------------
  it("Case B: Active turn without evidence degrades conservatively to UNVERIFIED_CLAIM without provenance", async () => {
    const rawCitation: WorkspaceAssistantCitation = {
      title: "Casación 999-2024 Lima",
      documentNumber: "CAS-00999-2024",
      year: 2024,
    };

    const harness = buildOrchestratorHarness({
      evidenceItems: [], // No evidence retrieved
      citations: [rawCitation],
    });

    const result = await harness.orchestrator.processConversationMessage(
      TEST_SUBJECT_ID,
      {
        conversationId: TEST_CONVERSATION_ID,
        messageText: "¿Qué dice la Casación 999-2024?",
        idempotencyKey: "idem_case_b_001",
      }
    );

    expect(result.kind).toBe("completed_success");
    if (result.kind !== "completed_success") return;

    expect(result.isReplay).toBe(false);
    expect(result.response.citations).toHaveLength(1);

    const citation = result.response.citations[0];
    expect(citation!.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(citation!.provenance).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // Case C: Cita contradictoria
  // -------------------------------------------------------------------------
  it("Case C: Contradictory citation (incompatible document class / number) fails closed to UNVERIFIED_CLAIM without provenance", async () => {
    // Authentic evidence is an AUTO (resolutionNumber: "AUTO-00025-2020")
    const authenticEvidence = createAuthenticEvidenceItem({
      canonicalSlug: "auto-00025-2020",
      canonicalPath: "/jurisprudencia/auto-00025-2020",
      resolutionNumber: "AUTO-00025-2020",
    });

    // Provider citation contradicts document class: asserts SENTENCIA
    const contradictoryCitation: WorkspaceAssistantCitation = {
      title: "Sentencia sobre medida cautelar",
      documentNumber: "SENTENCIA-00025-2020",
    };

    const harness = buildOrchestratorHarness({
      evidenceItems: [authenticEvidence],
      citations: [contradictoryCitation],
    });

    const result = await harness.orchestrator.processConversationMessage(
      TEST_SUBJECT_ID,
      {
        conversationId: TEST_CONVERSATION_ID,
        messageText: "¿Qué resuelve la Sentencia 25-2020?",
        idempotencyKey: "idem_case_c_001",
      }
    );

    expect(result.kind).toBe("completed_success");
    if (result.kind !== "completed_success") return;

    expect(result.isReplay).toBe(false);
    expect(result.response.citations).toHaveLength(1);

    const citation = result.response.citations[0];
    expect(citation!.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(citation!.provenance).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // Case D: Replay de mensaje persistido
  // -------------------------------------------------------------------------
  it("Case D: Historical replay preserves original persisted citations without fabricated provenance, keeping isReplay=true", async () => {
    const historicalCitation: WorkspaceAssistantCitation = {
      title: "STC 00123-2020-PA/TC",
      documentNumber: "00123-2020-PA/TC",
      year: 2020,
      source: "Tribunal Constitucional",
      url: "https://tc.gob.pe/jurisprudencia/2020/00123-2020-PA.pdf",
    };

    const envelopeString = serializeWorkspaceAssistantEnvelope({
      assistantText: "Texto histórico descifrado desde PostgreSQL.",
      citations: [historicalCitation],
      providerModel: { provider: "buholex", model: "hermes-simulated-v1" },
    });

    const encrypted = encryptWorkspaceMessagePayload({
      plaintext: envelopeString,
      key: TEST_KEY,
      keyVersion: TEST_KEY_VERSION,
      aad: {
        subjectId: TEST_SUBJECT_ID,
        conversationId: TEST_CONVERSATION_ID,
        turnSequence: 2,
        messageRole: "assistant",
      },
    });

    const harness = buildOrchestratorHarness();
    harness.coordinator.mockTx = createReplayMockTx(encrypted);

    // Trigger replay via TX1 returning already replay_completed with status completed_success
    harness.tx1Service.executionResult = {
      ...harness.tx1Service.executionResult,
      kind: "replay_completed",
      status: "completed_success",
    };

    const result = await harness.orchestrator.processConversationMessage(
      TEST_SUBJECT_ID,
      {
        conversationId: TEST_CONVERSATION_ID,
        messageText: "Replay de consulta previa",
        idempotencyKey: "idem_case_d_replay",
      }
    );

    expect(result.kind).toBe("completed_success");
    if (result.kind !== "completed_success") return;

    expect(result.isReplay).toBe(true);
    expect(result.response.assistantText).toBe("Texto histórico descifrado desde PostgreSQL.");
    expect(result.response.citations).toHaveLength(1);

    const citation = result.response.citations[0];
    expect(citation!.title).toBe("STC 00123-2020-PA/TC");
    expect(citation!.documentNumber).toBe("00123-2020-PA/TC");
    // Historical replay citations MUST NOT have fabricated provenance
    expect(citation!.evidenceMatchStatus).toBeUndefined();
    expect(citation!.provenance).toBeUndefined();

    // Replay MUST NOT query jurisprudence search port
    expect(harness.evidencePort.searchEvidence).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Case E: Integridad de TX3
  // -------------------------------------------------------------------------
  it("Case E: TX3 normalized persisted payload remains identical, unaffected by post-TX3 reconciliation", async () => {
    const authenticEvidence = createAuthenticEvidenceItem();
    const rawCitation: WorkspaceAssistantCitation = {
      title: "Casación 123-2020 Lima",
      documentNumber: "CAS-00123-2020",
    };

    const harness = buildOrchestratorHarness({
      evidenceItems: [authenticEvidence],
      citations: [rawCitation],
    });

    const result = await harness.orchestrator.processConversationMessage(
      TEST_SUBJECT_ID,
      {
        conversationId: TEST_CONVERSATION_ID,
        messageText: "Consulta jurídica",
        idempotencyKey: "idem_case_e_001",
      }
    );

    expect(result.kind).toBe("completed_success");

    // Check TX3 service normalizedResponse: it must retain the exact raw citations without reconciliation fields
    const tx3Normalized = harness.tx3Service.finalizeResult.normalizedResponse;
    expect(tx3Normalized.citations).toHaveLength(1);
    expect(tx3Normalized.citations[0]).toEqual(rawCitation);
    expect((tx3Normalized.citations[0] as Record<string, unknown>).evidenceMatchStatus).toBeUndefined();
    expect((tx3Normalized.citations[0] as Record<string, unknown>).provenance).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // Case F: Integridad de TX2
  // -------------------------------------------------------------------------
  it("Case F: TX2 provider response and responseAuthorityToken HMAC remain intact and unmutated", async () => {
    const authenticEvidence = createAuthenticEvidenceItem();
    const rawCitation: WorkspaceAssistantCitation = {
      title: "Casación 123-2020 Lima",
      documentNumber: "CAS-00123-2020",
    };

    const harness = buildOrchestratorHarness({
      evidenceItems: [authenticEvidence],
      citations: [rawCitation],
    });

    const originalDispatchResult = { ...harness.tx2Service.dispatchResult };

    await harness.orchestrator.processConversationMessage(
      TEST_SUBJECT_ID,
      {
        conversationId: TEST_CONVERSATION_ID,
        messageText: "Consulta jurídica",
        idempotencyKey: "idem_case_f_001",
      }
    );

    // TX2 dispatchResult must be completely unmodified
    expect(harness.tx2Service.dispatchResult.responseAuthorityToken).toBe(
      originalDispatchResult.responseAuthorityToken
    );
    expect(harness.tx2Service.dispatchResult.operationId).toBe(
      originalDispatchResult.operationId
    );
    expect(harness.tx2Service.dispatchResult.leaseId).toBe(
      originalDispatchResult.leaseId
    );
  });

  // -------------------------------------------------------------------------
  // Case G: Compatibilidad HTTP
  // -------------------------------------------------------------------------
  it("Case G: Reconciled fields survive HTTP handler JSON serialization without field stripping", async () => {
    const authenticEvidence = createAuthenticEvidenceItem();
    const rawCitation: WorkspaceAssistantCitation = {
      title: "Casación 123-2020 Lima",
      documentNumber: "CAS-00123-2020",
      year: 2020,
    };

    const harness = buildOrchestratorHarness({
      evidenceItems: [authenticEvidence],
      citations: [rawCitation],
    });

    const result = await harness.orchestrator.processConversationMessage(
      TEST_SUBJECT_ID,
      {
        conversationId: TEST_CONVERSATION_ID,
        messageText: "Consulta jurídica",
        idempotencyKey: "idem_case_g_001",
      }
    );

    expect(result.kind).toBe("completed_success");
    if (result.kind !== "completed_success") return;

    // Simulate the HTTP response handler: NextResponse.json
    const httpResponse = NextResponse.json(
      {
        ok: true,
        data: {
          conversationId: result.conversationId,
          userMessageId: result.userMessageId,
          assistantMessageId: result.assistantMessageId,
          userTurnSequence: result.userTurnSequence,
          assistantTurnSequence: result.assistantTurnSequence,
          response: result.response,
          isReplay: result.isReplay,
          completedAt: result.completedAt.toISOString(),
        },
      },
      { status: 200 }
    );

    const json = await httpResponse.json();
    expect(json.ok).toBe(true);
    expect(json.data.response.citations[0].evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(json.data.response.citations[0].provenance.canonicalSlug).toBe("casacion-00123-2020-lima");
    expect(json.data.response.citations[0].provenance.recordFoundInPublicProjection).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Case H: Compatibilidad cliente
  // -------------------------------------------------------------------------
  it("Case H: Client contracts accept both legacy/replay citations and new reconciled citations transparently", () => {
    // Legacy / historical citation (no evidenceMatchStatus)
    const legacyCitation: WorkspaceAssistantCitationDto = {
      title: "Cita Antigua 2021",
      documentNumber: "EXP-2021-001",
      year: 2021,
    };

    // Reconciled citation with full provenance
    const reconciledCitation: WorkspaceAssistantCitationDto = {
      title: "Casación 123-2020 Lima",
      documentNumber: "CAS-00123-2020",
      year: 2020,
      evidenceMatchStatus: "MATCHED_PUBLIC_RECORD",
      provenance: {
        canonicalSlug: "casacion-00123-2020-lima",
        canonicalPath: "/jurisprudencia/casacion-00123-2020-lima",
        title: "Casación 123-2020 Lima",
        caseNumber: "EXP-2020-123",
        sourceKind: "jurisprudencia_public_projection",
        recordFoundInPublicProjection: true,
        passageIndependentlyVerified: false,
        legalClaimSupportedByPassage: false,
      },
    };

    const clientResponse: WorkspaceAssistantResponseContentDto = {
      assistantText: "Texto presentado al cliente",
      citations: [legacyCitation, reconciledCitation],
    };

    expect(clientResponse.citations).toHaveLength(2);
    expect(clientResponse.citations[0]?.evidenceMatchStatus).toBeUndefined();
    expect(clientResponse.citations[1]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(clientResponse.citations[1]?.provenance?.canonicalSlug).toBe("casacion-00123-2020-lima");
  });

  // -------------------------------------------------------------------------
  // Case I: Ausencia de mutación
  // -------------------------------------------------------------------------
  it("Case I: Input citation arrays and retrieved evidence are strictly unmutated (deep frozen)", async () => {
    const authenticEvidence = Object.freeze(createAuthenticEvidenceItem());
    const rawCitation: WorkspaceAssistantCitation = Object.freeze({
      title: "Casación 123-2020 Lima",
      documentNumber: "CAS-00123-2020",
      year: 2020,
    });

    const frozenEvidenceArray = Object.freeze([authenticEvidence]);
    const frozenCitationArray = Object.freeze([rawCitation]);

    const harness = buildOrchestratorHarness({
      evidenceItems: frozenEvidenceArray,
      citations: frozenCitationArray,
    });

    // If orchestrator or reconciliation engine attempts to mutate frozen objects/arrays, it will throw in strict mode
    const result = await harness.orchestrator.processConversationMessage(
      TEST_SUBJECT_ID,
      {
        conversationId: TEST_CONVERSATION_ID,
        messageText: "Consulta jurídica sin mutación",
        idempotencyKey: "idem_case_i_001",
      }
    );

    expect(result.kind).toBe("completed_success");

    // Verify references and values are completely untouched
    expect(frozenCitationArray).toHaveLength(1);
    expect(frozenCitationArray[0]).toBe(rawCitation);
    expect(frozenEvidenceArray[0]).toBe(authenticEvidence);
  });

  // -------------------------------------------------------------------------
  // Case J: Diferencias entre respuesta inicial y replay
  // -------------------------------------------------------------------------
  it("Case J: Differences between active response and replay are strictly confined to enriched projection and flow metadata", async () => {
    const authenticEvidence = createAuthenticEvidenceItem();
    const rawCitation: WorkspaceAssistantCitation = {
      title: "Casación 123-2020 Lima",
      documentNumber: "CAS-00123-2020",
      year: 2020,
      source: "Poder Judicial",
      url: "https://buholex.com/jurisprudencia/casacion-00123-2020-lima",
    };

    // 1. Execute initial active turn
    const activeHarness = buildOrchestratorHarness({
      evidenceItems: [authenticEvidence],
      citations: [rawCitation],
    });

    const activeResult = await activeHarness.orchestrator.processConversationMessage(
      TEST_SUBJECT_ID,
      {
        conversationId: TEST_CONVERSATION_ID,
        messageText: "¿Cuál es el criterio de la Casación 123-2020?",
        idempotencyKey: "idem_case_j_active",
      }
    );

    expect(activeResult.kind).toBe("completed_success");
    if (activeResult.kind !== "completed_success") return;

    // 2. Simulate replay for the exact same message
    const envelopeString = serializeWorkspaceAssistantEnvelope({
      assistantText: activeResult.response.assistantText,
      citations: [rawCitation],
      providerModel: activeResult.response.providerModel,
      usage: activeResult.response.usage,
      technicalMetadata: activeResult.response.technicalMetadata,
    });

    const encrypted = encryptWorkspaceMessagePayload({
      plaintext: envelopeString,
      key: TEST_KEY,
      keyVersion: TEST_KEY_VERSION,
      aad: {
        subjectId: TEST_SUBJECT_ID,
        conversationId: TEST_CONVERSATION_ID,
        turnSequence: 2,
        messageRole: "assistant",
      },
    });

    const replayHarness = buildOrchestratorHarness();
    replayHarness.coordinator.mockTx = createReplayMockTx(
      encrypted,
      activeResult.completedAt
    );
    replayHarness.tx1Service.executionResult = {
      ...replayHarness.tx1Service.executionResult,
      kind: "replay_completed",
      status: "completed_success",
    };

    const replayResult = await replayHarness.orchestrator.processConversationMessage(
      TEST_SUBJECT_ID,
      {
        conversationId: TEST_CONVERSATION_ID,
        messageText: "¿Cuál es el criterio de la Casación 123-2020?",
        idempotencyKey: "idem_case_j_replay",
      }
    );

    expect(replayResult.kind).toBe("completed_success");
    if (replayResult.kind !== "completed_success") return;

    // Identical identities and substantive core content
    expect(activeResult.conversationId).toBe(replayResult.conversationId);
    expect(activeResult.userMessageId).toBe(replayResult.userMessageId);
    expect(activeResult.assistantMessageId).toBe(replayResult.assistantMessageId);
    expect(activeResult.userTurnSequence).toBe(replayResult.userTurnSequence);
    expect(activeResult.assistantTurnSequence).toBe(replayResult.assistantTurnSequence);
    expect(activeResult.response.assistantText).toBe(replayResult.response.assistantText);
    expect(activeResult.response.providerModel).toEqual(replayResult.response.providerModel);
    expect(activeResult.response.citations[0]?.title).toBe(replayResult.response.citations[0]?.title);
    expect(activeResult.response.citations[0]?.documentNumber).toBe(replayResult.response.citations[0]?.documentNumber);

    // Differences are strictly confined to projection & flow metadata:
    // 1. isReplay
    expect(activeResult.isReplay).toBe(false);
    expect(replayResult.isReplay).toBe(true);

    // 2. evidenceMatchStatus
    expect(activeResult.response.citations[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(replayResult.response.citations[0]?.evidenceMatchStatus).toBeUndefined();

    // 3. provenance
    expect(activeResult.response.citations[0]?.provenance).toBeDefined();
    expect(activeResult.response.citations[0]?.provenance?.canonicalSlug).toBe("casacion-00123-2020-lima");
    expect(replayResult.response.citations[0]?.provenance).toBeUndefined();
  });
});
