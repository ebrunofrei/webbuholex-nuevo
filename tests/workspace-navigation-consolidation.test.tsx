import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  publicNavigation,
  authNavigation,
  adminNavigation,
  workspaceNavigation,
  workspaceSecondaryRoutes,
} from "@/data/navigation";
import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import { WorkspaceNavigation } from "@/components/workspace/workspace-navigation";
import { metadata as appLayoutMetadata } from "@/app/app/layout";
import WorkspaceToolsPage from "@/app/app/herramientas/page";
import WorkspaceJurisprudencePage from "@/app/app/jurisprudencia/page";
import WorkspaceDocumentsPage from "@/app/app/documentos/page";
import WorkspaceLibraryPage from "@/app/app/biblioteca/page";
import WorkspaceProductsPage from "@/app/app/productos/page";
import WorkspaceServicesPage from "@/app/app/servicios/page";

const routeState = vi.hoisted(() => ({ pathname: "/app" }));
const mockRedirect = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => routeState.pathname,
  redirect: (url: string) => {
    mockRedirect(url);
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

describe("EVII-04-FRONTEND-01D: Consolidación de Navegación Privada /app (N1-N10)", () => {
  beforeEach(() => {
    routeState.pathname = "/app";
    mockRedirect.mockClear();
  });

  // N1: Exactamente cinco entradas principales
  it("N1: workspaceNavigation contiene exactamente cinco entradas principales", () => {
    expect(workspaceNavigation).toHaveLength(5);

    const { container } = render(<WorkspaceShell navigationItems={workspaceNavigation}><div>Contenido</div></WorkspaceShell>);
    const navItems = container.querySelectorAll("nav[aria-label='Navegación del espacio privado'] ul li");
    expect(navItems).toHaveLength(5);
  });

  // N2: Etiquetas y rutas correctas
  it("N2: las cinco entradas tienen las etiquetas y rutas canónicas aprobadas", () => {
    const expected = [
      { label: "Inicio", href: "/app", id: "workspace-home" },
      { label: "Sala de Deliberación", href: "/app/asistente", id: "workspace-assistant" },
      { label: "Proyectos", href: "/app/proyectos", id: "workspace-projects" },
      { label: "Automatizaciones", href: "/app/automatizaciones", id: "workspace-automation" },
      { label: "Cuenta", href: "/app/cuenta", id: "workspace-account" },
    ];

    expect(workspaceNavigation.map((item) => ({ label: item.label, href: item.href, id: item.id }))).toEqual(expected);
  });

  // N3: Sala de Deliberación conserva /app/asistente
  it("N3: Sala de Deliberación conserva la ruta /app/asistente y mantiene visibilidad visible", () => {
    const assistant = workspaceNavigation.find((i) => i.id === "workspace-assistant");
    expect(assistant).toBeDefined();
    expect(assistant?.label).toBe("Sala de Deliberación");
    expect(assistant?.href).toBe("/app/asistente");
    expect(assistant?.accessLevel).toBe("authenticated");
    expect(assistant?.visibility).toBe("visible");
    expect(assistant?.icon).toBe("assistant");
    expect(assistant?.activeMatch).toBe("prefix");
  });

  // N4: Proyectos conserva /app/proyectos
  it("N4: Proyectos conserva la ruta /app/proyectos y mantiene visibilidad visible", () => {
    const projects = workspaceNavigation.find((i) => i.id === "workspace-projects");
    expect(projects).toBeDefined();
    expect(projects?.label).toBe("Proyectos");
    expect(projects?.href).toBe("/app/proyectos");
    expect(projects?.accessLevel).toBe("authenticated");
    expect(projects?.visibility).toBe("visible");
    expect(projects?.icon).toBe("projects");
    expect(projects?.activeMatch).toBe("prefix");
  });

  // N5: Rutas secundarias no eliminadas
  it("N5: las rutas secundarias conservan su código, componentes y redirecciones seguras", () => {
    // 1. Herramientas
    const { container: toolsContainer } = render(<WorkspaceToolsPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Herramientas" })).toBeInTheDocument();
    expect(toolsContainer.textContent).toContain("Espacio reservado para futuras herramientas");

    // 2. Jurisprudencia
    const { container: jurContainer } = render(<WorkspaceJurisprudencePage />);
    expect(jurContainer.textContent).toContain("Jurisprudencia asistida");

    // 3. Documentos
    const { container: docsContainer } = render(<WorkspaceDocumentsPage />);
    expect(docsContainer.textContent).toContain("Documentos");

    // 4. Biblioteca
    const { container: bibContainer } = render(<WorkspaceLibraryPage />);
    expect(bibContainer.textContent).toContain("Biblioteca");

    // 5. Productos redirige a /app/herramientas
    mockRedirect.mockClear();
    expect(() => WorkspaceProductsPage()).toThrow("NEXT_REDIRECT:/app/herramientas");
    expect(mockRedirect).toHaveBeenCalledWith("/app/herramientas");

    // 6. Servicios redirige a catálogo público /servicios
    mockRedirect.mockClear();
    expect(() => WorkspaceServicesPage()).toThrow("NEXT_REDIRECT:/servicios");
    expect(mockRedirect).toHaveBeenCalledWith("/servicios");

    // 7. secondaryRoutes contiene las rutas reservadas secundarias
    expect(workspaceSecondaryRoutes.some((i) => i.id === "workspace-tools" && i.href === "/app/herramientas")).toBe(true);
    expect(workspaceSecondaryRoutes.some((i) => i.id === "workspace-jurisprudence" && i.href === "/app/jurisprudencia")).toBe(true);
    expect(workspaceSecondaryRoutes.some((i) => i.id === "workspace-documents" && i.href === "/app/documentos")).toBe(true);
    expect(workspaceSecondaryRoutes.some((i) => i.id === "workspace-library" && i.href === "/app/biblioteca")).toBe(true);
  });

  // N6: Navegación activa correctamente identificada
  it("N6: identifica correctamente la ruta activa con aria-current='page' según pathname", () => {
    // 1. Pathname = /app
    routeState.pathname = "/app";
    const { rerender } = render(<WorkspaceNavigation items={workspaceNavigation} />);
    const homeLink = screen.getByRole("link", { name: /^Inicio/i });
    const assistantLink = screen.getByRole("link", { name: /^Sala de Deliberación/i });
    expect(homeLink).toHaveAttribute("aria-current", "page");
    expect(assistantLink).not.toHaveAttribute("aria-current");

    // 2. Pathname = /app/asistente
    routeState.pathname = "/app/asistente";
    rerender(<WorkspaceNavigation items={workspaceNavigation} />);
    expect(homeLink).not.toHaveAttribute("aria-current");
    expect(assistantLink).toHaveAttribute("aria-current", "page");

    // 3. Subpath de asistente: /app/asistente/conversacion/c-123 (activeMatch prefix)
    routeState.pathname = "/app/asistente/conversacion/c-123";
    rerender(<WorkspaceNavigation items={workspaceNavigation} />);
    expect(assistantLink).toHaveAttribute("aria-current", "page");

    // 4. Pathname = /app/proyectos
    routeState.pathname = "/app/proyectos";
    rerender(<WorkspaceNavigation items={workspaceNavigation} />);
    const projectsLink = screen.getByRole("link", { name: /^Proyectos/i });
    expect(projectsLink).toHaveAttribute("aria-current", "page");
    expect(assistantLink).not.toHaveAttribute("aria-current");

    // 5. Pathname = /app/automatizaciones
    routeState.pathname = "/app/automatizaciones";
    rerender(<WorkspaceNavigation items={workspaceNavigation} />);
    const automationLink = screen.getByRole("link", { name: /Automatizaciones/i });
    expect(automationLink).toHaveAttribute("aria-current", "page");

    // 6. Pathname = /app/cuenta
    routeState.pathname = "/app/cuenta";
    rerender(<WorkspaceNavigation items={workspaceNavigation} />);
    const accountLink = screen.getByRole("link", { name: /Cuenta/i });
    expect(accountLink).toHaveAttribute("aria-current", "page");
  });

  // N7: Estados reserved preservados
  it("N7: preserva el estado reserved con insignia 'Próximamente' en Automatizaciones y Cuenta", () => {
    render(<WorkspaceNavigation items={workspaceNavigation} />);

    // Automatizaciones y Cuenta son reserved
    const automationLink = screen.getByRole("link", { name: /Automatizaciones/i });
    const accountLink = screen.getByRole("link", { name: /Cuenta/i });
    expect(automationLink.querySelector("small")?.textContent).toBe("Próximamente");
    expect(accountLink.querySelector("small")?.textContent).toBe("Próximamente");

    // Inicio, Sala de Deliberación y Proyectos son visible (sin insignia)
    const homeLink = screen.getByRole("link", { name: /^Inicio/i });
    const assistantLink = screen.getByRole("link", { name: /^Sala de Deliberación/i });
    const projectsLink = screen.getByRole("link", { name: /^Proyectos/i });
    expect(homeLink.querySelector("small")).toBeNull();
    expect(assistantLink.querySelector("small")).toBeNull();
    expect(projectsLink.querySelector("small")).toBeNull();
  });

  // N8: Menú responsive sin regresión
  it("N8: la estructura del WorkspaceShell mantiene clases, accesibilidad semántica y soporte responsive", () => {
    const { container } = render(
      <WorkspaceShell navigationItems={workspaceNavigation}>
        <p>Área principal</p>
      </WorkspaceShell>
    );

    // Semántica HTML
    expect(screen.getByRole("banner")).toBeInTheDocument(); // <header>
    expect(screen.getByRole("navigation", { name: "Navegación del espacio privado" })).toBeInTheDocument(); // <nav>
    expect(screen.getByText("Área principal")).toBeInTheDocument();

    // Contenedor de shell con clase CSS modular
    const shellDiv = container.firstChild as HTMLElement;
    expect(shellDiv.className).toMatch(/shell/i);
  });

  // N9: Protección de /app intacta
  it("N9: la metadata del layout /app mantiene protección noarchive y noindex para bots", () => {
    expect(appLayoutMetadata?.robots).toEqual({
      index: false,
      follow: false,
      noarchive: true,
    });
  });

  // N10: Navegación pública y admin sin modificaciones funcionales
  it("N10: las navegaciones pública, de autenticación y de backoffice admin no sufren alteraciones", () => {
    // 1. publicNavigation intacta
    expect(publicNavigation.length).toBeGreaterThanOrEqual(7);
    expect(publicNavigation.some((i) => i.id === "home" && i.href === "/")).toBe(true);
    expect(publicNavigation.some((i) => i.id === "services" && i.href === "/servicios")).toBe(true);
    expect(publicNavigation.some((i) => i.id === "about" && i.href === "/nosotros")).toBe(true);
    expect(publicNavigation.some((i) => i.id === "professional-consultation" && i.href === "/consulta-profesional")).toBe(true);
    expect(publicNavigation.some((i) => i.id === "jurisprudence" && i.href === "/jurisprudencia")).toBe(true);
    expect(publicNavigation.some((i) => i.id === "tools" && i.href === "/asistente")).toBe(true);
    expect(publicNavigation.some((i) => i.id === "contact" && i.href === "/contacto")).toBe(true);

    // 2. authNavigation intacta
    expect(authNavigation).toHaveLength(1);
    expect(authNavigation[0]?.href).toBe("/");

    // 3. adminNavigation intacta con requerimiento de capability
    expect(adminNavigation.some((i) => i.id === "admin-complaints" && i.href === "/admin/reclamos" && i.requiredCapability === "complaints:read")).toBe(true);
  });
});
