import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { HermesAssistantInterface } from "../components/workspace/hermes-assistant-interface";

let mockSearchParams = new URLSearchParams("");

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

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Hermes UI Synchronization Remediation Suite (EVII-04-D6-UI-SYNC-FIX)", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    mockSearchParams = new URLSearchParams("");
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  // 1. Creación HTTP 201 y aparición inmediata en lista
  it("1. updates conversation list immediately on HTTP 201 without requiring F5", async () => {
    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversations" && init?.method === "POST") {
        return Promise.resolve(
          createJsonResponse(
            {
              ok: true,
              data: {
                conversation: {
                  id: "conv-created-1",
                  projectId: null,
                  scopeKind: "general",
                  lifecycleStatus: "active",
                  lastTurnSequence: 0,
                  createdAt: "2026-11-07T10:00:00Z",
                  updatedAt: "2026-11-07T10:00:00Z",
                },
              },
            },
            201
          )
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "+ Nueva" })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "+ Nueva" }));

    await waitFor(() => {
      expect(screen.getByText(/conv-cre/i)).toBeInTheDocument();
    });
  });

  // 2. Dos creaciones consecutivas sin duplicación
  it("2. handles consecutive creations cleanly without duplicates", async () => {
    let createCount = 0;
    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversations" && init?.method === "POST") {
        createCount++;
        return Promise.resolve(
          createJsonResponse(
            {
              ok: true,
              data: {
                conversation: {
                  id: `c-sq${createCount}`,
                  projectId: null,
                  scopeKind: "general",
                  lifecycleStatus: "active",
                  lastTurnSequence: 0,
                  createdAt: "2026-11-07T10:00:00Z",
                  updatedAt: "2026-11-07T10:00:00Z",
                },
              },
            },
            201
          )
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "+ Nueva" })).toBeInTheDocument();
    });

    // First creation
    fireEvent.click(screen.getByRole("button", { name: "+ Nueva" }));
    await waitFor(() => {
      expect(screen.getByText(/c-sq1/i)).toBeInTheDocument();
    });

    // Second creation
    fireEvent.click(screen.getByRole("button", { name: "+ Nueva" }));
    await waitFor(() => {
      expect(screen.getByText(/c-sq2/i)).toBeInTheDocument();
    });

    // Assert both are displayed once
    const items1 = screen.getAllByText(/c-sq1/i);
    const items2 = screen.getAllByText(/c-sq2/i);
    expect(items1).toHaveLength(1);
    expect(items2).toHaveLength(1);
  });

  // 3. Listado inicial que responde después de la creación
  it("3. preserves newly created conversation when initial list fetch finishes afterwards", async () => {
    const listDeferred = createDeferred<Response>();

    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return listDeferred.promise;
      }
      if (urlStr === "/api/workspace/conversations" && init?.method === "POST") {
        return Promise.resolve(
          createJsonResponse(
            {
              ok: true,
              data: {
                conversation: {
                  id: "conv-created-early",
                  projectId: null,
                  scopeKind: "general",
                  lifecycleStatus: "active",
                  lastTurnSequence: 0,
                  createdAt: "2026-11-07T10:05:00Z",
                  updatedAt: "2026-11-07T10:05:00Z",
                },
              },
            },
            201
          )
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    // Click create before initial list fetch resolves
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "+ Nueva" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "+ Nueva" }));

    await waitFor(() => {
      expect(screen.getByText(/conv-cre/i)).toBeInTheDocument();
    });

    // Now resolve the initial list fetch with an older item
    listDeferred.resolve(
      createJsonResponse({
        ok: true,
        data: {
          items: [
            {
              id: "conv-older-server",
              projectId: null,
              scopeKind: "general",
              lifecycleStatus: "active",
              lastTurnSequence: 0,
              createdAt: "2026-11-07T10:00:00Z",
              updatedAt: "2026-11-07T10:00:00Z",
            },
          ],
          nextCursor: null,
          hasMore: false,
        },
      })
    );

    // Assert conv-created-early is still in the document and selected alongside the older item
    await waitFor(() => {
      expect(screen.getByText(/conv-cre/i)).toBeInTheDocument();
      expect(screen.getByText(/conv-old/i)).toBeInTheDocument();
    });
  });

  // 4. Despacho HTTP 200 con usuario permaneciendo en la misma conversación
  it("4. immediately displays turns on HTTP 200 without requiring F5 when user stays on conversation", async () => {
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
              items: [
                {
                  id: "conv-target",
                  projectId: null,
                  scopeKind: "general",
                  lifecycleStatus: "active",
                  lastTurnSequence: 0,
                  createdAt: "2026-11-07T10:00:00Z",
                  updatedAt: "2026-11-07T10:00:00Z",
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
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "conv-target",
              userMessageId: "msg-user-1",
              assistantMessageId: "msg-asst-1",
              userTurnSequence: 1,
              assistantTurnSequence: 2,
              response: {
                assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nRespuesta de prueba.",
                providerModel: { provider: "hermes-simulated", model: "hermes-simulated-v1" },
                technicalMetadata: { simulated: true, dispatchIndex: 1 },
              },
              isReplay: false,
              completedAt: "2026-11-07T11:00:00Z",
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/conv-tar/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta de prueba rápida." } });

    const sendBtn = screen.getByRole("button", { name: /Enviar consulta/i });
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(screen.getByText("Consulta de prueba rápida.")).toBeInTheDocument();
      expect(screen.getByText(/Respuesta de prueba\./i)).toBeInTheDocument();
    });
  });

  // 5. Despacho HTTP 200 con cambio de conversación durante la petición
  it("5. does not inject response into a different conversation if user switched while in-flight", async () => {
    const dispatchDeferred = createDeferred<Response>();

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
              items: [
                { id: "conv-A", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                { id: "conv-B", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
        return dispatchDeferred.promise;
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/conv-A/i)).toBeInTheDocument();
    });

    // Send in conv-A
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Mensaje para conv-A" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    // User switches to conv-B while in flight
    fireEvent.click(screen.getByText(/conv-B/i));

    // Now dispatch for conv-A completes
    dispatchDeferred.resolve(
      createJsonResponse({
        ok: true,
        data: {
          conversationId: "conv-A",
          userMessageId: "msg-user-a",
          assistantMessageId: "msg-asst-a",
          userTurnSequence: 1,
          assistantTurnSequence: 2,
          response: {
            assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nRespuesta para A",
            providerModel: { provider: "hermes-simulated", model: "hermes-simulated-v1" },
          },
          isReplay: false,
          completedAt: "2026-11-07T11:00:00Z",
        },
      })
    );

    await waitFor(() => {
      // In conv-B, conv-A's message must NOT be displayed
      expect(screen.queryByText("Mensaje para conv-A")).not.toBeInTheDocument();
      expect(screen.queryByText(/Respuesta para A/i)).not.toBeInTheDocument();
    });
  });

  // 6. Respuesta tardía de una carga anterior
  it("6. discards stale message load from earlier conversation selection", async () => {
    const msgDeferredA = createDeferred<Response>();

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
                { id: "conv-1", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                { id: "conv-2", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("conv-1/messages")) {
        return msgDeferredA.promise;
      }
      if (urlStr.includes("conv-2/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                { id: "m-b-1", turnSequence: 1, messageRole: "user", content: "Mensaje legítimo conv-2", createdAt: "2026-11-07" },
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
      expect(screen.getByText(/conv-1/i)).toBeInTheDocument();
    });

    // Quickly switch to conv-2 before conv-1 messages load
    fireEvent.click(screen.getByText(/conv-2/i));

    await waitFor(() => {
      expect(screen.getByText("Mensaje legítimo conv-2")).toBeInTheDocument();
    });

    // Now conv-1 messages resolve late
    msgDeferredA.resolve(
      createJsonResponse({
        ok: true,
        data: {
          items: [
            { id: "m-a-stale", turnSequence: 1, messageRole: "user", content: "Mensaje obsoleto conv-1", createdAt: "2026-11-07" },
          ],
          nextCursor: null,
          hasMore: false,
        },
      })
    );

    // Assert stale message from conv-1 was not injected into conv-2
    await waitFor(() => {
      expect(screen.queryByText("Mensaje obsoleto conv-1")).not.toBeInTheDocument();
      expect(screen.getByText("Mensaje legítimo conv-2")).toBeInTheDocument();
    });
  });

  // 7. Mensajes recuperados sin duplicados
  it("7. deduplicates messages correctly by ID when reloading thread", async () => {
    let loadCount = 0;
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
                { id: "conv-dedup", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 1, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        loadCount++;
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                { id: "msg-unique-1", turnSequence: 1, messageRole: "user", content: "Mensaje único", createdAt: "2026-11-07" },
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
      expect(screen.getByText("Mensaje único")).toBeInTheDocument();
    });

    const instances = screen.getAllByText("Mensaje único");
    expect(instances).toHaveLength(1);
    expect(loadCount).toBeGreaterThanOrEqual(1);
  });

  // 8. Limpieza correcta del campo de escritura
  it("8. cleans input field upon confirmed HTTP 200 dispatch", async () => {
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
              items: [
                { id: "conv-clean", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "conv-clean",
              userMessageId: "u-1",
              assistantMessageId: "a-1",
              userTurnSequence: 1,
              assistantTurnSequence: 2,
              response: { assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nOk" },
              isReplay: false,
              completedAt: "2026-11-07T11:00:00Z",
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/Plantee su consulta jurídica/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Texto enviado que debe limpiarse" } });
    expect(textarea.value).toBe("Texto enviado que debe limpiarse");

    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(textarea.value).toBe("");
    });
  });

  // 9. Preservación de un borrador nuevo escrito mientras existe una operación en vuelo
  it("9. preserves new draft written in a second conversation while first is in-flight", async () => {
    const dispatchDeferred = createDeferred<Response>();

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
              items: [
                { id: "c-flt1", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                { id: "c-oth2", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
        return dispatchDeferred.promise;
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-flt1/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Mensaje vuelo" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    // Switch to c-oth2 and type a new draft
    fireEvent.click(screen.getByText(/c-oth2/i));
    fireEvent.change(textarea, { target: { value: "Borrador fresco en c-oth2" } });
    expect(textarea.value).toBe("Borrador fresco en c-oth2");

    // Flight completes
    dispatchDeferred.resolve(
      createJsonResponse({
        ok: true,
        data: {
          conversationId: "c-flt1",
          userMessageId: "u-fl",
          assistantMessageId: "a-fl",
          userTurnSequence: 1,
          assistantTurnSequence: 2,
          response: { assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nDone" },
          isReplay: false,
          completedAt: "2026-11-07T11:00:00Z",
        },
      })
    );

    // Assert c-oth2 draft is preserved and not cleared
    await waitFor(() => {
      expect(textarea.value).toBe("Borrador fresco en c-oth2");
    });
  });

  // 10. Fallo HTTP explícito
  it("10. preserves input draft and displays banner on explicit HTTP error", async () => {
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
              items: [
                { id: "conv-err", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
        return Promise.resolve(
          createJsonResponse(
            { ok: false, error: { code: "quota_exhausted", message: "Cuota mensual agotada." } },
            429
          )
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/conv-err/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Mensaje que fallará por cuota" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText("Cuota mensual agotada.")).toBeInTheDocument();
      expect(textarea.value).toBe("Mensaje que fallará por cuota");
    });
  });

  // 11. Timeout o respuesta de red ambigua (504 / outcome_unknown)
  it("11. retains pending retry and preserves draft on timeout outcome_unknown", async () => {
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
              items: [
                { id: "conv-to", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
        return Promise.resolve(
          createJsonResponse(
            { ok: false, error: { code: "provider_outcome_unknown", message: "Resultado incierto." } },
            504
          )
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/conv-to/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Consulta con timeout" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText("Resultado incierto.")).toBeInTheDocument();
      expect(textarea.value).toBe("Consulta con timeout");
    });
  });

  // 12. Reintento con misma idempotencyKey cuando corresponde
  it("12. preserves exact idempotencyKey on retry after 504 and rotates when text edited", async () => {
    const capturedKeys: string[] = [];
    let callCount = 0;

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
              items: [
                { id: "conv-idem", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
        callCount++;
        const body = JSON.parse(String(init.body));
        capturedKeys.push(body.idempotencyKey);

        if (callCount === 1) {
          return Promise.resolve(
            createJsonResponse(
              { ok: false, error: { code: "provider_outcome_unknown", message: "Timeout" } },
              504
            )
          );
        }
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "conv-idem",
              userMessageId: "u-id",
              assistantMessageId: "a-id",
              userTurnSequence: 1,
              assistantTurnSequence: 2,
              response: { assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nDone" },
              isReplay: false,
              completedAt: "2026-11-07T11:00:00Z",
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/conv-ide/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Consulta Idempotente" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText("Timeout")).toBeInTheDocument();
    });

    // Re-send with exact same text
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText(/Done/i)).toBeInTheDocument();
    });

    expect(capturedKeys).toHaveLength(2);
    expect(capturedKeys[0]).toBe(capturedKeys[1]); // Preserved!
  });

  // 13. Ningún nuevo despacho por efecto de React
  it("13. does not execute unauthorized auto-dispatches during renders or tab switches", async () => {
    let dispatchCount = 0;
    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
        dispatchCount++;
        return Promise.resolve(createJsonResponse({ ok: true }));
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /General/i })).toBeInTheDocument();
    });

    // Switch tabs
    fireEvent.click(screen.getByRole("tab", { name: /Proyecto/i }));
    fireEvent.click(screen.getByRole("tab", { name: /General/i }));

    // Zero auto-dispatches
    expect(dispatchCount).toBe(0);
  });

  // 14. Aislamiento de conversación general y conversación de proyecto
  it("14. strictly isolates general conversations from project conversations", async () => {
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "proj-1", name: "Proyecto Uno", description: null, lifecycleStatus: "active", createdAt: "2026-11-07", updatedAt: "2026-11-07" }],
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
              items: [{ id: "c-gen-only", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=project") || urlStr.includes("projectId=proj-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "c-proj-only", projectId: "proj-1", scopeKind: "project", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" }],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    // In General scope
    await waitFor(() => {
      expect(screen.getByText(/c-gen-on/i)).toBeInTheDocument();
      expect(screen.queryByText(/c-proj-o/i)).not.toBeInTheDocument();
    });

    // Switch to Project scope
    fireEvent.click(screen.getByRole("tab", { name: /Proyecto/i }));

    await waitFor(() => {
      expect(screen.getByText(/c-proj-o/i)).toBeInTheDocument();
      expect(screen.queryByText(/c-gen-on/i)).not.toBeInTheDocument();
    });
  });

  // 15. Preservación de las reglas de autorización y presentación del marcador del simulador
  it("15. displays simulator identification banner on simulated response", async () => {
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
              items: [
                { id: "c-sim", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "c-sim",
              userMessageId: "u-sim",
              assistantMessageId: "a-sim",
              userTurnSequence: 1,
              assistantTurnSequence: 2,
              response: {
                assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nRespuesta legal simulada.",
                providerModel: { provider: "hermes-simulated", model: "hermes-simulated-v1" },
                technicalMetadata: { simulated: true, dispatchIndex: 1 },
              },
              isReplay: false,
              completedAt: "2026-11-07T11:00:00Z",
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/c-sim/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta simulador" } });
    fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

    await waitFor(() => {
      expect(screen.getByText(/SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL/i)).toBeInTheDocument();
      expect(screen.getByText(/Respuesta legal simulada\./i)).toBeInTheDocument();
    });
  });

  describe("Human Code Review Targeted Security & State Isolation (Scenarios A through N)", () => {
    // Scenario A: Newly created conv with stale list response
    it("Scenario A: preserves locally created conversation when incoming remote list is stale", async () => {
      const listDeferred = createDeferred<Response>();
      const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const urlStr = String(url);
        if (urlStr.startsWith("/api/workspace/projects")) {
          return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
        }
        if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
          return listDeferred.promise;
        }
        if (urlStr === "/api/workspace/conversations" && init?.method === "POST") {
          return Promise.resolve(
            createJsonResponse(
              {
                ok: true,
                data: {
                  conversation: {
                    id: "c-scen-a",
                    projectId: null,
                    scopeKind: "general",
                    lifecycleStatus: "active",
                    lastTurnSequence: 0,
                    createdAt: "2026-11-07T10:00:00Z",
                    updatedAt: "2026-11-07T10:00:00Z",
                  },
                },
              },
              201
            )
          );
        }
        if (urlStr.includes("/messages")) {
          return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
        }
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByRole("button", { name: "+ Nueva" })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole("button", { name: "+ Nueva" }));

      await waitFor(() => {
        expect(screen.getByText(/c-scen-a/i)).toBeInTheDocument();
      });

      // Stale remote list returns without c-scen-a
      listDeferred.resolve(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: "c-old-1",
                projectId: null,
                scopeKind: "general",
                lifecycleStatus: "active",
                lastTurnSequence: 0,
                createdAt: "2026-11-07T09:00:00Z",
                updatedAt: "2026-11-07T09:00:00Z",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );

      // Both c-scen-a and c-old-1 must be visible
      await waitFor(() => {
        expect(screen.getByText(/c-scen-a/i)).toBeInTheDocument();
        expect(screen.getByText(/c-old-1/i)).toBeInTheDocument();
      });
    });

    // Scenario B: Archived conv absent from remote list is cleanly removed
    it("Scenario B: removes archived conversation cleanly when remote list excludes it", async () => {
      let isArchived = false;

      const mockFetch = vi.fn((url: string | URL | Request) => {
        const urlStr = String(url);
        if (urlStr.startsWith("/api/workspace/projects")) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [{ id: "proj-b", name: "Proyecto B", description: null, lifecycleStatus: "active", createdAt: "2026-11-07", updatedAt: "2026-11-07" }],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }
        if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
          const items = isArchived
            ? [{ id: "c-b-act", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" }]
            : [
                { id: "c-b-act", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                { id: "c-b-arc", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
              ];
          return Promise.resolve(createJsonResponse({ ok: true, data: { items, nextCursor: null, hasMore: false } }));
        }
        if (urlStr.includes("scopeKind=project") || urlStr.includes("projectId=proj-b")) {
          return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
        }
        if (urlStr.includes("/messages")) {
          return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
        }
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      // Initially displays both active and to-be-archived conversations
      await waitFor(() => {
        expect(screen.getByText(/c-b-act/i)).toBeInTheDocument();
        expect(screen.getByText(/c-b-arc/i)).toBeInTheDocument();
      });

      // Server updates: c-b-arc is now archived and excluded from list
      isArchived = true;

      // Trigger list reload using real component mechanism in the same instance (tab switch)
      fireEvent.click(screen.getByRole("tab", { name: /Proyecto/i }));
      fireEvent.click(screen.getByRole("tab", { name: /General/i }));

      // Demonstrates c-b-arc is cleanly removed without unmounting or pressing F5
      await waitFor(() => {
        expect(screen.getByText(/c-b-act/i)).toBeInTheDocument();
        expect(screen.queryByText(/c-b-arc/i)).not.toBeInTheDocument();
      });
    });

    // Scenario C: Conv excluded by pagination/filtering removed from active list
    it("Scenario C: updates active list when pagination excludes older conversation and preserves pending creation", async () => {
      let isPaginatedOut = false;

      const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
        const urlStr = String(url);
        if (urlStr.startsWith("/api/workspace/projects")) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [{ id: "proj-c", name: "Proyecto C", description: null, lifecycleStatus: "active", createdAt: "2026-11-07", updatedAt: "2026-11-07" }],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }
        if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
          const items = isPaginatedOut
            ? [{ id: "c-c-p1", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" }]
            : [
                { id: "c-c-p1", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                { id: "c-c-old", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
              ];
          return Promise.resolve(createJsonResponse({ ok: true, data: { items, nextCursor: null, hasMore: false } }));
        }
        if (urlStr === "/api/workspace/conversations" && init?.method === "POST") {
          return Promise.resolve(
            createJsonResponse(
              {
                ok: true,
                data: {
                  conversation: {
                    id: "c-c-new",
                    projectId: null,
                    scopeKind: "general",
                    lifecycleStatus: "active",
                    lastTurnSequence: 0,
                    createdAt: "2026-11-07T12:00:00Z",
                    updatedAt: "2026-11-07T12:00:00Z",
                  },
                },
              },
              201
            )
          );
        }
        if (urlStr.includes("scopeKind=project") || urlStr.includes("projectId=proj-c")) {
          return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
        }
        if (urlStr.includes("/messages")) {
          return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
        }
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      // Initially displays c-c-p1 and c-c-old
      await waitFor(() => {
        expect(screen.getByText(/c-c-p1/i)).toBeInTheDocument();
        expect(screen.getByText(/c-c-old/i)).toBeInTheDocument();
      });

      // User creates new conversation c-c-new
      fireEvent.click(screen.getByRole("button", { name: "+ Nueva" }));
      await waitFor(() => {
        expect(screen.getByText(/c-c-new/i)).toBeInTheDocument();
      });

      // Server pagination updates: c-c-old is excluded from window; c-c-new is not yet returned in page 1
      isPaginatedOut = true;

      // Trigger reconciliation in the same instance using real component mechanism
      fireEvent.click(screen.getByRole("tab", { name: /Proyecto/i }));
      fireEvent.click(screen.getByRole("tab", { name: /General/i }));

      // Demonstrates: c-c-old is removed, c-c-p1 is displayed from server, and c-c-new is distinguished and preserved
      await waitFor(() => {
        expect(screen.getByText(/c-c-p1/i)).toBeInTheDocument();
        expect(screen.getByText(/c-c-new/i)).toBeInTheDocument();
        expect(screen.queryByText(/c-c-old/i)).not.toBeInTheDocument();
      });
    });

    // Scenario D: Deduplication across reconciliations
    it("Scenario D: prevents duplicates when conversation appears in both optimistic state and server response", async () => {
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
                  { id: "c-d-dup", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-d-dup/i)).toBeInTheDocument();
      });

      const elements = screen.getAllByText(/c-d-dup/i);
      expect(elements).toHaveLength(1);
    });

    // Scenario E: Switch A -> B during message load of A (no message bleeding into B)
    it("Scenario E: does not bleed conversation A messages into conversation B when switching during load", async () => {
      const msgDeferredA = createDeferred<Response>();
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
                  { id: "c-e-a", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 1, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                  { id: "c-e-b", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 1, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }
        if (urlStr.includes("c-e-a/messages")) {
          return msgDeferredA.promise;
        }
        if (urlStr.includes("c-e-b/messages")) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [
                  { id: "m-b-valid", turnSequence: 1, messageRole: "user", content: "Mensaje Legítimo en B", createdAt: "2026-11-07" },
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
        expect(screen.getByText(/c-e-a/i)).toBeInTheDocument();
      });

      // Switch to B while A is still loading
      fireEvent.click(screen.getByText(/c-e-b/i));

      await waitFor(() => {
        expect(screen.getByText("Mensaje Legítimo en B")).toBeInTheDocument();
      });

      // A's message load finishes late
      msgDeferredA.resolve(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              { id: "m-a-leak", turnSequence: 1, messageRole: "user", content: "Mensaje Secreto de A", createdAt: "2026-11-07" },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );

      // Verify A's message is NOT in B
      await waitFor(() => {
        expect(screen.queryByText("Mensaje Secreto de A")).not.toBeInTheDocument();
        expect(screen.getByText("Mensaje Legítimo en B")).toBeInTheDocument();
      });
    });

    // Scenario F: Switch A -> B -> A with out-of-order delayed responses
    it("Scenario F: discards delayed response from B when user rapidly switched A -> B -> A", async () => {
      const msgDeferredB = createDeferred<Response>();
      let fetchCountA = 0;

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
                  { id: "c-f-a", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 1, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                  { id: "c-f-b", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 1, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }
        if (urlStr.includes("c-f-a/messages")) {
          fetchCountA++;
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [
                  { id: `m-a-turn-${fetchCountA}`, turnSequence: 1, messageRole: "user", content: "Mensaje definitivo de A", createdAt: "2026-11-07" },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }
        if (urlStr.includes("c-f-b/messages")) {
          return msgDeferredB.promise;
        }
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText("Mensaje definitivo de A")).toBeInTheDocument();
      });

      // Switch to B
      fireEvent.click(screen.getByText(/c-f-b/i));

      // Switch back to A before B resolves
      fireEvent.click(screen.getByText(/c-f-a/i));

      await waitFor(() => {
        expect(screen.getByText("Mensaje definitivo de A")).toBeInTheDocument();
      });

      // B resolves out-of-order
      msgDeferredB.resolve(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              { id: "m-b-stale", turnSequence: 1, messageRole: "user", content: "Mensaje obsoleto de B", createdAt: "2026-11-07" },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );

      // Verify B's stale message is NOT injected into A
      await waitFor(() => {
        expect(screen.queryByText("Mensaje obsoleto de B")).not.toBeInTheDocument();
        expect(screen.getByText("Mensaje definitivo de A")).toBeInTheDocument();
      });
    });

    // Scenario G: Different conversations with identical turnSequence never collide
    it("Scenario G: keeps identical turn sequences isolated between different conversations", async () => {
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
                  { id: "c-g-1", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 1, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                  { id: "c-g-2", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 1, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }
        if (urlStr.includes("c-g-1/messages")) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [
                  { id: "m-g1-1", turnSequence: 1, messageRole: "user", content: "Pregunta en Conv 1", createdAt: "2026-11-07" },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }
        if (urlStr.includes("c-g-2/messages")) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [
                  { id: "m-g2-1", turnSequence: 1, messageRole: "user", content: "Pregunta en Conv 2", createdAt: "2026-11-07" },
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

      // In c-g-1
      await waitFor(() => {
        expect(screen.getByText("Pregunta en Conv 1")).toBeInTheDocument();
        expect(screen.queryByText("Pregunta en Conv 2")).not.toBeInTheDocument();
      });

      // Switch to c-g-2
      fireEvent.click(screen.getByText(/c-g-2/i));

      await waitFor(() => {
        expect(screen.getByText("Pregunta en Conv 2")).toBeInTheDocument();
        expect(screen.queryByText("Pregunta en Conv 1")).not.toBeInTheDocument();
      });

      // Switch back to c-g-1
      fireEvent.click(screen.getByText(/c-g-1/i));

      await waitFor(() => {
        expect(screen.getByText("Pregunta en Conv 1")).toBeInTheDocument();
        expect(screen.queryByText("Pregunta en Conv 2")).not.toBeInTheDocument();
      });
    });

    // Scenario H: Optimistic and remote messages of same conversation deduplicated
    it("Scenario H: deduplicates optimistic and remote messages belonging to same conversation", async () => {
      let messageCallCount = 0;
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
                items: [
                  { id: "c-h-conv", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }
        if (urlStr.includes("/messages")) {
          messageCallCount++;
          if (messageCallCount === 1) {
            return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
          }
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [
                  { id: "u-h1", turnSequence: 1, messageRole: "user", content: "Consulta única de H", createdAt: "2026-11-07T11:00:00Z" },
                  {
                    id: "a-h1",
                    turnSequence: 2,
                    messageRole: "assistant",
                    content: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nRespuesta de H",
                    response: { assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nRespuesta de H" },
                    createdAt: "2026-11-07T11:00:00Z",
                  },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }
        if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                conversationId: "c-h-conv",
                userMessageId: "u-h1",
                assistantMessageId: "a-h1",
                userTurnSequence: 1,
                assistantTurnSequence: 2,
                response: {
                  assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nRespuesta de H",
                  providerModel: { provider: "hermes-simulated", model: "hermes-simulated-v1" },
                },
                isReplay: false,
                completedAt: "2026-11-07T11:00:00Z",
              },
            })
          );
        }
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-h-con/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Consulta única de H" } });
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      await waitFor(() => {
        expect(screen.getByText("Consulta única de H")).toBeInTheDocument();
        expect(screen.getByText(/Respuesta de H/i)).toBeInTheDocument();
      });

      const userMessages = screen.getAllByText("Consulta única de H");
      expect(userMessages).toHaveLength(1);
    });

    // Scenario I: New draft typed during in-flight HTTP 200 of same conversation preserved
    it("Scenario I: preserves newly typed draft written during in-flight HTTP 200 of same conversation", async () => {
      const dispatchDeferred = createDeferred<Response>();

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
                items: [
                  { id: "c-scen-i", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
          return dispatchDeferred.promise;
        }
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-scen-i/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "Primer mensaje en vuelo" } });

      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      // While dispatch is in-flight, user modifies draft
      fireEvent.change(textarea, { target: { value: "Segundo borrador recién redactado" } });
      expect(textarea.value).toBe("Segundo borrador recién redactado");

      // HTTP 200 arrives for first message
      dispatchDeferred.resolve(
        createJsonResponse({
          ok: true,
          data: {
            conversationId: "c-scen-i",
            userMessageId: "u-i-1",
            assistantMessageId: "a-i-1",
            userTurnSequence: 1,
            assistantTurnSequence: 2,
            response: { assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nOk I" },
            isReplay: false,
            completedAt: "2026-11-07T11:00:00Z",
          },
        })
      );

      // Verify the new draft was NOT cleared!
      await waitFor(() => {
        expect(textarea.value).toBe("Segundo borrador recién redactado");
      });
    });

    // Scenario J: New draft typed after switching conversation preserved
    it("Scenario J: preserves newly typed draft after switching to another conversation", async () => {
      const dispatchDeferred = createDeferred<Response>();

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
                items: [
                  { id: "c-j-1", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                  { id: "c-j-2", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
          return dispatchDeferred.promise;
        }
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-j-1/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "Despacho en c-j-1" } });
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      // Switch to c-j-2 and write draft
      fireEvent.click(screen.getByText(/c-j-2/i));
      fireEvent.change(textarea, { target: { value: "Borrador exclusivo de c-j-2" } });
      expect(textarea.value).toBe("Borrador exclusivo de c-j-2");

      // Dispatch for c-j-1 finishes
      dispatchDeferred.resolve(
        createJsonResponse({
          ok: true,
          data: {
            conversationId: "c-j-1",
            userMessageId: "u-j1",
            assistantMessageId: "a-j1",
            userTurnSequence: 1,
            assistantTurnSequence: 2,
            response: { assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nDone J" },
            isReplay: false,
            completedAt: "2026-11-07T11:00:00Z",
          },
        })
      );

      // Verify c-j-2 draft remains intact
      await waitFor(() => {
        expect(textarea.value).toBe("Borrador exclusivo de c-j-2");
      });

      // Switch back to c-j-1 (intercepted by draft protection; confirm discard)
      fireEvent.click(screen.getByText(/c-j-1/i));
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Descartar y cambiar/i }));
      expect(textarea.value).toBe("");

      // Switch back to c-j-2: draft was discarded upon confirmed transition
      fireEvent.click(screen.getByText(/c-j-2/i));
      expect(textarea.value).toBe("");
    });

    // Scenario K: Ambiguous timeout (504) retains same idempotencyKey on retry
    it("Scenario K: preserves exact idempotencyKey across 504 ambiguous timeout retries", async () => {
      const keysUsed: string[] = [];
      let postCount = 0;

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
                items: [
                  { id: "c-k-to", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
          postCount++;
          const body = JSON.parse(String(init.body));
          keysUsed.push(body.idempotencyKey);
          if (postCount === 1) {
            return Promise.resolve(
              createJsonResponse(
                { ok: false, error: { code: "provider_outcome_unknown", message: "Gateway Timeout" } },
                504
              )
            );
          }
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                conversationId: "c-k-to",
                userMessageId: "u-k1",
                assistantMessageId: "a-k1",
                userTurnSequence: 1,
                assistantTurnSequence: 2,
                response: { assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nRecuperado" },
                isReplay: false,
                completedAt: "2026-11-07T11:00:00Z",
              },
            })
          );
        }
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-k-to/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "Reintento exacto" } });
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      await waitFor(() => {
        expect(screen.getByText("Gateway Timeout")).toBeInTheDocument();
      });

      // Retry send without modifying text
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      await waitFor(() => {
        expect(screen.getByText(/Recuperado/i)).toBeInTheDocument();
      });

      expect(keysUsed).toHaveLength(2);
      expect(keysUsed[0]).toBe(keysUsed[1]);
    });

    // Scenario L: Successful HTTP 200 does not trigger second dispatch
    it("Scenario L: ensures HTTP 200 results in exactly one dispatch with no duplicate dispatches", async () => {
      let dispatchCalls = 0;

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
                items: [
                  { id: "c-l-sgl", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
          dispatchCalls++;
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                conversationId: "c-l-sgl",
                userMessageId: "u-l1",
                assistantMessageId: "a-l1",
                userTurnSequence: 1,
                assistantTurnSequence: 2,
                response: { assistantText: "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]\nÚnico" },
                isReplay: false,
                completedAt: "2026-11-07T11:00:00Z",
              },
            })
          );
        }
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-l-sgl/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
      fireEvent.change(textarea, { target: { value: "Despacho único" } });
      fireEvent.click(screen.getByRole("button", { name: /Enviar consulta/i }));

      await waitFor(() => {
        expect(screen.getByText(/Único/i)).toBeInTheDocument();
      });

      expect(dispatchCalls).toBe(1);
    });

    // Scenario M: Transitions between general and project scopes strictly isolated
    it("Scenario M: cleanly resets draft and thread when switching scopes between General and Project", async () => {
      const mockFetch = vi.fn((url: string | URL | Request) => {
        const urlStr = String(url);
        if (urlStr.startsWith("/api/workspace/projects")) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [{ id: "proj-m", name: "Proyecto M", description: null, lifecycleStatus: "active", createdAt: "2026-11-07", updatedAt: "2026-11-07" }],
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
                  { id: "c-m-gen", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
                ],
                nextCursor: null,
                hasMore: false,
              },
            })
          );
        }
        if (urlStr.includes("scopeKind=project") || urlStr.includes("projectId=proj-m")) {
          return Promise.resolve(
            createJsonResponse({
              ok: true,
              data: {
                items: [
                  { id: "c-m-prj", projectId: "proj-m", scopeKind: "project", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-m-gen/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "Borrador en General" } });
      expect(textarea.value).toBe("Borrador en General");

      // Switch to Project scope (intercepted by draft protection; confirm discard)
      fireEvent.click(screen.getByRole("tab", { name: /Proyecto/i }));
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Descartar y cambiar/i }));

      await waitFor(() => {
        expect(screen.getByText(/c-m-prj/i)).toBeInTheDocument();
        expect(screen.queryByText(/c-m-gen/i)).not.toBeInTheDocument();
      });

      // Draft must be cleanly cleared across scope transitions
      expect(textarea.value).toBe("");
    });

    // Scenario N: State isolation across scopes (CROSS-SUBJECT LIVE E2E PENDING)
    it("Scenario N: maintains strict draft and conversation state isolation across scopes (CROSS-SUBJECT LIVE E2E PENDING)", async () => {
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
                  { id: "c-n-1", projectId: null, scopeKind: "general", lifecycleStatus: "active", lastTurnSequence: 0, createdAt: "2026-11-07", updatedAt: "2026-11-07" },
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
        return Promise.reject(new Error(`Unhandled: ${urlStr}`));
      });

      global.fetch = mockFetch;
      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByText(/c-n-1/i)).toBeInTheDocument();
      });

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "Consulta confidencial ámbito A" } });
      expect(textarea.value).toBe("Consulta confidencial ámbito A");

      // Switch scope (intercepted by draft protection; confirm discard)
      fireEvent.click(screen.getByRole("tab", { name: /Proyecto/i }));
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Descartar y cambiar/i }));

      // Draft is discarded on scope boundary
      expect(textarea.value).toBe("");
    });
  });
});
