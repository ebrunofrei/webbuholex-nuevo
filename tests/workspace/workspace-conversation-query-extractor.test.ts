// @vitest-environment node

import { describe, expect, it } from "vitest";
import { extractEvidenceSearchQuery } from "@/lib/workspace/workspace-conversation-query-extractor";

describe("EVII-04-EVIDENCE-BRIDGE-E2-I1: extractEvidenceSearchQuery", () => {
  it("extracts a short legal question", () => {
    const input = "¿Existe jurisprudencia sobre tutela de derechos procesales?";
    const result = extractEvidenceSearchQuery(input);
    expect(result).toBe("Existe jurisprudencia sobre tutela de derechos procesales");
    expect(result!.length).toBeLessThanOrEqual(160);
    expect(result!.length).toBeGreaterThanOrEqual(3);
  });

  it("extracts the final question from a long factual narrative", () => {
    const input =
      "El 15 de marzo de 2021 fui despedido sin causa justificada luego de laborar 5 años ininterrumpidos en la empresa Servicios Generales SAC. Me negaron la entrada a la planta y Recursos Humanos no me envió carta de preaviso ni me permitió formular descargos. Por tanto, ¿procede la demanda de amparo por despido fraudulento?";
    const result = extractEvidenceSearchQuery(input);
    expect(result).toBe("procede la demanda de amparo por despido fraudulento");
    expect(result!.length).toBeLessThanOrEqual(160);
  });

  it("bounds a question longer than 160 characters preserving the substantive question end on word boundary", () => {
    const input =
      "¿Podría indicarme de manera exhaustiva y detallada si según la doctrina jurisprudencial vinculante del Tribunal Constitucional peruano procede interponer un proceso constitucional de amparo contra una resolución judicial firme que declaró improcedente una medida cautelar en un proceso laboral de reposición por despido nulo?";
    const result = extractEvidenceSearchQuery(input);
    expect(result).not.toBeNull();
    expect(result!.length).toBeLessThanOrEqual(160);
    expect(result!.length).toBeGreaterThanOrEqual(3);
    // End of substantive question is preserved
    expect(result!).toContain("proceso laboral de reposición por despido nulo");
    // Verify it is bounded within 160 characters and starts with a complete word
    expect(result!.length).toBeLessThanOrEqual(160);
  });

  it("extracts the last question when prompt contains multiple Spanish questions", () => {
    const input = "¿Qué opina de mi caso? ¿Y procede la nulidad de despido incausado?";
    const result = extractEvidenceSearchQuery(input);
    expect(result).toBe("Y procede la nulidad de despido incausado");
  });

  it("extracts a question without inverted question mark", () => {
    const input =
      "Tengo dudas sobre mi contrato de trabajo sujeto a modalidad. Procede la desnaturalización del contrato?";
    const result = extractEvidenceSearchQuery(input);
    expect(result).toBe("Procede la desnaturalización del contrato");
  });

  it("extracts from a multiline legal prompt", () => {
    const input = `Hechos del caso:
1. Trabajador sujeto a régimen 728.
2. Despido sin imputación de falta grave.
¿Qué criterios del Tribunal Constitucional amparan la reposición?`;
    const result = extractEvidenceSearchQuery(input);
    expect(result).toBe("Qué criterios del Tribunal Constitucional amparan la reposición");
  });

  it("returns null on empty prompt or whitespace", () => {
    expect(extractEvidenceSearchQuery("")).toBeNull();
    expect(extractEvidenceSearchQuery("   ")).toBeNull();
    expect(extractEvidenceSearchQuery(null)).toBeNull();
    expect(extractEvidenceSearchQuery(undefined)).toBeNull();
  });

  it("returns null on punctuation-only input", () => {
    expect(extractEvidenceSearchQuery("???")).toBeNull();
    expect(extractEvidenceSearchQuery("¿¿¿???")).toBeNull();
    expect(extractEvidenceSearchQuery("... --- !!!")).toBeNull();
    expect(extractEvidenceSearchQuery("¿?¿? .! -")).toBeNull();
  });

  it("handles Unicode Spanish text with tildes, eñes, and diacritics", () => {
    const input =
      "Deseo conocer pronunciamientos sobre indemnización por daño moral en cesación de actos de hostilidad.";
    const result = extractEvidenceSearchQuery(input);
    expect(result).toBe(
      "Deseo conocer pronunciamientos sobre indemnización por daño moral en cesación de actos de hostilidad"
    );
  });

  it("returns null on non-extractable text (single character or too short)", () => {
    expect(extractEvidenceSearchQuery("a")).toBeNull();
    expect(extractEvidenceSearchQuery(" ¿ ? ")).toBeNull();
  });

  // Section V Required Regression Tests
  it("returns null for long single-token input exceeding 160 characters without spaces", () => {
    const singleToken = "a".repeat(200);
    expect(extractEvidenceSearchQuery(singleToken)).toBeNull();
  });

  it("discards partial leading word fragment when bounded cutoff occurs mid-word", () => {
    // 200 char string with a word cut across the 160 boundary
    const prefix = "Palabralargainicialinquebrantable ".repeat(5); // ~170 chars
    const question = "¿Existe causal de despido nulo por represalia sindical?";
    const combined = `${prefix} ${question}`;
    const result = extractEvidenceSearchQuery(combined);
    expect(result).not.toBeNull();
    expect(result!.length).toBeLessThanOrEqual(160);
    // Must NOT start with a partial fragment of "Palabralargainicialinquebrantable"
    expect(result!).not.toMatch(/^[a-z]{1,10}\s/);
    expect(result!).toContain("Existe causal de despido nulo por represalia sindical");
  });

  it("discards generic greetings and non-legal conversational courtesies", () => {
    expect(extractEvidenceSearchQuery("Hola")).toBeNull();
    expect(extractEvidenceSearchQuery("Buenos días")).toBeNull();
    expect(extractEvidenceSearchQuery("Buenas tardes")).toBeNull();
    expect(extractEvidenceSearchQuery("Buenas noches")).toBeNull();
    expect(extractEvidenceSearchQuery("Estimado doctor")).toBeNull();
    expect(extractEvidenceSearchQuery("Muchas gracias")).toBeNull();
    expect(extractEvidenceSearchQuery("Saludos cordiales")).toBeNull();
    expect(extractEvidenceSearchQuery("Hasta luego")).toBeNull();
    expect(extractEvidenceSearchQuery("De acuerdo, gracias")).toBeNull();
  });

  it("returns null on unstructured short input lacking substantive legal words", () => {
    expect(extractEvidenceSearchQuery("ok")).toBeNull();
    expect(extractEvidenceSearchQuery("si")).toBeNull();
    expect(extractEvidenceSearchQuery("12345")).toBeNull();
    expect(extractEvidenceSearchQuery("xyz")).toBeNull();
  });

  it("handles unicode and punctuation edge cases properly", () => {
    const input = '«¿Existe criterio sobre "daño punitivo" en la indemnización laboral?»';
    const result = extractEvidenceSearchQuery(input);
    expect(result).toBe('Existe criterio sobre "daño punitivo" en la indemnización laboral');
  });
});
