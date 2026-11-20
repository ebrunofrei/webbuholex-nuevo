import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { PostgresJurisprudencePublicationExecutionReader } from "@/lib/jurisprudence/postgres-jurisprudence-publication-execution-reader";
import { jurisprudencePublicationExecutions } from "@/database/schema/jurisprudence";
import { withJurisprudencePublicationOutboxRole } from "@/database/roles";
import { getJurisprudenceOutboxDatabase } from "@/database/client";
import type { JurisprudencePublicationExecutionMetadata } from "@/types/jurisprudence-publication-outbox-processor";

vi.mock("server-only", () => ({}));

type ExecutionRow = {
  executionId: string;
  recordId: string;
  recordVersion: number;
  version: number;
  status: "pending" | "executed" | "withdrawn" | "superseded" | "failed";
};

const mockOutboxDb = {
  roleConnection: "buholex_app_jurisprudence_publication_outbox_role",
};

const mocks = vi.hoisted(() => {
  let queryResultRows: ExecutionRow[] = [];
  let shouldFailWith: Error | null = null;
  let capturedFields: unknown = null;
  let capturedTable: unknown = null;
  let capturedWhereClause: unknown = null;
  let capturedLimit: number | null = null;

  const mockTx = {
    select: vi.fn((fields: unknown) => {
      if (shouldFailWith) {
        throw shouldFailWith;
      }
      capturedFields = fields;
      return {
        from: vi.fn((table: unknown) => {
          capturedTable = table;
          return {
            where: vi.fn((clause: unknown) => {
              capturedWhereClause = clause;
              return {
                limit: vi.fn(async (count: number) => {
                  capturedLimit = count;
                  if (shouldFailWith) {
                    throw shouldFailWith;
                  }
                  return queryResultRows;
                }),
              };
            }),
          };
        }),
      };
    }),
  };

  return {
    mockTx,
    getCaptured: () => ({
      capturedFields,
      capturedTable,
      capturedWhereClause,
      capturedLimit,
    }),
    setQueryResult: (rows: ExecutionRow[]) => {
      queryResultRows = rows;
    },
    setFailure: (err: Error | null) => {
      shouldFailWith = err;
    },
    reset: () => {
      queryResultRows = [];
      shouldFailWith = null;
      capturedFields = null;
      capturedTable = null;
      capturedWhereClause = null;
      capturedLimit = null;
      mockTx.select.mockClear();
    },
  };
});

vi.mock("@/database/client", () => ({
  getJurisprudenceOutboxDatabase: vi.fn(() => mockOutboxDb),
}));

vi.mock("@/database/roles", () => ({
  withJurisprudencePublicationOutboxRole: vi.fn(
    async (
      _db: unknown,
      callback: (tx: typeof mocks.mockTx) => Promise<unknown>,
    ) => {
      return await callback(mocks.mockTx);
    },
  ),
}));

describe("PostgresJurisprudencePublicationExecutionReader (Offline Fixture Tests)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reset();
  });

  afterEach(() => {
    mocks.reset();
  });

  it("1. Reader delegates to withJurisprudencePublicationOutboxRole using outbox db client (Test A)", async () => {
    mocks.setQueryResult([
      {
        executionId: "exec-boundary-test",
        recordId: "rec-1",
        recordVersion: 1,
        version: 1,
        status: "executed",
      },
    ]);

    const reader = new PostgresJurisprudencePublicationExecutionReader();
    await reader.findById("exec-boundary-test");

    expect(getJurisprudenceOutboxDatabase).toHaveBeenCalledTimes(1);
    expect(withJurisprudencePublicationOutboxRole).toHaveBeenCalledTimes(1);
    expect(withJurisprudencePublicationOutboxRole).toHaveBeenCalledWith(
      mockOutboxDb,
      expect.any(Function),
    );
  });

  it("2. The lookup filters by the requested executionId", async () => {
    mocks.setQueryResult([]);

    const reader = new PostgresJurisprudencePublicationExecutionReader();
    await reader.findById("exec-target-filter-id");

    const { capturedTable, capturedWhereClause, capturedLimit } =
      mocks.getCaptured();

    expect(capturedTable).toBe(jurisprudencePublicationExecutions);
    expect(capturedWhereClause).toEqual(
      eq(jurisprudencePublicationExecutions.executionId, "exec-target-filter-id"),
    );
    expect(capturedLimit).toBe(1);
  });

  it("3. The query projects only: execution_id, record_id, record_version, version, status", async () => {
    mocks.setQueryResult([]);

    const reader = new PostgresJurisprudencePublicationExecutionReader();
    await reader.findById("exec-columns-check");

    const { capturedFields } = mocks.getCaptured();

    expect(capturedFields).toEqual({
      executionId: jurisprudencePublicationExecutions.executionId,
      recordId: jurisprudencePublicationExecutions.recordId,
      recordVersion: jurisprudencePublicationExecutions.recordVersion,
      version: jurisprudencePublicationExecutions.version,
      status: jurisprudencePublicationExecutions.status,
    });

    const fieldsRecord = capturedFields as Record<string, unknown>;
    const projectedKeys = Object.keys(fieldsRecord).sort();
    expect(projectedKeys).toEqual([
      "executionId",
      "recordId",
      "recordVersion",
      "status",
      "version",
    ]);
  });

  it("4. Existing execution maps to the correct typed metadata", async () => {
    const mockRow: ExecutionRow = {
      executionId: "exec-mapped-123",
      recordId: "rec-juris-456",
      recordVersion: 3,
      version: 4,
      status: "withdrawn",
    };
    mocks.setQueryResult([mockRow]);

    const reader = new PostgresJurisprudencePublicationExecutionReader();
    const result = await reader.findById("exec-mapped-123");

    const expected: JurisprudencePublicationExecutionMetadata = {
      executionId: "exec-mapped-123",
      recordId: "rec-juris-456",
      recordVersion: 3,
      version: 4,
      status: "withdrawn",
    };
    expect(result).toEqual(expected);
  });

  it("5. Missing execution returns null", async () => {
    mocks.setQueryResult([]);

    const reader = new PostgresJurisprudencePublicationExecutionReader();
    const result = await reader.findById("exec-non-existent");

    expect(result).toBeNull();
  });

  it("6. Database/query failure propagates for processor-level retry handling", async () => {
    const dbError = new Error("simulated_db_connection_drop");
    mocks.setFailure(dbError);

    const reader = new PostgresJurisprudencePublicationExecutionReader();

    await expect(reader.findById("exec-fail-test")).rejects.toThrow(
      "simulated_db_connection_drop",
    );
  });

  it("7. No administrative database client or alternative runtime transaction path is introduced", async () => {
    mocks.setQueryResult([]);

    const reader = new PostgresJurisprudencePublicationExecutionReader();
    await reader.findById("exec-boundary-audit");

    expect(getJurisprudenceOutboxDatabase).toHaveBeenCalledTimes(1);
    expect(withJurisprudencePublicationOutboxRole).toHaveBeenCalledTimes(1);
  });
});
