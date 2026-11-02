// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import type { WorkspaceSession } from "@/types/auth";
import type {
  HermesSubjectRepository,
  HermesSubjectIdentityInput,
  HermesSubjectResolutionResult,
} from "@/lib/hermes/control/hermes-subject-repository";
import {
  createWorkspaceProjectsCollectionHandler,
  createWorkspaceProjectDetailHandler,
} from "@/lib/workspace/workspace-project-management-http-handler";
import {
  type WorkspaceProjectManagementService,
} from "@/lib/workspace/workspace-project-management-service";
import {
  createWorkspaceConversationsCollectionHandler,
  createWorkspaceConversationDetailHandler,
} from "@/lib/workspace/workspace-conversation-management-http-handler";
import {
  createWorkspaceConversationManagementRuntime,
} from "@/lib/workspace/workspace-conversation-runtime";
import {
  createWorkspaceProjectManagementRuntime,
} from "@/lib/workspace/workspace-project-runtime";
import { withWorkspacePrivateRole } from "@/database/roles";
import { sql } from "drizzle-orm";
import {
  encodeProjectsCursor,
  decodeProjectsCursor,
  type WorkspaceProjectSummary,
  type WorkspaceProjectDetail,
} from "@/lib/schemas/workspace-project-management";

const VALID_SUBJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VALID_PROJECT_A1 = "11111111-1111-4111-8111-111111111111";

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

function createMockSubjectRepository(
  resolvedSubjectId = VALID_SUBJECT_A
): HermesSubjectRepository {
  return {
    async resolveOrCreateSubject(
      identity: HermesSubjectIdentityInput
    ): Promise<HermesSubjectResolutionResult> {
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
      (init.headers as Record<string, string>)["content-type"] =
        "application/json";
    }
  }
  return new Request(url, init);
}

interface HttpResponseBody {
  readonly ok: boolean;
  readonly data?: {
    readonly project?: WorkspaceProjectDetail;
    readonly items?: readonly WorkspaceProjectSummary[];
    readonly nextCursor?: string | null;
    readonly hasMore?: boolean;
    readonly conversation?: {
      readonly id: string;
      readonly projectId: string | null;
      readonly scopeKind: string;
    };
  };
  readonly error?: {
    readonly code: string;
    readonly message: string;
  };
}

async function parseResponseBody(
  response: Response
): Promise<HttpResponseBody> {
  const json: unknown = await response.json();
  return json as HttpResponseBody;
}

const defaultMockService: WorkspaceProjectManagementService = {
  async createProject(subjectId, input) {
    return {
      kind: "success",
      project: {
        id: VALID_PROJECT_A1,
        name: input.name,
        description: input.description ?? null,
        lifecycleStatus: "active",
        createdAt: "2026-10-30T12:00:00.000Z",
        updatedAt: "2026-10-30T12:00:00.000Z",
      },
    };
  },
  async listProjects(subId, options) {
    if (options.cursor && !decodeProjectsCursor(options.cursor)) {
      return { kind: "invalid_cursor" };
    }
    return { kind: "success", items: [], nextCursor: null, hasMore: false };
  },
  async getProject() {
    return { kind: "project_not_found" };
  },
  async updateProject() {
    return { kind: "project_not_found" };
  },
};

const defaultMockDeps = {
  getSession: async () => createAuthenticatedSession(),
  runtimeFactory: () => ({
    projectService: defaultMockService,
    subjectRepository: createMockSubjectRepository(),
  }),
};

describe("EVII-01B.3H: Gestión Autenticada de Proyectos Hermes", () => {
  // =========================================================================
  // I. CONTROLES HTTP, VALIDACIÓN ZOD Y SEGURIDAD DE ENTRADA (MOCK / UNIT)
  // =========================================================================
  describe("I. Controles HTTP, Validación Zod y Seguridad de Entrada (MOCK_TESTS)", () => {
    it("1. Crear proyecto autenticado con éxito", async () => {
      const handler = createWorkspaceProjectsCollectionHandler(defaultMockDeps);
      const res = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/projects", "POST", {
          name: "Proyecto Arbitral Corporativo",
          description: "Controversia contractual mercantil 2026",
        })
      );
      expect(res.status).toBe(201);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(true);
      expect(body.data?.project?.name).toBe("Proyecto Arbitral Corporativo");
      expect(body.data?.project?.description).toBe(
        "Controversia contractual mercantil 2026"
      );
    });

    it("2. Rechazar solicitud sin sesión (HTTP 401)", async () => {
      const handler = createWorkspaceProjectsCollectionHandler({
        getSession: async () => null,
      });

      const resPost = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/projects", "POST", {
          name: "Proyecto Test",
        })
      );
      expect(resPost.status).toBe(401);
      const bodyPost = await parseResponseBody(resPost);
      expect(bodyPost.ok).toBe(false);
      expect(bodyPost.error?.code).toBe("authentication_required");

      const resGet = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/projects", "GET")
      );
      expect(resGet.status).toBe(401);
      const bodyGet = await parseResponseBody(resGet);
      expect(bodyGet.ok).toBe(false);
      expect(bodyGet.error?.code).toBe("authentication_required");
    });

    it("3. Rechazar subjectId falsificado en payload (HTTP 400)", async () => {
      const handler = createWorkspaceProjectsCollectionHandler(defaultMockDeps);
      const res = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/projects", "POST", {
          name: "Proyecto Válido",
          subjectId: "99999999-9999-4999-8999-999999999999",
        })
      );
      expect(res.status).toBe(400);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("invalid_input");
      expect(body.error?.message).toContain("subjectId");
    });

    it("4. Validar nombre y metadatos: longitud, estructura y contenido", async () => {
      const handler = createWorkspaceProjectsCollectionHandler(defaultMockDeps);

      // A. Nombre ausente o vacío
      const resEmptyName = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/projects", "POST", {
          name: "   ",
        })
      );
      expect(resEmptyName.status).toBe(400);
      const bodyEmpty = await parseResponseBody(resEmptyName);
      expect(bodyEmpty.error?.code).toBe("invalid_input");

      // B. Nombre con longitud excesiva (>255)
      const resLongName = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/projects", "POST", {
          name: "A".repeat(256),
        })
      );
      expect(resLongName.status).toBe(400);
      const bodyLong = await parseResponseBody(resLongName);
      expect(bodyLong.error?.code).toBe("invalid_input");

      // C. Descripción con longitud excesiva (>2000)
      const resLongDesc = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/projects", "POST", {
          name: "Nombre Válido",
          description: "D".repeat(2001),
        })
      );
      expect(resLongDesc.status).toBe(400);
      const bodyDesc = await parseResponseBody(resLongDesc);
      expect(bodyDesc.error?.code).toBe("invalid_input");

      // D. Content-Type no application/json
      const resBadContentType = await handler(
        makeJsonRequest(
          "https://www.buholex.com/api/workspace/projects",
          "POST",
          JSON.stringify({ name: "Válido" }),
          { "content-type": "text/plain" }
        )
      );
      expect(resBadContentType.status).toBe(415);
      const bodyCt = await parseResponseBody(resBadContentType);
      expect(bodyCt.error?.code).toBe("unsupported_media_type");

      // E. Origen no autorizado (CSRF)
      const resBadOrigin = await handler(
        makeJsonRequest(
          "https://www.buholex.com/api/workspace/projects",
          "POST",
          { name: "Válido" },
          { origin: "https://malicious-site.com" }
        )
      );
      expect(resBadOrigin.status).toBe(403);
      const bodyOrigin = await parseResponseBody(resBadOrigin);
      expect(bodyOrigin.error?.code).toBe("origin_not_allowed");

      // F. Payload demasiado grande (>16KB)
      const hugeJson = JSON.stringify({
        name: "Nombre Válido",
        description: "x".repeat(17000),
      });
      const resTooLarge = await handler(
        makeJsonRequest(
          "https://www.buholex.com/api/workspace/projects",
          "POST",
          hugeJson
        )
      );
      expect(resTooLarge.status).toBe(413);
      const bodyLarge = await parseResponseBody(resTooLarge);
      expect(bodyLarge.error?.code).toBe("payload_too_large");
    });

    it("5. Consultar proyecto propio (GET /api/workspace/projects/[projectId])", async () => {
      const service: WorkspaceProjectManagementService = {
        ...defaultMockService,
        async getProject(subId, projId) {
          if (subId === VALID_SUBJECT_A && projId === VALID_PROJECT_A1) {
            return {
              kind: "success",
              project: {
                id: VALID_PROJECT_A1,
                name: "Proyecto Civil 2026",
                description: "Proceso de prescripción adquisitiva",
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T11:00:00.000Z",
              },
            };
          }
          return { kind: "project_not_found" };
        },
      };

      const detailHandler = createWorkspaceProjectDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          projectService: service,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await detailHandler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "GET"
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(200);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(true);
      expect(body.data?.project?.id).toBe(VALID_PROJECT_A1);
      expect(body.data?.project?.name).toBe("Proyecto Civil 2026");
    });

    it("6. y 7. Rechazar proyecto ajeno e inexistente indistinguibles con HTTP 404", async () => {
      const detailHandler = createWorkspaceProjectDetailHandler(defaultMockDeps);

      // Ajeno / Inexistente
      const res = await detailHandler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "GET"
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(404);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("project_not_found");
      expect(body.error?.message).toBe(
        "El proyecto especificado no existe o no se encuentra autorizado."
      );
    });

    it("10. Rechazar cursor de paginación inválido (HTTP 400)", async () => {
      const collectionHandler =
        createWorkspaceProjectsCollectionHandler(defaultMockDeps);
      const res = await collectionHandler(
        makeJsonRequest(
          "https://www.buholex.com/api/workspace/projects?cursor=invalid_base64_not_json",
          "GET"
        )
      );
      expect(res.status).toBe(400);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("invalid_input");
    });

    it("11. Actualizar metadatos permitidos (PATCH)", async () => {
      const service: WorkspaceProjectManagementService = {
        ...defaultMockService,
        async updateProject(subId, projId, input) {
          return {
            kind: "success",
            project: {
              id: projId,
              name: input.name ?? "Original Name",
              description: input.description !== undefined ? input.description : "Original Desc",
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T12:00:00.000Z",
            },
          };
        },
      };

      const detailHandler = createWorkspaceProjectDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          projectService: service,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await detailHandler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          {
            name: "Nombre Actualizado",
            description: "Nueva descripción del caso",
          }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(200);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(true);
      expect(body.data?.project?.name).toBe("Nombre Actualizado");
      expect(body.data?.project?.description).toBe("Nueva descripción del caso");
    });

    it("12. Impedir modificación de subjectId mediante PATCH (HTTP 400)", async () => {
      const detailHandler = createWorkspaceProjectDetailHandler(defaultMockDeps);
      const res = await detailHandler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          {
            name: "Nombre",
            subjectId: "99999999-9999-4999-8999-999999999999",
          }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(400);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("invalid_input");
      expect(body.error?.message).toContain("subjectId");
    });

    it("13. Impedir cambio de lifecycleStatus mediante PATCH de metadatos (HTTP 400)", async () => {
      const detailHandler = createWorkspaceProjectDetailHandler(defaultMockDeps);
      const res = await detailHandler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          {
            name: "Nombre",
            lifecycleStatus: "deleted",
          }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(400);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("invalid_input");
      expect(body.error?.message).toContain("lifecycleStatus");
    });

    it("Codificación y decodificación estricta de cursores de paginación", () => {
      const payload = {
        u: "2026-10-30T12:00:00.000Z",
        id: "11111111-1111-4111-8111-111111111111",
      };
      const encoded = encodeProjectsCursor(payload);
      expect(typeof encoded).toBe("string");
      const decoded = decodeProjectsCursor(encoded);
      expect(decoded).toEqual(payload);

      expect(decodeProjectsCursor("not-base64-json")).toBeNull();
      expect(decodeProjectsCursor("")).toBeNull();
      expect(decodeProjectsCursor("a".repeat(1000))).toBeNull();
    });
  });

  // =========================================================================
  // II. PRUEBAS FÍSICAS SOBRE POSTGRESQL 17 AISLADO Y DESECHABLE
  // =========================================================================
  describe("II. Pruebas Físicas PostgreSQL 17 (PHYSICAL_POSTGRES_TESTS)", () => {
    const isTestDbConfigured =
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL) &&
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL) &&
      process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true";

    const WORKSPACE_PROJECT_MIGRATION_CHAIN_FILES = [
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
      "0054_workspace_lifecycle_states.sql",
    ] as const;

    const WORKSPACE_CANONICAL_LOCK_NAMESPACE = "jurisprudence_harness" as const;
    const WORKSPACE_CANONICAL_LOCK_KEYS = [
      "authorization",
      "hermes_control",
      "workspace_cluster_roles",
      "workspace_private",
    ] as const;

    it.skipIf(!isTestDbConfigured)(
      "ejecuta operaciones físicas completas de gestión de proyectos sobre PostgreSQL 17",
      async () => {
        const rawRunnerUrl =
          process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL;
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

          for (const fileName of WORKSPACE_PROJECT_MIGRATION_CHAIN_FILES) {
            const sqlContent = readFileSync(
              join(migrationsDir, fileName),
              "utf8"
            );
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

          const runnerDb = drizzle(runnerSql, { schema });

          // 15. Comprobar rol PostgreSQL efectivo
          await withWorkspacePrivateRole(runnerDb, async (tx) => {
            const roleCheck = await tx.execute<{
              current_user: string;
              current_role: string;
            }>(sql`SELECT current_user, current_role`);
            expect(roleCheck[0]?.current_user).toBe("workspace_private_runtime");
            expect(roleCheck[0]?.current_role).toBe("workspace_private_runtime");
          });

          // 16. Rechazar acceso indebido a Hermes Control (intento no autorizado en hermes_control)
          await expect(
            withWorkspacePrivateRole(runnerDb, async (tx) => {
              // workspace_private_runtime does NOT have SELECT/INSERT on analysis_operations
              await tx.execute(
                sql`SELECT * FROM hermes_control.analysis_operations`
              );
            })
          ).rejects.toThrow();

          const physicalProjectRuntime =
            createWorkspaceProjectManagementRuntime({
              workspacePrivateDb: runnerDb,
              hermesDb: runnerDb,
            });

          const testKey = Buffer.from(
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "hex"
          );
          const testKeyVersion = "key_v1";

          const physicalConversationRuntime =
            createWorkspaceConversationManagementRuntime({
              workspacePrivateDb: runnerDb,
              hermesDb: runnerDb,
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
              fingerprintSecret:
                "test_super_secret_fingerprint_key_at_least_32_bytes",
              tokenSecret:
                "test_super_secret_token_key_at_least_32_bytes_length",
              limits: {
                concurrencyLimit: 5,
                dailyProviderCallLimit: 50,
                leaseTtlSeconds: 75,
              },
            });

          const createPhysicalProjectHandlerBundle = (subProviderId: string) => {
            const deps = {
              getSession: async () =>
                createAuthenticatedSession("auth0", subProviderId),
              runtimeFactory: () => physicalProjectRuntime,
            };
            return {
              collectionHandler:
                createWorkspaceProjectsCollectionHandler(deps),
              detailHandler: createWorkspaceProjectDetailHandler(deps),
            };
          };

          const userAHandlers =
            createPhysicalProjectHandlerBundle("auth0|user_phys_a");
          const userBHandlers =
            createPhysicalProjectHandlerBundle("auth0|user_phys_b");

          // 1. Crear proyecto propio autenticado (Subject A)
          const createResA1 = await userAHandlers.collectionHandler(
            makeJsonRequest(
              "https://www.buholex.com/api/workspace/projects",
              "POST",
              {
                name: "Caso Minero Las Bambas",
                description: "Arbitraje comercial internacional",
              }
            )
          );
          expect(createResA1.status).toBe(201);
          const createBodyA1 = await parseResponseBody(createResA1);
          expect(createBodyA1.ok).toBe(true);
          const projA1 = createBodyA1.data?.project;
          expect(projA1).toBeDefined();
          if (!projA1) throw new Error("Expected projA1 to be defined");
          expect(projA1.name).toBe("Caso Minero Las Bambas");
          expect(projA1.description).toBe("Arbitraje comercial internacional");
          expect(projA1.lifecycleStatus).toBe("active");

          // Crear segundo proyecto para Subject A
          const createResA2 = await userAHandlers.collectionHandler(
            makeJsonRequest(
              "https://www.buholex.com/api/workspace/projects",
              "POST",
              {
                name: "Sucesión Intestada García",
                description: "Proceso no contencioso civil",
              }
            )
          );
          expect(createResA2.status).toBe(201);
          const createBodyA2 = await parseResponseBody(createResA2);
          const projA2 = createBodyA2.data?.project;
          expect(projA2).toBeDefined();
          if (!projA2) throw new Error("Expected projA2 to be defined");

          // Crear proyecto para Subject B
          const createResB1 = await userBHandlers.collectionHandler(
            makeJsonRequest(
              "https://www.buholex.com/api/workspace/projects",
              "POST",
              {
                name: "Proyecto Confidencial B",
                description: "Asunto penal tributario",
              }
            )
          );
          expect(createResB1.status).toBe(201);
          const createBodyB1 = await parseResponseBody(createResB1);
          const projB1 = createBodyB1.data?.project;
          expect(projB1).toBeDefined();
          if (!projB1) throw new Error("Expected projB1 to be defined");

          // 5. Consultar proyecto propio
          const getResA1 = await userAHandlers.detailHandler(
            makeJsonRequest(
              `https://www.buholex.com/api/workspace/projects/${projA1.id}`,
              "GET"
            ),
            { params: Promise.resolve({ projectId: projA1.id }) }
          );
          expect(getResA1.status).toBe(200);
          const getBodyA1 = await parseResponseBody(getResA1);
          expect(getBodyA1.ok).toBe(true);
          expect(getBodyA1.data?.project?.id).toBe(projA1.id);
          expect(getBodyA1.data?.project?.name).toBe("Caso Minero Las Bambas");

          // 6. Rechazar proyecto ajeno (Subject A intenta consultar proyecto de Subject B)
          const getResAlien = await userAHandlers.detailHandler(
            makeJsonRequest(
              `https://www.buholex.com/api/workspace/projects/${projB1.id}`,
              "GET"
            ),
            { params: Promise.resolve({ projectId: projB1.id }) }
          );
          expect(getResAlien.status).toBe(404);
          const getBodyAlien = await parseResponseBody(getResAlien);
          expect(getBodyAlien.ok).toBe(false);
          expect(getBodyAlien.error?.code).toBe("project_not_found");

          // 7. Rechazar proyecto inexistente (mismo código y mensaje que ajeno)
          const randomUuid = "99999999-9999-4999-8999-999999999999";
          const getResNonExistent = await userAHandlers.detailHandler(
            makeJsonRequest(
              `https://www.buholex.com/api/workspace/projects/${randomUuid}`,
              "GET"
            ),
            { params: Promise.resolve({ projectId: randomUuid }) }
          );
          expect(getResNonExistent.status).toBe(404);
          const getBodyNonExistent = await parseResponseBody(getResNonExistent);
          expect(getBodyNonExistent.error?.code).toBe("project_not_found");
          expect(getBodyNonExistent.error?.message).toBe(
            getBodyAlien.error?.message
          );

          // 8. Listar únicamente proyectos propios (Subject A debe ver sólo sus 2 proyectos)
          const listResA = await userAHandlers.collectionHandler(
            makeJsonRequest(
              "https://www.buholex.com/api/workspace/projects",
              "GET"
            )
          );
          expect(listResA.status).toBe(200);
          const listBodyA = await parseResponseBody(listResA);
          expect(listBodyA.ok).toBe(true);
          expect(listBodyA.data?.items).toHaveLength(2);
          const itemIdsA = listBodyA.data?.items?.map((it) => it.id);
          expect(itemIdsA).toContain(projA1.id);
          expect(itemIdsA).toContain(projA2.id);
          expect(itemIdsA).not.toContain(projB1.id);

          // 9. Paginación determinista con keyset cursor
          const page1Res = await userAHandlers.collectionHandler(
            makeJsonRequest(
              "https://www.buholex.com/api/workspace/projects?limit=1",
              "GET"
            )
          );
          expect(page1Res.status).toBe(200);
          const page1Body = await parseResponseBody(page1Res);
          expect(page1Body.data?.items).toHaveLength(1);
          expect(page1Body.data?.hasMore).toBe(true);
          expect(page1Body.data?.nextCursor).toBeTruthy();

          const page2Res = await userAHandlers.collectionHandler(
            makeJsonRequest(
              `https://www.buholex.com/api/workspace/projects?limit=1&cursor=${page1Body.data?.nextCursor}`,
              "GET"
            )
          );
          expect(page2Res.status).toBe(200);
          const page2Body = await parseResponseBody(page2Res);
          expect(page2Body.data?.items).toHaveLength(1);
          expect(page2Body.data?.items?.[0]?.id).not.toBe(
            page1Body.data?.items?.[0]?.id
          );

          // 11. Actualizar metadatos permitidos
          const patchRes = await userAHandlers.detailHandler(
            makeJsonRequest(
              `https://www.buholex.com/api/workspace/projects/${projA1.id}`,
              "PATCH",
              {
                name: "Caso Minero Las Bambas - Fase II",
                description: "Audiencias arbitrales de fondo",
              }
            ),
            { params: Promise.resolve({ projectId: projA1.id }) }
          );
          expect(patchRes.status).toBe(200);
          const patchBody = await parseResponseBody(patchRes);
          expect(patchBody.ok).toBe(true);
          expect(patchBody.data?.project?.name).toBe(
            "Caso Minero Las Bambas - Fase II"
          );
          expect(patchBody.data?.project?.description).toBe(
            "Audiencias arbitrales de fondo"
          );

          // 14. Comprobar updatedAt (mutado en actualización, >= createdAt)
          const updatedA1 = patchBody.data?.project;
          expect(updatedA1).toBeDefined();
          if (updatedA1) {
            expect(
              new Date(updatedA1.updatedAt).getTime()
            ).toBeGreaterThanOrEqual(new Date(updatedA1.createdAt).getTime());
          }

          // 17. Crear conversación bajo el nuevo proyecto propio
          const convHandlersA = {
            collectionHandler: createWorkspaceConversationsCollectionHandler({
              getSession: async () =>
                createAuthenticatedSession("auth0", "auth0|user_phys_a"),
              runtimeFactory: () => physicalConversationRuntime,
            }),
            detailHandler: createWorkspaceConversationDetailHandler({
              getSession: async () =>
                createAuthenticatedSession("auth0", "auth0|user_phys_a"),
              runtimeFactory: () => physicalConversationRuntime,
            }),
          };

          const convResA1 = await convHandlersA.collectionHandler(
            makeJsonRequest(
              "https://www.buholex.com/api/workspace/conversations",
              "POST",
              {
                projectId: projA1.id,
              }
            )
          );
          expect(convResA1.status).toBe(201);
          const convBodyA1 = await parseResponseBody(convResA1);
          expect(convBodyA1.ok).toBe(true);
          expect(convBodyA1.data?.conversation?.projectId).toBe(projA1.id);
          expect(convBodyA1.data?.conversation?.scopeKind).toBe("project");

          // 18. Rechazar conversación bajo proyecto ajeno
          const convHandlersB = {
            collectionHandler: createWorkspaceConversationsCollectionHandler({
              getSession: async () =>
                createAuthenticatedSession("auth0", "auth0|user_phys_b"),
              runtimeFactory: () => physicalConversationRuntime,
            }),
          };
          const convAlienRes = await convHandlersB.collectionHandler(
            makeJsonRequest(
              "https://www.buholex.com/api/workspace/conversations",
              "POST",
              {
                projectId: projA1.id, // Pertenece a Subject A, no a B
              }
            )
          );
          expect(convAlienRes.status).toBe(404);
          const convAlienBody = await parseResponseBody(convAlienRes);
          expect(convAlienBody.error?.code).toBe("project_not_found");

          // 19. Respetar integridad referencial (PostgreSQL rechaza conversación cruzada a nivel de FK)
          await expect(
            adminReserved`
              INSERT INTO workspace_private.conversations (
                id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status
              )
              VALUES (
                gen_random_uuid(),
                ${physSubB},
                'project',
                ${projA1.id},
                0,
                'active'
              )
            `
          ).rejects.toThrow();

          // 20. Verificar cero reservas de cuota técnica
          const quotaReservations = await adminReserved`
            SELECT count(*) as count FROM hermes_control.analysis_operations
          `;
          expect(Number(quotaReservations[0]?.count)).toBe(0);

          // 21. Verificar cero despachos al proveedor
          const providerUsage = await adminReserved`
            SELECT count(*) as count FROM hermes_control.provider_daily_usage
          `;
          expect(Number(providerUsage[0]?.count)).toBe(0);
        } finally {
          for (const lockKey of WORKSPACE_CANONICAL_LOCK_KEYS) {
            try {
              await adminReserved`
                SELECT pg_advisory_unlock(
                  hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
                  hashtext(${lockKey})
                )
              `;
            } catch {
              // Best effort
            }
          }
          await adminReserved.end();
          await runnerSql.end();
        }
      }
    );
  });
});
