import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CommercialHome } from "@/components/home/commercial-home";
import { PublicExplore } from "@/components/explore/public-explore";
import { FutureAccessPage } from "@/components/portal/future-access-page";
import { accessBoundaries } from "@/data/access-boundaries";

describe("zona pública y rutas preparatorias", () => {
  it("ofrece navegación pública completa sin login", () => {
    render(<PublicExplore />);
    for (const destination of ["Jurisprudencia", "Manuales y guías", "Legislación", "Plantillas y productos", "Servicios", "Herramientas públicas", "Artículos", "Institución", "Contacto"]) {
      expect(screen.getByRole("link", { name: new RegExp(destination, "i") })).toBeInTheDocument();
    }
  });

  it("la preparación de login no contiene formulario", () => {
    const { container } = render(<FutureAccessPage eyebrow="ACCESO" title="Acceso futuro" description="Cuenta futura" status="No habilitado" boundaries={accessBoundaries} mode="login" />);
    expect(container.querySelector("form, input[type='password'], input[type='email']")).toBeNull();
    expect(screen.getByRole("link", { name: "VOLVER A INFORMACIÓN PÚBLICA" })).toHaveAttribute("href", "/explorar");
  });

  it("el espacio no simula cuenta, plan, saldo, historial o compras", () => {
    const { container } = render(<FutureAccessPage eyebrow="ESPACIO" title="Espacio inteligente" description="Capacidades futuras" status="Arquitectura en preparación" boundaries={accessBoundaries} mode="space" />);
    expect(container.textContent).not.toMatch(/Bienvenido,|Mi saldo|Plan actual|Historial reciente|Compra realizada/i);
    expect(container.querySelector("form, [download], [href*='compra']")).toBeNull();
  });

  describe("CommercialHome: Dual Portal + Descubrimiento Comercial (B1)", () => {
    it("preserva el portal dual y sus destinos público (/explorar) y privado (/app)", () => {
      render(<CommercialHome />);

      // Título principal único
      expect(screen.getByRole("heading", { level: 1, name: /Bienvenido a tu plataforma jurídica interactiva/i })).toBeInTheDocument();

      // Tarjeta pública enlaza a /explorar
      const publicCard = screen.getByRole("link", { name: /Acceder a tu Información pública/i });
      expect(publicCard).toHaveAttribute("href", "/explorar");

      // Tarjeta privada enlaza a /app
      const privateCard = screen.getByRole("link", { name: /Espacio IA legal/i });
      expect(privateCard).toHaveAttribute("href", "/app");
    });

    it("proporciona accesos directos públicos visibles arriba del pliegue", () => {
      render(<CommercialHome />);

      const directNav = screen.getByRole("navigation", { name: "Accesos directos públicos" });
      expect(directNav).toBeInTheDocument();

      const servicesLink = screen.getByRole("link", { name: "Servicios" });
      expect(servicesLink).toHaveAttribute("href", "/servicios");

      const jurisprudenceLink = screen.getByRole("link", { name: "Jurisprudencia" });
      expect(jurisprudenceLink).toHaveAttribute("href", "/jurisprudencia");

      const consultationLink = screen.getByRole("link", { name: "Consulta profesional" });
      expect(consultationLink).toHaveAttribute("href", "/consulta-profesional");
    });

    it("renderiza cuatro tarjetas de servicios curados con slugs reales y enlace al catálogo completo", () => {
      const { container } = render(<CommercialHome />);

      // Cuatro servicios canónicos aprobados
      expect(screen.getByRole("heading", { level: 3, name: "Asesoría jurídica" })).toBeInTheDocument();
      expect(screen.getByRole("heading", { level: 3, name: "BúhoDoc" })).toBeInTheDocument();
      expect(screen.getByRole("heading", { level: 3, name: "Contrataciones con el Estado" })).toBeInTheDocument();
      expect(screen.getByRole("heading", { level: 3, name: "Ingeniería civil para saneamiento inmobiliario" })).toBeInTheDocument();

      // Slugs canónicos verificados
      expect(container.querySelector('a[href="/servicios/asesoria-juridica"]')).toBeInTheDocument();
      expect(container.querySelector('a[href="/servicios/buhodoc"]')).toBeInTheDocument();
      expect(container.querySelector('a[href="/servicios/servicios-gubernamentales"]')).toBeInTheDocument();
      expect(container.querySelector('a[href="/servicios/ingenieria-civil-saneamiento-inmobiliario"]')).toBeInTheDocument();

      // Enlace secundario al catálogo completo
      const allServicesLink = screen.getByRole("link", { name: "VER TODOS LOS SERVICIOS" });
      expect(allServicesLink).toHaveAttribute("href", "/servicios");
    });

    it("incluye bloque de descubrimiento jurisprudencial con redacción honesta", () => {
      render(<CommercialHome />);

      expect(screen.getByRole("heading", { level: 2, name: "Consulta y Criterios Jurisprudenciales" })).toBeInTheDocument();
      const jurisprudenceCta = screen.getByRole("link", { name: /EXPLORAR JURISPRUDENCIA/i });
      expect(jurisprudenceCta).toHaveAttribute("href", "/jurisprudencia");
    });

    it("incorpora área de conversión directa con WhatsApp configurado y solicitud de evaluación", () => {
      const { container } = render(<CommercialHome />);

      // CTA WhatsApp con número corporativo real
      const whatsappCta = screen.getByRole("link", { name: /CONSULTAR POR WHATSAPP/i });
      expect(whatsappCta.getAttribute("href")).toContain("https://wa.me/51922038147");

      // CTA Evaluación profesional
      const evalCta = screen.getByRole("link", { name: /SOLICITAR EVALUACIÓN/i });
      expect(evalCta).toHaveAttribute("href", "/consulta-profesional");

      // Cero formularios interactivos en la portada
      expect(container.querySelector("form")).toBeNull();
    });
  });
});
