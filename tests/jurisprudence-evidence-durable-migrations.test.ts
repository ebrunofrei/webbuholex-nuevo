import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
  evidenceDaemonAnchors,
  evidenceDaemonReservations,
  evidenceDispatchAttempts,
  evidenceDispatchClaims,
  evidenceDispatchEvents,
  evidenceDispatchOutcomeEvidence,
  evidenceIdentityRegistry,
  evidenceSessionOwnership,
  evidenceSessionSafetyLatches,
} from "@/database/evidence-ledger/schema";
import evidenceLedgerDrizzleConfig from "../drizzle.evidence-ledger.config";

const REPO_ROOT = process.cwd();
const LEDGER_CONFIG_PATH = path.resolve(REPO_ROOT, "drizzle.evidence-ledger.config.ts");
const LEDGER_MIGRATIONS_DIR = path.resolve(REPO_ROOT, "database/evidence-ledger/migrations");
const LEDGER_JOURNAL_PATH = path.resolve(LEDGER_MIGRATIONS_DIR, "meta/_journal.json");
const LEDGER_SQL_PATH = path.resolve(LEDGER_MIGRATIONS_DIR, "0000_evidence_dispatch_ledger.sql");
const SHARED_MIGRATIONS_DIR = path.resolve(REPO_ROOT, "database/migrations");
const SHARED_JOURNAL_PATH = path.resolve(SHARED_MIGRATIONS_DIR, "meta/_journal.json");

const configSource = fs.readFileSync(LEDGER_CONFIG_PATH, "utf8");
const journalRaw = fs.readFileSync(LEDGER_JOURNAL_PATH, "utf8");
const sqlSource = fs.readFileSync(LEDGER_SQL_PATH, "utf8");
const sharedJournalRaw = fs.readFileSync(SHARED_JOURNAL_PATH, "utf8");

const journalSchema = z
  .object({
    version: z.literal("7"),
    dialect: z.literal("postgresql"),
    entries: z.array(
      z
        .object({
          idx: z.number().int().min(0),
          version: z.literal("7"),
          when: z.number().int().positive(),
          tag: z.string().min(1),
          breakpoints: z.boolean(),
        })
        .strict()
    ),
  })
  .strict();

const ALL_LEDGER_TABLES = [
  evidenceDaemonAnchors,
  evidenceSessionOwnership,
  evidenceIdentityRegistry,
  evidenceDispatchClaims,
  evidenceDispatchAttempts,
  evidenceDispatchEvents,
  evidenceDaemonReservations,
  evidenceDispatchOutcomeEvidence,
  evidenceSessionSafetyLatches,
] as const;

describe("P3-I2-B1 Isolated Evidence Ledger Migrations & Drizzle Config (Static Verification Only)", () => {
  it("configures drizzle.evidence-ledger.config.ts exclusively for database/evidence-ledger with no shared or runtime DB fallbacks", () => {
    expect(evidenceLedgerDrizzleConfig).toEqual({
      schema: "database/evidence-ledger/schema.ts",
      out: "database/evidence-ledger/migrations",
      dialect: "postgresql",
    });

    expect(configSource).not.toContain("database/schema");
    expect(configSource).not.toContain("database/migrations");
    expect(configSource).not.toContain("dbCredentials");
    expect(configSource).not.toContain("DATABASE_URL");
    expect(configSource).not.toMatch(/from\s+["']postgres["']/);
    expect(configSource).not.toContain("postgres://");
  });

  it("isolates database/evidence-ledger/migrations and maintains its own journal at idx 0..2 without touching shared migrations 0000..0058", () => {
    const dirEntries = fs.readdirSync(LEDGER_MIGRATIONS_DIR).sort();
    expect(dirEntries).toEqual([
      "0000_evidence_dispatch_ledger.sql",
      "0001_evidence_dispatch_ledger_privileges.sql",
      "0002_evidence_dispatch_ledger_registration_lock.sql",
      "meta",
    ]);

    const metaEntries = fs.readdirSync(path.resolve(LEDGER_MIGRATIONS_DIR, "meta")).sort();
    expect(metaEntries).toEqual(["_journal.json"]);

    const parsedJournal = journalSchema.parse(JSON.parse(journalRaw));
    expect(parsedJournal.entries).toHaveLength(3);
    const firstEntry = parsedJournal.entries[0];
    expect(firstEntry).toBeDefined();
    expect(firstEntry?.idx).toBe(0);
    expect(firstEntry?.tag).toBe("0000_evidence_dispatch_ledger");
    expect(firstEntry?.breakpoints).toBe(true);

    const secondEntry = parsedJournal.entries[1];
    expect(secondEntry).toBeDefined();
    expect(secondEntry?.idx).toBe(1);
    expect(secondEntry?.tag).toBe("0001_evidence_dispatch_ledger_privileges");
    expect(secondEntry?.breakpoints).toBe(true);
    expect(secondEntry?.when).toBeGreaterThan(firstEntry?.when ?? 0);

    const thirdEntry = parsedJournal.entries[2];
    expect(thirdEntry).toBeDefined();
    expect(thirdEntry?.idx).toBe(2);
    expect(thirdEntry?.tag).toBe("0002_evidence_dispatch_ledger_registration_lock");
    expect(thirdEntry?.breakpoints).toBe(true);
    expect(thirdEntry?.when).toBeGreaterThan(secondEntry?.when ?? 0);

    for (const entry of parsedJournal.entries) {
      const expectedSqlFile = path.resolve(LEDGER_MIGRATIONS_DIR, `${entry.tag}.sql`);
      expect(fs.existsSync(expectedSqlFile)).toBe(true);
    }

    // Shared migration folder & journal remain completely untouched (0000..0058, no 0059)
    const parsedSharedJournal = journalSchema.parse(JSON.parse(sharedJournalRaw));
    expect(parsedSharedJournal.entries).toHaveLength(59);
    const lastShared = parsedSharedJournal.entries[parsedSharedJournal.entries.length - 1];
    expect(lastShared?.idx).toBe(58);
    expect(lastShared?.tag).toBe("0058_hermes_commercial_waiver_role_isolation");
    expect(sharedJournalRaw).not.toContain("evidence_dispatch_ledger");
    expect(
      fs
        .readdirSync(SHARED_MIGRATIONS_DIR)
        .filter((f) => f.endsWith(".sql") && f.startsWith("0059"))
    ).toEqual([]);
  });

  it("contains zero role/grant mutations, zero shared-schema references, and zero runtime/Docker imports", () => {
    const sqlStatementsOnly = sqlSource
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");

    expect(sqlStatementsOnly).not.toMatch(/\bCREATE\s+ROLE\b/i);
    expect(sqlStatementsOnly).not.toMatch(/\bALTER\s+ROLE\b/i);
    expect(sqlStatementsOnly).not.toMatch(/\bGRANT\b/i);
    expect(sqlStatementsOnly).not.toMatch(/\bREVOKE\b/i);
    expect(sqlStatementsOnly).not.toMatch(/\bhermes_control\b/);
    expect(sqlStatementsOnly).not.toMatch(/\bjurisprudence_internal\b/);
    expect(sqlStatementsOnly).not.toMatch(/\bjurisprudence_public\b/);
    expect(sqlStatementsOnly).not.toMatch(/"public"\./);
    expect(sqlStatementsOnly).not.toMatch(/REFERENCES\s+"(?!evidence_dispatch_ledger")/i);
  });

  const assertDrizzleToSqlParity = (candidateSql: string): void => {
    const dialect = new PgDialect();
    const stripOuterParens = (s: string): string => {
      let cur = s.trim();
      while (cur.startsWith("(") && cur.endsWith(")")) {
        let depth = 0;
        let wrapsWhole = true;
        for (let i = 0; i < cur.length; i++) {
          if (cur[i] === "(") depth++;
          else if (cur[i] === ")") depth--;
          if (depth === 0 && i < cur.length - 1) {
            wrapsWhole = false;
            break;
          }
        }
        if (!wrapsWhole) break;
        cur = cur.slice(1, -1).trim();
      }
      return cur;
    };
    const normalizeSql = (expr: string, tableName: string): string => {
      const escapedTable = tableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return stripOuterParens(
        expr
          .replace(/"evidence_dispatch_ledger"\./g, "")
          .replace(new RegExp(`"${escapedTable}"\\.`, "g"), "")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\s+/g, " ")
          .trim()
      );
    };

    expect(candidateSql).toContain('CREATE SCHEMA "evidence_dispatch_ledger";');

    const statements = candidateSql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    // 1 CREATE SCHEMA + 9 CREATE TABLE + 4 CREATE [UNIQUE] INDEX = 14 DDL statements
    expect(statements).toHaveLength(14);

    for (const table of ALL_LEDGER_TABLES) {
      const cfg = getTableConfig(table);
      const createTablePrefix = `CREATE TABLE "evidence_dispatch_ledger"."${cfg.name}"`;
      expect(candidateSql).toContain(createTablePrefix);

      // Extract the body of this CREATE TABLE statement from SQL
      const escapedName = cfg.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const tableRegex = new RegExp(
        `CREATE TABLE "evidence_dispatch_ledger"\\."${escapedName}"\\s*\\(([\\s\\S]*?)\\);`,
        "m"
      );
      const match = tableRegex.exec(candidateSql);
      expect(match?.[1]).toBeDefined();
      const body = match?.[1] ?? "";

      // Every Drizzle column appears explicitly in SQL DDL with independent type, nullability, and PRIMARY KEY parity
      for (const col of cfg.columns) {
        const expectedType = col.getSQLType();
        const escapedCol = col.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const escapedType = expectedType.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const colDefMatch = new RegExp(`^\\s*"${escapedCol}"\\s+([^\\n]+)$`, "m").exec(body);
        expect(colDefMatch?.[1]).toBeDefined();
        const colDef = (colDefMatch?.[1] ?? "").replace(/,\s*$/, "").trim();

        // Data type is always validated independently, including for primary-key columns
        expect(colDef).toMatch(new RegExp(`^${escapedType}(?:\\s|$)`));

        // Nullability is always validated independently regardless of PRIMARY KEY position
        const hasNotNull = /\bNOT\s+NULL\b/i.test(colDef);
        expect(hasNotNull).toBe(col.notNull);

        // PRIMARY KEY is validated separately for the exact expected column and table
        const hasInlinePk = /\bPRIMARY\s+KEY\b/i.test(colDef);
        const hasTablePk = new RegExp(
          `(?:^|,)\\s*(?:CONSTRAINT\\s+"[^"]+"\\s+)?PRIMARY\\s+KEY\\s*\\(\\s*"${escapedCol}"\\s*\\)`,
          "im"
        ).test(body);
        if (col.primary) {
          expect(hasInlinePk || hasTablePk).toBe(true);
        } else {
          expect(hasInlinePk).toBe(false);
          expect(hasTablePk).toBe(false);
        }
      }

      // Every Drizzle UNIQUE constraint matches exact column list in SQL DDL
      for (const uniq of cfg.uniqueConstraints) {
        const colsList = uniq.columns.map((c) => `"${c.name}"`).join(", ");
        expect(body).toContain(`CONSTRAINT "${uniq.name}" UNIQUE (${colsList})`);
      }

      // Every Drizzle FOREIGN KEY matches exact columns, referenced columns, and ON DELETE RESTRICT
      for (const fk of cfg.foreignKeys) {
        const fkName = fk.getName();
        const ref = fk.reference();
        const localCols = ref.columns.map((c) => `"${c.name}"`).join(", ");
        const foreignTable = getTableConfig(ref.foreignTable).name;
        const foreignCols = ref.foreignColumns.map((c) => `"${c.name}"`).join(", ");
        expect(body).toContain(
          `CONSTRAINT "${fkName}" FOREIGN KEY (${localCols}) REFERENCES "evidence_dispatch_ledger"."${foreignTable}"(${foreignCols}) ON DELETE RESTRICT`
        );
      }

      // Every Drizzle CHECK constraint matches its exact rendered SQL predicate in SQL DDL
      for (const chk of cfg.checks) {
        const rendered = normalizeSql(dialect.sqlToQuery(chk.value).sql, cfg.name);
        const escapedChk = chk.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const chkMatch = new RegExp(
          `CONSTRAINT "${escapedChk}" CHECK \\(([^\\n]+)\\)(?:,|\\s*$)`,
          "m"
        ).exec(body);
        expect(chkMatch?.[1]).toBeDefined();
        const sqlExpr = normalizeSql(chkMatch?.[1] ?? "", cfg.name);
        expect(sqlExpr).toBe(rendered);
      }

      // Every Drizzle index matches exact table, name, uniqueness, ordered columns, and WHERE predicate on the same statement
      for (const idx of cfg.indexes) {
        expect(idx.config.name).toBeDefined();
        const idxName = idx.config.name ?? "";
        const idxKeyword = idx.config.unique ? "CREATE UNIQUE INDEX" : "CREATE INDEX";
        const escapedIdxName = idxName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const idxStmtRegex = new RegExp(
          `^${idxKeyword}\\s+"${escapedIdxName}"\\s+ON\\s+"evidence_dispatch_ledger"\\."${escapedName}"\\s*\\(([^)]+)\\)(?:\\s+WHERE\\s+(.+))?;$`,
          "m"
        );
        const idxMatch = idxStmtRegex.exec(candidateSql);
        expect(idxMatch).not.toBeNull();

        const expectedCols = idx.config.columns
          .map((c) => `"${"name" in c ? c.name : String(c)}"`)
          .join(", ");
        const actualCols = (idxMatch?.[1] ?? "").replace(/\s+/g, " ").trim();
        expect(actualCols).toBe(expectedCols);

        if (idx.config.where) {
          const expectedWhere = normalizeSql(dialect.sqlToQuery(idx.config.where).sql, cfg.name);
          const actualWhere = normalizeSql(idxMatch?.[2] ?? "", cfg.name);
          expect(actualWhere).toBe(expectedWhere);
        } else {
          expect(idxMatch?.[2]).toBeUndefined();
        }
      }
    }
  };

  it("maintains strict 1-to-1 structural, type, PRIMARY KEY, index column, and CHECK expression parity between Drizzle table definitions and SQL DDL statements", () => {
    assertDrizzleToSqlParity(sqlSource);
  });

  it("validates positive and negative in-memory SQL probes for index column parity (R1-T1) and independent column/PRIMARY KEY parity (R2-T1, R2-T2)", () => {
    // 1. Authentic SQL passes (includes inline `claim_id uuid PRIMARY KEY NOT NULL`)
    expect(() => assertDrizzleToSqlParity(sqlSource)).not.toThrow();

    // 2. Remove claim_id PRIMARY KEY -> FAIL
    const mutatedMissingPk = sqlSource.replace(
      '"claim_id" uuid PRIMARY KEY NOT NULL,',
      '"claim_id" uuid NOT NULL,'
    );
    expect(mutatedMissingPk).not.toBe(sqlSource);
    expect(() => assertDrizzleToSqlParity(mutatedMissingPk)).toThrow();

    // 3. Table-level PRIMARY KEY on claim_id with uuid type -> PASS
    const mutatedTableLevelPkValid = sqlSource
      .replace('"claim_id" uuid PRIMARY KEY NOT NULL,', '"claim_id" uuid NOT NULL,')
      .replace(
        '  CONSTRAINT "evidence_dispatch_claims_auth_timestamps_iso_check"',
        '  PRIMARY KEY ("claim_id"),\n  CONSTRAINT "evidence_dispatch_claims_auth_timestamps_iso_check"'
      );
    expect(mutatedTableLevelPkValid).not.toBe(sqlSource);
    expect(() => assertDrizzleToSqlParity(mutatedTableLevelPkValid)).not.toThrow();

    // 4. Table-level PRIMARY KEY on claim_id with text type -> FAIL
    const mutatedTableLevelPkWrongType = sqlSource
      .replace('"claim_id" uuid PRIMARY KEY NOT NULL,', '"claim_id" text NOT NULL,')
      .replace(
        '  CONSTRAINT "evidence_dispatch_claims_auth_timestamps_iso_check"',
        '  PRIMARY KEY ("claim_id"),\n  CONSTRAINT "evidence_dispatch_claims_auth_timestamps_iso_check"'
      );
    expect(mutatedTableLevelPkWrongType).not.toBe(sqlSource);
    expect(() => assertDrizzleToSqlParity(mutatedTableLevelPkWrongType)).toThrow();

    // 5. Inline `claim_id uuid NOT NULL PRIMARY KEY` -> PASS
    const mutatedInlineNotNullFirst = sqlSource.replace(
      '"claim_id" uuid PRIMARY KEY NOT NULL,',
      '"claim_id" uuid NOT NULL PRIMARY KEY,'
    );
    expect(mutatedInlineNotNullFirst).not.toBe(sqlSource);
    expect(() => assertDrizzleToSqlParity(mutatedInlineNotNullFirst)).not.toThrow();

    // 6. Inline `claim_id uuid PRIMARY KEY NOT NULL` -> PASS
    expect(sqlSource).toContain('"claim_id" uuid PRIMARY KEY NOT NULL,');
    expect(() => assertDrizzleToSqlParity(sqlSource)).not.toThrow();

    // 7. PRIMARY KEY on ticket_id instead of claim_id -> FAIL
    const mutatedPkOnWrongColumn = sqlSource
      .replace('"claim_id" uuid PRIMARY KEY NOT NULL,', '"claim_id" uuid NOT NULL,')
      .replace('"ticket_id" uuid NOT NULL,', '"ticket_id" uuid PRIMARY KEY NOT NULL,');
    expect(mutatedPkOnWrongColumn).not.toBe(sqlSource);
    expect(() => assertDrizzleToSqlParity(mutatedPkOnWrongColumn)).toThrow();

    // 8. Wrong column type while retaining inline PRIMARY KEY -> FAIL
    const mutatedWrongTypeInlinePk = sqlSource.replace(
      '"claim_id" uuid PRIMARY KEY NOT NULL,',
      '"claim_id" text PRIMARY KEY NOT NULL,'
    );
    expect(mutatedWrongTypeInlinePk).not.toBe(sqlSource);
    expect(() => assertDrizzleToSqlParity(mutatedWrongTypeInlinePk)).toThrow();

    // 9. Preserve rejection of boundary index column mutation: claim_id -> event_id (R1-T1)
    const mutatedBoundaryIndex = sqlSource.replace(
      'CREATE UNIQUE INDEX "evidence_dispatch_events_one_boundary_per_claim_uidx" ON "evidence_dispatch_ledger"."evidence_dispatch_events" ("claim_id") WHERE "to_status" = \'DISPATCH_BOUNDARY_ENTERED\';',
      'CREATE UNIQUE INDEX "evidence_dispatch_events_one_boundary_per_claim_uidx" ON "evidence_dispatch_ledger"."evidence_dispatch_events" ("event_id") WHERE "to_status" = \'DISPATCH_BOUNDARY_ENTERED\';'
    );
    expect(mutatedBoundaryIndex).not.toBe(sqlSource);
    expect(() => assertDrizzleToSqlParity(mutatedBoundaryIndex)).toThrow();
  });
});
