// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import type { WorkspaceSession } from "@/types/auth";
import type { HermesSubjectRepository, HermesSubjectIdentityInput, HermesSubjectResolutionResult } from "@/lib/hermes/control/hermes-subject-repository";
import {
  createWorkspaceConversationsCollectionHandler,
  createWorkspaceConversationDetailHandler,
  createWorkspaceConversationMessagesHandler,
} from "@/lib/workspace/workspace-conversation-management-http-handler";
import {
  PostgresWorkspaceConversationManagementService,
  type WorkspaceConversationManagementService,
} from "@/lib/workspace/workspace-conversation-management-service";
import {
  createWorkspaceConversationManagementRuntime,
  createWorkspaceConversationRuntime,
} from "@/lib/workspace/workspace-conversation-runtime";
import { withWorkspacePrivateRole } from "@/database/roles";
import { sql } from "drizzle-orm";
import {
  encryptWorkspaceMessagePayload,
  decryptWorkspaceMessagePayload,
} from "@/lib/security/workspace-message-encryption";
import {
  serializeWorkspaceAssistantEnvelope,
  type WorkspaceAssistantResponseContent,
} from "@/lib/workspace/workspace-conversation-orchestrator-types";
import {
  encodeConversationsCursor,
  decodeConversationsCursor,
  type DecryptedWorkspaceMessage,
} from "@/lib/schemas/workspace-conversation-management";

const VALID_SUBJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VALID_SUBJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const VALID_PROJECT_A1 = "11111111-1111-4111-8111-111111111111";
const VALID_CONVERSATION_A1 = "22222222-2222-4222-8222-222222222222";

function createAuthenticatedSession(
  provider: "auth0" | "supabase" = "auth0",
  providerSubjectId = "auth0|user_a"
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

function createMockSubjectRepository(resolvedSubjectId = VALID_SUBJECT_A): HermesSubjectRepository {
  return {
    async resolveOrCreateSubject(identity: HermesSubjectIdentityInput): Promise<HermesSubjectResolutionResult> {
      void identity;
      return { kind: "resolved", subjectId: resolvedSubjectId };
    },
  };
}

function makeJsonRequest(
  url: string,
  method = "POST",
  body?: unknown,
  headers: Record<string, string> = {}
): Request {
  const init: RequestInit = {
    method,
    headers: {
      origin: "https://www.buholex.com",
      ...headers,
    },
  };
  if (body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
    if (!("content-type" in headers)) {
      (init.headers as Record<string, string>)["content-type"] = "application/json";
    }
  }
  return new Request(url, init);
}

interface HttpResponseBody {
  readonly ok: boolean;
  readonly data?: {
    readonly conversation?: {
      readonly id: string;
      readonly projectId: string | null;
      readonly scopeKind: string;
      readonly lastTurnSequence: number;
      readonly lifecycleStatus: string;
      readonly createdAt: string;
      readonly updatedAt: string;
    };
    readonly items?: readonly unknown[];
    readonly nextCursor?: string | number | null;
    readonly hasMore?: boolean;
  };
  readonly error?: {
    readonly code: string;
    readonly message: string;
  };
}

async function parseResponseBody(response: Response): Promise<HttpResponseBody> {
  const json: unknown = await response.json();
  return json as HttpResponseBody;
}

const defaultMockService: WorkspaceConversationManagementService = {
  async createConversation() {
    return { kind: "project_not_found" };
  },
  async listConversations() {
    return { kind: "success", items: [], nextCursor: null, hasMore: false };
  },
  async getConversation() {
    return { kind: "conversation_not_found" };
  },
  async listMessages() {
    return { kind: "conversation_not_found" };
  },
};

const defaultMockDeps = {
  getSession: async () => createAuthenticatedSession(),
  runtimeFactory: () => ({
    managementService: defaultMockService,
    subjectRepository: createMockSubjectRepository(),
  }),
};

describe("EVII-01B.3G: Workspace Conversation Management & Message Recovery", () => {
  // =========================================================================
  // I. UNIT TESTS: VALIDATION, CSRF, AUTORIZACIÓN & ERRORES HTTP
  // =========================================================================
  describe("I. Controles HTTP, Validación Zod y Seguridad de Entrada", () => {
    it("A. rechaza solicitudes sin sesión autenticada con HTTP 401", async () => {
      const handler = createWorkspaceConversationsCollectionHandler({
        getSession: async () => null,
      });

      const resPost = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          projectId: VALID_PROJECT_A1,
        })
      );
      expect(resPost.status).toBe(401);
      const bodyPost = await parseResponseBody(resPost);
      expect(bodyPost.ok).toBe(false);
      expect(bodyPost.error?.code).toBe("authentication_required");

      const resGet = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations?projectId=" + VALID_PROJECT_A1, "GET")
      );
      expect(resGet.status).toBe(401);
    });

    it("B. rechaza solicitudes con origen no autorizado (CSRF protection) con HTTP 403", async () => {
      const handler = createWorkspaceConversationsCollectionHandler({
        getSession: async () => createAuthenticatedSession(),
      });

      const res = await handler(
        makeJsonRequest(
          "https://www.buholex.com/api/workspace/conversations",
          "POST",
          { projectId: VALID_PROJECT_A1 },
          { origin: "https://malicious-attacker.com" }
        )
      );
      expect(res.status).toBe(403);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("origin_not_allowed");
    });

    it("C. rechaza métodos no permitidos con HTTP 405", async () => {
      const collectionHandler = createWorkspaceConversationsCollectionHandler({
        getSession: async () => createAuthenticatedSession(),
      });
      const resPut = await collectionHandler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "PUT", {})
      );
      expect(resPut.status).toBe(405);

      const detailHandler = createWorkspaceConversationDetailHandler({
        getSession: async () => createAuthenticatedSession(),
      });
      const resPostDetail = await detailHandler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations/" + VALID_CONVERSATION_A1, "POST", {}),
        { params: { conversationId: VALID_CONVERSATION_A1 } }
      );
      expect(resPostDetail.status).toBe(405);
    });

    it("D. rechaza Content-Type no soportado en POST con HTTP 415", async () => {
      const handler = createWorkspaceConversationsCollectionHandler({
        getSession: async () => createAuthenticatedSession(),
      });
      const res = await handler(
        makeJsonRequest(
          "https://www.buholex.com/api/workspace/conversations",
          "POST",
          "projectId=123",
          { "content-type": "text/plain" }
        )
      );
      expect(res.status).toBe(415);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("unsupported_media_type");
    });

    it("E. rechaza JSON malformado con HTTP 400", async () => {
      const handler = createWorkspaceConversationsCollectionHandler(defaultMockDeps);
      const res = await handler(
        new Request("https://www.buholex.com/api/workspace/conversations", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://www.buholex.com",
          },
          body: "{ invalid json ...",
        })
      );
      expect(res.status).toBe(400);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("malformed_json");
    });

    it("F. rechaza cuerpo superior al límite de 16 KB con HTTP 413", async () => {
      const handler = createWorkspaceConversationsCollectionHandler({
        ...defaultMockDeps,
        maxBodyBytes: 100,
      });
      const res = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          projectId: VALID_PROJECT_A1,
          padding: "x".repeat(200),
        })
      );
      expect(res.status).toBe(413);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("payload_too_large");
    });

    it("G. rechaza intento de suplantar subjectId en el payload con HTTP 400", async () => {
      const handler = createWorkspaceConversationsCollectionHandler(defaultMockDeps);
      const res = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          projectId: VALID_PROJECT_A1,
          subjectId: VALID_SUBJECT_B,
        })
      );
      expect(res.status).toBe(400);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("invalid_input");
    });

    it("H. rechaza projectId no UUID con HTTP 400", async () => {
      const handler = createWorkspaceConversationsCollectionHandler(defaultMockDeps);

      const resPost = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          projectId: "not-a-valid-uuid",
        })
      );
      expect(resPost.status).toBe(400);

      const resGet = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations?projectId=not-a-uuid", "GET")
      );
      expect(resGet.status).toBe(400);
    });

    it("I. rechaza conversationId no UUID en detalle y mensajes con HTTP 400", async () => {
      const detailHandler = createWorkspaceConversationDetailHandler(defaultMockDeps);
      const resDetail = await detailHandler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations/invalid-id", "GET"),
        { params: { conversationId: "invalid-id" } }
      );
      expect(resDetail.status).toBe(400);

      const messagesHandler = createWorkspaceConversationMessagesHandler(defaultMockDeps);
      const resMessages = await messagesHandler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations/invalid-id/messages", "GET"),
        { params: { conversationId: "invalid-id" } }
      );
      expect(resMessages.status).toBe(400);
    });

    it("J. codificación y decodificación de cursores deterministas de conversación", () => {
      const sample = { u: "2026-10-30T12:00:00.000Z", id: VALID_CONVERSATION_A1 };
      const encoded = encodeConversationsCursor(sample);
      expect(typeof encoded).toBe("string");
      const decoded = decodeConversationsCursor(encoded);
      expect(decoded).not.toBeNull();
      expect(decoded?.u).toBe(sample.u);
      expect(decoded?.id).toBe(sample.id);

      // Malformed cursors return null
      expect(decodeConversationsCursor("invalid-base64-???")).toBeNull();
      expect(decodeConversationsCursor(Buffer.from("{ invalid json", "utf8").toString("base64url"))).toBeNull();
      expect(decodeConversationsCursor(Buffer.from(JSON.stringify({ u: "not-a-date", id: "123" }), "utf8").toString("base64url"))).toBeNull();
      expect(decodeConversationsCursor(Buffer.from(JSON.stringify({ u: "2026-10-30T12:00:00.000Z", id: "not-a-uuid" }), "utf8").toString("base64url"))).toBeNull();
      expect(decodeConversationsCursor("a".repeat(513))).toBeNull();
    });

    it("K. rechaza cursor inválido en listado con HTTP 400 invalid_input", async () => {
      const mockService: WorkspaceConversationManagementService = {
        async createConversation() {
          return { kind: "project_not_found" };
        },
        async listConversations(_subId, _projId, options) {
          if (options.cursor === "bad-cursor") {
            return { kind: "invalid_cursor" };
          }
          return { kind: "success", items: [], nextCursor: null, hasMore: false };
        },
        async getConversation() {
          return { kind: "conversation_not_found" };
        },
        async listMessages() {
          return { kind: "conversation_not_found" };
        },
      };

      const handler = createWorkspaceConversationsCollectionHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          managementService: mockService,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations?projectId=${VALID_PROJECT_A1}&cursor=bad-cursor`,
          "GET"
        )
      );
      expect(res.status).toBe(400);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("invalid_input");
    });
  });

  // =========================================================================
  // II. PRUEBAS FÍSICAS SOBRE POSTGRESQL 17 DOCKER (VERIFIED_ON_REAL_POSTGRESQL)
  // =========================================================================
  describe("II. Pruebas Físicas PostgreSQL 17 (VERIFIED_ON_REAL_POSTGRESQL)", () => {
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
      "0053_workspace_project_metadata.sql",
    ] as const;

    const WORKSPACE_CANONICAL_LOCK_NAMESPACE = "jurisprudence_harness" as const;
    const WORKSPACE_CANONICAL_LOCK_KEYS = [
      "authorization",
      "hermes_control",
      "workspace_cluster_roles",
      "workspace_private",
    ] as const;

    it.skipIf(!isTestDbConfigured)(
      "ejecuta operaciones físicas de gestión de conversaciones y recuperación de mensajes sobre PostgreSQL 17",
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

          // Initial cleanup to guarantee clean slate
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

          // Setup Seed Subjects A and B in hermes_control.subject_identities
          const physSubA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
          const physSubB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
          await adminReserved`
            INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
            VALUES
              (${physSubA}, 'auth0', 'auth0|user_phys_a'),
              (${physSubB}, 'auth0', 'auth0|user_phys_b')
          `;

          // Setup Projects: Project A1 & A2 (owned by Subject A), Project B1 (owned by Subject B)
          const physProjA1 = "11111111-1111-4111-8111-111111111111";
          const physProjA2 = "22222222-2222-4222-8222-222222222222";
          const physProjB1 = "33333333-3333-4333-8333-333333333333";
          await adminReserved`
            INSERT INTO workspace_private.projects (id, subject_id, lifecycle_status)
            VALUES
              (${physProjA1}, ${physSubA}, 'active'),
              (${physProjA2}, ${physSubA}, 'active'),
              (${physProjB1}, ${physSubB}, 'active')
          `;

          const testKey = Buffer.from(
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "hex"
          );
          const testKeyVersion = "key_v1";

          const runnerDb = drizzle(runnerSql, { schema });

          const physicalManagementRuntime = createWorkspaceConversationManagementRuntime({
            workspacePrivateDb: runnerDb,
            hermesDb: runnerDb,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            fingerprintSecret: "test_super_secret_fingerprint_key_at_least_32_bytes",
            tokenSecret: "test_super_secret_token_key_at_least_32_bytes_length",
            limits: {
              concurrencyLimit: 5,
              dailyProviderCallLimit: 50,
              leaseTtlSeconds: 75,
            },
          });

          const createPhysicalHandlerBundle = (subProviderId: string) => {
            const deps = {
              getSession: async () => createAuthenticatedSession("auth0", subProviderId),
              runtimeFactory: () => physicalManagementRuntime,
            };
            return {
              collectionHandler: createWorkspaceConversationsCollectionHandler(deps),
              detailHandler: createWorkspaceConversationDetailHandler(deps),
              messagesHandler: createWorkspaceConversationMessagesHandler(deps),
            };
          };

          const bundleA = createPhysicalHandlerBundle("auth0|user_phys_a");
          const bundleB = createPhysicalHandlerBundle("auth0|user_phys_b");

          // -----------------------------------------------------------------
          // VERIFICACIÓN 1 & 2: Creación autenticada de conversación bajo proyecto propio
          // -----------------------------------------------------------------
          const resCreateA1 = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: physProjA1,
            })
          );
          expect(resCreateA1.status).toBe(201);
          const bodyCreateA1 = await parseResponseBody(resCreateA1);
          expect(bodyCreateA1.ok).toBe(true);
          expect(bodyCreateA1.data?.conversation?.projectId).toBe(physProjA1);
          expect(bodyCreateA1.data?.conversation?.scopeKind).toBe("project");
          expect(bodyCreateA1.data?.conversation?.lastTurnSequence).toBe(0);
          expect(bodyCreateA1.data?.conversation?.lifecycleStatus).toBe("active");
          const rawConvId = bodyCreateA1.data?.conversation?.id;
          expect(rawConvId).toBeDefined();
          if (!rawConvId) throw new Error("Expected conversation id to be created");
          const createdConvIdA1: string = rawConvId;

          // Physical DB verification of created row
          const dbConvs = await adminReserved`
            SELECT id, subject_id, project_id, scope_kind, last_turn_sequence, lifecycle_status
            FROM workspace_private.conversations
            WHERE id = ${createdConvIdA1}
          `;
          expect(dbConvs.length).toBe(1);
          expect(dbConvs[0]?.subject_id).toBe(physSubA);
          expect(dbConvs[0]?.project_id).toBe(physProjA1);

          // -----------------------------------------------------------------
          // VERIFICACIÓN 3 & 4: Rechazo de proyecto ajeno y proyecto inexistente
          // -----------------------------------------------------------------
          // Subject A attempts to create in Subject B's project (alien) -> 404
          const resAlienProj = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: physProjB1,
            })
          );
          expect(resAlienProj.status).toBe(404);
          const bodyAlienProj = await parseResponseBody(resAlienProj);
          expect(bodyAlienProj.ok).toBe(false);
          expect(bodyAlienProj.error?.code).toBe("project_not_found");

          // Subject A attempts to create in random UUID (nonexistent) -> 404
          const randomUuid = "99999999-9999-4999-8999-999999999999";
          const resNonexistentProj = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: randomUuid,
            })
          );
          expect(resNonexistentProj.status).toBe(404);

          // -----------------------------------------------------------------
          // VERIFICACIÓN 5, 7 & 8: Listado owner-scoped y aislamiento entre proyectos y sujetos
          // -----------------------------------------------------------------
          // Create second conversation in Project A1, and one in Project A2
          const resCreateA2 = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: physProjA1,
            })
          );
          expect(resCreateA2.status).toBe(201);
          const bodyCreateA2 = await parseResponseBody(resCreateA2);
          const rawConvIdA2 = bodyCreateA2.data?.conversation?.id;
          expect(rawConvIdA2).toBeDefined();
          if (!rawConvIdA2) throw new Error("Expected conversation id A2 to be created");
          const createdConvIdA2: string = rawConvIdA2;

          const resCreateProjA2Conv = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: physProjA2,
            })
          );
          expect(resCreateProjA2Conv.status).toBe(201);

          // List conversations in Project A1
          const resListA1 = await bundleA.collectionHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations?projectId=${physProjA1}`, "GET")
          );
          expect(resListA1.status).toBe(200);
          const bodyListA1 = await parseResponseBody(resListA1);
          expect(bodyListA1.ok).toBe(true);
          expect(bodyListA1.data?.items?.length).toBe(2);
          const listedItems = (bodyListA1.data?.items ?? []) as Array<{ id: string }>;
          const listedIds = listedItems.map((item) => item.id);
          expect(listedIds).toContain(createdConvIdA1);
          expect(listedIds).toContain(createdConvIdA2);

          // Subject B attempts to list Project A1 conversations -> 404 project_not_found
          const resListAlien = await bundleB.collectionHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations?projectId=${physProjA1}`, "GET")
          );
          expect(resListAlien.status).toBe(404);

          // -----------------------------------------------------------------
          // VERIFICACIÓN 9 & 10: Paginación estable y ordenamiento determinista
          // -----------------------------------------------------------------
          // Query with limit=1
          const resPage1 = await bundleA.collectionHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations?projectId=${physProjA1}&limit=1`, "GET")
          );
          expect(resPage1.status).toBe(200);
          const bodyPage1 = await parseResponseBody(resPage1);
          expect(bodyPage1.data?.items?.length).toBe(1);
          expect(bodyPage1.data?.hasMore).toBe(true);
          const cursor1 = bodyPage1.data?.nextCursor;
          expect(typeof cursor1).toBe("string");

          // Query page 2 with cursor
          const resPage2 = await bundleA.collectionHandler(
            makeJsonRequest(
              `https://www.buholex.com/api/workspace/conversations?projectId=${physProjA1}&limit=1&cursor=${cursor1}`,
              "GET"
            )
          );
          expect(resPage2.status).toBe(200);
          const bodyPage2 = await parseResponseBody(resPage2);
          expect(bodyPage2.data?.items?.length).toBe(1);
          const page1Items = (bodyPage1.data?.items ?? []) as Array<{ id: string }>;
          const page2Items = (bodyPage2.data?.items ?? []) as Array<{ id: string }>;
          const item1Id = page1Items[0]?.id;
          const item2Id = page2Items[0]?.id;
          expect(item1Id).not.toBe(item2Id); // No duplicates
          expect(bodyPage2.data?.hasMore).toBe(false);

          // -----------------------------------------------------------------
          // VERIFICACIÓN 6 & 18: Detalle owner-scoped y 404 para conversación ajena
          // -----------------------------------------------------------------
          // Subject A gets detail of own conversation
          const resDetailA = await bundleA.detailHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdConvIdA1}`, "GET"),
            { params: { conversationId: createdConvIdA1 as string } }
          );
          expect(resDetailA.status).toBe(200);
          const bodyDetailA = await parseResponseBody(resDetailA);
          expect(bodyDetailA.data?.conversation?.id).toBe(createdConvIdA1);
          expect(bodyDetailA.data?.conversation?.projectId).toBe(physProjA1);

          // Subject B attempts to get Subject A's conversation -> 404
          const resDetailAlien = await bundleB.detailHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdConvIdA1}`, "GET"),
            { params: { conversationId: createdConvIdA1 as string } }
          );
          expect(resDetailAlien.status).toBe(404);
          const bodyDetailAlien = await parseResponseBody(resDetailAlien);
          expect(bodyDetailAlien.error?.code).toBe("conversation_not_found");

          // Nonexistent conversation -> 404
          const resDetailNonexistent = await bundleA.detailHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${randomUuid}`, "GET"),
            { params: { conversationId: randomUuid } }
          );
          expect(resDetailNonexistent.status).toBe(404);

          // -----------------------------------------------------------------
          // VERIFICACIÓN 11, 12, 13 & 14: Historial de mensajes, descifrado AES-256-GCM, Envelope V1 y Legacy
          // -----------------------------------------------------------------
          // Turn 1: User message (plaintext)
          const userText = "¿Cuál es el plazo de prescripción laboral en el Perú?";
          const encryptedUser = encryptWorkspaceMessagePayload({
            plaintext: userText,
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: physSubA,
              conversationId: createdConvIdA1 as string,
              turnSequence: 1,
              messageRole: "user",
            },
          });

          // Turn 2: Assistant structured envelope V1
          const assistantEnvelopeContent: WorkspaceAssistantResponseContent = {
            assistantText: "El plazo de prescripción laboral de derechos individuales es de cuatro años.",
            providerModel: {
              provider: "hermes-simulated",
              model: "hermes-simulated-v1",
            },
            citations: [
              {
                title: "Ley N° 27321",
                excerpt: "Las acciones por derechos derivados de la relación laboral prescriben a los 4 años.",
              },
            ],
            usage: {
              promptTokens: 25,
              completionTokens: 35,
              totalTokens: 60,
            },
          };
          const serializedEnvelope = serializeWorkspaceAssistantEnvelope(assistantEnvelopeContent);
          const encryptedAssistant = encryptWorkspaceMessagePayload({
            plaintext: serializedEnvelope,
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: physSubA,
              conversationId: createdConvIdA1 as string,
              turnSequence: 2,
              messageRole: "assistant",
            },
          });

          // Turn 3: Assistant legacy plaintext (without envelope format marker)
          const legacyText = "Respuesta textual histórica legacy sin envelope.";
          const encryptedLegacy = encryptWorkspaceMessagePayload({
            plaintext: legacyText,
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: physSubA,
              conversationId: createdConvIdA1 as string,
              turnSequence: 3,
              messageRole: "assistant",
            },
          });

          // Insert the 3 messages into workspace_private.messages
          await adminReserved`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag
            ) VALUES
              (
                gen_random_uuid(), ${physSubA}, ${createdConvIdA1}, 1, 'user',
                'active', ${encryptedUser.keyVersion}, 'aes-256-gcm',
                ${encryptedUser.nonce}, ${encryptedUser.ciphertext}, ${encryptedUser.authTag}
              ),
              (
                gen_random_uuid(), ${physSubA}, ${createdConvIdA1}, 2, 'assistant',
                'active', ${encryptedAssistant.keyVersion}, 'aes-256-gcm',
                ${encryptedAssistant.nonce}, ${encryptedAssistant.ciphertext}, ${encryptedAssistant.authTag}
              ),
              (
                gen_random_uuid(), ${physSubA}, ${createdConvIdA1}, 3, 'assistant',
                'active', ${encryptedLegacy.keyVersion}, 'aes-256-gcm',
                ${encryptedLegacy.nonce}, ${encryptedLegacy.ciphertext}, ${encryptedLegacy.authTag}
              )
          `;

          // Fetch messages via HTTP API
          const resMessages = await bundleA.messagesHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdConvIdA1}/messages`, "GET"),
            { params: { conversationId: createdConvIdA1 as string } }
          );
          expect(resMessages.status).toBe(200);
          const bodyMessages = await parseResponseBody(resMessages);
          expect(bodyMessages.ok).toBe(true);
          expect(bodyMessages.data?.items?.length).toBe(3);

          const items = (bodyMessages.data?.items ?? []) as Array<DecryptedWorkspaceMessage>;
          const item0 = items[0];
          const item1 = items[1];
          const item2 = items[2];
          expect(item0).toBeDefined();
          expect(item1).toBeDefined();
          expect(item2).toBeDefined();
          if (!item0 || !item1 || !item2) throw new Error("Expected 3 items");

          // Turn 1 (User)
          expect(item0.turnSequence).toBe(1);
          expect(item0.messageRole).toBe("user");
          expect(item0.content).toBe(userText);
          expect("ciphertext" in item0).toBe(false);
          expect("nonce" in item0).toBe(false);

          // Turn 2 (Assistant V1)
          expect(item1.turnSequence).toBe(2);
          expect(item1.messageRole).toBe("assistant");
          expect(item1.content).toContain("cuatro años");
          if (item1.messageRole === "assistant") {
            expect(item1.response).toBeDefined();
            expect(item1.response.citations[0]?.title).toBe("Ley N° 27321");
            expect(item1.response.usage?.totalTokens).toBe(60);
          }

          // Turn 3 (Assistant Legacy)
          expect(item2.turnSequence).toBe(3);
          expect(item2.messageRole).toBe("assistant");
          expect(item2.content).toBe(legacyText);
          if (item2.messageRole === "assistant") {
            expect(item2.response.citations).toEqual([]);
          }

          // -----------------------------------------------------------------
          // VERIFICACIÓN 15: Rechazo de ciphertext manipulado
          // -----------------------------------------------------------------
          const tamperedMessageId = "77777777-7777-4777-8777-777777777777";
          const resCreateTamperedConv = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: physProjA1,
            })
          );
          const rawTamperedId = (await parseResponseBody(resCreateTamperedConv)).data?.conversation?.id;
          expect(rawTamperedId).toBeDefined();
          if (!rawTamperedId) throw new Error("Expected tampered conversation id");
          const tamperedConvId: string = rawTamperedId;

          // Insert tampered message
          await adminReserved`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag
            ) VALUES (
              ${tamperedMessageId}, ${physSubA}, ${tamperedConvId}, 1, 'user',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${encryptedUser.nonce}, 'corrupted_ciphertext_tampered_payload', ${encryptedUser.authTag}
            )
          `;

          const resTampered = await bundleA.messagesHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${tamperedConvId}/messages`, "GET"),
            { params: { conversationId: tamperedConvId as string } }
          );
          expect(resTampered.status).toBe(500);
          const bodyTampered = await parseResponseBody(resTampered);
          expect(bodyTampered.error?.code).toBe("message_decryption_failed");

          // -----------------------------------------------------------------
          // VERIFICACIÓN 16: Rechazo de AAD incorrecto
          // -----------------------------------------------------------------
          expect(() => {
            decryptWorkspaceMessagePayload({
              envelope: encryptedUser,
              key: testKey,
              aad: {
                subjectId: physSubB, // wrong subject
                conversationId: createdConvIdA1 as string,
                turnSequence: 1,
                messageRole: "user",
              },
            });
          }).toThrow();

          // -----------------------------------------------------------------
          // VERIFICACIÓN 17: Rechazo de versión desconocida
          // -----------------------------------------------------------------
          const resUnknownKeyVersion = await physicalManagementRuntime.managementService.listMessages(
            physSubA,
            createdConvIdA1,
            { limit: 10, direction: "asc" }
          );
          // With configured key version it succeeds
          expect(resUnknownKeyVersion.kind).toBe("success");

          const mismatchService = new PostgresWorkspaceConversationManagementService({
            db: runnerDb,
            config: {
              encryptionKey: testKey,
              encryptionKeyVersion: "unknown_v99",
            },
          });
          const resMismatch = await mismatchService.listMessages(
            physSubA,
            createdConvIdA1 as string,
            { limit: 10, direction: "asc" }
          );
          expect(resMismatch.kind).toBe("decryption_failed");
          if (resMismatch.kind === "decryption_failed") {
            expect(resMismatch.reason).toContain("unsupported_key_version");
          }

          // -----------------------------------------------------------------
          // VERIFICACIÓN FIX-01.1: Diagnóstico de rol efectivo en Postgres
          // -----------------------------------------------------------------
          if ("getCurrentRoleDiagnostics" in physicalManagementRuntime.managementService) {
            const diag = await (
              physicalManagementRuntime.managementService as PostgresWorkspaceConversationManagementService
            ).getCurrentRoleDiagnostics();
            expect(diag.currentUser).toBe("workspace_private_runtime");
            expect(diag.currentRole).toBe("workspace_private_runtime");
            expect(diag.currentUser).not.toBe("postgres");
            expect(diag.currentUser).not.toBe("test_runner");
          }

          // -----------------------------------------------------------------
          // VERIFICACIÓN FIX-01.2: Aislamiento de privilegios - Fallo al consultar hermes_control
          // -----------------------------------------------------------------
          let deniedHermesAccess = false;
          try {
            await withWorkspacePrivateRole(runnerDb, async (tx) => {
              await tx.execute(sql`SELECT count(*) FROM hermes_control.analysis_operations`);
            });
          } catch (err: unknown) {
            deniedHermesAccess = true;
            const errorObj = err as {
              cause?: { code?: string; message?: string };
              code?: string;
              message?: string;
            };
            const code = errorObj.cause?.code ?? errorObj.code;
            const message = errorObj.cause?.message ?? errorObj.message ?? "";
            expect(code === "42501" || /permission denied/i.test(message)).toBe(true);
          }
          expect(deniedHermesAccess).toBe(true);

          // -----------------------------------------------------------------
          // VERIFICACIÓN FIX-01.3: Lazy initialization de managementService en 3F
          // -----------------------------------------------------------------
          let lazyDbInvoked = false;
          const conversationRuntime = createWorkspaceConversationRuntime({
            coordinatorDb: runnerDb,
            hermesDb: runnerDb,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            fingerprintSecret: "test_super_secret_fingerprint_key_at_least_32_bytes",
            tokenSecret: "test_super_secret_token_key_at_least_32_bytes_length",
            limits: {
              concurrencyLimit: 5,
              dailyProviderCallLimit: 50,
              leaseTtlSeconds: 75,
            },
            getWorkspacePrivateDatabase: () => {
              lazyDbInvoked = true;
              return runnerDb;
            },
          });

          // Orchestrator and subjectRepository do not trigger private DB connection
          expect(lazyDbInvoked).toBe(false);
          expect(conversationRuntime.orchestrator).toBeDefined();
          expect(conversationRuntime.subjectRepository).toBeDefined();
          expect(lazyDbInvoked).toBe(false);

          // Accessing managementService triggers resolution
          const lazyManagementService = conversationRuntime.managementService;
          expect(lazyDbInvoked).toBe(true);
          expect(lazyManagementService).toBeDefined();

          // -----------------------------------------------------------------
          // VERIFICACIÓN 21 & 22: Sin exposición de secretos y sin plaintext persistido
          // -----------------------------------------------------------------
          // Verify no plaintext in DB
          const dbMsgRows = await adminReserved`
            SELECT ciphertext FROM workspace_private.messages WHERE conversation_id = ${createdConvIdA1}
          `;
          for (const row of dbMsgRows) {
            const rawCiphertext = String(row?.ciphertext);
            expect(rawCiphertext).not.toContain("plazo de prescripción");
            expect(rawCiphertext).not.toContain("Ley N° 27321");
          }

          // Verify no secrets in HTTP response
          const serializedResponse = JSON.stringify(bodyMessages);
          expect(serializedResponse).not.toContain("0123456789abcdef");
          expect(serializedResponse).not.toContain("test_super_secret");

          // -----------------------------------------------------------------
          // VERIFICACIÓN 23 & 24: Cero reserva de cuota y cero despacho en operaciones de lectura
          // -----------------------------------------------------------------
          const opCount = await adminReserved`
            SELECT count(*) FROM hermes_control.analysis_operations
          `;
          expect(Number(opCount[0]?.count)).toBe(0);

          const quotaRows = await adminReserved`
            SELECT count(*) FROM hermes_control.subject_quota_usage
          `;
          expect(Number(quotaRows[0]?.count)).toBe(0);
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
