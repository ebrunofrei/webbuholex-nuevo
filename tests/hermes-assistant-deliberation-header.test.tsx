import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { HermesAssistantInterface } from "../components/workspace/hermes-assistant-interface";

let mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
const mockRouterPush = vi.fn();
const mockRouterReplace = vi.fn();

vi.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({
    push: mockRouterPush,
    replace: mockRouterReplace,
  }),
  usePathname: () => "/app/asistente",
}));

function createJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("HermesAssistantInterface - Deliberation Header (F2-UX-I3-I2 Criteria C1-C10)", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    mockRouterPush.mockReset();
    mockRouterReplace.mockReset();
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const setupDefaultFetch = () => {
    return vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-1",
                  name: "Expediente Casación 4512-2023",
                  description: "Materia civil contractual",
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:00:00Z",
                },
                {
                  id: "p-2",
                  name: "Amparo Constitucional BúhoLex",
                  description: "Derecho a la debida motivación",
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
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-gen-1",
                  scopeKind: "general",
                  lastTurnSequence: 1,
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
                  id: "msg-1",
                  turnSequence: 1,
                  messageRole: "user",
                  content: "Consulta inicial de casación",
                  createdAt: "2026-10-30T10:01:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: { items: [] } }));
    });
  };

  it("C1: En ámbito general muestra 'Sala de Deliberación', 'General' y no muestra proyecto ni enlace de retorno", async () => {
    mockSearchParams = new URLSearchParams("");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: /Sala de Deliberación/i })).toBeInTheDocument();
    });

    // Check Sala de Deliberación and General scope badge
    expect(screen.getByText("Sala de Deliberación")).toBeInTheDocument();
    expect(screen.getByText("General")).toBeInTheDocument();
    // Subtitle displays general conversation
    expect(screen.getByText(/Conversación general/i)).toBeInTheDocument();
    // No "Ver expediente" link in general scope
    expect(screen.queryByRole("link", { name: /Ver expediente/i })).not.toBeInTheDocument();
  });

  it("C2: En ámbito de proyecto válido muestra nombre real y enlace de retorno exacto hacia /app/proyectos/[projectId]", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: /Sala de Deliberación/i })).toBeInTheDocument();
    });

    // Scope badge indicates Expediente
    expect(screen.getByText("Expediente")).toBeInTheDocument();

    // Displays real project name in header context text
    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Expediente Casación 4512-2023/i)).toBeInTheDocument();
    });

    // Return link points to exact project dossier
    const returnLink = screen.getByRole("link", { name: /Regresar al expediente Expediente Casación 4512-2023/i });
    expect(returnLink).toBeInTheDocument();
    expect(returnLink).toHaveAttribute("href", "/app/proyectos/p-1");
  });

  it("C3: Cuando el proyecto no existe o no se resuelve, no inventa nombres ni enlaces hacia expedientes arbitrarios", async () => {
    const unresolvableUuid = "99999999-9999-9999-9999-999999999999";
    mockSearchParams = new URLSearchParams(`projectId=${unresolvableUuid}`);
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects?")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes(unresolvableUuid)) {
        return Promise.resolve(
          createJsonResponse({ ok: false, error: { code: "not_found", message: "Recurso no encontrado." } }, 404)
        );
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: { items: [] } }));
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: /Sala de Deliberación/i })).toBeInTheDocument();
    });

    // Verifica que se solicita realmente GET /api/workspace/projects/[projectId]
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/workspace/projects/${unresolvableUuid}`),
        expect.anything()
      );
    });

    // Shows unresolved notice honestly
    await waitFor(() => {
      expect(screen.getByText(/Proyecto no encontrado o no disponible/i)).toBeInTheDocument();
    });

    // No return link rendered
    expect(screen.queryByRole("link", { name: /Ver expediente/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Regresar al expediente/i })).not.toBeInTheDocument();
  });

  it("C4: Preserva contexto y sincroniza parámetros sin desincronizar la Sala", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Expediente Casación 4512-2023/i)).toBeInTheDocument();
    });

    // Turn indicator visible in header
    expect(screen.getByText(/Turno #2/i)).toBeInTheDocument();
    const returnLink = screen.getByRole("link", { name: /Regresar al expediente Expediente Casación 4512-2023/i });
    expect(returnLink).toHaveAttribute("href", "/app/proyectos/p-1");
  });

  it("C5: Transición entre proyectos actualiza inmediatamente el nombre y el enlace sin remanentes del anterior", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Expediente Casación 4512-2023/i)).toBeInTheDocument();
    });

    // Select project p-2
    const projectSelect = screen.getByRole("combobox", { name: /Seleccionar proyecto/i });
    fireEvent.change(projectSelect, { target: { value: "p-2" } });

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Amparo Constitucional BúhoLex/i)).toBeInTheDocument();
    });

    const returnLink = screen.getByRole("link", { name: /Regresar al expediente Amparo Constitucional BúhoLex/i });
    expect(returnLink).toBeInTheDocument();
    expect(returnLink).toHaveAttribute("href", "/app/proyectos/p-2");
    expect(screen.queryByText(/Proyecto: Expediente Casación 4512-2023/i)).not.toBeInTheDocument();
  });

  it("C6: Si hay un borrador no enviado, al hacer clic en 'Ver expediente' intercepta con diálogo de advertencia", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Expediente Casación 4512-2023/i)).toBeInTheDocument();
    });

    // Write draft in composer
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica o análisis jurisprudencial/i);
    fireEvent.change(textarea, { target: { value: "Borrador de casación pendiente de envío" } });

    // Click return link with draft present
    const returnLink = screen.getByRole("link", { name: /Regresar al expediente Expediente Casación 4512-2023/i });
    fireEvent.click(returnLink);

    // Alert dialog opens
    await waitFor(() => {
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(screen.getByText(/Borrador sin enviar/i)).toBeInTheDocument();
    });

    // Router push was intercepted and not called yet
    expect(mockRouterPush).not.toHaveBeenCalled();

    // Confirm discard
    const confirmBtn = screen.getByRole("button", { name: /Descartar y cambiar/i });
    fireEvent.click(confirmBtn);

    // Now router pushes to project dossier
    expect(mockRouterPush).toHaveBeenCalledWith("/app/proyectos/p-1");
  });

  it("C6: Permite navegación nativa con teclas modificadoras (Ctrl/Cmd/Shift/Alt o botón central) sin diálogo", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Expediente Casación 4512-2023/i)).toBeInTheDocument();
    });

    // Write draft
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica o análisis jurisprudencial/i);
    fireEvent.change(textarea, { target: { value: "Borrador de prueba" } });

    const returnLink = screen.getByRole("link", { name: /Regresar al expediente Expediente Casación 4512-2023/i });

    // Ctrl + Click
    fireEvent.click(returnLink, { ctrlKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Meta (Cmd) + Click
    fireEvent.click(returnLink, { metaKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Shift + Click
    fireEvent.click(returnLink, { shiftKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Middle click (button 1)
    fireEvent.click(returnLink, { button: 1 });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("C6: Durante procesamiento activo (isProcessing), el enlace de retorno bloquea navegación", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    let resolveDispatch: (res: Response) => void;
    const dispatchPromise = new Promise<Response>((resolve) => {
      resolveDispatch = resolve;
    });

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
                  name: "Expediente Casación 4512-2023",
                  lifecycleStatus: "active",
                },
              ],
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
                  lastTurnSequence: 1,
                  lifecycleStatus: "active",
                },
              ],
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-1/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [] } }));
      }
      if (urlStr.startsWith("/api/workspace/conversation")) {
        return dispatchPromise;
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: { items: [] } }));
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/Proyecto: Expediente Casación 4512-2023/i)).toBeInTheDocument();
    });

    // Submit a message to enter isProcessing
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica o análisis jurisprudencial/i);
    fireEvent.change(textarea, { target: { value: "Consulta en procesamiento" } });
    const sendButton = screen.getByRole("button", { name: /Enviar consulta/i });
    fireEvent.click(sendButton);

    // Expect processing state
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Procesando.../i })).toBeInTheDocument();
    });

    const returnLink = screen.getByRole("link", { name: /navegación en esta pestaña pausada durante consulta/i });
    expect(returnLink).toBeInTheDocument();
    expect(returnLink).not.toHaveAttribute("aria-disabled", "true");
    expect(returnLink).toHaveAttribute("title", expect.stringMatching(/nueva pestaña/i));

    // Plain click while processing is blocked
    fireEvent.click(returnLink, { button: 0 });

    // Must not navigate nor open discard dialog
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Modified click while processing preserves native behavior (does not block or open dialog)
    fireEvent.click(returnLink, { ctrlKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Clean up in-flight promise
    await act(async () => {
      resolveDispatch!(
        createJsonResponse({
          ok: true,
          data: {
            conversationId: "c-1",
            userTurnSequence: 1,
            assistantTurnSequence: 2,
            completedAt: "2026-10-30T10:02:00Z",
            response: {
              assistantText: "Respuesta de deliberación",
              traceId: "tr-1",
            },
          },
        })
      );
    });
  });

  it("C8: Accesibilidad - El enlace posee atributos aria claros y el encabezado mantiene semántica de nivel 2", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      const heading = screen.getByRole("heading", { level: 2, name: /Sala de Deliberación/i });
      expect(heading).toBeInTheDocument();
    });

    expect(screen.getByText("Sala de Deliberación")).toBeInTheDocument();
    const returnLink = await screen.findByRole("link", { name: /Regresar al expediente Expediente Casación 4512-2023/i });
    expect(returnLink).toHaveAttribute("title", "Regresar al Expediente Vivo: Expediente Casación 4512-2023");
  });

  // =========================================================================
  // F2-UX-I3-I2-C1: NUEVA COBERTURA FOCALIZADA DE AUDITORÍA
  // =========================================================================

  it("C1-01: Truncamiento accesible - Nodo .projectNameText posee foco accesible sin fragmentar texto", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    // Elemento accesible con tabIndex 0 y título completo
    const projectNode = await screen.findByTitle("Expediente Casación 4512-2023");
    expect(projectNode).toBeInTheDocument();
    expect(projectNode).toHaveAttribute("tabindex", "0");
    expect(projectNode).toHaveAttribute("aria-label", "Proyecto completo: Expediente Casación 4512-2023");
    // Comprobar que contiene la clase de truncamiento visual
    expect(projectNode.className).toContain("projectNameText");
  });

  it("C1-03: Respuestas 403 simuladas - Ausencia de nombres no confirmados y degradación segura", async () => {
    const forbiddenUuid = "44444444-4444-4444-4444-444444444444";
    mockSearchParams = new URLSearchParams(`projectId=${forbiddenUuid}`);
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects?")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes(forbiddenUuid)) {
        return Promise.resolve(createJsonResponse({ ok: false, error: { code: "forbidden", message: "Acceso denegado." } }, 403));
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: { items: [] } }));
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: /Sala de Deliberación/i })).toBeInTheDocument();
    });

    // Verifica que se solicita realmente GET /api/workspace/projects/[projectId]
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/workspace/projects/${forbiddenUuid}`),
        expect.anything()
      );
    });

    // Muestra aviso de proyecto no disponible
    await waitFor(() => {
      expect(screen.getByText(/Proyecto no encontrado o no disponible/i)).toBeInTheDocument();
    });

    // Sin enlace de retorno arbitrario ni nombres inventados
    expect(screen.queryByRole("link", { name: /Ver expediente/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Regresar al expediente/i })).not.toBeInTheDocument();
  });

  it("C1-03: Respuestas 404 simuladas - Ausencia de nombres no confirmados y transición al ámbito general", async () => {
    const notFoundUuid = "55555555-5555-5555-5555-555555555555";
    mockSearchParams = new URLSearchParams(`projectId=${notFoundUuid}`);
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects?")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes(notFoundUuid)) {
        return Promise.resolve(createJsonResponse({ ok: false, error: { code: "not_found", message: "Recurso no encontrado." } }, 404));
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [] } }));
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: { items: [] } }));
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    // Verifica que se solicita realmente GET /api/workspace/projects/[projectId]
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/workspace/projects/${notFoundUuid}`),
        expect.anything()
      );
    });

    await waitFor(() => {
      expect(screen.getByText(/Proyecto no encontrado o no disponible/i)).toBeInTheDocument();
    });

    // Transición explícita al ámbito general
    const generalTab = screen.getByRole("tab", { name: /General/i });
    fireEvent.click(generalTab);

    // Comprueba limpieza de query params hacia /app/asistente
    await waitFor(() => {
      expect(mockRouterReplace).toHaveBeenCalledWith("/app/asistente");
    });
  });

  it("C1-04: Concurrencia - Respuestas asíncronas no combinan nombre de un proyecto con enlace de otro", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByTitle("Expediente Casación 4512-2023")).toBeInTheDocument();
    });

    const returnLink1 = screen.getByRole("link", { name: /Regresar al expediente Expediente Casación 4512-2023/i });
    expect(returnLink1).toHaveAttribute("href", "/app/proyectos/p-1");

    // Conmuta a proyecto p-2
    const projectSelect = screen.getByRole("combobox", { name: /Seleccionar proyecto/i });
    fireEvent.change(projectSelect, { target: { value: "p-2" } });

    await waitFor(() => {
      expect(screen.getByTitle("Amparo Constitucional BúhoLex")).toBeInTheDocument();
    });

    // Verifica correspondencia estricta e indivisible: nombre p-2 con href /app/proyectos/p-2
    const returnLink2 = screen.getByRole("link", { name: /Regresar al expediente Amparo Constitucional BúhoLex/i });
    expect(returnLink2).toHaveAttribute("href", "/app/proyectos/p-2");
    expect(returnLink2).not.toHaveAttribute("href", "/app/proyectos/p-1");
    expect(screen.queryByTitle("Expediente Casación 4512-2023")).not.toBeInTheDocument();
  });

  it("C1-05: Borrador - Cancelar salida preserva contenido escrito y foco", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByTitle("Expediente Casación 4512-2023")).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica o análisis jurisprudencial/i);
    fireEvent.change(textarea, { target: { value: "Texto valioso que no debe perderse" } });

    const returnLink = screen.getByRole("link", { name: /Regresar al expediente Expediente Casación 4512-2023/i });
    fireEvent.click(returnLink);

    // Diálogo de protección abierto
    await waitFor(() => {
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    });

    // Clic en Permanecer y seguir escribiendo
    const stayButton = screen.getByRole("button", { name: /Permanecer y seguir escribiendo/i });
    fireEvent.click(stayButton);

    // Diálogo cerrado, no hubo navegación y el borrador sigue intacto
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("Texto valioso que no debe perderse");
  });

  it("C1-05: Navegación nativa con Alt+Click y botón central no abre diálogo", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByTitle("Expediente Casación 4512-2023")).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica o análisis jurisprudencial/i);
    fireEvent.change(textarea, { target: { value: "Borrador de prueba" } });

    const returnLink = screen.getByRole("link", { name: /Regresar al expediente Expediente Casación 4512-2023/i });

    // Alt + Click
    fireEvent.click(returnLink, { altKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Context menu / right click (button 2)
    fireEvent.click(returnLink, { button: 2 });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  // =========================================================================
  // F2-UX-I3-I2-C2: CIERRE DE BRECHAS FUNCIONALES Y PROBATORIAS
  // =========================================================================

  it("C2-01: Resolución individual autoritativa de proyecto ausente de la primera página", async () => {
    const validUuid = "11111111-2222-3333-4444-555555555555";
    mockSearchParams = new URLSearchParams(`projectId=${validUuid}&conversationId=c-p2`);

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith(`/api/workspace/projects/${validUuid}`)) {
        // Resolución autoritativa individual exitosa mediante GET /api/workspace/projects/[projectId]
        return Promise.resolve(createJsonResponse({
          ok: true,
          data: {
            project: {
              id: validUuid,
              name: "Expediente Casación 9999-2026 Página 2",
              description: "Proyecto que no estaba en primera página",
              lifecycleStatus: "active",
              createdAt: "2026-11-01T10:00:00Z",
              updatedAt: "2026-11-01T10:00:00Z",
            },
          },
        }));
      }
      if (urlStr.startsWith("/api/workspace/projects")) {
        // Primera página con 50 proyectos donde NO figura validUuid
        const first50 = Array.from({ length: 50 }, (_, i) => ({
          id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`,
          name: `Proyecto Batch ${i}`,
          lifecycleStatus: "active",
        }));
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: first50, nextCursor: 50, hasMore: true } }));
      }
      if (urlStr.startsWith(`/api/workspace/conversations?projectId=${validUuid}`)) {
        return Promise.resolve(createJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: "c-p2",
                projectId: validUuid,
                scopeKind: "project",
                lastTurnSequence: 1,
                lifecycleStatus: "active",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        }));
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: { items: [] } }));
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    // Verifica que se solicita realmente GET /api/workspace/projects/[projectId]
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/workspace/projects/${validUuid}`),
        expect.anything()
      );
    });

    // El encabezado resuelve autoritativamente el proyecto fuera de la primera página
    await waitFor(() => {
      expect(screen.getByTitle("Expediente Casación 9999-2026 Página 2")).toBeInTheDocument();
    });

    const returnLink = screen.getByRole("link", { name: /Regresar al expediente Expediente Casación 9999-2026 Página 2/i });
    expect(returnLink).toHaveAttribute("href", `/app/proyectos/${validUuid}`);
  });

  it("C2-02: Concurrencia real fuera de orden - Respuesta tardía de proyecto ausente no sobrescribe selección vigente", async () => {
    const uuid1 = "11111111-1111-1111-1111-111111111111";
    const uuid2 = "22222222-2222-2222-2222-222222222222";
    mockSearchParams = new URLSearchParams(`projectId=${uuid1}`);

    let resolveUuid1: (res: Response) => void;
    const uuid1Deferred = new Promise<Response>((resolve) => {
      resolveUuid1 = resolve;
    });

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects?")) {
        // Primera página con 50 proyectos donde NO figuran uuid1 ni uuid2 (hasMore: true)
        const batchProjects = Array.from({ length: 50 }, (_, i) => ({
          id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`,
          name: `Proyecto Batch ${i}`,
          lifecycleStatus: "active",
        }));
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: batchProjects, nextCursor: 50, hasMore: true } }));
      }
      if (urlStr === `/api/workspace/projects/${uuid1}`) {
        return uuid1Deferred;
      }
      if (urlStr === `/api/workspace/projects/${uuid2}`) {
        return Promise.resolve(createJsonResponse({
          ok: true,
          data: {
            project: {
              id: uuid2,
              name: "Proyecto Vigente UUID-2",
              description: "Proyecto seleccionado recientemente",
              lifecycleStatus: "active",
              createdAt: "2026-11-02T10:00:00Z",
              updatedAt: "2026-11-02T10:00:00Z",
            },
          },
        }));
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: { items: [] } }));
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    // 1. Verificar que la primera solicitud individual (uuid1) se ejecuta efectivamente
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/workspace/projects/${uuid1}`),
        expect.anything()
      );
    });

    // 2. Conmutar selección a uuid2 mientras la respuesta de uuid1 sigue retenida
    const projectSelect = screen.getByRole("combobox", { name: /Seleccionar proyecto/i });
    const opt = document.createElement("option");
    opt.value = uuid2;
    opt.textContent = "Proyecto 2 Pendiente";
    projectSelect.appendChild(opt);
    fireEvent.change(projectSelect, { target: { value: uuid2 } });

    // 3. Verificar que la segunda solicitud individual (uuid2) se ejecuta efectivamente
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/workspace/projects/${uuid2}`),
        expect.anything()
      );
    });

    // 4. uuid2 resuelve primero y se refleja en encabezado, enlace de retorno y selector
    await waitFor(() => {
      expect(screen.getByTitle("Proyecto Vigente UUID-2")).toBeInTheDocument();
    });

    const returnLinkP2 = screen.getByRole("link", { name: /Regresar al expediente Proyecto Vigente UUID-2/i });
    expect(returnLinkP2).toHaveAttribute("href", `/app/proyectos/${uuid2}`);
    expect(projectSelect).toHaveValue(uuid2);

    // 5. Entregar después la respuesta tardía antigua de uuid1
    await act(async () => {
      resolveUuid1(createJsonResponse({
        ok: true,
        data: {
          project: {
            id: uuid1,
            name: "Proyecto Antiguo Tardio UUID-1",
            description: "Respuesta tardía fuera de orden",
            lifecycleStatus: "active",
            createdAt: "2026-11-01T10:00:00Z",
            updatedAt: "2026-11-01T10:00:00Z",
          },
        },
      }));
    });

    // 6. Verificar que nombre, selector y enlace conservan únicamente el proyecto vigente (uuid2)
    expect(screen.getByTitle("Proyecto Vigente UUID-2")).toBeInTheDocument();
    expect(screen.queryByTitle("Proyecto Antiguo Tardio UUID-1")).not.toBeInTheDocument();
    expect(returnLinkP2).toHaveAttribute("href", `/app/proyectos/${uuid2}`);
    expect(projectSelect).toHaveValue(uuid2);
  });

  it("C2-03: Eventos nativos del ratón y modificadores no son interceptados por el guard de borrador", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByTitle("Expediente Casación 4512-2023")).toBeInTheDocument();
    });

    // Redactar borrador activo
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica o análisis jurisprudencial/i);
    fireEvent.change(textarea, { target: { value: "Borrador de prueba para ratón" } });

    const returnLink = screen.getByRole("link", { name: /Regresar al expediente Expediente Casación 4512-2023/i });

    // Clic medio (button: 1)
    fireEvent.click(returnLink, { button: 1 });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Clic derecho (button: 2)
    fireEvent.click(returnLink, { button: 2 });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Menú contextual nativo (contextMenu event)
    fireEvent.contextMenu(returnLink);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Ctrl + Clic
    fireEvent.click(returnLink, { ctrlKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Cmd + Clic (metaKey)
    fireEvent.click(returnLink, { metaKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Shift + Clic
    fireEvent.click(returnLink, { shiftKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Alt + Clic
    fireEvent.click(returnLink, { altKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Clic primario ordinario sin modificadores sí debe abrir el diálogo
    fireEvent.click(returnLink, { button: 0 });
    await waitFor(() => {
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    });
  });

  it("C2-04: Nombre del proyecto y prioridad visual - Conserva nombre completo en aria-label y title con foco visible", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByTitle("Expediente Casación 4512-2023")).toBeInTheDocument();
    });

    const projectNode = screen.getByTitle("Expediente Casación 4512-2023");
    expect(projectNode).toBeInTheDocument();
    expect(projectNode).toHaveAttribute("tabindex", "0");
    expect(projectNode).toHaveAttribute("aria-label", "Proyecto completo: Expediente Casación 4512-2023");
    expect(projectNode.className).toContain("projectNameText");
  });

  // =========================================================================
  // F2-UX-I3-I2-C3: CONGRUENCIA CONTEXTUAL, NAVEGACIÓN NATIVA Y PRIORIDAD VISUAL
  // =========================================================================

  it("C3-01: Congruencia contextual - Fallo en resolución individual transiciona de forma coherente (selección, URL y conversación)", async () => {
    // Usuario intenta acceder a un proyecto no autorizado con una conversación ajena en la URL
    mockSearchParams = new URLSearchParams("projectId=00000000-0000-0000-0000-000000000000&conversationId=c-ajena");

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects?")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                { id: "11111111-1111-1111-1111-111111111111", name: "Expediente Legítimo BúhoLex", lifecycleStatus: "active" },
              ],
              nextCursor: 50,
              hasMore: true,
            },
          })
        );
      }
      if (urlStr.includes("00000000-0000-0000-0000-000000000000")) {
        return Promise.resolve(
          createJsonResponse({ ok: false, error: { code: "project_not_found", message: "Proyecto no autorizado." } }, 404)
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                { id: "c-legitima", projectId: "11111111-1111-1111-1111-111111111111", scopeKind: "project", lastTurnSequence: 1, lifecycleStatus: "active" },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: { items: [] } }));
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    // Verifica que se solicita realmente GET /api/workspace/projects/[projectId]
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("/api/workspace/projects/00000000-0000-0000-0000-000000000000"),
        expect.anything()
      );
    });

    // 1. Debe transicionar coherentemente al primer proyecto legítimo autorizado
    await waitFor(() => {
      expect(screen.getByTitle("Expediente Legítimo BúhoLex")).toBeInTheDocument();
    });

    // 2. URL sincronizada sin el conversationId ajeno
    await waitFor(() => {
      expect(mockRouterReplace).toHaveBeenCalledWith(
        expect.stringContaining("?projectId=11111111-1111-1111-1111-111111111111")
      );
    });

    // 3. El enlace de retorno debe apuntar al proyecto legítimo y jamás al no autorizado
    const returnLink = screen.getByRole("link", { name: /Regresar al expediente Expediente Legítimo BúhoLex/i });
    expect(returnLink).toHaveAttribute("href", "/app/proyectos/11111111-1111-1111-1111-111111111111");
    expect(screen.queryByText(/00000000-0000/i)).not.toBeInTheDocument();

    // 4. El selector lateral debe reflejar el proyecto legítimo
    const select = screen.getByLabelText(/Seleccionar proyecto/i);
    expect(select).toHaveValue("11111111-1111-1111-1111-111111111111");
  });

  it("C3-01: Fallo de resolución individual sin proyectos autorizados conserva estado no resuelto", async () => {
    mockSearchParams = new URLSearchParams("projectId=00000000-0000-0000-0000-000000000000");

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects?")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }
      return Promise.resolve(
        createJsonResponse({ ok: false, error: { code: "not_found", message: "No encontrado" } }, 404)
      );
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    // Verifica que se solicita realmente GET /api/workspace/projects/[projectId]
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("/api/workspace/projects/00000000-0000-0000-0000-000000000000"),
        expect.anything()
      );
    });

    // Debe mostrar honestamente el estado no resuelto
    await waitFor(() => {
      expect(screen.getByText(/Proyecto no encontrado o no disponible/i)).toBeInTheDocument();
    });

    // No debe inventar enlaces de retorno a expedientes inexistentes
    expect(screen.queryByRole("link", { name: /Ver expediente/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Regresar al expediente/i })).not.toBeInTheDocument();

    // Permite salida limpia al ámbito general
    const generalTab = screen.getByRole("tab", { name: /General/i });
    fireEvent.click(generalTab);
    await waitFor(() => {
      expect(mockRouterReplace).toHaveBeenCalledWith("/app/asistente");
    });
  });

  it("C3-02: Clics modificados durante isProcessing preservan comportamiento nativo del enlace", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    let resolveDispatch: (res: Response) => void;
    const dispatchPromise = new Promise<Response>((resolve) => {
      resolveDispatch = resolve;
    });

    const defaultFetch = setupDefaultFetch();
    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
        return dispatchPromise;
      }
      return defaultFetch(url);
    });
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByTitle("Expediente Casación 4512-2023")).toBeInTheDocument();
    });

    // Enviar mensaje para entrar en isProcessing
    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica o análisis jurisprudencial/i);
    fireEvent.change(textarea, { target: { value: "Borrador de prueba mientras procesa" } });
    const sendButton = screen.getByRole("button", { name: /Enviar consulta/i });
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Procesando.../i })).toBeInTheDocument();
    });

    const returnLink = screen.getByRole("link", { name: /navegación en esta pestaña pausada durante consulta/i });

    // 1. Clic con Ctrl durante isProcessing no abre diálogo ni cancela
    fireEvent.click(returnLink, { ctrlKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // 2. Clic con Cmd/Meta durante isProcessing
    fireEvent.click(returnLink, { metaKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // 3. Clic con Shift durante isProcessing
    fireEvent.click(returnLink, { shiftKey: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // 4. Clic medio durante isProcessing
    fireEvent.click(returnLink, { button: 1 });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // 5. Clic primario ordinario sí bloquea la navegación en la pestaña
    fireEvent.click(returnLink, { button: 0 });
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Liberar promesa pendiente
    await act(async () => {
      expect(resolveDispatch).toBeDefined();
      if (!resolveDispatch) {
        throw new Error("resolveDispatch is not defined");
      }
      resolveDispatch(
        createJsonResponse({
          ok: true,
          data: {
            conversationId: "c-1",
            userTurnSequence: 1,
            assistantTurnSequence: 2,
            completedAt: "2026-10-30T10:02:00Z",
            response: { assistantText: "Listo", citations: [] },
          },
        })
      );
    });
  });

  it("C3-03: Prioridad visual del nombre del expediente - Nodo accesible con foco visible y compatibilidad completa", async () => {
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    global.fetch = setupDefaultFetch();

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByTitle("Expediente Casación 4512-2023")).toBeInTheDocument();
    });

    const projectNameNode = screen.getByTitle("Expediente Casación 4512-2023");
    expect(projectNameNode).toBeInTheDocument();
    expect(projectNameNode.className).toContain("projectNameText");
    expect(projectNameNode).toHaveTextContent(/Proyecto: Expediente Casación 4512-2023/i);
    expect(projectNameNode).toHaveAttribute("tabindex", "0");
    expect(projectNameNode).toHaveAttribute("aria-label", "Proyecto completo: Expediente Casación 4512-2023");
  });

  // =========================================================================
  // F2-UX-I3-I3-A2-HEADER-C2: REFINAMIENTO DEL ENCABEZADO CONTEXTUAL
  // =========================================================================
  describe("F2-UX-I3-I3-A2-HEADER-C2: Refinamiento del encabezado contextual sobrio y compacto", () => {
    it("HEADER-C2-01: Título principal discreto 'Sala de Deliberación' sin duplicación visual de marca MisharuDeep", async () => {
      mockSearchParams = new URLSearchParams("");
      global.fetch = setupDefaultFetch();

      const { container } = render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByRole("heading", { level: 2, name: /^Sala de Deliberación$/i })).toBeInTheDocument();
      });

      // El título visible y único de nivel 2 es Sala de Deliberación
      const chatTitle = container.querySelector('[class*="chatTitle"]');
      expect(chatTitle).toHaveTextContent("Sala de Deliberación");

      // Ausencia total de encabezado redundante MisharuDeep dentro de la sala
      expect(screen.queryByRole("heading", { level: 2, name: /MisharuDeep/i })).not.toBeInTheDocument();
      expect(container.querySelector('h2[class*="visuallyHidden"]')).toBeNull();
    });

    it("HEADER-C2-02: Presentación contextual compacta en ámbito General", async () => {
      mockSearchParams = new URLSearchParams("");
      global.fetch = setupDefaultFetch();

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByRole("heading", { level: 2, name: /Sala de Deliberación/i })).toBeInTheDocument();
      });

      expect(screen.getByText("Ámbito general")).toBeInTheDocument();
      expect(screen.getByText(/Conversación general/i)).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /Ver expediente/i })).not.toBeInTheDocument();
    });

    it("HEADER-C2-03: Presentación contextual compacta en ámbito Proyecto con nombre real y enlace 'Ver expediente'", async () => {
      mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
      global.fetch = setupDefaultFetch();

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByRole("heading", { level: 2, name: /Sala de Deliberación/i })).toBeInTheDocument();
      });

      expect(screen.getByText("Expediente")).toBeInTheDocument();
      expect(screen.getByText(/Proyecto: Expediente Casación 4512-2023/i)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Regresar al expediente/i })).toHaveAttribute("href", "/app/proyectos/p-1");
      expect(screen.getByText(/Turno #2/i)).toBeInTheDocument();
    });

    it("HEADER-C2-04: Acciones secundarias conservadas (botón Archivar y estado de cifrado AES-256-GCM)", async () => {
      mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
      global.fetch = setupDefaultFetch();

      render(<HermesAssistantInterface />);

      await waitFor(() => {
        expect(screen.getByRole("button", { name: /Archivar conversación actual/i })).toBeInTheDocument();
      });

      expect(screen.getByText("Cifrado AES-256-GCM")).toBeInTheDocument();
    });
  });
});
