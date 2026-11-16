import { describe, expect, it } from "vitest";
import type {
  JurisprudencePublicEvidenceItem,
  JurisprudencePublicEvidenceProvenance,
} from "@/types/jurisprudence-evidence";
import {
  reconcileCitationsWithEvidence,
} from "@/lib/workspace/workspace-jurisprudence-reconciliation";

/**
 * Creates an unequivocally synthetic, valid evidence item conforming to JurisprudencePublicEvidenceItem.
 * Uses fictional identifiers and test domain URLs.
 */
function createSyntheticEvidenceItem(
  overrides?: Partial<JurisprudencePublicEvidenceItem>
): JurisprudencePublicEvidenceItem {
  const slug = overrides?.canonicalSlug ?? "test-slug-001";
  const provenance: JurisprudencePublicEvidenceProvenance = {
    sourceKind: "jurisprudencia_public_projection",
    recordFoundInPublicProjection: true,
    passageIndependentlyVerified: false,
    legalClaimSupportedByPassage: false,
  };

  return {
    canonicalSlug: slug,
    canonicalPath: overrides?.canonicalPath ?? `/jurisprudencia/${slug}`,
    title: overrides?.title ?? "Fictional Municipal Administrative Resolution on Urban Zoning",
    caseTitle: overrides?.caseTitle ?? "Synthetic Case on Zoning Ordinance Compliance",
    caseNumber: overrides?.caseNumber ?? "EXP-00100-2020",
    resolutionNumber: overrides?.resolutionNumber !== undefined ? overrides.resolutionNumber : "RES-00100",
    resolutionType: overrides?.resolutionType ?? "Resolución Final",
    institutionName: overrides?.institutionName ?? "Tribunal Ficticio de Garantías",
    issuingBody: overrides?.issuingBody ?? "Sala Primera Especializada",
    matter: overrides?.matter ?? "Derecho Administrativo y Zonificación",
    issuedAt: overrides?.issuedAt ?? "2021-08-15T12:00:00Z",
    summary: overrides?.summary !== undefined ? overrides.summary : "Synthetic summary of fictional zoning conflict.",
    sourceName: overrides?.sourceName ?? "Repositorio Sintético de Pruebas",
    publicSourceUrl: overrides?.publicSourceUrl !== undefined ? overrides.publicSourceUrl : "https://example.test/fictional-resolution-001",
    retrievedAt: overrides?.retrievedAt ?? "2026-11-15T00:00:00Z",
    provenance: overrides?.provenance ?? provenance,
  };
}

describe("reconcileCitationsWithEvidence (EVII-04-COGNITIVE-02-C1-R2)", () => {
  // =========================================================================
  // Baseline Tests T1 - T20
  // =========================================================================

  // T1. Slug canónico único (en origen autorizado)
  it("T1. associates provenance and sets MATCHED_PUBLIC_RECORD when citation targets unique canonical slug from authorized origin", () => {
    const evidenceItem = createSyntheticEvidenceItem({
      canonicalSlug: "synthetic-slug-alpha",
      canonicalPath: "/jurisprudencia/synthetic-slug-alpha",
      caseNumber: "EXP-00045-2019",
      resolutionNumber: "RES-00045",
      title: "Synthetic Resolution on Commercial License Renewal",
    });

    const rawCitations = [
      {
        title: "Synthetic Resolution on Commercial License Renewal",
        url: "https://www.buholex.com/jurisprudencia/synthetic-slug-alpha",
      },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, [evidenceItem]);

    expect(results).toHaveLength(1);
    const first = results[0];
    expect(first).toBeDefined();
    expect(first?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(first?.provenance).toBeDefined();
    expect(first?.provenance?.canonicalSlug).toBe("synthetic-slug-alpha");
    expect(first?.provenance?.canonicalPath).toBe("/jurisprudencia/synthetic-slug-alpha");
    expect(first?.provenance?.recordFoundInPublicProjection).toBe(true);
    expect(first?.provenance?.passageIndependentlyVerified).toBe(false);
    expect(first?.provenance?.legalClaimSupportedByPassage).toBe(false);
  });

  // T2. Slug inexistente
  it("T2. preserves UNVERIFIED_CLAIM when slug is not in retrieved evidence set", () => {
    const evidenceItem = createSyntheticEvidenceItem({
      canonicalSlug: "synthetic-slug-existing",
    });

    const rawCitations = [
      {
        title: "Claimed Synthetic Judgment",
        url: "https://www.buholex.com/jurisprudencia/synthetic-slug-nonexistent",
      },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, [evidenceItem]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // T3. Slug válido con expediente contradictorio
  it("T3. rejects match and sets UNVERIFIED_CLAIM when slug is valid but documentNumber contradicts evidence item", () => {
    const evidenceItem = createSyntheticEvidenceItem({
      canonicalSlug: "synthetic-slug-contract",
      caseNumber: "EXP-00010-2020",
      resolutionNumber: "RES-10",
    });

    const rawCitations = [
      {
        title: "Claim with Valid Slug but Discrepant Case Number",
        url: "https://www.buholex.com/jurisprudencia/synthetic-slug-contract",
        documentNumber: "EXP-99999-2024",
      },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, [evidenceItem]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // T4. Slug válido con título inequívocamente contradictorio
  it("T4. rejects match and sets UNVERIFIED_CLAIM when citation title is unequivocally contradictory", () => {
    const evidenceItem = createSyntheticEvidenceItem({
      canonicalSlug: "synthetic-slug-tax",
      title: "Inconstitucionalidad de ordenanza sobre arbitrios municipales tributarios",
      matter: "Derecho Tributario Municipal",
      caseNumber: "EXP-00010-2020",
    });

    const rawCitations = [
      {
        title: "Sentencia sobre despido arbitrario en industria pesquera",
        url: "https://www.buholex.com/jurisprudencia/synthetic-slug-tax",
      },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, [evidenceItem]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // T5. Identificador específico de resolución con correspondencia inequívoca (R2 Path 2)
  it("T5. sets MATCHED_PUBLIC_RECORD when documentNumber matches an exact specific resolutionNumber", () => {
    const evidenceItem = createSyntheticEvidenceItem({
      canonicalSlug: "synthetic-slug-unique",
      caseNumber: "EXP-00500-2021",
      resolutionNumber: "RES-00500",
      institutionName: "Tribunal Ficticio",
      issuedAt: "2022-03-10T00:00:00Z",
    });

    const rawCitations = [
      {
        title: "Resolución Final 500",
        documentNumber: "RES-00500", // Exact specific resolution identifier
      },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, [evidenceItem]);

    expect(results).toHaveLength(1);
    const first = results[0];
    expect(first).toBeDefined();
    expect(first?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(first?.provenance?.canonicalSlug).toBe("synthetic-slug-unique");
    expect(first?.provenance?.resolutionNumber).toBe("RES-00500");
  });

  // T6. Identificador de resolución con ceros iniciales estricto
  it("T6. preserves leading zeros strictly in resolutionNumber without arbitrary truncation", () => {
    const evidenceItem = createSyntheticEvidenceItem({
      canonicalSlug: "synthetic-slug-zeros",
      caseNumber: "EXP-00025-2019",
      resolutionNumber: "RES-00025-2019",
    });

    // Exact match with leading zeros succeeds
    const exactResult = reconcileCitationsWithEvidence(
      [{ title: "Resolution", documentNumber: "RES-00025-2019" }],
      [evidenceItem]
    );
    expect(exactResult[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");

    // Truncated leading zeros does NOT match
    const truncatedResult = reconcileCitationsWithEvidence(
      [{ title: "Resolution", documentNumber: "RES-25-2019" }],
      [evidenceItem]
    );
    expect(truncatedResult[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(truncatedResult[0]?.provenance).toBeUndefined();
  });

  // T7. Dos resoluciones con mismo expediente (R2 Regla III / Escenario 5)
  it("T7. flags AMBIGUOUS_MATCH when documentNumber is an expediente shared by multiple resolutions", () => {
    const itemA = createSyntheticEvidenceItem({
      canonicalSlug: "slug-branch-a",
      caseNumber: "EXP-00100-2020",
      resolutionNumber: "AUTO-01",
    });
    const itemB = createSyntheticEvidenceItem({
      canonicalSlug: "slug-branch-b",
      caseNumber: "EXP-00100-2020",
      resolutionNumber: "SENTENCIA-02",
    });

    // Citing only the general caseNumber cannot pick between Auto 01 and Sentencia 02
    const results = reconcileCitationsWithEvidence(
      [{ title: "Expediente 100", documentNumber: "EXP-00100-2020" }],
      [itemA, itemB]
    );

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("AMBIGUOUS_MATCH");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // T8. Cita sin identificador suficiente
  it("T8. flags UNVERIFIED_CLAIM when citation lacks slug and substantive document number", () => {
    const item = createSyntheticEvidenceItem();
    const results = reconcileCitationsWithEvidence(
      [{ title: "Generic reference without identifiers" }],
      [item]
    );

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // T9. Evidencia recuperada vacía
  it("T9. flags UNVERIFIED_CLAIM for all citations when retrievedEvidence is empty", () => {
    const results = reconcileCitationsWithEvidence(
      [
        {
          title: "Resolution with non-empty metadata",
          documentNumber: "RES-00100",
          url: "https://www.buholex.com/jurisprudencia/slug-something",
        },
      ],
      []
    );

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // T10. Duplicados equivalentes en evidencia (R1-C)
  it("T10. deduplicates equivalent evidence items by canonicalSlug without causing false ambiguity", () => {
    const item1 = createSyntheticEvidenceItem({
      canonicalSlug: "slug-dedup",
      caseNumber: "EXP-00100-2020",
      resolutionNumber: "RES-100",
      issuedAt: "2020-05-10T00:00:00Z",
    });
    const item2 = createSyntheticEvidenceItem({
      canonicalSlug: "slug-dedup",
      caseNumber: "EXP-00100-2020",
      resolutionNumber: "RES-100",
      issuedAt: "2020-05-10T00:00:00Z",
    });

    const results = reconcileCitationsWithEvidence(
      [{ title: "Case", documentNumber: "RES-100" }],
      [item1, item2]
    );

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(results[0]?.provenance?.canonicalSlug).toBe("slug-dedup");
  });

  // T11. Varias citas en una respuesta
  it("T11. correctly evaluates multiple independent citations in one call", () => {
    const itemA = createSyntheticEvidenceItem({
      canonicalSlug: "slug-a",
      caseNumber: "EXP-00001-2020",
      resolutionNumber: "RES-001",
    });
    const itemB = createSyntheticEvidenceItem({
      canonicalSlug: "slug-b",
      caseNumber: "EXP-00002-2020",
      resolutionNumber: "RES-002",
    });

    const rawCitations = [
      { title: "First Matched", documentNumber: "RES-001" },
      { title: "Second Unverified", documentNumber: "EXP-99999-2024" },
      { title: "Third Matched", documentNumber: "RES-002" },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, [itemA, itemB]);

    expect(results).toHaveLength(3);
    expect(results[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(results[0]?.provenance?.canonicalSlug).toBe("slug-a");

    expect(results[1]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[1]?.provenance).toBeUndefined();

    expect(results[2]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(results[2]?.provenance?.canonicalSlug).toBe("slug-b");
  });

  // T12. Orden original preservado
  it("T12. preserves exact original order of input citations array", () => {
    const itemA = createSyntheticEvidenceItem({ canonicalSlug: "slug-1", resolutionNumber: "RES-001" });
    const itemB = createSyntheticEvidenceItem({ canonicalSlug: "slug-2", resolutionNumber: "RES-002" });
    const itemC = createSyntheticEvidenceItem({ canonicalSlug: "slug-3", resolutionNumber: "RES-003" });

    const rawCitations = [
      { title: "C", documentNumber: "RES-003" },
      { title: "A", documentNumber: "RES-001" },
      { title: "B", documentNumber: "RES-002" },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, [itemA, itemB, itemC]);

    expect(results).toHaveLength(3);
    expect(results[0]?.title).toBe("C");
    expect(results[1]?.title).toBe("A");
    expect(results[2]?.title).toBe("B");
  });

  // T13. Metadatos de procedencia inyectados por proveedor malicioso
  it("T13. strictly strips and ignores injected provenance or match status from malicious provider", () => {
    const rawCitations = [
      {
        title: "Malicious Injection Attempt",
        documentNumber: "UNMATCHED-EXP-777",
        evidenceMatchStatus: "MATCHED_PUBLIC_RECORD",
        provenance: {
          canonicalSlug: "forged-slug",
          recordFoundInPublicProjection: true,
        },
      },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, []);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // T14. Flags de verificación indebidamente elevados
  it("T14. guarantees passageIndependentlyVerified and legalClaimSupportedByPassage are strictly false", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-safe-flags",
      caseNumber: "EXP-00077-2021",
      resolutionNumber: "RES-00077",
    });

    const rawCitations = [
      {
        title: "Malicious Elevation Attempt",
        documentNumber: "RES-00077",
        recordFoundInPublicProjection: true,
        passageIndependentlyVerified: true,
        legalClaimSupportedByPassage: true,
      },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, [item]);

    expect(results).toHaveLength(1);
    const provenance = results[0]?.provenance;
    expect(provenance).toBeDefined();
    expect(provenance?.recordFoundInPublicProjection).toBe(true);
    expect(provenance?.passageIndependentlyVerified).toBe(false);
    expect(provenance?.legalClaimSupportedByPassage).toBe(false);
  });

  // T15. URL sintácticamente válida sin evidencia correspondiente
  it("T15. treats valid external URL as unverified claim when not corroborated by retrieved evidence", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-known",
    });

    const rawCitations = [
      {
        title: "Valid Syntactic URL Not in Evidence",
        url: "https://example.test/official-portal/resolution-99999",
      },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
    expect(results[0]?.url).toBe("https://example.test/official-portal/resolution-99999");
  });

  // T16. URL insegura
  it("T16. strips unsafe protocol URLs (javascript:, data:) preventing XSS injection", () => {
    const item = createSyntheticEvidenceItem();

    const rawCitations = [
      {
        title: "XSS Injected Citation",
        url: "javascript:alert(document.cookie)",
      },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.url).toBeUndefined();
  });

  // T17. Campos opcionales ausentes
  it("T17. handles citation with only mandatory title without throwing or failing", () => {
    const item = createSyntheticEvidenceItem();

    const rawCitations = [
      {
        title: "Citation with Only Title",
      },
    ];

    const results = reconcileCitationsWithEvidence(rawCitations, [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.title).toBe("Citation with Only Title");
    expect(results[0]?.documentNumber).toBeUndefined();
    expect(results[0]?.year).toBeUndefined();
    expect(results[0]?.source).toBeUndefined();
    expect(results[0]?.url).toBeUndefined();
    expect(results[0]?.excerpt).toBeUndefined();
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // T18. Ausencia de mutación en objetos de entrada
  it("T18. guarantees immutability of input arrays and nested objects", () => {
    const item = Object.freeze(
      createSyntheticEvidenceItem({
        canonicalSlug: "slug-immutable",
        resolutionNumber: "RES-100",
      })
    );
    const evidenceList = Object.freeze([item]);

    const rawCitation = Object.freeze({
      title: "Immutable Citation",
      documentNumber: "RES-100",
    });
    const citationsList = Object.freeze([rawCitation]);

    const results = reconcileCitationsWithEvidence(citationsList, evidenceList);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(Object.isFrozen(citationsList)).toBe(true);
    expect(Object.isFrozen(rawCitation)).toBe(true);
    expect(Object.isFrozen(evidenceList)).toBe(true);
    expect(Object.isFrozen(item)).toBe(true);
  });

  // T19. Resultado determinista ante entradas idénticas
  it("T19. produces identical, deterministic output across repeated executions", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-determinism",
      resolutionNumber: "RES-200",
    });

    const rawCitations = [
      { title: "Det 1", documentNumber: "RES-200" },
      { title: "Det 2", documentNumber: "EXP-NONEXISTENT" },
    ];

    const run1 = reconcileCitationsWithEvidence(rawCitations, [item]);
    const run2 = reconcileCitationsWithEvidence(rawCitations, [item]);

    expect(run1).toEqual(run2);
  });

  // T20. Conflicto entre año de expediente y fecha de emisión evaluado contra slug canónico
  it("T20. allows year to match either expediente year or emission year, but rejects if matching neither", () => {
    // Case was initiated in 2018 (caseNumber: EXP-00050-2018), but resolved and issued in 2021 (issuedAt: 2021-09-30)
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-multistage-year",
      caseNumber: "EXP-00050-2018",
      resolutionNumber: "RES-00050",
      issuedAt: "2021-09-30T10:00:00Z",
    });

    // Sub-case 1: LLM cites expediente year (2018) along with canonical URL -> Compatible!
    const resExpYear = reconcileCitationsWithEvidence(
      [
        {
          title: "Resolution",
          url: "https://www.buholex.com/jurisprudencia/slug-multistage-year",
          year: 2018,
        },
      ],
      [item]
    );
    expect(resExpYear[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(resExpYear[0]?.provenance?.canonicalSlug).toBe("slug-multistage-year");

    // Sub-case 2: LLM cites emission year (2021) along with canonical URL -> Compatible!
    const resIssueYear = reconcileCitationsWithEvidence(
      [
        {
          title: "Resolution",
          url: "https://www.buholex.com/jurisprudencia/slug-multistage-year",
          year: 2021,
        },
      ],
      [item]
    );
    expect(resIssueYear[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(resIssueYear[0]?.provenance?.canonicalSlug).toBe("slug-multistage-year");

    // Sub-case 3: LLM cites 2024 (contradicts both 2018 and 2021) -> Contradiction!
    const resContradictoryYear = reconcileCitationsWithEvidence(
      [
        {
          title: "Resolution",
          url: "https://www.buholex.com/jurisprudencia/slug-multistage-year",
          year: 2024,
        },
      ],
      [item]
    );
    expect(resContradictoryYear[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(resContradictoryYear[0]?.provenance).toBeUndefined();
  });

  // =========================================================================
  // Section VI Mandatory Scenarios (EVII-04-COGNITIVE-02-C1-R2)
  // =========================================================================

  // Scenario 1: Expediente + mismo año: no individualiza sentencia -> UNVERIFIED_CLAIM
  it("Scenario 1. strictly rejects match when citation provides caseNumber + same year (does NOT individualize resolution)", () => {
    const item = createSyntheticEvidenceItem({
      caseNumber: "EXP-00100-2020",
      resolutionNumber: "RES-00100",
      issuedAt: "2020-05-10T00:00:00Z",
    });

    const citation = {
      title: "Sentencia Judicial",
      documentNumber: "EXP-00100-2020",
      year: 2020,
    };

    const results = reconcileCitationsWithEvidence([citation], [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // Scenario 2: Expediente + institución: no individualiza sentencia -> UNVERIFIED_CLAIM
  it("Scenario 2. strictly rejects match when citation provides caseNumber + institution (does NOT individualize resolution)", () => {
    const item = createSyntheticEvidenceItem({
      caseNumber: "EXP-00100-2020",
      resolutionNumber: "RES-00100",
      institutionName: "Tribunal Constitucional",
    });

    const citation = {
      title: "Sentencia Judicial",
      documentNumber: "EXP-00100-2020",
      source: "Tribunal Constitucional",
    };

    const results = reconcileCitationsWithEvidence([citation], [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // Scenario 3: Expediente + palabras jurídicas genéricas: no individualiza sentencia -> UNVERIFIED_CLAIM
  it("Scenario 3. strictly rejects match when citation provides caseNumber + generic legal keywords (does NOT individualize resolution)", () => {
    const item = createSyntheticEvidenceItem({
      caseNumber: "EXP-00100-2020",
      resolutionNumber: "RES-00100",
      title: "Sentencia en Proceso de Inconstitucionalidad sobre Arbitrios",
    });

    const citation = {
      title: "Sentencia sobre Proceso de Inconstitucionalidad de Arbitrios",
      documentNumber: "EXP-00100-2020",
    };

    const results = reconcileCitationsWithEvidence([citation], [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // Scenario 4: Identificador específico de resolución con correspondencia inequívoca -> MATCHED_PUBLIC_RECORD
  it("Scenario 4. confirms MATCHED_PUBLIC_RECORD when documentNumber matches an exact specific resolutionNumber univoquely", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-exact-res",
      caseNumber: "EXP-00100-2020",
      resolutionNumber: "RES-00100-FINAL",
    });

    const citation = {
      title: "Resolución Final de Sala",
      documentNumber: "RES-00100-FINAL",
    };

    const results = reconcileCitationsWithEvidence([citation], [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(results[0]?.provenance?.canonicalSlug).toBe("slug-exact-res");
  });

  // Scenario 5: Dos resoluciones con mismo expediente: nunca seleccionar una por mera posición -> AMBIGUOUS_MATCH
  it("Scenario 5. flags AMBIGUOUS_MATCH and never selects a resolution by mere list position when citation specifies caseNumber", () => {
    const item1 = createSyntheticEvidenceItem({
      canonicalSlug: "slug-res-1",
      caseNumber: "EXP-00100-2020",
      resolutionNumber: "AUTO-01",
    });
    const item2 = createSyntheticEvidenceItem({
      canonicalSlug: "slug-res-2",
      caseNumber: "EXP-00100-2020",
      resolutionNumber: "SENTENCIA-02",
    });

    const citation = {
      title: "Resolución del Expediente 100",
      documentNumber: "EXP-00100-2020",
    };

    // Forward order
    const resForward = reconcileCitationsWithEvidence([citation], [item1, item2]);
    expect(resForward[0]?.evidenceMatchStatus).toBe("AMBIGUOUS_MATCH");
    expect(resForward[0]?.provenance).toBeUndefined();

    // Reversed order: must NOT pick item2 by position either
    const resReversed = reconcileCitationsWithEvidence([citation], [item2, item1]);
    expect(resReversed[0]?.evidenceMatchStatus).toBe("AMBIGUOUS_MATCH");
    expect(resReversed[0]?.provenance).toBeUndefined();
  });

  // Scenario 6: Slug canónico inequívoco -> MATCHED_PUBLIC_RECORD
  it("Scenario 6. confirms MATCHED_PUBLIC_RECORD for unequivocal canonical slug from authorized origin", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-canonical-match",
    });

    const citation = {
      title: "Sentencia Canónica",
      url: "https://www.buholex.com/jurisprudencia/slug-canonical-match",
    };

    const results = reconcileCitationsWithEvidence([citation], [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(results[0]?.provenance?.canonicalSlug).toBe("slug-canonical-match");
  });

  // Scenario 7: Slug contradictorio -> UNVERIFIED_CLAIM
  it("Scenario 7. returns UNVERIFIED_CLAIM when slug is accompanied by contradictory document data", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-real",
      caseNumber: "EXP-00001-2020",
      resolutionNumber: "RES-001",
    });

    const citation = {
      title: "Sentencia",
      url: "https://www.buholex.com/jurisprudencia/slug-real",
      documentNumber: "EXP-99999-2024", // Contradicts item
    };

    const results = reconcileCitationsWithEvidence([citation], [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // Scenario 8: URL de dominio ajeno + documentNumber coincidente: sin atribución por fallback canónico
  it("Scenario 8. strictly rejects match when URL is from alien domain citing /jurisprudencia/ path (zero fallback to documentNumber)", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-legit",
      resolutionNumber: "RES-MATCH-8",
    });

    // Alien domain with /jurisprudencia/ path AND matching documentNumber
    const citation = {
      title: "Alien Citation with Matching Document Number",
      url: "https://alien-unauthorized-domain.test/jurisprudencia/slug-legit",
      documentNumber: "RES-MATCH-8",
    };

    const results = reconcileCitationsWithEvidence([citation], [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined(); // Fallback to documentNumber is prohibited
  });

  // Scenario 9: URL y documentNumber con slugs canónicos diferentes -> UNVERIFIED_CLAIM
  it("Scenario 9. returns UNVERIFIED_CLAIM when URL and documentNumber assert conflicting canonical slugs", () => {
    const itemAlpha = createSyntheticEvidenceItem({ canonicalSlug: "slug-alpha" });
    const itemBeta = createSyntheticEvidenceItem({ canonicalSlug: "slug-beta" });

    // URL asserts slug-alpha, documentNumber asserts slug-beta
    const citation = {
      title: "Conflicting Slugs Citation",
      url: "https://www.buholex.com/jurisprudencia/slug-alpha",
      documentNumber: "slug-beta",
    };

    const results = reconcileCitationsWithEvidence([citation], [itemAlpha, itemBeta]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // Scenario 10: Duplicados conflictivos: rechazo independiente del orden
  it("Scenario 10. ensures conflicting duplicated slugs are poisoned and rejected independently of input order", () => {
    const item1 = createSyntheticEvidenceItem({
      canonicalSlug: "slug-conflicted-10",
      caseNumber: "EXP-ALPHA",
    });
    const item2 = createSyntheticEvidenceItem({
      canonicalSlug: "slug-conflicted-10",
      caseNumber: "EXP-BETA", // Conflicting
    });

    const citation = {
      title: "Conflicted Slug Citation",
      url: "https://www.buholex.com/jurisprudencia/slug-conflicted-10",
    };

    const res1 = reconcileCitationsWithEvidence([citation], [item1, item2]);
    const res2 = reconcileCitationsWithEvidence([citation], [item2, item1]);

    expect(res1[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(res1[0]?.provenance).toBeUndefined();

    expect(res2[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(res2[0]?.provenance).toBeUndefined();

    expect(res1).toEqual(res2);
  });

  // =========================================================================
  // Additional Regression Tests A - I
  // =========================================================================

  // Test A: Slug A + expediente B, ambas en retrievedEvidence -> UNVERIFIED_CLAIM, nunca B
  it("Test A. strictly fails to UNVERIFIED_CLAIM when citation combines slug of sentence A with caseNumber of sentence B (zero fallback to B)", () => {
    const itemA = createSyntheticEvidenceItem({
      canonicalSlug: "slug-sentence-a",
      caseNumber: "EXP-00001-2020",
      title: "Sentence A on Labor Law",
    });
    const itemB = createSyntheticEvidenceItem({
      canonicalSlug: "slug-sentence-b",
      caseNumber: "EXP-00002-2020",
      title: "Sentence B on Administrative Law",
    });

    const contradictoryCitation = {
      title: "Sentence A on Labor Law",
      url: "https://www.buholex.com/jurisprudencia/slug-sentence-a",
      documentNumber: "EXP-00002-2020",
    };

    const results = reconcileCitationsWithEvidence([contradictoryCitation], [itemA, itemB]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // Test B: Slug inexistente + expediente coincidente -> UNVERIFIED_CLAIM, sin fallback
  it("Test B. strictly fails to UNVERIFIED_CLAIM when citation has nonexistent slug even if documentNumber matches a record in evidence", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-real-existing",
      caseNumber: "EXP-00010-2020",
      resolutionNumber: "RES-00010",
      issuedAt: "2020-05-10T00:00:00Z",
    });

    const citationWithNonexistentSlug = {
      title: "Case 10",
      url: "https://www.buholex.com/jurisprudencia/slug-ghost-nonexistent",
      documentNumber: "RES-00010",
    };

    const results = reconcileCitationsWithEvidence([citationWithNonexistentSlug], [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // Test C: Dominio ajeno con slug real -> UNVERIFIED_CLAIM
  it("Test C. rejects canonical slug extraction from alien/unauthorized domain", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-legitimate-case",
    });

    const citationFromAlienDomain = {
      title: "Claim citing path on alien domain",
      url: "https://alien-unauthorized-domain.test/jurisprudencia/slug-legitimate-case",
    };

    const results = reconcileCitationsWithEvidence([citationFromAlienDomain], [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
    expect(results[0]?.url).toBe("https://alien-unauthorized-domain.test/jurisprudencia/slug-legitimate-case");
  });

  // Test D: Duplicados contradictorios en retrievedEvidence -> UNVERIFIED_CLAIM, slug envenenado
  it("Test D. poisons conflicting duplicated slugs and fails closed without picking first candidate", () => {
    const item1 = createSyntheticEvidenceItem({
      canonicalSlug: "slug-conflicted",
      caseNumber: "EXP-00001-2020",
    });
    const item2 = createSyntheticEvidenceItem({
      canonicalSlug: "slug-conflicted",
      caseNumber: "EXP-99999-2024",
    });

    const citation = {
      title: "Case targeting conflicted slug",
      url: "https://www.buholex.com/jurisprudencia/slug-conflicted",
    };

    const results = reconcileCitationsWithEvidence([citation], [item1, item2]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // Test E: Duplicados equivalentes -> MATCHED_PUBLIC_RECORD
  it("Test E. permits identical/equivalent duplicate evidence records without conflict", () => {
    const item1 = createSyntheticEvidenceItem({
      canonicalSlug: "slug-clean-dup",
      caseNumber: "EXP-00010-2020",
      resolutionNumber: "RES-10",
      institutionName: "Tribunal Ficticio",
      issuedAt: "2020-05-10T00:00:00Z",
    });
    const item2 = createSyntheticEvidenceItem({
      canonicalSlug: "slug-clean-dup",
      caseNumber: "EXP-00010-2020",
      resolutionNumber: "RES-10",
      institutionName: "Tribunal Ficticio",
      issuedAt: "2020-05-10T00:00:00Z",
    });

    const citation = {
      title: "Resolution",
      url: "https://www.buholex.com/jurisprudencia/slug-clean-dup",
    };

    const results = reconcileCitationsWithEvidence([citation], [item1, item2]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(results[0]?.provenance?.canonicalSlug).toBe("slug-clean-dup");
  });

  // Test F: Conflicto independiente del orden de entrada
  it("Test F. ensures contradictory duplicate conflict detection is completely independent of entry order", () => {
    const itemAlpha = createSyntheticEvidenceItem({
      canonicalSlug: "slug-order-test",
      caseNumber: "EXP-ALPHA-2020",
    });
    const itemBeta = createSyntheticEvidenceItem({
      canonicalSlug: "slug-order-test",
      caseNumber: "EXP-BETA-2024",
    });

    const citation = {
      title: "Order Test Citation",
      url: "https://www.buholex.com/jurisprudencia/slug-order-test",
    };

    const resForward = reconcileCitationsWithEvidence([citation], [itemAlpha, itemBeta]);
    const resReversed = reconcileCitationsWithEvidence([citation], [itemBeta, itemAlpha]);

    expect(resForward[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(resForward[0]?.provenance).toBeUndefined();

    expect(resReversed[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(resReversed[0]?.provenance).toBeUndefined();

    expect(resForward).toEqual(resReversed);
  });

  // Test G: Expediente único en resultado, pero sin resolución específica -> UNVERIFIED_CLAIM
  it("Test G. strictly fails closed to UNVERIFIED_CLAIM when an expediente is unique in evidence but citation lacks specific resolutionNumber", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-uncorroborated",
      caseNumber: "EXP-00777-2020",
      resolutionNumber: "RES-00777",
      title: "Resolución del Tribunal sobre Contrataciones del Estado",
    });

    // Citation provides ONLY the general caseNumber, not the specific resolutionNumber
    const uncorroboratedCitation = {
      title: "Generic Reference",
      documentNumber: "EXP-00777-2020",
    };

    const results = reconcileCitationsWithEvidence([uncorroboratedCitation], [item]);

    expect(results).toHaveLength(1);
    expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(results[0]?.provenance).toBeUndefined();
  });

  // Test H: Referencia a identificador específico de resolución -> MATCHED_PUBLIC_RECORD
  it("Test H. confirms MATCHED_PUBLIC_RECORD when citation matches specific resolutionNumber", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-corroborated-h",
      caseNumber: "EXP-00777-2020",
      resolutionNumber: "RES-FINAL-00777",
      institutionName: "Tribunal de Contrataciones",
      issuedAt: "2020-08-15T00:00:00Z",
    });

    const resWithSpecificId = reconcileCitationsWithEvidence(
      [{ title: "Resolution", documentNumber: "RES-FINAL-00777" }],
      [item]
    );
    expect(resWithSpecificId[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
    expect(resWithSpecificId[0]?.provenance?.canonicalSlug).toBe("slug-corroborated-h");
  });

  // Test I: Rechazo de referencias incompletas o contradictorias
  it("Test I. rejects matches when corroborating data contradicts evidence item", () => {
    const item = createSyntheticEvidenceItem({
      canonicalSlug: "slug-contradictory-i",
      caseNumber: "EXP-00777-2020",
      resolutionNumber: "RES-00777",
      institutionName: "Tribunal Constitucional",
      issuedAt: "2020-08-15T00:00:00Z",
    });

    // Matches resolutionNumber but contradicts institution (says Poder Judicial instead of Tribunal Constitucional)
    const resContradictorySource = reconcileCitationsWithEvidence(
      [{ title: "Resolution", documentNumber: "RES-00777", source: "Poder Judicial" }],
      [item]
    );
    expect(resContradictorySource[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(resContradictorySource[0]?.provenance).toBeUndefined();

    // Matches resolutionNumber but contradicts year (says 2024 instead of 2020)
    const resContradictoryYear = reconcileCitationsWithEvidence(
      [{ title: "Resolution", documentNumber: "RES-00777", year: 2024 }],
      [item]
    );
    expect(resContradictoryYear[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
    expect(resContradictoryYear[0]?.provenance).toBeUndefined();
  });

  // =========================================================================
  // EVII-04-COGNITIVE-02-C1-R3: Remediation Tests (Case A & Case B)
  // =========================================================================
  describe("R3 Remediation: Contradicción Documental (Case A)", () => {
    // 1. Slug válido de resolución A + documentNumber de resolución B -> UNVERIFIED_CLAIM sin procedencia
    it("fails closed to UNVERIFIED_CLAIM when citation has valid slug of resolution A but documentNumber of resolution B", () => {
      const itemA = createSyntheticEvidenceItem({
        canonicalSlug: "slug-res-a",
        caseNumber: "EXP-00100-2020",
        resolutionNumber: "RES-ALPHA-001",
        title: "Sentencia de la Sala Constitucional A",
      });
      const itemB = createSyntheticEvidenceItem({
        canonicalSlug: "slug-res-b",
        caseNumber: "EXP-00200-2021",
        resolutionNumber: "RES-BETA-002",
        title: "Sentencia de la Sala Constitucional B",
      });

      // Citation cites slug-res-a via URL, but asserts documentNumber of RES-BETA-002
      const contradictoryCitation = {
        title: "Sentencia de la Sala Constitucional A",
        url: "https://www.buholex.com/jurisprudencia/slug-res-a",
        documentNumber: "RES-BETA-002",
      };

      const results = reconcileCitationsWithEvidence([contradictoryCitation], [itemA, itemB]);
      expect(results).toHaveLength(1);
      expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(results[0]?.provenance).toBeUndefined();
    });

    // 2. Identificadores sin patrón numérico compuesto (e.g. "AUTO-FINAL" vs "SENTENCIA-PLENARIA")
    it("strictly flags contradiction for non-compound text identifiers without numeric sequences", () => {
      const item = createSyntheticEvidenceItem({
        canonicalSlug: "slug-auto-final",
        caseNumber: "EXP-ORDINARIO",
        resolutionNumber: "AUTO-FINAL",
        title: "Auto Final de Homologación",
      });

      // Citation targets slug-auto-final via URL, but asserts documentNumber "SENTENCIA-PLENARIA"
      const mismatchedCitation = {
        title: "Auto Final de Homologación",
        url: "https://www.buholex.com/jurisprudencia/slug-auto-final",
        documentNumber: "SENTENCIA-PLENARIA",
      };

      const results = reconcileCitationsWithEvidence([mismatchedCitation], [item]);
      expect(results).toHaveLength(1);
      expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(results[0]?.provenance).toBeUndefined();
    });

    // 3. Compatibilidad de formatos: preservación de ceros iniciales y variantes justificadas de expediente
    it("permits justified format variations (such as docket suffixes and leading zero matching) when semantically identical", () => {
      const item = createSyntheticEvidenceItem({
        canonicalSlug: "slug-tc-docket",
        caseNumber: "00025-2019-PI/TC",
        resolutionNumber: "00025-2019-PI",
        title: "Sentencia de Inconstitucionalidad",
      });

      // Citation with standard prefix under valid slug URL: compatible, not contradictory
      const resWithPrefix = reconcileCitationsWithEvidence(
        [{
          title: "Sentencia",
          url: "https://www.buholex.com/jurisprudencia/slug-tc-docket",
          documentNumber: "EXP-00025-2019-PI",
        }],
        [item]
      );
      expect(resWithPrefix[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(resWithPrefix[0]?.provenance?.canonicalSlug).toBe("slug-tc-docket");

      // Citation with docket full suffix under valid slug URL: compatible, not contradictory
      const resWithSuffix = reconcileCitationsWithEvidence(
        [{
          title: "Sentencia",
          url: "https://www.buholex.com/jurisprudencia/slug-tc-docket",
          documentNumber: "00025-2019-PI/TC",
        }],
        [item]
      );
      expect(resWithSuffix[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(resWithSuffix[0]?.provenance?.canonicalSlug).toBe("slug-tc-docket");

      // Direct resolution match without URL
      const resDirect = reconcileCitationsWithEvidence(
        [{ title: "Sentencia", documentNumber: "00025-2019-PI" }],
        [item]
      );
      expect(resDirect[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(resDirect[0]?.provenance?.canonicalSlug).toBe("slug-tc-docket");
    });

    // 4. Distinción estricta de números diferentes con estructura similar
    it("rejects distinct numbers even when sharing common prefixes or structure", () => {
      const item = createSyntheticEvidenceItem({
        canonicalSlug: "slug-strict-num",
        caseNumber: "EXP-00045-2020",
        resolutionNumber: "RES-00045-2020",
        title: "Resolución de Prueba 45",
      });

      const resDifferentNum = reconcileCitationsWithEvidence(
        [{
          title: "Resolución de Prueba 45",
          url: "https://www.buholex.com/jurisprudencia/slug-strict-num",
          documentNumber: "RES-00046-2020",
        }],
        [item]
      );
      expect(resDifferentNum[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(resDifferentNum[0]?.provenance).toBeUndefined();
    });
  });

  describe("R3 Remediation: Duplicados Documentales (Case B)", () => {
    // 1. Mismo slug, distinto título material -> UNVERIFIED_CLAIM (slug envenenado)
    it("poisons slug and returns UNVERIFIED_CLAIM when duplicates have materially different titles", () => {
      const item1 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-title-conflict",
        title: "Resolución sobre Régimen Disciplinario de Notarios Públicos",
        caseNumber: "EXP-00100-2020",
        resolutionNumber: "RES-00100",
      });
      const item2 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-title-conflict",
        title: "Resolución sobre Despido Arbitrario e Indemnización Laboral",
        caseNumber: "EXP-00100-2020",
        resolutionNumber: "RES-00100",
      });

      const citation = {
        title: "Resolución sobre Régimen Disciplinario de Notarios Públicos",
        url: "https://www.buholex.com/jurisprudencia/slug-title-conflict",
      };

      const results = reconcileCitationsWithEvidence([citation], [item1, item2]);
      expect(results).toHaveLength(1);
      expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(results[0]?.provenance).toBeUndefined();
    });

    // 2. Mismo slug, distinta ruta canónica -> UNVERIFIED_CLAIM (slug envenenado)
    it("poisons slug and returns UNVERIFIED_CLAIM when duplicates have divergent canonical paths", () => {
      const item1 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-path-conflict",
        canonicalPath: "/jurisprudencia/tc/slug-path-conflict",
        title: "Resolución Idéntica",
      });
      const item2 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-path-conflict",
        canonicalPath: "/jurisprudencia/pj/slug-path-conflict",
        title: "Resolución Idéntica",
      });

      const citation = {
        title: "Resolución Idéntica",
        url: "https://www.buholex.com/jurisprudencia/slug-path-conflict",
      };

      const results = reconcileCitationsWithEvidence([citation], [item1, item2]);
      expect(results).toHaveLength(1);
      expect(results[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(results[0]?.provenance).toBeUndefined();
    });

    // 3. Duplicados equivalentes con diferencias cosméticas (acentos, mayúsculas, signos de puntuación) -> MATCHED_PUBLIC_RECORD
    it("permits equivalent duplicates with harmless cosmetic title differences (accents, casing, punctuation)", () => {
      const item1 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-cosmetic-title",
        title: "Resolución N° 012-2021: Procedimiento Administrativo Sancionador.",
        caseNumber: "EXP-00012-2021",
        resolutionNumber: "RES-012",
      });
      const item2 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-cosmetic-title",
        title: "resolucion n 012 2021 procedimiento administrativo sancionador",
        caseNumber: "EXP-00012-2021",
        resolutionNumber: "RES-012",
      });

      const citation = {
        title: "Resolución N° 012-2021",
        url: "https://www.buholex.com/jurisprudencia/slug-cosmetic-title",
      };

      const results = reconcileCitationsWithEvidence([citation], [item1, item2]);
      expect(results).toHaveLength(1);
      expect(results[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(results[0]?.provenance?.canonicalSlug).toBe("slug-cosmetic-title");
    });

    // 4. Inversión del orden de entrada en duplicados conflictivos produce resultado determinista e idéntico
    it("ensures conflict detection for materially different titles or paths is completely deterministic regardless of entry order", () => {
      const itemAlpha = createSyntheticEvidenceItem({
        canonicalSlug: "slug-order-dup",
        canonicalPath: "/jurisprudencia/path-a",
        title: "Materia Constitucional",
      });
      const itemBeta = createSyntheticEvidenceItem({
        canonicalSlug: "slug-order-dup",
        canonicalPath: "/jurisprudencia/path-b",
        title: "Materia Civil y Comercial",
      });

      const citation = {
        title: "Consulta Jurisprudencial",
        url: "https://www.buholex.com/jurisprudencia/slug-order-dup",
      };

      const forward = reconcileCitationsWithEvidence([citation], [itemAlpha, itemBeta]);
      const reversed = reconcileCitationsWithEvidence([citation], [itemBeta, itemAlpha]);

      expect(forward[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(forward[0]?.provenance).toBeUndefined();
      expect(reversed[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(reversed[0]?.provenance).toBeUndefined();

      expect(forward).toEqual(reversed);
    });
  });

  // =========================================================================
  // EVII-04-COGNITIVE-02-C1-R4: Remediation Tests (Prefixes & Determinism)
  // =========================================================================
  describe("EVII-04-COGNITIVE-02-C1-R4: Document class equivalence and duplicate determinism", () => {
    // A. AUTO-00025-2020 frente a SENTENCIA-00025-2020: incompatibles
    it("A. strictly rejects match when citation asserts AUTO but evidence record is SENTENCIA despite identical numeric sequences", () => {
      const item = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4-sentencia",
        caseNumber: "EXP-00100-2020",
        resolutionNumber: "SENTENCIA-00025-2020",
        title: "Sentencia de Fondo de Garantías Constitucionales",
      });

      // 1. Citation cites slug via URL but asserts contradictory document class AUTO
      const resWithSlug = reconcileCitationsWithEvidence(
        [{
          title: "Sentencia de Fondo",
          url: "https://www.buholex.com/jurisprudencia/slug-r4-sentencia",
          documentNumber: "AUTO-00025-2020",
        }],
        [item]
      );
      expect(resWithSlug[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(resWithSlug[0]?.provenance).toBeUndefined();

      // 2. Citation matches by resolutionNumber without URL: AUTO must not match SENTENCIA
      const resWithoutSlug = reconcileCitationsWithEvidence(
        [{
          title: "Resolución",
          documentNumber: "AUTO-00025-2020",
        }],
        [item]
      );
      expect(resWithoutSlug[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(resWithoutSlug[0]?.provenance).toBeUndefined();
    });

    // B. RES-001 frente a EXP-001: no equivalentes automáticamente
    it("B. strictly rejects match when citation asserts EXP-001 but evidence resolution is RES-001", () => {
      const item = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4-res-exp",
        caseNumber: "EXP-00999-2020",
        resolutionNumber: "RES-001",
        title: "Resolución Administrativa",
      });

      // 1. Citation targets slug via URL but asserts EXP-001 (which does not match case EXP-999 or resolution RES-001)
      const resWithSlug = reconcileCitationsWithEvidence(
        [{
          title: "Resolución Administrativa",
          url: "https://www.buholex.com/jurisprudencia/slug-r4-res-exp",
          documentNumber: "EXP-001",
        }],
        [item]
      );
      expect(resWithSlug[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(resWithSlug[0]?.provenance).toBeUndefined();

      // 2. Citation without slug asserts EXP-001: must NOT match resolution RES-001
      const resWithoutSlug = reconcileCitationsWithEvidence(
        [{
          title: "Resolución Administrativa",
          documentNumber: "EXP-001",
        }],
        [item]
      );
      expect(resWithoutSlug[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(resWithoutSlug[0]?.provenance).toBeUndefined();
    });

    // C. Identificadores de igual clase con variantes ortográficas justificadas: preservar compatibilidad
    it("C. preserves compatibility for justified orthographic variations and abbreviations within the same document class", () => {
      const itemResolucion = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4-ortho-res",
        caseNumber: "EXP-00100-2020",
        resolutionNumber: "RES-00500",
        title: "Resolución de Prueba 500",
      });
      const itemAuto = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4-ortho-auto",
        caseNumber: "EXP-00200-2020",
        resolutionNumber: "AUTO-00025-2020",
        title: "Auto de Homologación",
      });
      const itemSentencia = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4-ortho-sent",
        caseNumber: "EXP-00300-2020",
        resolutionNumber: "SENTENCIA-00025-2020",
        title: "Sentencia de Inconstitucionalidad",
      });
      const itemExpediente = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4-ortho-exp",
        caseNumber: "EXPEDIENTE-00400-2020",
        resolutionNumber: "RES-00400",
        title: "Resolución de Expediente Extenso",
      });

      // RESOLUCION-00500 matches RES-00500
      const resResol = reconcileCitationsWithEvidence(
        [{ title: "Resolución", documentNumber: "RESOLUCION-00500" }],
        [itemResolucion]
      );
      expect(resResol[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(resResol[0]?.provenance?.canonicalSlug).toBe("slug-r4-ortho-res");

      // AUT-00025-2020 matches AUTO-00025-2020
      const resAut = reconcileCitationsWithEvidence(
        [{ title: "Auto", documentNumber: "AUT-00025-2020" }],
        [itemAuto]
      );
      expect(resAut[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(resAut[0]?.provenance?.canonicalSlug).toBe("slug-r4-ortho-auto");

      // SENT-00025-2020 matches SENTENCIA-00025-2020
      const resSent = reconcileCitationsWithEvidence(
        [{ title: "Sentencia", documentNumber: "SENT-00025-2020" }],
        [itemSentencia]
      );
      expect(resSent[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(resSent[0]?.provenance?.canonicalSlug).toBe("slug-r4-ortho-sent");

      // EXP-00400-2020 under slug URL matches EXPEDIENTE-00400-2020
      const resExp = reconcileCitationsWithEvidence(
        [{
          title: "Expediente",
          url: "https://www.buholex.com/jurisprudencia/slug-r4-ortho-exp",
          documentNumber: "EXP-00400-2020",
        }],
        [itemExpediente]
      );
      expect(resExp[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(resExp[0]?.provenance?.canonicalSlug).toBe("slug-r4-ortho-exp");
    });

    // D. Ceros iniciales: preservación estricta
    it("D. strictly preserves leading zeros and rejects truncated or different numeric sequences", () => {
      const item = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4-zeros",
        caseNumber: "EXP-00025-2019",
        resolutionNumber: "RES-00025-2019",
      });

      // Truncated leading zeros (RES-25-2019 vs RES-00025-2019) fails closed
      const resTruncated = reconcileCitationsWithEvidence(
        [{
          title: "Resolución",
          url: "https://www.buholex.com/jurisprudencia/slug-r4-zeros",
          documentNumber: "RES-25-2019",
        }],
        [item]
      );
      expect(resTruncated[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(resTruncated[0]?.provenance).toBeUndefined();

      // Additional zero (RES-000025-2019 vs RES-00025-2019) fails closed
      const resExtraZero = reconcileCitationsWithEvidence(
        [{
          title: "Resolución",
          url: "https://www.buholex.com/jurisprudencia/slug-r4-zeros",
          documentNumber: "RES-000025-2019",
        }],
        [item]
      );
      expect(resExtraZero[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(resExtraZero[0]?.provenance).toBeUndefined();
    });

    // E. Duplicados equivalentes con títulos cosméticamente diferentes: invertir orden y exigir igualdad de DTO completo
    it("E. ensures equivalent duplicates with cosmetic title differences produce identical full DTOs regardless of input order", () => {
      const item1 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4-cosmetic-order",
        title: "Resolución N° 012-2021: Procedimiento Administrativo Sancionador.",
        caseNumber: "EXP-00012-2021",
        resolutionNumber: "RES-012",
        publicSourceUrl: "https://example.test/res-012-canonical",
      });
      const item2 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4-cosmetic-order",
        title: "resolucion n 012 2021 procedimiento administrativo sancionador",
        caseNumber: "EXP-00012-2021",
        resolutionNumber: "RES-012",
        publicSourceUrl: "https://example.test/res-012-canonical",
      });

      const citation = {
        title: "Resolución N° 012-2021",
        url: "https://www.buholex.com/jurisprudencia/slug-r4-cosmetic-order",
      };

      const forwardResults = reconcileCitationsWithEvidence([citation], [item1, item2]);
      const reversedResults = reconcileCitationsWithEvidence([citation], [item2, item1]);

      expect(forwardResults).toHaveLength(1);
      expect(reversedResults).toHaveLength(1);

      expect(forwardResults[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(reversedResults[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");

      // Strict full DTO equality between forward and reversed executions
      expect(forwardResults[0]).toEqual(reversedResults[0]);
      expect(forwardResults[0]?.provenance).toBeDefined();
      expect(reversedResults[0]?.provenance).toBeDefined();
      expect(forwardResults[0]?.provenance).toEqual(reversedResults[0]?.provenance);
      expect(forwardResults).toEqual(reversedResults);
    });

    // F. Duplicados materialmente distintos: UNVERIFIED_CLAIM sin provenance
    it("F. strictly marks conflictedSlugs and returns UNVERIFIED_CLAIM without provenance for materially divergent duplicates", () => {
      const item1 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4-material-divergence",
        title: "Demanda de Hábeas Corpus contra Sentencia Penal",
        caseNumber: "EXP-00100-2020",
        resolutionNumber: "RES-00100",
      });
      const item2 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4-material-divergence",
        title: "Proceso de Amparo en Materia Tributaria y Cobranza Coactiva",
        caseNumber: "EXP-00100-2020",
        resolutionNumber: "RES-00100",
      });

      const citation = {
        title: "Demanda de Hábeas Corpus",
        url: "https://www.buholex.com/jurisprudencia/slug-r4-material-divergence",
      };

      const forward = reconcileCitationsWithEvidence([citation], [item1, item2]);
      const reversed = reconcileCitationsWithEvidence([citation], [item2, item1]);

      expect(forward[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(forward[0]?.provenance).toBeUndefined();

      expect(reversed[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(reversed[0]?.provenance).toBeUndefined();

      expect(forward).toEqual(reversed);
    });
  });

  // =========================================================================
  // EVII-04-COGNITIVE-02-C1-R4-D1: Deterministic Tie-Breaker Completeness
  // =========================================================================
  describe("EVII-04-COGNITIVE-02-C1-R4-D1: Deterministic Tie-Breaker Completeness", () => {
    // 3.A. Duplicates sharing slug, title, path, and URL but differing in issuedAt time on the same day
    it("3.A. guarantees deep DTO equality when duplicates share title and path but differ in issuedAt time within the same day", () => {
      const itemEarly = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4d1-issued-time",
        canonicalPath: "/jurisprudencia/slug-r4d1-issued-time",
        title: "Resolución del Tribunal Constitucional sobre Hábeas Data",
        caseNumber: "EXP-00050-2021",
        resolutionNumber: "RES-00050",
        institutionName: "Tribunal Constitucional",
        issuingBody: "Sala Primera",
        issuedAt: "2021-08-15T09:30:00Z",
        publicSourceUrl: "https://example.test/source-url",
      });
      const itemLate = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4d1-issued-time",
        canonicalPath: "/jurisprudencia/slug-r4d1-issued-time",
        title: "Resolución del Tribunal Constitucional sobre Hábeas Data",
        caseNumber: "EXP-00050-2021",
        resolutionNumber: "RES-00050",
        institutionName: "Tribunal Constitucional",
        issuingBody: "Sala Primera",
        issuedAt: "2021-08-15T18:45:00Z",
        publicSourceUrl: "https://example.test/source-url",
      });

      const citation = {
        title: "Resolución del Tribunal Constitucional",
        url: "https://www.buholex.com/jurisprudencia/slug-r4d1-issued-time",
      };

      const forward = reconcileCitationsWithEvidence([citation], [itemEarly, itemLate]);
      const reversed = reconcileCitationsWithEvidence([citation], [itemLate, itemEarly]);

      expect(forward[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(reversed[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(forward[0]?.provenance).toBeDefined();
      expect(reversed[0]?.provenance).toBeDefined();
      expect(forward[0]?.provenance?.issuedAt).toBe("2021-08-15T09:30:00Z");
      expect(reversed[0]?.provenance?.issuedAt).toBe("2021-08-15T09:30:00Z");
      expect(forward).toEqual(reversed);
    });

    // 3.B. Duplicates differing in cosmetic representation of institutionName
    it("3.B. guarantees deep DTO equality when duplicates differ in cosmetic representation of institutionName", () => {
      const itemA = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4d1-inst-name",
        canonicalPath: "/jurisprudencia/slug-r4d1-inst-name",
        title: "Resolución Administrativa Ficticia",
        caseNumber: "EXP-00060-2021",
        resolutionNumber: "RES-00060",
        institutionName: "Tribunal de Fiscalización Laboral",
        issuingBody: "Primera Sala",
        issuedAt: "2021-09-01T12:00:00Z",
        publicSourceUrl: "https://example.test/source-url",
      });
      const itemB = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4d1-inst-name",
        canonicalPath: "/jurisprudencia/slug-r4d1-inst-name",
        title: "Resolución Administrativa Ficticia",
        caseNumber: "EXP-00060-2021",
        resolutionNumber: "RES-00060",
        institutionName: "tribunal de fiscalizacion laboral",
        issuingBody: "Primera Sala",
        issuedAt: "2021-09-01T12:00:00Z",
        publicSourceUrl: "https://example.test/source-url",
      });

      const citation = {
        title: "Resolución Administrativa",
        url: "https://www.buholex.com/jurisprudencia/slug-r4d1-inst-name",
      };

      const forward = reconcileCitationsWithEvidence([citation], [itemA, itemB]);
      const reversed = reconcileCitationsWithEvidence([citation], [itemB, itemA]);

      expect(forward[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(reversed[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(forward[0]?.provenance?.institutionName).toEqual(reversed[0]?.provenance?.institutionName);
      expect(forward).toEqual(reversed);
    });

    // 3.C. Duplicates differing in cosmetic representation of issuingBody
    it("3.C. guarantees deep DTO equality when duplicates differ in cosmetic representation of issuingBody", () => {
      const itemA = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4d1-issuing-body",
        canonicalPath: "/jurisprudencia/slug-r4d1-issuing-body",
        title: "Resolución del Tribunal Fiscal",
        caseNumber: "EXP-00070-2021",
        resolutionNumber: "RES-00070",
        institutionName: "Tribunal Fiscal",
        issuingBody: "Sala Especializada de Aduanas",
        issuedAt: "2021-10-10T12:00:00Z",
        publicSourceUrl: "https://example.test/source-url",
      });
      const itemB = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4d1-issuing-body",
        canonicalPath: "/jurisprudencia/slug-r4d1-issuing-body",
        title: "Resolución del Tribunal Fiscal",
        caseNumber: "EXP-00070-2021",
        resolutionNumber: "RES-00070",
        institutionName: "Tribunal Fiscal",
        issuingBody: "sala especializada de aduanas",
        issuedAt: "2021-10-10T12:00:00Z",
        publicSourceUrl: "https://example.test/source-url",
      });

      const citation = {
        title: "Resolución del Tribunal Fiscal",
        url: "https://www.buholex.com/jurisprudencia/slug-r4d1-issuing-body",
      };

      const forward = reconcileCitationsWithEvidence([citation], [itemA, itemB]);
      const reversed = reconcileCitationsWithEvidence([citation], [itemB, itemA]);

      expect(forward[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(reversed[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(forward[0]?.provenance?.issuingBody).toEqual(reversed[0]?.provenance?.issuingBody);
      expect(forward).toEqual(reversed);
    });

    // 3.D. Other DTO fields: caseNumber and resolutionNumber cosmetic representations (avoid accidental tie)
    it("3.D. guarantees deep DTO equality when duplicates differ in cosmetic representation of caseNumber or resolutionNumber", () => {
      const itemA = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4d1-cosmetic-case",
        canonicalPath: "/jurisprudencia/slug-r4d1-cosmetic-case",
        title: "Resolución Contenciosa",
        caseNumber: "EXP-00080-2021",
        resolutionNumber: "RES-00080",
        institutionName: "Corte Superior",
        issuingBody: "Sala Mixta",
        issuedAt: "2021-11-15T12:00:00Z",
        publicSourceUrl: "https://example.test/source-url",
      });
      const itemB = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4d1-cosmetic-case",
        canonicalPath: "/jurisprudencia/slug-r4d1-cosmetic-case",
        title: "Resolución Contenciosa",
        caseNumber: "exp-00080-2021",
        resolutionNumber: "res-00080",
        institutionName: "Corte Superior",
        issuingBody: "Sala Mixta",
        issuedAt: "2021-11-15T12:00:00Z",
        publicSourceUrl: "https://example.test/source-url",
      });

      const citation = {
        title: "Resolución Contenciosa",
        url: "https://www.buholex.com/jurisprudencia/slug-r4d1-cosmetic-case",
      };

      const forward = reconcileCitationsWithEvidence([citation], [itemA, itemB]);
      const reversed = reconcileCitationsWithEvidence([citation], [itemB, itemA]);

      expect(forward[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(reversed[0]?.evidenceMatchStatus).toBe("MATCHED_PUBLIC_RECORD");
      expect(forward[0]?.provenance?.caseNumber).toEqual(reversed[0]?.provenance?.caseNumber);
      expect(forward[0]?.provenance?.resolutionNumber).toEqual(reversed[0]?.provenance?.resolutionNumber);
      expect(forward).toEqual(reversed);
    });

    // 3.E. Incompatible duplicates: fails closed to UNVERIFIED_CLAIM without provenance regardless of order
    it("3.E. strictly retains conflictedSlugs and yields UNVERIFIED_CLAIM when duplicates differ in dates by different days", () => {
      const itemDay1 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4d1-incompatible-days",
        issuedAt: "2021-08-15T12:00:00Z",
      });
      const itemDay2 = createSyntheticEvidenceItem({
        canonicalSlug: "slug-r4d1-incompatible-days",
        issuedAt: "2021-08-16T12:00:00Z",
      });

      const citation = {
        title: "Resolución Incompatible",
        url: "https://www.buholex.com/jurisprudencia/slug-r4d1-incompatible-days",
      };

      const forward = reconcileCitationsWithEvidence([citation], [itemDay1, itemDay2]);
      const reversed = reconcileCitationsWithEvidence([citation], [itemDay2, itemDay1]);

      expect(forward[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(forward[0]?.provenance).toBeUndefined();
      expect(reversed[0]?.evidenceMatchStatus).toBe("UNVERIFIED_CLAIM");
      expect(reversed[0]?.provenance).toBeUndefined();
      expect(forward).toEqual(reversed);
    });
  });
});
