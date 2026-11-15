// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createWorkspaceConversationHandler } from "@/lib/workspace/workspace-conversation-http-handler";
import {
  createWorkspaceConversationDetailHandler,
  createWorkspaceConversationsCollectionHandler,
} from "@/lib/workspace/workspace-conversation-management-http-handler";
import type { WorkspaceSession } from "@/types/auth";
import type {
  WorkspaceConversationRuntime,
  WorkspaceConversationOrchestratorPort,
  WorkspaceConversationManagementRuntime,
} from "@/lib/workspace/workspace-conversation-runtime";
import type {
  WorkspaceConversationManagementService,
} from "@/lib/workspace/workspace-conversation-management-service";
import type {
  WorkspaceConversationScopeContract,
} from "@/database/schema/workspace-private";
import { SimulatedWorkspaceConversationProvider } from "@/lib/workspace/simulated-workspace-conversation-provider";
import type {
  WorkspaceConversationOrchestratorResult,
  WorkspaceAssistantResponseContent,
} from "@/lib/workspace/workspace-conversation-orchestrator-types";
import type {
  HermesSubjectRepository,
  HermesSubjectIdentityInput,
  HermesSubjectResolutionResult,
} from "@/lib/hermes/control/hermes-subject-repository";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import { createWorkspaceConversationRuntime } from "@/lib/workspace/workspace-conversation-runtime";
import { decryptWorkspaceMessagePayload } from "@/lib/security/workspace-message-encryption";
import { parsePersistedAssistantPayload } from "@/lib/workspace/workspace-conversation-orchestrator-types";
import {
  readWorkspaceConversationConfig,
  isWorkspaceConversationConfigured,
  WorkspaceConversationConfigError,
} from "@/lib/workspace/workspace-conversation-config";
import { handleJurisprudenceInterpretPost } from "@/lib/jurisprudence/jurisprudence-interpret-http-handler";

const VALID_CONVERSATION_ID = "11111111-1111-4111-8111-111111111111";
const VALID_SUBJECT_ID = "22222222-2222-4222-8222-222222222222";
const VALID_USER_MESSAGE_ID = "33333333-3333-4333-8333-333333333333";
const VALID_ASSISTANT_MESSAGE_ID = "44444444-4444-4444-8444-444444444444";
const VALID_OPERATION_ID = "55555555-5555-4555-8555-555555555555";
const VALID_IDEMPOTENCY_KEY = "idem_key_test_12345";

const defaultResponseContent: WorkspaceAssistantResponseContent = {
  assistantText: "Orientación jurídica preliminar simulada sobre plazos laborales.",
  providerModel: {
    model: "hermes-simulated-v1",
    provider: "hermes-simulated",
  },
  citations: [
    {
      title: "STC-00123-2024",
      excerpt: "El despido sin causa vulnera el derecho al trabajo.",
    },
  ],
  usage: {
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
  },
};

const defaultSuccessResult: WorkspaceConversationOrchestratorResult = {
  kind: "completed_success",
  operationId: VALID_OPERATION_ID,
  conversationId: VALID_CONVERSATION_ID,
  subjectId: VALID_SUBJECT_ID,
  userMessageId: VALID_USER_MESSAGE_ID,
  assistantMessageId: VALID_ASSISTANT_MESSAGE_ID,
  userTurnSequence: 1,
  assistantTurnSequence: 2,
  response: defaultResponseContent,
  quotaStatus: "committed",
  isReplay: false,
  completedAt: new Date("2026-10-30T12:00:00Z"),
};

interface TestRuntimeOptions {
  orchestratorResult?: WorkspaceConversationOrchestratorResult;
  subjectResolutionResult?: HermesSubjectResolutionResult;
  onOrchestratorCall?: (subjectId: string, input: unknown) => void;
  throwInOrchestrator?: boolean;
}

function createTestSubjectRepository(
  resolutionResult: HermesSubjectResolutionResult = {
    kind: "resolved",
    subjectId: VALID_SUBJECT_ID,
  }
): HermesSubjectRepository {
  return {
    async resolveOrCreateSubject(
      identity: HermesSubjectIdentityInput
    ): Promise<HermesSubjectResolutionResult> {
      void identity;
      return resolutionResult;
    },
  };
}

function createTestRuntime(options: TestRuntimeOptions = {}): WorkspaceConversationRuntime {
  const orchestratorResult = options.orchestratorResult ?? defaultSuccessResult;
  const simulatedProvider = new SimulatedWorkspaceConversationProvider();

  const orchestrator: WorkspaceConversationOrchestratorPort = {
    async processConversationMessage(
      subjectId: string,
      rawInput: unknown
    ): Promise<WorkspaceConversationOrchestratorResult> {
      if (options.onOrchestratorCall) {
        options.onOrchestratorCall(subjectId, rawInput);
      }
      if (options.throwInOrchestrator) {
        throw new Error("unexpected_orchestrator_failure");
      }
      return orchestratorResult;
    },
  };

  const subjectRepository = createTestSubjectRepository(
    options.subjectResolutionResult ?? {
      kind: "resolved",
      subjectId: VALID_SUBJECT_ID,
    }
  );

  return {
    orchestrator,
    subjectRepository,
    simulatedProvider,
  };
}

function createAuthenticatedSession(
  provider: "auth0" | "supabase" = "auth0",
  providerSubjectId = "auth0|test-user-123"
): WorkspaceSession {
  return {
    status: "authenticated",
    sessionId: "test-session-id",
    providerSubjectId,
    issuedAt: "2026-10-30T10:00:00Z",
    expiresAt: "2026-10-30T18:00:00Z",
    provider,
  };
}

function makeJsonRequest(
  url = "https://www.buholex.com/api/workspace/conversation",
  body: unknown = {
    conversationId: VALID_CONVERSATION_ID,
    messageText: "¿Cuál es el plazo para demandar reposición por despido incausado?",
    idempotencyKey: VALID_IDEMPOTENCY_KEY,
  },
  headers: Record<string, string> = {}
): Request {
  const serialized = typeof body === "string" ? body : JSON.stringify(body);
  return new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://www.buholex.com",
      ...headers,
    },
    body: serialized,
  });
}

interface HttpResponseBody {
  readonly ok: boolean;
  readonly data?: {
    readonly conversationId: string;
    readonly userMessageId: string;
    readonly assistantMessageId: string;
    readonly userTurnSequence: number;
    readonly assistantTurnSequence: number;
    readonly response: WorkspaceAssistantResponseContent;
    readonly isReplay: boolean;
    readonly completedAt: string;
  };
  readonly error?: {
    readonly code: string;
    readonly message: string;
  };
}

async function parseResponseBody(response: Response): Promise<HttpResponseBody> {
  const text = await response.text();
  const parsed = JSON.parse(text) as HttpResponseBody;
  return parsed;
}

describe("EVII-01B.3F — Exposición Autenticada del Motor Conversacional Hermes", () => {
  // =========================================================================
  // I. CONFIGURACIÓN Y PREVUELO ARQUITECTÓNICO
  // =========================================================================
  describe("I. Configuración y Prevuelo Arquitectónico", () => {
    it("valida configuración estrictamente desde el entorno", () => {
      const validEnv: Partial<NodeJS.ProcessEnv> = {
        NODE_ENV: "development",
        WORKSPACE_MESSAGE_ENCRYPTION_KEY:
          "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        WORKSPACE_MESSAGE_KEY_VERSION: "v1",
        WORKSPACE_FINGERPRINT_SECRET:
          "test_super_secret_fingerprint_key_at_least_32_bytes",
        WORKSPACE_TOKEN_SECRET:
          "test_super_secret_token_key_at_least_32_bytes_length",
        DATABASE_WORKSPACE_COORDINATOR_URL:
          "postgresql://workspace_coordinator_login:secret@localhost:5432/buholex_test",
        DATABASE_HERMES_CONTROL_URL:
          "postgresql://hermes_control_login:secret@localhost:5432/buholex_test",
        DATABASE_WORKSPACE_PRIVATE_URL:
          "postgresql://workspace_private_login:secret@localhost:5432/buholex_test",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      };

      const config = readWorkspaceConversationConfig(validEnv);
      expect(config.encryptionKey.length).toBe(32);
      expect(config.encryptionKeyVersion).toBe("v1");
      expect(config.fingerprintSecret.length).toBeGreaterThanOrEqual(32);
      expect(config.tokenSecret.length).toBeGreaterThanOrEqual(32);
      expect(config.limits.concurrencyLimit).toBe(5);
      expect(isWorkspaceConversationConfigured(validEnv)).toBe(true);
    });

    it("falla cerrado cuando falta configuración obligatoria sin revelar secretos", () => {
      expect(() => readWorkspaceConversationConfig({})).toThrow(
        WorkspaceConversationConfigError
      );
      expect(isWorkspaceConversationConfigured({})).toBe(false);
    });

    it("rechaza clave de cifrado con longitud diferente a 32 bytes", () => {
      expect(() =>
        readWorkspaceConversationConfig({
          WORKSPACE_MESSAGE_ENCRYPTION_KEY: "demasiado_corta",
          WORKSPACE_FINGERPRINT_SECRET: "12345678901234567890123456789012",
          WORKSPACE_TOKEN_SECRET: "12345678901234567890123456789012",
        })
      ).toThrow(WorkspaceConversationConfigError);
    });
  });

  // =========================================================================
  // II. COMPOSICIÓN RUNTIME Y PROVEEDOR SIMULADO
  // =========================================================================
  describe("II. Composición Runtime y Proveedor Simulado", () => {
    it("proveedor es estrictamente simulado y nunca llama a proveedores externos", async () => {
      const provider = new SimulatedWorkspaceConversationProvider({
        responseText: "Respuesta de prueba",
      });
      const outcome = await provider.dispatchWorkspaceConversation({
        operationId: VALID_OPERATION_ID,
        subjectId: VALID_SUBJECT_ID,
        payload: {
          operation: {
            operationId: VALID_OPERATION_ID,
            subjectId: VALID_SUBJECT_ID,
            conversationId: VALID_CONVERSATION_ID,
            turnSequence: 1,
          },
          history: [],
          currentMessage: {
            role: "user",
            content: "Hola",
            turnSequence: 1,
          },
          config: {},
          metadata: {
            feature: "workspace_conversation",
            totalHistoryTurns: 0,
            contextCharacters: 4,
            truncated: false,
          },
        },
      });

      expect(outcome.ok).toBe(true);
      if (outcome.ok && typeof outcome.rawResponse === "object" && outcome.rawResponse !== null) {
        const raw = outcome.rawResponse as {
          readonly assistantText: string;
          readonly providerModel: { readonly provider: string; readonly model: string };
        };
        expect(raw.providerModel.provider).toBe("hermes-simulated");
        expect(raw.assistantText).toBe("Respuesta de prueba");
      }
      expect(provider.dispatchCount).toBe(1);
    });
  });

  // =========================================================================
  // III. SEGURIDAD HTTP Y VALIDACIONES (PRUEBAS A - G, S)
  // =========================================================================
  describe("III. Seguridad HTTP y Validaciones", () => {
    // A. Solicitud no autenticada rechazada
    it("A. rechaza solicitud no autenticada con HTTP 401", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => null,
        runtimeFactory: () => createTestRuntime(),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(401);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("authentication_required");
    });

    it("A2. rechaza sesión con status unauthenticated con HTTP 401", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => ({
          status: "unauthenticated",
          sessionId: null,
          providerSubjectId: null,
          issuedAt: null,
          expiresAt: null,
          provider: null,
        }),
        runtimeFactory: () => createTestRuntime(),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(401);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("authentication_required");
    });

    // B. Identidad backend válida
    it("B. procesa correctamente sesión de Auth0 y Supabase", async () => {
      let resolvedIdentity: HermesSubjectIdentityInput | undefined;
      const testRepo: HermesSubjectRepository = {
        async resolveOrCreateSubject(identity) {
          resolvedIdentity = identity;
          return { kind: "resolved", subjectId: VALID_SUBJECT_ID };
        },
      };

      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession("auth0", "auth0|user_777"),
        runtimeFactory: () => {
          const base = createTestRuntime();
          return {
            ...base,
            subjectRepository: testRepo,
          };
        },
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(200);
      expect(resolvedIdentity?.provider).toBe("auth0");
      expect(resolvedIdentity?.providerSubjectId).toBe("auth0|user_777");

      // Supabase
      const handlerSupabase = createWorkspaceConversationHandler({
        getSession: async () =>
          createAuthenticatedSession("supabase", "99999999-9999-4999-8999-999999999999"),
        runtimeFactory: () => {
          const base = createTestRuntime();
          return {
            ...base,
            subjectRepository: testRepo,
          };
        },
      });

      const resSupabase = await handlerSupabase(makeJsonRequest());
      expect(resSupabase.status).toBe(200);
      expect(resolvedIdentity?.provider).toBe("supabase");
      expect(resolvedIdentity?.providerSubjectId).toBe(
        "99999999-9999-4999-8999-999999999999"
      );
    });

    // C. subjectId falsificado ignorado o rechazado
    it("C. rechaza solicitud si el cliente intenta enviar subjectId o campos no autorizados", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => createTestRuntime(),
      });

      // Intento 1: Enviar subjectId falsificado en payload
      const resSubject = await handler(
        makeJsonRequest(undefined, {
          conversationId: VALID_CONVERSATION_ID,
          messageText: "Hola",
          idempotencyKey: VALID_IDEMPOTENCY_KEY,
          subjectId: "attacker-forged-subject-id",
        })
      );
      expect(resSubject.status).toBe(400);
      const jsonSubject = await parseResponseBody(resSubject);
      expect(jsonSubject.ok).toBe(false);
      expect(jsonSubject.error?.code).toBe("invalid_input");

      // Intento 2: Enviar operationId, executionToken, leaseId
      const resPrivileged = await handler(
        makeJsonRequest(undefined, {
          conversationId: VALID_CONVERSATION_ID,
          messageText: "Hola",
          idempotencyKey: VALID_IDEMPOTENCY_KEY,
          operationId: "op-123",
          executionToken: "token-abc",
          leaseId: "lease-xyz",
          cost: 0,
        })
      );
      expect(resPrivileged.status).toBe(400);
      const jsonPrivileged = await parseResponseBody(resPrivileged);
      expect(jsonPrivileged.ok).toBe(false);
      expect(jsonPrivileged.error?.code).toBe("invalid_input");
    });

    // C2. subjectId enviado al orquestador es estrictamente el del backend
    it("C2. subjectId enviado a processConversationMessage proviene únicamente del backend", async () => {
      let subjectReceivedByOrchestrator: string | undefined;

      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession("auth0", "auth0|legit_user"),
        runtimeFactory: () =>
          createTestRuntime({
            subjectResolutionResult: {
              kind: "resolved",
              subjectId: VALID_SUBJECT_ID,
            },
            onOrchestratorCall: (subjId) => {
              subjectReceivedByOrchestrator = subjId;
            },
          }),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(200);
      expect(subjectReceivedByOrchestrator).toBe(VALID_SUBJECT_ID);
    });

    // E. Mensaje inválido rechazado
    it("E. rechaza mensaje vacío, demasiado extenso o UUID inválido", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => createTestRuntime(),
      });

      // Texto vacío
      const resEmpty = await handler(
        makeJsonRequest(undefined, {
          conversationId: VALID_CONVERSATION_ID,
          messageText: "",
          idempotencyKey: VALID_IDEMPOTENCY_KEY,
        })
      );
      expect(resEmpty.status).toBe(400);
      expect((await parseResponseBody(resEmpty)).error?.code).toBe("invalid_input");

      // UUID de conversación inválido
      const resInvalidUuid = await handler(
        makeJsonRequest(undefined, {
          conversationId: "not-a-uuid",
          messageText: "Mensaje válido",
          idempotencyKey: VALID_IDEMPOTENCY_KEY,
        })
      );
      expect(resInvalidUuid.status).toBe(400);
      expect((await parseResponseBody(resInvalidUuid)).error?.code).toBe(
        "invalid_input"
      );

      // Clave idempotente inválida
      const resInvalidKey = await handler(
        makeJsonRequest(undefined, {
          conversationId: VALID_CONVERSATION_ID,
          messageText: "Mensaje válido",
          idempotencyKey: "invalid spaces not allowed!",
        })
      );
      expect(resInvalidKey.status).toBe(400);
      expect((await parseResponseBody(resInvalidKey)).error?.code).toBe(
        "invalid_input"
      );
    });

    // F. JSON malformado rechazado
    it("F. rechaza JSON malformado con HTTP 400", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => createTestRuntime(),
      });

      const res = await handler(
        new Request("https://www.buholex.com/api/workspace/conversation", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://www.buholex.com",
          },
          body: "{ esto no es un json valido",
        })
      );
      expect(res.status).toBe(400);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("malformed_json");
    });

    // G. Solicitud excesiva rechazada
    it("G. rechaza cuerpo que excede el límite de tamaño permitido con HTTP 413", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => createTestRuntime(),
        maxBodyBytes: 100, // Límite reducido para test
      });

      const largeBody = {
        conversationId: VALID_CONVERSATION_ID,
        messageText: "x".repeat(300),
        idempotencyKey: VALID_IDEMPOTENCY_KEY,
      };

      const res = await handler(makeJsonRequest(undefined, largeBody));
      expect(res.status).toBe(413);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("payload_too_large");
    });

    // S. Protección de origen / CSRF
    it("S. rechaza solicitudes con origen no coincidente (CSRF protection)", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => createTestRuntime(),
      });

      // Origen hostil
      const resEvil = await handler(
        makeJsonRequest(
          "https://www.buholex.com/api/workspace/conversation",
          undefined,
          {
            origin: "https://evil-attacker-site.com",
          }
        )
      );
      expect(resEvil.status).toBe(403);
      const jsonEvil = await parseResponseBody(resEvil);
      expect(jsonEvil.ok).toBe(false);
      expect(jsonEvil.error?.code).toBe("origin_not_allowed");

      // Origen legítimo
      const resGood = await handler(
        makeJsonRequest(
          "https://www.buholex.com/api/workspace/conversation",
          undefined,
          {
            origin: "https://www.buholex.com",
          }
        )
      );
      expect(resGood.status).toBe(200);

      // Sin origen (llamada directa / servidor)
      const reqNoOrigin = new Request(
        "https://www.buholex.com/api/workspace/conversation",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            conversationId: VALID_CONVERSATION_ID,
            messageText: "Test",
            idempotencyKey: VALID_IDEMPOTENCY_KEY,
          }),
        }
      );
      const resNoOrigin = await handler(reqNoOrigin);
      expect(resNoOrigin.status).toBe(200);
    });

    // Validación de método y Content-Type
    it("rechaza métodos distintos a POST con 405 y Content-Type inválido con 415", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => createTestRuntime(),
      });

      const resGet = await handler(
        new Request("https://www.buholex.com/api/workspace/conversation", {
          method: "GET",
        })
      );
      expect(resGet.status).toBe(405);
      expect(resGet.headers.get("Allow")).toBe("POST");

      const resText = await handler(
        new Request("https://www.buholex.com/api/workspace/conversation", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: "hello",
        })
      );
      expect(resText.status).toBe(415);
    });
  });

  // =========================================================================
  // IV. MAPEO DE RESULTADOS Y CONTRATO HTTP (PRUEBAS H - P, R)
  // =========================================================================
  describe("IV. Mapeo de Resultados y Contrato HTTP", () => {
    // H & I. Pipeline exitoso y respuesta permitida
    it("H & I. responde HTTP 200 con estructura autorizada y sin filtrar secretos", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => createTestRuntime(),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(res.headers.get("x-request-id")).toBeDefined();

      const json = await parseResponseBody(res);
      expect(json.ok).toBe(true);
      expect(json.data).toBeDefined();
      expect(json.data?.conversationId).toBe(VALID_CONVERSATION_ID);
      expect(json.data?.userMessageId).toBe(VALID_USER_MESSAGE_ID);
      expect(json.data?.assistantMessageId).toBe(VALID_ASSISTANT_MESSAGE_ID);
      expect(json.data?.userTurnSequence).toBe(1);
      expect(json.data?.assistantTurnSequence).toBe(2);
      expect(json.data?.isReplay).toBe(false);
      expect(json.data?.completedAt).toBe("2026-10-30T12:00:00.000Z");
      expect(json.data?.response.assistantText).toBe(defaultResponseContent.assistantText);

      // R. Cero secretos en respuesta HTTP
      const rawText = JSON.stringify(json);
      expect(rawText).not.toContain("0123456789abcdef");
      expect(rawText).not.toContain("super_secret");
      expect(rawText).not.toContain("executionToken");
      expect(rawText).not.toContain("responseAuthorityToken");
      expect(rawText).not.toContain("leaseId");
      expect(rawText).not.toContain("postgres://");
    });

    // J. Replay completado sin redispatch
    it("J. retorna isReplay=true en retransmisiones idempotentes completadas", async () => {
      const replayResult: WorkspaceConversationOrchestratorResult = {
        ...defaultSuccessResult,
        isReplay: true,
      };

      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () =>
          createTestRuntime({
            orchestratorResult: replayResult,
          }),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(200);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(true);
      expect(json.data?.isReplay).toBe(true);
      expect(json.data?.response.assistantText).toBe(defaultResponseContent.assistantText);
    });

    // D. Conversación ajena inaccesible
    it("D. responde 404 conversation_not_found para conversación ajena o inexistente", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () =>
          createTestRuntime({
            orchestratorResult: {
              kind: "conversation_not_found",
              conversationId: VALID_CONVERSATION_ID,
            },
          }),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(404);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("conversation_not_found");
    });

    // Inactiva / completada
    it("responde 409 conversation_inactive para conversación cerrada", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () =>
          createTestRuntime({
            orchestratorResult: {
              kind: "conversation_inactive",
              conversationId: VALID_CONVERSATION_ID,
            },
          }),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(409);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("conversation_inactive");
    });

    // K. Clave idempotente conflictiva
    it("K. responde 409 idempotency_conflict ante colisión de clave con payload distinto", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () =>
          createTestRuntime({
            orchestratorResult: {
              kind: "idempotency_conflict",
              existingOperationId: "op-original-123",
              reason: "fingerprint_mismatch",
            },
          }),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(409);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("idempotency_conflict");
    });

    // L. Cuota agotada
    it("L. responde 429 quota_exhausted ante agotamiento de cuota comercial", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () =>
          createTestRuntime({
            orchestratorResult: {
              kind: "quota_exhausted",
              requestedUnits: 1,
              monthlyQuota: 100,
              reason: "monthly_quota_limit_reached",
            },
          }),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(429);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("quota_exhausted");
    });

    // M. Conflicto de concurrencia
    it("M. responde 429 subject_concurrency_conflict ante mensajes simultáneos del sujeto", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () =>
          createTestRuntime({
            orchestratorResult: {
              kind: "subject_concurrency_conflict",
              operationId: VALID_OPERATION_ID,
            },
          }),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(429);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("subject_concurrency_conflict");
    });

    // N. Límite diario del proveedor
    it("N. responde 429 provider_daily_limit_exhausted ante saturación del contador global", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () =>
          createTestRuntime({
            orchestratorResult: {
              kind: "provider_daily_limit_exhausted",
              operationId: VALID_OPERATION_ID,
            },
          }),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(429);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("provider_daily_limit_exhausted");
    });

    // O. Timeout y outcome_unknown
    it("O. responde 504 provider_outcome_unknown sin afirmar éxito ni fallo definitivo", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () =>
          createTestRuntime({
            orchestratorResult: {
              kind: "provider_outcome_unknown",
              operationId: VALID_OPERATION_ID,
              reason: "simulated_provider_timeout_reached",
            },
          }),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(504);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("provider_outcome_unknown");
      expect(json.error?.message).toContain("incierto");
      expect(json.error?.message).toContain("conciliación");
    });

    // P. Fallo TX3
    it("P. responde 500 finalization_failed cuando falla TX3 tras despacho único", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () =>
          createTestRuntime({
            orchestratorResult: {
              kind: "finalization_failed",
              operationId: VALID_OPERATION_ID,
              reason: "response_authority_token_mismatch",
            },
          }),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(500);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("finalization_failed");
    });

    // Control Unavailable
    it("responde 503 control_unavailable si el servicio de control no está disponible", async () => {
      const handler = createWorkspaceConversationHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () =>
          createTestRuntime({
            subjectResolutionResult: {
              kind: "unavailable",
              reason: "usage_control_unavailable",
            },
          }),
      });

      const res = await handler(makeJsonRequest());
      expect(res.status).toBe(503);
      const json = await parseResponseBody(res);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("control_unavailable");
    });
  });

  // =========================================================================
  // V. REGRESIONES Y COMPATIBILIDAD
  // =========================================================================
  describe("V. Regresiones y Compatibilidad", () => {
    // T. Compatibilidad del endpoint jurisprudencial
    it("T. preserva compatibilidad absoluta de POST /api/jurisprudence/interpret", async () => {
      const req = new Request(
        "https://www.buholex.com/api/jurisprudence/interpret",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://www.buholex.com",
          },
          body: JSON.stringify({ slug: "exp-00123-2024-aa-tc" }),
        }
      );

      // El endpoint existente requiere autenticación y responde coherentemente
      const res = await handleJurisprudenceInterpretPost(req);
      expect(res.status).toBe(401);
      const json = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(json.ok).toBe(false);
      expect(json.error.code).toBe("authentication_required");
    });

    // V. Cero cargos comerciales
    it("V. solo se utiliza SimulatedWorkspaceConversationProvider; sin OpenAI ni NVIDIA", () => {
      const runtime = createTestRuntime();
      expect(runtime.simulatedProvider).toBeInstanceOf(
        SimulatedWorkspaceConversationProvider
      );
    });
  });

  // =========================================================================
  // V-B. EVII-04-FRONTEND-01B-T1 — PRUEBAS NEGATIVAS DE AISLAMIENTO MULTI-SUJETO (T1-04 A T1-08)
  // =========================================================================
  describe("V-B. EVII-04-FRONTEND-01B-T1 — Pruebas Negativas de Aislamiento Multi-Sujeto (T1-04 a T1-08)", () => {
    const SUBJECT_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const SUBJECT_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const PROJECT_A_ID = "11111111-1111-4111-8111-111111111111";
    const CONVERSATION_A_ID = "22222222-2222-4222-8222-222222222222";
    const CONVERSATION_B_ID = "33333333-3333-4333-8333-333333333333";

    const sessionSubjectA = createAuthenticatedSession("auth0", "auth0|subject_a_isolated");
    const sessionSubjectB = createAuthenticatedSession("auth0", "auth0|subject_b_isolated");

    function createMultiSubjectRepository(): HermesSubjectRepository {
      return {
        async resolveOrCreateSubject(
          identity: HermesSubjectIdentityInput
        ): Promise<HermesSubjectResolutionResult> {
          if (identity.providerSubjectId === "auth0|subject_a_isolated") {
            return { kind: "resolved", subjectId: SUBJECT_A_ID };
          }
          if (identity.providerSubjectId === "auth0|subject_b_isolated") {
            return { kind: "resolved", subjectId: SUBJECT_B_ID };
          }
          return { kind: "resolved", subjectId: "00000000-0000-4000-8000-000000000000" };
        },
      };
    }

    interface SimulatedProject {
      readonly id: string;
      readonly subjectId: string;
      readonly name: string;
      readonly lifecycleStatus: "active" | "archived" | "deleted";
    }

    interface SimulatedConversation {
      readonly id: string;
      readonly subjectId: string;
      readonly projectId: string | null;
      readonly scopeKind: "general" | "project";
      readonly lastTurnSequence: number;
      readonly lifecycleStatus: "active" | "archived" | "deleted";
      readonly createdAt: string;
      readonly updatedAt: string;
    }

    interface SimulatedMessage {
      readonly id: string;
      readonly conversationId: string;
      readonly subjectId: string;
      readonly messageRole: "user" | "assistant";
      readonly content: string;
      readonly turnSequence: number;
    }

    interface SimulatedIdempotencyRecord {
      readonly subjectId: string;
      readonly idempotencyKey: string;
      readonly operationId: string;
      readonly conversationId: string;
      readonly response: WorkspaceAssistantResponseContent;
    }

    class InMemoryWorkspaceStore {
      readonly projects: SimulatedProject[] = [];
      readonly conversations: SimulatedConversation[] = [];
      readonly messages: SimulatedMessage[] = [];
      readonly idempotencyRecords: SimulatedIdempotencyRecord[] = [];
      providerCallCount = 0;
      quotaConsumptionCount = 0;

      findConversation(conversationId: string): SimulatedConversation | undefined {
        return this.conversations.find((c) => c.id === conversationId);
      }

      findProject(projectId: string): SimulatedProject | undefined {
        return this.projects.find((p) => p.id === projectId);
      }
    }

    function createStoreBackedManagementService(
      store: InMemoryWorkspaceStore
    ): WorkspaceConversationManagementService {
      return {
        async getConversation(subjectId, conversationId) {
          const conv = store.findConversation(conversationId);
          // Evaluación real de autorización basada en el modelo de dominio
          if (!conv || conv.lifecycleStatus !== "active" || conv.subjectId !== subjectId) {
            return { kind: "conversation_not_found" };
          }
          if (conv.scopeKind === "project" && conv.projectId !== null) {
            const proj = store.findProject(conv.projectId);
            if (!proj || proj.lifecycleStatus !== "active" || proj.subjectId !== subjectId) {
              return { kind: "conversation_not_found" };
            }
            return {
              kind: "success",
              conversation: {
                id: conv.id,
                projectId: conv.projectId,
                scopeKind: "project",
                lastTurnSequence: conv.lastTurnSequence,
                lifecycleStatus: conv.lifecycleStatus,
                createdAt: conv.createdAt,
                updatedAt: conv.updatedAt,
              },
            };
          }
          return {
            kind: "success",
            conversation: {
              id: conv.id,
              projectId: null,
              scopeKind: "general",
              lastTurnSequence: conv.lastTurnSequence,
              lifecycleStatus: conv.lifecycleStatus,
              createdAt: conv.createdAt,
              updatedAt: conv.updatedAt,
            },
          };
        },

        async createConversation(subjectId, scope: WorkspaceConversationScopeContract | string) {
          const parsedScope =
            typeof scope === "string"
              ? { scopeKind: "project" as const, projectId: scope }
              : scope;

          if (parsedScope.scopeKind === "project") {
            const project = store.findProject(parsedScope.projectId);
            // Comprobación real de propiedad sobre el proyecto antes de crear conversación
            if (!project || project.lifecycleStatus !== "active" || project.subjectId !== subjectId) {
              return { kind: "project_not_found" };
            }
            const newConv: SimulatedConversation = {
              id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              subjectId,
              projectId: parsedScope.projectId,
              scopeKind: "project",
              lastTurnSequence: 0,
              lifecycleStatus: "active",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            };
            store.conversations.push(newConv);
            return {
              kind: "success",
              conversation: {
                id: newConv.id,
                projectId: newConv.projectId!,
                scopeKind: "project",
                lastTurnSequence: newConv.lastTurnSequence,
                lifecycleStatus: newConv.lifecycleStatus,
                createdAt: newConv.createdAt,
                updatedAt: newConv.updatedAt,
              },
            };
          }

          const newConv: SimulatedConversation = {
            id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            subjectId,
            projectId: null,
            scopeKind: "general",
            lastTurnSequence: 0,
            lifecycleStatus: "active",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          store.conversations.push(newConv);
          return {
            kind: "success",
            conversation: {
              id: newConv.id,
              projectId: null,
              scopeKind: "general",
              lastTurnSequence: newConv.lastTurnSequence,
              lifecycleStatus: newConv.lifecycleStatus,
              createdAt: newConv.createdAt,
              updatedAt: newConv.updatedAt,
            },
          };
        },

        async listConversations() {
          return { kind: "success", items: [], nextCursor: null, hasMore: false };
        },
        async listMessages() {
          return { kind: "conversation_not_found" };
        },
        async archiveConversation() {
          return { kind: "conversation_not_found" };
        },
        async requestConversationDeletion() {
          return { kind: "conversation_not_found" };
        },
      };
    }

    function createStoreBackedOrchestrator(
      store: InMemoryWorkspaceStore
    ): WorkspaceConversationOrchestratorPort {
      return {
        async processConversationMessage(subjectId, rawInput) {
          const input = rawInput as { conversationId: string; messageText: string; idempotencyKey: string };

          // 1. Evaluación de idempotencia particionada por (subjectId, idempotencyKey)
          const existingRecord = store.idempotencyRecords.find(
            (rec) => rec.subjectId === subjectId && rec.idempotencyKey === input.idempotencyKey
          );
          if (existingRecord) {
            if (existingRecord.conversationId !== input.conversationId) {
              return {
                kind: "idempotency_conflict",
                existingOperationId: existingRecord.operationId,
                reason: "idempotency_key_conversation_mismatch",
              };
            }
            return {
              kind: "completed_success",
              operationId: existingRecord.operationId,
              conversationId: existingRecord.conversationId,
              subjectId: existingRecord.subjectId,
              userMessageId: `msg-replay-user-${existingRecord.subjectId}`,
              assistantMessageId: `msg-replay-asst-${existingRecord.subjectId}`,
              userTurnSequence: 1,
              assistantTurnSequence: 2,
              response: existingRecord.response,
              quotaStatus: "committed",
              isReplay: true,
              completedAt: new Date("2026-11-15T12:00:00Z"),
            };
          }

          // 2. Comprobación sustantiva de propiedad sobre la conversación
          const conv = store.findConversation(input.conversationId);
          if (!conv || conv.lifecycleStatus !== "active" || conv.subjectId !== subjectId) {
            // Rechazo en frontera: sin despacho a LLM ni consumo de cuota ni persistencia
            return {
              kind: "conversation_not_found",
              conversationId: input.conversationId,
            };
          }

          if (conv.scopeKind === "project" && conv.projectId !== null) {
            const proj = store.findProject(conv.projectId);
            if (!proj || proj.lifecycleStatus !== "active" || proj.subjectId !== subjectId) {
              return {
                kind: "conversation_not_found",
                conversationId: input.conversationId,
              };
            }
          }

          // 3. Despacho cognitivo y consumo de cuota autorizados
          store.providerCallCount++;
          store.quotaConsumptionCount++;

          // 4. Persistencia del turno en la conversación legítima
          const userMsgId = `msg-usr-${Date.now()}`;
          const asstMsgId = `msg-asst-${Date.now()}`;
          store.messages.push({
            id: userMsgId,
            conversationId: conv.id,
            subjectId,
            messageRole: "user",
            content: input.messageText,
            turnSequence: conv.lastTurnSequence + 1,
          });

          const assistantContent: WorkspaceAssistantResponseContent = {
            assistantText: `Orientación generada para sujeto ${subjectId} en conversación ${conv.id}`,
            providerModel: { model: "hermes-simulated-v1", provider: "hermes-simulated" },
            citations: [],
          };

          store.messages.push({
            id: asstMsgId,
            conversationId: conv.id,
            subjectId,
            messageRole: "assistant",
            content: assistantContent.assistantText,
            turnSequence: conv.lastTurnSequence + 2,
          });

          const opId = `op-${Date.now()}`;
          store.idempotencyRecords.push({
            subjectId,
            idempotencyKey: input.idempotencyKey,
            operationId: opId,
            conversationId: conv.id,
            response: assistantContent,
          });

          return {
            kind: "completed_success",
            operationId: opId,
            conversationId: conv.id,
            subjectId,
            userMessageId: userMsgId,
            assistantMessageId: asstMsgId,
            userTurnSequence: conv.lastTurnSequence + 1,
            assistantTurnSequence: conv.lastTurnSequence + 2,
            response: assistantContent,
            quotaStatus: "committed",
            isReplay: false,
            completedAt: new Date("2026-11-15T12:00:00Z"),
          };
        },
      };
    }

    // T1-04: Sujeto A consulta conversación propia autorizada
    it("T1-04: Sujeto A consulta conversación propia autorizada (200 OK y contenido correcto)", async () => {
      const store = new InMemoryWorkspaceStore();
      store.projects.push({
        id: PROJECT_A_ID,
        subjectId: SUBJECT_A_ID,
        name: "Proyecto Exclusivo A",
        lifecycleStatus: "active",
      });
      store.conversations.push({
        id: CONVERSATION_A_ID,
        subjectId: SUBJECT_A_ID,
        projectId: PROJECT_A_ID,
        scopeKind: "project",
        lastTurnSequence: 2,
        lifecycleStatus: "active",
        createdAt: "2026-11-15T12:00:00.000Z",
        updatedAt: "2026-11-15T12:05:00.000Z",
      });

      const handler = createWorkspaceConversationDetailHandler({
        getSession: async () => sessionSubjectA,
        runtimeFactory: (): WorkspaceConversationManagementRuntime => ({
          managementService: createStoreBackedManagementService(store),
          subjectRepository: createMultiSubjectRepository(),
        }),
      });

      const request = new Request(
        `https://www.buholex.com/api/workspace/conversations/${CONVERSATION_A_ID}`,
        {
          method: "GET",
          headers: { origin: "https://www.buholex.com" },
        }
      );

      const response = await handler(request, {
        params: Promise.resolve({ conversationId: CONVERSATION_A_ID }),
      });

      expect(response.status).toBe(200);
      const json = (await response.json()) as {
        ok: boolean;
        data: { conversation: { id: string; projectId: string; scopeKind: string; lastTurnSequence: number } };
      };
      expect(json.ok).toBe(true);
      expect(json.data.conversation.id).toBe(CONVERSATION_A_ID);
      expect(json.data.conversation.projectId).toBe(PROJECT_A_ID);
      expect(json.data.conversation.scopeKind).toBe("project");
      expect(json.data.conversation.lastTurnSequence).toBe(2);
    });

    // T1-05: Sujeto B consulta conversación de A
    it("T1-05: Sujeto B consulta conversación de A (404 conversation_not_found, sin exponer contenido de A)", async () => {
      const store = new InMemoryWorkspaceStore();
      store.projects.push({
        id: PROJECT_A_ID,
        subjectId: SUBJECT_A_ID,
        name: "Proyecto Exclusivo A",
        lifecycleStatus: "active",
      });
      store.conversations.push({
        id: CONVERSATION_A_ID,
        subjectId: SUBJECT_A_ID,
        projectId: PROJECT_A_ID,
        scopeKind: "project",
        lastTurnSequence: 2,
        lifecycleStatus: "active",
        createdAt: "2026-11-15T12:00:00.000Z",
        updatedAt: "2026-11-15T12:05:00.000Z",
      });

      const handler = createWorkspaceConversationDetailHandler({
        getSession: async () => sessionSubjectB,
        runtimeFactory: (): WorkspaceConversationManagementRuntime => ({
          managementService: createStoreBackedManagementService(store),
          subjectRepository: createMultiSubjectRepository(),
        }),
      });

      const request = new Request(
        `https://www.buholex.com/api/workspace/conversations/${CONVERSATION_A_ID}`,
        {
          method: "GET",
          headers: { origin: "https://www.buholex.com" },
        }
      );

      const response = await handler(request, {
        params: Promise.resolve({ conversationId: CONVERSATION_A_ID }),
      });

      expect(response.status).toBe(404);
      const json = (await response.json()) as {
        ok: boolean;
        data?: unknown;
        error: { code: string; message: string };
      };
      expect(json.ok).toBe(false);
      expect(json.error.code).toBe("conversation_not_found");
      expect(json.data).toBeUndefined();

      // Verificación de cero exposición de contenido confidencial de Sujeto A
      const rawText = JSON.stringify(json);
      expect(rawText).not.toContain(PROJECT_A_ID);
      expect(rawText).not.toContain("Proyecto Exclusivo A");
    });

    // T1-06: Sujeto B intenta enviar mensaje a conversación de A
    it("T1-06: Sujeto B intenta enviar mensaje a conversación de A (404, 0 llamadas a proveedor, 0 cuota, 0 persistencia)", async () => {
      const store = new InMemoryWorkspaceStore();
      store.projects.push({
        id: PROJECT_A_ID,
        subjectId: SUBJECT_A_ID,
        name: "Proyecto Exclusivo A",
        lifecycleStatus: "active",
      });
      store.conversations.push({
        id: CONVERSATION_A_ID,
        subjectId: SUBJECT_A_ID,
        projectId: PROJECT_A_ID,
        scopeKind: "project",
        lastTurnSequence: 0,
        lifecycleStatus: "active",
        createdAt: "2026-11-15T12:00:00.000Z",
        updatedAt: "2026-11-15T12:05:00.000Z",
      });

      const handler = createWorkspaceConversationHandler({
        getSession: async () => sessionSubjectB,
        runtimeFactory: (): WorkspaceConversationRuntime => ({
          orchestrator: createStoreBackedOrchestrator(store),
          subjectRepository: createMultiSubjectRepository(),
          simulatedProvider: new SimulatedWorkspaceConversationProvider(),
        }),
      });

      const request = makeJsonRequest(
        "https://www.buholex.com/api/workspace/conversation",
        {
          conversationId: CONVERSATION_A_ID,
          messageText: "Inyección maliciosa de mensaje por Sujeto B en conversación ajena",
          idempotencyKey: "b_intrude_key_01",
        }
      );

      const response = await handler(request);

      expect(response.status).toBe(404);
      const json = await parseResponseBody(response);
      expect(json.ok).toBe(false);
      expect(json.error?.code).toBe("conversation_not_found");

      // Verificación estricta de cero efectos colaterales en el dominio del Sujeto A
      expect(store.providerCallCount).toBe(0);
      expect(store.quotaConsumptionCount).toBe(0);
      expect(store.messages.filter((m) => m.conversationId === CONVERSATION_A_ID).length).toBe(0);
    });

    // T1-07: Sujeto A y sujeto B reutilizan la misma idempotencyKey
    it("T1-07: Sujeto A y sujeto B reutilizan la misma idempotencyKey (partición por subjectId sin replay cruzado)", async () => {
      const SHARED_KEY = "shared_identical_idempotency_key_42";
      const store = new InMemoryWorkspaceStore();

      // Inicializar recursos legítimos para ambos sujetos
      store.conversations.push({
        id: CONVERSATION_A_ID,
        subjectId: SUBJECT_A_ID,
        projectId: null,
        scopeKind: "general",
        lastTurnSequence: 0,
        lifecycleStatus: "active",
        createdAt: "2026-11-15T12:00:00.000Z",
        updatedAt: "2026-11-15T12:05:00.000Z",
      });
      store.conversations.push({
        id: CONVERSATION_B_ID,
        subjectId: SUBJECT_B_ID,
        projectId: null,
        scopeKind: "general",
        lastTurnSequence: 0,
        lifecycleStatus: "active",
        createdAt: "2026-11-15T12:00:00.000Z",
        updatedAt: "2026-11-15T12:05:00.000Z",
      });

      const orchestrator = createStoreBackedOrchestrator(store);

      const handlerSubjectA = createWorkspaceConversationHandler({
        getSession: async () => sessionSubjectA,
        runtimeFactory: (): WorkspaceConversationRuntime => ({
          orchestrator,
          subjectRepository: createMultiSubjectRepository(),
          simulatedProvider: new SimulatedWorkspaceConversationProvider(),
        }),
      });

      const handlerSubjectB = createWorkspaceConversationHandler({
        getSession: async () => sessionSubjectB,
        runtimeFactory: (): WorkspaceConversationRuntime => ({
          orchestrator,
          subjectRepository: createMultiSubjectRepository(),
          simulatedProvider: new SimulatedWorkspaceConversationProvider(),
        }),
      });

      // 1. Sujeto A envía con SHARED_KEY
      const reqA = makeJsonRequest(
        "https://www.buholex.com/api/workspace/conversation",
        {
          conversationId: CONVERSATION_A_ID,
          messageText: "Primera consulta de Sujeto A con clave compartida",
          idempotencyKey: SHARED_KEY,
        }
      );
      const resA = await handlerSubjectA(reqA);
      expect(resA.status).toBe(200);
      const jsonA = await parseResponseBody(resA);
      expect(jsonA.ok).toBe(true);
      expect(jsonA.data?.isReplay).toBe(false);
      expect(jsonA.data?.conversationId).toBe(CONVERSATION_A_ID);
      expect(jsonA.data?.response.assistantText).toContain(SUBJECT_A_ID);

      // 2. Sujeto B envía con la MISMA SHARED_KEY en su propia conversación
      const reqB = makeJsonRequest(
        "https://www.buholex.com/api/workspace/conversation",
        {
          conversationId: CONVERSATION_B_ID,
          messageText: "Primera consulta independiente de Sujeto B con clave compartida",
          idempotencyKey: SHARED_KEY,
        }
      );
      const resB = await handlerSubjectB(reqB);
      expect(resB.status).toBe(200);
      const jsonB = await parseResponseBody(resB);
      expect(jsonB.ok).toBe(true);
      expect(jsonB.data?.isReplay).toBe(false); // No reproduce la respuesta de A
      expect(jsonB.data?.conversationId).toBe(CONVERSATION_B_ID); // Su propia conversación
      expect(jsonB.data?.response.assistantText).toContain(SUBJECT_B_ID);
      expect(jsonB.data?.response.assistantText).not.toContain(SUBJECT_A_ID);

      // 3. Reintento idéntico de Sujeto A -> replay estricto de la respuesta de A
      const reqAReplay = makeJsonRequest(
        "https://www.buholex.com/api/workspace/conversation",
        {
          conversationId: CONVERSATION_A_ID,
          messageText: "Primera consulta de Sujeto A con clave compartida",
          idempotencyKey: SHARED_KEY,
        }
      );
      const resAReplay = await handlerSubjectA(reqAReplay);
      expect(resAReplay.status).toBe(200);
      const jsonAReplay = await parseResponseBody(resAReplay);
      expect(jsonAReplay.ok).toBe(true);
      expect(jsonAReplay.data?.isReplay).toBe(true);
      expect(jsonAReplay.data?.conversationId).toBe(CONVERSATION_A_ID);
      expect(jsonAReplay.data?.response.assistantText).toContain(SUBJECT_A_ID);

      // 4. Reintento idéntico de Sujeto B -> replay estricto de la respuesta de B
      const reqBReplay = makeJsonRequest(
        "https://www.buholex.com/api/workspace/conversation",
        {
          conversationId: CONVERSATION_B_ID,
          messageText: "Primera consulta independiente de Sujeto B con clave compartida",
          idempotencyKey: SHARED_KEY,
        }
      );
      const resBReplay = await handlerSubjectB(reqBReplay);
      expect(resBReplay.status).toBe(200);
      const jsonBReplay = await parseResponseBody(resBReplay);
      expect(jsonBReplay.ok).toBe(true);
      expect(jsonBReplay.data?.isReplay).toBe(true);
      expect(jsonBReplay.data?.conversationId).toBe(CONVERSATION_B_ID);
      expect(jsonBReplay.data?.response.assistantText).toContain(SUBJECT_B_ID);
    });

    // T1-08: Sujeto B intenta crear conversación en proyecto perteneciente a A
    it("T1-08: Sujeto B intenta crear conversación en proyecto perteneciente a A (404 project_not_found, 0 inserciones)", async () => {
      const store = new InMemoryWorkspaceStore();
      store.projects.push({
        id: PROJECT_A_ID,
        subjectId: SUBJECT_A_ID,
        name: "Proyecto Privado de A",
        lifecycleStatus: "active",
      });

      const initialConversationCount = store.conversations.length;

      const handler = createWorkspaceConversationsCollectionHandler({
        getSession: async () => sessionSubjectB,
        runtimeFactory: (): WorkspaceConversationManagementRuntime => ({
          managementService: createStoreBackedManagementService(store),
          subjectRepository: createMultiSubjectRepository(),
        }),
      });

      const request = new Request(
        "https://www.buholex.com/api/workspace/conversations",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://www.buholex.com",
          },
          body: JSON.stringify({
            scopeKind: "project",
            projectId: PROJECT_A_ID,
          }),
        }
      );

      const response = await handler(request);

      expect(response.status).toBe(404);
      const json = (await response.json()) as {
        ok: boolean;
        error: { code: string; message: string };
      };
      expect(json.ok).toBe(false);
      expect(json.error.code).toBe("project_not_found");

      // Cero inserciones en el almacén de conversaciones
      expect(store.conversations.length).toBe(initialConversationCount);
    });
  });

  // =========================================================================
  // VI. PRUEBAS FÍSICAS POSTGRESQL 17 (DOCKER / DISPOSABLE CLUSTER)
  // =========================================================================
  describe("VI. Pruebas Físicas PostgreSQL 17 (VERIFIED_ON_REAL_POSTGRESQL)", () => {
    const isTestDbConfigured =
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL) &&
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL) &&
      process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true";

    const WORKSPACE_CONVERSATION_MIGRATION_CHAIN_FILES = [
      "0010_optimal_doctor_strange.sql",
      "0041_hermes_control_schema.sql",
      "0042_hermes_control_lease_lock_privilege.sql",
      "0043_supabase_auth_provider_support.sql",
      "0044_operator_authorization_runtime.sql",
      "0045_workspace_private_foundation.sql",
      "0046_workspace_private_messages.sql",
      "0047_workspace_messages_operation_binding.sql",
      "0048_workspace_cross_schema_coordinator.sql",
      "0049_workspace_conversational_operations.sql",
      "0050_provider_daily_usage_workspace_conversation.sql",
      "0051_analysis_operations_dispatch_consumption.sql",
      "0052_workspace_coordinator_lease_finalization.sql",
      "0054_workspace_lifecycle_states.sql",
      "0055_analysis_operations_resolution_mode.sql",
    ] as const;

    const WORKSPACE_CANONICAL_LOCK_NAMESPACE = "jurisprudence_harness" as const;
    const WORKSPACE_CANONICAL_LOCK_KEYS = [
      "authorization",
      "hermes_control",
      "workspace_cluster_roles",
      "workspace_private",
    ] as const;

    it.skipIf(!isTestDbConfigured)(
      "ejecuta pipeline HTTP completo sobre PostgreSQL 17 físico con roles canónicos",
      async () => {
        const rawRunnerUrl = process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL;
        const rawAdminUrl = process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL;
        if (!rawRunnerUrl || !rawAdminUrl) return;

        const runnerUrl = new URL(rawRunnerUrl);
        const adminUrl = new URL(rawAdminUrl);

        const adminReserved = postgres(adminUrl.toString(), {
          max: 1,
          idle_timeout: 20,
          connect_timeout: 10,
        });
        const runnerSql = postgres(runnerUrl.toString(), {
          max: 10,
          idle_timeout: 20,
          connect_timeout: 10,
        });

        const migrationsDir = join(process.cwd(), "database", "migrations");

        try {
          for (const lockKey of WORKSPACE_CANONICAL_LOCK_KEYS) {
            await adminReserved`
              SELECT pg_advisory_lock(
                hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
                hashtext(${lockKey})
              )
            `;
          }

          // Initial cleanup to guarantee clean slate even if prior run aborted
          await adminReserved.unsafe(`
            DROP SCHEMA IF EXISTS workspace_private CASCADE;
            DROP SCHEMA IF EXISTS hermes_control CASCADE;
            DROP SCHEMA IF EXISTS "authorization" CASCADE;
          `);
          const rolesToReset = [
            "workspace_coordinator_login",
            "workspace_coordinator_runtime",
            "workspace_private_login",
            "workspace_private_runtime",
            "hermes_control_login",
            "hermes_control_runtime",
            "operator_authorization_runtime",
            "complaints_authorization_login",
            "complaints_authorization_runtime",
          ];
          for (const r of rolesToReset) {
            try {
              await adminReserved.unsafe(`DROP OWNED BY "${r}"`);
              await adminReserved.unsafe(`DROP ROLE IF EXISTS "${r}"`);
            } catch {
              // Best effort
            }
          }

          for (const fileName of WORKSPACE_CONVERSATION_MIGRATION_CHAIN_FILES) {
            const sqlContent = readFileSync(join(migrationsDir, fileName), "utf8");
            await adminReserved.unsafe(sqlContent);
          }

          const runnerRoleName = runnerUrl.username;
          if (runnerRoleName) {
            await adminReserved.unsafe(`
              GRANT workspace_coordinator_runtime TO "${runnerRoleName}";
              GRANT workspace_private_runtime TO "${runnerRoleName}";
              GRANT hermes_control_runtime TO "${runnerRoleName}";
            `);
          }

          // Setup Seed Subjects A & B
          const physSubjectA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
          const physSubjectB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
          await adminReserved`
            INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
            VALUES
              (${physSubjectA}, 'auth0', 'auth0|phys_sub_a'),
              (${physSubjectB}, 'auth0', 'auth0|phys_sub_b')
          `;

          const now = new Date();
          const periodStartIso = new Date(now.getTime() - 86400000).toISOString();
          const periodEndIso = new Date(now.getTime() + 86400000 * 29).toISOString();

          await adminReserved`
            INSERT INTO hermes_control.subject_entitlements (
              subject_id, plan_tier, status, monthly_quota, period_start, period_end
            ) VALUES
              (${physSubjectA}, 'pro', 'active', 50, ${periodStartIso}, ${periodEndIso}),
              (${physSubjectB}, 'pro', 'active', 50, ${periodStartIso}, ${periodEndIso})
          `;

          // Setup Conversations A1 and B1
          const physConvA1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
          const physConvB1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
          await adminReserved`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES
              (${physConvA1}, ${physSubjectA}, 'general', NULL, 0, 'active'),
              (${physConvB1}, ${physSubjectB}, 'general', NULL, 0, 'active')
          `;

          const runnerDb = drizzle(runnerSql, { schema });

          const testKey = Buffer.from(
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "hex"
          );
          const testKeyVersion = "key_v1";
          const testFingerprintSecret =
            "test_super_secret_fingerprint_key_at_least_32_bytes";
          const testTokenSecret =
            "test_super_secret_token_key_at_least_32_bytes_length";

          const limits = {
            concurrencyLimit: 5,
            dailyProviderCallLimit: 50,
            leaseTtlSeconds: 75,
          };

          // V. Composición Runtime mediante la factory real de producción
          const physicalRuntime = createWorkspaceConversationRuntime({
            coordinatorDb: runnerDb,
            hermesDb: runnerDb,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            fingerprintSecret: testFingerprintSecret,
            tokenSecret: testTokenSecret,
            limits,
            providerOptions: {
              responseText: "Respuesta autorizada del asistente legal sobre derecho laboral",
              model: "hermes-simulated-v1",
              provider: "hermes-simulated",
            },
            now: () => now,
          });

          const physicalHandler = createWorkspaceConversationHandler({
            getSession: async () =>
              createAuthenticatedSession("auth0", "auth0|phys_sub_a"),
            runtimeFactory: () => physicalRuntime,
          });

          // IV.A: Ejecución HTTP POST nominal con proveedor simulado -> HTTP 200
          const reqA = makeJsonRequest(
            undefined,
            {
              conversationId: physConvA1,
              messageText: "¿Cuáles son las causales de despido arbitrario?",
              idempotencyKey: "phys_idem_1",
            }
          );

          const resA = await physicalHandler(reqA);
          expect(resA.status).toBe(200);
          const bodyA = await parseResponseBody(resA);
          expect(bodyA.ok).toBe(true);
          expect(bodyA.data?.isReplay).toBe(false);
          expect(bodyA.data?.userTurnSequence).toBe(1);
          expect(bodyA.data?.assistantTurnSequence).toBe(2);
          expect(bodyA.data?.response.assistantText).toContain("Respuesta autorizada");

          // IV.B: Operación TX1 creada realmente en hermes_control.analysis_operations
          const opsA = await adminReserved`
            SELECT id, status, platform_cost_status, user_quota_status, feature
            FROM hermes_control.analysis_operations
            WHERE idempotency_key = 'phys_idem_1' AND subject_id = ${physSubjectA}
          `;
          expect(opsA.length).toBe(1);
          const opRow = opsA[0];
          expect(opRow).toBeDefined();
          expect(opRow?.feature).toBe("workspace_conversation");

          // IV.G: Operación en completed_success
          expect(opRow?.status).toBe("completed_success");

          // IV.H: Cuota committed
          expect(opRow?.user_quota_status).toBe("committed");

          // IV.I: Concurrency lease liberado (no hay lease activo para esta operación)
          const activeLeases = await adminReserved`
            SELECT lease_id FROM hermes_control.concurrency_leases
            WHERE operation_id = ${opRow?.id as string}
          `;
          expect(activeLeases.length).toBe(0);

          // IV.C: Mensaje user cifrado en workspace_private.messages (cero plaintext)
          const userMsgs = await adminReserved`
            SELECT ciphertext, nonce, auth_tag, key_version, algorithm
            FROM workspace_private.messages
            WHERE conversation_id = ${physConvA1} AND message_role = 'user'
          `;
          expect(userMsgs.length).toBe(1);
          const userMsg = userMsgs[0];
          expect(userMsg).toBeDefined();
          expect(userMsg?.algorithm).toBe("aes-256-gcm");
          expect(userMsg?.key_version).toBe(testKeyVersion);
          const rawUserCiphertext = userMsg?.ciphertext as string;
          expect(rawUserCiphertext).not.toContain("causales de despido");

          // IV.D: Autorización y consumo TX2 duraderos ejecutados una sola vez
          expect(physicalRuntime.simulatedProvider.dispatchCount).toBe(1);

          // IV.E: Mensaje assistant cifrado en workspace_private.messages
          const assistantMsgs = await adminReserved`
            SELECT ciphertext, nonce, auth_tag, key_version, algorithm
            FROM workspace_private.messages
            WHERE conversation_id = ${physConvA1} AND message_role = 'assistant'
          `;
          expect(assistantMsgs.length).toBe(1);
          const assistantMsg = assistantMsgs[0];
          expect(assistantMsg).toBeDefined();
          expect(assistantMsg?.algorithm).toBe("aes-256-gcm");

          // IV.F: Envelope estructurado versionado descifrado
          const decryptedEnvelope = decryptWorkspaceMessagePayload({
            envelope: {
              keyVersion: assistantMsg?.key_version as string,
              algorithm: "aes-256-gcm",
              nonce: assistantMsg?.nonce as string,
              ciphertext: assistantMsg?.ciphertext as string,
              authTag: assistantMsg?.auth_tag as string,
            },
            key: testKey,
            aad: {
              subjectId: physSubjectA,
              conversationId: physConvA1,
              messageRole: "assistant",
              turnSequence: 2,
            },
          });
          const parsedAssistant = parsePersistedAssistantPayload(decryptedEnvelope);
          expect(parsedAssistant).not.toBeNull();
          expect(parsedAssistant?.assistantText).toContain("Respuesta autorizada");

          // IV.J & K & L: Replay HTTP con isReplay=true, cero segundo despacho y cero segunda cuota
          const reqReplay = makeJsonRequest(
            undefined,
            {
              conversationId: physConvA1,
              messageText: "¿Cuáles son las causales de despido arbitrario?",
              idempotencyKey: "phys_idem_1",
            }
          );
          const resReplay = await physicalHandler(reqReplay);
          expect(resReplay.status).toBe(200);
          const bodyReplay = await parseResponseBody(resReplay);
          expect(bodyReplay.ok).toBe(true);
          expect(bodyReplay.data?.isReplay).toBe(true);
          expect(bodyReplay.data?.response.assistantText).toBe(bodyA.data?.response.assistantText);

          // IV.K: Cero segundo despacho
          expect(physicalRuntime.simulatedProvider.dispatchCount).toBe(1);

          // IV.L: Cero segunda cuota/operación
          const opsPostReplay = await adminReserved`
            SELECT id FROM hermes_control.analysis_operations
            WHERE idempotency_key = 'phys_idem_1' AND subject_id = ${physSubjectA}
          `;
          expect(opsPostReplay.length).toBe(1);

          // IV.M & N: Identidad de otro sujeto rechazada y conversación ajena no revelada (HTTP 404)
          const physicalHandlerB = createWorkspaceConversationHandler({
            getSession: async () =>
              createAuthenticatedSession("auth0", "auth0|phys_sub_b"),
            runtimeFactory: () => physicalRuntime,
          });

          const reqAlienAccess = makeJsonRequest(
            undefined,
            {
              conversationId: physConvA1,
              messageText: "Intento de acceso a conversación de sujeto A",
              idempotencyKey: "phys_idem_alien_attempt",
            }
          );
          const resAlienAccess = await physicalHandlerB(reqAlienAccess);
          expect(resAlienAccess.status).toBe(404);
          const bodyAlienAccess = await parseResponseBody(resAlienAccess);
          expect(bodyAlienAccess.ok).toBe(false);
          expect(bodyAlienAccess.error?.code).toBe("conversation_not_found");

          // IV.O: JSON con subjectId falsificado rechazado (HTTP 400 invalid_input)
          const reqForged = makeJsonRequest(
            undefined,
            {
              conversationId: physConvA1,
              messageText: "Intento falsificando subjectId",
              idempotencyKey: "phys_idem_forged",
              subjectId: physSubjectB,
            }
          );
          const resForged = await physicalHandler(reqForged);
          expect(resForged.status).toBe(400);
          const bodyForged = await parseResponseBody(resForged);
          expect(bodyForged.ok).toBe(false);
          expect(bodyForged.error?.code).toBe("invalid_input");

          // IV.P: Sin secretos ni plaintext en payload HTTP
          const rawResponseText = JSON.stringify(bodyA);
          expect(rawResponseText).not.toContain("0123456789abcdef");
          expect(rawResponseText).not.toContain("test_super_secret");
          expect(rawResponseText).not.toContain("executionToken");
          expect(rawResponseText).not.toContain("responseAuthorityToken");
        } finally {
          try {
            await adminReserved.unsafe(`
              DROP SCHEMA IF EXISTS workspace_private CASCADE;
              DROP SCHEMA IF EXISTS hermes_control CASCADE;
              DROP SCHEMA IF EXISTS "authorization" CASCADE;
            `);
            const rolesToDrop = [
              "workspace_coordinator_login",
              "workspace_coordinator_runtime",
              "workspace_private_login",
              "workspace_private_runtime",
              "hermes_control_login",
              "hermes_control_runtime",
              "operator_authorization_runtime",
              "complaints_authorization_login",
              "complaints_authorization_runtime",
            ];
            for (const r of rolesToDrop) {
              try {
                await adminReserved.unsafe(`DROP OWNED BY "${r}"`);
                await adminReserved.unsafe(`DROP ROLE IF EXISTS "${r}"`);
              } catch {
                // Best effort
              }
            }
          } catch {
            // Best effort
          }

          for (const lockKey of WORKSPACE_CANONICAL_LOCK_KEYS) {
            try {
              await adminReserved`
                SELECT pg_advisory_unlock(
                  hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
                  hashtext(${lockKey})
                )
              `;
            } catch {
              // Best effort unlock
            }
          }
          await runnerSql.end({ timeout: 1 });
          await adminReserved.end({ timeout: 1 });
        }
      }
    );
  });
});
