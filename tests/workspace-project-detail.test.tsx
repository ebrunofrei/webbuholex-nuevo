import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { WorkspaceProjectDetailView } from "@/components/workspace/workspace-project-detail-view";
import { WorkspaceProjectEditModal } from "@/components/workspace/workspace-project-edit-modal";
import { WorkspaceHeader } from "@/components/workspace/workspace-header";

function createJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const mockProjectData = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Casación Laboral Minera",
  description: "Análisis sobre reposición por despido fraudulento",
  lifecycleStatus: "active" as const,
  createdAt: "2026-11-20T10:00:00.000Z",
  updatedAt: "2026-11-20T12:00:00.000Z",
};

describe("F2-UX-I2: WorkspaceProjectDetailView (Expediente Vivo)", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("1. Renderizado del proyecto autorizado con datos persistidos reales", async () => {
    const mockFetch = vi.fn()
      // First call: fetchHermesProject
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { project: mockProjectData },
        })
      )
      // Second call: fetchHermesConversations (linked conversations)
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
                scopeKind: "project",
                projectId: mockProjectData.id,
                lastTurnSequence: 6,
                lifecycleStatus: "active",
                createdAt: "2026-11-20T11:00:00.000Z",
                updatedAt: "2026-11-20T11:30:00.000Z",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );
    global.fetch = mockFetch;

    render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    expect(screen.getByText(/Cargando expediente vivo.../i)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: "Casación Laboral Minera" })).toBeInTheDocument();
      expect(screen.getByText("Análisis sobre reposición por despido fraudulento")).toBeInTheDocument();
      expect(screen.getByText(/Activo/i)).toBeInTheDocument();
      // Retirada del UUID visible en la presentación principal
      expect(screen.queryByText(mockProjectData.id)).not.toBeInTheDocument();
      expect(screen.getByText(/Fecha de creación/i)).toBeInTheDocument();
      expect(screen.getByText(/Última actualización/i)).toBeInTheDocument();
    });

    // Terminology check: Conversaciones vinculadas
    expect(screen.getByRole("heading", { level: 2, name: "Conversaciones vinculadas" })).toBeInTheDocument();
    // Absence of redundant '+ Nueva deliberación' link in section header
    expect(screen.queryByRole("link", { name: /\+ Nueva deliberación/i })).not.toBeInTheDocument();

    // Verify presence of linked conversation
    expect(screen.getByText(/Consulta #cccccccc/i)).toBeInTheDocument();
    expect(screen.getByText(/Turnos: 6/i)).toBeInTheDocument();
  });

  it("2. Manejo de proyecto inexistente o no autorizado (404/not_found)", async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce(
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

    render(<WorkspaceProjectDetailView projectId="99999999-9999-4999-8999-999999999999" />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: /Expediente no disponible/i })).toBeInTheDocument();
      expect(
        screen.getByText(/El proyecto solicitado no existe o no cuenta con autorización para acceder a él/i)
      ).toBeInTheDocument();
    });

    const returnLink = screen.getByRole("link", { name: /← Volver a Proyectos/i });
    expect(returnLink).toHaveAttribute("href", "/app/proyectos");
  });

  it("3. Estado vacío cuando el proyecto no tiene conversaciones vinculadas aún", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { project: mockProjectData },
        })
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: {
            items: [],
            nextCursor: null,
            hasMore: false,
          },
        })
      );
    global.fetch = mockFetch;

    render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 3, name: "Sin conversaciones vinculadas" })).toBeInTheDocument();
      expect(
        screen.getByText(/Las consultas realizadas en la Sala de Deliberación vinculadas a este proyecto se registrarán aquí automáticamente/i)
      ).toBeInTheDocument();
      expect(screen.queryByText(/Sin deliberaciones registradas/i)).not.toBeInTheDocument();
    });

    // Verificación de eliminación de controles redundantes
    expect(screen.queryByRole("link", { name: /Iniciar primera deliberación/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /\+ Nueva deliberación/i })).not.toBeInTheDocument();
  });

  it("4. Navegación a la Sala de Deliberación con projectId y continuación con conversationId", async () => {
    const convId = "22222222-2222-4222-8222-222222222222";
    const mockFetch = vi.fn()
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { project: mockProjectData },
        })
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: convId,
                scopeKind: "project",
                projectId: mockProjectData.id,
                lastTurnSequence: 2,
                lifecycleStatus: "active",
                createdAt: "2026-11-21T09:00:00.000Z",
                updatedAt: "2026-11-21T09:15:00.000Z",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );
    global.fetch = mockFetch;

    render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: "Casación Laboral Minera" })).toBeInTheDocument();
    });

    // Primary action: "Abrir Sala de Deliberación →"
    const openRoomLink = screen.getByRole("link", { name: /Abrir Sala de Deliberación/i });
    expect(openRoomLink).toHaveAttribute(
      "href",
      `/app/asistente?projectId=${encodeURIComponent(mockProjectData.id)}`
    );

    // Specific conversation continue action:
    const continueLink = screen.getByRole("link", { name: /Continuar deliberación/i });
    expect(continueLink).toHaveAttribute(
      "href",
      `/app/asistente?projectId=${encodeURIComponent(
        mockProjectData.id
      )}&conversationId=${encodeURIComponent(convId)}`
    );
  });

  it("5. Edición válida de nombre y descripción mediante modal accesible", async () => {
    const updatedProject = {
      ...mockProjectData,
      name: "Casación Laboral Minera - Modificada",
      description: "Nueva descripción detallada",
    };

    const mockFetch = vi.fn()
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { project: mockProjectData },
        })
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      )
      // PATCH response
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { project: updatedProject },
        })
      );
    global.fetch = mockFetch;

    render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: "Casación Laboral Minera" })).toBeInTheDocument();
    });

    // Open edit modal
    const editBtn = screen.getByRole("button", { name: /✎ Editar datos/i });
    editBtn.focus();
    fireEvent.click(editBtn);

    expect(screen.getByRole("dialog", { name: /Editar Proyecto Jurídico/i })).toBeInTheDocument();

    const nameInput = screen.getByLabelText(/Nombre del proyecto \*/i);
    const descInput = screen.getByLabelText(/Descripción u observaciones/i);

    fireEvent.change(nameInput, { target: { value: "Casación Laboral Minera - Modificada" } });
    fireEvent.change(descInput, { target: { value: "Nueva descripción detallada" } });

    const saveBtn = screen.getByRole("button", { name: /Guardar cambios/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        `/api/workspace/projects/${mockProjectData.id}`,
        expect.objectContaining({
          method: "PATCH",
          headers: expect.objectContaining({
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({
            name: "Casación Laboral Minera - Modificada",
            description: "Nueva descripción detallada",
          }),
        })
      );

      // Verify that the UI header reflects the updated data
      expect(screen.getByRole("heading", { level: 1, name: "Casación Laboral Minera - Modificada" })).toBeInTheDocument();
      expect(screen.getByText("Nueva descripción detallada")).toBeInTheDocument();
    });
  });

  it("6. Manejo de errores de validación en el formulario de edición", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { project: mockProjectData },
        })
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
    global.fetch = mockFetch;

    render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: "Casación Laboral Minera" })).toBeInTheDocument();
    });

    const editBtn = screen.getByRole("button", { name: /✎ Editar datos/i });
    editBtn.focus();
    fireEvent.click(editBtn);

    const nameInput = screen.getByLabelText(/Nombre del proyecto \*/i);
    fireEvent.change(nameInput, { target: { value: "   " } });

    const saveBtn = screen.getByRole("button", { name: /Guardar cambios/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("El nombre del proyecto es obligatorio.");
    });
  });

  it("7. Soporta paginación por cursor de deliberaciones vinculadas", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { project: mockProjectData },
        })
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: "aaaaaaaa-1111-4111-8111-111111111111",
                scopeKind: "project",
                projectId: mockProjectData.id,
                lastTurnSequence: 1,
                lifecycleStatus: "active",
                createdAt: "2026-11-20T11:00:00.000Z",
                updatedAt: "2026-11-20T11:30:00.000Z",
              },
            ],
            nextCursor: "cursor-conv-page-2",
            hasMore: true,
          },
        })
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: "bbbbbbbb-2222-4222-8222-222222222222",
                scopeKind: "project",
                projectId: mockProjectData.id,
                lastTurnSequence: 3,
                lifecycleStatus: "active",
                createdAt: "2026-11-20T10:00:00.000Z",
                updatedAt: "2026-11-20T10:30:00.000Z",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );
    global.fetch = mockFetch;

    render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    await waitFor(() => {
      expect(screen.getByText(/Consulta #aaaaaaaa/i)).toBeInTheDocument();
    });

    const loadMoreBtn = screen.getByRole("button", { name: /Cargar más conversaciones/i });
    expect(loadMoreBtn).toBeInTheDocument();

    fireEvent.click(loadMoreBtn);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        `/api/workspace/conversations?projectId=${encodeURIComponent(mockProjectData.id)}&limit=20&cursor=cursor-conv-page-2`,
        expect.anything()
      );
      expect(screen.getByText(/Consulta #aaaaaaaa/i)).toBeInTheDocument();
      expect(screen.getByText(/Consulta #bbbbbbbb/i)).toBeInTheDocument();
      expect(screen.getByText(/Turnos: 3/i)).toBeInTheDocument();
    });

    expect(screen.queryByRole("button", { name: /Cargar más conversaciones/i })).not.toBeInTheDocument();
  });

  it("8. Restaura el foco al botón de edición al cerrar el modal de edición", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { project: mockProjectData },
        })
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      );
    global.fetch = mockFetch;

    render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: "Casación Laboral Minera" })).toBeInTheDocument();
    });

    const editBtn = screen.getByRole("button", { name: /✎ Editar datos/i });
    editBtn.focus();
    fireEvent.click(editBtn);

    expect(screen.getByRole("dialog", { name: /Editar Proyecto Jurídico/i })).toBeInTheDocument();

    const cancelBtn = screen.getByRole("button", { name: /Cancelar/i });
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(editBtn).toHaveFocus();
  });
});

describe("F2-UX-I2-C5: Concurrencia, Aislamiento Modal y Pruebas Efectivas", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  // 1. Una paginación obsoleta no libera el bloqueo de la vigente
  it("C5.1: Una paginación obsoleta no libera el bloqueo ni muta datos de la solicitud vigente", async () => {
    let resolvePageA: (res: Response) => void;
    const promisePageA = new Promise<Response>((resolve) => {
      resolvePageA = resolve;
    });

    let resolvePageB: (res: Response) => void;
    const promisePageB = new Promise<Response>((resolve) => {
      resolvePageB = resolve;
    });

    const projectBData = {
      ...mockProjectData,
      id: "22222222-2222-4222-8222-222222222222",
      name: "Proyecto B Canónico",
    };

    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.startsWith(`/api/workspace/projects/${mockProjectData.id}`)) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { project: mockProjectData } }));
      }
      if (url.startsWith(`/api/workspace/projects/${projectBData.id}`)) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { project: projectBData } }));
      }
      if (url.includes(`/api/workspace/conversations`)) {
        if (url.includes(mockProjectData.id) && url.includes("cursor=")) {
          return promisePageA;
        }
        if (url.includes(mockProjectData.id)) {
          return Promise.resolve(createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "conv-A-initial", scopeKind: "project", projectId: mockProjectData.id, lastTurnSequence: 1, lifecycleStatus: "active", createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:30:00.000Z" }],
              nextCursor: "cursor-A-page2",
              hasMore: true,
            },
          }));
        }
        if (url.includes(projectBData.id) && url.includes("cursor=")) {
          return promisePageB;
        }
        if (url.includes(projectBData.id)) {
          return Promise.resolve(createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "conv-B-initial", scopeKind: "project", projectId: projectBData.id, lastTurnSequence: 1, lifecycleStatus: "active", createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:30:00.000Z" }],
              nextCursor: "cursor-B-page2",
              hasMore: true,
            },
          }));
        }
      }
      return Promise.reject(new Error("URL no manejada"));
    });
    global.fetch = mockFetch;

    const { rerender } = render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    await waitFor(() => {
      expect(screen.getByText(/Consulta #conv-A-i/i)).toBeInTheDocument();
    });

    // Start pagination for project A (promisePageA is unresolved)
    const loadMoreBtnA = screen.getByRole("button", { name: /Cargar más conversaciones/i });
    fireEvent.click(loadMoreBtnA);
    expect(screen.getByRole("button", { name: /Cargando más.../i })).toBeDisabled();

    // Switch to Project B
    rerender(<WorkspaceProjectDetailView projectId={projectBData.id} />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: "Proyecto B Canónico" })).toBeInTheDocument();
      expect(screen.getByText(/Consulta #conv-B-i/i)).toBeInTheDocument();
    });

    // Start pagination for project B (promisePageB is unresolved)
    const loadMoreBtnB = screen.getByRole("button", { name: /Cargar más conversaciones/i });
    fireEvent.click(loadMoreBtnB);
    const activeLoadingBtnB = screen.getByRole("button", { name: /Cargando más.../i });
    expect(activeLoadingBtnB).toBeDisabled();

    // Now resolve the obsolete pagination from Project A deterministically inside act
    await act(async () => {
      resolvePageA!(createJsonResponse({
        ok: true,
        data: {
          items: [{ id: "conv-A-obsolete", scopeKind: "project", projectId: mockProjectData.id, lastTurnSequence: 2, lifecycleStatus: "active", createdAt: "2026-11-20T11:00:00.000Z", updatedAt: "2026-11-20T11:30:00.000Z" }],
          nextCursor: null,
          hasMore: false,
        },
      }));
      await promisePageA;
    });

    // CRITICAL ASSERTION: The obsolete request's finally MUST NOT have unlocked Project B's active pagination!
    expect(screen.getByRole("button", { name: /Cargando más.../i })).toBeDisabled();
    // And Project A's conversation must NOT be present in Project B
    expect(screen.queryByText(/Consulta #conv-A-o/i)).not.toBeInTheDocument();

    // Finally resolve Project B's valid pagination deterministically inside act
    await act(async () => {
      resolvePageB!(createJsonResponse({
        ok: true,
        data: {
          items: [{ id: "conv-B-valid-page2", scopeKind: "project", projectId: projectBData.id, lastTurnSequence: 2, lifecycleStatus: "active", createdAt: "2026-11-20T11:00:00.000Z", updatedAt: "2026-11-20T11:30:00.000Z" }],
          nextCursor: null,
          hasMore: false,
        },
      }));
      await promisePageB;
    });

    await waitFor(() => {
      expect(screen.getByText(/Consulta #conv-B-v/i)).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /Cargar más conversaciones/i })).not.toBeInTheDocument();
  });

  // 2. Dos reintentos rápidos producen una sola solicitud válida
  it("C5.2: Dos reintentos rápidos producen una sola solicitud válida", async () => {
    let convCallCount = 0;
    let resolveConvRetry: (res: Response) => void;
    const promiseConvRetry = new Promise<Response>((resolve) => {
      resolveConvRetry = resolve;
    });

    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/api/workspace/projects/")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { project: mockProjectData } }));
      }
      if (url.includes("/api/workspace/conversations")) {
        convCallCount++;
        if (convCallCount === 1) {
          // First attempt fails
          return Promise.resolve(createJsonResponse({ ok: false, error: { code: "unavailable", message: "Servicio no disponible temporalmente" } }, 503));
        }
        // Subsequent retry calls return the controlled promise
        return promiseConvRetry;
      }
      return Promise.reject(new Error("URL no manejada"));
    });
    global.fetch = mockFetch;

    render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Reintentar cargar conversaciones/i })).toBeInTheDocument();
    });
    expect(convCallCount).toBe(1);

    const retryBtn = screen.getByRole("button", { name: /Reintentar cargar conversaciones/i });
    // Click twice rapidly / synchronously
    fireEvent.click(retryBtn);
    fireEvent.click(retryBtn);

    // CRITICAL ASSERTION: exactly one retry request was made (total = 2, not 3!)
    expect(convCallCount).toBe(2);

    resolveConvRetry!(createJsonResponse({
      ok: true,
      data: {
        items: [{ id: "conv-retry-ok", scopeKind: "project", projectId: mockProjectData.id, lastTurnSequence: 1, lifecycleStatus: "active", createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:30:00.000Z" }],
        nextCursor: null,
        hasMore: false,
      },
    }));

    await waitFor(() => {
      expect(screen.getByText(/Consulta #conv-ret/i)).toBeInTheDocument();
    });
  });

  // 3. Una respuesta tardía no cambia las conversaciones ni cursores del proyecto vigente
  it("C5.3: Una respuesta tardía de proyecto anterior no muta conversaciones ni cursores del vigente", async () => {
    let resolveProjAConv: (res: Response) => void;
    const promiseProjAConv = new Promise<Response>((resolve) => {
      resolveProjAConv = resolve;
    });

    const projectBData = {
      ...mockProjectData,
      id: "33333333-3333-4333-8333-333333333333",
      name: "Proyecto B Activo",
    };

    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.startsWith(`/api/workspace/projects/${mockProjectData.id}`)) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { project: mockProjectData } }));
      }
      if (url.startsWith(`/api/workspace/projects/${projectBData.id}`)) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { project: projectBData } }));
      }
      if (url.includes(`/api/workspace/conversations`)) {
        if (url.includes(mockProjectData.id)) {
          return promiseProjAConv;
        }
        if (url.includes(projectBData.id)) {
          return Promise.resolve(createJsonResponse({
            ok: true,
            data: {
              items: [{ id: "conv-B-distinct", scopeKind: "project", projectId: projectBData.id, lastTurnSequence: 5, lifecycleStatus: "active", createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:30:00.000Z" }],
              nextCursor: "cursor-B-clean",
              hasMore: false,
            },
          }));
        }
      }
      return Promise.reject(new Error("URL no manejada"));
    });
    global.fetch = mockFetch;

    const { rerender } = render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    // Switch to Project B before Project A's conversations resolve
    rerender(<WorkspaceProjectDetailView projectId={projectBData.id} />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: "Proyecto B Activo" })).toBeInTheDocument();
      expect(screen.getByText(/Consulta #conv-B-d/i)).toBeInTheDocument();
    });

    // Now Project A's conversation promise resolves late with different conversation deterministically inside act
    await act(async () => {
      resolveProjAConv!(createJsonResponse({
        ok: true,
        data: {
          items: [{ id: "conv-A-stale", scopeKind: "project", projectId: mockProjectData.id, lastTurnSequence: 99, lifecycleStatus: "active", createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:30:00.000Z" }],
          nextCursor: "cursor-A-stale",
          hasMore: true,
        },
      }));
      await promiseProjAConv;
    });

    // CRITICAL ASSERTION: Project B retains its own conversation and does NOT receive Project A's stale data
    expect(screen.getByText(/Consulta #conv-B-d/i)).toBeInTheDocument();
    expect(screen.queryByText(/Consulta #conv-A-s/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cargar más conversaciones/i })).not.toBeInTheDocument();
  });

  // 4, 5, 6: Modal focus trap (Tab / Shift+Tab) y confinamiento estricto frente a controles externos
  it("C5.4-C5.6: Tab, Shift+Tab y redirección de foco frente a controles externos en modal", async () => {
    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/api/workspace/projects/")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { project: mockProjectData } }));
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
    });
    global.fetch = mockFetch;

    render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: "Casación Laboral Minera" })).toBeInTheDocument();
    });

    const editBtn = screen.getByRole("button", { name: /✎ Editar datos/i });
    editBtn.focus();
    fireEvent.click(editBtn);

    const dialog = screen.getByRole("dialog", { name: /Editar Proyecto Jurídico/i });
    expect(dialog).toBeInTheDocument();

    const nameInput = screen.getByLabelText(/Nombre del proyecto \*/i);
    const closeBtn = screen.getByRole("button", { name: /Cerrar modal de edición/i });
    const cancelBtn = screen.getByRole("button", { name: /Cancelar/i });

    // 4. Tab desde el último elemento enfoca efectivamente el primero
    cancelBtn.focus();
    expect(cancelBtn).toHaveFocus();
    fireEvent.keyDown(window, { key: "Tab", shiftKey: false });
    expect(closeBtn).toHaveFocus();

    // 5. Shift+Tab desde el primero enfoca efectivamente el último
    closeBtn.focus();
    expect(closeBtn).toHaveFocus();
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(cancelBtn).toHaveFocus();

    // 6. El foco no puede permanecer en controles externos mientras el diálogo es modal
    const externalControl = document.createElement("button");
    externalControl.textContent = "Control Externo de Fondo";
    document.body.appendChild(externalControl);

    externalControl.focus();
    fireEvent.focusIn(externalControl);

    // CRITICAL ASSERTION: Focus is forced back into the modal dialog input
    expect(nameInput).toHaveFocus();
    document.body.removeChild(externalControl);
  });

  // 7. Dos intentos inmediatos de guardar generan un solo PATCH
  it("C5.7: Dos intentos inmediatos de guardar generan un solo PATCH", async () => {
    let patchCount = 0;
    let resolvePatch: (res: Response) => void;
    const promisePatch = new Promise<Response>((resolve) => {
      resolvePatch = resolve;
    });

    const mockFetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/api/workspace/projects/") && init?.method === "PATCH") {
        patchCount++;
        return promisePatch;
      }
      if (url.includes("/api/workspace/projects/")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { project: mockProjectData } }));
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
    });
    global.fetch = mockFetch;

    render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: "Casación Laboral Minera" })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /✎ Editar datos/i }));

    const saveBtn = screen.getByRole("button", { name: /Guardar cambios/i });
    // Click twice immediately
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);

    // CRITICAL ASSERTION: exactly one PATCH request was issued
    expect(patchCount).toBe(1);

    resolvePatch!(createJsonResponse({
      ok: true,
      data: { project: { ...mockProjectData, name: "Casación Laboral Minera Modificada" } },
    }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("heading", { level: 1, name: "Casación Laboral Minera Modificada" })).toBeInTheDocument();
  });

  // 8. Un PATCH fallido libera el bloqueo y permite un nuevo intento
  it("C5.8: Un PATCH fallido libera el bloqueo y permite un nuevo intento exitoso", async () => {
    let patchCount = 0;
    const mockFetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/api/workspace/projects/") && init?.method === "PATCH") {
        patchCount++;
        if (patchCount === 1) {
          return Promise.reject(new Error("Fallo de red en PATCH"));
        }
        return Promise.resolve(createJsonResponse({
          ok: true,
          data: { project: { ...mockProjectData, name: "Nombre Recuperado" } },
        }));
      }
      if (url.includes("/api/workspace/projects/")) {
        return Promise.resolve(createJsonResponse({ ok: true, data: { project: mockProjectData } }));
      }
      return Promise.resolve(createJsonResponse({ ok: true, data: { items: [], nextCursor: null, hasMore: false } }));
    });
    global.fetch = mockFetch;

    render(<WorkspaceProjectDetailView projectId={mockProjectData.id} />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: "Casación Laboral Minera" })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /✎ Editar datos/i }));

    const saveBtn = screen.getByRole("button", { name: /Guardar cambios/i });
    fireEvent.click(saveBtn);

    // First attempt fails
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/Error de (red|conexión)/i);
    });
    expect(patchCount).toBe(1);

    // CRITICAL ASSERTION: The lock was released, button is enabled and second click executes PATCH again
    expect(saveBtn).not.toBeDisabled();
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(patchCount).toBe(2);
    expect(screen.getByRole("heading", { level: 1, name: "Nombre Recuperado" })).toBeInTheDocument();
  });

  // C6.1: Estabilidad de ciclo de vida del modal ante re-renders del padre (conserva inputs y no roba/restaura foco prematuramente)
  it("C6.1: El modal abierto preserva estado ante re-render del padre y no restaura foco prematuramente", async () => {
    let onCloseCount = 0;
    let onUpdatedCount = 0;

    const initialProject = {
      ...mockProjectData,
      name: "Proyecto Modal Estable",
      description: "Descripción inicial",
    };

    const triggerButton = document.createElement("button");
    triggerButton.textContent = "Disparador Modal";
    document.body.appendChild(triggerButton);
    triggerButton.focus();
    expect(triggerButton).toHaveFocus();

    const { rerender } = render(
      <WorkspaceProjectEditModal
        project={initialProject}
        isOpen={true}
        onClose={() => { onCloseCount++; }}
        onUpdated={() => { onUpdatedCount++; }}
      />
    );

    const nameInput = screen.getByLabelText(/Nombre del proyecto \*/i);
    expect(nameInput).toBeInTheDocument();

    // Modificar el texto del input
    fireEvent.change(nameInput, { target: { value: "Nombre en edición" } });
    expect(nameInput).toHaveValue("Nombre en edición");

    // Simular un re-render del padre con nuevas instancias de callbacks y proyecto actualizado
    rerender(
      <WorkspaceProjectEditModal
        project={{ ...initialProject, name: "Proyecto Modificado por Background" }}
        isOpen={true}
        onClose={() => { onCloseCount++; }}
        onUpdated={() => { onUpdatedCount++; }}
      />
    );

    // CRITICAL ASSERTION: El texto escrito no se reinicia y el foco NO vuelve al disparador
    expect(screen.getByLabelText(/Nombre del proyecto \*/i)).toHaveValue("Nombre en edición");
    expect(triggerButton).not.toHaveFocus();
    expect(onCloseCount).toBe(0);
    expect(onUpdatedCount).toBe(0);

    // Limpieza
    document.body.removeChild(triggerButton);
  });

  // C6.2: Restauración de foco estricta al cerrarse el modal
  it("C6.2: Restaura foco al disparador estrictamente al transicionar isOpen de true a false", async () => {
    const triggerButton = document.createElement("button");
    triggerButton.textContent = "Boton Disparador Foco";
    document.body.appendChild(triggerButton);
    triggerButton.focus();
    expect(triggerButton).toHaveFocus();

    const { rerender } = render(
      <WorkspaceProjectEditModal
        project={mockProjectData}
        isOpen={true}
        onClose={() => {}}
        onUpdated={() => {}}
      />
    );

    const nameInput = screen.getByLabelText(/Nombre del proyecto \*/i);
    expect(nameInput).toBeInTheDocument();
    expect(triggerButton).not.toHaveFocus();

    // Transicionar isOpen a false
    rerender(
      <WorkspaceProjectEditModal
        project={mockProjectData}
        isOpen={false}
        onClose={() => {}}
        onUpdated={() => {}}
      />
    );

    // CRITICAL ASSERTION: El foco debe haber vuelto al triggerButton
    expect(triggerButton).toHaveFocus();
    document.body.removeChild(triggerButton);
  });

  // C6.3 / C7: Aislamiento estricto de inert en el árbol real del Workspace (cadena de ancestros)
  it("C6.3 / C7: Aplica inert a hermanos en toda la cadena de ancestros en el árbol real y restaura respetando elementos previamente inertes", async () => {
    // Reproducir una estructura real de Workspace dentro de document.body:
    // body -> appRoot -> [ workspaceNav, workspaceMain (projectHeader, projectActions, modalContainer) ]
    // + un elemento previamente inerte en el fondo
    const appRoot = document.createElement("div");
    appRoot.id = "app-root";

    const workspaceNav = document.createElement("nav");
    workspaceNav.id = "workspace-nav";
    const navLink = document.createElement("a");
    navLink.textContent = "Navegación Proyectos";
    workspaceNav.appendChild(navLink);

    const workspaceMain = document.createElement("main");
    workspaceMain.id = "workspace-main";

    const projectContent = document.createElement("div");
    projectContent.id = "project-content";
    const projectButton = document.createElement("button");
    projectButton.textContent = "Acción del Proyecto";
    projectContent.appendChild(projectButton);

    // Elemento previamente inerte por razones de diseño/flujo ajeno al modal
    const preExistingInertContainer = document.createElement("aside");
    preExistingInertContainer.id = "pre-existing-inert";
    preExistingInertContainer.setAttribute("inert", "");

    const modalMountPoint = document.createElement("div");
    modalMountPoint.id = "modal-mount-point";

    workspaceMain.appendChild(projectContent);
    workspaceMain.appendChild(preExistingInertContainer);
    workspaceMain.appendChild(modalMountPoint);

    appRoot.appendChild(workspaceNav);
    appRoot.appendChild(workspaceMain);
    document.body.appendChild(appRoot);

    const { rerender } = render(
      <WorkspaceProjectEditModal
        project={mockProjectData}
        isOpen={true}
        onClose={() => {}}
        onUpdated={() => {}}
      />,
      { container: modalMountPoint }
    );

    const dialog = screen.getByRole("dialog", { name: /Editar Proyecto Jurídico/i });
    expect(dialog).toBeInTheDocument();

    // 1. Ningún ancestro del diálogo queda inerte
    expect(appRoot).not.toHaveAttribute("inert");
    expect(workspaceMain).not.toHaveAttribute("inert");
    expect(modalMountPoint).not.toHaveAttribute("inert");
    expect(dialog).not.toHaveAttribute("inert");

    // 2. La navegación y controles de fondo del proyecto reciben inert a través de sus contenedores hermanos
    expect(workspaceNav).toHaveAttribute("inert");
    expect(projectContent).toHaveAttribute("inert");

    // 3. El diálogo conserva operatividad, enfoque y capacidad de edición
    const nameInput = screen.getByLabelText(/Nombre del proyecto \*/i);
    expect(nameInput).toBeInTheDocument();
    fireEvent.change(nameInput, { target: { value: "Nuevo Nombre Operativo" } });
    expect(nameInput).toHaveValue("Nuevo Nombre Operativo");

    // 4. El elemento previamente inerte conserva su estado
    expect(preExistingInertContainer).toHaveAttribute("inert");

    // 5. Cierre del modal y restauración
    rerender(
      <WorkspaceProjectEditModal
        project={mockProjectData}
        isOpen={false}
        onClose={() => {}}
        onUpdated={() => {}}
      />
    );

    // Los elementos temporalmente inhabilitados recuperan su estado original
    expect(workspaceNav).not.toHaveAttribute("inert");
    expect(projectContent).not.toHaveAttribute("inert");

    // El elemento previamente inerte CONSERVA su atributo inert
    expect(preExistingInertContainer).toHaveAttribute("inert");

    // Limpieza
    document.body.removeChild(appRoot);
  });

  // C8: Verificación estricta del orden: la rama del disparador NO está inerte al momento de focus()
  it("C8: Garantiza que al invocar focus() durante el cierre, la rama del disparador ya no se encuentra inerte", async () => {
    const appRoot = document.createElement("div");
    appRoot.id = "app-root-c8";

    const workspaceMain = document.createElement("main");
    const actionsToolbar = document.createElement("div");
    actionsToolbar.id = "actions-toolbar";

    const triggerButton = document.createElement("button");
    triggerButton.textContent = "Editar Proyecto Trigger";
    actionsToolbar.appendChild(triggerButton);

    const modalMountPoint = document.createElement("div");
    modalMountPoint.id = "modal-mount-c8";

    workspaceMain.appendChild(actionsToolbar);
    workspaceMain.appendChild(modalMountPoint);
    appRoot.appendChild(workspaceMain);
    document.body.appendChild(appRoot);

    // Enfocar el disparador antes de abrir el modal
    triggerButton.focus();
    expect(triggerButton).toHaveFocus();

    // Rastrear el estado de 'inert' del contenedor en el momento exacto en que se ejecuta focus()
    let inertStatusDuringFocusCall: boolean | null = null;
    const originalTriggerFocus = triggerButton.focus.bind(triggerButton);
    triggerButton.focus = vi.fn().mockImplementation(() => {
      // Registrar si el contenedor hermano aún tiene 'inert'
      inertStatusDuringFocusCall = actionsToolbar.hasAttribute("inert") || appRoot.hasAttribute("inert");
      originalTriggerFocus();
    });

    const { rerender } = render(
      <WorkspaceProjectEditModal
        project={mockProjectData}
        isOpen={true}
        onClose={() => {}}
        onUpdated={() => {}}
      />,
      { container: modalMountPoint }
    );

    // Durante modal abierto, el contenedor del disparador está inerte
    expect(actionsToolbar).toHaveAttribute("inert");

    // Cerrar el modal
    rerender(
      <WorkspaceProjectEditModal
        project={mockProjectData}
        isOpen={false}
        onClose={() => {}}
        onUpdated={() => {}}
      />
    );

    // CRITICAL ASSERTION: focus() fue invocado sobre el disparador
    expect(triggerButton.focus).toHaveBeenCalled();
    // Y en el momento exacto en que se llamó a focus(), su rama YA NO era inerte
    expect(inertStatusDuringFocusCall).toBe(false);
    expect(triggerButton).toHaveFocus();

    // Limpieza
    document.body.removeChild(appRoot);
  });
});

describe("F2-UX-I2-C1: WorkspaceHeader (Identidad Visual MisharuDeep)", () => {
  it("cumple con la identidad visual tipográfica sin búho ni logotipo gráfico", () => {
    const { container } = render(<WorkspaceHeader />);

    // Absence of any image/owl icon
    const images = container.querySelectorAll("img");
    expect(images.length).toBe(0);

    // Header exists and has data-shell attribute
    const header = container.querySelector("header");
    expect(header).toBeInTheDocument();
    expect(header).toHaveAttribute("data-shell", "workspace");

    // Pure typographic presentation
    expect(screen.getByText("MisharuDeep")).toBeInTheDocument();
    expect(screen.getByText("Inteligencia jurídica cognitiva · BúhoLex")).toBeInTheDocument();
    expect(screen.getByText("Espacio Privado")).toBeInTheDocument();
  });
});
