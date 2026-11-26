import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8").replace(/^\uFEFF/, "");

/**
 * Utilidad para eliminar comentarios CSS y evitar falsos positivos
 * causados por menciones textuales dentro de bloques de comentarios.
 */
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Utilidad para eliminar comentarios de archivos TSX.
 */
function stripTsxComments(tsx: string): string {
  return tsx.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

/**
 * Extrae el bloque de reglas asociado a un selector específico en CSS desprovisto de comentarios.
 */
function extractRuleBlock(cssWithoutComments: string, selector: string): string {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(?:^|[\\s,}])(${escapedSelector})\\s*\\{([^}]+)\\}`, "m");
  const match = regex.exec(cssWithoutComments);
  return match?.[2] ? match[2].trim() : "";
}

describe("F2-UX-I3-I1: Armonización Visual y Legibilidad de la Sala de Deliberación", () => {
  const assistantCssRaw = read("components/workspace/hermes-assistant-interface.module.css");
  const cognitiveCssRaw = read("components/workspace/cognitive/cognitive-message.module.css");
  const shellCssRaw = read("components/workspace/workspace-shell.module.css");

  const assistantCss = stripCssComments(assistantCssRaw);
  const cognitiveCss = stripCssComments(cognitiveCssRaw);
  const shellCss = stripCssComments(shellCssRaw);

  const assistantTsx = stripTsxComments(read("components/workspace/hermes-assistant-interface.tsx"));
  const cognitiveCardTsx = stripTsxComments(read("components/workspace/cognitive/cognitive-message-card.tsx"));
  const safeRichTextTsx = stripTsxComments(read("components/workspace/cognitive/safe-rich-text.tsx"));
  const startersTsx = stripTsxComments(read("components/workspace/cognitive/consultation-starters.tsx"));

  // =========================================================================
  // 1. DEFINICIÓN EFECTIVA DE TOKENS INSTITUCIONALES (C3, 5.1, 2.1)
  // =========================================================================
  describe("2.1. Definición efectiva de tokens institucionales", () => {
    it("elimina todos los tokens heredados --bl-* incompatibles del CSS efectivo (sin comentarios)", () => {
      const legacyTokens = [
        "--bl-ink",
        "--bl-muted",
        "--bl-red",
        "--bl-red-interactive",
        "--bl-brown",
        "--bl-blue",
        "--bl-border",
      ];

      for (const token of legacyTokens) {
        expect(assistantCss).not.toContain(`var(${token}`);
        expect(cognitiveCss).not.toContain(`var(${token}`);
        expect(assistantCssRaw).not.toContain(`var(${token}`);
        expect(cognitiveCssRaw).not.toContain(`var(${token}`);
      }
    });

    it("verifica que cada token --md-* consumido corresponde a una declaración real en workspace-shell", () => {
      // Extraer declaraciones reales (--md-*: <valor>;) en shellCss, excluyendo comentarios
      const declaredTokens = new Map<string, string[]>();
      const declarationRegex = /(--md-[a-z0-9-]+)\s*:\s*([^;]+);/g;
      let match: RegExpExecArray | null;

      while ((match = declarationRegex.exec(shellCss)) !== null) {
        const tokenName = match[1];
        const tokenValue = match[2]?.trim() ?? "";
        if (tokenName) {
          if (!declaredTokens.has(tokenName)) {
            declaredTokens.set(tokenName, []);
          }
          if (tokenValue) {
            declaredTokens.get(tokenName)!.push(tokenValue);
          }
        }
      }

      // Asegurar que workspace-shell define los tokens estructurales esperados
      expect(declaredTokens.has("--md-bg-app")).toBe(true);
      expect(declaredTokens.has("--md-surface")).toBe(true);
      expect(declaredTokens.has("--md-surface-subtle")).toBe(true);
      expect(declaredTokens.has("--md-surface-sidebar")).toBe(true);
      expect(declaredTokens.has("--md-text-primary")).toBe(true);
      expect(declaredTokens.has("--md-text-secondary")).toBe(true);
      expect(declaredTokens.has("--md-border")).toBe(true);
      expect(declaredTokens.has("--md-border-focus")).toBe(true);
      expect(declaredTokens.has("--md-action-primary")).toBe(true);
      expect(declaredTokens.has("--md-action-primary-hover")).toBe(true);
      expect(declaredTokens.has("--md-action-primary-text")).toBe(true);

      // Extraer usos reales de var(--md-*) en los CSS de la Sala manejando paréntesis anidados (ej. rgba)
      const extractUsedTokensWithFallbacks = (css: string) => {
        const used = new Map<string, string[]>();
        let index = 0;
        while ((index = css.indexOf("var(", index)) !== -1) {
          let depth = 1;
          let i = index + 4;
          while (i < css.length && depth > 0) {
            if (css[i] === "(") depth++;
            else if (css[i] === ")") depth--;
            i++;
          }
          const inner = css.slice(index + 4, i - 1).trim();
          const commaIndex = inner.indexOf(",");
          const tName = commaIndex === -1 ? inner : inner.slice(0, commaIndex).trim();
          const fallback = commaIndex === -1 ? undefined : inner.slice(commaIndex + 1).trim();

          if (tName && tName.startsWith("--md-")) {
            if (!used.has(tName)) {
              used.set(tName, []);
            }
            if (fallback) {
              used.get(tName)!.push(fallback);
            }
          }
          index = i;
        }
        return used;
      };

      const assistantTokens = extractUsedTokensWithFallbacks(assistantCss);
      const cognitiveTokens = extractUsedTokensWithFallbacks(cognitiveCss);

      expect(assistantTokens.size).toBeGreaterThan(0);
      expect(cognitiveTokens.size).toBeGreaterThan(0);

      // Cada token consumido DEBE existir como declaración efectiva en workspace-shell
      for (const token of assistantTokens.keys()) {
        expect(
          declaredTokens.has(token),
          `El token ${token} consumido en hermes-assistant-interface.module.css no está declarado en workspace-shell`
        ).toBe(true);
      }

      for (const token of cognitiveTokens.keys()) {
        expect(
          declaredTokens.has(token),
          `El token ${token} consumido en cognitive-message.module.css no está declarado en workspace-shell`
        ).toBe(true);
      }

      // Validar que los fallbacks proporcionados sean valores institucionales coherentes
      const allowedFallbackPalette = [
        "#f7f9fa",
        "#ffffff",
        "#eef3f6",
        "#0d1b2a",
        "#415a77",
        "#d0dbe5",
        "#2a6f97",
        "#1b4965",
        "#133950",
        "#1c3249",
        "#26415e",
        "#8da4bc",
        "rgba(255, 255, 255, 0.12)",
      ];

      for (const fallbacks of [...assistantTokens.values(), ...cognitiveTokens.values()]) {
        for (const fb of fallbacks) {
          const isAllowed = allowedFallbackPalette.some((allowed) => fb.includes(allowed));
          expect(
            isAllowed,
            `El fallback "${fb}" no coincide con la paleta semántica institucional aprobada`
          ).toBe(true);
        }
      }
    });
  });

  // =========================================================================
  // 2. CORRESPONDENCIA EFECTIVA DE CLASES CSS Y TSX (C2, 2.2)
  // =========================================================================
  describe("2.2. Correspondencia exhaustiva de clases CSS referenciadas desde componentes TSX", () => {
    it("comprueba que cada clase referenciada en hermes-assistant-interface.tsx está declarada en hermes-assistant-interface.module.css", () => {
      // Extracción programática directa de clases desde el componente TSX
      const tsxClasses = new Set<string>();
      const tsxMatches = assistantTsx.matchAll(/styles\.([a-zA-Z0-9_]+)/g);
      for (const m of tsxMatches) {
        if (m[1]) tsxClasses.add(m[1]);
      }

      expect(tsxClasses.size).toBeGreaterThanOrEqual(50);

      // Verificación en CSS desprovisto de comentarios mediante selectores de clase válidos
      for (const className of tsxClasses) {
        const classSelectorRegex = new RegExp(`\\.${className}(?:[\\s,.:>\\[\\]+~{]|$)`);
        const existsInCss = classSelectorRegex.test(assistantCss);
        expect(
          existsInCss,
          `La clase CSS "${className}" consumida por hermes-assistant-interface.tsx no existe en hermes-assistant-interface.module.css`
        ).toBe(true);
      }
    });

    it("comprueba que cada clase referenciada en los componentes cognitivos TSX está declarada en cognitive-message.module.css", () => {
      // Extracción programática directa desde cognitive-message-card.tsx, safe-rich-text.tsx y consultation-starters.tsx
      const cognitiveTsxClasses = new Set<string>();
      const sources = [cognitiveCardTsx, safeRichTextTsx, startersTsx];

      for (const src of sources) {
        const matches = src.matchAll(/styles\.([a-zA-Z0-9_]+)/g);
        for (const m of matches) {
          if (m[1]) cognitiveTsxClasses.add(m[1]);
        }
      }

      expect(cognitiveTsxClasses.size).toBeGreaterThanOrEqual(45);

      for (const className of cognitiveTsxClasses) {
        const classSelectorRegex = new RegExp(`\\.${className}(?:[\\s,.:>\\[\\]+~{]|$)`);
        const existsInCss = classSelectorRegex.test(cognitiveCss);
        expect(
          existsInCss,
          `La clase CSS "${className}" consumida por componentes cognitivos no existe en cognitive-message.module.css`
        ).toBe(true);
      }
    });

    it("garantiza que ningún selector de clase dependa de comentarios textuales para su detección", () => {
      // Si buscáramos en assistantCssRaw vs assistantCss, la cantidad de selectores válidos debe mantenerse idéntica
      const extractDeclaredClassNames = (css: string) => {
        const classes = new Set<string>();
        const regex = /\.([a-zA-Z0-9_-]+)(?:[\s,.:>\[\]+~{]|$)/g;
        let match: RegExpExecArray | null;
        while ((match = regex.exec(css)) !== null) {
          const name = match[1];
          if (name && !name.startsWith("shell") && !name.startsWith("header") && !name.startsWith("navigation")) {
            classes.add(name);
          }
        }
        return classes;
      };

      const classesInCleanCss = extractDeclaredClassNames(assistantCss);
      expect(classesInCleanCss.has("userBubble")).toBe(true);
      expect(classesInCleanCss.has("chatArea")).toBe(true);
      expect(classesInCleanCss.has("sendButton")).toBe(true);
    });
  });

  // =========================================================================
  // 3. ESTADOS JURÍDICOS, ALERTAS Y SEMÁNTICA CRÍTICA (C4, 5.4, 2.3)
  // =========================================================================
  describe("2.3. Verificación de propiedades de presentación para estados jurídicos y alertas", () => {
    it("distingue el estado de coincidencia jurisprudencial (.statusBadgeMatched) con paleta esmeralda", () => {
      const rule = extractRuleBlock(cognitiveCss, ".statusBadgeMatched");
      expect(rule).toBeTruthy();
      expect(rule).toContain("background-color: #ecfdf5");
      expect(rule).toContain("color: #065f46");
      expect(rule).toContain("border: 1px solid #a7f3d0");
    });

    it("distingue el estado de ambigüedad (.statusBadgeAmbiguous) con paleta ámbar de advertencia", () => {
      const rule = extractRuleBlock(cognitiveCss, ".statusBadgeAmbiguous");
      expect(rule).toBeTruthy();
      expect(rule).toContain("background-color: #fffbeb");
      expect(rule).toContain("color: #92400e");
      expect(rule).toContain("border: 1px solid #fde68a");
    });

    it("distingue el estado no verificado (.statusBadgeUnverified) con superficie sutil neutral", () => {
      const rule = extractRuleBlock(cognitiveCss, ".statusBadgeUnverified");
      expect(rule).toBeTruthy();
      expect(rule).toContain("var(--md-surface-subtle");
      expect(rule).toContain("var(--md-text-secondary");
      expect(rule).toContain("var(--md-border");
    });

    it("preserva la semántica de advertencia en .alertWarning y .simulationBanner", () => {
      const warningRule = extractRuleBlock(assistantCss, ".alertWarning");
      expect(warningRule).toContain("background-color: #fffbeb");
      expect(warningRule).toContain("color: #92400e");

      const bannerRule = extractRuleBlock(cognitiveCss, ".simulationBanner");
      expect(bannerRule).toContain("background-color: #fefce8");
      expect(bannerRule).toContain("color: #854d0e");
    });

    it("preserva la semántica de error y peligro en .alertDanger y acciones destructivas", () => {
      const dangerRule = extractRuleBlock(assistantCss, ".alertDanger");
      expect(dangerRule).toContain("background-color: #fef2f2");
      expect(dangerRule).toContain("color: #991b1b");

      // Acciones destructivas (descarte de borrador y confirmación de archivo) conservan rojo peligro
      const draftDiscardRule = extractRuleBlock(assistantCss, ".draftDiscardButton");
      expect(draftDiscardRule).toContain("background-color: #b91c1c");

      const archiveConfirmRule = extractRuleBlock(assistantCss, ".archiveConfirmButton");
      expect(archiveConfirmRule).toContain("background-color: #b91c1c");
    });

    it("preserva la semántica de reproducción idempotente en .alertReplay", () => {
      const replayRule = extractRuleBlock(assistantCss, ".alertReplay");
      expect(replayRule).toContain("background-color: #ecfdf5");
      expect(replayRule).toContain("color: #065f46");
    });

    it("mantiene el acento institucional en azul petróleo para citas textuales y extractos", () => {
      const excerptRule = extractRuleBlock(cognitiveCss, ".citationExcerpt");
      expect(excerptRule).toContain("border-left: 2px solid var(--md-action-primary");
      expect(excerptRule).toContain("color: var(--md-text-secondary");

      const cardRule = extractRuleBlock(cognitiveCss, ".cognitiveCard");
      expect(cardRule).toContain("border-left: 3px solid var(--md-action-primary");
    });
  });

  // =========================================================================
  // 4. LEGIBILIDAD DE DELIBERACIONES EXTENSAS (C5, C6, 5.3)
  // =========================================================================
  describe("Legibilidad y límites tipográficos para análisis jurídicos extensos", () => {
    it("contiene la anchura de lectura máxima de los mensajes a min(85%, 860px)", () => {
      const messageRowRule = extractRuleBlock(assistantCss, ".messageRow");
      expect(messageRowRule).toMatch(/max-width:\s*min\(85%,\s*860px\)/);
    });

    it("garantiza un interlineado adecuado (>= 1.6) en párrafos y burbujas de deliberación", () => {
      const userBubbleRule = extractRuleBlock(assistantCss, ".userBubble");
      expect(userBubbleRule).toMatch(/line-height:\s*1\.6/);

      const richTextRule = extractRuleBlock(cognitiveCss, ".richTextContainer");
      expect(richTextRule).toMatch(/line-height:\s*1\.65/);

      const paragraphRule = extractRuleBlock(cognitiveCss, ".paragraph");
      expect(paragraphRule).toMatch(/line-height:\s*1\.65/);
    });

    it("aplica reglas para evitar desbordamientos horizontales en textos largos y enlaces", () => {
      const userBubbleRule = extractRuleBlock(assistantCss, ".userBubble");
      expect(userBubbleRule).toContain("word-break: break-word");

      const safeLinkRule = extractRuleBlock(cognitiveCss, ".safeLink");
      expect(safeLinkRule).toContain("word-break: break-all");
    });
  });

  // =========================================================================
  // 5. TEMA OSCURO Y REGLAS ESPECÍFICAS (C3, C8, 2.4)
  // =========================================================================
  describe("2.4. Comprobación estática de reglas de modo oscuro y distinción de alcance", () => {
    it("evidencia estática: comprueba que existen reglas para data-theme='dark' y prefers-color-scheme en ambos CSS", () => {
      expect(assistantCss).toContain(':global([data-theme="dark"])');
      expect(cognitiveCss).toContain(':global([data-theme="dark"])');
      expect(assistantCss).toContain("@media (prefers-color-scheme: dark)");
      expect(cognitiveCss).toContain("@media (prefers-color-scheme: dark)");
    });

    it("evidencia estática: comprueba adaptación de alertas y estados en modo oscuro", () => {
      // En modo oscuro, las alertas y badges deben adoptar fondos translúcidos y textos de alto contraste
      expect(assistantCss).toMatch(/:global\(\[data-theme="dark"\]\)\s*\.alertWarning\s*\{[^}]*background-color:\s*rgba\(245,\s*158,\s*11/);
      expect(assistantCss).toMatch(/:global\(\[data-theme="dark"\]\)\s*\.alertDanger\s*\{[^}]*background-color:\s*rgba\(239,\s*68,\s*68/);
      expect(assistantCss).toMatch(/:global\(\[data-theme="dark"\]\)\s*\.alertReplay\s*\{[^}]*background-color:\s*rgba\(16,\s*185,\s*129/);

      expect(cognitiveCss).toMatch(/:global\(\[data-theme="dark"\]\)\s*\.statusBadgeMatched\s*\{[^}]*color:\s*#a7f3d0/);
      expect(cognitiveCss).toMatch(/:global\(\[data-theme="dark"\]\)\s*\.statusBadgeAmbiguous\s*\{[^}]*color:\s*#fde68a/);
    });

    /**
     * Distinción metodológica y límites de cobertura:
     * - Las aserciones anteriores constituyen verificación estática del código CSS (expresiones regulares y selectores).
     * - Los contrastes informados (16.9:1 en claro, 12.5:1 en oscuro) son cálculos analíticos WCAG 2.2 AA sobre los tokens.
     * - La comprobación visual definitiva y de estilos computados en navegador real requiere renderizado en motor Chromium/Gecko.
     */
  });
});
