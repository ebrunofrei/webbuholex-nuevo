import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { HermesAssistantInterface } from "../components/workspace/hermes-assistant-interface";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("projectId=p-1&conversationId=c-1"),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
  usePathname: () => "/app/asistente",
}));

function createJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("HermesAssistantInterface Component", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("loads and displays project, conversation, and message history", async () => {
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-1",
                  name: "Proyecto Casaciones",
                  description: "Asunto civil",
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
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-1",
                  projectId: "p-1",
                  scopeKind: "project",
                  lastTurnSequence: 2,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-1/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "msg-u1",
                  turnSequence: 1,
                  messageRole: "user",
                  content: "¿Cuál es el criterio vinculante del Pleno Casatorio?",
                  createdAt: "2026-10-30T10:01:00Z",
                },
                {
                  id: "msg-a1",
                  turnSequence: 2,
                  messageRole: "assistant",
                  content: "El criterio vinculante establece la posesión pacífica y continua.",
                  response: {
                    assistantText: "El criterio vinculante establece la posesión pacífica y continua.",
                    providerModel: { provider: "hermes-engine", model: "hermes-pro-v1" },
                    citations: [
                      {
                        title: "II Pleno Casatorio Civil",
                        documentNumber: "Casación N° 2229-2008-Lambayeque",
                        year: 2008,
                        source: "Corte Suprema de Justicia",
                        url: "https://jurisprudencia.pj.gob.pe/pleno-2",
                        excerpt: "La posesión debe ser pacífica, continua y pública como propietario.",
                      },
                    ],
                  },
                  createdAt: "2026-10-30T10:02:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled URL: ${urlStr}`));
    });

    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("Hermes — Asistente Jurídico")).toBeInTheDocument();
      expect(screen.getByText(/Proyecto: Proyecto Casaciones/i)).toBeInTheDocument();
      expect(screen.getByText("¿Cuál es el criterio vinculante del Pleno Casatorio?")).toBeInTheDocument();
      expect(screen.getByText(/El criterio vinculante establece la posesión/i)).toBeInTheDocument();
    });

    // Check authentic citation rendering
    expect(screen.getByText("II Pleno Casatorio Civil")).toBeInTheDocument();
    expect(screen.getByText(/Casación N° 2229-2008-Lambayeque/i)).toBeInTheDocument();
    expect(screen.getByText(/La posesión debe ser pacífica/i)).toBeInTheDocument();

    const citationLink = screen.getByRole("link", { name: /Ver documento oficial/i });
    expect(citationLink).toHaveAttribute("href", "https://jurisprudencia.pj.gob.pe/pleno-2");
    expect(citationLink).toHaveAttribute("target", "_blank");
    expect(citationLink).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("submits message and renders TX3 completed response", async () => {
    let messagePosted = false;
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "p-1", name: "P1", description: null, lifecycleStatus: "active", createdAt: "2026-10-30", updatedAt: "2026-10-30" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-1", projectId: "p-1", scopeKind: "project", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-10-30", updatedAt: "2026-10-30" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-1/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }
      if (urlStr === "/api/workspace/conversation") {
        messagePosted = true;
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "c-1",
              userMessageId: "msg-u-new",
              assistantMessageId: "msg-a-new",
              userTurnSequence: 1,
              assistantTurnSequence: 2,
              response: {
                assistantText: "Análisis completado conforme a la ley aplicable.",
                citations: [],
              },
              isReplay: false,
              completedAt: "2026-10-30T10:10:00Z",
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled URL: ${urlStr}`));
    });

    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("Hermes — Asistente Jurídico")).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Requisitos de la reconvención." } });

    const sendBtn = screen.getByRole("button", { name: /Enviar consulta/i });
    expect(sendBtn).not.toBeDisabled();
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(messagePosted).toBe(true);
      expect(screen.getByText("Requisitos de la reconvención.")).toBeInTheDocument();
      expect(screen.getByText("Análisis completado conforme a la ley aplicable.")).toBeInTheDocument();
    });

    expect(screen.queryByText(/Fuentes y Citas Recuperadas/i)).not.toBeInTheDocument();
  });

  it("handles outcome_unknown (504) safely WITHOUT auto-retrying", async () => {
    let postCallCount = 0;
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "p-1", name: "P1", description: null, lifecycleStatus: "active", createdAt: "2026-10-30", updatedAt: "2026-10-30" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-1", projectId: "p-1", scopeKind: "project", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-10-30", updatedAt: "2026-10-30" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-1/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }
      if (urlStr === "/api/workspace/conversation") {
        postCallCount++;
        return Promise.resolve(
          createJsonResponse(
            {
              ok: false,
              error: {
                code: "provider_outcome_unknown",
                message: "El proveedor no respondió a tiempo; el estado es incierto.",
              },
            },
            504
          )
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("Hermes — Asistente Jurídico")).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta con timeout" } });

    const sendBtn = screen.getByRole("button", { name: /Enviar consulta/i });
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(screen.getByText(/Resultado Incierto/i)).toBeInTheDocument();
      expect(screen.getByText(/no ejecuta reintentos automáticos/i)).toBeInTheDocument();
    });

    expect(postCallCount).toBe(1);
  });

  it("handles quota_exhausted (429) clearly", async () => {
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "p-1", name: "P1", description: null, lifecycleStatus: "active", createdAt: "2026-10-30", updatedAt: "2026-10-30" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-1", projectId: "p-1", scopeKind: "project", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-10-30", updatedAt: "2026-10-30" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-1/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }
      if (urlStr === "/api/workspace/conversation") {
        return Promise.resolve(
          createJsonResponse(
            {
              ok: false,
              error: {
                code: "quota_exhausted",
                message: "Has alcanzado el límite mensual de cuota asignado para tu cuenta.",
              },
            },
            429
          )
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("Hermes — Asistente Jurídico")).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta con cuota agotada" } });

    const sendBtn = screen.getByRole("button", { name: /Enviar consulta/i });
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(screen.getByText(/Límite de Cuota Alcanzado/i)).toBeInTheDocument();
      expect(screen.getByText(/Has alcanzado el límite mensual de cuota/i)).toBeInTheDocument();
    });
  });

  it("handles isReplay gracefully without duplicating messages", async () => {
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "p-1", name: "P1", description: null, lifecycleStatus: "active", createdAt: "2026-10-30", updatedAt: "2026-10-30" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-1", projectId: "p-1", scopeKind: "project", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-10-30", updatedAt: "2026-10-30" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-1/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }
      if (urlStr === "/api/workspace/conversation") {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "c-1",
              userMessageId: "msg-dup-1",
              assistantMessageId: "msg-dup-2",
              userTurnSequence: 1,
              assistantTurnSequence: 2,
              response: {
                assistantText: "Respuesta retransmitida.",
                citations: [],
              },
              isReplay: true,
              completedAt: "2026-10-30T10:15:00Z",
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("Hermes — Asistente Jurídico")).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Replay test" } });

    const sendBtn = screen.getByRole("button", { name: /Enviar consulta/i });
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(screen.getByText(/Respuesta Idempotente \(Replay\)/i)).toBeInTheDocument();
      expect(screen.getByText("Respuesta retransmitida.")).toBeInTheDocument();
    });

    const assistantArticles = screen.getAllByLabelText(/Mensaje de Asistente Hermes/i);
    expect(assistantArticles).toHaveLength(1);
  });
});
