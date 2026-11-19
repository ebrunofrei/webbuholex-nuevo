import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import JurisprudencePage from "@/app/jurisprudencia/page";
import { JurisprudenceAssistedDemo } from "@/components/jurisprudence/jurisprudence-assisted-demo";
import { JurisprudencePublicPage } from "@/components/jurisprudence/jurisprudence-public-page";

vi.mock(
  "@/lib/jurisprudence/postgres-jurisprudence-public-actions",
  () => ({
    searchJurisprudencePublicAction: async () => ({
      status: "not_configured",
    }),
    getJurisprudencePublicBySlugAction: async () => ({
      status: "not_configured",
    }),
  }),
);

describe("interfaces jurisprudenciales", () => {
  it("informa que el buscador no está habilitado y mantiene el estado dormant", async () => {
    const page = await JurisprudencePage();
    const { container } = render(page);
    expect(screen.getByRole("heading", { name: /^Jurisprudencia$/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Buscar en jurisprudencia/i)).toBeInTheDocument();

    expect(await screen.findByText(/búsqueda pública no disponible/i)).toBeInTheDocument();

    const action = screen.getByRole("button", { name: "BUSCAR" });
    const { waitFor } = await import("@testing-library/react");
    await waitFor(() => expect(action).not.toBeDisabled());

    fireEvent.click(action);

    expect(await screen.findByText(/búsqueda pública no disponible/i)).toBeInTheDocument();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/EXP\.\s*\d|Casación\s+N/i);
  });

  it("presenta exactamente cinco modos y cambia el panel", () => {
    render(<JurisprudenceAssistedDemo />);
    expect(screen.getAllByRole("tab")).toHaveLength(5);
    fireEvent.click(screen.getByRole("tab", { name: "Comparar sentencias (Próximamente)" }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent("coincidencias, diferencias, evolución");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("CAPACIDAD AVANZADA");
  });

  it("ofrece búsqueda pública sin fabricar resultados", () => {
    const { container } = render(<JurisprudencePublicPage />);
    fireEvent.change(screen.getByLabelText(/Buscar en jurisprudencia/i), { target: { value: "valoración de pericia" } });
    expect(screen.getByRole("status")).toHaveTextContent("no existen resoluciones verificadas publicadas");
    expect(container.textContent).not.toMatch(/EXP\.\s*\d|Casación\s+N/i);
    expect(container.querySelector("[download], a[href*='product-assets'], a[href*='iniciar-sesion'] [download]")).toBeNull();
  });

  it("no ofrece enlaces de inicio de sesión para los modos avanzados futuros", () => {
    const { container } = render(<JurisprudencePublicPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Comparar sentencias (Próximamente)" }));
    expect(screen.getByText("PRÓXIMAMENTE")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /PRÓXIMAMENTE/i })).not.toBeInTheDocument();
    expect(container.querySelector('a[href="/iniciar-sesion/"]')).toBeNull();
  });

  it("hace visibles límites y separa acceso público del avanzado", () => {
    render(<JurisprudencePublicPage />);
    expect(screen.getByText(/no se traslada automáticamente/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "IR A BÚSQUEDA PÚBLICA" })).toHaveAttribute("href", "/jurisprudencia#buscar");
  });
});
