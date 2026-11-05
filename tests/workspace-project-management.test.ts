// @vitest-environment node
import { describe, expect, it } from "vitest";
import { withAppliedWorkspaceProjectMigrations } from "./helpers/workspace-test-harness";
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
  PostgresWorkspaceProjectManagementService,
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
import * as projectRoute from "@/app/api/workspace/projects/[projectId]/route";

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
  async archiveProject() {
    return { kind: "project_not_found" };
  },
  async requestProjectDeletion() {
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
  // III. TRANSPORTE HTTP DE CICLO DE VIDA DE PROYECTOS (EVII-04-PRIVACY-03-PHASE-A2.3-S2-I1)
  // =========================================================================
  describe("III. Transporte HTTP de Ciclo de Vida de Proyectos (EVII-04-PRIVACY-03-PHASE-A2.3-S2-I1)", () => {
    it("1. PATCH archive exitoso", async () => {
      const service: WorkspaceProjectManagementService = {
        ...defaultMockService,
        async archiveProject(subId, projId) {
          if (subId === VALID_SUBJECT_A && projId === VALID_PROJECT_A1) {
            return {
              kind: "success",
              project: {
                id: VALID_PROJECT_A1,
                name: "Proyecto Arbitral",
                description: null,
                lifecycleStatus: "archived",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T12:00:00.000Z",
              },
            };
          }
          return { kind: "project_not_found" };
        },
      };

      const handler = createWorkspaceProjectDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          projectService: service,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(200);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(true);
      expect(body.data?.project?.id).toBe(VALID_PROJECT_A1);
      expect(body.data?.project?.lifecycleStatus).toBe("archived");
    });

    it("2. PATCH request_deletion exitoso", async () => {
      const service: WorkspaceProjectManagementService = {
        ...defaultMockService,
        async requestProjectDeletion(subId, projId) {
          if (subId === VALID_SUBJECT_A && projId === VALID_PROJECT_A1) {
            return {
              kind: "success",
              project: {
                id: VALID_PROJECT_A1,
                name: "Proyecto Arbitral",
                description: null,
                lifecycleStatus: "deletion_requested",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T12:00:00.000Z",
              },
            };
          }
          return { kind: "project_not_found" };
        },
      };

      const handler = createWorkspaceProjectDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          projectService: service,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "request_deletion" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(200);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(true);
      expect(body.data?.project?.id).toBe(VALID_PROJECT_A1);
      expect(body.data?.project?.lifecycleStatus).toBe("deletion_requested");
    });

    it("3. Repetición idempotente", async () => {
      let callCount = 0;
      const service: WorkspaceProjectManagementService = {
        ...defaultMockService,
        async archiveProject(subId, projId) {
          callCount++;
          return {
            kind: "success",
            project: {
              id: projId,
              name: "Proyecto",
              description: null,
              lifecycleStatus: "archived",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T12:00:00.000Z",
            },
          };
        },
      };

      const handler = createWorkspaceProjectDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          projectService: service,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res1 = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res1.status).toBe(200);

      const res2 = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res2.status).toBe(200);
      expect(callCount).toBe(2);
    });

    it("4. Transición inválida → 409", async () => {
      const service: WorkspaceProjectManagementService = {
        ...defaultMockService,
        async archiveProject() {
          return {
            kind: "invalid_lifecycle_transition",
            currentStatus: "deletion_requested",
            targetAction: "archive",
          };
        },
      };

      const handler = createWorkspaceProjectDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          projectService: service,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(409);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("invalid_lifecycle_transition");
      expect(body.error?.message).toBe("Transición de ciclo de vida no permitida.");
    });

    it("5. Recurso deleted → 404 (no 409)", async () => {
      const service: WorkspaceProjectManagementService = {
        ...defaultMockService,
        async archiveProject() {
          return { kind: "project_not_found" };
        },
        async requestProjectDeletion() {
          return { kind: "project_not_found" };
        },
      };

      const handler = createWorkspaceProjectDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          projectService: service,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const resArchive = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(resArchive.status).toBe(404);
      const bodyArchive = await parseResponseBody(resArchive);
      expect(bodyArchive.ok).toBe(false);
      expect(bodyArchive.error?.code).toBe("project_not_found");

      const resDel = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "request_deletion" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(resDel.status).toBe(404);
      const bodyDel = await parseResponseBody(resDel);
      expect(bodyDel.ok).toBe(false);
      expect(bodyDel.error?.code).toBe("project_not_found");
    });

    it("6. Recurso ajeno → 404", async () => {
      const handler = createWorkspaceProjectDetailHandler(defaultMockDeps);
      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(404);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("project_not_found");
    });

    it("7. Recurso inexistente → 404", async () => {
      const nonExistent = "99999999-9999-4999-8999-999999999999";
      const handler = createWorkspaceProjectDetailHandler(defaultMockDeps);
      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${nonExistent}`,
          "PATCH",
          { action: "request_deletion" }
        ),
        { params: Promise.resolve({ projectId: nonExistent }) }
      );
      expect(res.status).toBe(404);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("project_not_found");
    });

    it("8. Payload mixto → 400", async () => {
      const handler = createWorkspaceProjectDetailHandler(defaultMockDeps);

      const resMixed1 = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "archive", name: "Nombre Mezclado" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(resMixed1.status).toBe(400);
      const body1 = await parseResponseBody(resMixed1);
      expect(body1.ok).toBe(false);
      expect(body1.error?.code).toBe("invalid_input");

      const resMixed2 = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "request_deletion", description: "Desc Mezclada" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(resMixed2.status).toBe(400);
      const body2 = await parseResponseBody(resMixed2);
      expect(body2.ok).toBe(false);
      expect(body2.error?.code).toBe("invalid_input");
    });

    it("9. Acción desconocida → 400", async () => {
      const handler = createWorkspaceProjectDetailHandler(defaultMockDeps);
      for (const badAction of ["restore", "delete", "purge", "unknown_action", ""]) {
        const res = await handler(
          makeJsonRequest(
            `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
            "PATCH",
            { action: badAction }
          ),
          { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
        );
        expect(res.status).toBe(400);
        const body = await parseResponseBody(res);
        expect(body.ok).toBe(false);
        expect(body.error?.code).toBe("invalid_input");
      }
    });

    it("10. Campos prohibidos → 400", async () => {
      const handler = createWorkspaceProjectDetailHandler(defaultMockDeps);
      const forbiddenPayloads = [
        { action: "archive", subjectId: "99999999-9999-4999-8999-999999999999" },
        { action: "archive", lifecycleStatus: "deleted" },
        { action: "archive", id: VALID_PROJECT_A1 },
        { action: "request_deletion", createdAt: "2026-10-30T10:00:00Z" },
        { action: "request_deletion", updatedAt: "2026-10-30T10:00:00Z" },
        { action: "archive", extraProperty: "not_allowed" },
      ];

      for (const payload of forbiddenPayloads) {
        const res = await handler(
          makeJsonRequest(
            `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
            "PATCH",
            payload
          ),
          { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
        );
        expect(res.status).toBe(400);
        const body = await parseResponseBody(res);
        expect(body.ok).toBe(false);
        expect(body.error?.code).toBe("invalid_input");
      }
    });

    it("11. PATCH de metadatos anterior sigue funcionando", async () => {
      let updateCalled = false;
      const service: WorkspaceProjectManagementService = {
        ...defaultMockService,
        async updateProject(subId, projId, input) {
          updateCalled = true;
          return {
            kind: "success",
            project: {
              id: projId,
              name: input.name ?? "Nombre",
              description: input.description ?? null,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T12:00:00.000Z",
            },
          };
        },
      };

      const handler = createWorkspaceProjectDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          projectService: service,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { name: "Nuevo Nombre del Proyecto", description: "Nueva Descripcion" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(200);
      expect(updateCalled).toBe(true);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(true);
      expect(body.data?.project?.name).toBe("Nuevo Nombre del Proyecto");
    });

    it("12. GET anterior permanece operativo", async () => {
      let getCalled = false;
      const service: WorkspaceProjectManagementService = {
        ...defaultMockService,
        async getProject(subId, projId) {
          getCalled = true;
          return {
            kind: "success",
            project: {
              id: projId,
              name: "Proyecto Existente",
              description: null,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          };
        },
      };

      const handler = createWorkspaceProjectDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          projectService: service,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "GET"
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(200);
      expect(getCalled).toBe(true);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(true);
      expect(body.data?.project?.name).toBe("Proyecto Existente");
    });

    it("13. Falta de sesión → 401", async () => {
      const handler = createWorkspaceProjectDetailHandler({
        getSession: async () => null,
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(401);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("authentication_required");
    });

    it("14. Origen rechazado → 403", async () => {
      const handler = createWorkspaceProjectDetailHandler(defaultMockDeps);
      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "archive" },
          { origin: "https://unauthorized-origin.com" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(403);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("origin_not_allowed");
    });

    it("15. Content-Type inválido → 415", async () => {
      const handler = createWorkspaceProjectDetailHandler(defaultMockDeps);

      const resText = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          JSON.stringify({ action: "archive" }),
          { "content-type": "text/plain" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(resText.status).toBe(415);
      const bodyText = await parseResponseBody(resText);
      expect(bodyText.ok).toBe(false);
      expect(bodyText.error?.code).toBe("unsupported_media_type");

      const resMissing = await handler(
        new Request(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          {
            method: "PATCH",
            headers: { origin: "https://www.buholex.com" },
            body: JSON.stringify({ action: "archive" }),
          }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(resMissing.status).toBe(415);
    });

    it("16. Body superior al límite → 413", async () => {
      const handler = createWorkspaceProjectDetailHandler({
        ...defaultMockDeps,
        maxBodyBytes: 128,
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          JSON.stringify({ action: "archive", padding: "x".repeat(300) })
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(413);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("payload_too_large");
    });

    it("17. DELETE no permitido → 405", async () => {
      const handler = createWorkspaceProjectDetailHandler(defaultMockDeps);
      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "DELETE"
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(res.status).toBe(405);
      expect(res.headers.get("Allow")).toBe("GET, PATCH");
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("method_not_allowed");
    });

    it("18. Exportes reales de la ruta de proyectos (GET, PATCH, sin DELETE)", async () => {
      expect(typeof projectRoute.GET).toBe("function");
      expect(typeof projectRoute.PATCH).toBe("function");
      expect("DELETE" in projectRoute).toBe(false);

      const unauthRes = await projectRoute.PATCH(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/projects/${VALID_PROJECT_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ projectId: VALID_PROJECT_A1 }) }
      );
      expect(unauthRes.status).toBe(401);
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

    it.skipIf(!isTestDbConfigured)(
      "ejecuta operaciones físicas completas de gestión de proyectos sobre PostgreSQL 17",
      async () => {
        await withAppliedWorkspaceProjectMigrations(
          async (adminReserved, runnerSql) => {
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
          }
        );
      }
    );

    it.skipIf(!isTestDbConfigured)(
      "ejecuta pruebas físicas P-01 a P-10 y concurrencia de ciclo de vida de proyectos sobre PostgreSQL 17",
      async () => {
        await withAppliedWorkspaceProjectMigrations(
          async (adminReserved, runnerSql) => {
            const physSubA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
            const physSubB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
            await adminReserved`
              INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
              VALUES
                (${physSubA}, 'auth0', 'auth0|user_phys_a'),
                (${physSubB}, 'auth0', 'auth0|user_phys_b')
            `;

            const runnerDb = drizzle(runnerSql, { schema });
            const projectService = new PostgresWorkspaceProjectManagementService({
              db: runnerDb,
            });

            interface ProjectRow {
              readonly id: string;
              readonly lifecycle_status: string;
              readonly archived_at: Date | null;
              readonly deletion_requested_at: Date | null;
              readonly deleted_at: Date | null;
              readonly updated_at: Date;
            }

            interface ConversationRow {
              readonly id: string;
              readonly lifecycle_status: string;
              readonly archived_at: Date | null;
              readonly deletion_requested_at: Date | null;
              readonly deleted_at: Date | null;
              readonly updated_at: Date;
            }

            // P-01: active -> archived
            const p01Create = await projectService.createProject(physSubA, {
              name: "P01 Active to Archived",
            });
            expect(p01Create.kind).toBe("success");
            const p01Id = p01Create.project.id;

            const p01ArchiveRes = await projectService.archiveProject(physSubA, p01Id);
            expect(p01ArchiveRes.kind).toBe("success");
            if (p01ArchiveRes.kind !== "success") throw new Error("Expected P-01 archive to succeed");
            expect(p01ArchiveRes.project.lifecycleStatus).toBe("archived");

            const [p01Row] = await adminReserved<readonly ProjectRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.projects WHERE id = ${p01Id}
            `;
            expect(p01Row?.lifecycle_status).toBe("archived");
            expect(p01Row?.archived_at).not.toBeNull();
            expect(p01Row?.deletion_requested_at).toBeNull();
            expect(p01Row?.deleted_at).toBeNull();

            // P-02: active -> deletion_requested
            const p02Create = await projectService.createProject(physSubA, {
              name: "P02 Active to Deletion Requested",
            });
            expect(p02Create.kind).toBe("success");
            const p02Id = p02Create.project.id;

            const p02DelRes = await projectService.requestProjectDeletion(physSubA, p02Id);
            expect(p02DelRes.kind).toBe("success");
            if (p02DelRes.kind !== "success") throw new Error("Expected P-02 request deletion to succeed");
            expect(p02DelRes.project.lifecycleStatus).toBe("deletion_requested");

            const [p02Row] = await adminReserved<readonly ProjectRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.projects WHERE id = ${p02Id}
            `;
            expect(p02Row?.lifecycle_status).toBe("deletion_requested");
            expect(p02Row?.deletion_requested_at).not.toBeNull();
            expect(p02Row?.archived_at).toBeNull();
            expect(p02Row?.deleted_at).toBeNull();

            // P-03: archived -> deletion_requested (preserves archived_at)
            const p03Create = await projectService.createProject(physSubA, {
              name: "P03 Archived to Deletion Requested",
            });
            expect(p03Create.kind).toBe("success");
            const p03Id = p03Create.project.id;

            await projectService.archiveProject(physSubA, p03Id);
            const [p03RowArchived] = await adminReserved<readonly ProjectRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.projects WHERE id = ${p03Id}
            `;
            expect(p03RowArchived?.archived_at).not.toBeNull();
            const originalArchivedAt = p03RowArchived?.archived_at?.toISOString();

            const p03DelRes = await projectService.requestProjectDeletion(physSubA, p03Id);
            expect(p03DelRes.kind).toBe("success");
            if (p03DelRes.kind !== "success") throw new Error("Expected P-03 request deletion to succeed");
            expect(p03DelRes.project.lifecycleStatus).toBe("deletion_requested");

            const [p03RowAfter] = await adminReserved<readonly ProjectRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.projects WHERE id = ${p03Id}
            `;
            expect(p03RowAfter?.lifecycle_status).toBe("deletion_requested");
            expect(p03RowAfter?.archived_at?.toISOString()).toBe(originalArchivedAt);
            expect(p03RowAfter?.deletion_requested_at).not.toBeNull();

            // P-04: archived -> archive, idempotencia estricta
            const [p04RowBefore] = await adminReserved<readonly ProjectRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.projects WHERE id = ${p01Id}
            `;
            const p04ArchivedAtBefore = p04RowBefore?.archived_at?.toISOString();
            const p04UpdatedAtBefore = p04RowBefore?.updated_at?.toISOString();

            const p04IdempotentRes = await projectService.archiveProject(physSubA, p01Id);
            expect(p04IdempotentRes.kind).toBe("success");
            if (p04IdempotentRes.kind !== "success") throw new Error("Expected P-04 to succeed");
            expect(p04IdempotentRes.project.lifecycleStatus).toBe("archived");

            const [p04RowAfter] = await adminReserved<readonly ProjectRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.projects WHERE id = ${p01Id}
            `;
            expect(p04RowAfter?.archived_at?.toISOString()).toBe(p04ArchivedAtBefore);
            expect(p04RowAfter?.updated_at?.toISOString()).toBe(p04UpdatedAtBefore);

            // P-05: deletion_requested -> request_deletion, idempotencia estricta
            const [p05RowBefore] = await adminReserved<readonly ProjectRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.projects WHERE id = ${p02Id}
            `;
            const p05DelAtBefore = p05RowBefore?.deletion_requested_at?.toISOString();
            const p05UpdatedAtBefore = p05RowBefore?.updated_at?.toISOString();

            const p05IdempotentRes = await projectService.requestProjectDeletion(physSubA, p02Id);
            expect(p05IdempotentRes.kind).toBe("success");
            if (p05IdempotentRes.kind !== "success") throw new Error("Expected P-05 to succeed");
            expect(p05IdempotentRes.project.lifecycleStatus).toBe("deletion_requested");

            const [p05RowAfter] = await adminReserved<readonly ProjectRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.projects WHERE id = ${p02Id}
            `;
            expect(p05RowAfter?.deletion_requested_at?.toISOString()).toBe(p05DelAtBefore);
            expect(p05RowAfter?.updated_at?.toISOString()).toBe(p05UpdatedAtBefore);

            // P-06: deletion_requested -> archive, rechazo sin UPDATE
            const p06Res = await projectService.archiveProject(physSubA, p02Id);
            expect(p06Res.kind).toBe("invalid_lifecycle_transition");

            const [p06RowAfter] = await adminReserved<readonly ProjectRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.projects WHERE id = ${p02Id}
            `;
            expect(p06RowAfter?.lifecycle_status).toBe("deletion_requested");
            expect(p06RowAfter?.updated_at?.toISOString()).toBe(p05UpdatedAtBefore);

            // P-07: deleted -> acción, respuesta not_found
            const p07Create = await projectService.createProject(physSubA, {
              name: "P07 Deleted Project",
            });
            expect(p07Create.kind).toBe("success");
            const p07Id = p07Create.project.id;

            await adminReserved`
              UPDATE workspace_private.projects
              SET lifecycle_status = 'deleted', deleted_at = now()
              WHERE id = ${p07Id}
            `;

            const p07ArchiveRes = await projectService.archiveProject(physSubA, p07Id);
            expect(p07ArchiveRes.kind).toBe("project_not_found");

            const p07DelRes = await projectService.requestProjectDeletion(physSubA, p07Id);
            expect(p07DelRes.kind).toBe("project_not_found");

            // P-08: sujeto ajeno -> acción, respuesta indistinguible de recurso inexistente
            const p08AlienArchive = await projectService.archiveProject(physSubB, p01Id);
            expect(p08AlienArchive.kind).toBe("project_not_found");

            const p08AlienDel = await projectService.requestProjectDeletion(physSubB, p01Id);
            expect(p08AlienDel.kind).toBe("project_not_found");

            const nonExistentId = "99999999-9999-4999-8999-999999999999";
            const p08NonExistentArchive = await projectService.archiveProject(physSubA, nonExistentId);
            expect(p08NonExistentArchive.kind).toBe("project_not_found");

            // P-09: comprobar constraints DDL 0054 con consultas reales
            const activeProjectsCount = await adminReserved<readonly { count: string }[]>`
              SELECT count(*)::text as count FROM workspace_private.projects
              WHERE lifecycle_status = 'active'
                AND (archived_at IS NOT NULL OR deletion_requested_at IS NOT NULL OR deleted_at IS NOT NULL)
            `;
            expect(Number(activeProjectsCount[0]?.count)).toBe(0);

            const archivedViolationCount = await adminReserved<readonly { count: string }[]>`
              SELECT count(*)::text as count FROM workspace_private.projects
              WHERE lifecycle_status = 'archived'
                AND (deletion_requested_at IS NOT NULL OR deleted_at IS NOT NULL)
            `;
            expect(Number(archivedViolationCount[0]?.count)).toBe(0);

            const delReqViolationCount = await adminReserved<readonly { count: string }[]>`
              SELECT count(*)::text as count FROM workspace_private.projects
              WHERE lifecycle_status = 'deletion_requested'
                AND (deletion_requested_at IS NULL OR deleted_at IS NOT NULL)
            `;
            expect(Number(delReqViolationCount[0]?.count)).toBe(0);

            // P-10: comprobar físicamente que las conversaciones hijas no reciben actualizaciones en cascada
            const p10Create = await projectService.createProject(physSubA, {
              name: "P10 Parent Project",
            });
            expect(p10Create.kind).toBe("success");
            const p10Id = p10Create.project.id;

            const convChild1Id = "33333333-3333-4333-8333-333333333331";
            const convChild2Id = "33333333-3333-4333-8333-333333333332";

            await adminReserved`
              INSERT INTO workspace_private.conversations (
                id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status, created_at, updated_at
              ) VALUES
                (${convChild1Id}, ${physSubA}, 'project', ${p10Id}, 0, 'active', now(), now()),
                (${convChild2Id}, ${physSubA}, 'project', ${p10Id}, 0, 'archived', now(), now())
            `;

            const [child1Before] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${convChild1Id}
            `;
            const [child2Before] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${convChild2Id}
            `;

            // Mutar proyecto padre
            await projectService.archiveProject(physSubA, p10Id);
            await projectService.requestProjectDeletion(physSubA, p10Id);

            const [child1After] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${convChild1Id}
            `;
            const [child2After] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${convChild2Id}
            `;

            expect(child1After?.lifecycle_status).toBe("active");
            expect(child1After?.updated_at?.toISOString()).toBe(child1Before?.updated_at?.toISOString());
            expect(child2After?.lifecycle_status).toBe("archived");
            expect(child2After?.updated_at?.toISOString()).toBe(child2Before?.updated_at?.toISOString());

            // CONCURRENCIA REAL DE PROYECTOS:
            // 1. Dos solicitudes de archive sobre el mismo recurso
            const pConc1 = await projectService.createProject(physSubA, {
              name: "Concurrency Test 1",
            });
            expect(pConc1.kind).toBe("success");
            const pConc1Id = pConc1.project.id;

            const [c1Res1, c1Res2] = await Promise.all([
              projectService.archiveProject(physSubA, pConc1Id),
              projectService.archiveProject(physSubA, pConc1Id),
            ]);
            expect(c1Res1.kind).toBe("success");
            expect(c1Res2.kind).toBe("success");

            const [pConc1Final] = await adminReserved<readonly ProjectRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.projects WHERE id = ${pConc1Id}
            `;
            expect(pConc1Final?.lifecycle_status).toBe("archived");

            // 2. Archive concurrente con request_deletion
            const pConc2 = await projectService.createProject(physSubA, {
              name: "Concurrency Test 2",
            });
            expect(pConc2.kind).toBe("success");
            const pConc2Id = pConc2.project.id;

            const [c2ResArchive, c2ResDel] = await Promise.all([
              projectService.archiveProject(physSubA, pConc2Id),
              projectService.requestProjectDeletion(physSubA, pConc2Id),
            ]);

            expect(c2ResDel.kind).toBe("success");
            if (c2ResArchive.kind !== "success") {
              expect(c2ResArchive.kind).toBe("invalid_lifecycle_transition");
            }

            const [pConc2Final] = await adminReserved<readonly ProjectRow[]>`
              SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.projects WHERE id = ${pConc2Id}
            `;
            expect(pConc2Final?.lifecycle_status).toBe("deletion_requested");
          }
        );
      }
    );
  });
});
