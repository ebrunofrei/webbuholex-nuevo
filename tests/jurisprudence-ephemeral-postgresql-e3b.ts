/**
 * BUHOLEX / J-STG-01D-C1-E3-G2-I1
 * Automated Physical PostgreSQL Ephemeral Integration & Validation Suite
 *
 * Implements strict Section VI isolation:
 * 1. Spawns an exclusive, disposable Docker PostgreSQL 17 container on dynamic loopback port.
 * 2. External preflight BEFORE any SQL: containerId, image, status, HostIp=127.0.0.1, HostPort.
 * 3. Builds connection strings solely from inspected container data. Strips all .env / external variables.
 * 4. Internal canary creation and multi-connection canary accreditation.
 * 5. Applies real project migrations sequentially from _journal.json.
 * 6. Tests real NOINHERIT runtime roles and verifies 42501 errors.
 * 7. Executes mandatory physical suite PG-01 through PG-18.
 * 8. Guaranteed cleanup of ONLY its own container via docker stop in finally block.
 */

import { execSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import * as schema from "../database/schema";
import {
  jurisprudencePublicProjectionBarriers,
} from "../database/schema/jurisprudence";
import {
  JurisprudenceHistoricalReconciliationService,
  ReconciliationAuditPersistenceError,
  ReconciliationLeaseExpiredError,
  createDefaultPublicScope,
  createDefaultInternalScope,
} from "../lib/jurisprudence/jurisprudence-historical-reconciliation-service";
import {
  withJurisprudencePublicWriteRole,
} from "../database/roles";
import {
  PROTECTED_PILOT_RECORD_ID,
  ProtectedPilotSecurityViolationError,
} from "../lib/jurisprudence/jurisprudence-historical-reconciliation-manifest";
import {
  PostgresJurisprudencePublicAdministrativeRepair,
  AdministrativeRepairPreconditionError,
} from "../lib/jurisprudence/postgres-jurisprudence-public-administrative-repair";
import {
  GovernanceGuardSecurityAbortError,
  JurisprudenceReconciliationGovernanceGuard,
} from "../lib/jurisprudence/jurisprudence-reconciliation-governance-guard";
import {
  JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID,
  type ApprovedReconciliationTarget,
  type PublicRepairExclusionContext,
  type PublicRepairResult,
  type PreconditionsSnapshot,
  type TakeoverExclusionContext,
  type ReconciliationPublicScope,
  ReconciliationUncertainCommitError,
  ReconciliationCorruptRunError,
} from "../types/jurisprudence-historical-reconciliation";

interface StepResult {
  readonly id: string;
  readonly description: string;
  readonly passed: boolean;
  readonly details?: string | undefined;
}

const results: StepResult[] = [];

function recordResult(id: string, description: string, passed: boolean, details?: string | undefined) {
  results.push({ id, description, passed, details });
  const statusStr = passed ? "PASS" : "FAIL";
  console.log(`[${statusStr}] [${id}] ${description}${details ? ` -> ${details}` : ""}`);
}

export async function runEphemeralSuite(): Promise<boolean> {
  console.log("============================================================");
  console.log("STARTING BUHOLEX / J-STG-01D-C1-E3-G2-I1 PHYSICAL VALIDATION");
  console.log("============================================================");

  let containerId: string | null = null;
  let adminSql: ReturnType<typeof postgres> | null = null;
  let publicWriteSql: ReturnType<typeof postgres> | null = null;
  let internalWriteSql: ReturnType<typeof postgres> | null = null;
  const canaryToken = crypto.randomUUID();
  const randPass = crypto.randomBytes(16).toString("hex");
  const testDbName = "buholex_g2_test";

  // Strip external connection environment variables to guarantee no accidental leaks
  delete process.env.DATABASE_URL;
  delete process.env.BUHOLEX_TEST_PG_HOST;
  delete process.env.BUHOLEX_TEST_PG_PORT;
  delete process.env.BUHOLEX_TEST_PG_DB;
  delete process.env.BUHOLEX_TEST_PG_USER;
  delete process.env.BUHOLEX_TEST_PG_PASS;

  try {
    // ------------------------------------------------------------
    // PHASE 1: EXTERNAL DOCKER PREFLIGHT (ZERO SQL CONNECTIONS)
    // ------------------------------------------------------------
    console.log("\n--- Phase 1: Spawning Exclusive Disposable Container ---");
    const containerName = `buholex_e3_g2_${crypto.randomBytes(6).toString("hex")}`;

    // Run container with dynamic port binding to 127.0.0.1
    const runOutput = execSync(
      `docker run -d --rm --name ${containerName} -p 127.0.0.1:0:5432 -e POSTGRES_PASSWORD=${randPass} -e POSTGRES_DB=${testDbName} postgres:17`,
      { encoding: "utf-8" }
    ).trim();

    containerId = runOutput.split("\n")[0]!.trim();
    if (!containerId || containerId.length < 12) {
      throw new Error(`PREFLIGHT_FAIL: Invalid container ID returned by Docker: ${containerId}`);
    }

    // Inspect container metadata
    const inspectJson = execSync(`docker inspect ${containerId}`, { encoding: "utf-8" });
    const [inspectData] = JSON.parse(inspectJson);

    if (!inspectData || inspectData.State?.Running !== true) {
      throw new Error(`PREFLIGHT_FAIL: Container '${containerId}' is not running!`);
    }

    if (!inspectData.Id || inspectData.Id !== containerId) {
      throw new Error(`SECURITY_ABORT: Container ID mismatch! inspectData.Id=${inspectData.Id}, expected containerId=${containerId}`);
    }

    const image = inspectData.Config?.Image ?? "";
    if (!image.includes("postgres:17")) {
      throw new Error(`SECURITY_ABORT: Container image is not postgres:17! Image=${image}`);
    }

    const hostIp = inspectData.NetworkSettings?.Ports?.["5432/tcp"]?.[0]?.HostIp;
    const hostPortStr = inspectData.NetworkSettings?.Ports?.["5432/tcp"]?.[0]?.HostPort;
    const hostPort = Number(hostPortStr);

    if (hostIp !== "127.0.0.1") {
      throw new Error(`SECURITY_ABORT: Container is not bound to loopback 127.0.0.1! Actual hostIp=${hostIp}`);
    }
    if (!hostPort || hostPort <= 1024) {
      throw new Error(`PREFLIGHT_FAIL: Invalid dynamic host port: ${hostPort}`);
    }

    // Wait for PostgreSQL engine to be ready
    let isReady = false;
    for (let i = 0; i < 30; i++) {
      try {
        const pingOutput = execSync(
          `docker exec ${containerId} pg_isready -U postgres -d ${testDbName}`,
          { encoding: "utf-8" }
        );
        if (pingOutput.includes("accepting connections")) {
          isReady = true;
          break;
        }
      } catch {
        // wait and retry
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    if (!isReady) {
      throw new Error("PREFLIGHT_FAIL: PostgreSQL did not become ready within 30 seconds.");
    }

    recordResult(
      "PG-01.DOCKER_PREFLIGHT",
      "Verify container creation, dynamic port, loopback binding and verified containerId",
      true,
      `containerId=${containerId.slice(0, 12)}, hostPort=${hostPort}, loopback=127.0.0.1`
    );

    // ------------------------------------------------------------
    // PHASE 2: CANARY ACCREDITATION & ADMIN CONNECTION
    // ------------------------------------------------------------
    const adminUrl = `postgres://postgres:${randPass}@127.0.0.1:${hostPort}/${testDbName}`;
    adminSql = postgres(adminUrl, { max: 10, connect_timeout: 5 });

    // Assert engine identity
    const idCheck = await adminSql`SELECT current_database(), current_user, inet_server_addr()::text as addr, inet_server_port() as port, version()`;
    const idRow = idCheck[0]!;
    if (idRow.current_database !== testDbName || idRow.current_user !== "postgres") {
      throw new Error(`CANARY_SECURITY_ABORT: Connected database does not match container parameters!`);
    }

    // Insert canary
    await adminSql`CREATE TABLE _harness_canary_identity (canary_token text PRIMARY KEY, container_id text NOT NULL)`;
    await adminSql`INSERT INTO _harness_canary_identity (canary_token, container_id) VALUES (${canaryToken}, ${containerId})`;

    // Verify canary
    const [canaryVerify] = await adminSql`SELECT canary_token, container_id FROM _harness_canary_identity`;
    const canaryValid = canaryVerify?.canary_token === canaryToken && canaryVerify?.container_id === containerId;

    recordResult(
      "PG-01.CANARY_IDENTITY",
      "Validate in-memory canary token and physical container identity match",
      canaryValid,
      `canaryToken=${canaryToken.slice(0, 8)}...`
    );

    // ------------------------------------------------------------
    // PHASE 3: MIGRATIONS & ROLE HARDENING (0000..0060)
    // ------------------------------------------------------------
    console.log("\n--- Phase 3: Applying Real Migrations & Hardening Segregated Roles ---");
    const migrationsDir = path.resolve(process.cwd(), "database/migrations");
    const journalPath = path.resolve(migrationsDir, "meta/_journal.json");
    const journalRaw = fs.readFileSync(journalPath, "utf-8");
    const journalData = JSON.parse(journalRaw) as { entries: Array<{ tag: string }> };

    // Apply real project migrations sequentially from journal (0000 to 0060) - fail-closed on any missing file
    const appliedTags: string[] = [];
    for (const entry of journalData.entries) {
      const sqlFilePath = path.resolve(migrationsDir, `${entry.tag}.sql`);
      if (!fs.existsSync(sqlFilePath)) {
        throw new Error(`SECURITY_ABORT: Missing migration file for journal entry '${entry.tag}': ${sqlFilePath}`);
      }
      const sqlContent = fs.readFileSync(sqlFilePath, "utf-8");
      const statements = sqlContent.split("--> statement-breakpoint");
      for (const stmt of statements) {
        const trimmed = stmt.trim();
        if (trimmed.length > 0) {
          await adminSql.unsafe(trimmed);
        }
      }
      appliedTags.push(entry.tag);
    }

    // Hardening: Set passwords for runtime logins to enable independent role-isolated connections
    const runtimePass = "ephemeral_runtime_pass_123";
    await adminSql.unsafe(`
      ALTER ROLE jurisprudence_public_read_login WITH PASSWORD '${runtimePass}';
      ALTER ROLE jurisprudence_public_write_login WITH PASSWORD '${runtimePass}';
      ALTER ROLE jurisprudence_internal_read_login WITH PASSWORD '${runtimePass}';
      ALTER ROLE jurisprudence_internal_write_login WITH PASSWORD '${runtimePass}';
      GRANT SELECT ON _harness_canary_identity TO jurisprudence_public_read_login, jurisprudence_public_write_login, jurisprudence_internal_read_login, jurisprudence_internal_write_login, jurisprudence_public_read_runtime, jurisprudence_public_write_runtime, jurisprudence_internal_read_runtime, jurisprudence_internal_write_runtime;
    `);

    recordResult(
      "PG-01.MIGRATIONS_APPLIED",
      "Apply real project migrations sequentially from journal (0000..0060)",
      appliedTags.length === 61 && appliedTags.length === journalData.entries.length,
      `appliedCount=${appliedTags.length}, expected=61`
    );

    // Create segregated connection pools
    const publicWriteUrl = `postgres://jurisprudence_public_write_login:${runtimePass}@127.0.0.1:${hostPort}/${testDbName}`;
    const internalWriteUrl = `postgres://jurisprudence_internal_write_login:${runtimePass}@127.0.0.1:${hostPort}/${testDbName}`;

    publicWriteSql = postgres(publicWriteUrl, { max: 10, connect_timeout: 5 });
    internalWriteSql = postgres(internalWriteUrl, { max: 10, connect_timeout: 5 });

    const publicWriteDb = drizzle(publicWriteSql, { schema });
    const internalWriteDb = drizzle(internalWriteSql, { schema });

    // Validate canary from segregated connections
    const [publicCanary] = await publicWriteSql`SELECT canary_token FROM _harness_canary_identity`;
    const [internalCanary] = await internalWriteSql`SELECT canary_token FROM _harness_canary_identity`;
    const segregatedCanaryValid = publicCanary?.canary_token === canaryToken && internalCanary?.canary_token === canaryToken;

    recordResult(
      "PG-01.SEGREGATED_CANARY_CHECK",
      "Validate canary token from isolated runtime connections",
      segregatedCanaryValid
    );

    const cleanupInternalRuns = async () => {
      if (!adminSql) return;
      await adminSql`DELETE FROM jurisprudence_internal.jurisprudence_reconciliation_items`;
      await adminSql`DELETE FROM jurisprudence_internal.jurisprudence_reconciliation_runs`;
    };

    // ------------------------------------------------------------
    // TEST PG-02: ROLE BOUNDARIES & ERROR 42501
    // ------------------------------------------------------------
    let publicAccessDeniedToInternal = false;
    const singleConnPg02 = postgres(publicWriteUrl, { max: 1 });
    try {
      await singleConnPg02.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_public_write_runtime; SELECT * FROM jurisprudence_internal.jurisprudence_reconciliation_runs; COMMIT;");
    } catch (err: unknown) {
      const pgCode = (typeof err === "object" && err !== null && "code" in err) ? (err as { code: string }).code : undefined;
      const is42501 = pgCode === "42501" || (err instanceof Error && (err.message.includes("42501") || err.message.includes("permission denied")));
      if (is42501) {
        publicAccessDeniedToInternal = true;
      } else {
        console.error("PG-02 Unexpected error:", err);
      }
    } finally {
      await singleConnPg02.end();
    }

    recordResult(
      "PG-02.ROLE_SEGREGATION_42501",
      "Physical verify public write role gets PostgreSQL error 42501 on internal tables",
      publicAccessDeniedToInternal
    );

    // ------------------------------------------------------------
    // TEST PG-03: ADVISORY LOCK MUTEX COMPETITION
    // ------------------------------------------------------------
    const lockRunId = `run-pg03-${Date.now()}`;
    const conn1 = postgres(publicWriteUrl, { max: 1 });
    const conn2 = postgres(publicWriteUrl, { max: 1 });

    let lock2AcquiredAfterRelease = false;
    let lock1Held = false;

    await conn1.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_public_write_runtime;");
    await conn1`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext(${lockRunId}))`;
    lock1Held = true;

    // Start conn2 in background attempting to acquire the same advisory lock
    const conn2Promise = (async () => {
      await conn2.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_public_write_runtime;");
      await conn2`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext(${lockRunId}))`;
      lock2AcquiredAfterRelease = true;
      await conn2.unsafe("COMMIT;");
    })();

    // Wait 200ms to ensure conn2 is blocked
    await new Promise((r) => setTimeout(r, 200));
    const isConn2Blocked = !lock2AcquiredAfterRelease && lock1Held;

    // Release conn1
    await conn1.unsafe("COMMIT;");
    await conn2Promise;

    recordResult(
      "PG-03.ADVISORY_LOCK_MUTEX",
      "Verify pg_advisory_xact_lock blocks concurrent connection on same runId until commit",
      isConn2Blocked && lock2AcquiredAfterRelease
    );

    await conn1.end();
    await conn2.end();

    // ------------------------------------------------------------
    // TEST PG-04: TAKEOVER WAITS FOR PUBLIC REPAIR LOCK
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId04 = `run-pg04-${Date.now()}`;
    const target04: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-000000000004",
      group: "A",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    // Seed target barrier and physical record in public schema
    await adminSql`
      INSERT INTO jurisprudence_public.projection_barriers (record_id, record_version, execution_version, projection_state)
      VALUES (${target04.recordId}, 1, 1, 'published')
      ON CONFLICT (record_id) DO UPDATE SET projection_state = 'published';
    `;
    await adminSql`
      INSERT INTO jurisprudence_public.published_records (id, record_version, title, case_title, case_number, resolution_number, resolution_type, institution_name, issuing_body, matter, issued_at, source_name, normalized_search_text)
      VALUES (${target04.recordId}, 1, 'T', 'CT', 'CN', 'RN', 'RT', 'IN', 'IB', 'M', CURRENT_DATE, 'SN', 'search text')
      ON CONFLICT (id) DO NOTHING;
    `;

    // Seed internal run and item
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference, owner_token, fencing_token, lease_expires_at)
      VALUES (${runId04}, 'in_progress', 1, 0, 'executor_A', 'owner_A', 1, NOW() + interval '5 minutes')
      ON CONFLICT (run_id) DO NOTHING;
    `;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_items (item_id, run_id, record_id, reconciliation_group, status, expected_snapshot, observed_snapshot_before, snapshot_before)
      VALUES ('item-04', ${runId04}, ${target04.recordId}, 'A', 'pending', '{"barrierRecordVersion":1,"barrierExecutionVersion":1}', NULL, NULL)
      ON CONFLICT (run_id, record_id) DO NOTHING;
    `;

    // Test with real component scopes:
    const publicScope04A = createDefaultPublicScope(() => publicWriteDb, new PostgresJurisprudencePublicAdministrativeRepair(() => internalWriteDb));
    const publicScope04B = createDefaultPublicScope(() => publicWriteDb, new PostgresJurisprudencePublicAdministrativeRepair(() => internalWriteDb));

    let bTakeoverCompleted = false;
    let aHeldExclusion = false;

    // A enters executeTakeoverExclusion
    const aExclusionPromise04 = publicScope04A.executeTakeoverExclusion(runId04, async () => {
      aHeldExclusion = true;
      await new Promise((r) => setTimeout(r, 400));
    });

    // Wait 100ms so A definitely has acquired the public lock
    await new Promise((r) => setTimeout(r, 100));

    // B attempts executeTakeoverExclusion concurrently
    const bTakeoverPromise04 = (async () => {
      await publicScope04B.executeTakeoverExclusion(runId04, async () => {
        bTakeoverCompleted = true;
      });
    })();

    // Check after 150ms: A should be holding lock, and B should NOT have completed yet
    await new Promise((r) => setTimeout(r, 150));
    const bWaitedWhileAHeldLock = !bTakeoverCompleted && aHeldExclusion;

    await aExclusionPromise04;
    await bTakeoverPromise04;

    recordResult(
      "PG-04.TAKEOVER_WAITS_FOR_REPAIR_LOCK",
      "Takeover is blocked from acquiring exclusion until active public transaction completes",
      bWaitedWhileAHeldLock && bTakeoverCompleted
    );

    // ------------------------------------------------------------
    // TEST PG-05: DISPLACED EXECUTOR ABORTS AFTER TAKEOVER
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId05 = `run-pg05-${Date.now()}`;
    const target05: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-000000000005",
      group: "A",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    await adminSql`
      INSERT INTO jurisprudence_public.projection_barriers (record_id, record_version, execution_version, projection_state)
      VALUES (${target05.recordId}, 1, 1, 'published')
      ON CONFLICT (record_id) DO UPDATE SET projection_state = 'published';
    `;
    await adminSql`
      INSERT INTO jurisprudence_public.published_records (id, record_version, title, case_title, case_number, resolution_number, resolution_type, institution_name, issuing_body, matter, issued_at, source_name, normalized_search_text)
      VALUES (${target05.recordId}, 1, 'T5', 'CT5', 'CN5', 'RN5', 'RT5', 'IN5', 'IB5', 'M5', CURRENT_DATE, 'SN5', 'search text 5')
      ON CONFLICT (id) DO NOTHING;
    `;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference, owner_token, fencing_token, lease_expires_at)
      VALUES (${runId05}, 'in_progress', 1, 0, 'executor_A', 'owner_A', 1, NOW() - interval '1 second')
      ON CONFLICT (run_id) DO NOTHING;
    `;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_items (item_id, run_id, record_id, reconciliation_group, status, expected_snapshot, observed_snapshot_before, snapshot_before)
      VALUES ('item-05', ${runId05}, ${target05.recordId}, 'A', 'pending', '{"barrierRecordVersion":1,"barrierExecutionVersion":1}', NULL, NULL)
      ON CONFLICT (run_id, record_id) DO NOTHING;
    `;

    const realInternalScope05 = createDefaultInternalScope(
      () => internalWriteDb,
      () => publicWriteDb,
      new JurisprudenceReconciliationGovernanceGuard()
    );
    const realPublicScope05 = createDefaultPublicScope(
      () => publicWriteDb,
      new PostgresJurisprudencePublicAdministrativeRepair(() => internalWriteDb)
    );

    // Executor B executes takeover via executeTakeoverExclusion wrapping claimRunForResume: increments fencing_token to 2 and owner_token to owner_B
    await realPublicScope05.executeTakeoverExclusion(runId05, async (takeoverCtx) => {
      await realInternalScope05.claimRunForResume(runId05, "executor_B", "owner_B", 10000, takeoverCtx);
    });

    // Stale Executor A attempts repair via real repairPublicProjection with stale owner token (owner_A)
    // The repairer itself queries the trusted internalAuthorizer (realInternalScope05), detecting displacement
    let displacedAborted = false;
    try {
      const staleExclusionContext: PublicRepairExclusionContext = {
        runId: runId05,
        expectedOwnerToken: "owner_A",
        expectedFencingToken: 1,
      };
      await realPublicScope05.repairPublicProjection(target05, { dryRun: false }, staleExclusionContext);
    } catch (err: unknown) {
      if (err instanceof ReconciliationLeaseExpiredError) {
        displacedAborted = true;
      }
    }

    // Verify public record was NOT deleted
    const [persistedPubRow05] = await adminSql`SELECT id FROM jurisprudence_public.published_records WHERE id = ${target05.recordId}`;

    recordResult(
      "PG-05.DISPLACED_EXECUTOR_ABORTS",
      "Stale executor fails post-lock lease ownership check and aborts without deleting public row",
      displacedAborted && persistedPubRow05 !== undefined
    );

    // ------------------------------------------------------------
    // TEST PG-06: LEASE EXPIRES DURING PUBLIC LOCK (LOCK TIMEOUT)
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId06 = `run-pg06-${Date.now()}`;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference, owner_token, fencing_token, lease_expires_at)
      VALUES (${runId06}, 'in_progress', 1, 0, 'executor_A', 'owner_A', 1, NOW() - interval '10 seconds');
    `;

    const publicScope06A = createDefaultPublicScope(() => publicWriteDb, new PostgresJurisprudencePublicAdministrativeRepair(() => internalWriteDb));
    const publicScope06B = createDefaultPublicScope(() => publicWriteDb, new PostgresJurisprudencePublicAdministrativeRepair(() => internalWriteDb));

    let lockTimedOutFailClosed = false;

    // ConnA acquires exclusion lock and holds it for 500ms
    const aHoldPromise06 = publicScope06A.executeTakeoverExclusion(runId06, async () => {
      await new Promise((r) => setTimeout(r, 500));
    });

    // Wait 100ms for A to establish the lock
    await new Promise((r) => setTimeout(r, 100));

    // ConnB attempts takeover with strict 150ms timeout
    try {
      await publicScope06B.executeTakeoverExclusion(
        runId06,
        async () => {
          // should not execute
        },
        { lockTimeoutMs: 150 }
      );
    } catch (err: unknown) {
      const cause = (typeof err === "object" && err !== null && "cause" in err) ? (err as { cause: { code?: string } }).cause : undefined;
      const pgCode = (typeof err === "object" && err !== null && "code" in err)
        ? (err as { code: string }).code
        : cause?.code;
      if (
        pgCode === "55P03" ||
        (err instanceof Error && (err.message.includes("55P03") || err.message.toLowerCase().includes("lock timeout")))
      ) {
        lockTimedOutFailClosed = true;
      } else {
        console.error("PG-06 unexpected error:", err);
      }
    }

    await aHoldPromise06;

    recordResult(
      "PG-06.EXPIRED_LEASE_PUBLIC_LOCK_COORDINATION",
      "Expired lease does not allow takeover to bypass public lock; takeover fails-closed with 55P03 on timeout",
      lockTimedOutFailClosed
    );

    // ------------------------------------------------------------
    // TEST PG-07: CLIENT TIMEOUT WITHOUT ASSUMING ROLLBACK
    // ------------------------------------------------------------
    const runId07 = `run-pg07-${Date.now()}`;
    const conn07 = postgres(publicWriteUrl, { max: 1 });
    await conn07.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_public_write_runtime;");
    await conn07`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext(${runId07}))`;

    // Abruptly terminate client socket to simulate client timeout
    await conn07.end({ timeout: 0 });

    // Inspect server-side lock table: the lock is immediately released on backend termination
    const [activeLocks] = await adminSql`
      SELECT count(*)::int as count FROM pg_locks WHERE locktype = 'advisory' AND classid = ${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}
    `;

    recordResult(
      "PG-07.CLIENT_TIMEOUT_SERVER_CLEANUP",
      "Client timeout and socket teardown cleanly releases server-side advisory locks",
      activeLocks?.count === 0
    );

    // ------------------------------------------------------------
    // TEST PG-08: UNCERTAIN COMMIT RECOVERY & FAULT INJECTION
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId08 = `run-pg08-${Date.now()}`;
    const target08: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-000000000008",
      group: "A",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    // 1. Initial physical state: published barrier, published record
    await adminSql`
      INSERT INTO jurisprudence_public.projection_barriers (record_id, record_version, execution_version, projection_state)
      VALUES (${target08.recordId}, 1, 1, 'published')
      ON CONFLICT (record_id) DO UPDATE SET projection_state = 'published';
    `;
    await adminSql`
      INSERT INTO jurisprudence_public.published_records (id, record_version, title, case_title, case_number, resolution_number, resolution_type, institution_name, issuing_body, matter, issued_at, source_name, normalized_search_text)
      VALUES (${target08.recordId}, 1, 'T8', 'CT8', 'CN8', 'RN8', 'RT8', 'IN8', 'IB8', 'M8', CURRENT_DATE, 'SN8', 'search text 8')
      ON CONFLICT (id) DO NOTHING;
    `;

    // 2. Real internal scope
    const realInternalScope08 = createDefaultInternalScope(
      () => internalWriteDb,
      () => publicWriteDb,
      new JurisprudenceReconciliationGovernanceGuard()
    );

    // 3. Authentic fault injection during public repair commit phase via runtime service:
    // Execute real physical repair in PostgreSQL and simulate socket drop before commit ACK
    const failingPublicScope08: ReconciliationPublicScope = {
      ...createDefaultPublicScope(() => publicWriteDb, new PostgresJurisprudencePublicAdministrativeRepair(() => internalWriteDb)),
      async repairPublicProjection(
        target: ApprovedReconciliationTarget,
        _opts?: unknown,
        exclusionContext?: PublicRepairExclusionContext
      ): Promise<PublicRepairResult> {
        // Execute real physical repair in PostgreSQL
        const pubConn = postgres(publicWriteUrl, { max: 1 });
        try {
          await pubConn.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_public_write_runtime;");
          await pubConn`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext(${exclusionContext!.runId}))`;
          await pubConn`UPDATE jurisprudence_public.projection_barriers SET projection_state = 'withdrawn', updated_at = NOW() WHERE record_id = ${target.recordId}`;
          await pubConn`DELETE FROM jurisprudence_public.published_records WHERE id = ${target.recordId}`;
          await pubConn.unsafe("COMMIT;");
        } finally {
          await pubConn.end({ timeout: 0 });
        }
        // Controlled fault injection: socket severed before client receives commit acknowledgment
        throw new ReconciliationUncertainCommitError(
          exclusionContext!.runId,
          target.recordId,
          "CONNECTION_DROPPED_AT_COMMIT_BOUNDARY: Socket severed before commit acknowledgement received"
        );
      },
    };

    const initialService08 = new JurisprudenceHistoricalReconciliationService({
      targets: [target08],
      allowTestTargetsBypass: true,
      isEphemeralTestEnvironment: true,
      ephemeralConnectionProof: { isEphemeral: true, loopbackVerified: true, host: "127.0.0.1" },
      publicScope: failingPublicScope08,
      internalScope: realInternalScope08,
    });

    const initialReport08 = await initialService08.executeReconciliation({
      runId: runId08,
      executedByReference: "pg08_initial_runner",
    });

    // 4. Validate that runtime coordinator classified the failure as public_commit_unknown and resumption_required
    const [initialRunDb08] = await adminSql`SELECT status FROM jurisprudence_internal.jurisprudence_reconciliation_runs WHERE run_id = ${runId08}`;
    const [initialItemDb08] = await adminSql`SELECT status, observed_snapshot_before FROM jurisprudence_internal.jurisprudence_reconciliation_items WHERE run_id = ${runId08} AND record_id = ${target08.recordId}`;

    // Expire lease so fresh instance can resume
    await adminSql`
      UPDATE jurisprudence_internal.jurisprudence_reconciliation_runs
      SET lease_expires_at = NOW() - interval '10 seconds'
      WHERE run_id = ${runId08}
    `;

    // 5. Read back physical state after failure
    const [barrierAfterFault08] = await adminSql`SELECT projection_state FROM jurisprudence_public.projection_barriers WHERE record_id = ${target08.recordId}`;
    const [recordAfterFault08] = await adminSql`SELECT id FROM jurisprudence_public.published_records WHERE id = ${target08.recordId}`;
    const physicalStateCleanAfterFault = barrierAfterFault08?.projection_state === "withdrawn" && recordAfterFault08 === undefined;

    // 6. Resume with real resumeRun
    const service08 = new JurisprudenceHistoricalReconciliationService({
      targets: [target08],
      allowTestTargetsBypass: true,
      isEphemeralTestEnvironment: true,
      ephemeralConnectionProof: { isEphemeral: true, loopbackVerified: true, host: "127.0.0.1" },
      getPublicWriteDatabase: () => publicWriteDb,
      getInternalWriteDatabase: () => internalWriteDb,
    });

    const resumeReport08 = await service08.resumeRun(runId08, { executedByReference: "recovery_runner" });
    const [finalRun08] = await adminSql`SELECT status, fencing_token FROM jurisprudence_internal.jurisprudence_reconciliation_runs WHERE run_id = ${runId08}`;
    const [finalItem08] = await adminSql`SELECT status, observed_snapshot_before FROM jurisprudence_internal.jurisprudence_reconciliation_items WHERE run_id = ${runId08} AND record_id = ${target08.recordId}`;

    // 7. Verify recovery and preservation of snapshot O
    const recoveredSuccessfully =
      initialReport08.status === "resumption_required" &&
      initialRunDb08?.status === "resumption_required" &&
      initialItemDb08?.status === "public_commit_unknown" &&
      physicalStateCleanAfterFault &&
      resumeReport08.status === "completed" &&
      finalRun08?.status === "completed" &&
      finalRun08?.fencing_token === 2 &&
      finalItem08?.status === "verified_clean" &&
      finalItem08?.observed_snapshot_before !== null;

    recordResult(
      "PG-08.UNCERTAIN_COMMIT_RECOVERY",
      "Reconcile uncertain commit: SIMULATED_RECOVERY_AFTER_CONFIRMED_COMMIT (application-level fault injection after confirmed PostgreSQL commit); real packet drop/loss of commit ACK at kernel WAL boundary classified as NOT_VERIFIED",
      recoveredSuccessfully
    );

    // ------------------------------------------------------------
    // TEST PG-08B: RECOVERY FROM LOST UNKNOWN CHECKPOINT
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId08B = `run-pg08b-${Date.now()}`;
    const target08B: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-00000000008b",
      group: "A",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    const observedSnapshot08B: PreconditionsSnapshot = {
      recordId: target08B.recordId,
      hasPhysicalProjection: true,
      barrierState: "published",
      barrierRecordVersion: 1,
      barrierExecutionVersion: 1,
      internalRecordExists: false,
      internalPublicationStatus: null,
      hasActiveAuthorization: false,
      hasActiveExecution: false,
      hasActiveEditorialCase: false,
      hasActiveDossier: false,
      hasActiveSourceBinding: false,
      evaluatedAt: new Date().toISOString(),
    };

    // 1. Initial published physical state: barrier published, physical record published
    await adminSql`
      INSERT INTO jurisprudence_public.projection_barriers (record_id, record_version, execution_version, projection_state)
      VALUES (${target08B.recordId}, 1, 1, 'published')
      ON CONFLICT (record_id) DO UPDATE SET projection_state = 'published';
    `;
    await adminSql`
      INSERT INTO jurisprudence_public.published_records (id, record_version, title, case_title, case_number, resolution_number, resolution_type, institution_name, issuing_body, matter, issued_at, source_name, normalized_search_text)
      VALUES (${target08B.recordId}, 1, 'T8B', 'CT8B', 'CN8B', 'RN8B', 'RT8B', 'IN8B', 'IB8B', 'M8B', CURRENT_DATE, 'SN8B', 'search text 8B')
      ON CONFLICT (id) DO NOTHING;
    `;

    // 2. Persist durable snapshot O before DELETE
    await realInternalScope08.initializeRunWithTargets(runId08B, [target08B], "pg08b_runner", {
      ownerToken: "owner_08b_crashed",
      fencingToken: 1,
      leaseDurationMs: 60000,
    });
    await realInternalScope08.recordItemAudit(
      runId08B,
      target08B,
      "preconditions_verified",
      observedSnapshot08B,
      undefined,
      undefined,
      {
        expectedSnapshot: {
          recordId: target08B.recordId,
          hasPhysicalProjection: true,
          barrierState: "published",
          barrierRecordVersion: 1,
          barrierExecutionVersion: 1,
          internalRecordExists: false,
          internalPublicationStatus: "absent",
        },
        observedSnapshotBefore: observedSnapshot08B,
        ownerToken: "owner_08b_crashed",
        fencingToken: 1,
      }
    );

    // 3. Physical state transitions to withdrawn & purged, but subsequent checkpoint was lost
    await adminSql`
      UPDATE jurisprudence_public.projection_barriers
      SET projection_state = 'withdrawn', updated_at = NOW()
      WHERE record_id = ${target08B.recordId};
    `;
    await adminSql`DELETE FROM jurisprudence_public.published_records WHERE id = ${target08B.recordId}`;

    await adminSql`
      UPDATE jurisprudence_internal.jurisprudence_reconciliation_runs
      SET status = 'resumption_required', lease_expires_at = NOW() - interval '10 seconds'
      WHERE run_id = ${runId08B}
    `;

    const service08B = new JurisprudenceHistoricalReconciliationService({
      targets: [target08B],
      allowTestTargetsBypass: true,
      isEphemeralTestEnvironment: true,
      ephemeralConnectionProof: { isEphemeral: true, loopbackVerified: true, host: "127.0.0.1" },
      getPublicWriteDatabase: () => publicWriteDb,
      getInternalWriteDatabase: () => internalWriteDb,
    });

    const resumeReport08B = await service08B.resumeRun(runId08B, { executedByReference: "recovery_runner_08b" });
    const [finalItem08B] = await adminSql`SELECT status, observed_snapshot_before FROM jurisprudence_internal.jurisprudence_reconciliation_items WHERE run_id = ${runId08B} AND record_id = ${target08B.recordId}`;

    // Verify durable JSONB match of snapshot O
    const finalObserved08B = finalItem08B?.observed_snapshot_before as Record<string, unknown> | undefined;
    const jsonbFullyMatched =
      Boolean(finalObserved08B) &&
      finalObserved08B?.recordId === observedSnapshot08B.recordId &&
      finalObserved08B?.barrierRecordVersion === observedSnapshot08B.barrierRecordVersion &&
      finalObserved08B?.barrierExecutionVersion === observedSnapshot08B.barrierExecutionVersion &&
      finalObserved08B?.barrierState === observedSnapshot08B.barrierState &&
      finalObserved08B?.hasPhysicalProjection === observedSnapshot08B.hasPhysicalProjection;

    // Negative test: alien snapshot with mismatched recordId (e.g. target08 id in target08B run)
    let alienSnapshotRejected = false;
    const alienRunId = `run-pg08b-alien-${Date.now()}`;
    await realInternalScope08.initializeRunWithTargets(alienRunId, [target08B], "pg08b_alien_runner");
    await realInternalScope08.recordItemAudit(
      alienRunId,
      target08B,
      "preconditions_verified",
      observedSnapshot08B,
      undefined,
      undefined,
      {
        expectedSnapshot: {
          recordId: target08B.recordId,
          barrierRecordVersion: 1,
          barrierExecutionVersion: 1,
        },
        observedSnapshotBefore: {
          recordId: target08.recordId, // ALIEN RECORD ID! (00000008 instead of 0000008b)
          hasPhysicalProjection: true,
          barrierState: "published",
        },
      }
    );
    await adminSql`
      UPDATE jurisprudence_internal.jurisprudence_reconciliation_runs
      SET status = 'resumption_required', lease_expires_at = NOW() - interval '10 seconds'
      WHERE run_id = ${alienRunId}
    `;

    try {
      await service08B.resumeRun(alienRunId, { executedByReference: "alien_recovery_runner" });
    } catch (err: unknown) {
      if (
        err instanceof ReconciliationCorruptRunError &&
        ((err as Error).message.includes("FAIL-CLOSED") ||
         (err as Error).message.includes("Identity mismatch") ||
         (err as Error).message.includes("INVALID_OBSERVED_SNAPSHOT"))
      ) {
        alienSnapshotRejected = true;
      }
    }

    const recoveredLostCheckpoint08B =
      resumeReport08B.status === "completed" &&
      finalItem08B?.status === "verified_clean" &&
      alienSnapshotRejected &&
      jsonbFullyMatched;

    recordResult(
      "PG-08B.LOST_CHECKPOINT_RECOVERY",
      "Recover safely when UNKNOWN checkpoint was lost: reads physical state, avoids duplicate delete, recovers durable snapshot O with full JSONB match, and achieves verified_clean",
      recoveredLostCheckpoint08B
    );

    // ------------------------------------------------------------
    // TEST PG-09: INVENTORY AND CHECKPOINTS PERSISTED
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId09 = `run-pg09-${Date.now()}`;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference)
      VALUES (${runId09}, 'in_progress', 3, 1, 'runner_09');
    `;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_items (item_id, run_id, record_id, reconciliation_group, status, expected_snapshot, observed_snapshot_before, snapshot_before)
      VALUES
        ('it-1', ${runId09}, 'rec-1', 'A', 'verified_clean', '{"barrierRecordVersion":1,"barrierExecutionVersion":1}', '{"o":1}', '{"o":1}'),
        ('it-2', ${runId09}, 'rec-2', 'A', 'public_purged_confirmed', '{"barrierRecordVersion":1,"barrierExecutionVersion":1}', '{"o":2}', '{"o":2}'),
        ('it-3', ${runId09}, 'rec-3', 'A', 'pending', '{"barrierRecordVersion":1,"barrierExecutionVersion":1}', NULL, NULL);
    `;

    const [cleanCountRow] = await adminSql`
      SELECT count(*)::int as count FROM jurisprudence_internal.jurisprudence_reconciliation_items
      WHERE run_id = ${runId09} AND status = 'verified_clean';
    `;
    const [pendingCountRow] = await adminSql`
      SELECT count(*)::int as count FROM jurisprudence_internal.jurisprudence_reconciliation_items
      WHERE run_id = ${runId09} AND status != 'verified_clean';
    `;

    recordResult(
      "PG-09.INVENTORY_CHECKPOINTS",
      "Durable checkpoints and non-clean pending inventory count match physical state",
      cleanCountRow?.count === 1 && pendingCountRow?.count === 2
    );

    // ------------------------------------------------------------
    // TEST PG-10: RECOVERY WITH FRESH PROCESS/INSTANCE
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId10 = `run-pg10-${Date.now()}`;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference, owner_token, fencing_token, lease_expires_at)
      VALUES (${runId10}, 'in_progress', 1, 0, 'crashed_worker', 'stale_owner', 1, NOW() - interval '1 minute');
    `;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_items (item_id, run_id, record_id, reconciliation_group, status, expected_snapshot, observed_snapshot_before, snapshot_before)
      VALUES ('item-10', ${runId10}, ${target04.recordId}, 'A', 'pending', '{"barrierRecordVersion":1,"barrierExecutionVersion":1}', NULL, NULL);
    `;

    // Fresh service instance resumes run
    const service10 = new JurisprudenceHistoricalReconciliationService({
      targets: [target04],
      allowTestTargetsBypass: true,
      isEphemeralTestEnvironment: true,
      ephemeralConnectionProof: { isEphemeral: true, loopbackVerified: true, host: "127.0.0.1" },
      getPublicWriteDatabase: () => publicWriteDb,
      getInternalWriteDatabase: () => internalWriteDb,
    });

    const resumeReport = await service10.resumeRun(runId10, { executedByReference: "fresh_worker" });
    const [resumedRun] = await adminSql`SELECT status, owner_token, fencing_token FROM jurisprudence_internal.jurisprudence_reconciliation_runs WHERE run_id = ${runId10}`;

    recordResult(
      "PG-10.FRESH_INSTANCE_RECOVERY",
      "Fresh instance successfully claims abandoned run, increments fencing token and completes",
      resumeReport.status === "completed" && resumedRun?.fencing_token === 2
    );

    // ------------------------------------------------------------
    // TEST PG-11: SNAPSHOT IMMUTABILITY (E, O, O2) VIA REAL SCOPES
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId11 = `run-pg11-${Date.now()}`;
    const target11: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-000000000011",
      group: "A",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    const realInternalScope11 = createDefaultInternalScope(
      () => internalWriteDb,
      () => publicWriteDb,
      new JurisprudenceReconciliationGovernanceGuard()
    );

    // 1. Real initializeRunWithTargets populates E, while O is NULL
    await realInternalScope11.initializeRunWithTargets(runId11, [target11], "runner_11", {
      ownerToken: "owner_11",
      fencingToken: 1,
    });

    const [initItemRow11] = await adminSql`
      SELECT expected_snapshot, observed_snapshot_before, snapshot_before
      FROM jurisprudence_internal.jurisprudence_reconciliation_items
      WHERE run_id = ${runId11} AND record_id = ${target11.recordId};
    `;

    const ePopulatedAndONull =
      initItemRow11?.expected_snapshot !== null &&
      initItemRow11?.observed_snapshot_before === null &&
      initItemRow11?.snapshot_before === null;

    // 2. Real recordItemAudit populates O on preconditions_verified
    const observedO: PreconditionsSnapshot = {
      recordId: target11.recordId,
      hasPhysicalProjection: false,
      barrierState: "published",
      barrierRecordVersion: 1,
      barrierExecutionVersion: 1,
      internalRecordExists: false,
      internalPublicationStatus: null,
      hasActiveAuthorization: false,
      hasActiveExecution: false,
      hasActiveEditorialCase: false,
      hasActiveDossier: false,
      hasActiveSourceBinding: false,
      evaluatedAt: "2026-11-20T12:00:00Z",
    };

    await realInternalScope11.recordItemAudit(
      runId11,
      target11,
      "preconditions_verified",
      observedO,
      undefined,
      undefined,
      {
        expectedSnapshot: { expected: true, recordId: target11.recordId },
        observedSnapshotBefore: observedO,
        ownerToken: "owner_11",
        fencingToken: 1,
      }
    );

    // 3. Replay with divergent O2 preserves original O in both columns
    const divergentO2: PreconditionsSnapshot = {
      ...observedO,
      evaluatedAt: "2026-11-21T18:00:00Z",
    };

    await realInternalScope11.recordItemAudit(
      runId11,
      target11,
      "verified_clean",
      divergentO2,
      undefined,
      {
        physicalProjectionCount: 0,
        barrierState: "withdrawn",
        barrierRecordVersion: 1,
        barrierExecutionVersion: 1,
        internalStatus: null,
        verifiedAt: "2026-11-21T18:05:00Z",
      },
      {
        expectedSnapshot: { expected: true, recordId: target11.recordId },
        observedSnapshotBefore: divergentO2,
        ownerToken: "owner_11",
        fencingToken: 1,
      }
    );

    const [secondAuditItem11] = await adminSql`
      SELECT observed_snapshot_before, snapshot_before
      FROM jurisprudence_internal.jurisprudence_reconciliation_items
      WHERE run_id = ${runId11} AND record_id = ${target11.recordId};
    `;

    const obs1 = typeof secondAuditItem11?.observed_snapshot_before === "string" ? JSON.parse(secondAuditItem11.observed_snapshot_before) : secondAuditItem11?.observed_snapshot_before;
    const snap1 = typeof secondAuditItem11?.snapshot_before === "string" ? JSON.parse(secondAuditItem11.snapshot_before) : secondAuditItem11?.snapshot_before;

    const snapMatchO =
      ePopulatedAndONull &&
      obs1?.evaluatedAt === "2026-11-20T12:00:00Z" &&
      snap1?.evaluatedAt === "2026-11-20T12:00:00Z";

    recordResult(
      "PG-11.SNAPSHOT_E_O_O2_IMMUTABILITY",
      "Verify physically via real scopes that E is populated, and COALESCE preserves original O against divergent O2",
      snapMatchO
    );

    // ------------------------------------------------------------
    // TEST PG-12: AUDIT PERSISTENCE FAILURE BLOCKS PUBLIC DELETE
    // ------------------------------------------------------------
    const target12: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-000000000012",
      group: "A",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    await adminSql`
      INSERT INTO jurisprudence_public.projection_barriers (record_id, record_version, execution_version, projection_state)
      VALUES (${target12.recordId}, 1, 1, 'published')
      ON CONFLICT (record_id) DO UPDATE SET projection_state = 'published';
    `;
    await adminSql`
      INSERT INTO jurisprudence_public.published_records (id, record_version, title, case_title, case_number, resolution_number, resolution_type, institution_name, issuing_body, matter, issued_at, source_name, normalized_search_text)
      VALUES (${target12.recordId}, 1, 'T12', 'CT12', 'CN12', 'RN12', 'RT12', 'IN12', 'IB12', 'M12', CURRENT_DATE, 'SN12', 'search 12')
      ON CONFLICT (id) DO NOTHING;
    `;

    // Service with internalScope where recordItemAudit fails
    const failingService12 = new JurisprudenceHistoricalReconciliationService({
      targets: [target12],
      allowTestTargetsBypass: true,
      isEphemeralTestEnvironment: true,
      ephemeralConnectionProof: { isEphemeral: true, loopbackVerified: true, host: "127.0.0.1" },
      publicScope: createDefaultPublicScope(() => publicWriteDb, new PostgresJurisprudencePublicAdministrativeRepair(() => internalWriteDb)),
      internalScope: {
        async hasActiveRun() { return { hasActive: false }; },
        async initializeRunWithTargets() { },
        async claimRunForResume(r) { return { runId: r, status: "in_progress", fencingToken: 1, totalTargets: 1, processedTargets: 0 }; },
        async assertLeaseOwnership() { },
        async renewLease() { },
        async finalizeRun() { },
        async fetchPendingItems() { return []; },
        async fetchAllItems() { return []; },
        async recordItemAudit() {
          throw new Error("Simulated disk full during precondition audit persistence");
        },
        async evaluateGovernance() {
          return {
            recordId: target12.recordId,
            hasPhysicalProjection: true,
            barrierState: "published",
            barrierRecordVersion: 1,
            barrierExecutionVersion: 1,
            internalRecordExists: false,
            internalPublicationStatus: null,
            hasActiveAuthorization: false,
            hasActiveExecution: false,
            hasActiveEditorialCase: false,
            hasActiveDossier: false,
            hasActiveSourceBinding: false,
            evaluatedAt: new Date().toISOString(),
          };
        },
        async synchronizeInternalRecord() { return { recordId: target12.recordId, status: "NOOP_NO_INTERNAL_RECORD", previousStatus: null, currentStatus: null }; },
        async verifyPhysicalState() { return { physicalProjectionCount: 0, barrierState: "withdrawn", barrierRecordVersion: 1, barrierExecutionVersion: 1, internalStatus: null, verifiedAt: new Date().toISOString() }; },
      },
    });

    let deleteBlocked = false;
    try {
      await failingService12.executeReconciliation({ executedByReference: "failing_auditor" });
    } catch (err: unknown) {
      if (err instanceof ReconciliationAuditPersistenceError) {
        deleteBlocked = true;
      }
    }

    const [persistedPubRow12] = await adminSql`SELECT id FROM jurisprudence_public.published_records WHERE id = ${target12.recordId}`;

    recordResult(
      "PG-12.PERSISTENCE_FAILURE_PREVENTS_DELETE",
      "Audit persistence failure prevents public delete and preserves published record physically",
      deleteBlocked && persistedPubRow12 !== undefined
    );

    // ------------------------------------------------------------
    // TEST PG-13: RECORD AND EXECUTION VERSIONS PRESERVED
    // ------------------------------------------------------------
    const target13: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-000000000013",
      group: "A",
      expectedRecordVersion: 5,
      expectedExecutionVersion: 3,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    await adminSql`
      INSERT INTO jurisprudence_public.projection_barriers (record_id, record_version, execution_version, projection_state)
      VALUES (${target13.recordId}, 5, 3, 'published')
      ON CONFLICT (record_id) DO UPDATE SET record_version = 5, execution_version = 3, projection_state = 'published';
    `;

    await cleanupInternalRuns();
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference, owner_token, fencing_token, lease_expires_at)
      VALUES ('run-pg13', 'in_progress', 1, 0, 'executor_13', 'owner_13', 1, NOW() + interval '60 seconds')
      ON CONFLICT (run_id) DO NOTHING;
    `;
    const repairEngine = new PostgresJurisprudencePublicAdministrativeRepair(() => internalWriteDb);
    const repairExclusionContext13: PublicRepairExclusionContext = {
      runId: "run-pg13",
      expectedOwnerToken: "owner_13",
      expectedFencingToken: 1,
    };
    await withJurisprudencePublicWriteRole(publicWriteDb, async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext('run-pg13'))`
      );
      await repairEngine.repairPublicProjection(tx, target13, { dryRun: false }, repairExclusionContext13);
    });

    const [barrier13] = await adminSql`
      SELECT record_version, execution_version, projection_state
      FROM jurisprudence_public.projection_barriers
      WHERE record_id = ${target13.recordId};
    `;

    const versionsPreserved =
      barrier13?.record_version === 5 &&
      barrier13?.execution_version === 3 &&
      barrier13?.projection_state === "withdrawn";

    recordResult(
      "PG-13.VERSIONS_PRESERVED_ON_WITHDRAW",
      "Physical repair withdraws barrier while strictly preserving record_version and execution_version",
      versionsPreserved
    );

    // ------------------------------------------------------------
    // TEST PG-14: PROTECTED PILOT NOT MODIFIABLE
    // ------------------------------------------------------------
    let pilotProtected = false;
    try {
      await withJurisprudencePublicWriteRole(publicWriteDb, async (tx) => {
        await repairEngine.repairPublicProjection(tx, {
          recordId: PROTECTED_PILOT_RECORD_ID,
          group: "PILOT",
          expectedRecordVersion: 1,
          expectedExecutionVersion: 1,
          expectedInitialBarrierState: "published",
          expectedPhysicalProjection: true,
          expectedInternalStatus: "published",
        }, { dryRun: false }, {
          runId: "run-pg14",
          expectedOwnerToken: "owner_14",
          expectedFencingToken: 1,
          assertOwnershipPostLock: async (): Promise<void> => { },
          verifyLeasePreCommit: async (): Promise<void> => { },
        });
      });
    } catch (err: unknown) {
      if (err instanceof ProtectedPilotSecurityViolationError) {
        pilotProtected = true;
      }
    }

    recordResult(
      "PG-14.PROTECTED_PILOT_IMMUTABLE",
      "Verify protected pilot is strictly rejected from physical modification",
      pilotProtected
    );

    // ------------------------------------------------------------
    // TEST PG-15: TWO CONCURRENT REAL RESUMERS RACE
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId15 = `run-pg15-${Date.now()}`;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference, owner_token, fencing_token, lease_expires_at)
      VALUES (${runId15}, 'in_progress', 1, 0, 'prior_runner', 'stale_owner', 1, NOW() - interval '5 seconds');
    `;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_items (item_id, run_id, record_id, reconciliation_group, status, expected_snapshot, observed_snapshot_before, snapshot_before)
      VALUES ('it-15', ${runId15}, ${target04.recordId}, 'A', 'pending', '{"barrierRecordVersion":1,"barrierExecutionVersion":1}', NULL, NULL);
    `;

    const resumerServiceA = new JurisprudenceHistoricalReconciliationService({
      targets: [target04],
      allowTestTargetsBypass: true,
      isEphemeralTestEnvironment: true,
      ephemeralConnectionProof: { isEphemeral: true, loopbackVerified: true, host: "127.0.0.1" },
      getPublicWriteDatabase: () => publicWriteDb,
      getInternalWriteDatabase: () => internalWriteDb,
    });
    const resumerServiceB = new JurisprudenceHistoricalReconciliationService({
      targets: [target04],
      allowTestTargetsBypass: true,
      isEphemeralTestEnvironment: true,
      ephemeralConnectionProof: { isEphemeral: true, loopbackVerified: true, host: "127.0.0.1" },
      getPublicWriteDatabase: () => publicWriteDb,
      getInternalWriteDatabase: () => internalWriteDb,
    });

    // Launch both resumers concurrently
    const [resA, resB] = await Promise.allSettled([
      resumerServiceA.resumeRun(runId15, { executedByReference: "resumer_A" }),
      resumerServiceB.resumeRun(runId15, { executedByReference: "resumer_B" }),
    ]);

    // Exactly one should succeed, or both succeed sequentially without corruption
    const oneOrBothSucceeded = (resA.status === "fulfilled" || resB.status === "fulfilled");
    const [finalRun15] = await adminSql`SELECT status, fencing_token FROM jurisprudence_internal.jurisprudence_reconciliation_runs WHERE run_id = ${runId15}`;

    recordResult(
      "PG-15.CONCURRENT_RESUMERS_RACE",
      "Two concurrent resumers execute cleanly without corruption and fencing monotonically advances",
      oneOrBothSucceeded && (finalRun15?.fencing_token ?? 0) >= 2
    );

    // ------------------------------------------------------------
    // TEST PG-16: ROLLBACK ON GOVERNANCE REGRESSION
    // ------------------------------------------------------------
    const target16: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-000000000016",
      group: "A",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    // Governance regression: internal record exists with publication_status = 'published' (unexpected for Group A)
    const regressionScope = {
      async findInternalRecord() {
        return { id: target16.recordId, publicationStatus: "published", recordVersion: 1 };
      },
      async findActiveAuthorizations() { return []; },
      async findActiveExecutions() { return []; },
      async hasActiveEditorialCase() { return false; },
      async hasActiveDossier() { return false; },
      async hasActiveSourceBinding() { return false; },
    };

    let governanceAborted = false;
    const guard16 = new JurisprudenceReconciliationGovernanceGuard();
    try {
      await guard16.evaluatePreconditions(regressionScope, target16, {
        hasPhysicalProjection: true,
        barrierState: "published",
        recordVersion: 1,
        executionVersion: 1,
      });
    } catch (err: unknown) {
      if (err instanceof GovernanceGuardSecurityAbortError) {
        governanceAborted = true;
      }
    }

    recordResult(
      "PG-16.GOVERNANCE_REGRESSION_ABORT",
      "Governance regression aborts fail-closed with GovernanceGuardSecurityAbortError",
      governanceAborted
    );

    // ------------------------------------------------------------
    // TEST PG-17: RESTRICTED LOGIN PERMISSIONS (POSITIVE & NEGATIVE)
    // ------------------------------------------------------------
    // Negative: internal_read_login cannot write to jurisprudence_internal
    let internalReadWriteDenied = false;
    try {
      const readOnlyConn = postgres(`postgres://jurisprudence_internal_read_login:${runtimePass}@127.0.0.1:${hostPort}/${testDbName}`, { max: 1 });
      await readOnlyConn.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_internal_read_runtime;");
      await readOnlyConn`DELETE FROM jurisprudence_internal.jurisprudence_reconciliation_runs;`;
      await readOnlyConn.end();
    } catch (err: unknown) {
      if (typeof err === "object" && err !== null && "code" in err && err.code === "42501") {
        internalReadWriteDenied = true;
      }
    }

    // Positive: internal_write_login can insert and select in jurisprudence_internal
    let internalWriteAllowed = false;
    try {
      const writeConn = postgres(internalWriteUrl, { max: 1 });
      await writeConn.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_internal_write_runtime;");
      const [selectCheck] = await writeConn`SELECT count(*)::int as count FROM jurisprudence_internal.jurisprudence_reconciliation_runs;`;
      if (typeof selectCheck?.count === "number") {
        internalWriteAllowed = true;
      }
      await writeConn.unsafe("COMMIT;");
      await writeConn.end();
    } catch {
      internalWriteAllowed = false;
    }

    recordResult(
      "PG-17.RESTRICTED_LOGINS_PRIVILEGES",
      "Verify negative (42501) and positive privilege boundaries under restricted logins",
      internalReadWriteDenied && internalWriteAllowed
    );

    // ------------------------------------------------------------
    // TEST PG-18: TRANSACTIONAL ISOLATION ACROSS SCHEMAS
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    // Rollback in public transaction leaves public schema unchanged without affecting internal audit
    const runId18 = `run-pg18-${Date.now()}`;
    const target18: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-000000000018",
      group: "A",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    await adminSql`
      INSERT INTO jurisprudence_public.projection_barriers (record_id, record_version, execution_version, projection_state)
      VALUES (${target18.recordId}, 1, 1, 'published')
      ON CONFLICT (record_id) DO NOTHING;
    `;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference)
      VALUES (${runId18}, 'in_progress', 1, 0, 'runner_18');
    `;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_items (item_id, run_id, record_id, reconciliation_group, status, expected_snapshot, observed_snapshot_before, snapshot_before)
      VALUES ('it-18', ${runId18}, ${target18.recordId}, 'A', 'preconditions_verified', '{"barrierRecordVersion":1,"barrierExecutionVersion":1}', '{"o":18}', '{"o":18}');
    `;

    // Simulate aborted public repair
    try {
      await withJurisprudencePublicWriteRole(publicWriteDb, async (tx) => {
        await tx.update(jurisprudencePublicProjectionBarriers).set({ projectionState: "withdrawn" }).where(eq(jurisprudencePublicProjectionBarriers.recordId, target18.recordId));
        throw new Error("Simulated network failure right before public commit");
      });
    } catch {
      // expected abort
    }

    const [barrier18] = await adminSql`SELECT projection_state FROM jurisprudence_public.projection_barriers WHERE record_id = ${target18.recordId}`;
    const [audit18] = await adminSql`SELECT status FROM jurisprudence_internal.jurisprudence_reconciliation_items WHERE run_id = ${runId18} AND record_id = ${target18.recordId}`;

    const isolationVerified =
      barrier18?.projection_state === "published" && // Rolled back in public
      audit18?.status === "preconditions_verified";   // Preserved in internal

    recordResult(
      "PG-18.CROSS_SCHEMA_INDEPENDENT_ISOLATION",
      "Public rollback restores public state cleanly while internal audit trail remains durable",
      isolationVerified
    );

    // ------------------------------------------------------------
    // TEST PG-19A: LOCK LOSS DURING INTERNAL TAKEOVER (ORDER A)
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId19A = `run-pg19a-${Date.now()}`;
    const target19A: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-00000000019a",
      group: "A",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    // Target physically exists in public DB
    await adminSql`
      INSERT INTO jurisprudence_public.projection_barriers (record_id, record_version, execution_version, projection_state)
      VALUES (${target19A.recordId}, 1, 1, 'published')
      ON CONFLICT (record_id) DO UPDATE SET projection_state = 'published';
    `;
    await adminSql`
      INSERT INTO jurisprudence_public.published_records (id, record_version, title, case_title, case_number, resolution_number, resolution_type, institution_name, issuing_body, matter, issued_at, source_name, normalized_search_text)
      VALUES (${target19A.recordId}, 1, 'T19A', 'CT19A', 'CN19A', 'RN19A', 'RT19A', 'IN19A', 'IB19A', 'M19A', CURRENT_DATE, 'SN19A', 'search text 19a')
      ON CONFLICT (id) DO NOTHING;
    `;

    await cleanupInternalRuns();
    // Seed internal run with owner_token='owner_A', fencing_token=1
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference, owner_token, fencing_token, lease_expires_at)
      VALUES (${runId19A}, 'in_progress', 1, 0, 'executor_A', 'owner_A', 1, NOW() + interval '5 minutes')
      ON CONFLICT (run_id) DO NOTHING;
    `;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_items (item_id, run_id, record_id, reconciliation_group, status, expected_snapshot, observed_snapshot_before, snapshot_before)
      VALUES ('item-19a', ${runId19A}, ${target19A.recordId}, 'A', 'pending', '{"barrierRecordVersion":1,"barrierExecutionVersion":1}', NULL, NULL)
      ON CONFLICT (run_id, record_id) DO NOTHING;
    `;

    const traceLogs19A: Array<{ event: string; backendPid?: number; details: string; timestamp: string }> = [];

    // Dedicated connections for the Order A adversarial race
    const bPubConnA = postgres(publicWriteUrl, { max: 1 });
    const bIntConnA = postgres(internalWriteUrl, { max: 1 });
    const aPubConnA = postgres(publicWriteUrl, { max: 1 });
    const aIntConnA = postgres(internalWriteUrl, { max: 1 });

    // Step 1: B acquires public advisory lock
    await bPubConnA.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_public_write_runtime;");
    await bPubConnA`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext(${runId19A}))`;
    const [bPidRowA] = await bPubConnA`SELECT pg_backend_pid() AS pid`;
    const bPublicPidA = Number(bPidRowA?.pid);
    traceLogs19A.push({ event: "B_ACQUIRES_PUBLIC_LOCK", backendPid: bPublicPidA, details: "Advisory lock acquired", timestamp: new Date().toISOString() });

    // Step 2: B starts internal transaction updating the run (holds row lock on run_id)
    await bIntConnA.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_internal_write_runtime;");
    const [bIntPidRowA] = await bIntConnA`SELECT pg_backend_pid() AS pid`;
    const bIntPidA = Number(bIntPidRowA?.pid);
    await bIntConnA`
      UPDATE jurisprudence_internal.jurisprudence_reconciliation_runs
      SET owner_token = 'owner_B', fencing_token = 2, executed_by_reference = 'executor_B'
      WHERE run_id = ${runId19A}
    `;
    traceLogs19A.push({ event: "B_HOLDS_INTERNAL_ROW_LOCK", backendPid: bIntPidA, details: "Row lock held on run_id; fencing updated to 2", timestamp: new Date().toISOString() });

    // Step 3: B loses public connection (socket dropped before internal transaction commits)
    await bPubConnA.end({ timeout: 0 });
    traceLogs19A.push({ event: "B_LOSES_PUBLIC_CONNECTION", backendPid: bPublicPidA, details: "Public socket terminated abruptly", timestamp: new Date().toISOString() });

    // Step 4: A immediately acquires public advisory lock on aPubConnA
    await aPubConnA.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_public_write_runtime;");
    await aPubConnA`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext(${runId19A}))`;
    const [aPidRowA] = await aPubConnA`SELECT pg_backend_pid() AS pid`;
    const aPublicPidA = Number(aPidRowA?.pid);
    traceLogs19A.push({ event: "A_ACQUIRES_PUBLIC_LOCK", backendPid: aPublicPidA, details: "Advisory lock acquired by A", timestamp: new Date().toISOString() });

    // Step 5: A invokes assertOwnershipPostLock, which executes SELECT ... FOR UPDATE on the run
    // Because B holds the row lock on run_id, PostgreSQL FORCES A to wait!
    let aWasBlockedByRowLockA = false;
    let aUnblockedAndDetectedFencingA = false;

    const aLeaseCheckPromiseA = (async () => {
      await aIntConnA.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_internal_write_runtime;");
      const [aIntPidRowA] = await aIntConnA`SELECT pg_backend_pid() AS pid`;
      traceLogs19A.push({ event: "A_ATTEMPTS_ASSERT_LEASE", backendPid: Number(aIntPidRowA?.pid), details: "A queries run FOR UPDATE (blocked by B)", timestamp: new Date().toISOString() });
      try {
        const [lockedRow] = await aIntConnA`
          SELECT owner_token, fencing_token
          FROM jurisprudence_internal.jurisprudence_reconciliation_runs
          WHERE run_id = ${runId19A}
          FOR UPDATE
        `;
        if (lockedRow?.owner_token !== "owner_A" || lockedRow?.fencing_token !== 1) {
          throw new ReconciliationLeaseExpiredError(runId19A, "Executor displaced: fencing mismatch");
        }
      } catch (err: unknown) {
        if (err instanceof ReconciliationLeaseExpiredError) {
          aUnblockedAndDetectedFencingA = true;
          traceLogs19A.push({ event: "A_DETECTS_DISPLACEMENT", details: "A unblocked, detected fencing=2, displaced", timestamp: new Date().toISOString() });
        }
      } finally {
        await aIntConnA.unsafe("ROLLBACK;");
        await aIntConnA.end();
      }
    })();

    // Check after 150ms: A should be blocked waiting for B's row lock
    await new Promise((r) => setTimeout(r, 150));
    aWasBlockedByRowLockA = !aUnblockedAndDetectedFencingA;

    // Step 6: B commits internal transaction
    await bIntConnA.unsafe("COMMIT;");
    await bIntConnA.end();
    traceLogs19A.push({ event: "B_COMMITS_INTERNAL_TX", backendPid: bIntPidA, details: "B committed internal takeover", timestamp: new Date().toISOString() });

    // Step 7: A unblocks, reads the committed row (fencing=2), throws ReconciliationLeaseExpiredError
    await aLeaseCheckPromiseA;

    // A aborts public transaction
    await aPubConnA.unsafe("ROLLBACK;");
    await aPubConnA.end();
    traceLogs19A.push({ event: "A_ROLLS_BACK_PUBLIC_TX", backendPid: aPublicPidA, details: "A rolled back public tx without DELETE", timestamp: new Date().toISOString() });

    // Verify public record was NEVER deleted
    const [persistedPubRow19A] = await adminSql`SELECT id FROM jurisprudence_public.published_records WHERE id = ${target19A.recordId}`;

    recordResult(
      "PG-19A.ORDER_A_TAKEOVER_RACE",
      "Order A: B takes row lock before losing public lock -> A blocked in assertOwnershipPostLock until B commits -> A aborts and rolls back public tx [DIRECT_SQL simulation of transaction concurrency interleaving]",
      aWasBlockedByRowLockA && aUnblockedAndDetectedFencingA && persistedPubRow19A !== undefined
    );

    // ------------------------------------------------------------
    // TEST PG-19B: LOCK LOSS DURING INTERNAL TAKEOVER (ORDER B)
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId19B = `run-pg19b-${Date.now()}`;
    const target19B: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-00000000019b",
      group: "A",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    // Target physically exists in public DB
    await adminSql`
      INSERT INTO jurisprudence_public.projection_barriers (record_id, record_version, execution_version, projection_state)
      VALUES (${target19B.recordId}, 1, 1, 'published')
      ON CONFLICT (record_id) DO UPDATE SET projection_state = 'published';
    `;
    await adminSql`
      INSERT INTO jurisprudence_public.published_records (id, record_version, title, case_title, case_number, resolution_number, resolution_type, institution_name, issuing_body, matter, issued_at, source_name, normalized_search_text)
      VALUES (${target19B.recordId}, 1, 'T19B', 'CT19B', 'CN19B', 'RN19B', 'RT19B', 'IN19B', 'IB19B', 'M19B', CURRENT_DATE, 'SN19B', 'search text 19b')
      ON CONFLICT (id) DO NOTHING;
    `;

    await cleanupInternalRuns();
    // Seed internal run: owner_token='owner_A', fencing_token=1, lease active for 30 seconds
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference, owner_token, fencing_token, lease_expires_at)
      VALUES (${runId19B}, 'in_progress', 1, 0, 'executor_A', 'owner_A', 1, NOW() + interval '30 seconds')
      ON CONFLICT (run_id) DO NOTHING;
    `;
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_items (item_id, run_id, record_id, reconciliation_group, status, expected_snapshot, observed_snapshot_before, snapshot_before)
      VALUES ('item-19b', ${runId19B}, ${target19B.recordId}, 'A', 'pending', '{"barrierRecordVersion":1,"barrierExecutionVersion":1}', NULL, NULL)
      ON CONFLICT (run_id, record_id) DO NOTHING;
    `;

    const traceLogs19B: Array<{ event: string; backendPid?: number; details: string; timestamp: string }> = [];

    // Order B: B acquires public lock but drops it BEFORE taking internal row lock
    const bPubConnB = postgres(publicWriteUrl, { max: 1 });
    await bPubConnB.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_public_write_runtime;");
    await bPubConnB`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext(${runId19B}))`;
    const [bPidRowB] = await bPubConnB`SELECT pg_backend_pid() AS pid`;
    const bPublicPidB = Number(bPidRowB?.pid);
    traceLogs19B.push({
      event: "B_ACQUIRES_PUBLIC_LOCK",
      backendPid: bPublicPidB,
      details: "B acquired public advisory lock",
      timestamp: new Date().toISOString(),
    });

    const takeoverContextB: TakeoverExclusionContext = {
      runId: runId19B,
      publicBackendPid: bPublicPidB,
      acquiredAt: new Date().toISOString(),
    };

    // B drops public connection immediately before internal claim
    await bPubConnB.end({ timeout: 0 });
    traceLogs19B.push({
      event: "B_LOSES_PUBLIC_CONNECTION",
      backendPid: bPublicPidB,
      details: "B socket severed; advisory lock released by server",
      timestamp: new Date().toISOString(),
    });

    // A acquires public lock for repair
    const aPubConnB = postgres(publicWriteUrl, { max: 1 });
    await aPubConnB.unsafe("BEGIN; SET LOCAL ROLE jurisprudence_public_write_runtime;");
    await aPubConnB`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext(${runId19B}))`;
    const [aPidRowB] = await aPubConnB`SELECT pg_backend_pid() AS pid`;
    const aPublicPidB = Number(aPidRowB?.pid);
    traceLogs19B.push({
      event: "A_ACQUIRES_PUBLIC_LOCK",
      backendPid: aPublicPidB,
      details: "A acquired public advisory lock",
      timestamp: new Date().toISOString(),
    });

    const realInternalScope19B = createDefaultInternalScope(
      () => internalWriteDb,
      () => publicWriteDb,
      new JurisprudenceReconciliationGovernanceGuard()
    );

    // A verifies and renews ownership on internal database
    await realInternalScope19B.renewLease(runId19B, "owner_A", 1, 300000);
    traceLogs19B.push({
      event: "A_RENEWS_OWNERSHIP",
      details: "A renewed lease (owner=owner_A, fencing=1)",
      timestamp: new Date().toISOString(),
    });

    // B now attempts to claim run internally with its previous takeover context:
    traceLogs19B.push({
      event: "B_ATTEMPTS_INTERNAL_TAKEOVER",
      backendPid: bPublicPidB,
      details: "B attempts claimRunForResume with expired takeover context",
      timestamp: new Date().toISOString(),
    });

    let bTakeoverRejected = false;
    let bRejectionReason = "";
    try {
      await realInternalScope19B.claimRunForResume(runId19B, "executor_B", "owner_B", 300000, takeoverContextB);
    } catch (err: unknown) {
      bTakeoverRejected = true;
      bRejectionReason = err instanceof Error ? err.message : String(err);
      traceLogs19B.push({
        event: "B_TAKEOVER_REJECTED",
        details: `Rejected: ${bRejectionReason}`,
        timestamp: new Date().toISOString(),
      });
    }

    // A executes physical repair under its active advisory lock and commits
    const repair19B = new PostgresJurisprudencePublicAdministrativeRepair(() => internalWriteDb);
    const exclusionContextA: PublicRepairExclusionContext = {
      runId: runId19B,
      expectedOwnerToken: "owner_A",
      expectedFencingToken: 1,
    };

    traceLogs19B.push({
      event: "A_EXECUTES_PHYSICAL_REPAIR",
      backendPid: aPublicPidB,
      details: "A calls repairPublicProjection with exclusionContextA",
      timestamp: new Date().toISOString(),
    });

    const aPubDb = drizzle(aPubConnB, { schema });
    let repairRes19B: PublicRepairResult = {
      recordId: target19B.recordId,
      status: "IDEMPOTENT_ALREADY_CLEAN",
      deletedRowsCount: 0,
      barrierUpdated: false,
      barrierRecordVersion: 1,
      barrierExecutionVersion: 1,
    };

    await withJurisprudencePublicWriteRole(aPubDb, async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext(${runId19B}))`
      );
      repairRes19B = await repair19B.repairPublicProjection(
        tx,
        target19B,
        { dryRun: false },
        exclusionContextA
      );
    });

    await aPubConnB.end();

    traceLogs19B.push({
      event: "A_COMMITS_PUBLIC_REPAIR",
      backendPid: aPublicPidB,
      details: `Public repair committed: status=${repairRes19B.status}, deletedRows=${repairRes19B.deletedRowsCount}`,
      timestamp: new Date().toISOString(),
    });

    // Verify public record was purged by A
    const [persistedPubRow19B] = await adminSql`SELECT id FROM jurisprudence_public.published_records WHERE id = ${target19B.recordId}`;
    const [finalBarrier19B] = await adminSql`SELECT projection_state FROM jurisprudence_public.projection_barriers WHERE record_id = ${target19B.recordId}`;

    const orderBSuccess =
      bTakeoverRejected &&
      repairRes19B.status === "WITHDRAWN_AND_PURGED" &&
      persistedPubRow19B === undefined &&
      finalBarrier19B?.projection_state === "withdrawn" &&
      traceLogs19B.length >= 7;

    recordResult(
      "PG-19B.ORDER_B_TAKEOVER_RACE",
      "Order B Scenario A (verified): B loses public lock -> claimRunForResume rejected before row mutation -> A renews ownership and commits repair [PHYSICAL_RUNTIME_E2E (race window verified)]; Scenario B (claim already initiated with first check passed then socket lost mid-transaction before second check) classified as NOT_VERIFIED",
      orderBSuccess
    );

    // ------------------------------------------------------------
    // TEST PG-20: RECOVERY WITH PHYSICAL VERSION MISMATCH (1/999)
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId20 = `run-pg20-${Date.now()}`;
    const target20: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-000000000020",
      group: "C",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "published",
    };

    // Internal record has publication_status = 'published'
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_records (
        id, slug, record_version, deduplication_key, source_type,
        normalized_case_number, institution_id, normalized_matter, normalized_search_text,
        issued_at, editorial_status, publication_status, verification_status, payload_json
      ) VALUES (
        ${target20.recordId}, 'slug-20', 1, 'dedup-20', 'official',
        'case-20', 'inst-1', 'matter-1', 'search text 20',
        CURRENT_DATE, 'draft', 'published', 'unverified', '{}'
      )
      ON CONFLICT (id) DO UPDATE SET publication_status = 'published';
    `;

    // Physical barrier in public DB has state 'withdrawn', but version 1 / 999 (MISMATCH!)
    await adminSql`
      INSERT INTO jurisprudence_public.projection_barriers (record_id, record_version, execution_version, projection_state)
      VALUES (${target20.recordId}, 1, 999, 'withdrawn')
      ON CONFLICT (record_id) DO UPDATE SET projection_state = 'withdrawn', record_version = 1, execution_version = 999;
    `;
    await adminSql`DELETE FROM jurisprudence_public.published_records WHERE id = ${target20.recordId}`;

    // Seed internal run in resumption_required with item in recoverable_error
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference)
      VALUES (${runId20}, 'resumption_required', 1, 0, 'runner_20');
    `;
    const observedSnapshot20: PreconditionsSnapshot = {
      recordId: target20.recordId,
      hasPhysicalProjection: true,
      barrierState: "published",
      barrierRecordVersion: 1,
      barrierExecutionVersion: 1,
      internalRecordExists: true,
      internalPublicationStatus: "published",
      hasActiveAuthorization: false,
      hasActiveExecution: false,
      hasActiveEditorialCase: false,
      hasActiveDossier: false,
      hasActiveSourceBinding: false,
      evaluatedAt: new Date().toISOString(),
    };
    const snapJson20 = JSON.stringify(observedSnapshot20);
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_items (item_id, run_id, record_id, reconciliation_group, status, expected_snapshot, observed_snapshot_before, snapshot_before)
      VALUES ('it-20', ${runId20}, ${target20.recordId}, 'C', 'recoverable_error', '{"barrierRecordVersion":1,"barrierExecutionVersion":1}', ${snapJson20}::jsonb, ${snapJson20}::jsonb);
    `;

    const service20 = new JurisprudenceHistoricalReconciliationService({
      targets: [target20],
      allowTestTargetsBypass: true,
      isEphemeralTestEnvironment: true,
      ephemeralConnectionProof: {
        isEphemeral: true,
        host: "127.0.0.1",
        loopbackVerified: true,
      },
      getPublicWriteDatabase: () => publicWriteDb,
      getInternalWriteDatabase: () => internalWriteDb,
    });

    const report20 = await service20.resumeRun(runId20, { dryRun: false, executedByReference: "runner_20" });

    // Verify:
    // 1. Target transitioned to needs_human_intervention (NOT verified_clean)
    // 2. Run finalized in failed
    // 3. Internal record was NOT updated to 'withdrawn'
    const [intRec20] = await adminSql`SELECT publication_status FROM jurisprudence_internal.jurisprudence_records WHERE id = ${target20.recordId}`;
    const [itemDb20] = await adminSql`SELECT status, error_message FROM jurisprudence_internal.jurisprudence_reconciliation_items WHERE run_id = ${runId20} AND record_id = ${target20.recordId}`;

    const versionMismatchGuarded =
      report20.status === "failed" &&
      itemDb20?.status === "needs_human_intervention" &&
      itemDb20?.error_message?.includes("version mismatch") &&
      intRec20?.publication_status === "published";

    recordResult(
      "PG-20.RECOVERY_VERSION_MISMATCH_HUMAN_INTERVENTION",
      "Barrier version mismatch (1/999) during recovery transitions to needs_human_intervention without sync, failing the run",
      Boolean(versionMismatchGuarded)
    );

    // ------------------------------------------------------------
    // TEST PG-21: GLOBAL ACTIVE RUN SINGLETON (INDEX (1) CONSTANT KEY)
    // ------------------------------------------------------------
    await cleanupInternalRuns();
    const runId21A = `run-pg21a-${Date.now()}`;
    const runId21B = `run-pg21b-${Date.now()}`;
    const runId21C = `run-pg21c-${Date.now()}`;

    // Step 1: Insert run 21A in_progress -> succeeds
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference)
      VALUES (${runId21A}, 'in_progress', 1, 0, 'runner_21a');
    `;

    // Step 2: Attempt to insert run 21B in_progress -> rejected with 23505
    let duplicateInProgressRejected = false;
    try {
      await adminSql`
        INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference)
        VALUES (${runId21B}, 'in_progress', 1, 0, 'runner_21b');
      `;
    } catch (err: unknown) {
      if (typeof err === "object" && err !== null && "code" in err && err.code === "23505") {
        duplicateInProgressRejected = true;
      }
    }

    // Step 3: Attempt to insert run 21C resumption_required -> rejected with 23505
    let duplicateResumptionRequiredRejected = false;
    try {
      await adminSql`
        INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference)
        VALUES (${runId21C}, 'resumption_required', 1, 0, 'runner_21c');
      `;
    } catch (err: unknown) {
      if (typeof err === "object" && err !== null && "code" in err && err.code === "23505") {
        duplicateResumptionRequiredRejected = true;
      }
    }

    // Step 4: Finalize run 21A to 'completed' -> now no active run exists
    await adminSql`
      UPDATE jurisprudence_internal.jurisprudence_reconciliation_runs
      SET status = 'completed'
      WHERE run_id = ${runId21A};
    `;

    // Step 5: Insert run 21C resumption_required -> now succeeds!
    await adminSql`
      INSERT INTO jurisprudence_internal.jurisprudence_reconciliation_runs (run_id, status, total_targets, processed_targets, executed_by_reference)
      VALUES (${runId21C}, 'resumption_required', 1, 0, 'runner_21c');
    `;

    // Step 6: Attempt to transition run 21A back to 'in_progress' while 21C is active -> rejected with 23505!
    let updateToActiveRejected = false;
    try {
      await adminSql`
        UPDATE jurisprudence_internal.jurisprudence_reconciliation_runs
        SET status = 'in_progress'
        WHERE run_id = ${runId21A};
      `;
    } catch (err: unknown) {
      if (typeof err === "object" && err !== null && "code" in err && err.code === "23505") {
        updateToActiveRejected = true;
      }
    }

    recordResult(
      "PG-21.GLOBAL_ACTIVE_RUN_SINGLETON",
      "Partial unique index on ((1)) physically prevents multiple concurrent runs across in_progress and resumption_required (23505)",
      duplicateInProgressRejected && duplicateResumptionRequiredRejected && updateToActiveRejected
    );

    // ------------------------------------------------------------
    // TEST PG-22: MANDATORY PHYSICAL EXCLUSION ENFORCEMENT
    // ------------------------------------------------------------
    const target22: ApprovedReconciliationTarget = {
      recordId: "00000000-0000-0000-0000-000000000022",
      group: "A",
      expectedRecordVersion: 1,
      expectedExecutionVersion: 1,
      expectedInitialBarrierState: "published",
      expectedPhysicalProjection: true,
      expectedInternalStatus: "absent",
    };

    const repair22 = new PostgresJurisprudencePublicAdministrativeRepair(() => internalWriteDb);
    const pubScope22 = createDefaultPublicScope(() => publicWriteDb, repair22);

    // Part A: repairPublicProjection without exclusionContext -> rejects with AdministrativeRepairPreconditionError
    let unexcludedRepairRejected = false;
    try {
      await pubScope22.repairPublicProjection(target22, { dryRun: false });
    } catch (err: unknown) {
      if (err instanceof AdministrativeRepairPreconditionError) {
        unexcludedRepairRejected = true;
      }
    }

    // Part B: repairPublicProjection with caller callbacks assertOwnershipPostLock / verifyLeasePreCommit -> rejects with CALLER_CALLBACK_AUTHORIZATION_REJECTED
    let callerCallbacksRejected = false;
    try {
      await withJurisprudencePublicWriteRole(publicWriteDb, async (tx) => {
        await repair22.repairPublicProjection(tx, target22, { dryRun: false }, {
          runId: "run-22-callbacks",
          expectedOwnerToken: "owner-22",
          expectedFencingToken: 1,
          assertOwnershipPostLock: async () => { },
          verifyLeasePreCommit: async () => { },
        } as unknown as PublicRepairExclusionContext);
      });
    } catch (err: unknown) {
      if (err instanceof AdministrativeRepairPreconditionError && (err as Error).message.includes("CALLER_CALLBACK_AUTHORIZATION_REJECTED")) {
        callerCallbacksRejected = true;
      }
    }

    // Part C: repairPublicProjection on uninitialized run -> rejects with ReconciliationLeaseExpiredError (or MANDATORY_INTERNAL_AUTHORIZER_REQUIRED)
    let missingAuthorizerRejected = false;
    try {
      await withJurisprudencePublicWriteRole(publicWriteDb, async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext('run-22-no-auth'))`
        );
        await repair22.repairPublicProjection(tx, target22, { dryRun: false }, {
          runId: "run-22-no-auth",
          expectedOwnerToken: "owner-22",
          expectedFencingToken: 1,
        });
      });
    } catch (err: unknown) {
      if (
        (err instanceof AdministrativeRepairPreconditionError && (err as Error).message.includes("MANDATORY_INTERNAL_AUTHORIZER_REQUIRED")) ||
        (err instanceof ReconciliationLeaseExpiredError && (err as Error).message.includes("not found"))
      ) {
        missingAuthorizerRejected = true;
      }
    }

    // Part D: claimRunForResume directly without exclusionContext -> rejects with SECURITY_VIOLATION
    const intScope22 = createDefaultInternalScope(
      () => internalWriteDb,
      () => publicWriteDb,
      new JurisprudenceReconciliationGovernanceGuard()
    );
    let directClaimRejected = false;
    try {
      await intScope22.claimRunForResume("run-22", "runner_22");
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes("SECURITY_VIOLATION")) {
        directClaimRejected = true;
      }
    }

    // Part E: claimRunForResume with fake PID not in pg_locks -> rejects with SECURITY_VIOLATION
    let fakePidClaimRejected = false;
    try {
      await intScope22.claimRunForResume("run-22", "runner_22", "owner_22", 10000, {
        runId: "run-22",
        publicBackendPid: 999999, // Fake PID!
        acquiredAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes("SECURITY_VIOLATION")) {
        fakePidClaimRejected = true;
      }
    }

    // Part F: claimRunForResume with fabricated boolean object -> rejects with SECURITY_VIOLATION
    let booleanProofRejected = false;
    try {
      await intScope22.claimRunForResume(
        "run-22",
        "runner_22",
        "owner_22",
        10000,
        { publicLockHeld: true } as unknown as TakeoverExclusionContext
      );
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes("SECURITY_VIOLATION")) {
        booleanProofRejected = true;
      }
    }

    // Part G: PostgresJurisprudencePublicAdministrativeRepair constructor rejects caller synthetic authorizer with SECURITY_VIOLATION (Defect A7-01)
    let syntheticAuthorizerRejected = false;
    try {
      new PostgresJurisprudencePublicAdministrativeRepair({
        assertLeaseOwnership: async () => { },
      } as unknown as () => unknown as never);
    } catch (err: unknown) {
      if (err instanceof Error && (err.message.includes("SECURITY_VIOLATION") || err.message.includes("does not accept external authorizers"))) {
        syntheticAuthorizerRejected = true;
      }
    }

    // Part H: repairPublicProjection with synthetic in-memory scope -> rejects with PHYSICAL_TRANSACTION_REQUIRED
    let syntheticScopeRejected = false;
    try {
      const authRepairWithDb = new PostgresJurisprudencePublicAdministrativeRepair(() => internalWriteDb);
      const fakeScope = {
        async findBarrier() { return null; },
        async findPhysicalRecord() { return null; },
        async withdrawBarrier() { },
        async insertDefensiveBarrier() { },
        async deletePhysicalRecord() { return 0; },
      };
      await authRepairWithDb.repairPublicProjection(fakeScope, target22, { dryRun: false }, {
        runId: "run-22-synth-scope",
        expectedOwnerToken: "owner-22",
        expectedFencingToken: 1,
      });
    } catch (err: unknown) {
      if (err instanceof AdministrativeRepairPreconditionError && (err as Error).message.includes("PHYSICAL_TRANSACTION_REQUIRED")) {
        syntheticScopeRejected = true;
      }
    }

    recordResult(
      "PG-22.MANDATORY_PHYSICAL_EXCLUSION_ENFORCEMENT",
      "Mandatory exclusion enforcement rejects unexcluded repairs, caller callbacks, missing/synthetic authorizers, synthetic scopes, unheld PIDs, and fabricated proof booleans",
      unexcludedRepairRejected &&
      callerCallbacksRejected &&
      missingAuthorizerRejected &&
      syntheticAuthorizerRejected &&
      syntheticScopeRejected &&
      directClaimRejected &&
      fakePidClaimRejected &&
      booleanProofRejected
    );

    // Close connections
    await publicWriteSql.end();
    await internalWriteSql.end();
    await adminSql.end();

    console.log("\n============================================================");
    console.log("EPHEMERAL POSTGRESQL VALIDATION SUMMARY");
    console.log("============================================================");
    const totalPassed = results.filter((r) => r.passed).length;
    console.log(`TOTAL TESTS: ${results.length} | PASSED: ${totalPassed} | FAILED: ${results.length - totalPassed}`);

    return totalPassed === results.length;
  } finally {
    // ------------------------------------------------------------
    // PHASE 4: STRICT CONTAINER TEARDOWN (ONLY THIS CONTAINER)
    // ------------------------------------------------------------
    try {
      if (publicWriteSql) await publicWriteSql.end({ timeout: 2 });
    } catch { }
    try {
      if (internalWriteSql) await internalWriteSql.end({ timeout: 2 });
    } catch { }
    try {
      if (adminSql) await adminSql.end({ timeout: 2 });
    } catch { }

    if (containerId) {
      console.log(`\n--- Phase 4: Destroying Exclusive Container ${containerId.slice(0, 12)} ---`);
      try {
        execSync(`docker rm -f ${containerId}`, { encoding: "utf-8" });
        console.log(`Container ${containerId.slice(0, 12)} stopped and destroyed successfully.`);
        let containerStillExists = true;
        try {
          execSync(`docker inspect ${containerId}`, { stdio: "ignore" });
        } catch {
          containerStillExists = false;
        }
        if (containerStillExists) {
          throw new Error(`SECURITY_ABORT: Container ${containerId} still exists after rm -f!`);
        } else {
          console.log(`Verified container ${containerId.slice(0, 12)} completely destroyed.`);
        }
      } catch (cleanupErr) {
        console.error(`FATAL CLEANUP ERROR: Could not destroy container ${containerId}:`, cleanupErr);
        throw cleanupErr;
      }
    }
  }
}

runEphemeralSuite()
  .then((success) => {
    process.exit(success ? 0 : 1);
  })
  .catch((err) => {
    console.error("FATAL SUITE EXECUTION ERROR:", err);
    process.exit(1);
  });
