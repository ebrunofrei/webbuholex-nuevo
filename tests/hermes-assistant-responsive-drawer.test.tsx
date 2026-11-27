import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { HermesAssistantInterface } from "../components/workspace/hermes-assistant-interface";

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

describe("HermesAssistantInterface - On-Demand Context Panel & Full Width (F2-UX-I3-I3-A2)", () => {
  const originalFetch = global.fetch;

  const mockProject1 = {
    id: "p-1",
    name: "Proyecto Casaciones",
    description: "Asunto civil",
    lifecycleStatus: "active",
    createdAt: "2026-10-30T10:00:00Z",
    updatedAt: "2026-10-30T10:00:00Z",
  };

  const mockProject2 = {
    id: "p-2",
    name: "Proyecto Amparos",
    description: "Asunto constitucional",
    lifecycleStatus: "active",
    createdAt: "2026-10-30T11:00:00Z",
    updatedAt: "2026-10-30T11:00:00Z",
  };

  const mockConversations = [
    {
      id: "c-1",
      scopeKind: "project",
      projectId: "p-1",
      lifecycleStatus: "active",
      createdAt: "2026-10-30T10:05:00Z",
      updatedAt: "2026-10-30T10:15:00Z",
      lastTurnSequence: 2,
    },
    {
      id: "c-2",
      scopeKind: "project",
      projectId: "p-1",
      lifecycleStatus: "active",
      createdAt: "2026-10-30T10:20:00Z",
      updatedAt: "2026-10-30T10:30:00Z",
      lastTurnSequence: 1,
    },
  ];

  const mockMessages = [
    {
      id: "m-1",
      turnSequence: 1,
      messageRole: "user",
      content: "¿Cuáles son las causales de casación procedentes?",
      createdAt: "2026-10-30T10:06:00Z",
    },
    {
      id: "m-2",
      turnSequence: 2,
      messageRole: "assistant",
      content: "Las causales contempladas son la infracción normativa...",
      response: {
        assistantText: "Las causales contempladas son la infracción normativa...",
        providerModel: { provider: "hermes-engine", model: "hermes-pro-v1" },
        citations: [],
      },
      createdAt: "2026-10-30T10:07:00Z",
    },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    window.HTMLElement.prototype.scrollIntoView = vi.fn();

    global.fetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects?")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [mockProject1, mockProject2],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.includes("/api/workspace/projects/p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { project: mockProject1 },
          })
        );
      }
      if (urlStr.includes("/api/workspace/projects/p-2")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { project: mockProject2 },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations") && init?.method === "POST") {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversation: {
                id: "c-fresh",
                scopeKind: "project",
                projectId: "p-1",
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:40:00Z",
                updatedAt: "2026-10-30T10:40:00Z",
                lastTurnSequence: 0,
              },
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: mockConversations,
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
              items: mockMessages,
              olderCursor: null,
              hasMore: false,
            },
          })
        );
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: {} }));
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  // -------------------------------------------------------------------------
  // 1. Apertura del panel contextual mediante el botón en el compositor
  // -------------------------------------------------------------------------
  it("1. Apertura del panel contextual mediante el botón activador del compositor", async () => {
    const { container } = render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument();
    });

    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    expect(toggleBtn).toBeInTheDocument();
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(toggleBtn).toHaveAttribute("aria-controls", "hermes-sidebar-drawer");

    const sidebar = container.querySelector("#hermes-sidebar-drawer");
    const chatArea = container.querySelector('[class*="chatArea"]');
    expect(sidebar).toBeInTheDocument();
    expect(sidebar?.className).not.toMatch(/sidebarOpen/);
    expect(sidebar).not.toHaveAttribute("role");
    expect(sidebar).not.toHaveAttribute("aria-modal");
    expect(chatArea).not.toHaveAttribute("inert");
    expect(chatArea).not.toHaveAttribute("aria-hidden");

    // Click toggle button to open
    fireEvent.click(toggleBtn);

    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(sidebar?.className).toMatch(/sidebarOpen/);
    expect(sidebar).toHaveAttribute("role", "dialog");
    expect(sidebar).toHaveAttribute("aria-modal", "true");
    expect(chatArea).toHaveAttribute("inert");
    expect(chatArea).toHaveAttribute("aria-hidden", "true");
  });

  // -------------------------------------------------------------------------
  // 2. Cierre por botón dentro del panel contextual
  // -------------------------------------------------------------------------
  it("2. Cierre por botón dentro del panel contextual", async () => {
    const { container } = render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    const closeBtn = screen.getByRole("button", { name: "Cerrar panel de contexto e historial" });
    expect(closeBtn).toBeInTheDocument();

    fireEvent.click(closeBtn);

    const toggleBtnAfter = screen.getByRole("button", { name: "Contexto e historial" });
    expect(toggleBtnAfter).toHaveAttribute("aria-expanded", "false");
    const sidebar = container.querySelector("#hermes-sidebar-drawer");
    const chatArea = container.querySelector('[class*="chatArea"]');
    expect(sidebar?.className).not.toMatch(/sidebarOpen/);
    expect(sidebar).not.toHaveAttribute("role");
    expect(sidebar).not.toHaveAttribute("aria-modal");
    expect(chatArea).not.toHaveAttribute("inert");
    expect(chatArea).not.toHaveAttribute("aria-hidden");
  });

  // -------------------------------------------------------------------------
  // 3. Cierre por backdrop
  // -------------------------------------------------------------------------
  it("3. Cierre por pulsación sobre el backdrop táctil", async () => {
    const { container } = render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);

    const backdrop = container.querySelector('[class*="drawerBackdrop"]');
    expect(backdrop).toBeInTheDocument();
    if (!backdrop) {
      throw new Error("Backdrop element not found");
    }

    fireEvent.click(backdrop);

    const toggleBtnAfter = screen.getByRole("button", { name: "Contexto e historial" });
    expect(toggleBtnAfter).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector('[class*="drawerBackdrop"]')).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // 4. Cierre mediante Escape
  // -------------------------------------------------------------------------
  it("4. Cierre del panel mediante la tecla Escape", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(window, { key: "Escape" });

    const toggleBtnAfter = screen.getByRole("button", { name: "Contexto e historial" });
    expect(toggleBtnAfter).toHaveAttribute("aria-expanded", "false");
  });

  // -------------------------------------------------------------------------
  // 5. Gestión de foco inicial
  // -------------------------------------------------------------------------
  it("5. Gestión de foco inicial al abrir el panel", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);

    const closeBtn = screen.getByRole("button", { name: "Cerrar panel de contexto e historial" });
    expect(document.activeElement).toBe(closeBtn);
  });

  // -------------------------------------------------------------------------
  // 6. Retorno de foco al activador
  // -------------------------------------------------------------------------
  it("6. Retorno de foco al activador en el compositor al cerrar el panel", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);

    const closeBtn = screen.getByRole("button", { name: "Cerrar panel de contexto e historial" });
    fireEvent.click(closeBtn);

    const toggleBtnAfter = screen.getByRole("button", { name: "Contexto e historial" });
    expect(document.activeElement).toBe(toggleBtnAfter);
  });

  // -------------------------------------------------------------------------
  // 7. Contención de foco (Focus Trap)
  // -------------------------------------------------------------------------
  it("7. Contención de foco (focus trap) dentro del panel contextual abierto", async () => {
    const { container } = render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);

    const sidebar = container.querySelector("#hermes-sidebar-drawer");
    expect(sidebar).toBeTruthy();
    if (!sidebar) {
      throw new Error("Sidebar drawer not found");
    }
    const focusable = sidebar.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    expect(focusable.length).toBeGreaterThan(1);

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) {
      throw new Error("Missing first or last focusable element");
    }

    // Focus last element and press Tab -> should wrap to first
    last.focus();
    fireEvent.keyDown(sidebar, { key: "Tab", shiftKey: false });
    expect(document.activeElement).toBe(first);

    // Focus first element and press Shift+Tab -> should wrap to last
    first.focus();
    fireEvent.keyDown(sidebar, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  // -------------------------------------------------------------------------
  // 8. Selección de conversación cierra automáticamente el panel
  // -------------------------------------------------------------------------
  it("8. Selección de conversación cierra automáticamente el panel", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByRole("button", { name: /Proyecto c-1/i })).toBeInTheDocument());

    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    // Click on the second conversation item
    const conv2Button = screen.getByRole("button", { name: /Proyecto c-2/i });
    fireEvent.click(conv2Button);

    const toggleBtnAfter = screen.getByRole("button", { name: "Contexto e historial" });
    expect(toggleBtnAfter).toHaveAttribute("aria-expanded", "false");
  });

  // -------------------------------------------------------------------------
  // 9. Selección de proyecto cierra automáticamente el panel
  // -------------------------------------------------------------------------
  it("9. Selección de proyecto cierra automáticamente el panel", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    const projectSelect = screen.getByRole("combobox", { name: "Seleccionar proyecto" });
    fireEvent.change(projectSelect, { target: { value: "p-2" } });

    const toggleBtnAfter = screen.getByRole("button", { name: "Contexto e historial" });
    expect(toggleBtnAfter).toHaveAttribute("aria-expanded", "false");
  });

  // -------------------------------------------------------------------------
  // 10. Conservación del borrador al abrir y cerrar el panel
  // -------------------------------------------------------------------------
  it("10. Conservación del borrador al abrir y cerrar el panel", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Borrador de prueba de apelación" } });
    expect(textarea).toHaveValue("Borrador de prueba de apelación");

    // Open drawer
    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    // Close drawer via close button
    const closeBtn = screen.getByRole("button", { name: "Cerrar panel de contexto e historial" });
    fireEvent.click(closeBtn);

    // Verify draft is completely preserved
    expect(textarea).toHaveValue("Borrador de prueba de apelación");
  });

  // -------------------------------------------------------------------------
  // 11. Conservación del estado de procesamiento
  // -------------------------------------------------------------------------
  it("11. Conservación del estado de procesamiento sin interrupción", async () => {
    let resolveSend: (v: Response) => void;
    const sendPromise = new Promise<Response>((res) => {
      resolveSend = res;
    });

    const originalFetchHandler = global.fetch;
    global.fetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/conversation") && init?.method === "POST") {
        return sendPromise;
      }
      return Reflect.apply(originalFetchHandler, global, [url, init]);
    });

    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Consulta en trámite" } });
    const sendButton = screen.getByRole("button", { name: /Enviar consulta/i });
    fireEvent.click(sendButton);

    // In processing
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Procesando.../i })).toBeInTheDocument();
    });

    // Opening and closing drawer during processing should not fail or reset
    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    const closeBtn = screen.getByRole("button", { name: "Cerrar panel de contexto e historial" });
    fireEvent.click(closeBtn);

    const toggleBtnAfter = screen.getByRole("button", { name: "Contexto e historial" });
    expect(toggleBtnAfter).toHaveAttribute("aria-expanded", "false");

    expect(screen.getByRole("button", { name: /Procesando.../i })).toBeInTheDocument();

    // Resolve query
    await act(async () => {
      expect(resolveSend).toBeDefined();
      if (!resolveSend) {
        throw new Error("resolveSend handler not initialized");
      }
      resolveSend(
        createJsonResponse({
          ok: true,
          data: {
            userMessageId: "m-u-new",
            userTurnSequence: 3,
            assistantMessageId: "m-a-new",
            assistantTurnSequence: 4,
            response: {
              assistantText: "Respuesta jurídica procesada exitosamente.",
              providerModel: { provider: "hermes-engine", model: "hermes-pro-v1" },
              citations: [],
            },
            completedAt: new Date().toISOString(),
          },
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText("Respuesta jurídica procesada exitosamente.")).toBeInTheDocument();
    });
  });

  // -------------------------------------------------------------------------
  // 12. Atributos de accesibilidad y estructura
  // -------------------------------------------------------------------------
  it("12. Presencia de atributos estables de accesibilidad y estructura", async () => {
    const { container } = render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const sidebar = container.querySelector("#hermes-sidebar-drawer");
    expect(sidebar).toBeInTheDocument();
    expect(sidebar).toHaveAttribute("aria-label", "Gestión de contexto, proyectos y conversaciones");

    const toggle = screen.getByRole("button", { name: "Contexto e historial" });
    expect(toggle).toHaveAttribute("aria-controls", "hermes-sidebar-drawer");
  });

  // -------------------------------------------------------------------------
  // 13. Creación de conversación cierra el panel
  // -------------------------------------------------------------------------
  it("13. Creación de nueva conversación cierra automáticamente el panel", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    const newConvBtn = screen.getByRole("button", { name: "+ Nueva" });
    fireEvent.click(newConvBtn);

    await waitFor(() => {
      const toggleBtnAfter = screen.getByRole("button", { name: "Contexto e historial" });
      expect(toggleBtnAfter).toHaveAttribute("aria-expanded", "false");
    });
  });

  // -------------------------------------------------------------------------
  // 14. Encabezado limpio y branding institucional de la Sala
  // -------------------------------------------------------------------------
  it("14. Encabezado limpio sin botón redundante y branding preservado", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    expect(screen.getByRole("heading", { name: "Sala de Deliberación", level: 2 })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "MisharuDeep", level: 2 })).not.toBeInTheDocument();
    expect(screen.getByText("Expediente")).toBeInTheDocument();
    expect(screen.getByText("Cifrado AES-256-GCM")).toBeInTheDocument();

    // The header should NOT have the redundant drawer button; it lives in the composer
    const headerTitleRow = screen.getByRole("heading", { name: "Sala de Deliberación", level: 2 }).parentElement;
    expect(headerTitleRow?.querySelector('button[aria-controls="hermes-sidebar-drawer"]')).toBeNull();
  });

  // -------------------------------------------------------------------------
  // 15. Conservación de navegación hacia Expediente Vivo
  // -------------------------------------------------------------------------
  it("15. Conservación de enlace de retorno a Expediente Vivo", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const returnLink = screen.getByRole("link", { name: /regresar al expediente/i });
    expect(returnLink).toBeInTheDocument();
    expect(returnLink).toHaveAttribute("href", "/app/proyectos/p-1");
  });

  // -------------------------------------------------------------------------
  // 16. Protección de borrador al intentar cambiar de conversación en el panel
  // -------------------------------------------------------------------------
  it("16. Activación de protección de borrador al cambiar conversación en panel", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByRole("button", { name: /Proyecto c-1/i })).toBeInTheDocument());

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "Texto pendiente sin enviar" } });

    // Open drawer and click other conversation
    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);

    const conv2Button = screen.getByRole("button", { name: /Proyecto c-2/i });
    fireEvent.click(conv2Button);

    // Draft protection dialog appears
    await waitFor(() => {
      expect(screen.getByText("Borrador sin enviar")).toBeInTheDocument();
    });

    const stayBtn = screen.getByRole("button", { name: "Permanecer y seguir escribiendo" });
    fireEvent.click(stayBtn);

    // Draft is kept
    expect(textarea).toHaveValue("Texto pendiente sin enviar");
  });

  // -------------------------------------------------------------------------
  // 17. Ausencia de columna permanente de historial y panel superpuesto (A2)
  // -------------------------------------------------------------------------
  it("17. Ausencia de columna fija de historial: panel lateral es off-canvas inicialmente", async () => {
    const { container } = render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const sidebar = container.querySelector("#hermes-sidebar-drawer");
    expect(sidebar).toBeInTheDocument();
    // Sidebar should not be open by default in any resolution
    expect(sidebar?.classList.contains("sidebarOpen")).toBe(false);

    // The chatArea occupies the full conversational workspace
    const chatArea = container.querySelector('[class*="chatArea"]');
    expect(chatArea).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // 18. Ubicación del activador dentro del área operativa del compositor (A2)
  // -------------------------------------------------------------------------
  it("18. El control de contexto reside en las herramientas del compositor", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const composer = screen.getByPlaceholderText(/Plantee su consulta jurídica/i).closest("form");
    expect(composer).toBeInTheDocument();

    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    expect(composer).toContainElement(toggleBtn);
  });
});
