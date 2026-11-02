import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  fetchHermesProjects,
  createHermesProject,
  fetchHermesConversations,
  createHermesConversation,
  fetchHermesMessages,
  sendHermesConversationMessage,
} from "../lib/workspace/hermes-client";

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
});
