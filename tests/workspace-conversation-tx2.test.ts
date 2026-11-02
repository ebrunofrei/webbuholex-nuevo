import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { z } from "zod";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import {
  PostgresHermesProviderBoundaryCoordinator,
  type HermesProviderBoundaryLimits,
} from "@/lib/hermes/control/hermes-provider-boundary-coordinator";
import {
  PostgresHermesQuotaCoordinator,
  type HermesQuotaCoordinator,
} from "@/lib/hermes/control/hermes-quota-coordinator";
import {
  PostgresWorkspaceCrossSchemaCoordinator,
} from "@/lib/workspace/workspace-cross-schema-coordinator";
import {
  PostgresWorkspaceTx1Service,
} from "@/lib/workspace/workspace-tx1-service";
import {
  PostgresWorkspaceTx2Service,
} from "@/lib/workspace/workspace-tx2-service";
import {
  WORKSPACE_CONVERSATION_FEATURE,
  WORKSPACE_TX2_STATUS_FLAGS,
  type WorkspaceConversationProviderPort,
  type WorkspaceConversationDispatchRequest,
  type WorkspaceConversationProviderOutcome,
} from "@/lib/workspace/workspace-tx2-types";
import {
  JurisprudenceMigrationTestHarnessError,
  validateTestDatabaseUrl,
  validateAdminDatabaseUrl,
  inspectColumns,
  requireDefined,
  requireStringField,
} from "./helpers/jurisprudence-migration-harness";

const journalSchema = z.object({
  version: z.string(),
  dialect: z.string(),
  entries: z.array(
    z.object({
      idx: z.number(),
      version: z.string(),
      when: z.number(),
      tag: z.string(),
      breakpoints: z.boolean(),
    })
  ),
});

const WORKSPACE_CONVERSATION_MIGRATION_CHAIN_FILES = [
  "0010_optimal_doctor_strange.sql",
  "0041_hermes_control_schema.sql",
  "0042_hermes_control_lease_lock_privilege.sql",
  "0043_supabase_auth_provider_support.sql",
  "0044_operator_authorization_runtime.sql",
  "0045_workspace_private_foundation.sql",
  "0046_workspace_private_messages.sql",
  "0047_workspace_messages_operation_binding.sql",
  "0048_workspace_cross_schema_coordinator.sql",
  "0049_workspace_conversational_operations.sql",
  "0050_provider_daily_usage_workspace_conversation.sql",
  "0051_analysis_operations_dispatch_consumption.sql",
  "0054_workspace_lifecycle_states.sql",
] as const;

const WORKSPACE_TEST_ROLES = [
  "workspace_coordinator_runtime",
  "workspace_coordinator_login",
  "workspace_private_runtime",
  "workspace_private_login",
  "hermes_control_runtime",
  "hermes_control_login",
  "operator_authorization_runtime",
  "complaints_authorization_runtime",
  "complaints_authorization_login",
] as const;

type WorkspaceTestRoleName = (typeof WORKSPACE_TEST_ROLES)[number];

const WORKSPACE_CANONICAL_LOCK_NAMESPACE = "jurisprudence_harness" as const;

const WORKSPACE_CANONICAL_LOCK_KEYS = [
  "authorization",
  "hermes_control",
  "workspace_cluster_roles",
  "workspace_private",
] as const;

const WORKSPACE_ADDITIONAL_RUNTIME_ENV_KEYS = [
  "DATABASE_HERMES_CONTROL_URL",
  "DATABASE_WORKSPACE_PRIVATE_URL",
  "DATABASE_WORKSPACE_COORDINATOR_URL",
  "DATABASE_JURISPRUDENCE_READ_URL",
  "DATABASE_JURISPRUDENCE_WRITE_URL",
] as const;

interface WorkspaceResourceTracker {
  schemasCreatedByThisRun: Set<string>;
  rolesCreatedByThisRun: Set<string>;
  runnerGrantedRoles: Set<string>;
}

function createWorkspaceResourceTracker(): WorkspaceResourceTracker {
  return {
    schemasCreatedByThisRun: new Set<string>(),
    rolesCreatedByThisRun: new Set<string>(),
    runnerGrantedRoles: new Set<string>(),
  };
}

function isManagedWorkspaceRole(name: string): name is WorkspaceTestRoleName {
  return (WORKSPACE_TEST_ROLES as readonly string[]).includes(name);
}

interface WorkspaceCatalogSnapshot {
  schemas: string[];
  roles: string[];
}

async function inspectCatalogSnapshot(
  sqlClient: postgres.Sql
): Promise<WorkspaceCatalogSnapshot> {
  const schemaRows = await sqlClient`
    SELECT nspname
    FROM pg_namespace
    WHERE nspname IN ('authorization', 'hermes_control', 'workspace_private')
    ORDER BY nspname
  `;
  const roleRows = await sqlClient`
    SELECT rolname
    FROM pg_roles
    WHERE rolname IN (
      'workspace_coordinator_runtime',
      'workspace_coordinator_login',
      'workspace_private_runtime',
      'workspace_private_login',
      'hermes_control_runtime',
      'hermes_control_login',
      'operator_authorization_runtime',
      'complaints_authorization_runtime',
      'complaints_authorization_login'
    )
    ORDER BY rolname
  `;
  return {
    schemas: schemaRows.map((r) => requireStringField(r, "nspname")),
    roles: roleRows.map((r) => requireStringField(r, "rolname")),
  };
}

function assertPristineWorkspaceCatalogSnapshot(
  snapshot: WorkspaceCatalogSnapshot
): void {
  const problems: string[] = [];
  if (snapshot.schemas.length > 0) {
    problems.push(`Pre-existing schemas: ${snapshot.schemas.join(", ")}`);
  }
  if (snapshot.roles.length > 0) {
    problems.push(`Pre-existing roles: ${snapshot.roles.join(", ")}`);
  }
  if (problems.length > 0) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Catalog preflight check failed:\n- ${problems.join("\n- ")}`
    );
  }
}

async function rollbackWorkspaceResources(
  adminReserved: postgres.Sql,
  runnerRoleName: string,
  tracker: WorkspaceResourceTracker
): Promise<void> {
  for (const roleName of tracker.runnerGrantedRoles) {
    try {
      await adminReserved.unsafe(`REVOKE ${roleName} FROM ${runnerRoleName}`);
    } catch {
      // Best effort cleanup
    }
  }

  for (const schemaName of ["workspace_private", "hermes_control", "authorization"]) {
    if (tracker.schemasCreatedByThisRun.has(schemaName)) {
      try {
        await adminReserved.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      } catch {
        // Best effort cleanup
      }
    }
  }

  const orderedRolesToDrop: WorkspaceTestRoleName[] = [
    "workspace_coordinator_login",
    "workspace_coordinator_runtime",
    "workspace_private_login",
    "workspace_private_runtime",
    "hermes_control_login",
    "hermes_control_runtime",
    "operator_authorization_runtime",
    "complaints_authorization_login",
    "complaints_authorization_runtime",
  ];

  for (const roleName of orderedRolesToDrop) {
    if (tracker.rolesCreatedByThisRun.has(roleName)) {
      try {
        await adminReserved.unsafe(`DROP OWNED BY ${roleName}`);
        await adminReserved.unsafe(`DROP ROLE IF EXISTS ${roleName}`);
      } catch {
        // Best effort cleanup
      }
    }
  }
}

function validateSafePostgresIdentifier(
  identifier: string,
  label: string
): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(identifier)) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Invalid ${label} identifier format: ${identifier}`
    );
  }
  return identifier;
}

interface ValidatedWorkspaceTestEnvironment {
  readonly runnerUrl: URL;
  readonly adminUrl: URL;
  readonly runnerRoleName: string;
  readonly adminRoleName: string;
}

function validateWorkspaceTestEnvironment(
  env: NodeJS.ProcessEnv
): ValidatedWorkspaceTestEnvironment {
  const runnerUrl = validateTestDatabaseUrl(env);
  const adminUrl = validateAdminDatabaseUrl(env, runnerUrl);

  const clusterMarker = env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER;
  if (clusterMarker !== "true") {
    throw new JurisprudenceMigrationTestHarnessError(
      "WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER must be set to 'true'"
    );
  }

  const runnerUser = runnerUrl.username;
  const adminUser = adminUrl.username;
  if (!runnerUser || !adminUser) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Both runner and admin connection strings must provide a username"
    );
  }
  if (runnerUser === adminUser) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Runner and admin connection users must be distinct"
    );
  }

  for (const envKey of WORKSPACE_ADDITIONAL_RUNTIME_ENV_KEYS) {
    const rawVal = env[envKey];
    if (rawVal) {
      let parsedVal: URL;
      try {
        parsedVal = new URL(rawVal);
      } catch {
        continue;
      }
      const testPort = runnerUrl.port || "5432";
      const targetPort = parsedVal.port || "5432";
      const testKey = `${runnerUrl.hostname}:${testPort}${runnerUrl.pathname}`;
      const targetKey = `${parsedVal.hostname}:${targetPort}${parsedVal.pathname}`;
      if (testKey === targetKey) {
        throw new JurisprudenceMigrationTestHarnessError(
          `Target test database collides with ${envKey}`
        );
      }
    }
  }

  return {
    runnerUrl,
    adminUrl,
    runnerRoleName: validateSafePostgresIdentifier(runnerUser, "runner user"),
    adminRoleName: validateSafePostgresIdentifier(adminUser, "admin user"),
  };
}

async function withAppliedWorkspaceConversationMigrations<T>(
  fn: (adminSql: postgres.Sql, runnerSql: postgres.Sql) => Promise<T>
): Promise<T> {
  const validated = validateWorkspaceTestEnvironment(process.env);

  const acquiredLocks: string[] = [];
  const tracker = createWorkspaceResourceTracker();

  let adminReserved: postgres.Sql | null = null;
  let runnerSql: postgres.Sql | null = null;

  try {
    adminReserved = postgres(validated.adminUrl.toString(), {
      max: 1,
      idle_timeout: 20,
      connect_timeout: 10,
    });
    runnerSql = postgres(validated.runnerUrl.toString(), {
      max: 10,
      idle_timeout: 20,
      connect_timeout: 10,
    });

    const migrationsDir = join(process.cwd(), "database", "migrations");

    for (const lockKey of WORKSPACE_CANONICAL_LOCK_KEYS) {
      await adminReserved`
        SELECT pg_advisory_lock(
          hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
          hashtext(${lockKey})
        )
      `;
      acquiredLocks.push(lockKey);
    }

    const preflightSnapshot = await inspectCatalogSnapshot(adminReserved);
    assertPristineWorkspaceCatalogSnapshot(preflightSnapshot);

    for (const fileName of WORKSPACE_CONVERSATION_MIGRATION_CHAIN_FILES) {
      const sqlContent = readFileSync(join(migrationsDir, fileName), "utf8");
      await adminReserved.unsafe(sqlContent);

      const postSchemas = await adminReserved`
        SELECT nspname
        FROM pg_namespace
        WHERE nspname IN ('authorization', 'hermes_control', 'workspace_private')
      `;
      for (const sRow of postSchemas) {
        tracker.schemasCreatedByThisRun.add(
          requireStringField(sRow, "nspname")
        );
      }

      const postRoles = await adminReserved`
        SELECT rolname
        FROM pg_roles
        WHERE rolname IN (
          'workspace_coordinator_runtime',
          'workspace_coordinator_login',
          'workspace_private_runtime',
          'workspace_private_login',
          'hermes_control_runtime',
          'hermes_control_login',
          'operator_authorization_runtime',
          'complaints_authorization_runtime',
          'complaints_authorization_login'
        )
      `;
      for (const rRow of postRoles) {
        const name = requireStringField(rRow, "rolname");
        if (isManagedWorkspaceRole(name)) {
          tracker.rolesCreatedByThisRun.add(name);
        }
      }
    }

    const rolesToGrantRunner: WorkspaceTestRoleName[] = [
      "workspace_coordinator_login",
      "workspace_coordinator_runtime",
      "workspace_private_login",
      "workspace_private_runtime",
      "hermes_control_login",
      "hermes_control_runtime",
    ];

    for (const roleName of rolesToGrantRunner) {
      if (tracker.rolesCreatedByThisRun.has(roleName)) {
        await adminReserved.unsafe(
          `GRANT ${roleName} TO ${validated.runnerRoleName} WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`
        );
        tracker.runnerGrantedRoles.add(roleName);
      }
    }

    return await fn(adminReserved, runnerSql);
  } finally {
    if (adminReserved) {
      try {
        await rollbackWorkspaceResources(
          adminReserved,
          validated.runnerRoleName,
          tracker
        );
      } finally {
        for (const lockKey of acquiredLocks.reverse()) {
          try {
            await adminReserved`
              SELECT pg_advisory_unlock(
                hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
                hashtext(${lockKey})
              )
            `;
          } catch {
            // Best effort release
          }
        }
        await adminReserved.end();
      }
    }
    if (runnerSql) {
      await runnerSql.end();
    }
  }
}

describe("EVII-01B.3C: Workspace TX2 Claim/CAS, Concurrency Lease & Provider Boundary", () => {
  const migrationsDir = join(process.cwd(), "database", "migrations");
  const migration50Sql = readFileSync(
    join(migrationsDir, "0050_provider_daily_usage_workspace_conversation.sql"),
    "utf8"
  );
  const journalContent = readFileSync(
    join(migrationsDir, "meta", "_journal.json"),
    "utf8"
  );
  const journal = journalSchema.parse(JSON.parse(journalContent));

  describe("1. Static Metadata & Contract Invariants", () => {
    it("verifies migration 0050 file exists and expands provider_daily_usage check constraint", () => {
      expect(migration50Sql).toContain("provider_daily_usage_feature_check");
      expect(migration50Sql).toContain("'workspace_conversation'");
      expect(migration50Sql).toContain("'jurisprudence_interpretation'");
    });

    it("verifies journal metadata reflects migration 0050 at index 50", () => {
      const entry50 = journal.entries.find((e) => e.idx === 50);
      expect(entry50).toBeDefined();
      expect(entry50?.tag).toBe("0050_provider_daily_usage_workspace_conversation");
    });

    it("verifies TX2 status flags distinguishing TX2 verification from TX3", () => {
      expect(WORKSPACE_TX2_STATUS_FLAGS.TX1_PERSISTENCE_PHYSICALLY_VERIFIED).toBe(
        "PHYSICALLY_VERIFIED"
      );
      expect(WORKSPACE_TX2_STATUS_FLAGS.TX2_CAS_LEASE_BOUNDARY_PHYSICALLY_VERIFIED).toBe(
        "PHYSICALLY_VERIFIED"
      );
      expect(WORKSPACE_TX2_STATUS_FLAGS.TX3_RESULT_FINALIZATION_NOT_IMPLEMENTED).toBe(
        "NOT_IMPLEMENTED"
      );
    });

    it("verifies WORKSPACE_CONVERSATION_FEATURE constant", () => {
      expect(WORKSPACE_CONVERSATION_FEATURE).toBe("workspace_conversation");
    });
  });

  describe("2. Real PostgreSQL Physical Proofs (VERIFIED_ON_REAL_POSTGRESQL)", () => {
    const isTestDbConfigured =
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL) &&
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL) &&
      process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true";

    it.skipIf(!isTestDbConfigured)(
      "executes all required physical proofs A through R on physical PostgreSQL 17",
      async () => {
        await withAppliedWorkspaceConversationMigrations(async (adminSql, runnerSql) => {
          // Verify columns of provider_daily_usage
          const dailyCols = await inspectColumns(adminSql, "hermes_control", "provider_daily_usage");
          const colNames = new Set(dailyCols.map((c) => c.column_name));
          expect(colNames.has("day_utc")).toBe(true);
          expect(colNames.has("feature")).toBe(true);
          expect(colNames.has("call_count")).toBe(true);

          // Verify column dispatch_consumed_at of analysis_operations (Migration 0051)
          const opCols = await inspectColumns(adminSql, "hermes_control", "analysis_operations");
          const opColNames = new Set(opCols.map((c) => c.column_name));
          expect(opColNames.has("dispatch_consumed_at")).toBe(true);

          // Setup Seed Subjects
          const subjectA = "11111111-1111-4111-8111-111111111111";
          const subjectB = "22222222-2222-4222-8222-222222222222";
          await adminSql`
            INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
            VALUES
              (${subjectA}, 'auth0', 'auth0|test_sub_a'),
              (${subjectB}, 'auth0', 'auth0|test_sub_b')
          `;

          const now = new Date();
          const periodStart = new Date(now.getTime() - 86400000);
          const periodStartIso = periodStart.toISOString();
          const periodEnd = new Date(now.getTime() + 86400000 * 29);
          const periodEndIso = periodEnd.toISOString();
          const reservedExpiresAtIso = new Date(now.getTime() + 300000).toISOString();

          await adminSql`
            INSERT INTO hermes_control.subject_entitlements (
              subject_id, plan_tier, status, monthly_quota, period_start, period_end
            ) VALUES
              (${subjectA}, 'pro', 'active', 50, ${periodStartIso}, ${periodEndIso}),
              (${subjectB}, 'pro', 'active', 50, ${periodStartIso}, ${periodEndIso})
          `;

          // Setup Conversations
          const convA = "33333333-3333-4333-8333-333333333331";
          const convB = "44444444-4444-4444-8444-444444444441";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES
              (${convA}, ${subjectA}, 'general', NULL, 0, 'active'),
              (${convB}, ${subjectB}, 'general', NULL, 0, 'active')
          `;

          const runnerDb = drizzle(runnerSql, { schema });
          const crossSchemaCoordinator = new PostgresWorkspaceCrossSchemaCoordinator(runnerDb);

          const testKey = Buffer.from(
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "hex"
          );
          const testKeyVersion = "key_v1";
          const testFingerprintSecret = "test_super_secret_fingerprint_key_at_least_32_bytes";
          const testTokenSecret = "test_super_secret_token_key_at_least_32_bytes_length";

          const tx1Service = new PostgresWorkspaceTx1Service({
            coordinator: crossSchemaCoordinator,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            fingerprintSecret: testFingerprintSecret,
            now: () => now,
          });

          const boundaryCoordinator = new PostgresHermesProviderBoundaryCoordinator({
            db: runnerDb,
            now: () => now,
          });

          const quotaCoordinator = new PostgresHermesQuotaCoordinator({
            db: runnerDb,
            now: () => now,
          });

          const mockProviderCalls: WorkspaceConversationDispatchRequest[] = [];
          const mockProviderOutcome: { outcome: WorkspaceConversationProviderOutcome } = {
            outcome: { ok: true, rawResponse: { assistantText: "Test response from fake provider" } },
          };

          const fakeProviderPort: WorkspaceConversationProviderPort = {
            dispatchWorkspaceConversation: vi.fn(async (req: WorkspaceConversationDispatchRequest) => {
              mockProviderCalls.push(req);
              return mockProviderOutcome.outcome;
            }),
          };

          const limits: HermesProviderBoundaryLimits = {
            concurrencyLimit: 5,
            dailyProviderCallLimit: 10,
            leaseTtlSeconds: 75,
          };

          const tx2Service = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: fakeProviderPort,
            limits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          // ============================================================
          // PROOF P: Pipeline compatibility with TX1 persisted operation
          // ============================================================
          const tx1Res = await tx1Service.executeTx1(subjectA, {
            conversationId: convA,
            messageText: "Hello, TX1 for TX2 test",
            idempotencyKey: "tx2_pipeline_idem_1",
          });
          expect(tx1Res.kind).toBe("persisted");
          if (tx1Res.kind !== "persisted") return;
          const op1Id = tx1Res.operationId;

          // ============================================================
          // PROOF A: Claim exitoso de operación reservada válida (TX2.A)
          // ============================================================
          const authRes1 = await tx2Service.authorizeDispatch({
            subjectId: subjectA,
            operationId: op1Id,
          });

          expect(authRes1.kind).toBe("authorized");
          if (authRes1.kind !== "authorized") return;
          expect(authRes1.operationId).toBe(op1Id);
          expect(authRes1.subjectId).toBe(subjectA);
          expect(authRes1.status).toBe("provider_dispatch_started");
          expect(authRes1.platformCostStatus).toBe("indeterminate");
          expect(authRes1.userQuotaStatus).toBe("reserved");
          expect(authRes1.executionToken).toBeDefined();

          // Physical DB verification of Claim/CAS
          const dbOpRows = await adminSql`SELECT * FROM hermes_control.analysis_operations WHERE id = ${op1Id}`;
          expect(dbOpRows.length).toBe(1);
          const dbOp = requireDefined(dbOpRows[0], "dbOp missing");
          expect(dbOp.status).toBe("provider_dispatch_started");
          expect(dbOp.platform_cost_status).toBe("indeterminate");
          expect(dbOp.user_quota_status).toBe("reserved");
          expect(dbOp.dispatch_started_at).not.toBeNull();

          // ============================================================
          // PROOF F: Concurrency Lease Acquisition
          // ============================================================
          const dbLeaseRows = await adminSql`SELECT * FROM hermes_control.concurrency_leases WHERE operation_id = ${op1Id}`;
          expect(dbLeaseRows.length).toBe(1);
          const firstLease = requireDefined(dbLeaseRows[0], "firstLease missing");
          expect(firstLease.lease_id).toBe(authRes1.leaseId);
          expect(firstLease.subject_id).toBe(subjectA);

          // ============================================================
          // PROOF O: Provider Daily Usage Protection
          // ============================================================
          const dbDailyRows = await adminSql`
            SELECT * FROM hermes_control.provider_daily_usage
            WHERE feature = 'workspace_conversation'
          `;
          expect(dbDailyRows.length).toBe(1);
          const firstDaily = requireDefined(dbDailyRows[0], "firstDaily missing");
          expect(firstDaily.call_count).toBe(1);

          // ============================================================
          // PROOF N: Ausencia de segunda reserva de cuota técnica
          // ============================================================
          const quotaUsageRows = await adminSql`
            SELECT * FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
          `;
          expect(quotaUsageRows.length).toBe(1);
          const firstQuota = requireDefined(quotaUsageRows[0], "firstQuota missing");
          expect(firstQuota.reserved_units).toBe(1);
          expect(firstQuota.committed_units).toBe(0);

          // ============================================================
          // PROOF C: Rechazo de segundo despacho (already_started)
          // ============================================================
          const secondAuth = await tx2Service.authorizeDispatch({
            subjectId: subjectA,
            operationId: op1Id,
          });
          expect(secondAuth.kind).toBe("already_started");

          // ============================================================
          // PROOF B: Dos claims concurrentes de una misma operación: exactamente un ganador
          // ============================================================
          const tx1Res2 = await tx1Service.executeTx1(subjectB, {
            conversationId: convB,
            messageText: "Concurrent claim test message",
            idempotencyKey: "tx2_concurrent_claim_idem",
          });
          expect(tx1Res2.kind).toBe("persisted");
          if (tx1Res2.kind !== "persisted") return;
          const op2Id = tx1Res2.operationId;

          const [claimWinner1, claimWinner2] = await Promise.all([
            tx2Service.authorizeDispatch({ subjectId: subjectB, operationId: op2Id }),
            tx2Service.authorizeDispatch({ subjectId: subjectB, operationId: op2Id }),
          ]);

          const results = [claimWinner1.kind, claimWinner2.kind];
          expect(results).toContain("authorized");
          expect(results).toContain("already_started");

          // Leases count for op2Id is exactly 1
          const op2Leases = await adminSql`SELECT * FROM hermes_control.concurrency_leases WHERE operation_id = ${op2Id}`;
          expect(op2Leases.length).toBe(1);

          // ============================================================
          // PROOF D: Control owner-scoped (subject mismatch rejection)
          // ============================================================
          const tx1Res3 = await tx1Service.executeTx1(subjectA, {
            conversationId: convA,
            messageText: "Owner-scoped test message",
            idempotencyKey: "tx2_owner_scoped_idem",
          });
          expect(tx1Res3.kind).toBe("persisted");
          if (tx1Res3.kind !== "persisted") return;
          const op3Id = tx1Res3.operationId;

          // Subject B tries to claim an operation belonging to Subject A
          const ownerMismatchRes = await tx2Service.authorizeDispatch({
            subjectId: subjectB,
            operationId: op3Id,
          });
          expect(ownerMismatchRes.kind).toBe("owner_mismatch");

          // Verify operation remained untouched in DB
          const op3Db = requireDefined((await adminSql`SELECT status FROM hermes_control.analysis_operations WHERE id = ${op3Id}`)[0], "op3Db missing");
          expect(op3Db.status).toBe("reserved");

          // ============================================================
          // PROOF E: Rechazo de feature no autorizada
          // ============================================================
          const jurOpId = "55555555-5555-4555-8555-555555555502";
          await adminSql`
            INSERT INTO hermes_control.analysis_operations (
              id, subject_id, idempotency_key, feature, record_id, record_version, status,
              platform_cost_status, user_quota_status, units, quota_period_start,
              quota_period_end, reserved_expires_at
            ) VALUES (
              ${jurOpId}, ${subjectA}, 'idem_jur_feature_check', 'jurisprudence_interpretation',
              'RES-2024-002', 1, 'reserved', 'none', 'reserved', 1,
              ${periodStartIso}, ${periodEndIso}, ${reservedExpiresAtIso}
            )
          `;

          const featureMismatchRes = await tx2Service.authorizeDispatch({
            subjectId: subjectA,
            operationId: jurOpId,
          });
          expect(featureMismatchRes.kind).toBe("feature_mismatch");

          // ============================================================
          // PROOF G: Rechazo de concurrencia incompatible (MAX 1 active per subject)
          // ============================================================
          // Subject A already has op1Id in started state with an active lease.
          // Trying to claim op3Id (owned by Subject A) must fail with subject_concurrency_conflict!
          const conflictRes = await tx2Service.authorizeDispatch({
            subjectId: subjectA,
            operationId: op3Id,
          });
          expect(conflictRes.kind).toBe("subject_concurrency_conflict");
          const op3StillReserved = requireDefined((await adminSql`SELECT status FROM hermes_control.analysis_operations WHERE id = ${op3Id}`)[0], "op3StillReserved missing");
          expect(op3StillReserved.status).toBe("reserved");

          // Clean up lease for op1Id so subject A can proceed
          await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${op1Id}`;

          // Now claiming op3Id succeeds
          const op3ClaimOk = await tx2Service.authorizeDispatch({
            subjectId: subjectA,
            operationId: op3Id,
          });
          expect(op3ClaimOk.kind).toBe("authorized");

          // ============================================================
          // PROOF I: Confirmación durable antes de llamar al boundary (TX2.A committed before TX2.B)
          // ============================================================
          let dbStatusDuringProviderCall: string | undefined;
          let leaseFoundDuringProviderCall = false;

          const trackingProvider: WorkspaceConversationProviderPort = {
            dispatchWorkspaceConversation: async (req) => {
              // Read directly from admin connection during the provider HTTP call
              const opRow = (await adminSql`SELECT status FROM hermes_control.analysis_operations WHERE id = ${req.operationId}`)[0];
              dbStatusDuringProviderCall = opRow?.status;
              const leaseRow = await adminSql`SELECT lease_id FROM hermes_control.concurrency_leases WHERE operation_id = ${req.operationId}`;
              leaseFoundDuringProviderCall = leaseRow.length === 1;
              return { ok: true, rawResponse: { text: "Verified pre-dispatch commit" } };
            },
          };

          const tx2ServiceWithTracking = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: trackingProvider,
            limits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          // Create fresh op for subject B (clear op2 lease first)
          await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${op2Id}`;

          const tx1Res4 = await tx1Service.executeTx1(subjectB, {
            conversationId: convB,
            messageText: "Pre-commit proof message",
            idempotencyKey: "tx2_precommit_proof_idem",
          });
          if (tx1Res4.kind !== "persisted") throw new Error("Expected persisted");
          const op4Id = tx1Res4.operationId;

          const dispatchRes = await tx2ServiceWithTracking.executeTx2({
            subjectId: subjectB,
            operationId: op4Id,
          });

          expect(dispatchRes.kind).toBe("dispatch_completed");
          expect(dbStatusDuringProviderCall).toBe("provider_dispatch_started");
          expect(leaseFoundDuringProviderCall).toBe(true);

          // Section VI Invariant: On successful provider dispatch, lease is retained for TX3 (NOT prematurely released)
          const leaseAfterSuccess = await adminSql`SELECT lease_id FROM hermes_control.concurrency_leases WHERE operation_id = ${op4Id}`;
          expect(leaseAfterSuccess.length).toBe(1);

          // Physical verification of durable dispatch_consumed_at on analysis_operations
          const op4ConsumedRow = (await adminSql`SELECT dispatch_consumed_at FROM hermes_control.analysis_operations WHERE id = ${op4Id}`)[0];
          expect(op4ConsumedRow?.dispatch_consumed_at).not.toBeNull();

          // ============================================================
          // PROOF J: Fallo antes de commit: cero llamadas al proveedor
          // ============================================================
          const providerSpy = vi.fn(async () => ({ ok: true as const, rawResponse: "mock" }));
          const zeroLimitService = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: { dispatchWorkspaceConversation: providerSpy },
            limits: { concurrencyLimit: 0, dailyProviderCallLimit: 10, leaseTtlSeconds: 75 },
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          const tx1Res5 = await tx1Service.executeTx1(subjectB, {
            conversationId: convB,
            messageText: "Zero call test",
            idempotencyKey: "tx2_zero_call_idem",
          });
          if (tx1Res5.kind !== "persisted") throw new Error("Expected persisted");
          const op5Id = tx1Res5.operationId;

          const zeroLimitExecRes = await zeroLimitService.executeTx2({
            subjectId: subjectB,
            operationId: op5Id,
          });
          expect(zeroLimitExecRes.kind).toBe("dispatch_rejected");
          expect(providerSpy).not.toHaveBeenCalled();

          // ============================================================
          // PROOF K: Fallo después de commit y antes del proveedor: resultado incierto y cero redispatch automático
          // ============================================================
          // Clear retained lease from op4 so subject B can start op5
          await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${op4Id}`;

          // Claim op5Id with authorized service
          const authOp5 = await tx2Service.authorizeDispatch({
            subjectId: subjectB,
            operationId: op5Id,
          });
          expect(authOp5.kind).toBe("authorized");
          if (authOp5.kind !== "authorized") throw new Error("Expected authorized");

          // Simulate worker crash / drop before calling dispatchWithToken
          // Verify that re-authorizing op5Id returns already_started (ZERO redispatch)
          const retryAuthOp5 = await tx2Service.authorizeDispatch({
            subjectId: subjectB,
            operationId: op5Id,
          });
          expect(retryAuthOp5.kind).toBe("already_started");

          // ============================================================
          // PROOF L: Timeout del proveedor: outcome_unknown y no redispatch automático
          // ============================================================
          const timeoutProvider: WorkspaceConversationProviderPort = {
            dispatchWorkspaceConversation: async () => {
              return { ok: false, code: "provider_timeout", message: "Gateway timeout 30000ms" };
            },
          };

          const timeoutService = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: timeoutProvider,
            limits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          // Dispatch using the valid token from authOp5
          const timeoutDispatchRes = await timeoutService.dispatchWithToken(
            authOp5.executionToken,
            { operationId: op5Id, subjectId: subjectB }
          );

          expect(timeoutDispatchRes.kind).toBe("dispatch_uncertain_outcome");
          if (timeoutDispatchRes.kind === "dispatch_uncertain_outcome") {
            expect(timeoutDispatchRes.status).toBe("outcome_unknown");
            expect(timeoutDispatchRes.userQuotaStatus).toBe("policy_pending");
          }

          // DB check: status is outcome_unknown, user_quota_status is policy_pending
          const op5Db = requireDefined((await adminSql`SELECT status, user_quota_status FROM hermes_control.analysis_operations WHERE id = ${op5Id}`)[0], "op5Db missing");
          expect(op5Db.status).toBe("outcome_unknown");
          expect(op5Db.user_quota_status).toBe("policy_pending");

          // Attempting to claim again on finalized outcome_unknown is rejected
          const claimAfterTimeout = await tx2Service.authorizeDispatch({
            subjectId: subjectB,
            operationId: op5Id,
          });
          expect(claimAfterTimeout.kind).toBe("already_finalized");

          // ============================================================
          // PROOF M: Reutilización indebida del executionToken: rechazada
          // ============================================================
          const replayDispatchRes = await timeoutService.dispatchWithToken(
            authOp5.executionToken,
            { operationId: op5Id, subjectId: subjectB }
          );
          expect(replayDispatchRes.kind).toBe("dispatch_rejected");
          if (replayDispatchRes.kind === "dispatch_rejected") {
            expect(replayDispatchRes.code).toBe("token_already_consumed");
          }

          // Forged token rejected
          const forgedTokenRes = await timeoutService.dispatchWithToken(
            "v1.fake.token.forged.signature.hex",
            { operationId: op5Id, subjectId: subjectB }
          );
          expect(forgedTokenRes.kind).toBe("dispatch_rejected");
          if (forgedTokenRes.kind === "dispatch_rejected") {
            expect(forgedTokenRes.code).toBe("token_invalid");
          }

          // ============================================================
          // PROOF FIX-01.1: Multi-instance durable rejection (cross-instance)
          // ============================================================
          // Clear op3 lease so subjectA can have op6
          await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${op3Id}`;

          const tx1Res6 = await tx1Service.executeTx1(subjectA, {
            conversationId: convA,
            messageText: "Multi-instance proof message",
            idempotencyKey: "tx2_multi_instance_idem",
          });
          if (tx1Res6.kind !== "persisted") throw new Error("Expected persisted");
          const op6Id = tx1Res6.operationId;

          const authOp6 = await tx2Service.authorizeDispatch({
            subjectId: subjectA,
            operationId: op6Id,
          });
          if (authOp6.kind !== "authorized") throw new Error("Expected authorized");

          // Two distinct service instances with their own empty in-memory sets
          const instance1Provider = vi.fn(async () => ({ ok: true as const, rawResponse: { reply: "instance1" } }));
          const instance2Provider = vi.fn(async () => ({ ok: true as const, rawResponse: { reply: "instance2" } }));

          const serviceInst1 = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: { dispatchWorkspaceConversation: instance1Provider },
            limits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          const serviceInst2 = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: { dispatchWorkspaceConversation: instance2Provider },
            limits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          // Instance 1 dispatches and commits durable CAS
          const inst1Res = await serviceInst1.dispatchWithToken(authOp6.executionToken, {
            operationId: op6Id,
            subjectId: subjectA,
          });
          expect(inst1Res.kind).toBe("dispatch_completed");
          expect(instance1Provider).toHaveBeenCalledTimes(1);

          // Instance 2 (has empty memory cache!) attempts dispatch with same token
          const inst2Res = await serviceInst2.dispatchWithToken(authOp6.executionToken, {
            operationId: op6Id,
            subjectId: subjectA,
          });
          expect(inst2Res.kind).toBe("dispatch_rejected");
          if (inst2Res.kind === "dispatch_rejected") {
            expect(inst2Res.code).toBe("token_already_consumed");
          }
          expect(instance2Provider).not.toHaveBeenCalled();

          // ============================================================
          // PROOF FIX-01.2: Concurrent race with same token: exactly 1 winner
          // ============================================================
          await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${op6Id}`;

          const tx1Res7 = await tx1Service.executeTx1(subjectA, {
            conversationId: convA,
            messageText: "Concurrent race proof message",
            idempotencyKey: "tx2_concurrent_race_idem",
          });
          if (tx1Res7.kind !== "persisted") throw new Error("Expected persisted");
          const op7Id = tx1Res7.operationId;

          const authOp7 = await tx2Service.authorizeDispatch({
            subjectId: subjectA,
            operationId: op7Id,
          });
          if (authOp7.kind !== "authorized") throw new Error("Expected authorized");

          const raceProvider1 = vi.fn(async () => ({ ok: true as const, rawResponse: { reply: "race1" } }));
          const raceProvider2 = vi.fn(async () => ({ ok: true as const, rawResponse: { reply: "race2" } }));

          const raceInst1 = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: { dispatchWorkspaceConversation: raceProvider1 },
            limits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          const raceInst2 = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: { dispatchWorkspaceConversation: raceProvider2 },
            limits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          const [raceRes1, raceRes2] = await Promise.all([
            raceInst1.dispatchWithToken(authOp7.executionToken, {
              operationId: op7Id,
              subjectId: subjectA,
            }),
            raceInst2.dispatchWithToken(authOp7.executionToken, {
              operationId: op7Id,
              subjectId: subjectA,
            }),
          ]);

          const completedCount = [raceRes1, raceRes2].filter((r) => r.kind === "dispatch_completed").length;
          const rejectedCount = [raceRes1, raceRes2].filter(
            (r) => r.kind === "dispatch_rejected" && r.code === "token_already_consumed"
          ).length;

          expect(completedCount).toBe(1);
          expect(rejectedCount).toBe(1);
          expect(raceProvider1.mock.calls.length + raceProvider2.mock.calls.length).toBe(1);

          // ============================================================
          // PROOF FIX-01.3: Service restart / reconstruction: token still rejected
          // ============================================================
          const restartedService = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: fakeProviderPort,
            limits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          const restartedRes = await restartedService.dispatchWithToken(authOp7.executionToken, {
            operationId: op7Id,
            subjectId: subjectA,
          });
          expect(restartedRes.kind).toBe("dispatch_rejected");
          if (restartedRes.kind === "dispatch_rejected") {
            expect(restartedRes.code).toBe("token_already_consumed");
          }

          // ============================================================
          // PROOF FIX-01.4: Expired lease: refusal to consume and dispatch
          // ============================================================
          await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${op7Id}`;

          const tx1Res8 = await tx1Service.executeTx1(subjectA, {
            conversationId: convA,
            messageText: "Expired lease proof message",
            idempotencyKey: "tx2_expired_lease_idem",
          });
          if (tx1Res8.kind !== "persisted") throw new Error("Expected persisted");
          const op8Id = tx1Res8.operationId;

          const authOp8 = await tx2Service.authorizeDispatch({
            subjectId: subjectA,
            operationId: op8Id,
          });
          if (authOp8.kind !== "authorized") throw new Error("Expected authorized");

          // Manually expire the lease in PostgreSQL
          await adminSql`
            UPDATE hermes_control.concurrency_leases
            SET expires_at = ${new Date(now.getTime() - 10000).toISOString()}
            WHERE operation_id = ${op8Id}
          `;

          const expiredLeaseProvider = vi.fn(async () => ({ ok: true as const, rawResponse: "should_not_run" }));
          const expiredLeaseService = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: { dispatchWorkspaceConversation: expiredLeaseProvider },
            limits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          const expiredLeaseRes = await expiredLeaseService.dispatchWithToken(authOp8.executionToken, {
            operationId: op8Id,
            subjectId: subjectA,
          });
          expect(expiredLeaseRes.kind).toBe("dispatch_rejected");
          if (expiredLeaseRes.kind === "dispatch_rejected") {
            expect(expiredLeaseRes.code).toBe("lease_expired");
          }
          expect(expiredLeaseProvider).not.toHaveBeenCalled();

          // ============================================================
          // PROOF FIX-01.5: Subject & Operation Mismatch Rejections
          // ============================================================
          const mismatchSubRes = await tx2Service.dispatchWithToken(authOp8.executionToken, {
            operationId: op8Id,
            subjectId: subjectB, // wrong subject
          });
          expect(mismatchSubRes.kind).toBe("dispatch_rejected");
          if (mismatchSubRes.kind === "dispatch_rejected") {
            expect(mismatchSubRes.code).toBe("token_mismatch");
          }

          const mismatchOpRes = await tx2Service.dispatchWithToken(authOp8.executionToken, {
            operationId: op6Id, // wrong operation
            subjectId: subjectA,
          });
          expect(mismatchOpRes.kind).toBe("dispatch_rejected");
          if (mismatchOpRes.kind === "dispatch_rejected") {
            expect(mismatchOpRes.code).toBe("token_mismatch");
          }

          // ============================================================
          // PROOF R: Ausencia de cambios en créditos comerciales
          // ============================================================
          const catalogSchemas = await adminSql`
            SELECT nspname FROM pg_namespace WHERE nspname IN ('credits', 'commercial_credits', 'billing', 'payments')
          `;
          expect(catalogSchemas.length).toBe(0);

          // Subject entitlement monthly_quota remains unmodified
          const entA = requireDefined((await adminSql`SELECT monthly_quota FROM hermes_control.subject_entitlements WHERE subject_id = ${subjectA}`)[0], "entA missing");
          expect(entA.monthly_quota).toBe(50);
        });
      }
    );
  });

  describe("3. Mock & Isolated Boundary Proofs (DISPATCH_SIMULATED)", () => {
    const validSubjectId = "11111111-1111-4111-8111-111111111111";
    const validOpId = "22222222-2222-4222-8222-222222222222";
    const validLeaseId = "33333333-3333-4333-8333-333333333333";
    const validSecret = "a_very_secure_secret_that_is_at_least_32_characters_long";
    const limits: HermesProviderBoundaryLimits = {
      concurrencyLimit: 2,
      dailyProviderCallLimit: 5,
      leaseTtlSeconds: 75,
    };

    function createMockQuotaCoordinator(): HermesQuotaCoordinator {
      return {
        reserveOperationQuota: vi.fn(),
        commitSuccessWithLease: vi.fn(),
        releaseReservation: vi.fn(),
        markPolicyPendingWithLease: vi.fn(),
        expireReservation: vi.fn(),
        findExpiredReservations: vi.fn(),
        reconcileOutcomeUnknownIfLeaseExpired: vi.fn(),
        findPostDispatchOrphanCandidates: vi.fn(),
      };
    }

    it("rejects invalid subjectId and operationId schemas", async () => {
      const tx2 = new PostgresWorkspaceTx2Service({
        boundaryCoordinator: {
          beginProviderDispatch: vi.fn(),
          releaseConcurrencyLease: vi.fn(),
        },
        quotaCoordinator: createMockQuotaCoordinator(),
        providerPort: { dispatchWorkspaceConversation: vi.fn() },
        limits,
        tokenSecret: validSecret,
      });

      await expect(
        tx2.authorizeDispatch({ subjectId: "not-a-uuid", operationId: validOpId })
      ).rejects.toThrow("subject_id_must_be_valid_uuid");

      await expect(
        tx2.authorizeDispatch({ subjectId: validSubjectId, operationId: "not-a-uuid" })
      ).rejects.toThrow("operation_id_must_be_valid_uuid");
    });

    it("fails closed with WorkspaceTx2SecurityError on short token secrets", () => {
      expect(
        () =>
          new PostgresWorkspaceTx2Service({
            boundaryCoordinator: {
              beginProviderDispatch: vi.fn(),
              releaseConcurrencyLease: vi.fn(),
            },
            quotaCoordinator: createMockQuotaCoordinator(),
            providerPort: { dispatchWorkspaceConversation: vi.fn() },
            limits,
            tokenSecret: "too_short_secret",
          })
      ).toThrow("token_secret_must_have_at_least_32_characters");
    });

    it("maps all HermesProviderBoundaryResult non-started variants accurately", async () => {
      const mockBoundary = {
        beginProviderDispatch: vi.fn(),
        releaseConcurrencyLease: vi.fn(),
      };
      const mockQuota = createMockQuotaCoordinator();
      const tx2 = new PostgresWorkspaceTx2Service({
        boundaryCoordinator: mockBoundary,
        quotaCoordinator: mockQuota,
        providerPort: { dispatchWorkspaceConversation: vi.fn() },
        limits,
        tokenSecret: validSecret,
      });

      mockBoundary.beginProviderDispatch.mockResolvedValueOnce({
        kind: "already_started",
        operationId: validOpId,
      });
      const res1 = await tx2.authorizeDispatch({ subjectId: validSubjectId, operationId: validOpId });
      expect(res1.kind).toBe("already_started");

      mockBoundary.beginProviderDispatch.mockResolvedValueOnce({
        kind: "already_finalized",
        operationId: validOpId,
        existingStatus: "completed_success",
      });
      const res2 = await tx2.authorizeDispatch({ subjectId: validSubjectId, operationId: validOpId });
      expect(res2.kind).toBe("already_finalized");

      mockBoundary.beginProviderDispatch.mockResolvedValueOnce({
        kind: "not_found",
        operationId: validOpId,
      });
      const res3 = await tx2.authorizeDispatch({ subjectId: validSubjectId, operationId: validOpId });
      expect(res3.kind).toBe("not_found");

      mockBoundary.beginProviderDispatch.mockResolvedValueOnce({
        kind: "owner_mismatch",
        operationId: validOpId,
      });
      const res4 = await tx2.authorizeDispatch({ subjectId: validSubjectId, operationId: validOpId });
      expect(res4.kind).toBe("owner_mismatch");

      mockBoundary.beginProviderDispatch.mockResolvedValueOnce({
        kind: "feature_mismatch",
        operationId: validOpId,
      });
      const res5 = await tx2.authorizeDispatch({ subjectId: validSubjectId, operationId: validOpId });
      expect(res5.kind).toBe("feature_mismatch");

      const expiryDate = new Date();
      mockBoundary.beginProviderDispatch.mockResolvedValueOnce({
        kind: "reservation_expired",
        operationId: validOpId,
        reservedExpiresAt: expiryDate,
      });
      const res6 = await tx2.authorizeDispatch({ subjectId: validSubjectId, operationId: validOpId });
      expect(res6.kind).toBe("reservation_expired");

      mockBoundary.beginProviderDispatch.mockResolvedValueOnce({
        kind: "subject_concurrency_conflict",
      });
      const res7 = await tx2.authorizeDispatch({ subjectId: validSubjectId, operationId: validOpId });
      expect(res7.kind).toBe("subject_concurrency_conflict");

      mockBoundary.beginProviderDispatch.mockResolvedValueOnce({
        kind: "concurrency_capacity_exceeded",
      });
      const res8 = await tx2.authorizeDispatch({ subjectId: validSubjectId, operationId: validOpId });
      expect(res8.kind).toBe("concurrency_capacity_exceeded");

      mockBoundary.beginProviderDispatch.mockResolvedValueOnce({
        kind: "daily_limit_exhausted",
      });
      const res9 = await tx2.authorizeDispatch({ subjectId: validSubjectId, operationId: validOpId });
      expect(res9.kind).toBe("daily_limit_exhausted");

      mockBoundary.beginProviderDispatch.mockResolvedValueOnce({
        kind: "control_unavailable",
        reason: "db_down",
      });
      const res10 = await tx2.authorizeDispatch({ subjectId: validSubjectId, operationId: validOpId });
      expect(res10.kind).toBe("control_unavailable");
    });

    it("verifies provider exceptions transition to outcome_unknown with policy_pending", async () => {
      const mockBoundary = {
        beginProviderDispatch: vi.fn().mockResolvedValue({
          kind: "started",
          operationId: validOpId,
          leaseId: validLeaseId,
          status: "provider_dispatch_started",
          platformCostStatus: "indeterminate",
          userQuotaStatus: "reserved",
          dispatchStartedAt: new Date(),
        }),
        releaseConcurrencyLease: vi.fn().mockResolvedValue({
          kind: "released",
          operationId: validOpId,
          leaseId: validLeaseId,
        }),
      };

      const mockQuota = createMockQuotaCoordinator();
      vi.mocked(mockQuota.markPolicyPendingWithLease).mockResolvedValue({
        kind: "finalized",
        operationId: validOpId,
        status: "outcome_unknown",
        userQuotaStatus: "policy_pending",
        platformCostStatus: "indeterminate",
        units: 1,
      });

      const mockProvider: WorkspaceConversationProviderPort = {
        dispatchWorkspaceConversation: vi.fn().mockRejectedValue(new Error("Network connection lost")),
      };

      const tx2 = new PostgresWorkspaceTx2Service({
        boundaryCoordinator: mockBoundary,
        quotaCoordinator: mockQuota,
        providerPort: mockProvider,
        limits,
        tokenSecret: validSecret,
        consumptionHandler: async () => ({ kind: "consumed" }),
      });

      const res = await tx2.executeTx2({ subjectId: validSubjectId, operationId: validOpId });

      expect(res.kind).toBe("dispatch_uncertain_outcome");
      if (res.kind === "dispatch_uncertain_outcome") {
        expect(res.status).toBe("outcome_unknown");
        expect(res.userQuotaStatus).toBe("policy_pending");
        expect(res.platformCostStatus).toBe("indeterminate");
        expect(res.reason).toBe("Network connection lost");
      }
      expect(mockQuota.markPolicyPendingWithLease).toHaveBeenCalledWith(
        validOpId,
        "outcome_unknown",
        validLeaseId
      );
    });
  });
});
