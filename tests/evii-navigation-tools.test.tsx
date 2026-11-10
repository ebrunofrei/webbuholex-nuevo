import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { publicNavigation, workspaceNavigation } from "@/data/navigation";
import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import WorkspaceToolsPage from "@/app/app/herramientas/page";
import WorkspaceProductsPage from "@/app/app/productos/page";
import WorkspaceServicesPage from "@/app/app/servicios/page";

const mockRedirect = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/app",
  redirect: (url: string) => {
    mockRedirect(url);
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

describe("EVII-NAVIGATION-TOOLS-01: Reconciliación de Navegación Privada", () => {
  it("el menú de EVII ya no muestra Servicios", () => {
    const servicesItem = workspaceNavigation.find(
      (item) => item.label === "Servicios" || item.id === "workspace-services" || item.href === "/app/servicios/"
    );
    expect(servicesItem).toBeUndefined();
  });

  it("el menú de EVII muestra Herramientas en lugar de Productos", () => {
    const productsItem = workspaceNavigation.find(
      (item) => item.label === "Productos" || item.id === "workspace-products" || item.href === "/app/productos/"
    );
    expect(productsItem).toBeUndefined();

    const toolsItem = workspaceNavigation.find(
      (item) => item.id === "workspace-tools"
    );
    expect(toolsItem).toBeDefined();
    expect(toolsItem?.label).toBe("Herramientas");
    expect(toolsItem?.href).toBe("/app/herramientas/");
    expect(toolsItem?.icon).toBe("tools");
    expect(toolsItem?.accessLevel).toBe("authenticated");
    expect(toolsItem?.visibility).toBe("reserved");
  });

  it("la navegación pública de Servicios se preserva intacta", () => {
    const publicServices = publicNavigation.find((item) => item.id === "services");
    expect(publicServices).toBeDefined();
    expect(publicServices?.label).toBe("Servicios");
    expect(publicServices?.href).toBe("/servicios");
    expect(publicServices?.accessLevel).toBe("public");
    expect(publicServices?.visibility).toBe("visible");
  });

  it("WorkspaceShell renderiza Herramientas y excluye Servicios y Productos", () => {
    const { container } = render(
      <WorkspaceShell navigationItems={workspaceNavigation}>
        <div>Contenido de prueba</div>
      </WorkspaceShell>
    );

    expect(screen.getByText("Herramientas")).toBeInTheDocument();
    expect(screen.queryByText("Productos")).not.toBeInTheDocument();
    expect(container.querySelector('a[href="/app/herramientas"]')).toBeInTheDocument();
    expect(container.querySelector('a[href="/app/productos"]')).toBeNull();
    expect(container.querySelector('a[href="/app/servicios"]')).toBeNull();
  });

  it("la nueva ruta /app/herramientas describe estado en preparación sin afirmaciones falsas", () => {
    const { container } = render(<WorkspaceToolsPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Herramientas" })).toBeInTheDocument();
    expect(container.textContent).toContain("Espacio reservado para futuras herramientas de análisis jurídico y cálculo profesional");
    expect(container.textContent).toContain("Actualmente en preparación y no operativas");
    expect(container.textContent).toContain("Módulo en preparación. Próximamente disponible.");
    expect(container.textContent).not.toMatch(/calcular|ejecutar|analizar ahora|herramienta activa/i);
  });

  it("la ruta heredada /app/productos redirige de forma segura a /app/herramientas", () => {
    mockRedirect.mockClear();
    expect(() => WorkspaceProductsPage()).toThrow("NEXT_REDIRECT:/app/herramientas");
    expect(mockRedirect).toHaveBeenCalledWith("/app/herramientas");
  });

  it("la ruta heredada /app/servicios redirige de forma segura al catálogo público /servicios", () => {
    mockRedirect.mockClear();
    expect(() => WorkspaceServicesPage()).toThrow("NEXT_REDIRECT:/servicios");
    expect(mockRedirect).toHaveBeenCalledWith("/servicios");
  });
});
