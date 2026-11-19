import { describe, it, expect, vi } from "vitest";
import React from "react";
import { render, screen } from "@testing-library/react";
import { JurisprudencePublicPage } from "@/components/jurisprudence/jurisprudence-public-page";
import { sanitizeSafeReturnTo, buildLoginRedirect } from "@/lib/auth/return-to";

vi.mock("server-only", () => ({}));

describe("Public Actions Honesty & Navigation Contracts", () => {
  it("renders honest and accessible intelligent actions", () => {
    render(<JurisprudencePublicPage />);

    // 1. ANALIZAR UNA SENTENCIA: points to #buscar and explains selection requirement
    const analyzeLink = screen.getByRole("link", {
      name: /Analizar una sentencia/i,
    });
    expect(analyzeLink).toHaveAttribute("href", "#buscar");
    expect(analyzeLink).toHaveTextContent(
      /Selecciona primero una resolución del catálogo para iniciar su análisis asistido/i,
    );

    // 2. COMPARAR RESOLUCIONES: disabled semantics, not a link, with Próximamente badge
    const compareCard = screen.getByText(/^Comparar resoluciones$/i).closest("[aria-disabled='true']");
    expect(compareCard).toBeInTheDocument();
    expect(compareCard).toHaveAttribute("aria-disabled", "true");
    expect(compareCard?.tagName.toLowerCase()).not.toBe("a");
    expect(compareCard).toHaveTextContent(/Próximamente/i);

    // 3. PREGUNTAR AL ASISTENTE: links to /iniciar-sesion?returnTo=%2Fapp%2Fasistente
    const assistantLink = screen.getByRole("link", {
      name: /Preguntar al Asistente/i,
    });
    expect(assistantLink).toHaveAttribute(
      "href",
      "/iniciar-sesion?returnTo=%2Fapp%2Fasistente",
    );
    expect(assistantLink).toHaveTextContent(
      /Accede a MisharuDeep en tu espacio privado para realizar una consulta independiente/i,
    );

    // 4. EVALUAR APLICABILIDAD: disabled semantics, not a link, with Próximamente badge
    const applicabilityCard = screen.getByText(/^Evaluar aplicabilidad$/i).closest("[aria-disabled='true']");
    expect(applicabilityCard).toBeInTheDocument();
    expect(applicabilityCard).toHaveAttribute("aria-disabled", "true");
    expect(applicabilityCard?.tagName.toLowerCase()).not.toBe("a");
    expect(applicabilityCard).toHaveTextContent(/Próximamente/i);
  });

  it("verifies returnTo sanitization for /app/asistente destination", () => {
    // /app/asistente is a valid workspace route
    expect(sanitizeSafeReturnTo("/app/asistente")).toBe("/app/asistente");

    // Login redirect builder builds valid target
    expect(buildLoginRedirect("/app/asistente")).toBe(
      "/iniciar-sesion?returnTo=%2Fapp%2Fasistente",
    );

    // Open redirect attempts fail-closed to /app
    expect(sanitizeSafeReturnTo("https://attacker.com/evil")).toBe("/app");
    expect(sanitizeSafeReturnTo("//attacker.com")).toBe("/app");
    expect(sanitizeSafeReturnTo("/app/../unauthorized")).toBe("/app");
  });
});
