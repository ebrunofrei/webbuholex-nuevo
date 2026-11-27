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

describe("HermesAssistantInterface - Composer Ergonomics & Auto-expansion (F2-UX-I3-I3-A2-COMPOSER-C1)", () => {
  const originalFetch = global.fetch;

  const mockProject1 = {
    id: "p-1",
    name: "Proyecto Casaciones",
    description: "Asunto civil",
    lifecycleStatus: "active",
    createdAt: "2026-10-30T10:00:00Z",
    updatedAt: "2026-10-30T10:00:00Z",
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
      content: "Consulta jurídica",
      createdAt: "2026-10-30T10:06:00Z",
    },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-1");
    window.HTMLElement.prototype.scrollIntoView = vi.fn();

    global.fetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: [mockProject1], project: mockProject1 } }));
      }
      if (urlStr.startsWith("/api/workspace/conversations")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: mockConversations } }));
      }
      if (urlStr.includes("/messages")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { items: mockMessages } }));
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: {} }));
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  // 1. Contenedor interno centrado con ancho ergonómico de 860px
  it("1. El compositor utiliza un contenedor interno con ancho ergonómico de lectura", async () => {
    const { container } = render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const composerContainer = container.querySelector('[class*="composerContainer"]');
    expect(composerContainer).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    expect(composerContainer).toContainElement(textarea);

    const contextBtn = screen.getByRole("button", { name: "Contexto e historial" });
    expect(composerContainer).toContainElement(contextBtn);

    const sendBtn = screen.getByRole("button", { name: "Enviar consulta" });
    expect(composerContainer).toContainElement(sendBtn);
  });

  // 2. Altura inicial del textarea
  it("2. El textarea tiene una altura inicial controlada (100px en escritorio)", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
    expect(textarea).toBeInTheDocument();
    // In JSDOM, scrollHeight defaults to 0, so targetHeight is clamped to minHeight (100px)
    expect(textarea.style.height).toBe("100px");
    expect(textarea.style.overflowY).toBe("hidden");
  });

  // 3. Crecimiento vertical progresivo al introducir múltiples líneas
  it("3. Incremento vertical progresivo según el contenido introducido", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;

    // Simulate multi-line content with mock scrollHeight = 180
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 180 });
    fireEvent.change(textarea, { target: { value: "Línea 1\nLínea 2\nLínea 3\nLínea 4" } });

    expect(textarea.style.height).toBe("180px");
    expect(textarea.style.overflowY).toBe("hidden");
  });

  // 4. Límite máximo controlado (320px) y activación de scroll interno
  it("4. Limitación a 320px máximo con activación de scroll interno", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;

    // Simulate extensive text with scrollHeight = 500 > 320
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 500 });
    fireEvent.change(textarea, { target: { value: "A".repeat(5000) } });

    expect(textarea.style.height).toBe("320px");
    expect(textarea.style.overflowY).toBe("auto");
  });

  // 5. Reducción vertical al borrar texto
  it("5. Al borrar texto, la altura se reduce progresivamente hasta el mínimo", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;

    // Type large text
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 250 });
    fireEvent.change(textarea, { target: { value: "Texto extenso..." } });
    expect(textarea.style.height).toBe("250px");

    // Clear text
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 0 });
    fireEvent.change(textarea, { target: { value: "" } });
    expect(textarea.style.height).toBe("100px");
    expect(textarea.style.overflowY).toBe("hidden");
  });

  // 6. Pegado de textos largos
  it("6. Pegado de textos extensos ajusta la altura de forma inmediata", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;

    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 300 });
    fireEvent.change(textarea, { target: { value: "Texto pegado de sentencia casatoria..." } });

    expect(textarea.style.height).toBe("300px");
    expect(textarea.value).toContain("Texto pegado de sentencia casatoria...");
  });

  // 7. Conservación de borrador y altura al abrir y cerrar el panel contextual
  it("7. Conservación del borrador y altura al interactuar con el panel contextual", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 160 });
    fireEvent.change(textarea, { target: { value: "Borrador en edición..." } });
    expect(textarea.style.height).toBe("160px");

    // Open context panel
    const toggleBtn = screen.getByRole("button", { name: "Contexto e historial" });
    fireEvent.click(toggleBtn);

    // Close context panel
    const closeBtn = screen.getByRole("button", { name: "Cerrar panel de contexto e historial" });
    fireEvent.click(closeBtn);

    expect(textarea.value).toBe("Borrador en edición...");
    expect(textarea.style.height).toBe("160px");
  });

  // 8. Reajuste de altura al redimensionar la ventana (resize event)
  it("8. El evento de redimensionamiento de ventana reajusta la altura", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;

    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    expect(textarea.style.height).toBe("100px");
  });

  // 9. Alineación ergonómica y accesibilidad de los controles
  it("9. Los controles del compositor mantienen nombres accesibles y estados correctos", async () => {
    render(<HermesAssistantInterface />);
    await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

    const contextBtn = screen.getByRole("button", { name: "Contexto e historial" });
    expect(contextBtn).toHaveAttribute("aria-expanded", "false");
    expect(contextBtn).toHaveAttribute("aria-controls", "hermes-sidebar-drawer");

    const sendBtn = screen.getByRole("button", { name: "Enviar consulta" });
    expect(sendBtn).toBeDisabled();

    const charCount = screen.getByText("0 / 20000");
    expect(charCount).toBeInTheDocument();
  });

  // 10. Alturas en modo apaisado compacto (landscape <= 500px altura útil)
  it("10. En orientación horizontal compacta se acota entre 48px y 100px", async () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;

    try {
      // Simulate landscape compact: width 800px, height 400px (innerHeight <= 500 && innerWidth > innerHeight)
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 400 });

      render(<HermesAssistantInterface />);
      await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;

      // Minimum clamped to 48px
      expect(textarea.style.height).toBe("48px");
      expect(textarea.style.overflowY).toBe("hidden");

      // Intermediate height
      Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 80 });
      fireEvent.change(textarea, { target: { value: "Texto en modo apaisado..." } });
      expect(textarea.style.height).toBe("80px");
      expect(textarea.style.overflowY).toBe("hidden");

      // Maximum clamped to 100px with overflow auto
      Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 150 });
      fireEvent.change(textarea, { target: { value: "Texto largo en modo apaisado..." } });
      expect(textarea.style.height).toBe("100px");
      expect(textarea.style.overflowY).toBe("auto");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: originalInnerHeight });
    }
  });

  // 11. Alturas en modo móvil estrecho (<= 640px ancho)
  it("11. En viewport móvil estrecho se acota entre 72px y 180px", async () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;

    try {
      // Simulate mobile portrait: width 390px, height 844px
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });

      render(<HermesAssistantInterface />);
      await waitFor(() => expect(screen.getByText("Proyecto Casaciones")).toBeInTheDocument());

      const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i) as HTMLTextAreaElement;

      // Minimum clamped to 72px
      expect(textarea.style.height).toBe("72px");
      expect(textarea.style.overflowY).toBe("hidden");

      // Maximum clamped to 180px with overflow auto
      Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 240 });
      fireEvent.change(textarea, { target: { value: "Texto largo en móvil..." } });
      expect(textarea.style.height).toBe("180px");
      expect(textarea.style.overflowY).toBe("auto");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: originalInnerHeight });
    }
  });
});
