import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Utility to calculate relative luminance of an sRGB color.
 * Formula defined by WCAG 2.2 specification.
 */
function parseHex(hex: string): [number, number, number] {
  const cleanHex = hex.replace("#", "").trim();
  if (cleanHex.length === 3) {
    const c0 = cleanHex[0] ?? "0";
    const c1 = cleanHex[1] ?? "0";
    const c2 = cleanHex[2] ?? "0";
    const r = parseInt(c0 + c0, 16);
    const g = parseInt(c1 + c1, 16);
    const b = parseInt(c2 + c2, 16);
    return [r, g, b];
  }
  if (cleanHex.length === 6) {
    const r = parseInt(cleanHex.substring(0, 2), 16);
    const g = parseInt(cleanHex.substring(2, 4), 16);
    const b = parseInt(cleanHex.substring(4, 6), 16);
    return [r, g, b];
  }
  throw new Error(`Invalid hex color: ${hex}`);
}

function sRgbToLinear(c: number): number {
  const norm = c / 255;
  return norm <= 0.04045 ? norm / 12.92 : Math.pow((norm + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  const lr = sRgbToLinear(r);
  const lg = sRgbToLinear(g);
  const lb = sRgbToLinear(b);
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrastRatio(hex1: string, hex2: string): number {
  const l1 = relativeLuminance(hex1);
  const l2 = relativeLuminance(hex2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Extract tokens directly from components/workspace/workspace-shell.module.css
 * to guarantee that tests validate actual declared values and detect CSS regressions.
 */
function extractCssTokens(): {
  light: Record<string, string>;
  dark: Record<string, string>;
} {
  const cssPath = path.resolve(
    process.cwd(),
    "components/workspace/workspace-shell.module.css"
  );
  const cssContent = fs.readFileSync(cssPath, "utf-8");

  // Extract Light theme block (within .shell { ... })
  const shellBlockMatch = /\.shell\s*\{([^}]+)\}/.exec(cssContent);
  if (!shellBlockMatch || !shellBlockMatch[1]) {
    throw new Error("Could not find .shell token declarations in workspace-shell.module.css");
  }

  // Extract Dark theme block (within :global([data-theme="dark"]) .shell { ... })
  const darkBlockMatch = /:global\(\[data-theme="dark"\]\)\s*\.shell\s*\{([^}]+)\}/.exec(cssContent);
  if (!darkBlockMatch || !darkBlockMatch[1]) {
    throw new Error("Could not find dark theme token declarations in workspace-shell.module.css");
  }

  const parseTokensFromBlock = (block: string): Record<string, string> => {
    const tokens: Record<string, string> = {};
    const regex = /(--md-[a-z0-9-]+)\s*:\s*([^;]+);/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(block)) !== null) {
      if (match[1] && match[2]) {
        tokens[match[1]] = match[2].split("/*")[0]?.trim() ?? "";
      }
    }
    return tokens;
  };

  return {
    light: parseTokensFromBlock(shellBlockMatch[1]),
    dark: parseTokensFromBlock(darkBlockMatch[1]),
  };
}

describe("F2-UX-I1: Sistema Visual Base MisharuDeep — Validación de Contraste WCAG 2.2 AA", () => {
  const { light, dark } = extractCssTokens();

  describe("Correspondencia Automática entre CSS y Tokens", () => {
    it("extrae los tokens clave directamente de workspace-shell.module.css", () => {
      expect(light["--md-bg-app"]).toBe("#f7f9fa");
      expect(light["--md-surface"]).toBe("#ffffff");
      expect(light["--md-text-primary"]).toBe("#0d1b2a");
      expect(light["--md-text-secondary"]).toBe("#415a77");
      expect(light["--md-action-primary"]).toBe("#1b4965");
      expect(light["--md-border-focus"]).toBe("#2a6f97");

      expect(dark["--md-bg-app"]).toBe("#0b131e");
      expect(dark["--md-surface"]).toBe("#132235");
      expect(dark["--md-text-primary"]).toBe("#e0e9f1");
      expect(dark["--md-text-secondary"]).toBe("#8da4bc");
      expect(dark["--md-action-primary"]).toBe("#2a6f97");
      expect(dark["--md-border-focus"]).toBe("#61a5c2");
    });
  });

  describe("Modo Claro — Validación WCAG 2.2", () => {
    // 1. Texto ordinario (mínimo normativo WCAG AA: 4.5:1)
    it("cumple contraste para texto principal sobre fondo mármol (> 4.5:1 normativo, medido ~16.47:1)", () => {
      const ratio = contrastRatio(light["--md-text-primary"]!, light["--md-bg-app"]!);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeCloseTo(16.47, 1);
    });

    it("cumple contraste para texto principal sobre superficie blanca (> 4.5:1 normativo, medido ~17.39:1)", () => {
      const ratio = contrastRatio(light["--md-text-primary"]!, light["--md-surface"]!);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeCloseTo(17.39, 1);
    });

    it("cumple contraste para texto secundario sobre superficie blanca (> 4.5:1 normativo, medido ~7.11:1)", () => {
      const ratio = contrastRatio(light["--md-text-secondary"]!, light["--md-surface"]!);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeCloseTo(7.11, 1);
    });

    it("cumple contraste para texto secundario sobre fondo mármol (> 4.5:1 normativo, medido ~6.73:1)", () => {
      const ratio = contrastRatio(light["--md-text-secondary"]!, light["--md-bg-app"]!);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeCloseTo(6.73, 1);
    });

    it("cumple contraste para texto blanco sobre botón acción azul petróleo (> 4.5:1 normativo, medido ~9.60:1)", () => {
      const ratio = contrastRatio(light["--md-action-primary-text"]!, light["--md-action-primary"]!);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeCloseTo(9.60, 1);
    });

    // 2. Elementos visuales de control y foco (mínimo normativo WCAG AA: 3.0:1)
    it("cumple contraste para anillo de foco sobre superficie blanca (> 3.0:1 normativo para controles, medido ~5.50:1)", () => {
      const ratio = contrastRatio(light["--md-border-focus"]!, light["--md-surface"]!);
      expect(ratio).toBeGreaterThanOrEqual(3.0);
      expect(ratio).toBeCloseTo(5.50, 1);
    });

    it("cumple contraste para anillo de foco sobre fondo mármol (> 3.0:1 normativo para controles, medido ~5.21:1)", () => {
      const ratio = contrastRatio(light["--md-border-focus"]!, light["--md-bg-app"]!);
      expect(ratio).toBeGreaterThanOrEqual(3.0);
      expect(ratio).toBeCloseTo(5.21, 1);
    });
  });

  describe("Modo Oscuro — Validación WCAG 2.2", () => {
    // 1. Texto ordinario (mínimo normativo WCAG AA: 4.5:1)
    it("cumple contraste para texto principal sobre fondo noche (> 4.5:1 normativo, medido ~15.18:1)", () => {
      const ratio = contrastRatio(dark["--md-text-primary"]!, dark["--md-bg-app"]!);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeCloseTo(15.18, 1);
    });

    it("cumple contraste para texto principal sobre superficie pizarra (> 4.5:1 normativo, medido ~13.07:1)", () => {
      const ratio = contrastRatio(dark["--md-text-primary"]!, dark["--md-surface"]!);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeCloseTo(13.07, 1);
    });

    it("cumple contraste para texto secundario sobre superficie pizarra (> 4.5:1 normativo, medido ~6.25:1)", () => {
      const ratio = contrastRatio(dark["--md-text-secondary"]!, dark["--md-surface"]!);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeCloseTo(6.25, 1);
    });

    it("cumple contraste para texto blanco sobre botón azul moderado (> 4.5:1 normativo, medido ~5.50:1)", () => {
      const ratio = contrastRatio(dark["--md-action-primary-text"]!, dark["--md-action-primary"]!);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(ratio).toBeCloseTo(5.50, 1);
    });

    // 2. Elementos visuales de control y foco (mínimo normativo WCAG AA: 3.0:1)
    it("cumple contraste para anillo de foco sobre superficie oscura (> 3.0:1 normativo para controles, medido ~5.86:1)", () => {
      const ratio = contrastRatio(dark["--md-border-focus"]!, dark["--md-surface"]!);
      expect(ratio).toBeGreaterThanOrEqual(3.0);
      expect(ratio).toBeCloseTo(5.86, 1);
    });
  });
});
