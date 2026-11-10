// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { PostgresJurisprudencePublicEvidenceAdapter } from "@/lib/jurisprudence/postgres-jurisprudence-public-evidence-adapter";
import { validateSafeUrl } from "@/lib/schemas/jurisprudence-evidence";
import type {
  JurisprudencePublicReadRepositoryContract,
} from "@/types/jurisprudence-evidence";
import type {
  JurisprudencePublicSearchItem,
  JurisprudencePublicSearchPage,
  JurisprudencePublicSearchQuery,
} from "@/types/jurisprudence-public-search-gateway";
import type { JurisprudencePublicProjectionDetail } from "@/types/jurisprudence";

class TestJurisprudencePublicReadRepository implements JurisprudencePublicReadRepositoryContract {
  searchMock: (query: JurisprudencePublicSearchQuery) => Promise<JurisprudencePublicSearchPage>;
  getBySlugMock: (slug: string) => Promise<JurisprudencePublicProjectionDetail | null>;

  constructor(handlers?: {
    search?: (query: JurisprudencePublicSearchQuery) => Promise<JurisprudencePublicSearchPage>;
    getBySlug?: (slug: string) => Promise<JurisprudencePublicProjectionDetail | null>;
  }) {
    this.searchMock =
      handlers?.search ??
      (async () => ({
        items: [],
        total: 0,
        page: 1,
        pageSize: 5,
        totalPages: 1,
      }));
    this.getBySlugMock = handlers?.getBySlug ?? (async () => null);
  }

  async search(query: JurisprudencePublicSearchQuery): Promise<JurisprudencePublicSearchPage> {
    return this.searchMock(query);
  }

  async getBySlug(slug: string): Promise<JurisprudencePublicProjectionDetail | null> {
    return this.getBySlugMock(slug);
  }
}

const fixedDate = new Date("2026-11-09T18:00:00.000Z");
const getFixedNow = () => fixedDate;

const sampleSearchItem: JurisprudencePublicSearchItem = {
  slug: "tc-00123-2024-pa",
  title: "Sentencia del Tribunal Constitucional sobre debido proceso",
  caseTitle: "Caso Juan Pérez vs. Ministerio de Justicia",
  caseNumber: "EXP-00123-2024-PA",
  resolutionNumber: "RES-001",
  resolutionType: "Sentencia",
  institutionName: "Tribunal Constitucional",
  issuingBody: "Pleno",
  matter: "Constitucional",
  issuedAt: "2024-05-15",
  summary: "Se declara fundada la demanda por vulneración al plazo razonable.",
  sourceName: "Boletín Oficial TC",
};

const sampleProjectionDetail: JurisprudencePublicProjectionDetail = {
  slug: "tc-00123-2024-pa",
  title: "Sentencia del Tribunal Constitucional sobre debido proceso",
  caseTitle: "Caso Juan Pérez vs. Ministerio de Justicia",
  caseNumber: "EXP-00123-2024-PA",
  resolutionNumber: "RES-001",
  resolutionType: "Sentencia",
  institutionName: "Tribunal Constitucional",
  issuingBody: "Pleno",
  matter: "Constitucional",
  issuedAt: "2024-05-15",
  summary: "Se declara fundada la demanda por vulneración al plazo razonable.",
  sourceName: "Boletín Oficial TC",
  officialHtmlUrl: "https://tc.gob.pe/jurisprudencia/2024/00123.html",
  officialPdfUrl: "https://tc.gob.pe/jurisprudencia/2024/00123.pdf",
};

describe("EVII-04-EVIDENCE-BRIDGE-E1-R1: PostgresJurisprudencePublicEvidenceAdapter", () => {
  describe("I. Successful match and metadata mapping", () => {
    it("maps public search items to typed evidence items with honest provenance", async () => {
      const repo = new TestJurisprudencePublicReadRepository({
        search: async (query) => {
          expect(query.text).toBe("debido proceso");
          expect(query.pageSize).toBe(5);
          return {
            items: [sampleSearchItem],
            total: 1,
            page: 1,
            pageSize: 5,
            totalPages: 1,
          };
        },
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
        getNow: getFixedNow,
      });

      const outcome = await adapter.searchEvidence({
        text: "debido proceso",
      });

      expect(outcome.status).toBe("success");
      if (outcome.status === "success") {
        expect(outcome.totalMatched).toBe(1);
        expect(outcome.retrievedAt).toBe("2026-11-09T18:00:00.000Z");
        expect(outcome.items).toHaveLength(1);

        const item = outcome.items[0];
        expect(item).toBeDefined();
        if (item) {
          expect(item.canonicalSlug).toBe("tc-00123-2024-pa");
          expect(item.canonicalPath).toBe("/jurisprudencia/tc-00123-2024-pa");
          expect(item.title).toBe(sampleSearchItem.title);
          expect(item.caseTitle).toBe(sampleSearchItem.caseTitle);
          expect(item.caseNumber).toBe(sampleSearchItem.caseNumber);
          expect(item.resolutionNumber).toBe("RES-001");
          expect(item.resolutionType).toBe("Sentencia");
          expect(item.institutionName).toBe("Tribunal Constitucional");
          expect(item.issuingBody).toBe("Pleno");
          expect(item.matter).toBe("Constitucional");
          expect(item.issuedAt).toBe("2024-05-15");
          expect(item.summary).toBe(sampleSearchItem.summary);
          expect(item.sourceName).toBe("Boletín Oficial TC");
          expect(item.publicSourceUrl).toBeNull();
          expect(item.retrievedAt).toBe("2026-11-09T18:00:00.000Z");

          // Honest provenance assertion
          expect(item.provenance.sourceKind).toBe("jurisprudencia_public_projection");
          expect(item.provenance.recordFoundInPublicProjection).toBe(true);
          expect(item.provenance.passageIndependentlyVerified).toBe(false);
          expect(item.provenance.legalClaimSupportedByPassage).toBe(false);
        }
      }
    });

    it("maps public projection detail by slug including safe official source URL", async () => {
      const repo = new TestJurisprudencePublicReadRepository({
        getBySlug: async (slug) => {
          expect(slug).toBe("tc-00123-2024-pa");
          return sampleProjectionDetail;
        },
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
        getNow: getFixedNow,
      });

      const outcome = await adapter.getEvidenceBySlug("tc-00123-2024-pa");

      expect(outcome.status).toBe("success");
      if (outcome.status === "success") {
        expect(outcome.retrievedAt).toBe("2026-11-09T18:00:00.000Z");
        expect(outcome.item.canonicalSlug).toBe("tc-00123-2024-pa");
        expect(outcome.item.canonicalPath).toBe("/jurisprudencia/tc-00123-2024-pa");
        expect(outcome.item.publicSourceUrl).toBe("https://tc.gob.pe/jurisprudencia/2024/00123.pdf");
        expect(outcome.item.provenance.recordFoundInPublicProjection).toBe(true);
        expect(outcome.item.provenance.passageIndependentlyVerified).toBe(false);
        expect(outcome.item.provenance.legalClaimSupportedByPassage).toBe(false);
      }
    });
  });

  describe("II. Search result slug validation and fail-closed behavior (R1 requirement)", () => {
    it("rejects invalid search-result slug with read_unavailable and never constructs malformed canonicalPath", async () => {
      const malformedSearchItem: JurisprudencePublicSearchItem = {
        ...sampleSearchItem,
        slug: "invalid_slug_with_underscores!",
      };

      const repo = new TestJurisprudencePublicReadRepository({
        search: async () => ({
          items: [malformedSearchItem],
          total: 1,
          page: 1,
          pageSize: 5,
          totalPages: 1,
        }),
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.searchEvidence({
        text: "debido proceso",
      });

      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.error).toContain("identificador canónico (slug) inválido");
        expect(outcome.cause).toContain("invalid_projection_slug");
      }
    });

    it("rejects search results containing path traversal attempts in slug", async () => {
      const traversalSearchItem: JurisprudencePublicSearchItem = {
        ...sampleSearchItem,
        slug: "../../etc/passwd",
      };

      const repo = new TestJurisprudencePublicReadRepository({
        search: async () => ({
          items: [traversalSearchItem],
          total: 1,
          page: 1,
          pageSize: 5,
          totalPages: 1,
        }),
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.searchEvidence({
        text: "debido proceso",
      });

      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.error).toContain("identificador canónico (slug) inválido");
      }
    });
  });

  describe("III. Detail slug validation and mismatch rejection (R1 requirement)", () => {
    it("rejects invalid slug returned by repository.getBySlug with read_unavailable", async () => {
      const malformedDetail: JurisprudencePublicProjectionDetail = {
        ...sampleProjectionDetail,
        slug: "MALFORMED_UPPERCASE_SLUG",
      };

      const repo = new TestJurisprudencePublicReadRepository({
        getBySlug: async () => malformedDetail,
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.getEvidenceBySlug("tc-00123-2024-pa");

      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.error).toContain("identificador canónico (slug) inválido");
        expect(outcome.cause).toContain("invalid_projection_slug");
      }
    });

    it("rejects detail result when returned slug does not match requested canonical slug", async () => {
      const mismatchedDetail: JurisprudencePublicProjectionDetail = {
        ...sampleProjectionDetail,
        slug: "tc-00999-2024-pa",
      };

      const repo = new TestJurisprudencePublicReadRepository({
        getBySlug: async () => mismatchedDetail,
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.getEvidenceBySlug("tc-00123-2024-pa");

      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.error).toContain("no coincide con el identificador canónico solicitado");
        expect(outcome.cause).toContain("slug_mismatch");
      }
    });

    it("rejects invalid requested slug before executing repository query", async () => {
      let repoCalled = false;
      const repo = new TestJurisprudencePublicReadRepository({
        getBySlug: async () => {
          repoCalled = true;
          return sampleProjectionDetail;
        },
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.getEvidenceBySlug("INVALID_SLUG_FORMAT");
      expect(repoCalled).toBe(false);
      expect(outcome.status).toBe("invalid_slug");
    });
  });

  describe("IV. Safe URL validation rules (R1 requirement)", () => {
    it("preserves valid absolute HTTP and HTTPS URLs", () => {
      expect(validateSafeUrl("https://tc.gob.pe/jurisprudencia/2024/00123.pdf")).toBe(
        "https://tc.gob.pe/jurisprudencia/2024/00123.pdf"
      );
      expect(validateSafeUrl("http://tc.gob.pe/jurisprudencia/2024/00123.html")).toBe(
        "http://tc.gob.pe/jurisprudencia/2024/00123.html"
      );
      expect(validateSafeUrl("https://tc.gob.pe/search?query=tutela%20procesal")).toBe(
        "https://tc.gob.pe/search?query=tutela%20procesal"
      );
    });

    it("rejects javascript:, data:, and file: URLs", () => {
      expect(validateSafeUrl("javascript:alert('xss')")).toBeNull();
      expect(validateSafeUrl("javascript://alert(1)")).toBeNull();
      expect(validateSafeUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
      expect(validateSafeUrl("data:application/pdf;base64,AAAA")).toBeNull();
      expect(validateSafeUrl("file:///etc/passwd")).toBeNull();
      expect(validateSafeUrl("file://localhost/C:/boot.ini")).toBeNull();
    });

    it("rejects protocol-relative URLs", () => {
      expect(validateSafeUrl("//tc.gob.pe/jurisprudencia/00123.pdf")).toBeNull();
      expect(validateSafeUrl("//attacker.com/malicious.pdf")).toBeNull();
    });

    it("rejects embedded ASCII whitespace (spaces, tabs, newlines, carriage returns)", () => {
      expect(validateSafeUrl("https://tc.gob.pe/foo bar.pdf")).toBeNull();
      expect(validateSafeUrl("https://tc.gob.pe/foo\tbar.pdf")).toBeNull();
      expect(validateSafeUrl("https://tc.gob.pe/foo\nbar.pdf")).toBeNull();
      expect(validateSafeUrl("https://tc.gob.pe/foo\rbar.pdf")).toBeNull();
      expect(validateSafeUrl("https://tc.gob.pe/\x0Bbar.pdf")).toBeNull();
      expect(validateSafeUrl("https://tc.gob.pe/\x0Cbar.pdf")).toBeNull();
    });

    it("rejects embedded ASCII control characters (0x00-0x1F) and ASCII DEL (0x7F)", () => {
      expect(validateSafeUrl("https://tc.gob.pe/foo\x00bar.pdf")).toBeNull();
      expect(validateSafeUrl("https://tc.gob.pe/foo\x07bar.pdf")).toBeNull();
      expect(validateSafeUrl("https://tc.gob.pe/foo\x1Bbar.pdf")).toBeNull();
      expect(validateSafeUrl("https://tc.gob.pe/foo\x7Fbar.pdf")).toBeNull();
    });

    it("rejects URLs exceeding 1024 characters", () => {
      const longUrl = "https://tc.gob.pe/" + "a".repeat(1015);
      expect(longUrl.length).toBe(1033);
      expect(validateSafeUrl(longUrl)).toBeNull();

      const maxValidUrl = "https://tc.gob.pe/" + "a".repeat(1005);
      expect(maxValidUrl.length).toBe(1023);
      expect(validateSafeUrl(maxValidUrl)).toBe(maxValidUrl);
    });

    it("rejects malformed URLs, empty strings, null, and undefined", () => {
      expect(validateSafeUrl("")).toBeNull();
      expect(validateSafeUrl("   ")).toBeNull();
      expect(validateSafeUrl(null)).toBeNull();
      expect(validateSafeUrl(undefined)).toBeNull();
      expect(validateSafeUrl("not-a-url")).toBeNull();
      expect(validateSafeUrl("https://")).toBeNull();
      expect(validateSafeUrl("https://:invalid")).toBeNull();
    });

    it("sanitizes unsafe external URL in adapter getEvidenceBySlug without failing valid record read", async () => {
      const detailWithUnsafeUrl: JurisprudencePublicProjectionDetail = {
        ...sampleProjectionDetail,
        officialPdfUrl: "javascript:alert('xss')",
        officialHtmlUrl: "data:text/html,<script>alert(1)</script>",
      };

      const repo = new TestJurisprudencePublicReadRepository({
        getBySlug: async () => detailWithUnsafeUrl,
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
        getNow: getFixedNow,
      });

      const outcome = await adapter.getEvidenceBySlug("tc-00123-2024-pa");
      expect(outcome.status).toBe("success");
      if (outcome.status === "success") {
        expect(outcome.item.canonicalSlug).toBe("tc-00123-2024-pa");
        expect(outcome.item.canonicalPath).toBe("/jurisprudencia/tc-00123-2024-pa");
        expect(outcome.item.publicSourceUrl).toBeNull();
      }
    });
  });

  describe("V. Multiple public matches and result limit", () => {
    it("respects requested maxResults within bounds (1-20)", async () => {
      let capturedPageSize = 0;
      const repo = new TestJurisprudencePublicReadRepository({
        search: async (query) => {
          capturedPageSize = query.pageSize;
          return {
            items: [
              sampleSearchItem,
              { ...sampleSearchItem, slug: "tc-00124-2024-pa", caseNumber: "EXP-00124-2024-PA" },
              { ...sampleSearchItem, slug: "tc-00125-2024-pa", caseNumber: "EXP-00125-2024-PA" },
            ],
            total: 3,
            page: 1,
            pageSize: query.pageSize,
            totalPages: 1,
          };
        },
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
        getNow: getFixedNow,
      });

      const outcome = await adapter.searchEvidence({
        text: "tutela procesal",
        maxResults: 3,
      });

      expect(capturedPageSize).toBe(3);
      expect(outcome.status).toBe("success");
      if (outcome.status === "success") {
        expect(outcome.items).toHaveLength(3);
        expect(outcome.totalMatched).toBe(3);
      }
    });

    it("rejects maxResults outside allowed bounds (> 20)", async () => {
      const repo = new TestJurisprudencePublicReadRepository();
      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.searchEvidence({
        text: "tutela procesal",
        maxResults: 25,
      });

      expect(outcome.status).toBe("invalid_query");
    });
  });

  describe("VI. Empty result handling and pagination consistency", () => {
    it("returns explicit empty status when BOTH total and items.length are zero", async () => {
      const repo = new TestJurisprudencePublicReadRepository({
        search: async () => ({
          items: [],
          total: 0,
          page: 1,
          pageSize: 5,
          totalPages: 1,
        }),
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
        getNow: getFixedNow,
      });

      const outcome = await adapter.searchEvidence({
        text: "termino inexistente xyz999",
      });

      expect(outcome.status).toBe("empty");
      if (outcome.status === "empty") {
        expect(outcome.items).toEqual([]);
        expect(outcome.totalMatched).toBe(0);
        expect(outcome.retrievedAt).toBe("2026-11-09T18:00:00.000Z");
      }
    });

    it("returns read_unavailable when total > 0 but items array is empty (contradictory metadata)", async () => {
      const repo = new TestJurisprudencePublicReadRepository({
        search: async () => ({
          items: [],
          total: 5,
          page: 1,
          pageSize: 5,
          totalPages: 1,
        }),
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.searchEvidence({
        text: "debido proceso",
      });

      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.error).toContain("metadatos de paginación contradictorios");
        expect(outcome.cause).toContain("inconsistent_pagination_metadata");
        expect(outcome.cause).toContain("total=5");
        expect(outcome.cause).toContain("itemsCount=0");
      }
    });

    it("returns read_unavailable when total === 0 but items array is non-empty (contradictory metadata)", async () => {
      const repo = new TestJurisprudencePublicReadRepository({
        search: async () => ({
          items: [sampleSearchItem],
          total: 0,
          page: 1,
          pageSize: 5,
          totalPages: 1,
        }),
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.searchEvidence({
        text: "debido proceso",
      });

      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.error).toContain("metadatos de paginación contradictorios");
        expect(outcome.cause).toContain("inconsistent_pagination_metadata");
        expect(outcome.cause).toContain("total=0");
        expect(outcome.cause).toContain("itemsCount=1");
      }
    });

    it("returns read_unavailable when total is less than items.length (contradictory metadata)", async () => {
      const repo = new TestJurisprudencePublicReadRepository({
        search: async () => ({
          items: [
            sampleSearchItem,
            { ...sampleSearchItem, slug: "tc-00124-2024-pa" },
          ],
          total: 1,
          page: 1,
          pageSize: 5,
          totalPages: 1,
        }),
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.searchEvidence({
        text: "debido proceso",
      });

      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.error).toContain("metadatos de paginación contradictorios");
        expect(outcome.cause).toContain("inconsistent_pagination_metadata");
      }
    });
  });

  describe("VII. Invalid query handling", () => {
    it("returns invalid_query when query has neither text nor filters", async () => {
      const repo = new TestJurisprudencePublicReadRepository();
      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.searchEvidence({});
      expect(outcome.status).toBe("invalid_query");
      if (outcome.status === "invalid_query") {
        expect(outcome.error).toContain("Debe especificar al menos un criterio");
      }
    });

    it("returns invalid_query when text is shorter than 2 characters", async () => {
      const repo = new TestJurisprudencePublicReadRepository();
      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.searchEvidence({ text: "a" });
      expect(outcome.status).toBe("invalid_query");
    });

    it("returns invalid_query when issuedFrom is after issuedTo", async () => {
      const repo = new TestJurisprudencePublicReadRepository();
      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.searchEvidence({
        filters: {
          issuedFrom: "2024-12-31",
          issuedTo: "2024-01-01",
        },
      });

      expect(outcome.status).toBe("invalid_query");
      if (outcome.status === "invalid_query") {
        expect(outcome.error).toContain("La fecha hasta debe ser igual o posterior");
      }
    });
  });

  describe("VIII. Missing optional metadata", () => {
    it("handles null resolutionNumber, summary, and URLs cleanly", async () => {
      const sparseDetail: JurisprudencePublicProjectionDetail = {
        slug: "tc-00999-2024-aa",
        title: "Resolución sin resumen",
        caseTitle: "Caso Sin Resumen",
        caseNumber: "EXP-00999-2024-AA",
        resolutionNumber: null,
        resolutionType: "Auto",
        institutionName: "Poder Judicial",
        issuingBody: "Sala Civil Permanente",
        matter: "Civil",
        issuedAt: "2024-02-10",
        summary: null,
        sourceName: "PJ",
        officialHtmlUrl: null,
        officialPdfUrl: null,
      };

      const repo = new TestJurisprudencePublicReadRepository({
        getBySlug: async () => sparseDetail,
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
        getNow: getFixedNow,
      });

      const outcome = await adapter.getEvidenceBySlug("tc-00999-2024-aa");

      expect(outcome.status).toBe("success");
      if (outcome.status === "success") {
        expect(outcome.item.resolutionNumber).toBeNull();
        expect(outcome.item.summary).toBeNull();
        expect(outcome.item.publicSourceUrl).toBeNull();
      }
    });
  });

  describe("IX. Repository read failure semantics", () => {
    it("does NOT silently convert repository search failure into empty result", async () => {
      const repo = new TestJurisprudencePublicReadRepository({
        search: async () => {
          throw new Error("Connection terminated unexpectedly (ECONNRESET)");
        },
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.searchEvidence({
        text: "debido proceso",
      });

      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.error).toContain("No fue posible consultar la proyección pública");
        expect(outcome.cause).toBe("evidence_connection_timeout");
      }
    });

    it("does NOT silently convert getBySlug failure into not_found", async () => {
      const repo = new TestJurisprudencePublicReadRepository({
        getBySlug: async () => {
          throw new Error("canceling statement due to statement timeout (57014)");
        },
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
      });

      const outcome = await adapter.getEvidenceBySlug("tc-00123-2024-pa");

      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.error).toContain("No fue posible recuperar el detalle");
        expect(outcome.cause).toBe("evidence_statement_timeout");
      }
    });
  });

  describe("X. Withdrawn record absence", () => {
    it("returns not_found when record is not in public projection (e.g. withdrawn)", async () => {
      const repo = new TestJurisprudencePublicReadRepository({
        getBySlug: async () => null,
      });

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: repo,
        getNow: getFixedNow,
      });

      const outcome = await adapter.getEvidenceBySlug("withdrawn-record-slug");

      expect(outcome.status).toBe("not_found");
      if (outcome.status === "not_found") {
        expect(outcome.slug).toBe("withdrawn-record-slug");
        expect(outcome.retrievedAt).toBe("2026-11-09T18:00:00.000Z");
      }
    });
  });

  describe("XI. Architectural boundaries & no write operations", () => {
    it("adapter interface has strictly read-only methods and never invokes writes", async () => {
      const repo = new TestJurisprudencePublicReadRepository();
      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({ repository: repo });

      // Assert only read methods are declared on the adapter prototype
      const prototypeKeys = Object.getOwnPropertyNames(Object.getPrototypeOf(adapter));
      expect(prototypeKeys).toContain("searchEvidence");
      expect(prototypeKeys).toContain("getEvidenceBySlug");
      expect(prototypeKeys).not.toContain("save");
      expect(prototypeKeys).not.toContain("write");
      expect(prototypeKeys).not.toContain("delete");
      expect(prototypeKeys).not.toContain("insert");
      expect(prototypeKeys).not.toContain("update");
    });
  });
});
