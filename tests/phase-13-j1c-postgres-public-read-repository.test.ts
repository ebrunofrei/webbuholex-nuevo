// @vitest-environment node

import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/database/client", () => ({
  getJurisprudencePublicReadDatabase: vi.fn(),
}));

interface MockQueryResult<TRow> {
  limit: (count: number) => Promise<TRow[]>;
  orderBy: (...clauses: unknown[]) => {
    limit: (count: number) => {
      offset: (offset: number) => Promise<TRow[]>;
    };
  };
  then: <TResult1 = TRow[], TResult2 = never>(
    onfulfilled?: ((value: TRow[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ) => Promise<TResult1 | TResult2>;
}

function createMockQueryResult<TRow>(rows: TRow[]): MockQueryResult<TRow> {
  return {
    limit: async () => rows,
    orderBy: () => ({
      limit: () => ({
        offset: async () => rows,
      }),
    }),
    then: (onfulfilled, onrejected) => Promise.resolve(rows).then(onfulfilled, onrejected),
  };
}

interface MockTransaction {
  execute: (query?: unknown) => Promise<unknown>;
  select: (fields?: unknown) => {
    from: (table?: unknown) => {
      where: (clause?: unknown) => MockQueryResult<unknown>;
    };
  };
}

let activeMockTx: MockTransaction | null = null;

vi.mock("@/database/roles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/database/roles")>();
  return {
    ...actual,
    withJurisprudencePublicReadRole: vi.fn(
      async (db, callback, options) => {
        if (activeMockTx) {
          return await callback(activeMockTx);
        }
        return await actual.withJurisprudencePublicReadRole(db, callback, options);
      }
    ),
  };
});

import { readJurisprudencePublicReadDatabaseConfig } from "@/database/config";
import { withJurisprudencePublicReadRole } from "@/database/roles";
import { PostgresJurisprudencePublicReadRepository } from "@/lib/jurisprudence/postgres-jurisprudence-public-read-repository";

function extractSqlString(obj: unknown): string {
  if (typeof obj === "string") {
    return obj;
  }
  if (typeof obj !== "object" || obj === null) {
    return "";
  }
  const parts: string[] = [];
  if ("name" in obj && typeof obj.name === "string") {
    parts.push(obj.name);
  }
  if ("queryChunks" in obj && Array.isArray(obj.queryChunks)) {
    for (const chunk of obj.queryChunks) {
      parts.push(extractSqlString(chunk));
    }
  }
  if ("value" in obj) {
    if (typeof obj.value === "string") {
      parts.push(obj.value);
    } else if (Array.isArray(obj.value)) {
      for (const item of obj.value) {
        parts.push(extractSqlString(item));
      }
    }
  }
  return parts.join(" ");
}

describe("J1-C Postgres Public Read Repository", () => {
  beforeEach(() => {
    activeMockTx = null;
  });

  describe("Config & Lazy Initialization", () => {
    it("throws if DATABASE_JURISPRUDENCE_READ_URL is missing", () => {
      expect(() => readJurisprudencePublicReadDatabaseConfig({})).toThrow("jurisprudence_public_read_database_configuration_missing");
    });

    it("throws if DATABASE_JURISPRUDENCE_READ_URL is invalid", () => {
      expect(() => readJurisprudencePublicReadDatabaseConfig({
        DATABASE_JURISPRUDENCE_READ_URL: "invalid-url",
      })).toThrow("jurisprudence_public_read_database_configuration_invalid");
    });

    it("returns correct config with prepare: false when URL is valid", () => {
      const config = readJurisprudencePublicReadDatabaseConfig({
        DATABASE_JURISPRUDENCE_READ_URL: "postgres://user:pass@host/db",
      });
      expect(config.url).toBe("postgres://user:pass@host/db");
      expect(config.prepare).toBe(false);
    });
  });

  describe("SET LOCAL ROLE in same transaction", () => {
    it("executes SET LOCAL ROLE jurisprudence_public_read_runtime before callback in same tx", async () => {
      const mockTx = {
        execute: vi.fn().mockResolvedValue(true),
      };
      const mockDb = {
        transaction: vi.fn().mockImplementation(async (cb) => {
          return await cb(mockTx);
        }),
      };

      let callbackExecuted = false;
      await withJurisprudencePublicReadRole(mockDb, async (tx) => {
        expect(tx).toBe(mockTx);
        expect(mockTx.execute).toHaveBeenCalled();
        const executeArg = mockTx.execute.mock.calls[0]?.[0];
        const queryStrings = JSON.stringify(executeArg);
        expect(queryStrings).toContain("SET LOCAL ROLE jurisprudence_public_read_runtime");
        callbackExecuted = true;
        return "result";
      });

      expect(callbackExecuted).toBe(true);
      // Ensure read only isolation level was specified
      expect(typeof mockDb.transaction.mock.calls[0]?.[0]).toBe("function");
      expect(mockDb.transaction.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          isolationLevel: "repeatable read",
          accessMode: "read only",
        })
      );
    });
  });

  describe("Repository API", () => {
    it("instantiates correctly and implements search, getBySlug, and findCanonicalReferenceBySlug", () => {
      const repo = new PostgresJurisprudencePublicReadRepository();
      expect(typeof repo.search).toBe("function");
      expect(typeof repo.getBySlug).toBe("function");
      expect(typeof repo.findCanonicalReferenceBySlug).toBe("function");
    });
  });

  describe("Provenance and Null Mapping in getBySlug (D1-R2)", () => {
    it("maps official URLs exactly and preserves null summary and null provenance", async () => {
      const mockRow = {
        slug: "test-slug",
        title: "Title",
        caseTitle: "Case Title",
        caseNumber: "EXP",
        resolutionNumber: "RES",
        resolutionType: "TYPE",
        institutionName: "INST",
        issuingBody: "BODY",
        matter: "MATTER",
        issuedAt: "2026",
        summary: null,
        sourceName: "Source",
        officialHtmlUrl: "https://tc.gob.pe/html",
        officialPdfUrl: "https://tc.gob.pe/pdf",
      };

      activeMockTx = {
        execute: vi.fn().mockResolvedValue(true),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue(createMockQueryResult([mockRow])),
          }),
        }),
      };

      const repo = new PostgresJurisprudencePublicReadRepository();
      const result = await repo.getBySlug("test-slug");

      expect(result).toBeDefined();
      expect(result?.summary).toBeNull();
      expect(result?.officialHtmlUrl).toBe("https://tc.gob.pe/html");
      expect(result?.officialPdfUrl).toBe("https://tc.gob.pe/pdf");
    });

    it("maps null provenance to null", async () => {
      const mockRow = {
        slug: "test-slug",
        title: "Title",
        caseTitle: "Case Title",
        caseNumber: "EXP",
        resolutionNumber: "RES",
        resolutionType: "TYPE",
        institutionName: "INST",
        issuingBody: "BODY",
        matter: "MATTER",
        issuedAt: "2026",
        summary: "Summary",
        sourceName: "Source",
        officialHtmlUrl: null,
        officialPdfUrl: null,
      };

      activeMockTx = {
        execute: vi.fn().mockResolvedValue(true),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue(createMockQueryResult([mockRow])),
          }),
        }),
      };

      const repo = new PostgresJurisprudencePublicReadRepository();
      const result = await repo.getBySlug("test-slug");

      expect(result).toBeDefined();
      expect(result?.officialHtmlUrl).toBeNull();
      expect(result?.officialPdfUrl).toBeNull();
    });
  });

  describe("Public Search Query Predicates and Slug Exclusion (J-STG-01D-A-R3)", () => {
    // NOTE: These mocked unit tests verify SQL predicate generation and runtime validation logic.
    // They do NOT claim to constitute physical PostgreSQL database execution evidence.
    it("enforces isNotNull and canonical regex slug SQL predicates shared across count and rows queries", async () => {
      let countWhereClause: unknown;
      let rowsWhereClause: unknown;

      const mockRows = [
        {
          slug: "valid-slug-001",
          title: "Title 1",
          caseTitle: "Case Title 1",
          caseNumber: "EXP-001",
          resolutionNumber: "RES-001",
          resolutionType: "Sentencia",
          institutionName: "TC",
          issuingBody: "Pleno",
          matter: "Constitucional",
          issuedAt: "2026-01-15",
          summary: "Summary",
          sourceName: "Source",
        },
        {
          slug: "valid-slug-002",
          title: "Title 2",
          caseTitle: "Case Title 2",
          caseNumber: "EXP-002",
          resolutionNumber: null,
          resolutionType: "Auto",
          institutionName: "TC",
          issuingBody: "Sala 1",
          matter: "Penal",
          issuedAt: "2026-02-10",
          summary: null,
          sourceName: "Source",
        },
      ];

      activeMockTx = {
        execute: vi.fn().mockResolvedValue(true),
        select: vi.fn().mockImplementation((fields: unknown) => ({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockImplementation((clause: unknown) => {
              if (fields && typeof fields === "object" && "value" in fields) {
                countWhereClause = clause;
                return createMockQueryResult([{ value: 25 }]);
              }
              rowsWhereClause = clause;
              return createMockQueryResult(mockRows);
            }),
          }),
        })),
      };

      const repo = new PostgresJurisprudencePublicReadRepository();
      const result = await repo.search({
        filters: {},
        sort: "relevance",
        page: 2,
        pageSize: 10,
      });

      // 1. Both count and rows query share identical whereClause
      expect(countWhereClause).toBeDefined();
      expect(rowsWhereClause).toBeDefined();
      expect(countWhereClause).toBe(rowsWhereClause);

      // 2. SQL Predicates verify NULL exclusion and canonical slug regex matching
      const serializedClause = extractSqlString(rowsWhereClause);
      expect(serializedClause).toContain("is not null");
      expect(serializedClause).toContain("^[a-z0-9]+(-[a-z0-9]+)*$");

      // 3. Pagination calculations remain consistent
      expect(result.total).toBe(25);
      expect(result.page).toBe(2);
      expect(result.pageSize).toBe(10);
      expect(result.totalPages).toBe(3);

      // 4. Valid slugs remain readable in returned items
      expect(result.items).toHaveLength(2);
      expect(result.items[0]?.slug).toBe("valid-slug-001");
      expect(result.items[1]?.slug).toBe("valid-slug-002");
    });

    it("throws at runtime if a row unexpectedly contains a null slug", async () => {
      const invalidRow = {
        slug: null,
        title: "Title 1",
        caseTitle: "Case Title 1",
        caseNumber: "EXP-001",
        resolutionNumber: null,
        resolutionType: "Sentencia",
        institutionName: "TC",
        issuingBody: "Pleno",
        matter: "Constitucional",
        issuedAt: "2026-01-15",
        summary: null,
        sourceName: "Source",
      };

      activeMockTx = {
        execute: vi.fn().mockResolvedValue(true),
        select: vi.fn().mockImplementation((fields: unknown) => ({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockImplementation(() => {
              if (fields && typeof fields === "object" && "value" in fields) {
                return createMockQueryResult([{ value: 1 }]);
              }
              return createMockQueryResult([invalidRow]);
            }),
          }),
        })),
      };

      const repo = new PostgresJurisprudencePublicReadRepository();

      await expect(
        repo.search({
          filters: {},
          sort: "relevance",
          page: 1,
          pageSize: 10,
        })
      ).rejects.toThrow("Invalid public record: slug is null or empty");
    });

    it("throws at runtime if a row unexpectedly contains an empty string slug", async () => {
      const invalidRow = {
        slug: "",
        title: "Title 1",
        caseTitle: "Case Title 1",
        caseNumber: "EXP-001",
        resolutionNumber: null,
        resolutionType: "Sentencia",
        institutionName: "TC",
        issuingBody: "Pleno",
        matter: "Constitucional",
        issuedAt: "2026-01-15",
        summary: null,
        sourceName: "Source",
      };

      activeMockTx = {
        execute: vi.fn().mockResolvedValue(true),
        select: vi.fn().mockImplementation((fields: unknown) => ({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockImplementation(() => {
              if (fields && typeof fields === "object" && "value" in fields) {
                return createMockQueryResult([{ value: 1 }]);
              }
              return createMockQueryResult([invalidRow]);
            }),
          }),
        })),
      };

      const repo = new PostgresJurisprudencePublicReadRepository();

      await expect(
        repo.search({
          filters: {},
          sort: "relevance",
          page: 1,
          pageSize: 10,
        })
      ).rejects.toThrow("Invalid public record: slug is null or empty");
    });

    it("throws at runtime if a row contains whitespace-only slugs (spaces, tabs, newlines, mixed)", async () => {
      const whitespaceVariants = [
        "   ",
        "\t\t",
        "\n\n",
        "\r\n",
        " \t\r\n ",
      ];

      for (const variant of whitespaceVariants) {
        const invalidRow = {
          slug: variant,
          title: "Title 1",
          caseTitle: "Case Title 1",
          caseNumber: "EXP-001",
          resolutionNumber: null,
          resolutionType: "Sentencia",
          institutionName: "TC",
          issuingBody: "Pleno",
          matter: "Constitucional",
          issuedAt: "2026-01-15",
          summary: null,
          sourceName: "Source",
        };

        activeMockTx = {
          execute: vi.fn().mockResolvedValue(true),
          select: vi.fn().mockImplementation((fields: unknown) => ({
            from: vi.fn().mockReturnValue({
              where: vi.fn().mockImplementation(() => {
                if (fields && typeof fields === "object" && "value" in fields) {
                  return createMockQueryResult([{ value: 1 }]);
                }
                return createMockQueryResult([invalidRow]);
              }),
            }),
          })),
        };

        const repo = new PostgresJurisprudencePublicReadRepository();

        await expect(
          repo.search({
            filters: {},
            sort: "relevance",
            page: 1,
            pageSize: 10,
          })
        ).rejects.toThrow("Invalid public record: slug is null or empty");
      }
    });

    it("throws at runtime if a row contains non-canonical format slugs (uppercase, leading/trailing hyphens)", async () => {
      const nonCanonicalSlugs = [
        "INVALID-UPPERCASE",
        "-leading-hyphen",
        "trailing-hyphen-",
        "double--hyphen",
        "slug with spaces",
      ];

      for (const nonCanonical of nonCanonicalSlugs) {
        const invalidRow = {
          slug: nonCanonical,
          title: "Title 1",
          caseTitle: "Case Title 1",
          caseNumber: "EXP-001",
          resolutionNumber: null,
          resolutionType: "Sentencia",
          institutionName: "TC",
          issuingBody: "Pleno",
          matter: "Constitucional",
          issuedAt: "2026-01-15",
          summary: null,
          sourceName: "Source",
        };

        activeMockTx = {
          execute: vi.fn().mockResolvedValue(true),
          select: vi.fn().mockImplementation((fields: unknown) => ({
            from: vi.fn().mockReturnValue({
              where: vi.fn().mockImplementation(() => {
                if (fields && typeof fields === "object" && "value" in fields) {
                  return createMockQueryResult([{ value: 1 }]);
                }
                return createMockQueryResult([invalidRow]);
              }),
            }),
          })),
        };

        const repo = new PostgresJurisprudencePublicReadRepository();

        await expect(
          repo.search({
            filters: {},
            sort: "relevance",
            page: 1,
            pageSize: 10,
          })
        ).rejects.toThrow("Invalid public record: slug is null or empty");
      }
    });
  });
});
