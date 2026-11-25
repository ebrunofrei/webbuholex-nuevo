import { render, screen, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import React, { StrictMode } from "react";
import * as hermesClient from "@/lib/workspace/hermes-client";
import { WorkspaceDashboard } from "@/components/workspace/workspace-dashboard";

function createJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const mockProjects = [
  {
    id: "e6f42363-23a9-450a-9d93-3b2d18471c01",
    name: "Expediente Casación Civil 2026",
    description: "Análisis de causal procesal por infracción normativa",
    lifecycleStatus: "active" as const,
    createdAt: "2026-11-20T10:00:00Z",
    updatedAt: "2026-11-20T10:30:00Z",
  },
  {
    id: "7b4c6b81-a9f1-4db4-bbbe-221f7d8253a2",
    name: "Revisión Contractual Minera",
    description: null,
    lifecycleStatus: "active" as const,
    createdAt: "2026-11-19T14:00:00Z",
    updatedAt: "2026-11-19T15:00:00Z",
  },
];

const mockConversations = [
  {
    id: "f81d4fae-7dec-11d0-a765-00a0c91e6bf6",
    scopeKind: "general" as const,
    projectId: null,
    lastTurnSequence: 3,
    lifecycleStatus: "active" as const,
    createdAt: "2026-11-21T09:00:00Z",
    updatedAt: "2026-11-21T09:45:00Z",
  },
];

describe("WorkspaceDashboard Component", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("1 & 2. renders institutional BúhoLex and MisharuDeep cognitive identity", async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
    });

    render(<WorkspaceDashboard />);

    expect(
      screen.getByText(/BúhoLex — Espacio Virtual Inteligente/i)
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Panel de Inicio/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "MisharuDeep" })).toBeInTheDocument();
    expect(
      screen.getByText(/Agente jurídico cognitivo de BúhoLex/i)
    ).toBeInTheDocument();
  });

  it("3. strictly avoids Hermes in visible texts", async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: mockProjects, nextCursor: null, hasMore: false },
          })
        );
      }
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: mockConversations, nextCursor: null, hasMore: false },
        })
      );
    });

    const { container } = render(<WorkspaceDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Expediente Casación Civil 2026")).toBeInTheDocument();
    });

    const visibleText = container.textContent || "";
    expect(visibleText.toLowerCase()).not.toContain("hermes");
  });

  it("4, 5 & 6. provides navigation links to /app/asistente, /app/proyectos and /jurisprudencia", async () => {
    global.fetch = vi.fn().mockImplementation(() => {
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
    });

    render(<WorkspaceDashboard />);

    const newQueryLink = screen.getByRole("link", { name: /Nueva consulta/i });
    expect(newQueryLink).toHaveAttribute("href", "/app/asistente");

    const viewProjectsLink = screen.getByRole("link", { name: /Ver proyectos →/i });
    expect(viewProjectsLink).toHaveAttribute("href", "/app/proyectos");

    const jurisprudenceLink = screen.getByRole("link", {
      name: /Buscador de jurisprudencia →/i,
    });
    expect(jurisprudenceLink).toHaveAttribute("href", "/jurisprudencia");
  });

  it("7. loads and renders authorized recent projects", async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: mockProjects, nextCursor: null, hasMore: false },
          })
        );
      }
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
    });

    render(<WorkspaceDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Expediente Casación Civil 2026")).toBeInTheDocument();
      expect(
        screen.getByText("Análisis de causal procesal por infracción normativa")
      ).toBeInTheDocument();
      expect(screen.getByText("Revisión Contractual Minera")).toBeInTheDocument();
      expect(screen.getByText("Sin descripción registrada.")).toBeInTheDocument();
    });

    const projectAssistantLinks = screen.getAllByRole("link", {
      name: /Abrir en MisharuDeep →/i,
    });
    const firstProjectLink = projectAssistantLinks[0];
    const firstProject = mockProjects[0];
    expect(firstProjectLink).toBeDefined();
    expect(firstProject).toBeDefined();
    if (firstProjectLink && firstProject) {
      expect(firstProjectLink).toHaveAttribute(
        "href",
        `/app/asistente?projectId=${encodeURIComponent(firstProject.id)}`
      );
    }
  });

  it("8 & 18. loads and renders recent general conversations with resumption links", async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: mockConversations, nextCursor: null, hasMore: false },
        })
      );
    });

    render(<WorkspaceDashboard />);

    await waitFor(() => {
      expect(screen.getByText(/3 turnos registrados/i)).toBeInTheDocument();
      const firstConversation = mockConversations[0];
      expect(firstConversation).toBeDefined();
      if (firstConversation) {
        expect(screen.getByRole("link", { name: /Reanudar consulta →/i })).toHaveAttribute(
          "href",
          `/app/asistente?conversationId=${encodeURIComponent(firstConversation.id)}`
        );
      }
    });
  });

  it("9. renders real empty states for both projects and conversations", async () => {
    global.fetch = vi.fn().mockImplementation(() => {
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
    });

    render(<WorkspaceDashboard />);

    await waitFor(() => {
      expect(screen.getByText(/No tiene proyectos registrados/i)).toBeInTheDocument();
      expect(screen.getByText(/No registra consultas generales/i)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Crear proyecto/i })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Iniciar consulta/i })).toBeInTheDocument();
    });
  });

  it("10. handles network error gracefully with error alert", async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error("Network connection dropped"));

    render(<WorkspaceDashboard />);

    await waitFor(() => {
      const errorAlerts = screen.getAllByRole("alert");
      expect(errorAlerts.length).toBeGreaterThan(0);
      expect(
        screen.getByText("Error de red al conectar con el servicio de proyectos.")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Error de red al consultar las conversaciones.")
      ).toBeInTheDocument();
    });
  });

  it("11. handles authentication/authorization errors", async () => {
    global.fetch = vi.fn().mockResolvedValue(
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

    render(<WorkspaceDashboard />);

    await waitFor(() => {
      const authErrors = screen.getAllByText(/Error de autorización/i);
      expect(authErrors.length).toBeGreaterThan(0);
      expect(
        screen.getAllByText("Su sesión ha expirado o requiere autenticación previa.")
          .length
      ).toBeGreaterThan(0);
    });
  });

  it("12. handles invalid response format gracefully", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      createJsonResponse({
        corrupted: true,
      })
    );

    render(<WorkspaceDashboard />);

    await waitFor(() => {
      const errorAlerts = screen.getAllByRole("alert");
      expect(errorAlerts.length).toBeGreaterThan(0);
      expect(
        screen.getAllByText("La estructura de respuesta del servidor es inválida.")
          .length
      ).toBeGreaterThan(0);
    });
  });

  it("13, 14 & 15. does not perform write operations, OpenAI calls, or auto-create conversations", async () => {
    const mockFetch = vi.fn().mockImplementation(() => {
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
    });
    global.fetch = mockFetch;

    render(<WorkspaceDashboard />);

    await waitFor(() => {
      expect(screen.getByText(/No tiene proyectos registrados/i)).toBeInTheDocument();
    });

    for (const call of mockFetch.mock.calls) {
      const url = String(call[0]);
      const init = call[1] as RequestInit | undefined;
      const method = init?.method || "GET";

      expect(method).toBe("GET");
      expect(url).not.toContain("openai");
      // Must not call singular dispatch endpoint /api/workspace/conversation
      expect(url).not.toMatch(/\/api\/workspace\/conversation(\?|$)/);
    }
  });

  it("16. does not duplicate WorkspaceShell, WorkspaceHeader, or WorkspaceNavigation", () => {
    global.fetch = vi.fn().mockImplementation(() => {
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
    });

    const { container } = render(<WorkspaceDashboard />);

    expect(container.querySelector("nav[aria-label='Navegación del espacio privado']")).toBeNull();
    expect(container.querySelector("header[data-shell='workspace']")).toBeNull();
  });

  it("19. provides semantic landmarks and accessible structure", async () => {
    global.fetch = vi.fn().mockImplementation(() => {
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
    });

    render(<WorkspaceDashboard />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Panel de Inicio");
    expect(screen.getByRole("heading", { level: 2, name: "MisharuDeep" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Proyectos jurídicos recientes" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Consultas generales recientes" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Jurisprudencia" })
    ).toBeInTheDocument();
  });

  /* ========================================================================
   * R1 AUDIT SPECIFIC TESTS (R1-H01 & R1-H02)
   * ======================================================================== */

  it("R1-H01 A. Proyectos independence: renders projects immediately while conversations is pending", async () => {
    let resolveConversations: ((val: Response) => void) | undefined;
    const conversationsPromise = new Promise<Response>((resolve) => {
      resolveConversations = resolve;
    });

    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: mockProjects, nextCursor: null, hasMore: false },
          })
        );
      }
      return conversationsPromise;
    });

    render(<WorkspaceDashboard />);

    // Proyectos must finish loading and render immediately
    await waitFor(() => {
      expect(screen.getByText("Expediente Casación Civil 2026")).toBeInTheDocument();
      expect(screen.queryByText("Cargando proyectos autorizados...")).not.toBeInTheDocument();
    });

    // Meanwhile, conversations must still be in loading state
    expect(screen.getByText("Cargando consultas recientes...")).toBeInTheDocument();

    // Now resolve conversations and verify it finishes too
    await act(async () => {
      if (resolveConversations) {
        resolveConversations(
          createJsonResponse({
            ok: true,
            data: { items: mockConversations, nextCursor: null, hasMore: false },
          })
        );
      }
    });

    await waitFor(() => {
      expect(screen.getByText(/3 turnos registrados/i)).toBeInTheDocument();
      expect(screen.queryByText("Cargando consultas recientes...")).not.toBeInTheDocument();
    });
  });

  it("R1-H01 B. Conversaciones independence: renders conversations immediately while projects is pending", async () => {
    let resolveProjects: ((val: Response) => void) | undefined;
    const projectsPromise = new Promise<Response>((resolve) => {
      resolveProjects = resolve;
    });

    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/api/workspace/conversations")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: mockConversations, nextCursor: null, hasMore: false },
          })
        );
      }
      return projectsPromise;
    });

    render(<WorkspaceDashboard />);

    // Conversaciones must finish loading and render immediately
    await waitFor(() => {
      expect(screen.getByText(/3 turnos registrados/i)).toBeInTheDocument();
      expect(screen.queryByText("Cargando consultas recientes...")).not.toBeInTheDocument();
    });

    // Meanwhile, projects must still be in loading state
    expect(screen.getByText("Cargando proyectos autorizados...")).toBeInTheDocument();

    // Now resolve projects and verify it completes
    await act(async () => {
      if (resolveProjects) {
        resolveProjects(
          createJsonResponse({
            ok: true,
            data: { items: mockProjects, nextCursor: null, hasMore: false },
          })
        );
      }
    });

    await waitFor(() => {
      expect(screen.getByText("Expediente Casación Civil 2026")).toBeInTheDocument();
      expect(screen.queryByText("Cargando proyectos autorizados...")).not.toBeInTheDocument();
    });
  });

  it("R1-H01 C. Unexpected rejection: handles unexpected promise rejection safely without unhandled errors", async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/api/workspace/projects")) {
        // Unexpected network-level transport rejection
        return Promise.reject(new Error("Fatal connection abort"));
      }
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: mockConversations, nextCursor: null, hasMore: false },
        })
      );
    });

    render(<WorkspaceDashboard />);

    // Projects must display error state
    await waitFor(() => {
      const errorAlert = screen.getByRole("alert");
      expect(errorAlert).toBeInTheDocument();
      expect(
        screen.getByText("Error de red al conectar con el servicio de proyectos.")
      ).toBeInTheDocument();
      expect(screen.queryByText("Cargando proyectos autorizados...")).not.toBeInTheDocument();
    });

    // Conversations must succeed and show its data independently
    expect(screen.getByText(/3 turnos registrados/i)).toBeInTheDocument();
    expect(screen.queryByText("Cargando consultas recientes...")).not.toBeInTheDocument();
  });

  it("R1-H01 C2. Direct client loader rejection: handles unexpected runtime error in loader try/catch with sanitized public message", async () => {
    const spy = vi
      .spyOn(hermesClient, "fetchHermesProjects")
      .mockRejectedValueOnce(new Error("Fatal runtime memory corruption in client"));

    global.fetch = vi.fn().mockImplementation(() => {
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: mockConversations, nextCursor: null, hasMore: false },
        })
      );
    });

    render(<WorkspaceDashboard />);

    await waitFor(() => {
      const errorAlert = screen.getByRole("alert");
      expect(errorAlert).toBeInTheDocument();
      // Internal error message must NOT be in the document
      expect(
        screen.queryByText(/Fatal runtime memory corruption in client/i)
      ).not.toBeInTheDocument();
      // Safe constant public message must be displayed
      expect(
        screen.getByText("No fue posible cargar los proyectos. Intente acceder nuevamente más tarde.")
      ).toBeInTheDocument();
      expect(screen.queryByText("Cargando proyectos autorizados...")).not.toBeInTheDocument();
    });

    // The other resource (conversations) still completes and renders
    expect(screen.getByText(/3 turnos registrados/i)).toBeInTheDocument();
    expect(screen.queryByText("Cargando consultas recientes...")).not.toBeInTheDocument();

    spy.mockRestore();
  });

  it("R2-H01 A, B & C. Projects sanitization: suppresses sensitive internal error details and displays safe constant message", async () => {
    const sensitiveErrorMsg =
      "FATAL: connect ECONNREFUSED postgres://buholex_admin:SuperSecretKeyP0_2026@10.0.4.12:5432/buholex_prod";

    const spy = vi
      .spyOn(hermesClient, "fetchHermesProjects")
      .mockRejectedValueOnce(new Error(sensitiveErrorMsg));

    global.fetch = vi.fn().mockImplementation(() => {
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: mockConversations, nextCursor: null, hasMore: false },
        })
      );
    });

    const { container } = render(<WorkspaceDashboard />);

    await waitFor(() => {
      expect(
        screen.getByText("No fue posible cargar los proyectos. Intente acceder nuevamente más tarde.")
      ).toBeInTheDocument();
    });

    const domText = container.textContent || "";
    // Verify no sensitive database credentials or infrastructure leaks exist in DOM
    expect(domText).not.toContain("SuperSecretKeyP0_2026");
    expect(domText).not.toContain("10.0.4.12");
    expect(domText).not.toContain("postgres://");

    // The other resource (conversations) still completes and renders
    expect(screen.getByText(/3 turnos registrados/i)).toBeInTheDocument();

    spy.mockRestore();
  });

  it("R2-H01 D. Conversations sanitization: suppresses sensitive internal error details and displays safe constant message", async () => {
    const sensitiveErrorMsg =
      "FATAL: Redis cluster failed at redis://user:SecretToken_xyz987@redis-internal:6379";

    const spy = vi
      .spyOn(hermesClient, "fetchHermesConversations")
      .mockRejectedValueOnce(new Error(sensitiveErrorMsg));

    global.fetch = vi.fn().mockImplementation(() => {
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: mockProjects, nextCursor: null, hasMore: false },
        })
      );
    });

    const { container } = render(<WorkspaceDashboard />);

    await waitFor(() => {
      expect(
        screen.getByText("No fue posible cargar las consultas. Intente acceder nuevamente más tarde.")
      ).toBeInTheDocument();
    });

    const domText = container.textContent || "";
    // Verify no sensitive token or infrastructure leaks exist in DOM
    expect(domText).not.toContain("SecretToken_xyz987");
    expect(domText).not.toContain("redis-internal");
    expect(domText).not.toContain("redis://");

    // The other resource (projects) still completes and renders
    expect(screen.getByText("Expediente Casación Civil 2026")).toBeInTheDocument();

    spy.mockRestore();
  });

  it("R1-H02 D. Delayed response after unmount: does not update state or produce memory leak errors", async () => {
    let resolveProjects: ((val: Response) => void) | undefined;
    let resolveConversations: ((val: Response) => void) | undefined;

    const projectsPromise = new Promise<Response>((resolve) => {
      resolveProjects = resolve;
    });
    const conversationsPromise = new Promise<Response>((resolve) => {
      resolveConversations = resolve;
    });

    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/api/workspace/projects")) {
        return projectsPromise;
      }
      return conversationsPromise;
    });

    const { unmount } = render(<WorkspaceDashboard />);

    // Unmount while requests are in-flight
    unmount();

    // Resolving in-flight promises after unmount
    await act(async () => {
      if (resolveProjects) {
        resolveProjects(
          createJsonResponse({
            ok: true,
            data: { items: mockProjects, nextCursor: null, hasMore: false },
          })
        );
      }
      if (resolveConversations) {
        resolveConversations(
          createJsonResponse({
            ok: true,
            data: { items: mockConversations, nextCursor: null, hasMore: false },
          })
        );
      }
    });

    // Verification: unmounted cleanly without unhandled rejection or state updates
    expect(screen.queryByText("Expediente Casación Civil 2026")).not.toBeInTheDocument();
  });

  it("R1-H02 E. Stale generation protection: ignores late response from previous effect generation", async () => {
    let resolveGen1Projects: ((val: Response) => void) | undefined;
    let resolveGen2Projects: ((val: Response) => void) | undefined;

    const gen1Promise = new Promise<Response>((resolve) => {
      resolveGen1Projects = resolve;
    });
    const gen2Promise = new Promise<Response>((resolve) => {
      resolveGen2Projects = resolve;
    });

    let invocationCount = 0;

    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/api/workspace/projects")) {
        invocationCount++;
        if (invocationCount === 1) {
          // Generation 1
          return gen1Promise;
        }
        // Generation 2
        return gen2Promise;
      }
      return Promise.resolve(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
    });

    // Render under StrictMode (which unmounts and remounts, triggering generation 1 then generation 2)
    render(
      <StrictMode>
        <WorkspaceDashboard />
      </StrictMode>
    );

    const staleProjects = [
      {
        id: "stale-1111-1111-1111-111111111111",
        name: "Proyecto Obsoleto Generacion 1",
        description: null,
        lifecycleStatus: "active" as const,
        createdAt: "2026-11-01T10:00:00Z",
        updatedAt: "2026-11-01T10:00:00Z",
      },
    ];

    const freshProjects = [
      {
        id: "fresh-2222-2222-2222-222222222222",
        name: "Proyecto Fresco Generacion 2",
        description: null,
        lifecycleStatus: "active" as const,
        createdAt: "2026-11-25T10:00:00Z",
        updatedAt: "2026-11-25T10:00:00Z",
      },
    ];

    // First resolve the fresh generation 2
    await act(async () => {
      if (resolveGen2Projects) {
        resolveGen2Projects(
          createJsonResponse({
            ok: true,
            data: { items: freshProjects, nextCursor: null, hasMore: false },
          })
        );
      }
    });

    await waitFor(() => {
      expect(screen.getByText("Proyecto Fresco Generacion 2")).toBeInTheDocument();
    });

    // Now resolve the stale generation 1 afterwards
    await act(async () => {
      if (resolveGen1Projects) {
        resolveGen1Projects(
          createJsonResponse({
            ok: true,
            data: { items: staleProjects, nextCursor: null, hasMore: false },
          })
        );
      }
    });

    // Verify fresh project remains and is NOT overwritten by the stale generation 1
    expect(screen.getByText("Proyecto Fresco Generacion 2")).toBeInTheDocument();
    expect(screen.queryByText("Proyecto Obsoleto Generacion 1")).not.toBeInTheDocument();
  });
});
