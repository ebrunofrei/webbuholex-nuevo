import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  fetchHermesProjects,
  createHermesProject,
  fetchHermesProject,
  updateHermesProject,
  archiveHermesProject,
  requestHermesProjectDeletion,
  fetchHermesConversations,
  createHermesConversation,
  fetchHermesConversation,
  archiveHermesConversation,
  requestHermesConversationDeletion,
  fetchHermesMessages,
  sendHermesConversationMessage,
} from "../lib/workspace/hermes-client";
import type { UpdateHermesProjectInput } from "../lib/workspace/hermes-client-types";

const VALID_PROJECT_UUID = "11111111-1111-4111-8111-111111111111";
const VALID_CONVERSATION_UUID = "22222222-2222-4222-8222-222222222222";
const NON_EXISTENT_PROJECT_UUID = "99999999-9999-4999-8999-999999999999";
const NON_EXISTENT_CONV_UUID = "88888888-8888-4888-8888-888888888888";

function createJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Hermes Workspace Client", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe("fetchHermesProjects", () => {
    it("fetches projects with default parameters", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                name: "Proyecto 1",
                description: "Desc",
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00Z",
                updatedAt: "2026-10-30T10:00:00Z",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );
      global.fetch = mockFetch;

      const result = await fetchHermesProjects();

      expect(mockFetch).toHaveBeenCalledWith("/api/workspace/projects", {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.items).toHaveLength(1);
        expect(result.data.items[0]?.name).toBe("Proyecto 1");
      }
    });

    it("appends limit and cursor to query string", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
      global.fetch = mockFetch;

      await fetchHermesProjects({ limit: 10, cursor: "curs123" });

      expect(mockFetch).toHaveBeenCalledWith(
        "/api/workspace/projects?limit=10&cursor=curs123",
        expect.anything()
      );
    });

    it("handles error responses safely", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: { code: "authentication_required", message: "Sesión requerida" },
          },
          401
        )
      );
      global.fetch = mockFetch;

      const result = await fetchHermesProjects();

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("authentication_required");
      }
    });
  });

  describe("createHermesProject", () => {
    it("posts new project data without subjectId", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: true,
            data: {
              project: {
                id: "p-new",
                name: "Nuevo Caso",
                description: "Observaciones",
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00Z",
                updatedAt: "2026-10-30T10:00:00Z",
              },
            },
          },
          201
        )
      );
      global.fetch = mockFetch;

      const result = await createHermesProject({
        name: "Nuevo Caso",
        description: "Observaciones",
      });

      expect(mockFetch).toHaveBeenCalledWith("/api/workspace/projects", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ name: "Nuevo Caso", description: "Observaciones" }),
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.project.name).toBe("Nuevo Caso");
      }
    });
  });

  describe("fetchHermesConversations and createHermesConversation", () => {
    it("queries conversations by projectId", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
      global.fetch = mockFetch;

      await fetchHermesConversations("proj-uuid-1", { limit: 15 });

      expect(mockFetch).toHaveBeenCalledWith(
        "/api/workspace/conversations?projectId=proj-uuid-1&limit=15",
        expect.anything()
      );
    });

    it("queries conversations with general scope", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
      global.fetch = mockFetch;

      await fetchHermesConversations({ scopeKind: "general" }, { limit: 20 });

      expect(mockFetch).toHaveBeenCalledWith(
        "/api/workspace/conversations?scopeKind=general&limit=20",
        expect.anything()
      );
    });

    it("creates conversation with projectId payload", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: true,
            data: {
              conversation: {
                id: "conv-1",
                projectId: "proj-1",
                scopeKind: "project",
                lastTurnSequence: 0,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00Z",
                updatedAt: "2026-10-30T10:00:00Z",
              },
            },
          },
          201
        )
      );
      global.fetch = mockFetch;

      const result = await createHermesConversation("proj-1");

      expect(mockFetch).toHaveBeenCalledWith("/api/workspace/conversations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ projectId: "proj-1" }),
      });
      expect(result.ok).toBe(true);
    });

    it("creates general conversation with scopeKind payload", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: true,
            data: {
              conversation: {
                id: "conv-gen-1",
                projectId: null,
                scopeKind: "general",
                lastTurnSequence: 0,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00Z",
                updatedAt: "2026-10-30T10:00:00Z",
              },
            },
          },
          201
        )
      );
      global.fetch = mockFetch;

      const result = await createHermesConversation({ scopeKind: "general" });

      expect(mockFetch).toHaveBeenCalledWith("/api/workspace/conversations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ scopeKind: "general" }),
      });
      expect(result.ok).toBe(true);
    });
  });

  describe("fetchHermesMessages", () => {
    it("fetches messages with direction and cursor", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
      global.fetch = mockFetch;

      await fetchHermesMessages("conv-123", {
        limit: 30,
        cursor: 5,
        direction: "desc",
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "/api/workspace/conversations/conv-123/messages?limit=30&cursor=5&direction=desc",
        expect.anything()
      );
    });
  });

  describe("sendHermesConversationMessage", () => {
    it("sends message with Idempotency-Key header and payload", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            conversationId: "conv-1",
            userMessageId: "msg-u-1",
            assistantMessageId: "msg-a-1",
            userTurnSequence: 1,
            assistantTurnSequence: 2,
            response: {
              assistantText: "Respuesta de Hermes.",
              citations: [],
            },
            isReplay: false,
            completedAt: "2026-10-30T10:00:00Z",
          },
        })
      );
      global.fetch = mockFetch;

      const result = await sendHermesConversationMessage({
        conversationId: "conv-1",
        messageText: "¿Cuál es el plazo prescriptorio?",
        idempotencyKey: "idem-abc-123",
      });

      expect(mockFetch).toHaveBeenCalledWith("/api/workspace/conversation", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "Idempotency-Key": "idem-abc-123",
        },
        cache: "no-store",
        body: JSON.stringify({
          conversationId: "conv-1",
          messageText: "¿Cuál es el plazo prescriptorio?",
          idempotencyKey: "idem-abc-123",
        }),
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.isReplay).toBe(false);
        expect(result.data.response.assistantText).toBe("Respuesta de Hermes.");
      }
    });

    it("parses 504 provider_outcome_unknown safely", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "provider_outcome_unknown",
              message: "El proveedor no respondió a tiempo.",
            },
          },
          504
        )
      );
      global.fetch = mockFetch;

      const result = await sendHermesConversationMessage({
        conversationId: "conv-1",
        messageText: "Test timeout",
        idempotencyKey: "idem-timeout",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("provider_outcome_unknown");
        expect(result.error.message).toContain("El proveedor no respondió");
      }
    });

    it("fails closed on network failure", async () => {
      const mockFetch = vi.fn().mockRejectedValue(new Error("Network drop"));
      global.fetch = mockFetch;

      const result = await sendHermesConversationMessage({
        conversationId: "conv-1",
        messageText: "Test",
        idempotencyKey: "idem-err",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("network_error");
      }
    });
  });

  describe("fetchHermesProject", () => {
    it("fetches project detail by id with correct URL, method, and headers", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: VALID_PROJECT_UUID,
              name: "Expediente Casación",
              description: "Recurso extraordinario",
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      const result = await fetchHermesProject(VALID_PROJECT_UUID);

      expect(mockFetch).toHaveBeenCalledWith(
        `/api/workspace/projects/${VALID_PROJECT_UUID}`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
        }
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.project.id).toBe(VALID_PROJECT_UUID);
        expect(result.data.project.name).toBe("Expediente Casación");
        expect(result.data.project.lifecycleStatus).toBe("active");
      }
    });

    it("handles 404 project_not_found propagation", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "project_not_found",
              message: "El proyecto especificado no existe o no se encuentra autorizado.",
            },
          },
          404
        )
      );
      global.fetch = mockFetch;

      const result = await fetchHermesProject(NON_EXISTENT_PROJECT_UUID);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("project_not_found");
        expect(result.error.message).toContain("no existe o no se encuentra autorizado");
      }
    });

    it("handles 401 authentication_required propagation", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "authentication_required",
              message: "Su sesión ha expirado o requiere autenticación previa.",
            },
          },
          401
        )
      );
      global.fetch = mockFetch;

      const result = await fetchHermesProject(VALID_PROJECT_UUID);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("authentication_required");
      }
    });

    it("handles network error gracefully", async () => {
      global.fetch = vi.fn().mockRejectedValue(new Error("Network offline"));

      const result = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("network_error");
      }
    });

    it("handles malformed JSON response safely", async () => {
      global.fetch = vi.fn().mockResolvedValue(new Response("<html>Internal Server Error</html>", { status: 500 }));

      const result = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("http_500");
      }
    });
  });

  describe("updateHermesProject", () => {
    it("updates project metadata with correct URL, method, headers, and exact payload", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: VALID_PROJECT_UUID,
              name: "Nombre Modificado",
              description: "Nueva descripcion",
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-11-05T12:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      const result = await updateHermesProject(VALID_PROJECT_UUID, {
        name: "  Nombre Modificado  ",
        description: "  Nueva descripcion  ",
      });

      expect(mockFetch).toHaveBeenCalledWith(`/api/workspace/projects/${VALID_PROJECT_UUID}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          name: "Nombre Modificado",
          description: "Nueva descripcion",
        }),
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.project.name).toBe("Nombre Modificado");
        expect(result.data.project.description).toBe("Nueva descripcion");
      }
    });

    it("never includes forbidden server keys (subjectId, id, createdAt, updatedAt, lifecycleStatus)", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: VALID_PROJECT_UUID,
              name: "Clean Update",
              description: null,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-11-05T12:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      await updateHermesProject(VALID_PROJECT_UUID, {
        name: "Clean Update",
        description: null,
      });

      const firstCall = mockFetch.mock.calls[0];
      expect(firstCall).toBeDefined();
      const callOptions = firstCall?.[1];
      const rawBody =
        typeof callOptions === "object" && callOptions !== null && "body" in callOptions
          ? String(callOptions.body)
          : "{}";
      const calledBody = JSON.parse(rawBody);
      expect(calledBody).not.toHaveProperty("subjectId");
      expect(calledBody).not.toHaveProperty("id");
      expect(calledBody).not.toHaveProperty("createdAt");
      expect(calledBody).not.toHaveProperty("updatedAt");
      expect(calledBody).not.toHaveProperty("lifecycleStatus");
      expect(calledBody).toEqual({ name: "Clean Update", description: null });
    });

    it("propagates 404 project_not_found error when attempting to update an inactive or non-existent project (K3)", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "project_not_found",
              message: "El proyecto especificado no existe o no se encuentra autorizado.",
            },
          },
          404
        )
      );
      global.fetch = mockFetch;

      const result = await updateHermesProject(NON_EXISTENT_PROJECT_UUID, { name: "Update" });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("project_not_found");
        expect(result.error.message).toContain("El proyecto especificado no existe o no se encuentra autorizado.");
      }
    });

    it("propagates 400 invalid_input error from server", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "invalid_input",
              message: "Debe proporcionar al menos un campo para actualizar.",
            },
          },
          400
        )
      );
      global.fetch = mockFetch;

      const result = await updateHermesProject(VALID_PROJECT_UUID, {});

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_input");
      }
    });
  });

  describe("archiveHermesProject", () => {
    it("archives project with correct URL, method, headers, and payload { action: 'archive' }", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: VALID_PROJECT_UUID,
              name: "Proyecto a Archivar",
              description: null,
              lifecycleStatus: "archived",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-11-05T12:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      const result = await archiveHermesProject(VALID_PROJECT_UUID);

      expect(mockFetch).toHaveBeenCalledWith(`/api/workspace/projects/${VALID_PROJECT_UUID}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ action: "archive" }),
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.project.lifecycleStatus).toBe("archived");
      }
    });

    it("is observable as idempotent when archiving an already archived project", async () => {
      const mockFetch = vi.fn().mockImplementation(() =>
        Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              project: {
                id: VALID_PROJECT_UUID,
                name: "Proyecto",
                description: null,
                lifecycleStatus: "archived",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-11-05T12:00:00.000Z",
              },
            },
          })
        )
      );
      global.fetch = mockFetch;

      const firstCall = await archiveHermesProject(VALID_PROJECT_UUID);
      const secondCall = await archiveHermesProject(VALID_PROJECT_UUID);

      expect(firstCall.ok).toBe(true);
      expect(secondCall.ok).toBe(true);
      if (firstCall.ok && secondCall.ok) {
        expect(firstCall.data.project.lifecycleStatus).toBe("archived");
        expect(secondCall.data.project.lifecycleStatus).toBe("archived");
      }
    });

    it("propagates 409 invalid_lifecycle_transition error when transitioning from deletion_requested to archived", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "invalid_lifecycle_transition",
              message: "Transición de ciclo de vida no permitida.",
            },
          },
          409
        )
      );
      global.fetch = mockFetch;

      const result = await archiveHermesProject(VALID_PROJECT_UUID);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_lifecycle_transition");
      }
    });

    it("propagates 404 project_not_found error", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "project_not_found",
              message: "El proyecto especificado no existe o no se encuentra autorizado.",
            },
          },
          404
        )
      );
      global.fetch = mockFetch;

      const result = await archiveHermesProject(NON_EXISTENT_PROJECT_UUID);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("project_not_found");
      }
    });
  });

  describe("requestHermesProjectDeletion", () => {
    it("requests project deletion with correct URL, method, headers, and payload { action: 'request_deletion' }", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: VALID_PROJECT_UUID,
              name: "Proyecto a Eliminar",
              description: null,
              lifecycleStatus: "deletion_requested",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-11-05T12:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      const result = await requestHermesProjectDeletion(VALID_PROJECT_UUID);

      expect(mockFetch).toHaveBeenCalledWith(`/api/workspace/projects/${VALID_PROJECT_UUID}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ action: "request_deletion" }),
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.project.lifecycleStatus).toBe("deletion_requested");
      }
    });

    it("is observable as idempotent when requesting deletion of an already deletion_requested project", async () => {
      const mockFetch = vi.fn().mockImplementation(() =>
        Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              project: {
                id: VALID_PROJECT_UUID,
                name: "Proyecto",
                description: null,
                lifecycleStatus: "deletion_requested",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-11-05T12:00:00.000Z",
              },
            },
          })
        )
      );
      global.fetch = mockFetch;

      const firstCall = await requestHermesProjectDeletion(VALID_PROJECT_UUID);
      const secondCall = await requestHermesProjectDeletion(VALID_PROJECT_UUID);

      expect(firstCall.ok).toBe(true);
      expect(secondCall.ok).toBe(true);
      if (firstCall.ok && secondCall.ok) {
        expect(firstCall.data.project.lifecycleStatus).toBe("deletion_requested");
        expect(secondCall.data.project.lifecycleStatus).toBe("deletion_requested");
      }
    });

    it("propagates 404 project_not_found error", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "project_not_found",
              message: "El proyecto especificado no existe o no se encuentra autorizado.",
            },
          },
          404
        )
      );
      global.fetch = mockFetch;

      const result = await requestHermesProjectDeletion(NON_EXISTENT_PROJECT_UUID);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("project_not_found");
      }
    });
  });

  describe("fetchHermesConversation", () => {
    it("fetches conversation detail by id with correct URL, method, and headers", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            conversation: {
              id: VALID_CONVERSATION_UUID,
              scopeKind: "project",
              projectId: VALID_PROJECT_UUID,
              lastTurnSequence: 4,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      const result = await fetchHermesConversation(VALID_CONVERSATION_UUID);

      expect(mockFetch).toHaveBeenCalledWith(
        `/api/workspace/conversations/${VALID_CONVERSATION_UUID}`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
        }
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.conversation.id).toBe(VALID_CONVERSATION_UUID);
        expect(result.data.conversation.scopeKind).toBe("project");
        expect(result.data.conversation.lastTurnSequence).toBe(4);
        expect(result.data.conversation.lifecycleStatus).toBe("active");
      }
    });

    it("handles 404 conversation_not_found propagation (including when parent project is inactive)", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "conversation_not_found",
              message: "La conversación solicitada no existe o no se encuentra autorizada.",
            },
          },
          404
        )
      );
      global.fetch = mockFetch;

      const result = await fetchHermesConversation(NON_EXISTENT_CONV_UUID);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("conversation_not_found");
        expect(result.error.message).toContain("no existe o no se encuentra autorizada");
      }
    });

    it("handles 401 authentication_required propagation", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "authentication_required",
              message: "Su sesión ha expirado o requiere autenticación previa.",
            },
          },
          401
        )
      );
      global.fetch = mockFetch;

      const result = await fetchHermesConversation(VALID_CONVERSATION_UUID);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("authentication_required");
      }
    });

    it("handles network error gracefully", async () => {
      global.fetch = vi.fn().mockRejectedValue(new Error("Connection reset"));

      const result = await fetchHermesConversation(VALID_CONVERSATION_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("network_error");
      }
    });
  });

  describe("archiveHermesConversation", () => {
    it("archives conversation with correct URL, method, headers, and payload { action: 'archive' }", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            conversation: {
              id: VALID_CONVERSATION_UUID,
              scopeKind: "general",
              projectId: null,
              lastTurnSequence: 2,
              lifecycleStatus: "archived",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-11-05T12:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      const result = await archiveHermesConversation(VALID_CONVERSATION_UUID);

      expect(mockFetch).toHaveBeenCalledWith(`/api/workspace/conversations/${VALID_CONVERSATION_UUID}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ action: "archive" }),
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.conversation.lifecycleStatus).toBe("archived");
      }
    });

    it("is observable as idempotent when archiving an already archived conversation", async () => {
      const mockFetch = vi.fn().mockImplementation(() =>
        Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: VALID_CONVERSATION_UUID,
                scopeKind: "general",
                projectId: null,
                lastTurnSequence: 2,
                lifecycleStatus: "archived",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-11-05T12:00:00.000Z",
              },
            },
          })
        )
      );
      global.fetch = mockFetch;

      const firstCall = await archiveHermesConversation(VALID_CONVERSATION_UUID);
      const secondCall = await archiveHermesConversation(VALID_CONVERSATION_UUID);

      expect(firstCall.ok).toBe(true);
      expect(secondCall.ok).toBe(true);
      if (firstCall.ok && secondCall.ok) {
        expect(firstCall.data.conversation.lifecycleStatus).toBe("archived");
        expect(secondCall.data.conversation.lifecycleStatus).toBe("archived");
      }
    });

    it("propagates 409 invalid_lifecycle_transition error when transitioning from deletion_requested to archived", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "invalid_lifecycle_transition",
              message: "Transición de ciclo de vida no permitida.",
            },
          },
          409
        )
      );
      global.fetch = mockFetch;

      const result = await archiveHermesConversation(VALID_CONVERSATION_UUID);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_lifecycle_transition");
      }
    });

    it("propagates 404 conversation_not_found error", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "conversation_not_found",
              message: "La conversación solicitada no existe o no se encuentra autorizada.",
            },
          },
          404
        )
      );
      global.fetch = mockFetch;

      const result = await archiveHermesConversation(NON_EXISTENT_CONV_UUID);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("conversation_not_found");
      }
    });
  });

  describe("requestHermesConversationDeletion", () => {
    it("requests conversation deletion with correct URL, method, headers, and payload { action: 'request_deletion' }", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            conversation: {
              id: VALID_CONVERSATION_UUID,
              scopeKind: "general",
              projectId: null,
              lastTurnSequence: 2,
              lifecycleStatus: "deletion_requested",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-11-05T12:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      const result = await requestHermesConversationDeletion(VALID_CONVERSATION_UUID);

      expect(mockFetch).toHaveBeenCalledWith(`/api/workspace/conversations/${VALID_CONVERSATION_UUID}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ action: "request_deletion" }),
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.conversation.lifecycleStatus).toBe("deletion_requested");
      }
    });

    it("is observable as idempotent when requesting deletion of an already deletion_requested conversation", async () => {
      const mockFetch = vi.fn().mockImplementation(() =>
        Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: VALID_CONVERSATION_UUID,
                scopeKind: "general",
                projectId: null,
                lastTurnSequence: 2,
                lifecycleStatus: "deletion_requested",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-11-05T12:00:00.000Z",
              },
            },
          })
        )
      );
      global.fetch = mockFetch;

      const firstCall = await requestHermesConversationDeletion(VALID_CONVERSATION_UUID);
      const secondCall = await requestHermesConversationDeletion(VALID_CONVERSATION_UUID);

      expect(firstCall.ok).toBe(true);
      expect(secondCall.ok).toBe(true);
      if (firstCall.ok && secondCall.ok) {
        expect(firstCall.data.conversation.lifecycleStatus).toBe("deletion_requested");
        expect(secondCall.data.conversation.lifecycleStatus).toBe("deletion_requested");
      }
    });

    it("propagates 404 conversation_not_found error", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse(
          {
            ok: false,
            error: {
              code: "conversation_not_found",
              message: "La conversación solicitada no existe o no se encuentra autorizada.",
            },
          },
          404
        )
      );
      global.fetch = mockFetch;

      const result = await requestHermesConversationDeletion(NON_EXISTENT_CONV_UUID);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("conversation_not_found");
      }
    });
  });

  describe("K1 — Strict Runtime Validation of Success Responses", () => {
    it("1. rejects HTTP 200 with data: null", async () => {
      global.fetch = vi.fn().mockResolvedValue(createJsonResponse({ ok: true, data: null }));

      const resultProject = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(resultProject.ok).toBe(false);
      if (!resultProject.ok) {
        expect(resultProject.error.code).toBe("invalid_response_format");
      }

      const resultConv = await fetchHermesConversation(VALID_CONVERSATION_UUID);
      expect(resultConv.ok).toBe(false);
      if (!resultConv.ok) {
        expect(resultConv.error.code).toBe("invalid_response_format");
      }
    });

    it("2. rejects HTTP 200 without data property", async () => {
      global.fetch = vi.fn().mockResolvedValue(createJsonResponse({ ok: true }));

      const result = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_response_format");
      }
    });

    it("3. rejects HTTP 200 when project property is absent in project endpoints", async () => {
      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({ ok: true, data: { somethingElse: {} } })
      );

      const result = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_response_format");
      }
    });

    it("4. rejects HTTP 200 when conversation property is absent in conversation endpoints", async () => {
      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({ ok: true, data: { somethingElse: {} } })
      );

      const result = await fetchHermesConversation(VALID_CONVERSATION_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_response_format");
      }
    });

    it("5. rejects HTTP 200 with empty project object {}", async () => {
      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({ ok: true, data: { project: {} } })
      );

      const result = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_response_format");
      }
    });

    it("6. rejects HTTP 200 with empty conversation object {}", async () => {
      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({ ok: true, data: { conversation: {} } })
      );

      const result = await fetchHermesConversation(VALID_CONVERSATION_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_response_format");
      }
    });

    it("7. rejects HTTP 200 when resource type is swapped (project endpoint returns conversation, conversation endpoint returns project)", async () => {
      const validConvDto = {
        id: VALID_CONVERSATION_UUID,
        scopeKind: "general",
        projectId: null,
        lastTurnSequence: 0,
        lifecycleStatus: "active",
        createdAt: "2026-10-30T10:00:00.000Z",
        updatedAt: "2026-10-30T10:00:00.000Z",
      };

      const validProjDto = {
        id: VALID_PROJECT_UUID,
        name: "Proyecto",
        description: null,
        lifecycleStatus: "active",
        createdAt: "2026-10-30T10:00:00.000Z",
        updatedAt: "2026-10-30T10:00:00.000Z",
      };

      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({ ok: true, data: { conversation: validConvDto } })
      );
      const projResult = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(projResult.ok).toBe(false);
      if (!projResult.ok) {
        expect(projResult.error.code).toBe("invalid_response_format");
      }

      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({ ok: true, data: { project: validProjDto } })
      );
      const convResult = await fetchHermesConversation(VALID_CONVERSATION_UUID);
      expect(convResult.ok).toBe(false);
      if (!convResult.ok) {
        expect(convResult.error.code).toBe("invalid_response_format");
      }
    });

    it("8. rejects HTTP 200 with invalid lifecycleStatus", async () => {
      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: VALID_PROJECT_UUID,
              name: "P1",
              description: null,
              lifecycleStatus: "invented_status",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          },
        })
      );

      const result = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_response_format");
      }
    });

    it("9. rejects HTTP 200 with incompatible scopeKind and projectId combinations", async () => {
      // 9a: scopeKind general with non-null projectId
      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            conversation: {
              id: VALID_CONVERSATION_UUID,
              scopeKind: "general",
              projectId: VALID_PROJECT_UUID, // Invariant violation!
              lastTurnSequence: 0,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          },
        })
      );
      const resGeneral = await fetchHermesConversation(VALID_CONVERSATION_UUID);
      expect(resGeneral.ok).toBe(false);
      if (!resGeneral.ok) {
        expect(resGeneral.error.code).toBe("invalid_response_format");
      }

      // 9b: scopeKind project with null projectId
      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            conversation: {
              id: VALID_CONVERSATION_UUID,
              scopeKind: "project",
              projectId: null, // Invariant violation!
              lastTurnSequence: 0,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          },
        })
      );
      const resProject = await fetchHermesConversation(VALID_CONVERSATION_UUID);
      expect(resProject.ok).toBe(false);
      if (!resProject.ok) {
        expect(resProject.error.code).toBe("invalid_response_format");
      }

      // 9c: unknown scopeKind
      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            conversation: {
              id: VALID_CONVERSATION_UUID,
              scopeKind: "unsupported",
              projectId: null,
              lastTurnSequence: 0,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          },
        })
      );
      const resUnknown = await fetchHermesConversation(VALID_CONVERSATION_UUID);
      expect(resUnknown.ok).toBe(false);
      if (!resUnknown.ok) {
        expect(resUnknown.error.code).toBe("invalid_response_format");
      }
    });

    it("10. rejects HTTP 200 with invalid types in mandatory fields", async () => {
      // Non-UUID project id
      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: "non-uuid-string",
              name: "P1",
              description: null,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          },
        })
      );
      const resBadId = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(resBadId.ok).toBe(false);
      if (!resBadId.ok) {
        expect(resBadId.error.code).toBe("invalid_response_format");
      }

      // Empty project name
      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: VALID_PROJECT_UUID,
              name: "",
              description: null,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          },
        })
      );
      const resEmptyName = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(resEmptyName.ok).toBe(false);
      if (!resEmptyName.ok) {
        expect(resEmptyName.error.code).toBe("invalid_response_format");
      }

      // Negative lastTurnSequence in conversation
      global.fetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            conversation: {
              id: VALID_CONVERSATION_UUID,
              scopeKind: "general",
              projectId: null,
              lastTurnSequence: -1,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          },
        })
      );
      const resNegSeq = await fetchHermesConversation(VALID_CONVERSATION_UUID);
      expect(resNegSeq.ok).toBe(false);
      if (!resNegSeq.ok) {
        expect(resNegSeq.error.code).toBe("invalid_response_format");
      }
    });

    it("11. successfully accepts all four valid lifecycle states for projects and conversations", async () => {
      const validStates = ["active", "archived", "deletion_requested", "deleted"] as const;

      for (const state of validStates) {
        global.fetch = vi.fn().mockResolvedValue(
          createJsonResponse({
            ok: true,
            data: {
              project: {
                id: VALID_PROJECT_UUID,
                name: `Project ${state}`,
                description: null,
                lifecycleStatus: state,
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T10:00:00.000Z",
              },
            },
          })
        );
        const projRes = await fetchHermesProject(VALID_PROJECT_UUID);
        expect(projRes.ok).toBe(true);
        if (projRes.ok) {
          expect(projRes.data.project.lifecycleStatus).toBe(state);
        }

        global.fetch = vi.fn().mockResolvedValue(
          createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: VALID_CONVERSATION_UUID,
                scopeKind: "general",
                projectId: null,
                lastTurnSequence: 0,
                lifecycleStatus: state,
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T10:00:00.000Z",
              },
            },
          })
        );
        const convRes = await fetchHermesConversation(VALID_CONVERSATION_UUID);
        expect(convRes.ok).toBe(true);
        if (convRes.ok) {
          expect(convRes.data.conversation.lifecycleStatus).toBe(state);
        }
      }
    });
  });

  describe("K2 — Safe Identifier Validation (No URL Traversal / Strict UUID)", () => {
    it("1. rejects empty string without calling fetch across all 7 operations", async () => {
      const mockFetch = vi.fn();
      global.fetch = mockFetch;

      const results = await Promise.all([
        fetchHermesProject(""),
        updateHermesProject("", { name: "Update" }),
        archiveHermesProject(""),
        requestHermesProjectDeletion(""),
        fetchHermesConversation(""),
        archiveHermesConversation(""),
        requestHermesConversationDeletion(""),
      ]);

      for (const res of results) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("invalid_input");
        }
      }
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("2. rejects whitespace string without calling fetch across all 7 operations", async () => {
      const mockFetch = vi.fn();
      global.fetch = mockFetch;

      const results = await Promise.all([
        fetchHermesProject("   "),
        updateHermesProject("   ", { name: "Update" }),
        archiveHermesProject("   "),
        requestHermesProjectDeletion("   "),
        fetchHermesConversation("   "),
        archiveHermesConversation("   "),
        requestHermesConversationDeletion("   "),
      ]);

      for (const res of results) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("invalid_input");
        }
      }
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("3. rejects path traversal segment '.' without calling fetch across all 7 operations", async () => {
      const mockFetch = vi.fn();
      global.fetch = mockFetch;

      const results = await Promise.all([
        fetchHermesProject("."),
        updateHermesProject(".", { name: "Update" }),
        archiveHermesProject("."),
        requestHermesProjectDeletion("."),
        fetchHermesConversation("."),
        archiveHermesConversation("."),
        requestHermesConversationDeletion("."),
      ]);

      for (const res of results) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("invalid_input");
        }
      }
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("4. rejects path traversal segment '..' without calling fetch across all 7 operations", async () => {
      const mockFetch = vi.fn();
      global.fetch = mockFetch;

      const results = await Promise.all([
        fetchHermesProject(".."),
        updateHermesProject("..", { name: "Update" }),
        archiveHermesProject(".."),
        requestHermesProjectDeletion(".."),
        fetchHermesConversation(".."),
        archiveHermesConversation(".."),
        requestHermesConversationDeletion(".."),
      ]);

      for (const res of results) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("invalid_input");
        }
      }
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("5. rejects malformed identifiers (non-UUID, directory traversal attempts) without calling fetch", async () => {
      const mockFetch = vi.fn();
      global.fetch = mockFetch;

      const badIds = [
        "not-a-uuid",
        "../../etc/passwd",
        "/api/admin",
        "12345",
        "11111111-1111-4111-8111-11111111111G", // invalid hex
        "11111111-1111-4111-8111-11111111111",   // too short
        "11111111-1111-4111-8111-1111111111111", // too long
      ];

      for (const badId of badIds) {
        const res = await fetchHermesProject(badId);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("invalid_input");
        }
      }
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("6. rejects identifiers with untrimmed whitespace without silently normalizing them", async () => {
      const mockFetch = vi.fn();
      global.fetch = mockFetch;

      const untrimmedId = ` ${VALID_PROJECT_UUID} `;
      const res = await fetchHermesProject(untrimmedId);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("invalid_input");
      }
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("7. only calls fetch when given a valid RFC 4122 UUID", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: VALID_PROJECT_UUID,
              name: "P1",
              description: null,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      const res = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(res.ok).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("VII — Payload Security and Sanitization", () => {
    it("updateHermesProject strips extraneous runtime properties from payload", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: VALID_PROJECT_UUID,
              name: "Clean Name",
              description: "Clean Desc",
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-11-05T12:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      interface ExtendedUpdateInput extends UpdateHermesProjectInput {
        readonly subjectId?: string;
        readonly lifecycleStatus?: string;
        readonly extraProp?: string;
      }

      const inputWithExtras: ExtendedUpdateInput = {
        name: "Clean Name",
        description: "Clean Desc",
        subjectId: "evil-subject-id",
        lifecycleStatus: "deleted",
        extraProp: "leak-attempt",
      };

      await updateHermesProject(VALID_PROJECT_UUID, inputWithExtras);

      const firstCall = mockFetch.mock.calls[0];
      expect(firstCall).toBeDefined();
      const callOptions = firstCall?.[1];
      const rawBody =
        typeof callOptions === "object" && callOptions !== null && "body" in callOptions
          ? String(callOptions.body)
          : "{}";
      const calledBody = JSON.parse(rawBody);

      expect(calledBody).toEqual({ name: "Clean Name", description: "Clean Desc" });
      expect(calledBody).not.toHaveProperty("subjectId");
      expect(calledBody).not.toHaveProperty("lifecycleStatus");
      expect(calledBody).not.toHaveProperty("extraProp");
    });

    it("archiveHermesProject strictly emits { action: 'archive' }", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: VALID_PROJECT_UUID,
              name: "P1",
              description: null,
              lifecycleStatus: "archived",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-11-05T12:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      await archiveHermesProject(VALID_PROJECT_UUID);

      const firstCall = mockFetch.mock.calls[0];
      const callOptions = firstCall?.[1];
      const rawBody =
        typeof callOptions === "object" && callOptions !== null && "body" in callOptions
          ? String(callOptions.body)
          : "{}";
      expect(JSON.parse(rawBody)).toEqual({ action: "archive" });
    });

    it("requestHermesProjectDeletion strictly emits { action: 'request_deletion' }", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            project: {
              id: VALID_PROJECT_UUID,
              name: "P1",
              description: null,
              lifecycleStatus: "deletion_requested",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-11-05T12:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      await requestHermesProjectDeletion(VALID_PROJECT_UUID);

      const firstCall = mockFetch.mock.calls[0];
      const callOptions = firstCall?.[1];
      const rawBody =
        typeof callOptions === "object" && callOptions !== null && "body" in callOptions
          ? String(callOptions.body)
          : "{}";
      expect(JSON.parse(rawBody)).toEqual({ action: "request_deletion" });
    });

    it("archiveHermesConversation strictly emits { action: 'archive' }", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            conversation: {
              id: VALID_CONVERSATION_UUID,
              scopeKind: "general",
              projectId: null,
              lastTurnSequence: 0,
              lifecycleStatus: "archived",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-11-05T12:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      await archiveHermesConversation(VALID_CONVERSATION_UUID);

      const firstCall = mockFetch.mock.calls[0];
      const callOptions = firstCall?.[1];
      const rawBody =
        typeof callOptions === "object" && callOptions !== null && "body" in callOptions
          ? String(callOptions.body)
          : "{}";
      expect(JSON.parse(rawBody)).toEqual({ action: "archive" });
    });

    it("requestHermesConversationDeletion strictly emits { action: 'request_deletion' }", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        createJsonResponse({
          ok: true,
          data: {
            conversation: {
              id: VALID_CONVERSATION_UUID,
              scopeKind: "general",
              projectId: null,
              lastTurnSequence: 0,
              lifecycleStatus: "deletion_requested",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-11-05T12:00:00.000Z",
            },
          },
        })
      );
      global.fetch = mockFetch;

      await requestHermesConversationDeletion(VALID_CONVERSATION_UUID);

      const firstCall = mockFetch.mock.calls[0];
      const callOptions = firstCall?.[1];
      const rawBody =
        typeof callOptions === "object" && callOptions !== null && "body" in callOptions
          ? String(callOptions.body)
          : "{}";
      expect(JSON.parse(rawBody)).toEqual({ action: "request_deletion" });
    });
  });

  describe("VIII — Resource Identity Verification (K1 Residual)", () => {
    const ID_A_PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const ID_B_PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const ID_A_CONV = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const ID_B_CONV = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

    describe("Negative Identity Tests (Requested ID A vs Returned ID B)", () => {
      it("1. fetchHermesProject rejects response returning different project ID B", async () => {
        const mockFetch = vi.fn().mockResolvedValue(
          createJsonResponse({
            ok: true,
            data: {
              project: {
                id: ID_B_PROJECT,
                name: "Project B",
                description: null,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T10:00:00.000Z",
              },
            },
          })
        );
        global.fetch = mockFetch;

        const result = await fetchHermesProject(ID_A_PROJECT);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls[0]?.[0]).toBe(`/api/workspace/projects/${ID_A_PROJECT}`);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("invalid_response_format");
        }
      });

      it("2. updateHermesProject rejects response returning different project ID B", async () => {
        const mockFetch = vi.fn().mockResolvedValue(
          createJsonResponse({
            ok: true,
            data: {
              project: {
                id: ID_B_PROJECT,
                name: "Updated Name",
                description: null,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-11-05T12:00:00.000Z",
              },
            },
          })
        );
        global.fetch = mockFetch;

        const result = await updateHermesProject(ID_A_PROJECT, { name: "Updated Name" });

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls[0]?.[0]).toBe(`/api/workspace/projects/${ID_A_PROJECT}`);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("invalid_response_format");
        }
      });

      it("3. archiveHermesProject rejects response returning different project ID B", async () => {
        const mockFetch = vi.fn().mockResolvedValue(
          createJsonResponse({
            ok: true,
            data: {
              project: {
                id: ID_B_PROJECT,
                name: "Project B",
                description: null,
                lifecycleStatus: "archived",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-11-05T12:00:00.000Z",
              },
            },
          })
        );
        global.fetch = mockFetch;

        const result = await archiveHermesProject(ID_A_PROJECT);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls[0]?.[0]).toBe(`/api/workspace/projects/${ID_A_PROJECT}`);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("invalid_response_format");
        }
      });

      it("4. requestHermesProjectDeletion rejects response returning different project ID B", async () => {
        const mockFetch = vi.fn().mockResolvedValue(
          createJsonResponse({
            ok: true,
            data: {
              project: {
                id: ID_B_PROJECT,
                name: "Project B",
                description: null,
                lifecycleStatus: "deletion_requested",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-11-05T12:00:00.000Z",
              },
            },
          })
        );
        global.fetch = mockFetch;

        const result = await requestHermesProjectDeletion(ID_A_PROJECT);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls[0]?.[0]).toBe(`/api/workspace/projects/${ID_A_PROJECT}`);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("invalid_response_format");
        }
      });

      it("5. fetchHermesConversation rejects response returning different conversation ID B", async () => {
        const mockFetch = vi.fn().mockResolvedValue(
          createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: ID_B_CONV,
                scopeKind: "general",
                projectId: null,
                lastTurnSequence: 0,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T10:00:00.000Z",
              },
            },
          })
        );
        global.fetch = mockFetch;

        const result = await fetchHermesConversation(ID_A_CONV);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls[0]?.[0]).toBe(`/api/workspace/conversations/${ID_A_CONV}`);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("invalid_response_format");
        }
      });

      it("6. archiveHermesConversation rejects response returning different conversation ID B", async () => {
        const mockFetch = vi.fn().mockResolvedValue(
          createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: ID_B_CONV,
                scopeKind: "general",
                projectId: null,
                lastTurnSequence: 0,
                lifecycleStatus: "archived",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-11-05T12:00:00.000Z",
              },
            },
          })
        );
        global.fetch = mockFetch;

        const result = await archiveHermesConversation(ID_A_CONV);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls[0]?.[0]).toBe(`/api/workspace/conversations/${ID_A_CONV}`);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("invalid_response_format");
        }
      });

      it("7. requestHermesConversationDeletion rejects response returning different conversation ID B", async () => {
        const mockFetch = vi.fn().mockResolvedValue(
          createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: ID_B_CONV,
                scopeKind: "general",
                projectId: null,
                lastTurnSequence: 0,
                lifecycleStatus: "deletion_requested",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-11-05T12:00:00.000Z",
              },
            },
          })
        );
        global.fetch = mockFetch;

        const result = await requestHermesConversationDeletion(ID_A_CONV);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls[0]?.[0]).toBe(`/api/workspace/conversations/${ID_A_CONV}`);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("invalid_response_format");
        }
      });
    });

    describe("Positive Identity & UUID Equivalence Tests", () => {
      it("accepts exact ID match for project and conversation", async () => {
        global.fetch = vi.fn()
          .mockResolvedValueOnce(
            createJsonResponse({
              ok: true,
              data: {
                project: {
                  id: ID_A_PROJECT,
                  name: "Project A",
                  description: null,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00.000Z",
                  updatedAt: "2026-10-30T10:00:00.000Z",
                },
              },
            })
          )
          .mockResolvedValueOnce(
            createJsonResponse({
              ok: true,
              data: {
                conversation: {
                  id: ID_A_CONV,
                  scopeKind: "general",
                  projectId: null,
                  lastTurnSequence: 2,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00.000Z",
                  updatedAt: "2026-10-30T10:00:00.000Z",
                },
              },
            })
          );

        const projectRes = await fetchHermesProject(ID_A_PROJECT);
        expect(projectRes.ok).toBe(true);
        if (projectRes.ok) {
          expect(projectRes.data.project.id).toBe(ID_A_PROJECT);
        }

        const convRes = await fetchHermesConversation(ID_A_CONV);
        expect(convRes.ok).toBe(true);
        if (convRes.ok) {
          expect(convRes.data.conversation.id).toBe(ID_A_CONV);
        }
      });

      it("accepts case-insensitive UUID match (requested lowercase, returned uppercase)", async () => {
        const uppercaseProject = ID_A_PROJECT.toUpperCase();
        global.fetch = vi.fn().mockResolvedValue(
          createJsonResponse({
            ok: true,
            data: {
              project: {
                id: uppercaseProject,
                name: "Case Insensitive Project",
                description: null,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T10:00:00.000Z",
              },
            },
          })
        );

        const result = await fetchHermesProject(ID_A_PROJECT);
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.data.project.id).toBe(uppercaseProject);
        }
      });

      it("accepts case-insensitive UUID match (requested uppercase, returned lowercase)", async () => {
        const uppercaseConv = ID_A_CONV.toUpperCase();
        global.fetch = vi.fn().mockResolvedValue(
          createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: ID_A_CONV.toLowerCase(),
                scopeKind: "general",
                projectId: null,
                lastTurnSequence: 0,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T10:00:00.000Z",
              },
            },
          })
        );

        const result = await fetchHermesConversation(uppercaseConv);
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.data.conversation.id).toBe(ID_A_CONV.toLowerCase());
        }
      });

      it("preserves all valid lifecycle states when identity matches", async () => {
        const statuses = ["active", "archived", "deletion_requested", "deleted"] as const;

        for (const status of statuses) {
          global.fetch = vi.fn().mockResolvedValue(
            createJsonResponse({
              ok: true,
              data: {
                project: {
                  id: ID_A_PROJECT,
                  name: `Status ${status}`,
                  description: null,
                  lifecycleStatus: status,
                  createdAt: "2026-10-30T10:00:00.000Z",
                  updatedAt: "2026-11-05T12:00:00.000Z",
                },
              },
            })
          );

          const result = await fetchHermesProject(ID_A_PROJECT);
          expect(result.ok).toBe(true);
          if (result.ok) {
            expect(result.data.project.lifecycleStatus).toBe(status);
          }
        }
      });

      it("preserves scopeKind and projectId invariants when identity matches", async () => {
        // general scope
        global.fetch = vi.fn().mockResolvedValueOnce(
          createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: ID_A_CONV,
                scopeKind: "general",
                projectId: null,
                lastTurnSequence: 0,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T10:00:00.000Z",
              },
            },
          })
        );

        const generalRes = await fetchHermesConversation(ID_A_CONV);
        expect(generalRes.ok).toBe(true);
        if (generalRes.ok) {
          expect(generalRes.data.conversation.scopeKind).toBe("general");
          expect(generalRes.data.conversation.projectId).toBeNull();
        }

        // project scope
        global.fetch = vi.fn().mockResolvedValueOnce(
          createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: ID_A_CONV,
                scopeKind: "project",
                projectId: ID_A_PROJECT,
                lastTurnSequence: 1,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T10:00:00.000Z",
              },
            },
          })
        );

        const projectScopeRes = await fetchHermesConversation(ID_A_CONV);
        expect(projectScopeRes.ok).toBe(true);
        if (projectScopeRes.ok) {
          expect(projectScopeRes.data.conversation.scopeKind).toBe("project");
          expect(projectScopeRes.data.conversation.projectId).toBe(ID_A_PROJECT);
        }
      });
    });
  });

  describe("HTTP Error Fallbacks & Edge Cases", () => {
    it("safely falls back to status-based code when server returns raw 400 without JSON", async () => {
      global.fetch = vi.fn().mockResolvedValue(new Response("Bad Request", { status: 400 }));

      const result = await fetchHermesProject(VALID_PROJECT_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_input");
      }
    });

    it("safely falls back to status-based code when server returns raw 409 without JSON", async () => {
      global.fetch = vi.fn().mockResolvedValue(new Response("Conflict", { status: 409 }));

      const result = await archiveHermesProject(VALID_PROJECT_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("conflict");
      }
    });

    it("safely falls back to status-based code when server returns raw 413 without JSON", async () => {
      global.fetch = vi.fn().mockResolvedValue(new Response("Payload Too Large", { status: 413 }));

      const result = await updateHermesProject(VALID_PROJECT_UUID, { name: "A".repeat(20000) });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("payload_too_large");
      }
    });

    it("safely falls back to status-based code when server returns raw 415 without JSON", async () => {
      global.fetch = vi.fn().mockResolvedValue(new Response("Unsupported Media Type", { status: 415 }));

      const result = await archiveHermesConversation(VALID_CONVERSATION_UUID);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("unsupported_media_type");
      }
    });
  });
});
