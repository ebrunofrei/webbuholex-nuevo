import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { HermesAssistantInterface } from "../components/workspace/hermes-assistant-interface";

// Mock next/navigation
let mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");

vi.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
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
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("loads and displays project, conversation, and message history with MisharuDeep branding", async () => {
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
      expect(screen.getByRole("heading", { name: "MisharuDeep", level: 2 })).toBeInTheDocument();
      expect(screen.getByText(/Proyecto: Proyecto Casaciones/i)).toBeInTheDocument();
      expect(screen.getByText("¿Cuál es el criterio vinculante del Pleno Casatorio?")).toBeInTheDocument();
      expect(screen.getByText(/El criterio vinculante establece la posesión/i)).toBeInTheDocument();
    });

    // Check authentic citation rendering
    expect(screen.getByText("II Pleno Casatorio Civil")).toBeInTheDocument();
    expect(screen.getByText(/Casación N° 2229-2008-Lambayeque/i)).toBeInTheDocument();
    expect(screen.getByText(/La posesión debe ser pacífica/i)).toBeInTheDocument();

    const citationLink = screen.getByRole("link", { name: /Abrir enlace de referencia/i });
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
      expect(screen.getByRole("heading", { name: "MisharuDeep", level: 2 })).toBeInTheDocument();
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

    expect(screen.queryByText(/Referencias citadas por el asistente/i)).not.toBeInTheDocument();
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
      expect(screen.getByRole("heading", { name: "MisharuDeep", level: 2 })).toBeInTheDocument();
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
      expect(screen.getByRole("heading", { name: "MisharuDeep", level: 2 })).toBeInTheDocument();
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
      expect(screen.getByRole("heading", { name: "MisharuDeep", level: 2 })).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Replay test" } });

    const sendBtn = screen.getByRole("button", { name: /Enviar consulta/i });
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(screen.getByText(/Respuesta Idempotente \(Replay\)/i)).toBeInTheDocument();
      expect(screen.getByText("Respuesta retransmitida.")).toBeInTheDocument();
    });

    const assistantArticles = screen.getAllByLabelText(/Mensaje de MisharuDeep/i);
    expect(assistantArticles).toHaveLength(1);
  });

  it("operates in general scope without requiring projects, lists and creates general conversations", async () => {
    mockSearchParams = new URLSearchParams(""); // No projectId in query string!

    let createCalledWithScopeKind = false;
    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);

      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false }, // User has NO projects!
          })
        );
      }

      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "conv-gen-1",
                  projectId: null,
                  scopeKind: "general",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-11-01T12:00:00Z",
                  updatedAt: "2026-11-01T12:00:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }

      if (urlStr.startsWith("/api/workspace/conversations/conv-gen-1/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }

      if (urlStr === "/api/workspace/conversations" && init?.method === "POST") {
        const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        if (body["scopeKind"] === "general") {
          createCalledWithScopeKind = true;
        }
        return Promise.resolve(
          createJsonResponse(
            {
              ok: true,
              data: {
                conversation: {
                  id: "newgen99-xxxx",
                  projectId: null,
                  scopeKind: "general",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-11-01T12:10:00Z",
                  updatedAt: "2026-11-01T12:10:00Z",
                },
              },
            },
            201
          )
        );
      }

      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    // Assert MisharuDeep header and general conversation context
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "MisharuDeep", level: 2 })).toBeInTheDocument();
      expect(screen.getByText(/Conversación general/i)).toBeInTheDocument();
      expect(screen.getByText(/General conv-gen/i)).toBeInTheDocument();
    });

    // Ensure "+ Nueva" is enabled even with ZERO projects!
    const newConvBtn = screen.getByRole("button", { name: "+ Nueva" });
    expect(newConvBtn).not.toBeDisabled();

    fireEvent.click(newConvBtn);

    await waitFor(() => {
      expect(createCalledWithScopeKind).toBe(true);
      expect(screen.getByText(/General newgen99/i)).toBeInTheDocument();
    });
  });

  it("switches between general and project scopes cleanly without leaking drafts or state", async () => {
    mockSearchParams = new URLSearchParams("");

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);

      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-proj-1",
                  name: "Expediente Laboral 2026",
                  description: "Asunto de reposición",
                  lifecycleStatus: "active",
                  createdAt: "2026-11-01T10:00:00Z",
                  updatedAt: "2026-11-01T10:00:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }

      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "conv-general-1",
                  projectId: null,
                  scopeKind: "general",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-11-01T10:00:00Z",
                  updatedAt: "2026-11-01T10:00:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }

      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-proj-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "conv-project-1",
                  projectId: "p-proj-1",
                  scopeKind: "project",
                  lastTurnSequence: 1,
                  lifecycleStatus: "active",
                  createdAt: "2026-11-01T10:00:00Z",
                  updatedAt: "2026-11-01T10:00:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }

      if (urlStr.includes("/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }

      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    // 1. Initial General Scope
    await waitFor(() => {
      expect(screen.getByText(/Conversación general/i)).toBeInTheDocument();
      expect(screen.getByText(/General conv-gen/i)).toBeInTheDocument();
    });

    // 2. Write draft in general scope
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador confidencial para ámbito general" } });
    expect(textarea).toHaveValue("Borrador confidencial para ámbito general");

    // 3. Switch to Project scope
    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    // 4. Assert draft is cleared (no silent transfer across scopes!)
    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Expediente Laboral 2026/i)).toBeInTheDocument();
      expect(screen.getByText(/Proyecto conv-pro/i)).toBeInTheDocument();
    });

    const textareaAfterSwitch = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect(textareaAfterSwitch).toHaveValue("");

    // 5. Switch back to General scope
    const generalTab = screen.getByRole("tab", { name: /General/i });
    fireEvent.click(generalTab);

    await waitFor(() => {
      expect(screen.getByText(/Conversación general/i)).toBeInTheDocument();
      expect(screen.getByText(/General conv-gen/i)).toBeInTheDocument();
    });

    expect(screen.getByPlaceholderText(/Plantee su consulta jurídica/i)).toHaveValue("");
  });

  // =========================================================================
  // REGRESSION SUITE: CONCURRENCY DEFECT HERMES-CONCURRENCY-01 (SECTION V)
  // =========================================================================

  function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it("1. GENERAL A -> PROJECT B mientras A permanece en vuelo", async () => {
    mockSearchParams = new URLSearchParams("");
    const deferredGeneralMsg = createDeferred<Response>();

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "p-proj-b", name: "Proyecto B", description: null, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "conv-gen-a", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-proj-b")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "conv-proj-b", projectId: "p-proj-b", scopeKind: "project", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation") {
        return deferredGeneralMsg.promise;
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/General conv-gen/i)).toBeInTheDocument();
    });

    // Send in General A
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta General A en vuelo" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    // Switch to Project B while General A is in flight
    fireEvent.click(screen.getByRole("tab", { name: /Proyecto/i }));

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto B/i)).toBeInTheDocument();
      expect(screen.getByText(/Proyecto conv-pro/i)).toBeInTheDocument();
    });

    // Write draft in Project B
    const projectTextarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(projectTextarea, { target: { value: "Borrador intacto en Proyecto B" } });
    expect(projectTextarea).toHaveValue("Borrador intacto en Proyecto B");

    // Resolve late response for General A
    deferredGeneralMsg.resolve(
      createJsonResponse({
        ok: true,
        data: {
          conversationId: "conv-gen-a",
          userMessageId: "u-gen-a",
          assistantMessageId: "a-gen-a",
          userTurnSequence: 1,
          assistantTurnSequence: 2,
          response: { assistantText: "Respuesta tardía para General A", citations: [] },
          isReplay: false,
          completedAt: "2026-11-01T12:00:00Z",
        },
      })
    );

    // Give microtasks time to execute
    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto B/i)).toBeInTheDocument();
    });

    // Assert Project B is NOT polluted
    expect(screen.queryByText("Consulta General A en vuelo")).not.toBeInTheDocument();
    expect(screen.queryByText("Respuesta tardía para General A")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Plantee su consulta jurídica/i)).toHaveValue("Borrador intacto en Proyecto B");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("2. PROJECT B -> GENERAL A mientras B permanece en vuelo", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-proj-b&conversationId=conv-proj-b");
    const deferredProjectMsg = createDeferred<Response>();

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "p-proj-b", name: "Proyecto B", description: null, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-proj-b")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "conv-proj-b", projectId: "p-proj-b", scopeKind: "project", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "conv-gen-a", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation") {
        return deferredProjectMsg.promise;
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/Proyecto conv-pro/i)).toBeInTheDocument();
    });

    // Send in Project B
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta Proyecto B en vuelo" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    // Switch to General scope while Project B is in flight
    fireEvent.click(screen.getByRole("tab", { name: /General/i }));

    await waitFor(() => {
      expect(screen.getByText(/Conversación general/i)).toBeInTheDocument();
      expect(screen.getByText(/General conv-gen/i)).toBeInTheDocument();
    });

    // Write draft in General A
    const genTextarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(genTextarea, { target: { value: "Borrador intacto en General A" } });

    // Resolve late response for Project B
    deferredProjectMsg.resolve(
      createJsonResponse({
        ok: true,
        data: {
          conversationId: "conv-proj-b",
          userMessageId: "u-proj-b",
          assistantMessageId: "a-proj-b",
          userTurnSequence: 1,
          assistantTurnSequence: 2,
          response: { assistantText: "Respuesta tardía para Proyecto B", citations: [] },
          isReplay: false,
          completedAt: "2026-11-01T12:00:00Z",
        },
      })
    );

    await waitFor(() => {
      expect(screen.getByText(/Conversación general/i)).toBeInTheDocument();
    });

    // Assert General A is NOT polluted
    expect(screen.queryByText("Consulta Proyecto B en vuelo")).not.toBeInTheDocument();
    expect(screen.queryByText("Respuesta tardía para Proyecto B")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Plantee su consulta jurídica/i)).toHaveValue("Borrador intacto en General A");
  });

  it("3. Conversación A -> conversación C del mismo ámbito durante envío", async () => {
    mockSearchParams = new URLSearchParams("");
    const deferredMsgA = createDeferred<Response>();

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                { id: "conv-a-1111", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" },
                { id: "conv-c-2222", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation") {
        return deferredMsgA.promise;
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/General conv-a-1/i)).toBeInTheDocument();
    });

    // Send in Conv A
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Mensaje en A" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    // Switch to Conv C in same scope
    fireEvent.click(screen.getByText(/General conv-c-2/i));

    // Type draft in Conv C
    const textareaC = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textareaC, { target: { value: "Borrador en C" } });
    expect(textareaC).toHaveValue("Borrador en C");

    // Resolve late response for Conv A
    deferredMsgA.resolve(
      createJsonResponse({
        ok: true,
        data: {
          conversationId: "conv-a-1111",
          userMessageId: "u-a",
          assistantMessageId: "a-a",
          userTurnSequence: 1,
          assistantTurnSequence: 2,
          response: { assistantText: "Respuesta para A", citations: [] },
          isReplay: false,
          completedAt: "2026-11-01T12:00:00Z",
        },
      })
    );

    await waitFor(() => {
      expect(screen.getByText(/General conv-c-2/i)).toBeInTheDocument();
    });

    expect(screen.queryByText("Mensaje en A")).not.toBeInTheDocument();
    expect(screen.queryByText("Respuesta para A")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Plantee su consulta jurídica/i)).toHaveValue("Borrador en C");
  });

  it("4. Primer mensaje GENERAL mientras la creación HTTP aún está pendiente", async () => {
    mockSearchParams = new URLSearchParams("");
    const deferredCreate = createDeferred<Response>();

    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "p-p1", name: "Proyecto P1", description: null, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-p1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "conv-proj-1", projectId: "p-p1", scopeKind: "project", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr === "/api/workspace/conversations" && init?.method === "POST") {
        return deferredCreate.promise;
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/Sin conversaciones generales/i)).toBeInTheDocument();
    });

    // Click "+ Nueva" in General scope
    fireEvent.click(screen.getByRole("button", { name: "+ Nueva" }));

    // User switches to Project scope while creation is pending
    fireEvent.click(screen.getByRole("tab", { name: /Proyecto/i }));

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto P1/i)).toBeInTheDocument();
      expect(screen.getByText(/Proyecto conv-pro/i)).toBeInTheDocument();
    });

    // Resolve deferred general conversation creation
    deferredCreate.resolve(
      createJsonResponse(
        {
          ok: true,
          data: {
            conversation: {
              id: "late-conv-9999",
              projectId: null,
              scopeKind: "general",
              lastTurnSequence: 0,
              lifecycleStatus: "active",
              createdAt: "2026-11-01T12:00:00Z",
              updatedAt: "2026-11-01T12:00:00Z",
            },
          },
        },
        201
      )
    );

    // Assert Project scope selection is NOT hijacked by late general conversation
    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto P1/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/General late-con/i)).not.toBeInTheDocument();
  });

  it("5. Respuesta tardía después de que el usuario escribió un nuevo borrador", async () => {
    mockSearchParams = new URLSearchParams("");
    const deferredMsg = createDeferred<Response>();

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                { id: "c-100", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" },
                { id: "c-200", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation") {
        return deferredMsg.promise;
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/General c-100/i)).toBeInTheDocument();
    });

    // Send on c-100
    fireEvent.change(screen.getByPlaceholderText(/Plantee su consulta jurídica/i), { target: { value: "Pregunta original" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    // Switch to c-200 and type fresh draft
    fireEvent.click(screen.getByText(/General c-200/i));
    const textarea2 = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea2, { target: { value: "Borrador crítico que NO debe borrarse" } });

    // Late response arrives for c-100
    deferredMsg.resolve(
      createJsonResponse({
        ok: true,
        data: {
          conversationId: "c-100",
          userMessageId: "u-1",
          assistantMessageId: "a-1",
          userTurnSequence: 1,
          assistantTurnSequence: 2,
          response: { assistantText: "Respuesta terminada", citations: [] },
          isReplay: false,
          completedAt: "2026-11-01T12:00:00Z",
        },
      })
    );

    await waitFor(() => {
      expect(screen.getByText(/General c-200/i)).toBeInTheDocument();
    });

    // Draft on c-200 must be completely preserved!
    expect(screen.getByPlaceholderText(/Plantee su consulta jurídica/i)).toHaveValue("Borrador crítico que NO debe borrarse");
  });

  it("6. Respuesta tardía después de que una conversación nueva quedó seleccionada", async () => {
    mockSearchParams = new URLSearchParams("");
    const deferredMsg = createDeferred<Response>();

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                { id: "c-alpha", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" },
                { id: "c-beta", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation") {
        return deferredMsg.promise;
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/General c-alpha/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/Plantee su consulta jurídica/i), { target: { value: "Query Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    // Select c-beta
    fireEvent.click(screen.getByText(/General c-beta/i));

    deferredMsg.resolve(
      createJsonResponse({
        ok: true,
        data: {
          conversationId: "c-alpha",
          userMessageId: "u-a",
          assistantMessageId: "a-a",
          userTurnSequence: 1,
          assistantTurnSequence: 2,
          response: { assistantText: "Response Alpha", citations: [] },
          isReplay: false,
          completedAt: "2026-11-01T12:00:00Z",
        },
      })
    );

    await waitFor(() => {
      expect(screen.getByText(/General c-beta/i)).toBeInTheDocument();
    });

    expect(screen.queryByText("Query Alpha")).not.toBeInTheDocument();
    expect(screen.queryByText("Response Alpha")).not.toBeInTheDocument();
  });

  it("7. Error tardío de una conversación anterior no contamina conversación activa", async () => {
    mockSearchParams = new URLSearchParams("");
    const deferredError = createDeferred<Response>();

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                { id: "c-fail", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" },
                { id: "c-safe", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation") {
        return deferredError.promise;
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/General c-fail/i)).toBeInTheDocument();
    });

    // Send in c-fail
    fireEvent.change(screen.getByPlaceholderText(/Plantee su consulta jurídica/i), { target: { value: "Query to fail" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    // Switch to c-safe
    fireEvent.click(screen.getByText(/General c-safe/i));

    // Reject / error on c-fail
    deferredError.resolve(
      createJsonResponse({ ok: false, error: { code: "quota_exhausted", message: "Cuota agotada en c-fail" } }, 429)
    );

    await waitFor(() => {
      expect(screen.getByText(/General c-safe/i)).toBeInTheDocument();
    });

    // c-safe MUST NOT show the error banner!
    expect(screen.queryByText(/Límite de Cuota Alcanzado/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Cuota agotada en c-fail/i)).not.toBeInTheDocument();
  });

  it("8. Outcome unknown y preservación de idempotencia de la operación original", async () => {
    mockSearchParams = new URLSearchParams("");
    const capturedIdempotencyKeys: string[] = [];

    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-timeout", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation") {
        const headers = init?.headers as Record<string, string> | undefined;
        if (headers && headers["Idempotency-Key"]) {
          capturedIdempotencyKeys.push(headers["Idempotency-Key"]);
        }
        return Promise.resolve(
          createJsonResponse({ ok: false, error: { code: "provider_outcome_unknown", message: "Timeout" } }, 504)
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/General c-timeou/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta con resultado incierto" } });

    // Send first attempt
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText(/Resultado Incierto \(Timeout de Proveedor\)/i)).toBeInTheDocument();
      expect(screen.getByText(/no ejecuta reintentos automáticos/i)).toBeInTheDocument();
    });

    expect(capturedIdempotencyKeys).toHaveLength(1);
    const initialKey = capturedIdempotencyKeys[0];

    // Assert textarea still holds draft
    expect(screen.getByPlaceholderText(/Plantee su consulta jurídica/i)).toHaveValue("Consulta con resultado incierto");

    // Retry manually: MUST reuse the EXACT same idempotency key
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(capturedIdempotencyKeys).toHaveLength(2);
    });

    expect(capturedIdempotencyKeys[1]).toBe(initialKey);
  });

  it("9. Selección repetida y recarga de historial sin duplicar mensajes", async () => {
    mockSearchParams = new URLSearchParams("");

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-dup-test", projectId: null, scopeKind: "general", lastTurnSequence: 2, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                { id: "m-u1", turnSequence: 1, messageRole: "user", content: "Pregunta única", createdAt: "2026-11-01T10:00:00Z" },
                { id: "m-a1", turnSequence: 2, messageRole: "assistant", content: "Respuesta única", citations: [], createdAt: "2026-11-01T10:00:05Z" },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("Pregunta única")).toBeInTheDocument();
      expect(screen.getByText("Respuesta única")).toBeInTheDocument();
    });

    // Click the conversation item repeatedly
    const convBtn = screen.getByText(/General c-dup-t/i);
    fireEvent.click(convBtn);
    fireEvent.click(convBtn);
    fireEvent.click(convBtn);

    // Assert messages are rendered exactly once
    const userMsgs = screen.getAllByText("Pregunta única");
    const assistantMsgs = screen.getAllByText("Respuesta única");
    expect(userMsgs).toHaveLength(1);
    expect(assistantMsgs).toHaveLength(1);
  });

  it("10. Ninguna solicitud extra al proveedor causada por navegación entre ámbitos", async () => {
    mockSearchParams = new URLSearchParams("");
    let dispatchCallCount = 0;

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "p-nav", name: "Proyecto Nav", description: null, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-nav-gen", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-nav")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-nav-proj", projectId: "p-nav", scopeKind: "project", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation") {
        dispatchCallCount++;
        return Promise.resolve(createJsonResponse({ ok: true, data: {} }));
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/General c-nav-ge/i)).toBeInTheDocument();
    });

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    const generalTab = screen.getByRole("tab", { name: /General/i });

    // Rapid navigation back and forth across scopes
    fireEvent.click(projectTab);
    await waitFor(() => expect(screen.getByText(/Proyecto c-nav-pr/i)).toBeInTheDocument());

    fireEvent.click(generalTab);
    await waitFor(() => expect(screen.getByText(/General c-nav-ge/i)).toBeInTheDocument());

    fireEvent.click(projectTab);
    await waitFor(() => expect(screen.getByText(/Proyecto c-nav-pr/i)).toBeInTheDocument());

    fireEvent.click(generalTab);
    await waitFor(() => expect(screen.getByText(/General c-nav-ge/i)).toBeInTheDocument());

    // Absolutely zero LLM/provider dispatch calls triggered by navigation
    expect(dispatchCallCount).toBe(0);
  });

  it("11. Carga A-B-A con respuestas fuera de orden no sobrescribe historial reciente", async () => {
    mockSearchParams = new URLSearchParams("");

    let resolveFirstLoadA: ((value: Response) => void) | null = null;
    let resolveSecondLoadA: ((value: Response) => void) | null = null;
    let callIndexA = 0;

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                { id: "c-conv-a", projectId: null, scopeKind: "general", lastTurnSequence: 1, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" },
                { id: "c-conv-b", projectId: null, scopeKind: "general", lastTurnSequence: 1, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-conv-a/messages")) {
        callIndexA++;
        if (callIndexA === 1) {
          // First load for A: held pending to simulate high latency
          return new Promise<Response>((resolve) => {
            resolveFirstLoadA = resolve;
          });
        }
        // Second load for A: held for controlled resolution
        return new Promise<Response>((resolve) => {
          resolveSecondLoadA = resolve;
        });
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-conv-b/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                { id: "m-b1", turnSequence: 1, messageRole: "user", content: "Historial Conversación B", createdAt: "2026-11-01T10:00:00Z" },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    // Wait for conversations list to render
    await waitFor(() => {
      expect(screen.getByText(/General c-conv-a/i)).toBeInTheDocument();
      expect(screen.getByText(/General c-conv-b/i)).toBeInTheDocument();
    });

    // 1. Initial selection is c-conv-a; first load A is in flight
    expect(callIndexA).toBe(1);

    // 2. User switches to c-conv-b
    const convBtnB = screen.getByText(/General c-conv-b/i);
    fireEvent.click(convBtnB);
    await waitFor(() => {
      expect(screen.getByText("Historial Conversación B")).toBeInTheDocument();
    });

    // 3. User switches back to c-conv-a; second load A begins
    const convBtnA = screen.getByText(/General c-conv-a/i);
    fireEvent.click(convBtnA);

    await waitFor(() => {
      expect(callIndexA).toBe(2);
    });

    // 4. Second load A resolves FIRST with fresh messages
    if (resolveSecondLoadA) {
      (resolveSecondLoadA as (value: Response) => void)(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              { id: "m-a-fresh", turnSequence: 2, messageRole: "assistant", content: "Historial Reciente A (Gen 3)", citations: [], createdAt: "2026-11-01T10:05:00Z" },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );
    }

    await waitFor(() => {
      expect(screen.getByText("Historial Reciente A (Gen 3)")).toBeInTheDocument();
    });

    // 5. First load A (stale from Gen 1) arrives LATER with outdated content
    if (resolveFirstLoadA) {
      (resolveFirstLoadA as (value: Response) => void)(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              { id: "m-a-stale", turnSequence: 1, messageRole: "assistant", content: "Historial Obsoleto A (Gen 1)", citations: [], createdAt: "2026-11-01T10:00:00Z" },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );
    }

    // Wait a tick and verify: Stale response was discarded by generation guard!
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText("Historial Reciente A (Gen 3)")).toBeInTheDocument();
    expect(screen.queryByText("Historial Obsoleto A (Gen 1)")).not.toBeInTheDocument();
  });

  it("12. Reintento exacto tras 504 preserva clave de idempotencia original", async () => {
    mockSearchParams = new URLSearchParams("");
    const sentIdempotencyKeys: string[] = [];

    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-retry-504", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation") {
        const body = JSON.parse(String(init?.body)) as { idempotencyKey: string; messageText: string };
        sentIdempotencyKeys.push(body.idempotencyKey);

        if (sentIdempotencyKeys.length === 1) {
          // First attempt: timeout / unknown outcome
          return Promise.resolve(
            createJsonResponse(
              {
                ok: false,
                error: {
                  code: "provider_outcome_unknown",
                  message: "El proveedor excedió el tiempo límite de espera (504).",
                },
              },
              504
            )
          );
        }

        // Second attempt: replay succeeds
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "c-retry-504",
              userMessageId: "u-msg-1",
              userTurnSequence: 1,
              assistantMessageId: "a-msg-1",
              assistantTurnSequence: 2,
              response: { assistantText: "Respuesta de replay confirmada.", citations: [] },
              completedAt: "2026-11-01T10:02:00Z",
              isReplay: true,
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/General c-retry-/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    const sendButton = screen.getByRole("button", { name: /Enviar consulta/i });

    // Step 1: Dispatch first message
    fireEvent.change(textarea, { target: { value: "Consulta con latencia incierta" } });
    fireEvent.click(sendButton);

    // Assert: 504 warning banner is shown
    await waitFor(() => {
      expect(screen.getByText(/Resultado Incierto \(Timeout de Proveedor\)/i)).toBeInTheDocument();
    });
    expect(sentIdempotencyKeys).toHaveLength(1);
    const originalKey = sentIdempotencyKeys[0];

    // Assert: input text is preserved for manual retry
    expect((textarea as HTMLTextAreaElement).value).toBe("Consulta con latencia incierta");

    // Step 2: Retry with exact same text (without modification)
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(screen.getByText("Respuesta de replay confirmada.")).toBeInTheDocument();
    });

    // Assert: Second dispatch used the EXACT same idempotency key
    expect(sentIdempotencyKeys).toHaveLength(2);
    expect(sentIdempotencyKeys[1]).toBe(originalKey);

    // Assert: Replay banner is visible
    expect(screen.getByText(/Respuesta Idempotente \(Replay\)/i)).toBeInTheDocument();
  });

  it("13. Edición de mensaje tras 504 genera nueva clave de idempotencia", async () => {
    mockSearchParams = new URLSearchParams("");
    const sentRequests: Array<{ idempotencyKey: string; messageText: string }> = [];

    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-edit-504", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation") {
        const body = JSON.parse(String(init?.body)) as { idempotencyKey: string; messageText: string };
        sentRequests.push(body);

        if (sentRequests.length === 1) {
          return Promise.resolve(
            createJsonResponse(
              {
                ok: false,
                error: {
                  code: "provider_outcome_unknown",
                  message: "Timeout de proveedor (504).",
                },
              },
              504
            )
          );
        }

        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "c-edit-504",
              userMessageId: "u-msg-edited",
              userTurnSequence: 1,
              assistantMessageId: "a-msg-edited",
              assistantTurnSequence: 2,
              response: { assistantText: "Respuesta a consulta modificada.", citations: [] },
              completedAt: "2026-11-01T10:03:00Z",
              isReplay: false,
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/General c-edit-5/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    const sendButton = screen.getByRole("button", { name: /Enviar consulta/i });

    // Step 1: Dispatch original message
    fireEvent.change(textarea, { target: { value: "Consulta Original Incierta" } });
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(screen.getByText(/Resultado Incierto \(Timeout de Proveedor\)/i)).toBeInTheDocument();
    });
    expect(sentRequests).toHaveLength(1);
    const firstKey = sentRequests[0]?.idempotencyKey;

    // Step 2: User modifies the text before retrying
    fireEvent.change(textarea, { target: { value: "Consulta Corregida por el Usuario" } });

    // Modifying the message dismisses the stale error banner
    expect(screen.queryByText(/Resultado Incierto/i)).not.toBeInTheDocument();

    // Step 3: Send modified message
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(screen.getByText("Respuesta a consulta modificada.")).toBeInTheDocument();
    });

    // Assert: Second dispatch generated a NEW idempotency key to prevent key reuse with altered message
    expect(sentRequests).toHaveLength(2);
    expect(sentRequests[1]?.messageText).toBe("Consulta Corregida por el Usuario");
    expect(sentRequests[1]?.idempotencyKey).not.toBe(firstKey);
  });

  it("14. Resultado incierto y cambio de ámbito descarta borrador y aisla estado", async () => {
    mockSearchParams = new URLSearchParams("");

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "p-iso-1", name: "Proyecto Aislamiento", description: null, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-gen-iso", projectId: null, scopeKind: "general", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-iso-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-proj-iso", projectId: "p-iso-1", scopeKind: "project", lastTurnSequence: 0, lifecycleStatus: "active", createdAt: "2026-11-01", updatedAt: "2026-11-01" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation") {
        return Promise.resolve(
          createJsonResponse(
            {
              ok: false,
              error: {
                code: "provider_outcome_unknown",
                message: "Fallo temporal en General.",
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
      expect(screen.getByText(/General c-gen-is/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    const sendButton = screen.getByRole("button", { name: /Enviar consulta/i });

    // Step 1: In General scope, send message that results in 504
    fireEvent.change(textarea, { target: { value: "Borrador Incierto General" } });
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(screen.getByText(/Resultado Incierto/i)).toBeInTheDocument();
    });

    // Step 2: Switch to Project scope
    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    await waitFor(() => {
      expect(screen.getByText(/Proyecto c-proj-/i)).toBeInTheDocument();
    });

    // Assert: In Project scope, textarea is empty and General's 504 error banner is not displayed
    const projectTextarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect((projectTextarea as HTMLTextAreaElement).value).toBe("");
    expect(screen.queryByText(/Resultado Incierto/i)).not.toBeInTheDocument();

    // Step 3: Switch back to General scope
    const generalTab = screen.getByRole("tab", { name: /General/i });
    fireEvent.click(generalTab);

    await waitFor(() => {
      expect(screen.getByText(/General c-gen-is/i)).toBeInTheDocument();
    });

    // Assert: Draft was discarded by cross-scope transition rule; zero contamination
    const generalTextareaReturned = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect((generalTextareaReturned as HTMLTextAreaElement).value).toBe("");
  });
});
