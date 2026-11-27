import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it } from "vitest";
import React from "react";
import { MisharuRenderer } from "../components/workspace/cognitive/misharu-renderer";
import { CognitiveMessageCard } from "../components/workspace/cognitive/cognitive-message-card";
import { isSafeUrl, MAX_SAFE_URL_LENGTH } from "../components/workspace/cognitive/safe-url";
import styles from "../components/workspace/cognitive/cognitive-message.module.css";
import type { WorkspaceAssistantResponseContentDto } from "../lib/workspace/hermes-client-types";

describe("F2-UX-I3-A3-R1: Misharu Faithful Markdown GFM AST Renderer", () => {
  // 1. Plain text
  it("1. renders single-line plain text cleanly in a paragraph", () => {
    render(<MisharuRenderer text="Análisis preliminar de la pretensión indemnizatoria." />);
    expect(
      screen.getByText("Análisis preliminar de la pretensión indemnizatoria.")
    ).toBeInTheDocument();
  });

  // 2. Multiple paragraphs
  it("2. renders multiple distinct paragraphs preserving text separation", () => {
    const markdown = "Primer párrafo dogmático.\n\nSegundo párrafo procesal.\n\nTercer párrafo probatorio.";
    const { container } = render(<MisharuRenderer text={markdown} />);
    const paragraphs = container.querySelectorAll("p");
    expect(paragraphs.length).toBe(3);
    expect(paragraphs[0]).toHaveTextContent("Primer párrafo dogmático.");
    expect(paragraphs[1]).toHaveTextContent("Segundo párrafo procesal.");
    expect(paragraphs[2]).toHaveTextContent("Tercer párrafo probatorio.");
  });

  // 3. Headings of distinct levels
  it("3. maps all six heading levels distinctly without collision with deliberation room header (h1->3, h2->4, h3->5, h4->6, h5->7, h6->8)", () => {
    const markdown = `# Cuestión Jurídica Principal
## Análisis de Fundabilidad
### Subcriterio Jurisprudencial
#### Detalle Casatorio
##### Ponderación Probatoria
###### Conclusión Intermedia`;

    render(<MisharuRenderer text={markdown} />);

    expect(screen.getByRole("heading", { name: "Cuestión Jurídica Principal", level: 3 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Análisis de Fundabilidad", level: 4 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Subcriterio Jurisprudencial", level: 5 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Detalle Casatorio", level: 6 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Ponderación Probatoria", level: 7 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Conclusión Intermedia", level: 8 })).toBeInTheDocument();
  });

  // 4. Nested lists
  it("4. renders complex nested ordered and unordered lists with recursive hierarchy", () => {
    const markdown = `Puntos controvertidos:
- Elemento de imputación
  - Culpa inexcusable
  - Dolo eventual
- Nexo causal
  1. Fractura del nexo
  2. Caso fortuito`;

    const { container } = render(<MisharuRenderer text={markdown} />);
    const uls = container.querySelectorAll("ul");
    const ols = container.querySelectorAll("ol");

    expect(uls.length).toBeGreaterThanOrEqual(1);
    expect(ols.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Culpa inexcusable")).toBeInTheDocument();
    expect(screen.getByText("Dolo eventual")).toBeInTheDocument();
    expect(screen.getByText("Fractura del nexo")).toBeInTheDocument();
    expect(screen.getByText("Caso fortuito")).toBeInTheDocument();
  });

  // 5. GFM Tables
  it("5. renders GFM tables wrapped in a responsive scroll container with accessible region", () => {
    const tableMd = `| Expediente | Materia | Fallo |
| :--- | :--- | :--- |
| Casación 1234-2022 | Civil | Fundado |
| Casación 5678-2021 | Laboral | Infundado |`;

    render(<MisharuRenderer text={tableMd} />);
    const region = screen.getByRole("region", { name: /tabla de datos/i });
    expect(region).toBeInTheDocument();

    const table = screen.getByRole("table");
    expect(table).toBeInTheDocument();

    const headers = screen.getAllByRole("columnheader");
    expect(headers).toHaveLength(3);
    expect(headers[0]).toHaveTextContent("Expediente");
    expect(headers[1]).toHaveTextContent("Materia");
    expect(headers[2]).toHaveTextContent("Fallo");

    const cells = screen.getAllByRole("cell");
    expect(cells).toHaveLength(6);
    expect(cells[0]).toHaveTextContent("Casación 1234-2022");
    expect(cells[2]).toHaveTextContent("Fundado");
  });

  // 6. Table cell alignment
  it("6. preserves table column alignments (left, center, right)", () => {
    const alignedTableMd = `| Concepto | Código | Cuantía |
| :--- | :---: | ---: |
| Daño emergente | DE-01 | S/. 15,000.00 |
| Lucro cesante | LC-02 | S/. 32,500.50 |`;

    render(<MisharuRenderer text={alignedTableMd} />);
    const headers = screen.getAllByRole("columnheader");
    expect(headers[0]).toHaveStyle({ textAlign: "left" });
    expect(headers[1]).toHaveStyle({ textAlign: "center" });
    expect(headers[2]).toHaveStyle({ textAlign: "right" });

    const cells = screen.getAllByRole("cell");
    expect(cells[0]).toHaveStyle({ textAlign: "left" });
    expect(cells[1]).toHaveStyle({ textAlign: "center" });
    expect(cells[2]).toHaveStyle({ textAlign: "right" });
  });

  // 7. GFM Task lists
  it("7. renders GFM task lists with disabled checkboxes", () => {
    const taskMd = `- [x] Notificación de la resolución
- [ ] Presentación de recurso de apelación
- [ ] Pago de tasa judicial`;

    const { container } = render(<MisharuRenderer text={taskMd} />);
    const checkboxes = container.querySelectorAll<HTMLInputElement>("input[type='checkbox']");
    expect(checkboxes).toHaveLength(3);
    const cb0 = checkboxes[0];
    const cb1 = checkboxes[1];
    const cb2 = checkboxes[2];
    expect(cb0).toBeDefined();
    expect(cb1).toBeDefined();
    expect(cb2).toBeDefined();
    if (!cb0 || !cb1 || !cb2) {
      throw new Error("Checkbox elements unexpectedly undefined");
    }
    expect(cb0.checked).toBe(true);
    expect(cb0.disabled).toBe(true);
    expect(cb1.checked).toBe(false);
    expect(cb1.disabled).toBe(true);
    expect(cb2.checked).toBe(false);
  });

  // 8. Blockquotes
  it("8. renders blockquotes with distinct styling and text content", () => {
    const bqMd = `> «El plazo de prescripción extintiva de la acción personal fenece a los diez años conforme al artículo 2001 del Código Civil.»`;
    const { container } = render(<MisharuRenderer text={bqMd} />);
    const blockquote = container.querySelector("blockquote");
    expect(blockquote).toBeInTheDocument();
    expect(blockquote).toHaveTextContent(/artículo 2001 del Código Civil/);
  });

  // 9. Inline code
  it("9. renders inline code elements cleanly", () => {
    const inlineMd = "Verifique la aplicación del artículo `1969` y `1970` del Código Civil peruano.";
    render(<MisharuRenderer text={inlineMd} />);
    const inlineClass = styles.inlineCode ?? "inlineCode";
    expect(screen.getByText("1969")).toHaveClass(inlineClass);
    expect(screen.getByText("1970")).toHaveClass(inlineClass);
  });

  // 10. Fenced code blocks
  it("10. renders multi-line fenced code blocks in pre and code elements", () => {
    const codeBlockMd = `Código normativo estructurado:
\`\`\`sql
SELECT expediente, materia, fecha_resolucion
FROM jurisprudencia_publica
WHERE materia = 'Civil'
ORDER BY fecha_resolucion DESC;
\`\`\``;

    const { container } = render(<MisharuRenderer text={codeBlockMd} />);
    const pre = container.querySelector("pre");
    expect(pre).toBeInTheDocument();
    expect(pre).toHaveTextContent(/SELECT expediente, materia/);

    const code = pre?.querySelector("code");
    expect(code).toBeInTheDocument();
    const codeBlockClass = styles.codeBlockCode ?? "codeBlockCode";
    expect(code).toHaveClass(codeBlockClass);
    expect(code).toHaveClass("language-sql");
  });

  // 11. Safe HTTP & HTTPS links
  it("11. renders safe http and https links with target=_blank and rel=noopener noreferrer", () => {
    const linksMd = "Consulte en [MINJUS SPIJ](https://spij.minjus.gob.pe) o en [Poder Judicial](http://pj.gob.pe/jurisprudencia).";
    render(<MisharuRenderer text={linksMd} />);

    const linkHttps = screen.getByRole("link", { name: "MINJUS SPIJ" });
    expect(linkHttps).toHaveAttribute("href", "https://spij.minjus.gob.pe");
    expect(linkHttps).toHaveAttribute("target", "_blank");
    expect(linkHttps).toHaveAttribute("rel", "noopener noreferrer");

    const linkHttp = screen.getByRole("link", { name: "Poder Judicial" });
    expect(linkHttp).toHaveAttribute("href", "http://pj.gob.pe/jurisprudencia");
    expect(linkHttp).toHaveAttribute("target", "_blank");
    expect(linkHttp).toHaveAttribute("rel", "noopener noreferrer");
  });

  // 12. Rejection of dangerous link schemes
  it("12. neutralizes unsafe schemes (javascript:, data:, file:, protocol-relative) without generating <a> elements", () => {
    const unsafeMd = `Vectores no permitidos:
- [Payload JS](javascript:alert(document.cookie))
- [Data URI](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)
- [Local FS](file:///etc/shadow)
- [Protocol Relative](//malicious-site.com/exploit)`;

    const { container } = render(<MisharuRenderer text={unsafeMd} />);
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(0);

    expect(screen.getByText(/Payload JS/)).toBeInTheDocument();
    expect(screen.getByText(/javascript:alert\(document\.cookie\)/)).toBeInTheDocument();
    expect(screen.getByText(/file:\/\/\/etc\/shadow/)).toBeInTheDocument();
  });

  // 13. Malicious raw HTML escaping
  it("13. escapes raw HTML elements preventing script injection and iframe/image execution", () => {
    const rawHtmlMd = `Texto con inyección:
<script>window.__injected = true;</script>
<iframe src="https://evil.com"></iframe>
<img src="x" onerror="alert(1)" />
<object data="evil.swf"></object>`;

    const { container } = render(<MisharuRenderer text={rawHtmlMd} />);
    expect(container.querySelectorAll("script")).toHaveLength(0);
    expect(container.querySelectorAll("iframe")).toHaveLength(0);
    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(container.querySelectorAll("object")).toHaveLength(0);

    // Escaped raw text appears safely in the DOM without active execution
    expect(screen.getByText(/<script>window\.__injected = true;<\/script>/)).toBeInTheDocument();
  });

  // 14. Citation markers without formal correspondence
  it("14. renders numerical citation markers [1], [2] as textual labels without hallucinating hyperlinks", () => {
    const citationMarkerMd = "Conforme al Décimo Pleno Casatorio Civil [1], la prueba de oficio debe ser ejercitada de manera excepcional [2].";
    const { container } = render(<MisharuRenderer text={citationMarkerMd} />);

    // Must not fabricate links for [1] or [2]
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(0);

    expect(screen.getByText(/Conforme al Décimo Pleno Casatorio Civil \[1\]/)).toBeInTheDocument();
  });

  // 15. Provenance metadata preserved in CognitiveMessageCard
  it("15. preserves provenance metadata and honesty disclaimers in CognitiveMessageCard", () => {
    const response: WorkspaceAssistantResponseContentDto = {
      assistantText: "Orientación con fundamento jurisprudencial.",
      citations: [
        {
          title: "Casación 3456-2020 Lima",
          year: 2020,
          source: "Corte Suprema",
          evidenceMatchStatus: "MATCHED_PUBLIC_RECORD",
          provenance: {
            canonicalSlug: "casacion-3456-2020-lima",
            canonicalPath: "/jurisprudencia/casacion-3456-2020-lima",
            title: "Casación 3456-2020 Lima",
            caseNumber: "03456-2020-0-5001-SU-DC-01",
            resolutionNumber: "Sentencia Casatoria",
            institutionName: "Poder Judicial del Perú",
            issuingBody: "Sala Civil Permanente",
            issuedAt: "2020-11-15",
            publicSourceUrl: "https://buholex.com/jurisprudencia/casacion-3456-2020-lima",
            sourceKind: "jurisprudencia_public_projection",
            recordFoundInPublicProjection: true,
            passageIndependentlyVerified: false,
            legalClaimSupportedByPassage: false,
          },
        },
      ],
      providerModel: { provider: "openai", model: "gpt-4o" },
      usage: { totalTokens: 450 },
    };

    render(<CognitiveMessageCard turnSequence={2} response={response} />);

    expect(screen.getByText("MisharuDeep")).toBeInTheDocument();
    expect(screen.getByText("Orientación con fundamento jurisprudencial.")).toBeInTheDocument();
    expect(screen.getByText(/Referencias citadas por el asistente/)).toBeInTheDocument();
    expect(screen.getByText(/Referencias cotejadas con la base jurisprudencial pública/)).toBeInTheDocument();
    expect(screen.getByText("Registro cotejado en repositorio público")).toBeInTheDocument();
    expect(screen.getByText("Expediente: 03456-2020-0-5001-SU-DC-01")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ver registro en jurisprudencia pública/ })).toHaveAttribute(
      "href",
      "/jurisprudencia/casacion-3456-2020-lima"
    );
  });

  // 16. Unicode and Spanish legal characters
  it("16. faithfully renders special Unicode, legal symbols (§, ¶, «, », ©) and Spanish diacritics", () => {
    const unicodeMd = `Tratamiento dogmático:
- Artículo § 1985° del C.C.: «indemnización por daño emergente y lucro cesante»
- Jurisprudencia vinculante: Casación N° 987-2023, Piura (año: 2023, Sala Constitucional)
- Símbolos: ¶ 4.1. Análisis de causalidad jurídica ⚖️🏛️`;

    render(<MisharuRenderer text={unicodeMd} />);
    expect(screen.getByText(/Artículo § 1985° del C\.C\.: «indemnización por daño emergente/)).toBeInTheDocument();
    expect(screen.getByText(/Casación N° 987-2023, Piura/)).toBeInTheDocument();
    expect(screen.getByText(/¶ 4\.1\. Análisis de causalidad jurídica ⚖️🏛️/)).toBeInTheDocument();
  });

  // 17. Node order preservation
  it("17. strictly preserves the sequential order of diverse AST nodes without artificial grouping", () => {
    const sequenceMd = `### Encabezado Inicial

Primer párrafo explicativo.

| Parámetro | Regla |
| :--- | :--- |
| Plazo | 10 días |

> Cita en bloque doctrinal.

1. Primer paso procesal
2. Segundo paso procesal

\`\`\`text
Bloque final de referencia
\`\`\``;

    const { container } = render(<MisharuRenderer text={sequenceMd} />);
    const root = container.firstElementChild;
    expect(root).not.toBeNull();

    const childTags = Array.from(root?.children ?? []).map((el) => el.tagName.toLowerCase());
    // Expect: h5, p, div(table), blockquote, ol, div(codeBlock)
    expect(childTags[0]).toBe("h5");
    expect(childTags[1]).toBe("p");
    expect(childTags[2]).toBe("div"); // tableWrapper
    expect(childTags[3]).toBe("blockquote");
    expect(childTags[4]).toBe("ol");
    expect(childTags[5]).toBe("div"); // codeBlockWrapper
  });

  // 18. Historical responses compatibility
  it("18. renders historical responses without crash or schema errors", () => {
    const historicalPlain = "Respuesta histórica emitida con formato simple de texto sin markdown avanzado.";
    render(<MisharuRenderer text={historicalPlain} />);
    expect(screen.getByText(historicalPlain)).toBeInTheDocument();
  });

  // 19. Incomplete or malformed markdown syntax
  it("19. gracefully renders incomplete or malformed markdown without throwing runtime errors", () => {
    const malformedMd = `Texto con formato incompleto:
**negrita sin cerrar
*cursiva sin cerrar
| Col1 | Col2 |
| incompleto
> blockquote sin fin
\`codigo sin cerrar
# Titulo sin espacio`;

    expect(() => {
      render(<MisharuRenderer text={malformedMd} />);
    }).not.toThrow();

    expect(screen.getByText(/Texto con formato incompleto:/)).toBeInTheDocument();
  });

  // 20. Large content and deterministic rendering performance
  it("20. renders very large legal documents (> 40 KB) with deterministic performance (< 500ms in test environment)", () => {
    const paragraphs: string[] = [];
    for (let i = 1; i <= 110; i++) {
      paragraphs.push(
        `### Consideración Dogmática N° ${i}\n\n` +
        `En cuanto al fundamento procesal ${i}, el demandante sostiene que el artículo ${1300 + i} ` +
        `del Código Civil ampara la pretensión con **énfasis probatorio** y *ponderación circunstancial*.\n\n` +
        `| Criterio | Puntuación |\n| :--- | ---: |\n| Gravedad ${i} | ${i * 10} pts |\n\n` +
        `> «La debida motivación de las resoluciones judiciales exige coherencia interna en el punto ${i}.»`
      );
    }
    const largeDocument = paragraphs.join("\n\n");
    // Strictly verify document exceeds 40 KB (40 * 1024 = 40,960 characters)
    expect(largeDocument.length).toBeGreaterThan(40960);

    const startTime = performance.now();
    const { container } = render(<MisharuRenderer text={largeDocument} />);
    const elapsedMs = performance.now() - startTime;

    expect(container.querySelectorAll("h5").length).toBe(110);
    expect(container.querySelectorAll("blockquote").length).toBe(110);
    expect(container.querySelectorAll("table").length).toBe(110);
    // Deterministic safety bound for jsdom virtual DOM in varied execution environments
    expect(elapsedMs).toBeLessThan(500);
  });
});

describe("F2-UX-I3-A3-R1-FINAL-QA-C2: isSafeUrl Security Policy Reconciled Verification", () => {
  it("enforces maximum safe URL length constraint (2048 characters)", () => {
    const base = "https://example.com/jurisprudencia?";
    const exactValid = base + "param=".repeat(Math.floor((MAX_SAFE_URL_LENGTH - base.length) / 6));
    const paddedExact = exactValid.padEnd(MAX_SAFE_URL_LENGTH, "x");
    expect(paddedExact.length).toBe(MAX_SAFE_URL_LENGTH);
    expect(isSafeUrl(paddedExact)).toBe(true);

    const exceededLength = paddedExact + "x";
    expect(exceededLength.length).toBe(MAX_SAFE_URL_LENGTH + 1);
    expect(isSafeUrl(exceededLength)).toBe(false);
  });

  it("handles leading and trailing whitespace safely while rejecting internal whitespace", () => {
    // Leading and trailing whitespace is trimmed safely
    expect(isSafeUrl("  https://spij.minjus.gob.pe  ")).toBe(true);
    expect(isSafeUrl("\thttps://pj.gob.pe\n")).toBe(true);

    // Internal whitespace is strictly rejected
    expect(isSafeUrl("https://spij.minjus.gob.pe/consulta con espacios")).toBe(false);
    expect(isSafeUrl("https://spij.minjus.gob.pe\t/tab")).toBe(false);
  });

  it("strictly rejects ASCII control characters and DEL", () => {
    expect(isSafeUrl("https://example.com/\x00malicious")).toBe(false); // NUL
    expect(isSafeUrl("https://example.com/\x07alert")).toBe(false); // BEL
    expect(isSafeUrl("https://example.com/\x1Besc")).toBe(false); // ESC
    expect(isSafeUrl("https://example.com/\x1Funit")).toBe(false); // Unit separator
    expect(isSafeUrl("https://example.com/\x7Fdel")).toBe(false); // DEL
  });

  it("accepts valid HTTP and HTTPS URLs with ports, paths, and queries", () => {
    expect(isSafeUrl("https://spij.minjus.gob.pe")).toBe(true);
    expect(isSafeUrl("http://jurisprudencia.pj.gob.pe:8080/resoluciones?id=123&materia=civil")).toBe(true);
    expect(isSafeUrl("https://buholex.com/jurisprudencia/casacion-1234-2022")).toBe(true);
  });

  it("strictly rejects dangerous and non-web protocols", () => {
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("JAVASCRIPT:alert(1)")).toBe(false);
    expect(isSafeUrl("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
    expect(isSafeUrl("file:///c:/passwords.txt")).toBe(false);
    expect(isSafeUrl("vbscript:MsgBox(1)")).toBe(false);
    expect(isSafeUrl("blob:https://example.com/uuid")).toBe(false);
  });

  it("strictly rejects relative URLs and protocol-relative URLs", () => {
    expect(isSafeUrl("/jurisprudencia/casacion-1234-2022")).toBe(false);
    expect(isSafeUrl("../admin/hermes")).toBe(false);
    expect(isSafeUrl("relative/path/norma")).toBe(false);
    expect(isSafeUrl("//malicious-domain.com/exploit")).toBe(false);
  });

  it("rejects empty, null, and non-string inputs", () => {
    expect(isSafeUrl("")).toBe(false);
    expect(isSafeUrl("   ")).toBe(false);
    expect(isSafeUrl(null)).toBe(false);
    expect(isSafeUrl(undefined)).toBe(false);
  });
});
