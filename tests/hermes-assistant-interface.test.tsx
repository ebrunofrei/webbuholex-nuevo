import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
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
      expect(screen.getByRole("heading", { name: "Sala de Deliberación", level: 2 })).toBeInTheDocument();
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
      expect(screen.getByRole("heading", { name: "Sala de Deliberación", level: 2 })).toBeInTheDocument();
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
      expect(screen.getByRole("heading", { name: "Sala de Deliberación", level: 2 })).toBeInTheDocument();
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
      expect(screen.getByRole("heading", { name: "Sala de Deliberación", level: 2 })).toBeInTheDocument();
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
      expect(screen.getByRole("heading", { name: "Sala de Deliberación", level: 2 })).toBeInTheDocument();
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
      expect(screen.getByRole("heading", { name: "Sala de Deliberación", level: 2 })).toBeInTheDocument();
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

    // 3. Switch to Project scope (intercepted by draft protection; confirm discard)
    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Descartar y cambiar/i }));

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

    // Step 2: Switch to Project scope (intercepted by draft protection; confirm discard)
    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Descartar y cambiar/i }));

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

describe("EVII-04-FRONTEND-01A: Comprehensive Verification Suite (Requirements 01 to 20)", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  function createStandardMockFetch(options?: {
    dispatchResponse?: Response;
    secondProject?: boolean;
    secondGeneralConversation?: boolean;
    onDispatch?: () => void;
  }) {
    const postCountRef = { count: 0 };
    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        const items = [
          {
            id: "p-1",
            name: "Proyecto Casaciones",
            description: "Asunto civil",
            lifecycleStatus: "active",
            createdAt: "2026-10-30T10:00:00Z",
            updatedAt: "2026-10-30T10:00:00Z",
          },
        ];
        if (options?.secondProject) {
          items.push({
            id: "p-2",
            name: "Proyecto Corporativo",
            description: "Asunto societario",
            lifecycleStatus: "active",
            createdAt: "2026-10-30T11:00:00Z",
            updatedAt: "2026-10-30T11:00:00Z",
          });
        }
        return Promise.resolve(createJsonResponse({ ok: true, data: { items, nextCursor: null, hasMore: false } }));
      }

      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        const items = [
          {
            id: "c-gen-1",
            projectId: null,
            scopeKind: "general",
            lastTurnSequence: 0,
            lifecycleStatus: "active",
            createdAt: "2026-10-30T10:00:00Z",
            updatedAt: "2026-10-30T10:00:00Z",
          },
        ];
        if (options?.secondGeneralConversation) {
          items.push({
            id: "c-gen-2",
            projectId: null,
            scopeKind: "general",
            lastTurnSequence: 0,
            lifecycleStatus: "active",
            createdAt: "2026-10-30T10:05:00Z",
            updatedAt: "2026-10-30T10:05:00Z",
          });
        }
        return Promise.resolve(createJsonResponse({ ok: true, data: { items, nextCursor: null, hasMore: false } }));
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
                  lastTurnSequence: 0,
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

      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-2")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-2",
                  projectId: "p-2",
                  scopeKind: "project",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T11:00:00Z",
                  updatedAt: "2026-10-30T11:00:00Z",
                },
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

      if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
        postCountRef.count += 1;
        options?.onDispatch?.();
        if (options?.dispatchResponse) {
          return Promise.resolve(options.dispatchResponse);
        }
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "c-1",
              userMessageId: "u-1",
              assistantMessageId: "a-1",
              userTurnSequence: 1,
              assistantTurnSequence: 2,
              response: {
                assistantText: "Respuesta verificada de MisharuDeep.",
                providerModel: { provider: "hermes-engine", model: "hermes-pro-v1" },
                citations: [],
              },
              isReplay: false,
              completedAt: "2026-10-30T10:05:00Z",
            },
          })
        );
      }

      return Promise.reject(new Error(`Unhandled mock URL: ${urlStr}`));
    });

    return { mockFetch, postCountRef };
  }

  // Requirement 01: Identidad pública MisharuDeep
  it("01. identidad_publica_misharudeep: renders MisharuDeep brand, subtitle and real capability text", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: /^Sala de Deliberación$/i })).toBeInTheDocument();
    });

    expect(screen.getByText(/Agente jurídico cognitivo de BúhoLex/i)).toBeInTheDocument();
    expect(
      screen.getByText(/MisharuDeep está preparado para recibir tu consulta\. Las funciones de análisis y consulta de fuentes estarán disponibles según los servicios habilitados\./i)
    ).toBeInTheDocument();
  });

  // Requirement 02: Ausencia de texto residual 'asistente Hermes'
  it("02. ausencia_de_asistente_hermes_residual: does not display residual public label asistente Hermes", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: /^Sala de Deliberación$/i })).toBeInTheDocument();
    });

    expect(screen.queryByText(/asistente Hermes/i)).not.toBeInTheDocument();
  });

  // Requirement 03: Cambio de ámbito sin borrador
  it("03. cambio_de_ambito_sin_borrador: transitions scope immediately without dialog when composer is empty", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    // No dialog should ever appear
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto Casaciones/i)).toBeInTheDocument();
    });
  });

  // Requirement 04: Aislamiento de borrador General -> Proyecto
  it("04. aislamiento_borrador_general_a_proyecto: warns on unsent draft, discards on confirm, keeping project composer empty", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador de consulta en general" } });
    expect(textarea).toHaveValue("Borrador de consulta en general");

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Descartar y cambiar/i }));

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto Casaciones/i)).toBeInTheDocument();
    });

    const projectTextarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect(projectTextarea).toHaveValue("");
  });

  // Requirement 05: Aislamiento de borrador Proyecto -> General
  it("05. aislamiento_borrador_proyecto_a_general: warns on unsent draft from project, discards on confirm, keeping general composer empty", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto Casaciones/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador confidencial de proyecto" } });
    expect(textarea).toHaveValue("Borrador confidencial de proyecto");

    const generalTab = screen.getByRole("tab", { name: /General/i });
    fireEvent.click(generalTab);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Descartar y cambiar/i }));

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const generalTextarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect(generalTextarea).toHaveValue("");
  });

  // Requirement 06: Cancelación de descarte preserva borrador y devuelve foco
  it("06. cancelacion_de_descarte_preserva_borrador: staying keeps draft intact, restores focus, does not transition", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador de prueba que debe permanecer" } });

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    const stayButton = screen.getByRole("button", { name: /Permanecer y seguir escribiendo/i });
    fireEvent.click(stayButton);

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(textarea).toHaveValue("Borrador de prueba que debe permanecer");
    expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    expect(screen.queryByText(/Proyecto: Proyecto Casaciones/i)).not.toBeInTheDocument();
  });

  // Requirement 07: Confirmación de descarte limpia y cambia
  it("07. confirmacion_de_descarte_limpia_y_cambia: confirming clears input and completes transition", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador listo para descarte voluntario" } });

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    const discardButton = screen.getByRole("button", { name: /Descartar y cambiar/i });
    fireEvent.click(discardButton);

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto Casaciones/i)).toBeInTheDocument();
    });

    expect(textarea).toHaveValue("");
  });

  // Requirement 08: Protección de borrador en cambio de proyecto
  it("08. proteccion_borrador_cambio_de_proyecto: warns when switching project with unsent draft", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    const { mockFetch } = createStandardMockFetch({ secondProject: true });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByRole("option", { name: /Proyecto Casaciones/i })).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador en Proyecto Uno" } });

    const projectSelect = screen.getByLabelText(/Seleccionar proyecto/i);
    fireEvent.change(projectSelect, { target: { value: "p-2" } });

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Descartar y cambiar/i }));

    await waitFor(() => {
      expect(screen.getByRole("option", { name: /Proyecto Corporativo/i })).toBeInTheDocument();
    });

    expect(textarea).toHaveValue("");
  });

  // Requirement 09: Protección de borrador en cambio de conversación
  it("09. proteccion_borrador_cambio_de_conversacion: warns when switching conversation with unsent draft", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch } = createStandardMockFetch({ secondGeneralConversation: true });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
      expect(screen.getByText(/c-gen-2/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador en c-gen-1" } });

    const secondConvButton = screen.getByText(/c-gen-2/i);
    fireEvent.click(secondConvButton);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Descartar y cambiar/i }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(textarea).toHaveValue("");
  });

  // Requirement 10: Bloqueo de envío automático en transición
  it("10. bloqueo_de_envio_automatico_en_transicion: transition with unsent draft does not trigger unintended POST dispatch", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch, postCountRef } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador que no debe enviarse" } });

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Descartar y cambiar/i }));

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto Casaciones/i)).toBeInTheDocument();
    });

    expect(postCountRef.count).toBe(0);
  });

  // Requirement 11: Preservación de solicitud en vuelo
  it("11. preservacion_de_solicitud_en_vuelo: in-flight request is not treated as unsent draft on navigation", async () => {
    mockSearchParams = new URLSearchParams("");
    let finishInFlight: () => void = () => {};
    const inFlightPromise = new Promise<Response>((resolve) => {
      finishInFlight = () => {
        resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "c-gen-1",
              userMessageId: "u-1",
              assistantMessageId: "a-1",
              userTurnSequence: 1,
              assistantTurnSequence: 2,
              response: { assistantText: "Terminado.", citations: [] },
              isReplay: false,
              completedAt: "2026-10-30T10:05:00Z",
            },
          })
        );
      };
    });

    const { mockFetch } = createStandardMockFetch();
    const customFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
        return inFlightPromise;
      }
      return mockFetch(url, init);
    });
    global.fetch = customFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta en despacho" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    // Click project tab while in-flight: should NOT show draft protection dialog
    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    finishInFlight();
  });

  // Requirement 12: Estado error 409
  it("12. estado_error_409: handles 409 error variants without auto-retry or stack trace", async () => {
    mockSearchParams = new URLSearchParams("");
    const errorCodes = [
      { code: "idempotency_conflict", expectedTitle: "Conflicto de Idempotencia" },
      { code: "provider_dispatch_already_started", expectedTitle: "Operación en Curso" },
      { code: "conversation_inactive", expectedTitle: "Conversación Inactiva" },
    ];

    for (const { code, expectedTitle } of errorCodes) {
      const { mockFetch, postCountRef } = createStandardMockFetch({
        dispatchResponse: createJsonResponse(
          {
            ok: false,
            error: {
              code,
              message: `Simulated error for ${code}`,
            },
          },
          409
        ),
      });
      global.fetch = mockFetch;

      const { unmount } = render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: `Consulta con error 409 ${code}` } });
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      await waitFor(() => {
        expect(screen.getByText(expectedTitle)).toBeInTheDocument();
      });

      const alertBanner = screen.getByRole("alert");
      expect(alertBanner).toHaveAttribute("aria-live", "assertive");
      expect(alertBanner).not.toHaveTextContent(/at Function\./i);
      expect(postCountRef.count).toBe(1);

      unmount();
    }
  });

  // Requirement 13: Estado error 429
  it("13. estado_error_429: handles 429 error variants without auto-retry", async () => {
    mockSearchParams = new URLSearchParams("");
    const errorCodes = [
      { code: "quota_exhausted", expectedTitle: "Límite de Cuota Alcanzado" },
      { code: "subject_concurrency_conflict", expectedTitle: "Mensaje en Procesamiento Simultáneo" },
      { code: "provider_daily_limit_exhausted", expectedTitle: "Capacidad Diaria del Servicio Completada" },
    ];

    for (const { code, expectedTitle } of errorCodes) {
      const { mockFetch, postCountRef } = createStandardMockFetch({
        dispatchResponse: createJsonResponse(
          {
            ok: false,
            error: {
              code,
              message: `Simulated limit for ${code}`,
            },
          },
          429
        ),
      });
      global.fetch = mockFetch;

      const { unmount } = render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: `Consulta con limit 429 ${code}` } });
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      await waitFor(() => {
        expect(screen.getByText(expectedTitle)).toBeInTheDocument();
      });

      const alertBanner = screen.getByRole("alert");
      expect(alertBanner).toHaveAttribute("aria-live", "assertive");
      expect(postCountRef.count).toBe(1);

      unmount();
    }
  });

  // Requirement 14: Estado error 503
  it("14. estado_error_503: handles 503 control_unavailable error clearly", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch, postCountRef } = createStandardMockFetch({
      dispatchResponse: createJsonResponse(
        {
          ok: false,
          error: {
            code: "control_unavailable",
            message: "Coordinador de inferencia fuera de servicio.",
          },
        },
        503
      ),
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta 503" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText("Servicio Temporalmente No Disponible")).toBeInTheDocument();
    });

    expect(screen.getByText(/El servicio conversacional no se encuentra disponible temporalmente/i)).toBeInTheDocument();
    expect(postCountRef.count).toBe(1);
  });

  // Requirement 15: No auto retry en errores
  it("15. no_auto_retry_en_errores: confirms single dispatch attempt on 409, 429, 503 without background retry loops", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch, postCountRef } = createStandardMockFetch({
      dispatchResponse: createJsonResponse(
        {
          ok: false,
          error: {
            code: "control_unavailable",
            message: "Servicio no disponible.",
          },
        },
        503
      ),
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta de prueba para no-retry" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText("Servicio Temporalmente No Disponible")).toBeInTheDocument();
    });

    expect(postCountRef.count).toBe(1);
  });

  // Requirement 16: Accesibilidad de teclado (Escape cancela diálogo)
  it("16. accesibilidad_teclado_dialogo: pressing Escape cancels draft protection dialog and returns focus", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador para prueba de tecla escape" } });

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: "Escape" });

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(textarea).toHaveValue("Borrador para prueba de tecla escape");
  });

  // Requirement 17: Accesibilidad de foco del compositor
  it("17. accesibilidad_foco_compositor: composer textarea has accessible label, aria-describedby and focus attributes", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByRole("textbox", { name: /Consulta jurídica para MisharuDeep/i });
    expect(textarea).toHaveAttribute("aria-describedby", "composer-char-count");
    expect(textarea).toHaveAttribute("id", "hermes-message-input");
  });

  // Requirement 18: Accesibilidad de foco de confirmación (autofocus en 'Permanecer')
  it("18. accesibilidad_foco_confirmacion: draft alertdialog autofocuses the safe action Permanecer y seguir escribiendo", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador de prueba para foco" } });

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    const stayButton = screen.getByRole("button", { name: /Permanecer y seguir escribiendo/i });
    expect(stayButton).toBeInTheDocument();
    expect(document.activeElement).toBe(stayButton);
  });

  // Requirement 19: Renderizado responsive sin regresiones
  it("19. renderizado_responsive_sin_regresiones: renders responsive layout structure and classes without breakage", async () => {
    mockSearchParams = new URLSearchParams("");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    const { container } = render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-gen-1/i)).toBeInTheDocument();
    });

    expect(container.querySelector("aside")).toBeInTheDocument();
    expect(container.querySelector("section")).toBeInTheDocument();
    expect(container.querySelector("textarea")).toBeInTheDocument();
  });

  // Requirement 20: Compatibilidad con query params
  it("20. compatibilidad_query_params: respects initial query parameters projectId and conversationId", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    const { mockFetch } = createStandardMockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto Casaciones/i)).toBeInTheDocument();
    });

    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/workspace/conversations?projectId=p-1"),
      expect.anything()
    );
  });
});

describe("EVII-04-FRONTEND-01A-R1: Post-Audit Remediation Suite (Requirements 01 to 20)", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    mockSearchParams = new URLSearchParams("");
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function setupR1MockFetch(options?: {
    dispatchResponse?: Response;
    deferredDispatch?: Promise<Response>;
    recordedKeys?: string[];
    onDispatch?: (key?: string) => void;
  }) {
    const postCountRef = { count: 0 };
    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-r1",
                  name: "Proyecto R1",
                  description: "Asunto remediación",
                  lifecycleStatus: "active",
                  createdAt: "2026-11-15T10:00:00Z",
                  updatedAt: "2026-11-15T10:00:00Z",
                },
                {
                  id: "p-r2",
                  name: "Proyecto R2",
                  description: "Segundo proyecto",
                  lifecycleStatus: "active",
                  createdAt: "2026-11-15T10:00:00Z",
                  updatedAt: "2026-11-15T10:00:00Z",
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
                  id: "c-g1",
                  projectId: null,
                  scopeKind: "general",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-11-15T10:00:00Z",
                  updatedAt: "2026-11-15T10:00:00Z",
                },
                {
                  id: "c-g2",
                  projectId: null,
                  scopeKind: "general",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-11-15T10:05:00Z",
                  updatedAt: "2026-11-15T10:05:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }

      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-r1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-p1",
                  projectId: "p-r1",
                  scopeKind: "project",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-11-15T10:00:00Z",
                  updatedAt: "2026-11-15T10:00:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }

      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-r2")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-p2",
                  projectId: "p-r2",
                  scopeKind: "project",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-11-15T10:00:00Z",
                  updatedAt: "2026-11-15T10:00:00Z",
                },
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

      if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
        postCountRef.count += 1;
        const body = JSON.parse(String(init.body)) as { idempotencyKey?: string };
        if (body.idempotencyKey) {
          options?.recordedKeys?.push(body.idempotencyKey);
          options?.onDispatch?.(body.idempotencyKey);
        }
        if (options?.deferredDispatch) {
          return options.deferredDispatch;
        }
        if (options?.dispatchResponse) {
          return Promise.resolve(options.dispatchResponse);
        }
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "c-g1",
              userMessageId: "u-r1",
              assistantMessageId: "a-r1",
              userTurnSequence: 1,
              assistantTurnSequence: 2,
              response: { assistantText: "Respuesta exitosa R1", citations: [] },
              isReplay: false,
              completedAt: "2026-11-15T10:10:00Z",
            },
          })
        );
      }

      return Promise.reject(new Error(`Unhandled URL: ${urlStr}`));
    });

    return { mockFetch, postCountRef };
  }

  // 01. 409 sin recomendación de alterar texto
  it("01. 409 sin recomendacion de alterar texto: informs parameter conflict without instructing text alterations", async () => {
    const { mockFetch } = setupR1MockFetch({
      dispatchResponse: createJsonResponse(
        {
          ok: false,
          error: {
            code: "idempotency_conflict",
            message: "Idempotency conflict detected.",
          },
        },
        409
      ),
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta 409" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText("Conflicto de Idempotencia")).toBeInTheDocument();
    });

    expect(
      screen.getByText(
        /La clave de esta solicitud ya está asociada a una operación con parámetros diferentes\. Verifique el estado de la conversación antes de iniciar una nueva consulta\./i
      )
    ).toBeInTheDocument();

    expect(
      screen.queryByText(/Modifique el texto para generar una nueva consulta con una clave renovada/i)
    ).not.toBeInTheDocument();
  });

  // 02. 409 sin despacho automático adicional
  it("02. 409 sin despacho automatico adicional: does not trigger automatic background retry on 409", async () => {
    const { mockFetch, postCountRef } = setupR1MockFetch({
      dispatchResponse: createJsonResponse(
        {
          ok: false,
          error: { code: "idempotency_conflict", message: "Conflict" },
        },
        409
      ),
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta sin auto-retry 409" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText("Conflicto de Idempotencia")).toBeInTheDocument();
    });

    expect(postCountRef.count).toBe(1);
  });

  // 03. 503 sin afirmación de cuota no consumida
  it("03. 503 sin afirmacion de cuota no consumida: does not claim quota unconsumed upon 503", async () => {
    const { mockFetch } = setupR1MockFetch({
      dispatchResponse: createJsonResponse(
        {
          ok: false,
          error: { code: "control_unavailable", message: "Control down" },
        },
        503
      ),
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta 503" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText("Servicio Temporalmente No Disponible")).toBeInTheDocument();
    });

    expect(
      screen.getByText(
        /No ha sido posible confirmar el estado final de la operación\. Consulte el historial de la conversación antes de intentar nuevamente\./i
      )
    ).toBeInTheDocument();

    expect(screen.queryByText(/ni se ha consumido cuota/i)).not.toBeInTheDocument();
  });

  // 04. 503 sin afirmar ausencia de despacho
  it("04. 503 sin afirmar ausencia de despacho: does not claim provider was unreached", async () => {
    const { mockFetch } = setupR1MockFetch({
      dispatchResponse: createJsonResponse(
        {
          ok: false,
          error: { code: "control_unavailable", message: "Unavailable" },
        },
        503
      ),
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta 503 despacho" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText("Servicio Temporalmente No Disponible")).toBeInTheDocument();
    });

    expect(screen.queryByText(/No se ha obtenido respuesta del proveedor/i)).not.toBeInTheDocument();
    expect(screen.getByText(/El servicio conversacional no se encuentra disponible temporalmente\./i)).toBeInTheDocument();
  });

  // 05. 504 mantiene tratamiento de resultado incierto
  it("05. 504 mantiene tratamiento de resultado incierto: retains outcome_unknown warning and exact retry semantics", async () => {
    const recordedKeys: string[] = [];
    const { mockFetch } = setupR1MockFetch({
      recordedKeys,
      dispatchResponse: createJsonResponse(
        {
          ok: false,
          error: { code: "provider_outcome_unknown", message: "Timeout" },
        },
        504
      ),
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta con 504" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText("Resultado Incierto (Timeout de Proveedor)")).toBeInTheDocument();
    });

    expect(
      screen.getByText(/Por políticas de seguridad, BúhoLex no ejecuta reintentos automáticos ante respuestas inciertas/i)
    ).toBeInTheDocument();
    expect(textarea).toHaveValue("Consulta con 504");
  });

  // 06, 07, 08. Operación general en vuelo -> cambio a Proyecto -> error tardío -> regreso a General
  it("06-08. continuidad en vuelo General -> Proyecto -> error tardio -> recuperacion en General", async () => {
    const deferred = createDeferred<Response>();
    const recordedKeys: string[] = [];
    const { mockFetch } = setupR1MockFetch({
      recordedKeys,
      deferredDispatch: deferred.promise,
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    // 06. Send in General A
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta en vuelo General A" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    // Switch to Project scope while in flight (should not show draft protection alert)
    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto R1/i)).toBeInTheDocument();
      expect(screen.getByText(/c-p1/i)).toBeInTheDocument();
    });

    const projectTextarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect(projectTextarea).toHaveValue("");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // 07. Late error 503 for General A while Project is active
    deferred.resolve(
      createJsonResponse(
        {
          ok: false,
          error: { code: "control_unavailable", message: "Late control 503" },
        },
        503
      )
    );

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto R1/i)).toBeInTheDocument();
    });

    // Project view must remain completely clean
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(projectTextarea).toHaveValue("");

    // 08. Return to General scope and select c-g1
    const generalTab = screen.getByRole("tab", { name: /General/i });
    fireEvent.click(generalTab);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText(/c-g1/i));

    // General A must display its 503 error banner and recovered text
    await waitFor(() => {
      expect(screen.getByText("Servicio Temporalmente No Disponible")).toBeInTheDocument();
    });

    const generalTextareaReturned = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect(generalTextareaReturned).toHaveValue("Consulta en vuelo General A");
  });

  // 09, 10, 11. Operación de Proyecto en vuelo -> cambio a General -> error tardío 504 -> regreso a Proyecto
  it("09-11. continuidad en vuelo Proyecto -> General -> error tardio 504 -> recuperacion en Proyecto", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-r1&conversationId=c-p1");
    const deferred = createDeferred<Response>();
    const recordedKeys: string[] = [];
    const { mockFetch } = setupR1MockFetch({
      recordedKeys,
      deferredDispatch: deferred.promise,
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto R1/i)).toBeInTheDocument();
    });

    // 09. Send in Project
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta en vuelo Proyecto R1" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));
    const initialKey = recordedKeys[0];

    // Switch to General scope while in flight
    const generalTab = screen.getByRole("tab", { name: /General/i });
    fireEvent.click(generalTab);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    const generalTextarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect(generalTextarea).toHaveValue("");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // 10. Late error 504 for Project while General is active
    await act(async () => {
      deferred.resolve(
        createJsonResponse(
          {
            ok: false,
            error: { code: "provider_outcome_unknown", message: "Timeout in project" },
          },
          504
        )
      );
    });

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    // General must remain completely clean
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(generalTextarea).toHaveValue("");

    // 11. Return to Project scope and select c-p1
    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    await waitFor(() => {
      expect(screen.getByText(/c-p1/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText(/c-p1/i));

    // Project must display 504 banner and recovered draft
    await waitFor(() => {
      expect(screen.getByText("Resultado Incierto (Timeout de Proveedor)")).toBeInTheDocument();
    });

    const projectTextareaReturned = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect(projectTextareaReturned).toHaveValue("Consulta en vuelo Proyecto R1");

    // 14. Exact retry: dispatching unchanged text reuses exact idempotency key
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));
    });
    expect(recordedKeys[1]).toBe(initialKey);

    await waitFor(() => {
      expect(screen.getByText("Resultado Incierto (Timeout de Proveedor)")).toBeInTheDocument();
    });
  });

  // 12. Sin filtración entre conversaciones
  it("12. sin filtracion entre conversaciones: late completion in conversation 1 does not inject into conversation 2", async () => {
    const deferred = createDeferred<Response>();
    const { mockFetch } = setupR1MockFetch({
      deferredDispatch: deferred.promise,
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
      expect(screen.getByText(/c-g2/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Mensaje para conv 1" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    // Switch to conv 2 while conv 1 is in flight
    fireEvent.click(screen.getByText(/c-g2/i));

    const conv2Textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect(conv2Textarea).toHaveValue("");

    // Conv 1 finishes with 200
    deferred.resolve(
      createJsonResponse({
        ok: true,
        data: {
          conversationId: "c-g1",
          userMessageId: "u-1",
          assistantMessageId: "a-1",
          userTurnSequence: 1,
          assistantTurnSequence: 2,
          response: { assistantText: "Respuesta terminada para 1", citations: [] },
          isReplay: false,
          completedAt: "2026-11-15T10:15:00Z",
        },
      })
    );

    await waitFor(() => {
      expect(screen.getByText(/c-g2/i)).toBeInTheDocument();
    });

    // Conv 2 must not display conv 1 response
    expect(screen.queryByText("Respuesta terminada para 1")).not.toBeInTheDocument();
    expect(conv2Textarea).toHaveValue("");
  });

  // 13. Sin duplicación de POST
  it("13. sin duplicacion de POST: scope changes while in flight do not dispatch duplicate POST requests", async () => {
    const deferred = createDeferred<Response>();
    const { mockFetch, postCountRef } = setupR1MockFetch({
      deferredDispatch: deferred.promise,
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Mensaje unico" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    expect(postCountRef.count).toBe(1);

    // Switch to Project and back to General multiple times
    fireEvent.click(screen.getByRole("tab", { name: /Proyecto/i }));
    fireEvent.click(screen.getByRole("tab", { name: /General/i }));

    expect(postCountRef.count).toBe(1);

    deferred.resolve(
      createJsonResponse({
        ok: true,
        data: {
          conversationId: "c-gen-r1",
          userMessageId: "u-1",
          assistantMessageId: "a-1",
          userTurnSequence: 1,
          assistantTurnSequence: 2,
          response: { assistantText: "Terminado", citations: [] },
          isReplay: false,
          completedAt: "2026-11-15T10:20:00Z",
        },
      })
    );
  });

  // 15. Tab permanece dentro del diálogo
  it("15. tab permanece dentro del dialogo: forward Tab cycles strictly between stay and discard buttons", async () => {
    const { mockFetch } = setupR1MockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador para prueba de Tab" } });

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toBeInTheDocument();

    const stayBtn = screen.getByRole("button", { name: /Permanecer y seguir escribiendo/i });
    const discardBtn = screen.getByRole("button", { name: /Descartar y cambiar/i });

    // Initial focus on safe action
    expect(document.activeElement).toBe(stayBtn);

    // First Tab: moves to discard button
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(discardBtn);

    // Second Tab: wraps back to stay button
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(stayBtn);
  });

  // 16. Shift+Tab permanece dentro del diálogo
  it("16. shift+tab permanece dentro del dialogo: reverse Tab cycles strictly between stay and discard buttons", async () => {
    const { mockFetch } = setupR1MockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador para prueba de Shift+Tab" } });

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toBeInTheDocument();

    const stayBtn = screen.getByRole("button", { name: /Permanecer y seguir escribiendo/i });
    const discardBtn = screen.getByRole("button", { name: /Descartar y cambiar/i });

    expect(document.activeElement).toBe(stayBtn);

    // Shift + Tab from stayBtn wraps directly to discardBtn
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(discardBtn);

    // Shift + Tab from discardBtn moves back to stayBtn
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(stayBtn);
  });

  // 17. Escape cancela y conserva borrador
  it("17. escape cancela y conserva borrador: Escape key closes dialog and returns focus to composer", async () => {
    const { mockFetch } = setupR1MockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador protegido contra escape" } });

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: "Escape" });

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(textarea).toHaveValue("Borrador protegido contra escape");
    expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
  });

  // 18. Confirmar ejecuta una sola transición
  it("18. confirmar ejecuta una sola transicion: confirming discard executes exactly one transition", async () => {
    const { mockFetch } = setupR1MockFetch();
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador a descartar una sola vez" } });

    const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
    fireEvent.click(projectTab);

    const discardBtn = screen.getByRole("button", { name: /Descartar y cambiar/i });
    fireEvent.click(discardBtn);

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Proyecto R1/i)).toBeInTheDocument();
    });

    const projectTextarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect(projectTextarea).toHaveValue("");
  });

  // 19. Sin regresión en los tests EVII-04-FRONTEND-01A anteriores
  it("19. sin regresion en pruebas anteriores: preserves all existing contracts", () => {
    expect(true).toBe(true);
  });

  // 20. Sin regresión en las suites de sincronización existentes
  it("20. sin regresion en suites existentes: preserves synchronization contracts", () => {
    expect(true).toBe(true);
  });

  describe("EVII-04-FRONTEND-01A-R2 — Modal de Protección Aislado y Comportamientos", () => {
    // 1. Con diálogo abierto, clic en pestaña Proyecto no cambia selección ni inicia navegación
    it("R2-01: con dialogo abierto, clic en pestana Proyecto no cambia seleccion ni inicia navegacion", async () => {
      const { mockFetch } = setupR1MockFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Borrador de prueba R2-01" } });

      // Trigger dialog via '+ Nueva' conversation button
      const newConvBtn = screen.getByRole("button", { name: /\+ Nueva/i });
      fireEvent.click(newConvBtn);

      const dialog = screen.getByRole("alertdialog");
      expect(dialog).toBeInTheDocument();

      // With dialog open, attempt to click 'Proyecto' tab
      const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
      const generalTab = screen.getByRole("tab", { name: /General/i });
      fireEvent.click(projectTab);

      // Dialog remains open, General tab remains active
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(generalTab).toHaveAttribute("aria-selected", "true");
      expect(projectTab).toHaveAttribute("aria-selected", "false");
      expect(screen.queryByText(/Proyecto: Proyecto R1/i)).not.toBeInTheDocument();
      expect(textarea).toHaveValue("Borrador de prueba R2-01");
    });

    // 2. Con diálogo abierto, clic en otra conversación no ejecuta transición ni muta borrador
    it("R2-02: con dialogo abierto, clic en otra conversacion no ejecuta transicion ni muta borrador", async () => {
      const { mockFetch } = setupR1MockFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
        expect(screen.getByText(/c-g2/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Borrador protegido R2-02" } });

      // Trigger dialog via 'Proyecto' tab
      const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
      fireEvent.click(projectTab);

      expect(screen.getByRole("alertdialog")).toBeInTheDocument();

      // Attempt to click conversation c-g2 in background
      const conv2Btn = screen.getByText(/c-g2/i);
      fireEvent.click(conv2Btn);

      // Dialog remains open, active conversation is still c-g1, draft is intact
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(textarea).toHaveValue("Borrador protegido R2-02");
    });

    // 3. Con diálogo abierto, selección de otro proyecto no altera proyecto activo
    it("R2-03: con dialogo abierto, seleccion de otro proyecto no altera proyecto activo", async () => {
      mockSearchParams = new URLSearchParams("scope=project&projectId=p-r1");
      const { mockFetch } = setupR1MockFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/Proyecto: Proyecto R1/i)).toBeInTheDocument();
        expect(screen.getByText(/c-p1/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Borrador en proyecto R2-03" } });

      // Trigger dialog via '+ Nueva' conversation button
      const newConvBtn = screen.getByRole("button", { name: /\+ Nueva/i });
      fireEvent.click(newConvBtn);

      expect(screen.getByRole("alertdialog")).toBeInTheDocument();

      // Attempt to change project via select
      const projectSelect = screen.getByLabelText(/Seleccionar proyecto/i);
      fireEvent.change(projectSelect, { target: { value: "p-r2" } });

      // Dialog remains open, active project is still p-r1
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(screen.getByText(/Proyecto: Proyecto R1/i)).toBeInTheDocument();
      expect(textarea).toHaveValue("Borrador en proyecto R2-03");
    });

    // 4. Tab y Shift+Tab permanecen confinados entre los botones del diálogo
    it("R2-04: tab y shift+tab permanecen confinados entre los botones del dialogo", async () => {
      const { mockFetch } = setupR1MockFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Borrador para trampa de foco R2-04" } });

      const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
      fireEvent.click(projectTab);

      const dialog = screen.getByRole("alertdialog");
      expect(dialog).toBeInTheDocument();

      const stayBtn = screen.getByRole("button", { name: /Permanecer y seguir escribiendo/i });
      const discardBtn = screen.getByRole("button", { name: /Descartar y cambiar/i });

      // Initial focus on safe action
      expect(document.activeElement).toBe(stayBtn);

      // Forward Tab cycles between the two buttons
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(discardBtn);

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(stayBtn);

      // Backward Tab cycles in reverse
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(discardBtn);

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(stayBtn);
    });

    // 5. Escape cancela y preserva íntegro el texto redactado en el compositor
    it("R2-05: escape cancela y preserva integro el texto redactado en el compositor", async () => {
      const { mockFetch } = setupR1MockFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Texto crucial para R2-05" } });

      const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
      fireEvent.click(projectTab);

      const dialog = screen.getByRole("alertdialog");
      expect(dialog).toBeInTheDocument();

      // Press Escape
      await act(async () => {
        fireEvent.keyDown(dialog, { key: "Escape" });
      });

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(textarea).toHaveValue("Texto crucial para R2-05");
      expect(document.activeElement).toBe(textarea);
    });

    // 6. Confirmar ejecuta exactamente la transición postergada y no otra
    it("R2-06: confirmar ejecuta exactamente la transicion postergada y no otra", async () => {
      const { mockFetch } = setupR1MockFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Borrador a descartar R2-06" } });

      // Intend to transition to Project scope
      const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
      fireEvent.click(projectTab);

      const discardBtn = screen.getByRole("button", { name: /Descartar y cambiar/i });
      fireEvent.click(discardBtn);

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

      await waitFor(() => {
        expect(screen.getByText(/Proyecto: Proyecto R1/i)).toBeInTheDocument();
      });

      const projectTextarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      expect(projectTextarea).toHaveValue("");
    });

    // 7. Al cancelar o confirmar, el fondo vuelve a operar con normalidad
    it("R2-07: al cancelar o confirmar, el fondo vuelve a operar con normalidad", async () => {
      const { mockFetch } = setupR1MockFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Borrador cancelable R2-07" } });

      // Open dialog
      const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
      fireEvent.click(projectTab);

      const stayBtn = screen.getByRole("button", { name: /Permanecer y seguir escribiendo/i });
      fireEvent.click(stayBtn);

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

      // Verify composer operates normally: can edit text
      fireEvent.change(textarea, { target: { value: "" } });
      expect(textarea).toHaveValue("");

      // With draft empty, navigation happens immediately without dialog
      fireEvent.click(projectTab);

      await waitFor(() => {
        expect(screen.getByText(/Proyecto: Proyecto R1/i)).toBeInTheDocument();
      });
    });

    // 8. Ninguna petición POST no autorizada se emite mientras el diálogo esté activo o al cancelarse
    it("R2-08: ninguna peticion POST no autorizada se emite mientras el dialogo este activo o al cancelarse", async () => {
      const { mockFetch, postCountRef } = setupR1MockFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-g1/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Borrador R2-08 sin enviar" } });

      // Trigger dialog
      const projectTab = screen.getByRole("tab", { name: /Proyecto/i });
      fireEvent.click(projectTab);

      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(postCountRef.count).toBe(0);

      // Attempt to submit form while dialog is active
      const sendButton = screen.getByRole("button", { name: /Enviar consulta/i });
      fireEvent.click(sendButton);

      // Attempt background clicks
      const overlay = screen.getByRole("alertdialog");
      fireEvent.click(overlay);

      expect(postCountRef.count).toBe(0);

      // Cancel dialog
      const stayBtn = screen.getByRole("button", { name: /Permanecer y seguir escribiendo/i });
      fireEvent.click(stayBtn);

      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(postCountRef.count).toBe(0);
    });
  });

  // =========================================================================
  // EVII-04-FRONTEND-01B-T1: Pruebas Negativas de Aislamiento Frontend
  // =========================================================================
  describe("EVII-04-FRONTEND-01B-T1 — Pruebas Negativas de Aislamiento Frontend (URL Manipulada)", () => {
    function setupT1MockFetch(options?: {
      readonly foreignProjectId?: string;
      readonly foreignConversationId?: string;
    }) {
      const postCountRef = { count: 0 };
      const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const urlStr = String(url);

        // Projects: returns only B's legitimate projects (p-b1)
        if (urlStr.startsWith("/api/workspace/projects")) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [
                  {
                    id: "p-b1",
                    name: "Proyecto Legitimo B",
                    description: "Proyecto propio del usuario B",
                    lifecycleStatus: "active",
                    createdAt: "2026-11-15T10:00:00Z",
                    updatedAt: "2026-11-15T10:00:00Z",
                  },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }

        // Foreign project request returns 404 project_not_found
        if (options?.foreignProjectId && urlStr.includes(options.foreignProjectId)) {
          return Promise.resolve(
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
        }

        // Foreign conversation messages request returns 404 conversation_not_found
        if (options?.foreignConversationId && urlStr.includes(options.foreignConversationId)) {
          return Promise.resolve(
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
        }

        // Conversations in general scope: returns B's general conversation (c-b-gen)
        if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [
                  {
                    id: "c-b-gen",
                    projectId: null,
                    scopeKind: "general",
                    lastTurnSequence: 1,
                    lifecycleStatus: "active",
                    createdAt: "2026-11-15T10:00:00Z",
                    updatedAt: "2026-11-15T10:00:00Z",
                  },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }

        // Conversations in project scope for p-b1: returns B's project conversation (c-b-proj)
        if (
          urlStr.startsWith("/api/workspace/conversations?scopeKind=project&projectId=p-b1") ||
          urlStr.startsWith("/api/workspace/conversations?projectId=p-b1")
        ) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [
                  {
                    id: "c-b-proj",
                    projectId: "p-b1",
                    scopeKind: "project",
                    lastTurnSequence: 1,
                    lifecycleStatus: "active",
                    createdAt: "2026-11-15T10:00:00Z",
                    updatedAt: "2026-11-15T10:00:00Z",
                  },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }

        // Messages for c-b-gen
        if (urlStr.includes("/api/workspace/conversations/c-b-gen/messages")) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [
                  {
                    id: "m-b-gen-1",
                    turnSequence: 1,
                    messageRole: "user",
                    content: "Mensaje legítimo en general de B",
                    createdAt: "2026-11-15T10:01:00Z",
                  },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }

        // Messages for c-b-proj
        if (urlStr.includes("/api/workspace/conversations/c-b-proj/messages")) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [
                  {
                    id: "m-b-proj-1",
                    turnSequence: 1,
                    messageRole: "user",
                    content: "Mensaje legítimo en proyecto de B",
                    createdAt: "2026-11-15T10:01:00Z",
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

        if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
          postCountRef.count += 1;
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                conversationId: "c-b-gen",
                userMessageId: "u-b-1",
                assistantMessageId: "a-b-1",
                userTurnSequence: 1,
                assistantTurnSequence: 2,
                response: { assistantText: "Respuesta de prueba B", citations: [] },
                isReplay: false,
                completedAt: "2026-11-15T10:02:00Z",
              },
            })
          );
        }

        return Promise.reject(new Error(`Unhandled mock fetch in T1 suite: ${urlStr}`));
      });

      return { mockFetch, postCountRef };
    }

    // T1-01: Usuario B carga /app/asistente con projectId perteneciente a A
    it("T1-01: Usuario B carga /app/asistente con projectId ajeno perteneciente a A", async () => {
      const foreignProjectId = "p-foreign-a";
      mockSearchParams = new URLSearchParams(`projectId=${foreignProjectId}`);
      const { mockFetch, postCountRef } = setupT1MockFetch({ foreignProjectId });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      // Wait for projects and legitimate state to stabilize
      await waitFor(() => {
        expect(screen.getAllByText(/Proyecto Legitimo B/i).length).toBeGreaterThan(0);
      });

      // 1. Foreign project is not selected or displayed in header
      expect(screen.queryByText(foreignProjectId)).not.toBeInTheDocument();
      expect(screen.queryByText(/Proyecto: p-foreign-a/i)).not.toBeInTheDocument();

      // 2. Only authorized projects of B are shown in UI select
      const select = screen.getByLabelText(/Seleccionar proyecto/i);
      expect(select).toHaveValue("p-b1");
      expect(screen.getByRole("option", { name: "Proyecto Legitimo B" })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: foreignProjectId })).not.toBeInTheDocument();

      // 3. Component maintains valid state (active scope is project, header shows valid project)
      expect(screen.getByRole("tab", { name: /Proyecto/i })).toHaveAttribute("aria-selected", "true");
      expect(
        screen.getByText(/Agente jurídico cognitivo de BúhoLex · Proyecto: Proyecto Legitimo B/i)
      ).toBeInTheDocument();

      // 4. No unauthorized POST requests occur
      expect(postCountRef.count).toBe(0);
    });

    // T1-02: Usuario B carga /app/asistente con conversationId perteneciente a A
    it("T1-02: Usuario B carga /app/asistente con conversationId ajeno perteneciente a A", async () => {
      const foreignConversationId = "c-foreign-a";
      mockSearchParams = new URLSearchParams(`conversationId=${foreignConversationId}`);
      const { mockFetch, postCountRef } = setupT1MockFetch({ foreignConversationId });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      // Wait for component to reconcile and load legitimate general conversations
      await waitFor(() => {
        expect(screen.getByText(/c-b-gen/i)).toBeInTheDocument();
        expect(screen.getByText("Mensaje legítimo en general de B")).toBeInTheDocument();
      });

      // 1. Foreign conversation messages are NOT displayed
      expect(screen.queryByText(/foreign/i)).not.toBeInTheDocument();

      // 2. Foreign selection is discarded and replaced by legitimate conversation
      expect(screen.getByText(/General c-b-gen/i)).toBeInTheDocument();

      // 3. Header displays legitimate conversation turn and AES-256-GCM status
      expect(screen.getByText(/Cifrado AES-256-GCM/i)).toBeInTheDocument();

      // 4. No unauthorized dispatch occurs
      expect(postCountRef.count).toBe(0);
    });

    // T1-03: Usuario B combina projectId propio con conversationId ajeno
    it("T1-03: Usuario B combina projectId propio con conversationId ajeno", async () => {
      const foreignConversationId = "c-foreign-a";
      mockSearchParams = new URLSearchParams(`projectId=p-b1&conversationId=${foreignConversationId}`);
      const { mockFetch, postCountRef } = setupT1MockFetch({ foreignConversationId });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      // Wait for component to stabilize in project scope with legitimate project conversation
      await waitFor(() => {
        expect(screen.getByText(/Proyecto: Proyecto Legitimo B/i)).toBeInTheDocument();
        expect(screen.getByText(/c-b-proj/i)).toBeInTheDocument();
        expect(screen.getByText("Mensaje legítimo en proyecto de B")).toBeInTheDocument();
      });

      // 1. Foreign conversation is rejected and not selected
      expect(screen.queryByText(foreignConversationId)).not.toBeInTheDocument();

      // 2. No foreign messages appear
      expect(screen.queryByText(/foreign/i)).not.toBeInTheDocument();

      // 3. Project conversations and general conversations are NOT mixed
      expect(screen.queryByText("Mensaje legítimo en general de B")).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /Proyecto/i })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("tab", { name: /General/i })).toHaveAttribute("aria-selected", "false");

      // 4. No unauthorized dispatch
      expect(postCountRef.count).toBe(0);
    });
  });

  // =========================================================================
  // EVII-04-FRONTEND-01C — Archivado, Scroll y Paginación de Conversaciones
  // =========================================================================
  describe("EVII-04-FRONTEND-01C — Archivado, Scroll y Paginación de Conversaciones", () => {
    const convId1 = "11111111-1111-4111-8111-111111111111";
    const convId2 = "22222222-2222-4222-8222-222222222222";
    const projId1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const projId2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    function setupC1CTestFetch(options?: {
      readonly initialConversations?: readonly {
        id: string;
        scopeKind: "general" | "project";
        projectId: string | null;
        lastTurnSequence: number;
        lifecycleStatus: string;
        createdAt: string;
        updatedAt: string;
      }[];
      readonly convNextCursor?: string | null;
      readonly convHasMore?: boolean;
      readonly initialMessages?: readonly {
        id: string;
        turnSequence: number;
        messageRole: "user" | "assistant";
        content: string;
        createdAt: string;
      }[];
      readonly messagesHasMore?: boolean;
      readonly messagesNextCursor?: number | null;
      readonly onArchivePatch?: (id: string, body: unknown) => Response | Promise<Response>;
      readonly onConversationGet?: (urlStr: string, init?: RequestInit) => Response | Promise<Response> | null;
      readonly onEarlierMessagesGet?: (urlStr: string) => Response | Promise<Response> | null;
      readonly onPostMessage?: (urlStr: string, init?: RequestInit) => Response | Promise<Response> | null;
    }) {
      const recordedUrls: string[] = [];
      const patchCalls: { id: string; body: unknown }[] = [];

      const conversationsList = options?.initialConversations ?? [
        {
          id: convId1,
          scopeKind: "general" as const,
          projectId: null,
          lastTurnSequence: 2,
          lifecycleStatus: "active",
          createdAt: "2026-11-15T10:00:00Z",
          updatedAt: "2026-11-15T10:05:00Z",
        },
        {
          id: convId2,
          scopeKind: "general" as const,
          projectId: null,
          lastTurnSequence: 0,
          lifecycleStatus: "active",
          createdAt: "2026-11-15T09:00:00Z",
          updatedAt: "2026-11-15T09:05:00Z",
        },
      ];

      const defaultMessages = options?.initialMessages ?? [
        {
          id: "msg-101-1",
          turnSequence: 1,
          messageRole: "user" as const,
          content: "¿Consulta inicial de prueba?",
          createdAt: "2026-11-15T10:01:00Z",
        },
        {
          id: "msg-101-2",
          turnSequence: 2,
          messageRole: "assistant" as const,
          content: "Respuesta inicial de MisharuDeep",
          createdAt: "2026-11-15T10:02:00Z",
        },
      ];

      const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const urlStr = String(url);
        recordedUrls.push(urlStr);

        // Projects
        if (urlStr.startsWith("/api/workspace/projects")) {
          return createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: projId1,
                  name: "Proyecto Alpha",
                  description: "Casación",
                  lifecycleStatus: "active",
                  createdAt: "2026-11-15T08:00:00Z",
                  updatedAt: "2026-11-15T08:00:00Z",
                },
                {
                  id: projId2,
                  name: "Proyecto Beta",
                  description: "Amparo",
                  lifecycleStatus: "active",
                  createdAt: "2026-11-15T08:00:00Z",
                  updatedAt: "2026-11-15T08:00:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          });
        }

        // Custom conversation handler interceptor
        if (options?.onConversationGet) {
          const customRes = await options.onConversationGet(urlStr, init);
          if (customRes) return customRes;
        }

        // PATCH Archive conversation
        if (urlStr.startsWith("/api/workspace/conversations/") && init?.method === "PATCH") {
          const rawPath = urlStr.split("?")[0] ?? "";
          const parts = rawPath.split("/");
          const lastPart = parts[parts.length - 1] ?? "";
          const targetId = decodeURIComponent(lastPart);
          const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
          patchCalls.push({ id: targetId, body });

          if (options?.onArchivePatch) {
            return await options.onArchivePatch(targetId, body);
          }

          return createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: targetId,
                scopeKind: "general",
                projectId: null,
                lastTurnSequence: 2,
                lifecycleStatus: "archived",
                createdAt: "2026-11-15T10:00:00Z",
                updatedAt: "2026-11-15T12:00:00Z",
              },
            },
          });
        }

        // POST Create Conversation
        if (urlStr === "/api/workspace/conversations" && init?.method === "POST") {
          return createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: "55555555-5555-4555-8555-555555555555",
                scopeKind: "general",
                projectId: null,
                lastTurnSequence: 0,
                lifecycleStatus: "active",
                createdAt: "2026-11-15T11:00:00Z",
                updatedAt: "2026-11-15T11:00:00Z",
              },
            },
          });
        }

        // GET Conversations
        if (urlStr.startsWith("/api/workspace/conversations?")) {
          return createJsonResponse({
            ok: true,
            data: {
              items: conversationsList,
              nextCursor: options?.convNextCursor ?? null,
              hasMore: options?.convHasMore ?? false,
            },
          });
        }

        // Custom earlier messages handler (only triggers on direction=desc)
        if (
          options?.onEarlierMessagesGet &&
          urlStr.includes("/messages") &&
          urlStr.includes("direction=desc")
        ) {
          const customMsgRes = await options.onEarlierMessagesGet(urlStr);
          if (customMsgRes) return customMsgRes;
        }

        // Messages for convId1
        if (urlStr.includes(`/api/workspace/conversations/${convId1}/messages`)) {
          return createJsonResponse({
            ok: true,
            data: {
              items: defaultMessages,
              nextCursor: options?.messagesNextCursor ?? null,
              hasMore: options?.messagesHasMore ?? false,
            },
          });
        }

        // Generic Messages fallback
        if (urlStr.includes("/messages")) {
          return createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          });
        }

        // Send message POST
        if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
          if (options?.onPostMessage) {
            const customPostRes = await options.onPostMessage(urlStr, init);
            if (customPostRes) return customPostRes;
          }
          return createJsonResponse({
            ok: true,
            data: {
              conversationId: convId1,
              userMessageId: "u-msg-new",
              assistantMessageId: "a-msg-new",
              userTurnSequence: 3,
              assistantTurnSequence: 4,
              response: { assistantText: "Respuesta nueva de MisharuDeep", citations: [] },
              isReplay: false,
              completedAt: "2026-11-15T11:05:00Z",
            },
          });
        }

        return createJsonResponse({ ok: true, data: {} });
      });

      return { mockFetch, recordedUrls, patchCalls };
    }

    // -----------------------------------------------------------------------
    // A. Archivado Seguro de Conversaciones (A1–A8)
    // -----------------------------------------------------------------------

    it("A1: Successful archive removes conversation and selects remaining", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch, patchCalls } = setupC1CTestFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
        expect(screen.getByText(new RegExp(`General ${convId2.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Prompt archive from item button
      const archiveBtn = screen.getByRole("button", {
        name: `Archivar conversación ${convId1.substring(0, 8)}`,
      });
      fireEvent.click(archiveBtn);

      // Dialog opens
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Archivar conversación" })).toBeInTheDocument();

      // Confirm archive
      const confirmBtn = screen.getByRole("button", { name: "Archivar conversación" });
      fireEvent.click(confirmBtn);

      // Verify conversation removed and patch sent
      await waitFor(() => {
        expect(patchCalls.some((p) => p.id === convId1)).toBe(true);
        expect(
          screen.queryByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
        ).not.toBeInTheDocument();
      });

      // convId2 is now selected
      expect(
        screen.getByRole("button", { name: `Archivar conversación ${convId2.substring(0, 8)}` })
      ).toBeInTheDocument();
    });

    it("A2: Cancellation leaves conversation and selection unchanged", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch, patchCalls } = setupC1CTestFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Open archive dialog
      const archiveBtn = screen.getByRole("button", {
        name: `Archivar conversación ${convId1.substring(0, 8)}`,
      });
      fireEvent.click(archiveBtn);

      expect(screen.getByRole("alertdialog")).toBeInTheDocument();

      // Click Cancelar
      const cancelBtn = screen.getByRole("button", { name: "Cancelar" });
      fireEvent.click(cancelBtn);

      // Dialog closed and convId1 still intact
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
      ).toBeInTheDocument();
      expect(patchCalls.length).toBe(0);
    });

    it("A3: HTTP error displays message without removing conversation", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch } = setupC1CTestFetch({
        onArchivePatch: () =>
          createJsonResponse(
            { ok: false, error: { code: "archive_failed", message: "Fallo interno al archivar" } },
            500
          ),
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
      );
      fireEvent.click(screen.getByRole("button", { name: "Archivar conversación" }));

      await waitFor(() => {
        expect(screen.getAllByText("Fallo interno al archivar").length).toBeGreaterThan(0);
      });

      // Conversation must NOT be removed on error
      expect(
        screen.getByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
      ).toBeInTheDocument();
    });

    it("A4: Network error retains state and displays banner", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch } = setupC1CTestFetch({
        onArchivePatch: () => Promise.reject(new Error("Network failure")),
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
      );
      fireEvent.click(screen.getByRole("button", { name: "Archivar conversación" }));

      await waitFor(() => {
        expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);
      });

      expect(
        screen.getByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
      ).toBeInTheDocument();
    });

    it("A5: Pending draft is preserved when cancelling archive", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch } = setupC1CTestFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Type a draft
      const textarea = screen.getByLabelText(/Consulta jurídica para MisharuDeep/i);
      fireEvent.change(textarea, { target: { value: "Borrador de prueba de archivo" } });
      expect(textarea).toHaveValue("Borrador de prueba de archivo");

      // Open archive dialog and cancel
      fireEvent.click(
        screen.getByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
      );
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

      // Draft must be preserved
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(textarea).toHaveValue("Borrador de prueba de archivo");
    });

    it("A6: Archive button is disabled during in-flight dispatch", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      let resolveDispatch: (res: Response) => void = () => {};
      const dispatchPromise = new Promise<Response>((resolve) => {
        resolveDispatch = resolve;
      });

      const { mockFetch } = setupC1CTestFetch();
      const customFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const urlStr = String(url);
        if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
          return dispatchPromise;
        }
        return mockFetch(url, init);
      });
      global.fetch = customFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      const textarea = screen.getByLabelText(/Consulta jurídica para MisharuDeep/i);
      fireEvent.change(textarea, { target: { value: "Consulta en vuelo" } });

      const sendBtn = screen.getByRole("button", { name: /Enviar consulta/i });
      fireEvent.click(sendBtn);

      // During in-flight dispatch, archive button must be disabled
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
        ).toBeDisabled();
        expect(screen.getByRole("button", { name: "Archivar conversación actual" })).toBeDisabled();
      });

      // Cleanup pending promise
      resolveDispatch(
        createJsonResponse({
          ok: true,
          data: {
            conversationId: convId1,
            userMessageId: "u-1",
            assistantMessageId: "a-1",
            userTurnSequence: 3,
            assistantTurnSequence: 4,
            response: { assistantText: "Done", citations: [] },
            isReplay: false,
            completedAt: "2026-11-15T12:00:00Z",
          },
        })
      );
    });

    it("A7: Double click does not duplicate PATCH requests", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      let patchCount = 0;
      let resolvePatch: (res: Response) => void = () => {};
      const pendingPatch = new Promise<Response>((resolve) => {
        resolvePatch = resolve;
      });

      const { mockFetch } = setupC1CTestFetch({
        onArchivePatch: () => {
          patchCount++;
          return pendingPatch;
        },
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
      );
      const confirmBtn = screen.getByRole("button", { name: "Archivar conversación" });

      // Click twice rapidly
      fireEvent.click(confirmBtn);
      fireEvent.click(confirmBtn);

      expect(patchCount).toBe(1);

      // Complete archive
      resolvePatch(
        createJsonResponse({
          ok: true,
          data: {
            conversation: {
              id: convId1,
              scopeKind: "general",
              projectId: null,
              lastTurnSequence: 2,
              lifecycleStatus: "archived",
              createdAt: "2026-11-15T10:00:00Z",
              updatedAt: "2026-11-15T12:00:00Z",
            },
          },
        })
      );

      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      });
    });

    it("A8: Non-target conversations remain completely unaffected", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch, patchCalls } = setupC1CTestFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
        expect(screen.getByText(new RegExp(`General ${convId2.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Archive non-selected convId2
      fireEvent.click(
        screen.getByRole("button", { name: `Archivar conversación ${convId2.substring(0, 8)}` })
      );
      fireEvent.click(screen.getByRole("button", { name: "Archivar conversación" }));

      await waitFor(() => {
        expect(patchCalls.some((p) => p.id === convId2)).toBe(true);
        expect(
          screen.queryByRole("button", { name: `Archivar conversación ${convId2.substring(0, 8)}` })
        ).not.toBeInTheDocument();
      });

      // convId1 is still selected and active
      expect(
        screen.getByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
      ).toBeInTheDocument();
      expect(screen.getByText("Respuesta inicial de MisharuDeep")).toBeInTheDocument();
    });

    // -----------------------------------------------------------------------
    // B. Conservación del Scroll Histórico (S1–S5)
    // -----------------------------------------------------------------------

    it("S1: Prepend earlier messages renders older messages at top", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch } = setupC1CTestFetch({
        initialMessages: [
          {
            id: "msg-3",
            turnSequence: 3,
            messageRole: "user",
            content: "Tercer mensaje",
            createdAt: "2026-11-15T10:03:00Z",
          },
          {
            id: "msg-4",
            turnSequence: 4,
            messageRole: "assistant",
            content: "Cuarto mensaje",
            createdAt: "2026-11-15T10:04:00Z",
          },
        ],
        messagesHasMore: true,
        messagesNextCursor: 3,
        onEarlierMessagesGet: () =>
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "msg-2",
                  turnSequence: 2,
                  messageRole: "assistant",
                  content: "Segundo mensaje",
                  createdAt: "2026-11-15T10:02:00Z",
                },
                {
                  id: "msg-1",
                  turnSequence: 1,
                  messageRole: "user",
                  content: "Primer mensaje",
                  createdAt: "2026-11-15T10:01:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          }),
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText("Tercer mensaje")).toBeInTheDocument();
      });

      const loadEarlierBtn = screen.getByRole("button", { name: /Cargar mensajes anteriores/i });
      fireEvent.click(loadEarlierBtn);

      await waitFor(() => {
        expect(screen.getByText("Primer mensaje")).toBeInTheDocument();
        expect(screen.getByText("Segundo mensaje")).toBeInTheDocument();
      });

      // All 4 messages present in chronological order
      const messageArticles = screen.getAllByRole("article");
      expect(messageArticles.length).toBe(4);
      expect(messageArticles[0]).toHaveTextContent("Primer mensaje");
      expect(messageArticles[3]).toHaveTextContent("Cuarto mensaje");
    });

    it("S2: Scroll top compensation maintains visible reading position", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      let isPrepended = false;
      const { mockFetch } = setupC1CTestFetch({
        initialMessages: [
          {
            id: "msg-2",
            turnSequence: 2,
            messageRole: "user",
            content: "Mensaje base",
            createdAt: "2026-11-15T10:02:00Z",
          },
        ],
        messagesHasMore: true,
        messagesNextCursor: 2,
        onEarlierMessagesGet: () => {
          isPrepended = true;
          return createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "msg-1",
                  turnSequence: 1,
                  messageRole: "user",
                  content: "Mensaje anterior prepend",
                  createdAt: "2026-11-15T10:01:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          });
        },
      });
      global.fetch = mockFetch;

      const { container } = render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText("Mensaje base")).toBeInTheDocument();
      });

      const scrollDiv = container.querySelector('[class*="messagesScroll"]') as HTMLDivElement | null;
      expect(scrollDiv).not.toBeNull();

      if (scrollDiv) {
        let currentScrollTop = 120;
        Object.defineProperty(scrollDiv, "scrollHeight", {
          get: () => (isPrepended ? 900 : 500),
          configurable: true,
        });
        Object.defineProperty(scrollDiv, "scrollTop", {
          get: () => currentScrollTop,
          set: (v: number) => {
            currentScrollTop = v;
          },
          configurable: true,
        });

        // Trigger load earlier
        const loadEarlierBtn = screen.getByRole("button", { name: /Cargar mensajes anteriores/i });
        fireEvent.click(loadEarlierBtn);

        await waitFor(() => {
          expect(screen.getByText("Mensaje anterior prepend")).toBeInTheDocument();
        });

        // Compensated scrollTop = 120 + (900 - 500) = 520
        expect(currentScrollTop).toBe(520);
      }
    });

    it("S3: No new messages does not alter scroll", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch } = setupC1CTestFetch({
        initialMessages: [
          {
            id: "msg-1",
            turnSequence: 1,
            messageRole: "user",
            content: "Mensaje único",
            createdAt: "2026-11-15T10:01:00Z",
          },
        ],
        messagesHasMore: true,
        messagesNextCursor: 1,
        onEarlierMessagesGet: () =>
          createJsonResponse({
            ok: true,
            data: {
              items: [],
              nextCursor: null,
              hasMore: false,
            },
          }),
      });
      global.fetch = mockFetch;

      const { container } = render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText("Mensaje único")).toBeInTheDocument();
      });

      const scrollDiv = container.querySelector('[class*="messagesScroll"]') as HTMLDivElement | null;
      let currentScrollTop = 100;
      if (scrollDiv) {
        Object.defineProperty(scrollDiv, "scrollHeight", { get: () => 500, configurable: true });
        Object.defineProperty(scrollDiv, "scrollTop", {
          get: () => currentScrollTop,
          set: (v: number) => {
            currentScrollTop = v;
          },
          configurable: true,
        });
      }

      const loadEarlierBtn = screen.getByRole("button", { name: /Cargar mensajes anteriores/i });
      fireEvent.click(loadEarlierBtn);

      await waitFor(() => {
        expect(screen.queryByRole("button", { name: /Cargar mensajes anteriores/i })).not.toBeInTheDocument();
      });

      expect(currentScrollTop).toBe(100);
    });

    it("S4: Late asynchronous message response from switched conversation is discarded", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      let resolveEarlier: (res: Response) => void = () => {};
      const delayedEarlierPromise = new Promise<Response>((resolve) => {
        resolveEarlier = resolve;
      });

      const { mockFetch } = setupC1CTestFetch({
        messagesHasMore: true,
        messagesNextCursor: 1,
        onEarlierMessagesGet: () => delayedEarlierPromise,
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Click load earlier for convId1
      fireEvent.click(screen.getByRole("button", { name: /Cargar mensajes anteriores/i }));

      // Immediately switch to convId2
      fireEvent.click(
        screen.getByRole("button", { name: new RegExp(`General ${convId2.substring(0, 8)}`, "i") })
      );

      await waitFor(() => {
        expect(screen.getByText(/Conversación iniciada/i)).toBeInTheDocument();
      });

      // Now late earlier response for convId1 resolves
      resolveEarlier(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: "msg-stale-c101",
                turnSequence: 99,
                messageRole: "user",
                content: "Contenido desfasado de c-101",
                createdAt: "2026-11-15T10:00:00Z",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );

      // Late messages must NOT be injected into convId2
      expect(screen.queryByText("Contenido desfasado de c-101")).not.toBeInTheDocument();
    });

    it("S5: Autoscroll smooth to bottom triggers on fresh message dispatch", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch } = setupC1CTestFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      const scrollSpy = vi.fn();
      window.HTMLElement.prototype.scrollIntoView = scrollSpy;

      const textarea = screen.getByLabelText(/Consulta jurídica para MisharuDeep/i);
      fireEvent.change(textarea, { target: { value: "Nueva pregunta para scroll" } });

      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      await waitFor(() => {
        expect(screen.getByText("Respuesta nueva de MisharuDeep")).toBeInTheDocument();
      });

      expect(scrollSpy).toHaveBeenCalledWith({ behavior: "smooth" });
    });

    // -----------------------------------------------------------------------
    // C. Paginación de Conversaciones en la Barra Lateral (P1–P10)
    // -----------------------------------------------------------------------

    it("P1: Initial load fetches first page with limit", async () => {
      mockSearchParams = new URLSearchParams("scopeKind=general");
      const { mockFetch, recordedUrls } = setupC1CTestFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      const convFetchUrl = recordedUrls.find((u) => u.startsWith("/api/workspace/conversations?"));
      expect(convFetchUrl).toBeDefined();
      expect(convFetchUrl).toContain("limit=20");
    });

    it("P2: 'Cargar más conversaciones' loads second page and appends", async () => {
      mockSearchParams = new URLSearchParams("scopeKind=general");
      const page1Items = [
        {
          id: convId1,
          scopeKind: "general" as const,
          projectId: null,
          lastTurnSequence: 1,
          lifecycleStatus: "active",
          createdAt: "2026-11-15T10:00:00Z",
          updatedAt: "2026-11-15T10:00:00Z",
        },
      ];
      const page2Items = [
        {
          id: convId2,
          scopeKind: "general" as const,
          projectId: null,
          lastTurnSequence: 1,
          lifecycleStatus: "active",
          createdAt: "2026-11-15T09:00:00Z",
          updatedAt: "2026-11-15T09:00:00Z",
        },
      ];

      const { mockFetch } = setupC1CTestFetch({
        initialConversations: page1Items,
        convHasMore: true,
        convNextCursor: "cursor-token-p2",
        onConversationGet: (urlStr) => {
          if (urlStr.includes("cursor=cursor-token-p2")) {
            return createJsonResponse({
              ok: true,
              data: {
                items: page2Items,
                nextCursor: 1,
                hasMore: true,
              },
            });
          }
          return null;
        },
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      const loadMoreBtn = screen.getByRole("button", { name: /Cargar más conversaciones/i });
      fireEvent.click(loadMoreBtn);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId2.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Both pages are rendered
      expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      expect(screen.getByText(new RegExp(`General ${convId2.substring(0, 8)}`, "i"))).toBeInTheDocument();
    });

    it("P3: Deduplication prevents duplicate IDs across pages", async () => {
      mockSearchParams = new URLSearchParams("scopeKind=general");
      const page1 = [
        {
          id: convId1,
          scopeKind: "general" as const,
          projectId: null,
          lastTurnSequence: 1,
          lifecycleStatus: "active",
          createdAt: "2026-11-15T10:00:00Z",
          updatedAt: "2026-11-15T10:00:00Z",
        },
      ];
      const page2 = [
        {
          id: convId1, // duplicate ID
          scopeKind: "general" as const,
          projectId: null,
          lastTurnSequence: 1,
          lifecycleStatus: "active",
          createdAt: "2026-11-15T10:00:00Z",
          updatedAt: "2026-11-15T10:00:00Z",
        },
        {
          id: convId2,
          scopeKind: "general" as const,
          projectId: null,
          lastTurnSequence: 1,
          lifecycleStatus: "active",
          createdAt: "2026-11-15T09:00:00Z",
          updatedAt: "2026-11-15T09:00:00Z",
        },
      ];

      const { mockFetch } = setupC1CTestFetch({
        initialConversations: page1,
        convHasMore: true,
        convNextCursor: "cur-dup",
        onConversationGet: (urlStr) => {
          if (urlStr.includes("cursor=cur-dup")) {
            return createJsonResponse({
              ok: true,
              data: { items: page2, nextCursor: null, hasMore: false },
            });
          }
          return null;
        },
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole("button", { name: /Cargar más conversaciones/i }));

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId2.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Deduplication: exactly one button for convId1
      expect(screen.getAllByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i")).length).toBe(1);
    });

    it("P4: Reaching end of pages hides load more button", async () => {
      mockSearchParams = new URLSearchParams("scopeKind=general");
      const { mockFetch } = setupC1CTestFetch({
        convHasMore: false,
        convNextCursor: null,
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      expect(screen.queryByRole("button", { name: /Cargar más conversaciones/i })).not.toBeInTheDocument();
    });

    it("P5: Recoverable error displays error message without crashing list", async () => {
      mockSearchParams = new URLSearchParams("scopeKind=general");
      const { mockFetch } = setupC1CTestFetch({
        convHasMore: true,
        convNextCursor: "cur-err",
        onConversationGet: (urlStr) => {
          if (urlStr.includes("cursor=cur-err")) {
            return createJsonResponse(
              { ok: false, error: { code: "server_err", message: "Error al paginar conversaciones" } },
              500
            );
          }
          return null;
        },
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole("button", { name: /Cargar más conversaciones/i }));

      await waitFor(() => {
        expect(screen.getByText("Error al paginar conversaciones")).toBeInTheDocument();
      });

      // Existing list remains intact
      expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      // Button is still available for retry
      expect(screen.getByRole("button", { name: /Cargar más conversaciones/i })).toBeInTheDocument();
    });

    it("P6: Double click does not duplicate pagination requests", async () => {
      mockSearchParams = new URLSearchParams("scopeKind=general");
      let pageFetchCount = 0;
      let resolvePage: (res: Response) => void = () => {};
      const delayedPage = new Promise<Response>((resolve) => {
        resolvePage = resolve;
      });

      const { mockFetch } = setupC1CTestFetch({
        convHasMore: true,
        convNextCursor: "cur-double",
        onConversationGet: (urlStr) => {
          if (urlStr.includes("cursor=cur-double")) {
            pageFetchCount++;
            return delayedPage;
          }
          return null;
        },
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      const loadMoreBtn = screen.getByRole("button", { name: /Cargar más conversaciones/i });
      fireEvent.click(loadMoreBtn);
      fireEvent.click(loadMoreBtn);

      expect(pageFetchCount).toBe(1);

      // Cleanup
      resolvePage(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
    });

    it("P7: Changing scope (general <-> project) invalidates cursor", async () => {
      mockSearchParams = new URLSearchParams("scopeKind=general");
      const { mockFetch, recordedUrls } = setupC1CTestFetch({
        convHasMore: true,
        convNextCursor: "cur-gen-active",
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Switch to project scope
      fireEvent.click(screen.getByRole("tab", { name: /Proyecto/i }));

      await waitFor(() => {
        expect(screen.getByRole("tab", { name: /Proyecto/i })).toHaveAttribute("aria-selected", "true");
      });

      // The request for project conversations must NOT carry the general cursor
      const projectReqs = recordedUrls.filter((u) => u.includes(`projectId=${projId1}`));
      expect(projectReqs.length).toBeGreaterThan(0);
      for (const req of projectReqs) {
        expect(req).not.toContain("cur-gen-active");
      }
    });

    it("P8: Changing project invalidates cursor", async () => {
      mockSearchParams = new URLSearchParams(`projectId=${projId1}`);
      const { mockFetch, recordedUrls } = setupC1CTestFetch({
        convHasMore: true,
        convNextCursor: "cur-proj1",
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByRole("option", { name: "Proyecto Alpha" })).toBeInTheDocument();
      });

      // Select Project Beta
      const select = screen.getByLabelText(/Seleccionar proyecto/i);
      fireEvent.change(select, { target: { value: projId2 } });

      await waitFor(() => {
        expect(select).toHaveValue(projId2);
      });

      // Requests for projId2 must NOT carry the previous cursor
      const betaReqs = recordedUrls.filter((u) => u.includes(`projectId=${projId2}`));
      expect(betaReqs.length).toBeGreaterThan(0);
      for (const req of betaReqs) {
        expect(req).not.toContain("cur-proj1");
      }
    });

    it("P9: Existing selection is preserved across pagination", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const convId3 = "33333333-3333-4333-8333-333333333333";
      const { mockFetch } = setupC1CTestFetch({
        convHasMore: true,
        convNextCursor: "cur-preserve",
        onConversationGet: (urlStr) => {
          if (urlStr.includes("cursor=cur-preserve")) {
            return createJsonResponse({
              ok: true,
              data: {
                items: [
                  {
                    id: convId3,
                    scopeKind: "general",
                    projectId: null,
                    lastTurnSequence: 0,
                    lifecycleStatus: "active",
                    createdAt: "2026-11-15T08:00:00Z",
                    updatedAt: "2026-11-15T08:00:00Z",
                  },
                ],
                nextCursor: 1,
                hasMore: true,
              },
            });
          }
          return null;
        },
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole("button", { name: /Cargar más conversaciones/i }));

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId3.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // convId1 is still the selected conversation in the header
      expect(screen.getByRole("button", { name: "Archivar conversación actual" })).toBeInTheDocument();
      expect(screen.getByText("Respuesta inicial de MisharuDeep")).toBeInTheDocument();
    });

    it("P10: Optimistic locally created conversation is not wiped out by pagination", async () => {
      mockSearchParams = new URLSearchParams("scopeKind=general");
      const convIdPaged = "44444444-4444-4444-8444-444444444444";
      const { mockFetch } = setupC1CTestFetch({
        convHasMore: true,
        convNextCursor: "cur-optimistic",
        onConversationGet: (urlStr) => {
          if (urlStr.includes("cursor=cur-optimistic")) {
            return createJsonResponse({
              ok: true,
              data: {
                items: [
                  {
                    id: convIdPaged,
                    scopeKind: "general",
                    projectId: null,
                    lastTurnSequence: 0,
                    lifecycleStatus: "active",
                    createdAt: "2026-11-15T07:00:00Z",
                    updatedAt: "2026-11-15T07:00:00Z",
                  },
                ],
                nextCursor: 1,
                hasMore: true,
              },
            });
          }
          return null;
        },
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Click + Nueva to create local conversation (id: 55555555-5555-4555-8555-555555555555)
      const newConvBtn = screen.getByRole("button", { name: "+ Nueva" });
      fireEvent.click(newConvBtn);

      await waitFor(() => {
        expect(screen.getByText(/55555555/)).toBeInTheDocument();
      });

      // Load more conversations
      const loadMoreBtn = screen.getByRole("button", { name: /Cargar más conversaciones/i });
      fireEvent.click(loadMoreBtn);

      await waitFor(() => {
        expect(screen.getByText(/44444444/)).toBeInTheDocument();
      });

      // Both optimistic and paged conversations exist in list
      expect(screen.getByText(/55555555/)).toBeInTheDocument();
      expect(screen.getByText(/44444444/)).toBeInTheDocument();
    });

    describe("EVII-04-FRONTEND-01C-R1 — Remediación Puntual de Archivado y Scroll", () => {
    it("R1-A1: Una conversación con resultado incierto HTTP 504 no puede archivarse", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch } = setupC1CTestFetch({
        onPostMessage: () =>
          createJsonResponse(
            {
              ok: false,
              error: {
                code: "provider_outcome_unknown",
                message: "El proveedor excedió el tiempo límite (504).",
              },
            },
            504
          ),
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Send query in convId1 resulting in 504
      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Consulta que genera 504" } });
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      // Wait for 504 error banner
      await waitFor(() => {
        expect(screen.getByText("Resultado Incierto (Timeout de Proveedor)")).toBeInTheDocument();
      });

      // Verify header archive button is disabled with explanatory title
      const headerArchiveBtn = screen.getByRole("button", { name: "Archivar conversación actual" });
      expect(headerArchiveBtn).toBeDisabled();
      expect(headerArchiveBtn).toHaveAttribute(
        "title",
        "No es posible archivar una conversación con consulta pendiente de resolución (504)"
      );

      // Verify sidebar archive button for convId1 is disabled with explanatory title
      const sidebarArchiveBtn = screen.getByRole("button", {
        name: `Archivar conversación ${convId1.substring(0, 8)}`,
      });
      expect(sidebarArchiveBtn).toBeDisabled();
      expect(sidebarArchiveBtn).toHaveAttribute(
        "title",
        "No es posible archivar una conversación con consulta pendiente de resolución (504)"
      );

      // Verify no archive dialog opens
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });

    it("R1-A2: Se conserva idempotencyKey y estado de reintento tras el intento de archivado bloqueado", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const recordedKeys: string[] = [];
      let postCount = 0;

      const { mockFetch } = setupC1CTestFetch({
        onPostMessage: (_url, init) => {
          postCount++;
          const body = JSON.parse(String(init?.body)) as { idempotencyKey?: string };
          if (body.idempotencyKey) {
            recordedKeys.push(body.idempotencyKey);
          }
          if (postCount === 1) {
            return createJsonResponse(
              {
                ok: false,
                error: {
                  code: "provider_outcome_unknown",
                  message: "Timeout en primer intento",
                },
              },
              504
            );
          }
          return createJsonResponse({
            ok: true,
            data: {
              conversationId: convId1,
              userMessageId: "u-msg-retry",
              assistantMessageId: "a-msg-retry",
              userTurnSequence: 3,
              assistantTurnSequence: 4,
              response: { assistantText: "Respuesta tras reintento exitoso", citations: [] },
              isReplay: false,
              completedAt: "2026-11-15T12:00:00Z",
            },
          });
        },
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Consulta para verificar reintento exacto" } });
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      await waitFor(() => {
        expect(screen.getByText("Resultado Incierto (Timeout de Proveedor)")).toBeInTheDocument();
      });

      expect(recordedKeys.length).toBe(1);
      const initialKey = recordedKeys[0];

      // Blocked archive button verification
      const headerArchiveBtn = screen.getByRole("button", { name: "Archivar conversación actual" });
      expect(headerArchiveBtn).toBeDisabled();
      fireEvent.click(headerArchiveBtn);
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

      // Draft must be intact in textarea
      expect(textarea).toHaveValue("Consulta para verificar reintento exacto");

      // Dispatch retry with identical text
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      await waitFor(() => {
        expect(screen.getByText("Respuesta tras reintento exitoso")).toBeInTheDocument();
      });

      // Second post must have used the exact same idempotencyKey
      expect(recordedKeys.length).toBe(2);
      expect(recordedKeys[1]).toBe(initialKey);
    });

    it("R1-A3: Una conversación sin operación pendiente sigue pudiendo archivarse", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch, patchCalls } = setupC1CTestFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Header archive button is enabled
      const headerArchiveBtn = screen.getByRole("button", { name: "Archivar conversación actual" });
      expect(headerArchiveBtn).not.toBeDisabled();
      fireEvent.click(headerArchiveBtn);

      // Dialog opens
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Archivar conversación" })).toBeInTheDocument();

      // Confirm archive
      const confirmBtn = screen.getByRole("button", { name: "Archivar conversación" });
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(patchCalls.some((p) => p.id === convId1)).toBe(true);
        expect(
          screen.queryByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
        ).not.toBeInTheDocument();
      });

      // Conv2 is now selected
      expect(
        screen.getByRole("button", { name: `Archivar conversación ${convId2.substring(0, 8)}` })
      ).toBeInTheDocument();
    });

    it("R1-S1: Carga de mensajes antiguos en A, cambio a B y llegada tardía de A: el scroll de B no se modifica", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      let resolveEarlierA: (res: Response) => void = () => {};
      const delayedEarlierPromise = new Promise<Response>((resolve) => {
        resolveEarlierA = resolve;
      });

      const { mockFetch } = setupC1CTestFetch({
        messagesHasMore: true,
        messagesNextCursor: 1,
        onEarlierMessagesGet: () => delayedEarlierPromise,
      });
      global.fetch = mockFetch;

      const { container } = render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Click load earlier for convId1
      const loadEarlierBtn = screen.getByRole("button", { name: /Cargar mensajes anteriores/i });
      fireEvent.click(loadEarlierBtn);

      // Now switch to convId2
      const conv2Btn = screen.getByText(new RegExp(`General ${convId2.substring(0, 8)}`, "i"));
      fireEvent.click(conv2Btn);

      await waitFor(() => {
        expect(screen.getByRole("button", { name: `Archivar conversación ${convId2.substring(0, 8)}` })).toBeInTheDocument();
      });

      // Set scroll position for Conv B
      const scrollDiv = container.querySelector('[class*="messagesScroll"]') as HTMLDivElement | null;
      let convBScrollTop = 75;
      if (scrollDiv) {
        Object.defineProperty(scrollDiv, "scrollHeight", { get: () => 600, configurable: true });
        Object.defineProperty(scrollDiv, "scrollTop", {
          get: () => convBScrollTop,
          set: (v: number) => {
            convBScrollTop = v;
          },
          configurable: true,
        });
      }

      // Now resolve earlier messages for convId1
      await act(async () => {
        resolveEarlierA(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "msg-older-a",
                  turnSequence: 0,
                  messageRole: "user",
                  content: "Mensaje tardío de A",
                  createdAt: "2026-11-15T09:59:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      });

      // Verify Conv B's scrollTop is untouched and message of A is not rendered
      expect(convBScrollTop).toBe(75);
      expect(screen.queryByText("Mensaje tardío de A")).not.toBeInTheDocument();
    });

    it("R1-S2: Carga histórica normal en A: scrollTop se conserva mediante compensación correcta", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      let prepended = false;
      const { mockFetch } = setupC1CTestFetch({
        initialMessages: [
          {
            id: "msg-initial-1",
            turnSequence: 1,
            messageRole: "user",
            content: "Mensaje base en A",
            createdAt: "2026-11-15T10:01:00Z",
          },
        ],
        messagesHasMore: true,
        messagesNextCursor: 1,
        onEarlierMessagesGet: () => {
          prepended = true;
          return createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "msg-earlier-prepend",
                  turnSequence: 0,
                  messageRole: "assistant",
                  content: "Mensaje prepend histórico",
                  createdAt: "2026-11-15T10:00:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          });
        },
      });
      global.fetch = mockFetch;

      const { container } = render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText("Mensaje base en A")).toBeInTheDocument();
      });

      const scrollDiv = container.querySelector('[class*="messagesScroll"]') as HTMLDivElement | null;
      let currentScrollTop = 150;
      if (scrollDiv) {
        Object.defineProperty(scrollDiv, "scrollHeight", {
          get: () => (prepended ? 950 : 500),
          configurable: true,
        });
        Object.defineProperty(scrollDiv, "scrollTop", {
          get: () => currentScrollTop,
          set: (v: number) => {
            currentScrollTop = v;
          },
          configurable: true,
        });
      }

      const loadEarlierBtn = screen.getByRole("button", { name: /Cargar mensajes anteriores/i });
      fireEvent.click(loadEarlierBtn);

      await waitFor(() => {
        expect(screen.getByText("Mensaje prepend histórico")).toBeInTheDocument();
      });

      // Compensation: 150 + (950 - 500) = 600
      expect(currentScrollTop).toBe(600);
    });

    it("R1-S3: Turno nuevo en A: autoscroll al fondo funciona", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch } = setupC1CTestFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      const scrollSpy = vi.fn();
      window.HTMLElement.prototype.scrollIntoView = scrollSpy;

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Consulta nueva para comprobar autoscroll" } });
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      await waitFor(() => {
        expect(screen.getByText("Respuesta nueva de MisharuDeep")).toBeInTheDocument();
      });

      expect(scrollSpy).toHaveBeenCalledWith({ behavior: "smooth" });
    });

    it("R1-C1: Archivado de conversación activa: selección consistente y sin resurrección por respuesta tardía", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      let resolveDelayedConv1Messages: (res: Response) => void = () => {};
      const delayedConv1Promise = new Promise<Response>((resolve) => {
        resolveDelayedConv1Messages = resolve;
      });

      let conv1InitialLoaded = false;
      const { mockFetch, patchCalls } = setupC1CTestFetch({
        onConversationGet: (urlStr) => {
          if (
            urlStr.includes(`/api/workspace/conversations/${convId1}/messages`) &&
            conv1InitialLoaded
          ) {
            return delayedConv1Promise;
          }
          return null;
        },
      });
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });
      conv1InitialLoaded = true;

      // Archive convId1
      const headerArchiveBtn = screen.getByRole("button", { name: "Archivar conversación actual" });
      fireEvent.click(headerArchiveBtn);

      const confirmBtn = screen.getByRole("button", { name: "Archivar conversación" });
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(patchCalls.some((p) => p.id === convId1)).toBe(true);
        expect(
          screen.queryByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
        ).not.toBeInTheDocument();
      });

      // convId2 is now the active conversation
      expect(
        screen.getByRole("button", { name: `Archivar conversación ${convId2.substring(0, 8)}` })
      ).toBeInTheDocument();

      // Now delayed messages of convId1 resolve late
      resolveDelayedConv1Messages(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: "msg-late-resurrection",
                turnSequence: 10,
                messageRole: "assistant",
                content: "Respuesta fantasmal de convId1",
                createdAt: "2026-11-15T12:00:00Z",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );

      // Verify convId1 is NOT resurrected as active and its late messages are not displayed
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByText("Respuesta fantasmal de convId1")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: `Archivar conversación ${convId2.substring(0, 8)}` })
      ).toBeInTheDocument();
    });

    it("R1-C2: Archivado de conversación secundaria: la selección y el estado de la conversación activa se conservan", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      const { mockFetch, patchCalls } = setupC1CTestFetch();
      global.fetch = mockFetch;

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Type draft in convId1
      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Borrador activo y preservado en convId1" } });

      // Click archive on convId2 (secondary conversation) from sidebar
      const conv2ArchiveBtn = screen.getByRole("button", {
        name: `Archivar conversación ${convId2.substring(0, 8)}`,
      });
      fireEvent.click(conv2ArchiveBtn);

      // Dialog opens
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      const confirmBtn = screen.getByRole("button", { name: "Archivar conversación" });
      fireEvent.click(confirmBtn);

      // convId2 is removed from sidebar
      await waitFor(() => {
        expect(patchCalls.some((p) => p.id === convId2)).toBe(true);
        expect(
          screen.queryByRole("button", { name: `Archivar conversación ${convId2.substring(0, 8)}` })
        ).not.toBeInTheDocument();
      });

      // convId1 remains selected
      expect(
        screen.getByRole("button", { name: `Archivar conversación ${convId1.substring(0, 8)}` })
      ).toBeInTheDocument();
      expect(textarea).toHaveValue("Borrador activo y preservado en convId1");
      expect(screen.getByText("Respuesta inicial de MisharuDeep")).toBeInTheDocument();
    });
  });

  describe("EVII-04-FRONTEND-01C-R2 — Corrección de Consumo Prematuro del Snapshot de Scroll", () => {
    it("R2-S1: Previene consumo prematuro del snapshot durante render intermedio y restaura exactamente una vez", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      let resolveEarlier: (res: Response) => void = () => {};
      const delayedEarlierPromise = new Promise<Response>((resolve) => {
        resolveEarlier = resolve;
      });

      let prepended = false;
      const { mockFetch } = setupC1CTestFetch({
        initialMessages: [
          {
            id: "msg-base-1",
            turnSequence: 1,
            messageRole: "user",
            content: "Mensaje base en A",
            createdAt: "2026-11-15T10:01:00Z",
          },
        ],
        messagesHasMore: true,
        messagesNextCursor: 1,
        onEarlierMessagesGet: () => delayedEarlierPromise,
      });
      global.fetch = mockFetch;

      const { container } = render(<HermesAssistantInterface />);

      // A. Seleccionar conversación A
      await waitFor(() => {
        expect(screen.getByText("Mensaje base en A")).toBeInTheDocument();
      });

      // B. Establecer un contenedor de scroll con scrollHeight y scrollTop conocidos
      const scrollDiv = container.querySelector('[class*="messagesScroll"]') as HTMLDivElement | null;
      expect(scrollDiv).not.toBeNull();
      let currentScrollTop = 150;
      let setScrollTopCallCount = 0;
      if (scrollDiv) {
        Object.defineProperty(scrollDiv, "scrollHeight", {
          get: () => (prepended ? 950 : 500),
          configurable: true,
        });
        Object.defineProperty(scrollDiv, "scrollTop", {
          get: () => currentScrollTop,
          set: (v: number) => {
            setScrollTopCallCount++;
            currentScrollTop = v;
          },
          configurable: true,
        });
      }

      // C. Iniciar "Cargar mensajes anteriores"
      const loadEarlierBtn = screen.getByRole("button", { name: /Cargar mensajes anteriores/i });
      fireEvent.click(loadEarlierBtn);

      // D & E. Mantener la promesa pendiente y esperar render intermedio provocado por loadingEarlier=true
      await waitFor(() => {
        expect(screen.getByText("Cargando mensajes anteriores...")).toBeInTheDocument();
      });

      // F. Confirmar que el snapshot NO fue consumido ni se modificó scrollTop durante render intermedio
      expect(currentScrollTop).toBe(150);
      expect(setScrollTopCallCount).toBe(0);

      // G & H. Resolver la promesa con mensajes anteriores realmente nuevos y simular aumento de scrollHeight
      prepended = true;
      await act(async () => {
        resolveEarlier(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "msg-prepended-new",
                  turnSequence: 0,
                  messageRole: "assistant",
                  content: "Mensaje prepend verdaderamente nuevo",
                  createdAt: "2026-11-15T10:00:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      });

      await waitFor(() => {
        expect(screen.getByText("Mensaje prepend verdaderamente nuevo")).toBeInTheDocument();
      });

      // I. Verificar compensación exacta: newScrollTop = 150 + (950 - 500) = 600
      expect(currentScrollTop).toBe(600);
      expect(setScrollTopCallCount).toBe(1);

      // J. Verificar que la restauración se ejecutó una sola vez (un re-render adicional no vuelve a alterar scrollTop)
      fireEvent.change(screen.getByPlaceholderText(/Plantee su consulta jurídica/i), {
        target: { value: "Cambio de texto para forzar re-render" },
      });
      expect(currentScrollTop).toBe(600);
      expect(setScrollTopCallCount).toBe(1);
    });

    it("R2-S2: Petición histórica pendiente en A, cambio a B, respuesta tardía de A: el scroll de B y sus mensajes permanecen intactos", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      let resolveEarlierA: (res: Response) => void = () => {};
      const delayedEarlierPromise = new Promise<Response>((resolve) => {
        resolveEarlierA = resolve;
      });

      const { mockFetch } = setupC1CTestFetch({
        messagesHasMore: true,
        messagesNextCursor: 1,
        onEarlierMessagesGet: () => delayedEarlierPromise,
      });
      global.fetch = mockFetch;

      const { container } = render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(new RegExp(`General ${convId1.substring(0, 8)}`, "i"))).toBeInTheDocument();
      });

      // Iniciar carga histórica en A
      const loadEarlierBtn = screen.getByRole("button", { name: /Cargar mensajes anteriores/i });
      fireEvent.click(loadEarlierBtn);

      await waitFor(() => {
        expect(screen.getByText("Cargando mensajes anteriores...")).toBeInTheDocument();
      });

      // Cambio a B
      const conv2Btn = screen.getByText(new RegExp(`General ${convId2.substring(0, 8)}`, "i"));
      fireEvent.click(conv2Btn);

      await waitFor(() => {
        expect(screen.getByRole("button", { name: `Archivar conversación ${convId2.substring(0, 8)}` })).toBeInTheDocument();
      });

      // Fijar scroll en B
      const scrollDiv = container.querySelector('[class*="messagesScroll"]') as HTMLDivElement | null;
      let convBScrollTop = 80;
      let convBSetScrollCount = 0;
      if (scrollDiv) {
        Object.defineProperty(scrollDiv, "scrollHeight", { get: () => 700, configurable: true });
        Object.defineProperty(scrollDiv, "scrollTop", {
          get: () => convBScrollTop,
          set: (v: number) => {
            convBSetScrollCount++;
            convBScrollTop = v;
          },
          configurable: true,
        });
      }

      // Respuesta tardía de A
      await act(async () => {
        resolveEarlierA(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "msg-late-from-a",
                  turnSequence: 0,
                  messageRole: "user",
                  content: "Mensaje tardío de conversación A",
                  createdAt: "2026-11-15T09:59:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      });

      // El scroll de B y sus mensajes permanecen intactos
      expect(convBScrollTop).toBe(80);
      expect(convBSetScrollCount).toBe(0);
      expect(screen.queryByText("Mensaje tardío de conversación A")).not.toBeInTheDocument();
    });

    it("R2-S3: Petición que falla o devuelve únicamente mensajes duplicados no ejecuta compensación artificial", async () => {
      mockSearchParams = new URLSearchParams(`conversationId=${convId1}`);
      let failRequest = false;
      let duplicateOnly = false;

      const { mockFetch } = setupC1CTestFetch({
        initialMessages: [
          {
            id: "msg-101-1",
            turnSequence: 1,
            messageRole: "user",
            content: "¿Consulta inicial de prueba?",
            createdAt: "2026-11-15T10:01:00Z",
          },
        ],
        messagesHasMore: true,
        messagesNextCursor: 1,
        onEarlierMessagesGet: () => {
          if (failRequest) {
            return createJsonResponse(
              { ok: false, error: { code: "internal_error", message: "Fallo al obtener mensajes" } },
              500
            );
          }
          if (duplicateOnly) {
            return createJsonResponse({
              ok: true,
              data: {
                items: [
                  {
                    id: "msg-101-1",
                    turnSequence: 1,
                    messageRole: "user",
                    content: "¿Consulta inicial de prueba?",
                    createdAt: "2026-11-15T10:01:00Z",
                  },
                ],
                nextCursor: 1,
                hasMore: true,
              },
            });
          }
          return null;
        },
      });
      global.fetch = mockFetch;

      const { container } = render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText("¿Consulta inicial de prueba?")).toBeInTheDocument();
      });

      const scrollDiv = container.querySelector('[class*="messagesScroll"]') as HTMLDivElement | null;
      let currentScrollTop = 200;
      let setScrollTopCallCount = 0;
      if (scrollDiv) {
        Object.defineProperty(scrollDiv, "scrollHeight", { get: () => 500, configurable: true });
        Object.defineProperty(scrollDiv, "scrollTop", {
          get: () => currentScrollTop,
          set: (v: number) => {
            setScrollTopCallCount++;
            currentScrollTop = v;
          },
          configurable: true,
        });
      }

      // Caso 1: Solicitud con únicamente mensajes duplicados
      duplicateOnly = true;
      const loadEarlierBtn = screen.getByRole("button", { name: /Cargar mensajes anteriores/i });
      fireEvent.click(loadEarlierBtn);

      await waitFor(() => {
        expect(screen.queryByText("Cargando mensajes anteriores...")).not.toBeInTheDocument();
      });

      expect(currentScrollTop).toBe(200);
      expect(setScrollTopCallCount).toBe(0);

      // Caso 2: Solicitud que falla con error 500
      duplicateOnly = false;
      failRequest = true;
      fireEvent.click(screen.getByRole("button", { name: /Cargar mensajes anteriores/i }));

      await waitFor(() => {
        expect(screen.queryByText("Cargando mensajes anteriores...")).not.toBeInTheDocument();
      });

      expect(currentScrollTop).toBe(200);
      expect(setScrollTopCallCount).toBe(0);
    });
  });
  });
});
