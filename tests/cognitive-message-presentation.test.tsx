import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { SafeRichText, isSafeUrl } from "../components/workspace/cognitive/safe-rich-text";
import { CognitiveMessageCard } from "../components/workspace/cognitive/cognitive-message-card";
import { ConsultationStarters } from "../components/workspace/cognitive/consultation-starters";
import { HermesAssistantInterface } from "../components/workspace/hermes-assistant-interface";
import type { WorkspaceAssistantResponseContentDto } from "../lib/workspace/hermes-client-types";

// Mock next/navigation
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

describe("EVII-04-COGNITIVE-UI-01A: Safe Rich Text Presentation", () => {
  it("renders basic paragraphs, headings, blockquotes, and lists", () => {
    const markdown = `# Título Principal
## Subtítulo Normativo
### Sección Específica

Este es un primer párrafo con **texto en negrita** y *texto en cursiva*.

> "El daño emergente debe ser acreditado con prueba fehaciente."

Criterios a considerar:
- Elemento subjetivo
- Elemento objetivo

Pasos del procedimiento:
1. Presentación de la demanda
2. Contestación de la demanda`;

    render(<SafeRichText text={markdown} />);

    expect(screen.getByRole("heading", { name: "Título Principal", level: 3 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Subtítulo Normativo", level: 4 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sección Específica", level: 5 })).toBeInTheDocument();

    expect(screen.getByText("texto en negrita")).toBeInTheDocument();
    expect(screen.getByText("texto en cursiva")).toBeInTheDocument();

    expect(
      screen.getByText(/"El daño emergente debe ser acreditado con prueba fehaciente."/)
    ).toBeInTheDocument();

    expect(screen.getByText("Elemento subjetivo")).toBeInTheDocument();
    expect(screen.getByText("Elemento objetivo")).toBeInTheDocument();
    expect(screen.getByText("Presentación de la demanda")).toBeInTheDocument();
    expect(screen.getByText("Contestación de la demanda")).toBeInTheDocument();
  });

  it("renders safe http and https links with target=_blank and rel=noopener noreferrer", () => {
    const textWithSafeLink =
      "Consulte la norma en [SPIJ Oficial](https://spij.minjus.gob.pe/spij-ext-web/) o en [Portal PJ](http://jurisprudencia.pj.gob.pe).";

    render(<SafeRichText text={textWithSafeLink} />);

    const linkHttps = screen.getByRole("link", { name: "SPIJ Oficial" });
    expect(linkHttps).toHaveAttribute("href", "https://spij.minjus.gob.pe/spij-ext-web/");
    expect(linkHttps).toHaveAttribute("target", "_blank");
    expect(linkHttps).toHaveAttribute("rel", "noopener noreferrer");

    const linkHttp = screen.getByRole("link", { name: "Portal PJ" });
    expect(linkHttp).toHaveAttribute("href", "http://jurisprudencia.pj.gob.pe");
    expect(linkHttp).toHaveAttribute("target", "_blank");
    expect(linkHttp).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("neutralizes unsafe link protocols by rendering plain text without anchor elements", () => {
    const textWithUnsafeLinks =
      "Intento de ataque: [Script Malicioso](javascript:alert(1)) y [Data URI](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==) y [Archivo Local](file:///etc/passwd).";

    const { container } = render(<SafeRichText text={textWithUnsafeLinks} />);

    // Must NOT contain any <a> tags
    const links = container.querySelectorAll("a");
    expect(links.length).toBe(0);

    // Unsafe text is safely rendered as plain text
    expect(screen.getByText(/Script Malicioso/)).toBeInTheDocument();
    expect(screen.getByText(/javascript:alert\(1\)/)).toBeInTheDocument();
  });

  it("escapes raw HTML tags and prevents script injection", () => {
    const textWithRawHtml =
      "Texto seguro con <script>window.__hacked = true;</script> y <img src=x onerror=alert(1)> dentro del contenido.";

    const { container } = render(<SafeRichText text={textWithRawHtml} />);

    // Script and img tags must not exist in DOM
    expect(container.querySelectorAll("script").length).toBe(0);
    expect(container.querySelectorAll("img").length).toBe(0);

    // Text must be escaped string node
    expect(screen.getByText(/<script>window.__hacked = true;<\/script>/)).toBeInTheDocument();
  });

  it("isSafeUrl validator rejects non-http/https protocols and malformed strings", () => {
    expect(isSafeUrl("https://spij.minjus.gob.pe")).toBe(true);
    expect(isSafeUrl("http://pj.gob.pe/juris")).toBe(true);
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("JAVASCRIPT:alert(1)")).toBe(false);
    expect(isSafeUrl("data:text/html,abc")).toBe(false);
    expect(isSafeUrl("file:///c:/passwords.txt")).toBe(false);
    expect(isSafeUrl("//protocol-relative.com")).toBe(false);
    expect(isSafeUrl("relative/path")).toBe(false);
    expect(isSafeUrl("https://example.com with spaces")).toBe(false);
    expect(isSafeUrl("")).toBe(false);
    expect(isSafeUrl(null)).toBe(false);
    expect(isSafeUrl(undefined)).toBe(false);
  });
});

describe("EVII-04-COGNITIVE-UI-01A: Cognitive Message Presentation & Honesty", () => {
  it("C1 & C8: renders MisharuDeep identity and safe legal orientation response without citation box when citations is empty", () => {
    const response: WorkspaceAssistantResponseContentDto = {
      assistantText: "Orientación jurídica preliminar sobre plazos prescriptorios.",
      providerModel: { provider: "hermes-engine", model: "hermes-pro-v1" },
      citations: [],
    };

    const { container } = render(
      <CognitiveMessageCard
        turnSequence={2}
        response={response}
      />
    );

    expect(screen.getByText("MisharuDeep")).toBeInTheDocument();
    expect(screen.getByText("Orientación Jurídica")).toBeInTheDocument();
    expect(
      screen.getByText("Orientación jurídica preliminar sobre plazos prescriptorios.")
    ).toBeInTheDocument();
    expect(screen.getByText(/Modelo: hermes-engine \/ hermes-pro-v1/)).toBeInTheDocument();

    // C1: Absence of citations produces zero citation box or headers
    expect(screen.queryByText(/Referencias citadas/i)).not.toBeInTheDocument();
    expect(container.querySelector(".citationsBox")).not.toBeInTheDocument();
  });

  it("C2, C6, C7, C9: displays neutral provenance notice for citations, handles safe/unsafe URLs, and rejects fabricated verification labels", () => {
    const response: WorkspaceAssistantResponseContentDto = {
      assistantText: "Análisis con citas recuperadas.",
      citations: [
        {
          title: "Resolución ficticia de prueba UI 1",
          documentNumber: "TEST-EXP-001",
          year: 2024,
          source: "Fuente de prueba sintética",
          url: "https://example.test/jurisprudencia-sintetica-001",
          excerpt: "Texto ficticio de prueba sobre plazos prescriptorios.",
        },
        {
          title: "Resolución ficticia con URL insegura",
          documentNumber: "TEST-EXP-002",
          year: 2024,
          source: "Fuente de prueba sintética",
          url: "javascript:alert('pwned')",
          excerpt: "Texto con esquema javascript inseguro.",
        },
      ],
    };

    render(
      <CognitiveMessageCard
        turnSequence={4}
        response={response}
      />
    );

    // Provenance honesty requirement (C2):
    expect(
      screen.getByText("Referencia citada por el asistente; no cotejada con una fuente primaria.")
    ).toBeInTheDocument();

    // Heading honesty requirement:
    expect(
      screen.getByText("Referencias citadas por el asistente (2)")
    ).toBeInTheDocument();

    // Check safe citation link (C7)
    const safeLink = screen.getByRole("link", { name: /Abrir enlace de referencia/i });
    expect(safeLink).toHaveAttribute("href", "https://example.test/jurisprudencia-sintetica-001");
    expect(safeLink).toHaveAttribute("target", "_blank");
    expect(safeLink).toHaveAttribute("rel", "noopener noreferrer");

    // Unsafe URL must NOT render an anchor (C6)
    const allLinks = screen.getAllByRole("link");
    expect(allLinks.length).toBe(1); // Only the safe link exists
    expect(screen.getByText("Resolución ficticia con URL insegura")).toBeInTheDocument();

    // Must NOT contain fabricated verification badges (C9)
    expect(screen.queryByText("VERIFIED")).not.toBeInTheDocument();
    expect(screen.queryByText("OFFICIAL SOURCE VERIFIED")).not.toBeInTheDocument();
    expect(screen.queryByText("GROUNDING PASSED")).not.toBeInTheDocument();
  });

  it("C3: preserves exact chronological and array ordering of multiple synthetic citations", () => {
    const response: WorkspaceAssistantResponseContentDto = {
      assistantText: "Respuesta con múltiples referencias sintéticas ordenadas.",
      citations: [
        {
          title: "Resolución ficticia de prueba UI — Primera",
          documentNumber: "TEST-ORD-001",
          year: 2021,
          source: "Fuente Sintética A",
        },
        {
          title: "Resolución ficticia de prueba UI — Segunda",
          documentNumber: "TEST-ORD-002",
          year: 2022,
          source: "Fuente Sintética B",
        },
        {
          title: "Resolución ficticia de prueba UI — Tercera",
          documentNumber: "TEST-ORD-003",
          year: 2023,
          source: "Fuente Sintética C",
        },
      ],
    };

    render(
      <CognitiveMessageCard
        turnSequence={2}
        response={response}
      />
    );

    const titles = screen.getAllByText(/Resolución ficticia de prueba UI —/i);
    expect(titles).toHaveLength(3);
    expect(titles[0]).toHaveTextContent("Resolución ficticia de prueba UI — Primera");
    expect(titles[1]).toHaveTextContent("Resolución ficticia de prueba UI — Segunda");
    expect(titles[2]).toHaveTextContent("Resolución ficticia de prueba UI — Tercera");
  });

  it("C4: incomplete synthetic citation data does not fabricate missing fields or labels", () => {
    const response: WorkspaceAssistantResponseContentDto = {
      assistantText: "Respuesta con cita mínima.",
      citations: [
        {
          title: "Resolución ficticia de prueba UI — Datos Mínimos",
        },
      ],
    };

    const { container } = render(
      <CognitiveMessageCard
        turnSequence={2}
        response={response}
      />
    );

    expect(screen.getByText("Resolución ficticia de prueba UI — Datos Mínimos")).toBeInTheDocument();

    // Verify absence of fabricated or undefined labels
    expect(screen.queryByText(/Doc:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Año:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Fuente:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/undefined/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/null/i)).not.toBeInTheDocument();

    // Neither blockquote nor links are rendered
    expect(container.querySelectorAll("blockquote").length).toBe(0);
    expect(container.querySelectorAll("a").length).toBe(0);
  });

  it("C5: handles extensive synthetic excerpts and long titles safely without breaking presentation", () => {
    const longTitle = "Resolución ficticia de prueba UI con título deliberadamente extenso que contiene múltiples cláusulas y descriptores para verificar la capacidad de ajuste visual sin desbordamiento";
    const longExcerpt = "Este es un extracto simulado extenso que supera deliberadamente los quinientos caracteres para auditar que el contenedor blockquote mantenga su estructura tipográfica, sangría izquierda distintiva, bordes visuales y legibilidad en pantallas reducidas sin desbordar el flujo flex de la tarjeta cognitiva ni truncar indebidamente caracteres tipográficos legales indispensables para el análisis jurídico preliminar emitido por el modelo en modo de desarrollo controlado y reproducible.".repeat(3);

    const response: WorkspaceAssistantResponseContentDto = {
      assistantText: "Orientación con extracto extenso.",
      citations: [
        {
          title: longTitle,
          documentNumber: "TEST-LONG-001",
          year: 2024,
          source: "Fuente de Prueba Extendida",
          excerpt: longExcerpt,
          url: "https://example.test/long-excerpt",
        },
      ],
    };

    const { container } = render(
      <CognitiveMessageCard
        turnSequence={6}
        response={response}
      />
    );

    expect(screen.getByText(longTitle)).toBeInTheDocument();
    const excerptEl = container.querySelector("blockquote");
    expect(excerptEl).toBeInTheDocument();
    expect(excerptEl?.textContent).toContain("Este es un extracto simulado extenso");

    // Link is safe
    const link = screen.getByRole("link", { name: /Abrir enlace de referencia/i });
    expect(link).toHaveAttribute("href", "https://example.test/long-excerpt");
  });

  it("C6: rejects data: and file: URLs alongside javascript: schemes", () => {
    const response: WorkspaceAssistantResponseContentDto = {
      assistantText: "Respuesta con URLs maliciosas variadas.",
      citations: [
        {
          title: "Resolución ficticia con Data URL",
          url: "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
        },
        {
          title: "Resolución ficticia con File URL",
          url: "file:///etc/passwd",
        },
      ],
    };

    const { container } = render(
      <CognitiveMessageCard
        turnSequence={2}
        response={response}
      />
    );

    expect(screen.getByText("Resolución ficticia con Data URL")).toBeInTheDocument();
    expect(screen.getByText("Resolución ficticia con File URL")).toBeInTheDocument();

    // None should render an anchor tag
    expect(container.querySelectorAll("a").length).toBe(0);
  });

  it("displays visible development simulation label when technicalMetadata.simulated is true", () => {
    const response: WorkspaceAssistantResponseContentDto = {
      assistantText: "Respuesta en entorno simulado.",
      technicalMetadata: {
        simulated: true,
        simulationLatencyMs: 120,
      },
      citations: [],
    };

    render(
      <CognitiveMessageCard
        turnSequence={2}
        response={response}
      />
    );

    const simLabel = screen.getByTestId("simulator-label");
    expect(simLabel).toBeInTheDocument();
    expect(
      screen.getByText(/Simulación de desarrollo \(Modo simulado\)/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Esta respuesta fue generada en un entorno de simulación/i)
    ).toBeInTheDocument();
  });

  it("does not show simulation label when technicalMetadata.simulated is false or omitted", () => {
    const responseWithoutSim: WorkspaceAssistantResponseContentDto = {
      assistantText: "Respuesta operativa estándar.",
      technicalMetadata: {
        latencyMs: 350,
      },
      citations: [],
    };

    const { rerender } = render(
      <CognitiveMessageCard
        turnSequence={2}
        response={responseWithoutSim}
      />
    );

    expect(screen.queryByTestId("simulator-label")).not.toBeInTheDocument();

    // Rerender with completely undefined technicalMetadata
    rerender(
      <CognitiveMessageCard
        turnSequence={2}
        response={{
          assistantText: "Otra respuesta.",
          citations: [],
        }}
      />
    );

    expect(screen.queryByTestId("simulator-label")).not.toBeInTheDocument();
  });
});

describe("EVII-04-COGNITIVE-UI-01A: Consultation Starters", () => {
  it("renders distinct starters for general scope and project scope", () => {
    const onSelect = vi.fn();

    const { rerender } = render(
      <ConsultationStarters scopeKind="general" onSelectStarter={onSelect} />
    );

    expect(screen.getByText(/Consultas sugeridas \(Ámbito General\)/i)).toBeInTheDocument();
    expect(screen.getByText("Despido Arbitrario e Indemnización")).toBeInTheDocument();
    expect(screen.getByText("Recurso de Casación Civil")).toBeInTheDocument();
    expect(screen.getByText("Prescripción Extintiva Penal")).toBeInTheDocument();

    // Switch to project scope
    rerender(<ConsultationStarters scopeKind="project" onSelectStarter={onSelect} />);

    expect(screen.getByText(/Consultas sugeridas \(Ámbito Proyecto\)/i)).toBeInTheDocument();
    expect(screen.getByText("Síntesis del Expediente")).toBeInTheDocument();
    expect(screen.getByText("Vicios Procesales y Nulidad")).toBeInTheDocument();
    expect(screen.getByText("Precedentes Aplicables")).toBeInTheDocument();
  });

  it("clicking starter invokes onSelectStarter with the prompt without submitting", () => {
    const onSelect = vi.fn();

    render(<ConsultationStarters scopeKind="general" onSelectStarter={onSelect} />);

    const starterBtn = screen.getByRole("button", {
      name: /Usar sugerencia: Despido Arbitrario e Indemnización/i,
    });
    fireEvent.click(starterBtn);

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(
      expect.stringContaining("indemnización por despido arbitrario")
    );
  });
});

describe("EVII-04-COGNITIVE-UI-01A: Assistant Interface Integration with Starters & Cognitive Cards", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-empty");
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("renders consultation starters in an empty conversation, populates composer and does NOT dispatch fetch", async () => {
    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      void init;
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-1",
                  name: "Proyecto Expedientes",
                  description: "Casación civil",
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
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-empty",
                  projectId: "p-1",
                  scopeKind: "project",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-empty/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled URL: ${urlStr}`));
    });

    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    // Wait for empty conversation prompt to load
    await waitFor(() => {
      expect(screen.getByText("Conversación iniciada")).toBeInTheDocument();
      expect(
        screen.getByText(/Consultas sugeridas \(Ámbito Proyecto\)/i)
      ).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(
      /Plantee su consulta jurídica o análisis jurisprudencial/i
    );
    expect(textarea).toHaveValue("");

    // Click starter button
    const starterBtn = screen.getByRole("button", {
      name: /Usar sugerencia: Síntesis del Expediente/i,
    });
    fireEvent.click(starterBtn);

    // Textarea must be populated
    expect(textarea).toHaveValue(
      "Analizar los antecedentes procesales y sintetizar los principales puntos controvertidos y pretensiones de las partes en este expediente."
    );

    // CRITICAL: Must NOT make any POST dispatch calls or consume quota
    const postCalls = mockFetch.mock.calls.filter((call) => {
      const init = call[1];
      return init?.method === "POST";
    });
    expect(postCalls.length).toBe(0);
  });

  it("starter replacing a different draft updates draft and does not submit (Case 2 & 5)", async () => {
    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      void init;
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-1",
                  name: "Proyecto Expedientes",
                  description: "Casación civil",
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
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-empty",
                  projectId: "p-1",
                  scopeKind: "project",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-empty/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled URL: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("Conversación iniciada")).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(
      /Plantee su consulta jurídica o análisis jurisprudencial/i
    );

    // User types an initial custom draft
    fireEvent.change(textarea, { target: { value: "Borrador preliminar escrito a mano" } });
    expect(textarea).toHaveValue("Borrador preliminar escrito a mano");

    // User then decides to select a starter instead
    const starterBtn = screen.getByRole("button", {
      name: /Usar sugerencia: Vicios Procesales y Nulidad/i,
    });
    fireEvent.click(starterBtn);

    // Draft is replaced by the starter prompt
    expect(textarea).toHaveValue(
      "Identificar posibles vicios procesales, causales de nulidad o vulneraciones a la debida motivación en las resoluciones del caso."
    );

    // No POST dispatch
    const postCalls = mockFetch.mock.calls.filter((call) => call[1]?.method === "POST");
    expect(postCalls.length).toBe(0);
  });

  it("handles starter and manual retry idempotency key continuity and rotation (Cases 3, 4, 6, 7)", async () => {
    const capturedKeys: string[] = [];
    let shouldFailWith504 = true;

    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-1",
                  name: "Proyecto Expedientes",
                  description: "Casación civil",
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
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-empty",
                  projectId: "p-1",
                  scopeKind: "project",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as {
          messageText: string;
          idempotencyKey: string;
        };
        capturedKeys.push(body.idempotencyKey);

        if (shouldFailWith504) {
          return Promise.resolve(
            createJsonResponse(
              {
                ok: false,
                error: {
                  code: "provider_outcome_unknown",
                  message: "El proveedor demoró en responder. Verifique su historial antes de reenviar.",
                },
              },
              504
            )
          );
        }

        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              userMessageId: "u-1",
              userTurnSequence: 1,
              assistantMessageId: "a-1",
              assistantTurnSequence: 2,
              completedAt: "2026-10-30T10:05:00Z",
              isReplay: false,
              response: {
                assistantText: "Respuesta al reintento.",
                citations: [],
              },
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-empty/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled URL: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("Conversación iniciada")).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(
      /Plantee su consulta jurídica o análisis jurisprudencial/i
    );
    const sendBtn = screen.getByRole("button", { name: /Enviar consulta/i });

    // Step 1: Initial dispatch with message M1
    fireEvent.change(textarea, { target: { value: "Consulta con timeout inicial" } });
    fireEvent.click(sendBtn);

    // Wait for 504 error banner to appear
    await waitFor(() => {
      expect(screen.getByText(/Resultado Incierto/i)).toBeInTheDocument();
    });

    expect(capturedKeys.length).toBe(1);
    const key1 = capturedKeys[0];

    // Case 6: Exact-text manual retry preserves key1
    fireEvent.click(sendBtn);
    await waitFor(() => {
      expect(capturedKeys.length).toBe(2);
    });
    expect(capturedKeys[1]).toBe(key1); // Idempotency key continuity preserved!

    // Case 7: Modifying text manually generates fresh key
    fireEvent.change(textarea, { target: { value: "Consulta modificada con diferente lógica" } });
    // Error banner should be cleared
    expect(screen.queryByText(/Resultado Incierto/i)).not.toBeInTheDocument();

    fireEvent.click(sendBtn);
    await waitFor(() => {
      expect(capturedKeys.length).toBe(3);
    });
    const key3 = capturedKeys[2];
    expect(key3).not.toBe(key1); // Rotated!

    // Now key3 also failed with 504
    await waitFor(() => {
      expect(screen.getByText(/Resultado Incierto/i)).toBeInTheDocument();
    });

    // Case 4: Selecting a starter different from pending retry text rotates key and clears error
    const starterBtn = screen.getByRole("button", {
      name: /Usar sugerencia: Precedentes Aplicables/i,
    });
    fireEvent.click(starterBtn);

    // Error banner must be cleared immediately upon selecting a different starter
    expect(screen.queryByText(/Resultado Incierto/i)).not.toBeInTheDocument();

    shouldFailWith504 = false;
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(capturedKeys.length).toBe(4);
    });
    const key4 = capturedKeys[3];
    expect(key4).not.toBe(key3);
    expect(key4).not.toBe(key1);
    expect(screen.getByText("Respuesta al reintento.")).toBeInTheDocument();
  });

  it("context isolation between general and project scopes (Case 8)", async () => {
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-1",
                  name: "Proyecto Aislamiento",
                  description: "Pruebas",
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
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-empty",
                  projectId: "p-1",
                  scopeKind: "project",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations?scopeKind=general")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-gen-empty",
                  projectId: null,
                  scopeKind: "general",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-empty/messages") ||
          urlStr.startsWith("/api/workspace/conversations/c-gen-empty/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled URL: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText(/Consultas sugeridas \(Ámbito Proyecto\)/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(
      /Plantee su consulta jurídica o análisis jurisprudencial/i
    );

    // Populate draft in project scope via starter
    const starterBtn = screen.getByRole("button", {
      name: /Usar sugerencia: Síntesis del Expediente/i,
    });
    fireEvent.click(starterBtn);
    expect(textarea).toHaveValue(
      "Analizar los antecedentes procesales y sintetizar los principales puntos controvertidos y pretensiones de las partes en este expediente."
    );

    // Switch scope to "General"
    const generalTab = screen.getByRole("tab", { name: "General" });
    fireEvent.click(generalTab);

    // Confirm discarding draft in the protection dialog to execute scope change
    const discardBtn = screen.getByRole("button", { name: /Descartar y cambiar/i });
    fireEvent.click(discardBtn);

    // Draft must be immediately cleared to prevent cross-scope leakage
    expect(textarea).toHaveValue("");

    // General starters must be shown
    await waitFor(() => {
      expect(screen.getByText(/Consultas sugeridas \(Ámbito General\)/i)).toBeInTheDocument();
      expect(screen.getByText("Despido Arbitrario e Indemnización")).toBeInTheDocument();
    });
  });

  it("stale asynchronous response from previous conversation does not overwrite active conversation (Case 9)", async () => {
    let resolveDelayedMsg: (value: Response) => void;
    const delayedMsgPromise = new Promise<Response>((resolve) => {
      resolveDelayedMsg = resolve;
    });

    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-1",
                  name: "Proyecto Stale",
                  description: "Test",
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
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-empty",
                  projectId: "p-1",
                  scopeKind: "project",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
                {
                  id: "c-active",
                  projectId: "p-1",
                  scopeKind: "project",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-empty/messages")) {
        return delayedMsgPromise;
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-active/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "m-active",
                  turnSequence: 1,
                  messageRole: "user",
                  content: "Mensaje legítimo en conversación B",
                  createdAt: "2026-10-30T10:00:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled URL: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    // Switch to second conversation while c-empty load is still pending
    await waitFor(() => {
      expect(screen.getByText(/c-active/i)).toBeInTheDocument();
    });

    const convBBtn = screen.getByRole("button", { name: /Proyecto c-active/i });
    fireEvent.click(convBBtn);

    await waitFor(() => {
      expect(screen.getByText("Mensaje legítimo en conversación B")).toBeInTheDocument();
    });

    // Now resolve the delayed load for c-empty
    resolveDelayedMsg!(
      createJsonResponse({
        ok: true,
        data: {
          items: [
            {
              id: "m-stale",
              turnSequence: 1,
              messageRole: "assistant",
              content: "Mensaje tardío no debe aparecer aquí",
              response: { assistantText: "Mensaje tardío no debe aparecer aquí", citations: [] },
              createdAt: "2026-10-30T10:00:00Z",
            },
          ],
          nextCursor: null,
          hasMore: false,
        },
      })
    );

    // Wait and ensure stale message never appeared in active conversation
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Mensaje tardío no debe aparecer aquí")).not.toBeInTheDocument();
    expect(screen.getByText("Mensaje legítimo en conversación B")).toBeInTheDocument();
  });

  it("re-selecting the same starter after 504 preserves exact idempotency key without generating a second operation (EVII-04-COGNITIVE-UI-01A-R2)", async () => {
    const capturedKeys: string[] = [];
    let shouldFailWith504 = true;

    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-1",
                  name: "Proyecto Idempotencia R2",
                  description: "Test Gate",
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
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-empty",
                  projectId: "p-1",
                  scopeKind: "project",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as {
          messageText: string;
          idempotencyKey: string;
        };
        capturedKeys.push(body.idempotencyKey);

        if (shouldFailWith504) {
          return Promise.resolve(
            createJsonResponse(
              {
                ok: false,
                error: {
                  code: "provider_outcome_unknown",
                  message: "El proveedor demoró en responder. Verifique su historial antes de reenviar.",
                },
              },
              504
            )
          );
        }

        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              userMessageId: "u-1",
              userTurnSequence: 1,
              assistantMessageId: "a-1",
              assistantTurnSequence: 2,
              completedAt: "2026-10-30T10:05:00Z",
              isReplay: false,
              response: {
                assistantText: "Respuesta al reintento de la misma sugerencia.",
                citations: [],
              },
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-empty/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: { items: [], nextCursor: null, hasMore: false },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled URL: ${urlStr}`));
    });

    global.fetch = mockFetch;
    render(<HermesAssistantInterface />);

    // 1. Create / load empty conversation
    await waitFor(() => {
      expect(screen.getByText("Conversación iniciada")).toBeInTheDocument();
      expect(screen.getByText(/Consultas sugeridas \(Ámbito Proyecto\)/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(
      /Plantee su consulta jurídica o análisis jurisprudencial/i
    );
    const sendBtn = screen.getByRole("button", { name: /Enviar consulta/i });

    // 2. Select a consultation starter
    const starterBtn = screen.getByRole("button", {
      name: /Usar sugerencia: Síntesis del Expediente/i,
    });
    fireEvent.click(starterBtn);

    const expectedPrompt =
      "Analizar los antecedentes procesales y sintetizar los principales puntos controvertidos y pretensiones de las partes en este expediente.";
    expect(textarea).toHaveValue(expectedPrompt);

    // Assert 9 (initial): no automatic POST occurred on starter selection
    expect(capturedKeys.length).toBe(0);

    // 3. Submit its exact prompt
    fireEvent.click(sendBtn);

    // 4. Simulate HTTP 504 provider_outcome_unknown
    await waitFor(() => {
      expect(screen.getByText(/Resultado Incierto/i)).toBeInTheDocument();
    });

    // 5. Capture the original Idempotency-Key
    expect(capturedKeys.length).toBe(1);
    const originalKey = capturedKeys[0];
    if (!originalKey) {
      throw new Error("Expected originalKey to be captured");
    }
    expect(typeof originalKey).toBe("string");
    expect(originalKey.length).toBeGreaterThan(0);

    // 6. Select the SAME consultation starter again, without changing the logical message
    fireEvent.click(starterBtn);

    // 9. Assert that no automatic POST occurs merely because the starter was clicked
    expect(capturedKeys.length).toBe(1);
    expect(textarea).toHaveValue(expectedPrompt);

    // 7. Submit the unchanged prompt
    shouldFailWith504 = false;
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(capturedKeys.length).toBe(2);
    });

    // 8. Assert that the second dispatch uses exactly the original Idempotency-Key
    expect(capturedKeys[1]).toBe(originalKey);

    // 10. Assert that no second logical operation is generated through key rotation
    expect(capturedKeys).toEqual([originalKey, originalKey]);
  });

  it("C10: user messages never acquire assistant cognitive or citation evidence components", async () => {
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-1",
                  name: "Proyecto C10",
                  description: "Test",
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
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-user-test",
                  projectId: "p-1",
                  scopeKind: "project",
                  lastTurnSequence: 2,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-user-test/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "u-1",
                  turnSequence: 1,
                  messageRole: "user",
                  content: "Consulta jurídica planteada por el usuario.",
                  createdAt: "2026-10-30T10:00:00Z",
                },
                {
                  id: "a-1",
                  turnSequence: 2,
                  messageRole: "assistant",
                  content: "Orientación emitida por MisharuDeep.",
                  response: {
                    assistantText: "Orientación emitida por MisharuDeep.",
                    citations: [
                      {
                        title: "Resolución ficticia de prueba UI",
                        documentNumber: "TEST-EXP-001",
                        year: 2024,
                        source: "Fuente de prueba sintética",
                      },
                    ],
                  },
                  createdAt: "2026-10-30T10:01:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled URL: ${urlStr}`));
    });

    global.fetch = mockFetch;
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-user-test");
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("Consulta jurídica planteada por el usuario.")).toBeInTheDocument();
      expect(screen.getByText("Orientación emitida por MisharuDeep.")).toBeInTheDocument();
    });

    // Locate user message row
    const userRow = screen.getByLabelText("Mensaje de Usuario");
    expect(userRow).toBeInTheDocument();

    // Verify user message row contains NO cognitive headers, NO bot icons, NO citations
    expect(within(userRow).queryByText("MisharuDeep")).not.toBeInTheDocument();
    expect(within(userRow).queryByText(/Referencias citadas/i)).not.toBeInTheDocument();
    expect(within(userRow).queryByText(/TEST-EXP-001/)).not.toBeInTheDocument();
    expect(userRow.querySelector("blockquote")).toBeNull();

    // Locate assistant message row
    const assistantRow = screen.getByLabelText("Mensaje de MisharuDeep");
    expect(assistantRow).toBeInTheDocument();
    expect(within(assistantRow).getAllByText("MisharuDeep").length).toBeGreaterThan(0);
    expect(within(assistantRow).getByText(/TEST-EXP-001/)).toBeInTheDocument();
    expect(within(assistantRow).getByText(/Referencias citadas por el asistente/i)).toBeInTheDocument();
  });

  it("C11: switching conversations isolates citations and never leaks evidence between threads", async () => {
    const mockFetch = vi.fn((url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.startsWith("/api/workspace/projects")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "p-1",
                  name: "Proyecto C11",
                  description: "Test Isolation",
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
      }
      if (urlStr.startsWith("/api/workspace/conversations?projectId=p-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "c-conv-1",
                  projectId: "p-1",
                  scopeKind: "project",
                  lastTurnSequence: 2,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
                {
                  id: "c-conv-2",
                  projectId: "p-1",
                  scopeKind: "project",
                  lastTurnSequence: 2,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T10:00:00Z",
                  updatedAt: "2026-10-30T10:05:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-conv-1/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "a-c1",
                  turnSequence: 1,
                  messageRole: "assistant",
                  content: "Respuesta de Conversación 1 con citas específicas.",
                  response: {
                    assistantText: "Respuesta de Conversación 1 con citas específicas.",
                    citations: [
                      {
                        title: "Resolución sintética exclusiva de Hilo 1",
                        documentNumber: "TEST-HILO1-999",
                        year: 2024,
                        source: "Fuente Hilo 1",
                      },
                    ],
                  },
                  createdAt: "2026-10-30T10:01:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      if (urlStr.startsWith("/api/workspace/conversations/c-conv-2/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "a-c2",
                  turnSequence: 1,
                  messageRole: "assistant",
                  content: "Respuesta de Conversación 2 sin ninguna cita.",
                  response: {
                    assistantText: "Respuesta de Conversación 2 sin ninguna cita.",
                    citations: [],
                  },
                  createdAt: "2026-10-30T10:02:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }
      return Promise.reject(new Error(`Unhandled URL: ${urlStr}`));
    });

    global.fetch = mockFetch;
    mockSearchParams = new URLSearchParams("projectId=p-1&conversationId=c-conv-1");
    render(<HermesAssistantInterface />);

    // Wait for conversation 1 with its citation to render
    await waitFor(() => {
      expect(screen.getByText("Respuesta de Conversación 1 con citas específicas.")).toBeInTheDocument();
      expect(screen.getByText("Resolución sintética exclusiva de Hilo 1")).toBeInTheDocument();
      expect(screen.getByText(/TEST-HILO1-999/)).toBeInTheDocument();
    });

    // Switch to conversation 2 (no draft active, direct switch)
    const conv2Btn = screen.getByRole("button", { name: /Proyecto c-conv-2/i });
    fireEvent.click(conv2Btn);

    // Wait for conversation 2 to load
    await waitFor(() => {
      expect(screen.getByText("Respuesta de Conversación 2 sin ninguna cita.")).toBeInTheDocument();
    });

    // Assert that Hilo 1 citation completely vanished and no citations box exists in Hilo 2
    expect(screen.queryByText("Resolución sintética exclusiva de Hilo 1")).not.toBeInTheDocument();
    expect(screen.queryByText(/TEST-HILO1-999/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Referencias citadas/i)).not.toBeInTheDocument();
  });
});
