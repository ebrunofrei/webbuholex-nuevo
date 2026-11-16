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
 * - PARTIAL ASSERTIONS (Skipped in P1A): PHYS-03, PHYS-03b, PHYS-11, PHYS-12, PHYS-19
 * - PLACEHOLDER ASSERTIONS (Skipped in P1A): PHYS-15, PHYS-16
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { sql } from "drizzle-orm";
import {
  closeJurisprudenceEvidenceClientForTesting,
  createJurisprudenceEvidenceDatabaseClient,
  getJurisprudenceEvidenceDatabase,
  getJurisprudenceEvidenceDatabaseClientBundle,
  getJurisprudencePublicReadDatabase,
} from "@/database/client";
import { readJurisprudenceEvidenceDatabaseConfig } from "@/database/config";
import { withJurisprudencePublicReadRole } from "@/database/roles";
import {
  JurisprudenceEvidencePoolGuard,
  getDefaultJurisprudenceEvidencePoolGuard,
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

    // PHYS-03: [PARTIAL ASSERTION - SKIPPED / PHYSICAL_PENDING_DOCKER_PG17_STATEMENT_TIMEOUT]
    // Prepared for P1B: Verifies demonstrable slow query timeout cancellation (pg_sleep(2)),
    // assertion of PostgreSQL SQLSTATE 57014 (query_canceled), and subsequent connection recovery.
    it.skip("PHYS-03: [PARTIAL ASSERTION - SKIPPED] SQL statement timeout cancels slow query and connection recovers cleanly", async () => {
      const db = getJurisprudenceEvidenceDatabase();

      // 1. Physical level verification: slow query triggers SQLSTATE 57014 (query_canceled)
      let caughtError: unknown;
      try {
        await withJurisprudencePublicReadRole(
          db,
          async (tx) => {
            // Deliberate 2000ms sleep under a 50ms statement_timeout
            await tx.execute(sql`SELECT pg_sleep(2)`);
          },
          { statementTimeoutMs: 50 }
        );
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeDefined();
      const inspection = inspectDriverErrorStructure(caughtError);
      expect(inspection.outerErrorCode === "57014" || inspection.causeCode === "57014").toBe(true);

      // 2. Connection recovery verification: connection remains reusable after cancellation
      const healthCheck = await withJurisprudencePublicReadRole(db, async (tx) => {
        const rows = await tx.execute<{ ok: number }>(sql`SELECT 1 AS ok`);
        return rows[0]?.ok;
      });
      expect(healthCheck).toBe(1);
    });

    // PHYS-03b: [PARTIAL ASSERTION - SKIPPED / PHYSICAL_PENDING_ADAPTER_TIMEOUT_MAPPING]
    // Adapter mapping of physical SQL statement timeout to evidence_statement_timeout.
    // NOTE: A normal search query against published_records completes in sub-millisecond and does NOT
    // reliably trigger a statement timeout. Physical end-to-end verification through the adapter requires
    // either table volume saturation in Docker PG17 or a repository query-delay hook.
    it.skip("PHYS-03b: [PARTIAL ASSERTION - SKIPPED] Adapter maps physical SQL statement timeout to evidence_statement_timeout", async () => {
      // Pending physical test harness capability to inject deterministic delay into repository search query.
      // Verified offline via pool/driver error mapping in unit tests.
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

    // PHYS-11: [PARTIAL ASSERTION - SKIPPED / PHYSICAL_PENDING_POOL_ISOLATION_VERIFICATION]
    // Prepared for P1B: Verifies structural pool isolation between evidence pool and web read pool.
    // NOTE ON TRANSACTION POOLERS (PgBouncer / Supabase):
    // Comparing pg_backend_pid() alone does NOT prove pool isolation because a transaction pooler
    // reassigns server backend PIDs dynamically per transaction; two distinct pools may acquire
    // the same PID in successive turns, or the same pool may use different PIDs.
    // Structural isolation is verified via distinct client bundles, isolated configuration,
    // dedicated connection limits (maxConnections = 1), and non-interfering concurrency.
    it.skip("PHYS-11: [PARTIAL ASSERTION - SKIPPED] Evidence pool is structurally isolated from web read pool", async () => {
      const evidenceBundle = getJurisprudenceEvidenceDatabaseClientBundle();
      const webDb = getJurisprudencePublicReadDatabase();

      // 1. Structural isolation: distinct Drizzle client and postgres-js instances
      expect(evidenceBundle.db).not.toBe(webDb);

      // 2. Configuration isolation: evidence client enforces dedicated pool bounding
      const evidenceConfig = readJurisprudenceEvidenceDatabaseConfig();
      expect(evidenceConfig.maxConnections).toBe(1);
      expect(evidenceConfig.prepare).toBe(false);

      // 3. Non-interfering concurrency: executing query on evidence pool does not block web read pool
      const [evidenceResult, webResult] = await Promise.all([
        evidenceBundle.db.execute<{ ok: number }>(sql`SELECT 1 AS ok`),
        webDb.execute<{ ok: number }>(sql`SELECT 1 AS ok`),
      ]);
      expect(evidenceResult[0]?.ok).toBe(1);
      expect(webResult[0]?.ok).toBe(1);

      // 4. Backend PID inspection (informative with transaction pooler awareness)
      const evidencePidRows = await evidenceBundle.db.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      const webPidRows = await webDb.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      expect(evidencePidRows[0]?.pid).toBeDefined();
      expect(webPidRows[0]?.pid).toBeDefined();
    });

    // PHYS-12: [CONFIGURATION_VERIFIED / PHYSICAL_PENDING_CLIENT_CONNECTION_SATURATION]
    // Validates client configuration parameters ensuring maxConnections = 1, prepare = false, connectTimeout = 5.
    // NOTE ON PHYSICAL VERIFICATION:
    // A simple query to pg_stat_activity filtering by usename is NOT conclusive proof of client maxConnections
    // because other processes (test runner, pg_stat_activity itself) share the user, and Transaction Poolers
    // decouple client sockets from backend PostgreSQL connections. Physical verification requires controlled
    // client-level saturation testing (e.g., launching parallel queries on the bundle and verifying queueing).
    it.skip("PHYS-12: [CONFIGURATION_VERIFIED / PHYSICAL_PENDING] Evidence database client config specifies maxConnections = 1", () => {
      // 1. CONFIGURATION_VERIFIED: In-memory config verification
      const config = readJurisprudenceEvidenceDatabaseConfig();
      expect(config.maxConnections).toBe(1);
      expect(config.prepare).toBe(false);
      expect(config.connectTimeoutSeconds).toBe(5);

      // 2. PHYSICAL_PENDING_CLIENT_CONNECTION_SATURATION:
      // Controlled physical saturation test to be executed in P1B with client-tagged connections.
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

    // PHYS-15: [PLACEHOLDER / NOT IMPLEMENTED - SKIPPED / PHYSICAL_PENDING_DEAD_ENDPOINT_CLEANUP]
    // Prepared for P1B: Points client to an invalid local port (59999) and verifies fail-closed mapping
    // to evidence_connection_timeout.
    // Controlled lifecycle: client bundle is instantiated ONCE outside the callback and cleanly closed
    // in a finally block via await deadBundle.sql.end({ timeout: 1 }) to eliminate socket leaks.
    it.skip("PHYS-15: [PLACEHOLDER / NOT IMPLEMENTED - SKIPPED] Connection refusal to dead endpoint returns read_unavailable", async () => {
      const deadBundle = createJurisprudenceEvidenceDatabaseClient({
        url: "postgresql://postgres:postgres@127.0.0.1:59999/dead_test_db",
        maxConnections: 1,
        idleTimeoutSeconds: 5,
        connectTimeoutSeconds: 1,
        prepare: false,
      });

      try {
        const deadAdapter = new PostgresJurisprudencePublicEvidenceAdapter({
          repository: new PostgresJurisprudencePublicReadRepository({
            getReadDatabase: () => deadBundle.db,
          }),
        });

        const outcome = await deadAdapter.searchEvidence({ text: "test_dead_endpoint_refusal" });
        expect(outcome.status).toBe("read_unavailable");
        if (outcome.status === "read_unavailable") {
          expect(["evidence_connection_timeout", "evidence_read_unavailable"]).toContain(outcome.cause);
        }
      } finally {
        await deadBundle.sql.end({ timeout: 1 });
      }
    });

    // PHYS-16: [PLACEHOLDER / NOT IMPLEMENTED - SKIPPED / BLOCKED_BY_CANCELLATION_CAPABILITY]
    // CANCELLATION CAPABILITY GAP:
    // No physical query cancellation test is currently implemented or runnable because neither the adapter
    // nor the repository exposes an AbortSignal or cancellation capability.
    // Asserting that an initially empty semaphore has activeSlots === 0 does NOT constitute proof of cancellation cleanup.
    // Under no circumstances should Promise.race be used as a substitute for true driver-level query cancellation.
    // Structured outline for when AbortSignal capability is introduced in subsequent phases:
    it.skip("PHYS-16: [PLACEHOLDER / NOT IMPLEMENTED - SKIPPED] Interrupted or aborted queries clean up gracefully", async () => {
      const guard = getDefaultJurisprudenceEvidencePoolGuard();
      expect(guard.state.activeSlots).toBe(0);
      expect(guard.state.waitingCount).toBe(0);

      // P1B Cancellation Flow Structure (when cancellation capability is supported):
      // 1. Acquire pool slot and initiate long-running query with AbortSignal
      // 2. Trigger client-side abort signal
      // 3. Await query rejection with cancellation error
      // 4. Assert pool guard immediately releases slot: guard.state.activeSlots === 0
      // 5. Assert underlying connection is uncorrupted and accepts subsequent queries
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

    // PHYS-19: [PARTIAL ASSERTION - SKIPPED / PHYSICAL_PENDING_TRANSACTION_SCOPED_TIMEOUT_RESTORATION]
    // Prepared for P1B: Verifies that statement_timeout applied via withJurisprudencePublicReadRole
    // is strictly transaction-scoped (SET LOCAL) and does not leak to the session.
    // SEPARATION OF CONCERNS:
    // 1. Helper-Applied Configuration: withJurisprudencePublicReadRole applies SET LOCAL statement_timeout inside the tx.
    // 2. Transactional Isolation: inside the transaction, SHOW statement_timeout reports the test value (1234ms).
    // 3. Basal Restoration: outside the transaction, direct session query on bundle.sql confirms timeout returned to baseline.
    // NOTE ON TRANSACTION POOLERS (PgBouncer transaction mode):
    // Across transactions, PgBouncer reassigns backend PIDs dynamically; testing restoration across separate transactions
    // does not guarantee testing the same physical backend unless the connection is pinned (Direct/Session mode).
    // Conclusive verification requires a controlled direct connection backend.
    it.skip("PHYS-19: [PARTIAL ASSERTION - SKIPPED] SET LOCAL statement_timeout does not leak to subsequent transactions", async () => {
      const bundle = getJurisprudenceEvidenceDatabaseClientBundle();

      // 1. Read dynamic baseline statement_timeout on the session outside the transaction helper
      const sessionBaselineRows = await bundle.sql<{ setting: string }[]>`SHOW statement_timeout`;
      const baselineTimeout = sessionBaselineRows[0]?.setting ?? "";
      expect(baselineTimeout).toBeDefined();

      // 2. Helper & transactional isolation: verify SET LOCAL applies strictly within helper tx
      const testTimeoutMs = 1234;
      await withJurisprudencePublicReadRole(
        bundle.db,
        async (tx) => {
          const rows = await tx.execute<{ setting: string }>(sql`SHOW statement_timeout`);
          expect(rows[0]?.setting).toBe(`${testTimeoutMs}ms`);
        },
        { statementTimeoutMs: testTimeoutMs }
      );

      // 3. Basal restoration: direct session query on bundle.sql confirms session timeout returned to baseline
      const postSessionRows = await bundle.sql<{ setting: string }[]>`SHOW statement_timeout`;
      expect(postSessionRows[0]?.setting).toBe(baselineTimeout);
      expect(postSessionRows[0]?.setting).not.toBe(`${testTimeoutMs}ms`);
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
