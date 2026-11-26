import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { HermesProjectsManager } from "../components/workspace/hermes-projects-manager";

function createJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("HermesProjectsManager Component", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("renders empty state when user has no projects", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      createJsonResponse({
        ok: true,
        data: { items: [], nextCursor: null, hasMore: false },
      })
    );
    global.fetch = mockFetch;

    render(<HermesProjectsManager />);

    expect(screen.getByText(/Cargando proyectos autenticados/i)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(/No tiene proyectos registrados/i)).toBeInTheDocument();
      expect(screen.getByText(/consultas orientadas en la Sala de Deliberación con MisharuDeep/i)).toBeInTheDocument();
      expect(screen.queryByText(/asistente Hermes/i)).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /Comenzar con un proyecto/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /\+ Crear nuevo proyecto/i })).toBeInTheDocument();
  });

  it("renders project cards and links to assistant", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      createJsonResponse({
        ok: true,
        data: {
          items: [
            {
              id: "proj-111",
              name: "Expediente Civil 2026",
              description: "Demanda por prescripción adquisitiva",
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

    render(<HermesProjectsManager />);

    await waitFor(() => {
      expect(screen.getByText("Expediente Civil 2026")).toBeInTheDocument();
      expect(screen.getByText("Demanda por prescripción adquisitiva")).toBeInTheDocument();
      expect(screen.getByText(/Activo/i)).toBeInTheDocument();
    });

    const assistantLink = screen.getByRole("link", { name: /Abrir Sala de Deliberación/i });
    expect(assistantLink).toHaveAttribute("href", "/app/asistente?projectId=proj-111");

    const dossierLink = screen.getByRole("link", { name: /Ver expediente/i });
    expect(dossierLink).toHaveAttribute("href", "/app/proyectos/proj-111");
  });

  it("creates a new project and prepends it to the list", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: { items: [], nextCursor: null, hasMore: false },
        })
      )
      .mockResolvedValueOnce(
        createJsonResponse(
          {
            ok: true,
            data: {
              project: {
                id: "proj-new-222",
                name: "Caso Laboral Minero",
                description: "Despido fraudulento",
                lifecycleStatus: "active",
                createdAt: "2026-10-30T11:00:00Z",
                updatedAt: "2026-10-30T11:00:00Z",
              },
            },
          },
          201
        )
      );
    global.fetch = mockFetch;

    render(<HermesProjectsManager />);

    await waitFor(() => {
      expect(screen.getByText(/No tiene proyectos registrados/i)).toBeInTheDocument();
    });

    const openFormBtn = screen.getByRole("button", { name: /\+ Crear nuevo proyecto/i });
    fireEvent.click(openFormBtn);

    const nameInput = screen.getByLabelText(/Nombre del proyecto \*/i);
    const descInput = screen.getByLabelText(/Descripción u observaciones/i);

    fireEvent.change(nameInput, { target: { value: "Caso Laboral Minero" } });
    fireEvent.change(descInput, { target: { value: "Despido fraudulento" } });

    const submitBtn = screen.getByRole("button", { name: /Guardar proyecto/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith("/api/workspace/projects", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          name: "Caso Laboral Minero",
          description: "Despido fraudulento",
        }),
      });
      expect(screen.getByText("Caso Laboral Minero")).toBeInTheDocument();
    });
  });

  it("validates form inputs client-side before sending", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      createJsonResponse({
        ok: true,
        data: { items: [], nextCursor: null, hasMore: false },
      })
    );
    global.fetch = mockFetch;

    render(<HermesProjectsManager />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /\+ Crear nuevo proyecto/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /\+ Crear nuevo proyecto/i }));

    const saveBtn = screen.getByRole("button", { name: /Guardar proyecto/i });
    expect(saveBtn).toBeDisabled();
  });

  it("supports keyset pagination when hasMore is true", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          data: {
            items: [
              {
                id: "p1",
                name: "Proyecto Uno",
                description: null,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00Z",
                updatedAt: "2026-10-30T10:00:00Z",
              },
            ],
            nextCursor: "cursor-next-page",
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
                id: "p2",
                name: "Proyecto Dos",
                description: null,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T09:00:00Z",
                updatedAt: "2026-10-30T09:00:00Z",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      );
    global.fetch = mockFetch;

    render(<HermesProjectsManager />);

    await waitFor(() => {
      expect(screen.getByText("Proyecto Uno")).toBeInTheDocument();
    });

    const loadMoreBtn = screen.getByRole("button", { name: /Cargar más proyectos/i });
    fireEvent.click(loadMoreBtn);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/workspace/projects?limit=20&cursor=cursor-next-page",
        expect.anything()
      );
      expect(screen.getByText("Proyecto Dos")).toBeInTheDocument();
    });
  });
});
