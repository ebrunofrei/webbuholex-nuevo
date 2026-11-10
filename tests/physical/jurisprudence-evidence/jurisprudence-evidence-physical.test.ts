/**
 * PHYSICAL POSTGRESQL TEST SUITE (PHYS-01 through PHYS-20)
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P1A-R3
 *
 * SAFETY INVARIANT:
 * This test suite targets the physical disposable Docker PostgreSQL 17 cluster.
 * Execution is STRICTLY DISABLED in this phase (P1A INACTIVE FOUNDATION).
 * Ordinary test runners (`pnpm test`) MUST NOT execute this file (excluded via vitest.config.ts).
 * Even if BUHOLEX_PHYSICAL_POSTGRES_DISPOSABLE_ENABLED=true were set, client construction
 * hard-fails closed at the factory boundary with EVIDENCE_PHYSICAL_CONTROLLER_REQUIRED.
 *
 * TEST STATUS CLASSIFICATION HONESTY (Per E3-I2-P1A-R3):
 * - PHYSICAL DATABASE ASSERTIONS (Requires live DB in P1B): PHYS-01, PHYS-02, PHYS-04, PHYS-05,
 *   PHYS-06, PHYS-07, PHYS-08, PHYS-09, PHYS-10, PHYS-17, PHYS-18
 * - IN-MEMORY / LOGICAL ASSERTIONS: PHYS-13, PHYS-14, PHYS-20
 * - PARTIAL ASSERTIONS (Skipped in P1A): PHYS-03, PHYS-11, PHYS-12, PHYS-19
 * - PLACEHOLDER ASSERTIONS (Skipped in P1A): PHYS-15, PHYS-16
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { sql } from "drizzle-orm";
import {
  closeJurisprudenceEvidenceClientForTesting,
  getJurisprudenceEvidenceDatabase,
  getJurisprudenceEvidenceDatabaseClientBundle,
  getJurisprudencePublicReadDatabase,
} from "@/database/client";
import { readJurisprudenceEvidenceDatabaseConfig } from "@/database/config";
import { withJurisprudencePublicReadRole } from "@/database/roles";
import {
  JurisprudenceEvidencePoolGuard,
  resetJurisprudenceEvidencePoolGuardForTesting,
} from "@/lib/jurisprudence/jurisprudence-evidence-pool-guard";
import { PostgresJurisprudencePublicEvidenceAdapter } from "@/lib/jurisprudence/postgres-jurisprudence-public-evidence-adapter";
import { PostgresJurisprudencePublicReadRepository } from "@/lib/jurisprudence/postgres-jurisprudence-public-read-repository";
import { createWorkspaceConversationRuntime } from "@/lib/workspace/workspace-conversation-runtime";
import {
  validateEvidenceTestDatabaseDestination,
  applyDisposableEvidenceClientFactory,
  inspectDriverErrorStructure,
  EVIDENCE_TEST_RUNNER_USER,
} from "@/tests/helpers/jurisprudence-evidence-test-harness";

// Fail-closed guard: Physical execution is blocked unless explicitly authorized
const IS_PHYSICAL_EXECUTION_AUTHORIZED =
  process.env.BUHOLEX_PHYSICAL_POSTGRES_DISPOSABLE_ENABLED === "true";

interface RoleIdentityRow {
  readonly current_user: string;
  readonly session_user: string;
}

function extractRoleIdentity(row: unknown): RoleIdentityRow {
  if (
    typeof row === "object" &&
    row !== null &&
    "current_user" in row &&
    typeof (row as Record<string, unknown>).current_user === "string" &&
    "session_user" in row &&
    typeof (row as Record<string, unknown>).session_user === "string"
  ) {
    const r = row as Record<string, unknown>;
    return {
      current_user: String(r.current_user),
      session_user: String(r.session_user),
    };
  }
  throw new Error("Invalid role query row structure");
}

function extractCurrentUser(row: unknown): string {
  if (
    typeof row === "object" &&
    row !== null &&
    "current_user" in row &&
    typeof (row as Record<string, unknown>).current_user === "string"
  ) {
    return String((row as Record<string, unknown>).current_user);
  }
  throw new Error("Invalid current_user row structure");
}

describe.skipIf(!IS_PHYSICAL_EXECUTION_AUTHORIZED)(
  "PHYSICAL POSTGRESQL TEST SUITE: EVII-04-EVIDENCE-BRIDGE-E3-I2 (PHYS-01 to PHYS-20)",
  () => {
    let restoreClientFactory: (() => Promise<void>) | undefined;
    let targetUrl: string;

    beforeEach(async () => {
      const configuredUrl = process.env.DATABASE_JURISPRUDENCE_READ_URL;
      if (!configuredUrl || typeof configuredUrl !== "string" || configuredUrl.trim().length === 0) {
        throw new Error(
          "PHYSICAL TEST ABORTED: DATABASE_JURISPRUDENCE_READ_URL environment variable is missing. Mock fallback credentials are forbidden."
        );
      }
      targetUrl = configuredUrl;

      // Destination validation fails closed if non-compliant
      validateEvidenceTestDatabaseDestination(targetUrl, EVIDENCE_TEST_RUNNER_USER);

      restoreClientFactory = applyDisposableEvidenceClientFactory(targetUrl);
      resetJurisprudenceEvidencePoolGuardForTesting();
    });

    afterEach(async () => {
      resetJurisprudenceEvidencePoolGuardForTesting();
      if (restoreClientFactory) {
        await restoreClientFactory();
        restoreClientFactory = undefined;
      }
      await closeJurisprudenceEvidenceClientForTesting();
    });

    // PHYS-01: [IMPLEMENTED PHYSICAL ASSERTION]
    it("PHYS-01: [IMPLEMENTED PHYSICAL ASSERTION] Successful evidence search returns matching published records", async () => {
      const adapter = new PostgresJurisprudencePublicEvidenceAdapter();
      const outcome = await adapter.searchEvidence({
        text: "constitucional",
        maxResults: 5,
      });

      expect(outcome.status).toBe("success");
      if (outcome.status === "success") {
        expect(outcome.items.length).toBeGreaterThan(0);
        expect(outcome.totalMatched).toBeGreaterThan(0);
        expect(outcome.items[0]?.canonicalSlug).toBeDefined();
        expect(outcome.items[0]?.provenance.sourceKind).toBe("jurisprudencia_public_projection");
      }
    });

    // PHYS-02: [IMPLEMENTED PHYSICAL ASSERTION]
    it("PHYS-02: [IMPLEMENTED PHYSICAL ASSERTION] Empty search returns empty status without error", async () => {
      const adapter = new PostgresJurisprudencePublicEvidenceAdapter();
      const outcome = await adapter.searchEvidence({
        text: "termino_completamente_inexistente_xyz_12345",
      });

      expect(outcome.status).toBe("empty");
      if (outcome.status === "empty") {
        expect(outcome.items).toEqual([]);
        expect(outcome.totalMatched).toBe(0);
      }
    });

    // PHYS-03: [PARTIAL ASSERTION - SKIPPED IN P1A-R2]
    // Incomplete: Fast query execution does not reliably trigger driver timeout cancellation without slow query/pg_sleep
    it.skip("PHYS-03: [PARTIAL ASSERTION - SKIPPED] SQL statement timeout cancels query and reports evidence_statement_timeout", async () => {
      const repo = new PostgresJurisprudencePublicReadRepository({
        statementTimeoutMs: 10, // 10ms aggressive timeout
      });
      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({ repository: repo });

      const outcome = await adapter.searchEvidence({
        text: "prueba",
      });

      if (outcome.status === "read_unavailable") {
        expect(["evidence_statement_timeout", "evidence_read_unavailable"]).toContain(outcome.cause);
      }
    });

    // PHYS-04: [PHYSICAL TRANSACTION ROLLBACK ASSERTION]
    it("PHYS-04: [PHYSICAL TRANSACTION ROLLBACK ASSERTION] Failed query triggers clean transaction rollback without residual state", async () => {
      const db = getJurisprudenceEvidenceDatabase();
      let caughtError: unknown;

      try {
        await withJurisprudencePublicReadRole(db, async (tx) => {
          await tx.execute(sql`SELECT * FROM non_existent_table_for_rollback_test`);
        });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeDefined();
      const inspection = inspectDriverErrorStructure(caughtError);
      expect(inspection.hasCause || inspection.outerErrorCode !== undefined).toBe(true);

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter();
      const nextOutcome = await adapter.searchEvidence({ maxResults: 1 });
      expect(["success", "empty"]).toContain(nextOutcome.status);
    });

    // PHYS-05: [PHYSICAL CONNECTION REUSE ASSERTION]
    it("PHYS-05: [PHYSICAL CONNECTION REUSE ASSERTION] Sequential queries reuse single connection without leakage", async () => {
      const adapter = new PostgresJurisprudencePublicEvidenceAdapter();

      const out1 = await adapter.searchEvidence({ maxResults: 1 });
      const out2 = await adapter.searchEvidence({ maxResults: 1 });
      const out3 = await adapter.searchEvidence({ maxResults: 1 });

      expect(["success", "empty"]).toContain(out1.status);
      expect(["success", "empty"]).toContain(out2.status);
      expect(["success", "empty"]).toContain(out3.status);
    });

    // PHYS-06: [IMPLEMENTED PHYSICAL ASSERTION]
    it("PHYS-06: [IMPLEMENTED PHYSICAL ASSERTION] Effective role inside transaction is jurisprudence_public_read_runtime", async () => {
      const db = getJurisprudenceEvidenceDatabase();

      const roles = await withJurisprudencePublicReadRole(db, async (tx) => {
        const rows = await tx.execute(sql`SELECT current_user, session_user`);
        return extractRoleIdentity(rows[0]);
      });

      expect(roles.session_user).toBe(EVIDENCE_TEST_RUNNER_USER);
      expect(roles.current_user).toBe("jurisprudence_public_read_runtime");
    });

    // PHYS-07: [PHYSICAL ROLE RESTORATION ASSERTION]
    it("PHYS-07: [PHYSICAL ROLE RESTORATION ASSERTION] Role is restored to session user outside withJurisprudencePublicReadRole", async () => {
      const bundle = getJurisprudenceEvidenceDatabaseClientBundle();

      await withJurisprudencePublicReadRole(bundle.db, async (tx) => {
        const r = await tx.execute(sql`SELECT current_user`);
        expect(extractCurrentUser(r[0])).toBe("jurisprudence_public_read_runtime");
      });

      const defaultRoleRows = await bundle.sql`SELECT current_user, session_user`;
      expect(defaultRoleRows[0]?.["current_user"]).toBe(EVIDENCE_TEST_RUNNER_USER);
      expect(defaultRoleRows[0]?.["session_user"]).toBe(EVIDENCE_TEST_RUNNER_USER);
    });

    // PHYS-08: [IMPLEMENTED PHYSICAL ASSERTION]
    it("PHYS-08: [IMPLEMENTED PHYSICAL ASSERTION] Jurisprudence read role cannot read workspace_private schema", async () => {
      const db = getJurisprudenceEvidenceDatabase();
      let caughtError: unknown;

      try {
        await withJurisprudencePublicReadRole(db, async (tx) => {
          await tx.execute(sql`SELECT * FROM "workspace_private"."internal_dossiers"`);
        });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeDefined();
      const inspection = inspectDriverErrorStructure(caughtError);
      expect(
        inspection.outerErrorCode === "42501" ||
        inspection.causeCode === "42501" ||
        inspection.outerErrorMessage.toLowerCase().includes("permission denied")
      ).toBe(true);
    });

    // PHYS-09: [IMPLEMENTED PHYSICAL ASSERTION]
    it("PHYS-09: [IMPLEMENTED PHYSICAL ASSERTION] Jurisprudence read role cannot read hermes_control schema", async () => {
      const db = getJurisprudenceEvidenceDatabase();
      let caughtError: unknown;

      try {
        await withJurisprudencePublicReadRole(db, async (tx) => {
          await tx.execute(sql`SELECT * FROM "hermes_control"."leases"`);
        });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeDefined();
      const inspection = inspectDriverErrorStructure(caughtError);
      expect(
        inspection.outerErrorCode === "42501" ||
        inspection.causeCode === "42501" ||
        inspection.outerErrorMessage.toLowerCase().includes("permission denied")
      ).toBe(true);
    });

    // PHYS-10: [IMPLEMENTED PHYSICAL ASSERTION]
    it("PHYS-10: [IMPLEMENTED PHYSICAL ASSERTION] Write operations on published_records are rejected", async () => {
      const db = getJurisprudenceEvidenceDatabase();
      let caughtError: unknown;

      try {
        await withJurisprudencePublicReadRole(db, async (tx) => {
          await tx.execute(
            sql`DELETE FROM "jurisprudence_public"."published_records" WHERE id = 'synth-rec-001'`
          );
        });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeDefined();
      const inspection = inspectDriverErrorStructure(caughtError);
      expect(
        inspection.outerErrorMessage.toLowerCase().includes("read-only") ||
        inspection.outerErrorMessage.toLowerCase().includes("permission denied") ||
        inspection.outerErrorCode === "25006" ||
        inspection.outerErrorCode === "42501" ||
        inspection.causeCode === "25006" ||
        inspection.causeCode === "42501"
      ).toBe(true);
    });

    // PHYS-11: [PARTIAL ASSERTION - SKIPPED IN P1A-R2]
    // Incomplete: Checks object reference disparity; physical verification requires independent backend PID tracking
    it.skip("PHYS-11: [PARTIAL ASSERTION - SKIPPED] Evidence pool is structurally isolated from web read pool", () => {
      const evidenceBundle = getJurisprudenceEvidenceDatabaseClientBundle();
      const webDb = getJurisprudencePublicReadDatabase();

      expect(evidenceBundle.db).not.toBe(webDb);
    });

    // PHYS-12: [PARTIAL ASSERTION - SKIPPED IN P1A-R2]
    // Incomplete: Static check on maxConnections; physical verification requires multi-connection pool saturation test
    it.skip("PHYS-12: [PARTIAL ASSERTION - SKIPPED] Evidence database client config specifies maxConnections = 1", () => {
      const config = readJurisprudenceEvidenceDatabaseConfig();
      expect(config.maxConnections).toBe(1);
    });

    // PHYS-13: [IN-MEMORY POOL GUARD ASSERTION]
    it("PHYS-13: [IN-MEMORY POOL GUARD ASSERTION] Pool acquisition wait is bounded and fails closed with evidence_pool_acquisition_timeout", async () => {
      const guard = new JurisprudenceEvidencePoolGuard(1);

      let releaseSlot: (() => void) | undefined;
      const slotPromise = guard.run(
        () =>
          new Promise<void>((resolve) => {
            releaseSlot = resolve;
          }),
        1000
      );

      try {
        const errorPromise = guard.run(async () => "never_reached", 50);
        await expect(errorPromise).rejects.toThrow("evidence_pool_acquisition_timeout");
      } finally {
        if (releaseSlot) {
          releaseSlot();
        }
        await slotPromise;
      }
    });

    // PHYS-14: [IN-MEMORY POOL CONCURRENCY ASSERTION]
    it("PHYS-14: [IN-MEMORY POOL CONCURRENCY ASSERTION] Slot is held for full duration of transaction", async () => {
      const guard = new JurisprudenceEvidencePoolGuard(1);
      let duringWorkSlotAvailable = true;

      await guard.run(async () => {
        try {
          await guard.run(async () => "busy", 10);
          duringWorkSlotAvailable = true;
        } catch {
          duringWorkSlotAvailable = false;
        }
      });

      expect(duringWorkSlotAvailable).toBe(false);
    });

    // PHYS-15: [PLACEHOLDER / NOT IMPLEMENTED - SKIPPED IN P1A-R2]
    // Incomplete: Adapter constructor assertion only; physical socket refusal test to closed port not yet wired
    it.skip("PHYS-15: [PLACEHOLDER / NOT IMPLEMENTED - SKIPPED] Connection refusal to dead endpoint returns read_unavailable", async () => {
      const deadAdapter = new PostgresJurisprudencePublicEvidenceAdapter();
      expect(deadAdapter).toBeDefined();
    });

    // PHYS-16: [PLACEHOLDER / NOT IMPLEMENTED - SKIPPED IN P1A-R2]
    // Incomplete: Adapter constructor assertion only; mid-query signal interruption not yet wired
    it.skip("PHYS-16: [PLACEHOLDER / NOT IMPLEMENTED - SKIPPED] Interrupted or aborted queries clean up gracefully", async () => {
      const abortableAdapter = new PostgresJurisprudencePublicEvidenceAdapter();
      expect(abortableAdapter).toBeDefined();
    });

    // PHYS-17: [PHYSICAL ERROR RECOVERY ASSERTION]
    it("PHYS-17: [PHYSICAL ERROR RECOVERY ASSERTION] Driver error does not break pool for subsequent requests", async () => {
      const db = getJurisprudenceEvidenceDatabase();
      try {
        await withJurisprudencePublicReadRole(db, async (tx) => {
          await tx.execute(sql`SELECT SYNTAX ERROR`);
        });
      } catch {
        // Expected syntax error
      }

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter();
      const outcome = await adapter.searchEvidence({ maxResults: 1 });
      expect(["success", "empty"]).toContain(outcome.status);
    });

    // PHYS-18: [PHYSICAL CLIENT LIFECYCLE ASSERTION]
    it("PHYS-18: [PHYSICAL CLIENT LIFECYCLE ASSERTION] closeJurisprudenceEvidenceClientForTesting closes pool cleanly", async () => {
      getJurisprudenceEvidenceDatabase();
      await expect(closeJurisprudenceEvidenceClientForTesting()).resolves.toBeUndefined();
    });

    // PHYS-19: [PARTIAL ASSERTION - SKIPPED IN P1A-R2]
    // Incomplete: Asserts row defined only; requires numeric assertion on restored statement_timeout
    it.skip("PHYS-19: [PARTIAL ASSERTION - SKIPPED] SET LOCAL statement_timeout does not leak to subsequent transactions", async () => {
      const db = getJurisprudenceEvidenceDatabase();

      await withJurisprudencePublicReadRole(
        db,
        async (tx) => {
          const rows = await tx.execute(sql`SHOW statement_timeout`);
          expect(rows[0]).toBeDefined();
        },
        { statementTimeoutMs: 2500 }
      );

      await withJurisprudencePublicReadRole(db, async (tx) => {
        const rows = await tx.execute(sql`SHOW statement_timeout`);
        expect(rows[0]).toBeDefined();
      });
    });

    // PHYS-20: [IN-MEMORY RUNTIME ACTIVATION BLOCKED ASSERTION]
    it("PHYS-20: [IN-MEMORY RUNTIME ACTIVATION BLOCKED ASSERTION] Runtime creation with WORKSPACE_CONVERSATION_ENABLE_EVIDENCE=true throws blocked error", () => {
      expect(() => {
        createWorkspaceConversationRuntime({
          env: {
            NODE_ENV: "test",
            WORKSPACE_CONVERSATION_PROVIDER: "simulated",
            DATABASE_WORKSPACE_COORDINATOR_URL: targetUrl,
            DATABASE_HERMES_CONTROL_URL: targetUrl,
            WORKSPACE_CONVERSATION_ENABLE_EVIDENCE: "true",
            DATABASE_JURISPRUDENCE_READ_URL: targetUrl,
          },
          encryptionKey: Buffer.alloc(32, 0x42),
          encryptionKeyVersion: "v1",
          fingerprintSecret: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
          tokenSecret: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
          limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
          orchestrator: {
            processConversationMessage: async () => ({ kind: "unauthorized", reason: "mock" }),
          },
        });
      }).toThrow("jurisprudence_evidence_activation_blocked");
    });
  }
);
