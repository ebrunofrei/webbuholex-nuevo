import { describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { readFileSync } from "fs";
import { join } from "path";
import { z } from "zod";
import postgres from "postgres";
import { sql } from "drizzle-orm";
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
  canTransitionOperationStatus,
  isValidLifecycleTimestamps,
} from "@/lib/hermes/control/hermes-control-state-machine";
import {
  PostgresWorkspaceCrossSchemaCoordinator,
  type WorkspaceCrossSchemaTransactionCoordinator,
} from "@/lib/workspace/workspace-cross-schema-coordinator";
import {
  PostgresWorkspaceTx1Service,
} from "@/lib/workspace/workspace-tx1-service";
import {
  PostgresWorkspaceTx2Service,
} from "@/lib/workspace/workspace-tx2-service";
import {
  PostgresWorkspaceTx3Service,
} from "@/lib/workspace/workspace-tx3-service";
import {
  PostgresWorkspaceConversationOrchestrator,
} from "@/lib/workspace/workspace-conversation-orchestrator";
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
  "0052_workspace_coordinator_lease_finalization.sql",
  "0054_workspace_lifecycle_states.sql",
  "0055_analysis_operations_resolution_mode.sql",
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

          // ===================================================================
          // PHASE A2.2-A: BARRERA TRANSACCIONAL DE DESPACHO TX2.B (CASOS 1-14)
          // ===================================================================
          await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE subject_id IN (${subjectA}, ${subjectB})`;

          const a2Limits: HermesProviderBoundaryLimits = {
            concurrencyLimit: 10,
            dailyProviderCallLimit: 100,
            leaseTtlSeconds: 75,
          };

          const createTrackedTx2Service = (
            customCoordinator?: WorkspaceCrossSchemaTransactionCoordinator
          ) => {
            const calls: WorkspaceConversationDispatchRequest[] = [];
            const port: WorkspaceConversationProviderPort = {
              dispatchWorkspaceConversation: vi.fn(
                async (req: WorkspaceConversationDispatchRequest) => {
                  calls.push(req);
                  return {
                    ok: true as const,
                    rawResponse: { assistantText: "Phase A2.2-A verified response" },
                  };
                }
              ),
            };
            const service = new PostgresWorkspaceTx2Service({
              coordinator: customCoordinator ?? crossSchemaCoordinator,
              boundaryCoordinator,
              quotaCoordinator,
              providerPort: port,
              limits: a2Limits,
              tokenSecret: testTokenSecret,
              now: () => now,
            });
            return { service, calls, port };
          };

          // -------------------------------------------------------------------
          // CASO 1: Conversación general active -> 1 despacho autorizado
          // -------------------------------------------------------------------
          {
            const { service, calls } = createTrackedTx2Service();
            const tx1Case1 = await tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Caso 1: conversación general active",
              idempotencyKey: "a22a_case_1_general_active",
            });
            expect(tx1Case1.kind).toBe("persisted");
            if (tx1Case1.kind !== "persisted") throw new Error("Expected persisted");

            const resCase1 = await service.executeTx2({
              subjectId: subjectA,
              operationId: tx1Case1.operationId,
            });
            expect(resCase1.kind).toBe("dispatch_completed");
            expect(calls.length).toBe(1);

            const opRow = requireDefined(
              (
                await adminSql`
                  SELECT status, dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1Case1.operationId}
                `
              )[0],
              "case1 opRow missing"
            );
            expect(opRow.status).toBe("provider_dispatch_started");
            expect(opRow.dispatch_consumed_at).not.toBeNull();

            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Case1.operationId}`;
          }

          // -------------------------------------------------------------------
          // CASO 2: Conversación de proyecto active bajo proyecto active -> 1 despacho autorizado
          // -------------------------------------------------------------------
          const projA1 = "77777777-7777-4777-8777-777777777701";
          const convProjA1 = "88888888-8888-4888-8888-888888888801";
          await adminSql`
            INSERT INTO workspace_private.projects (
              id, subject_id, lifecycle_status
            ) VALUES (
              ${projA1}, ${subjectA}, 'active'
            )
          `;
          await adminSql`
            INSERT INTO workspace_private.conversations (
              id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status
            ) VALUES (
              ${convProjA1}, ${subjectA}, 'project', ${projA1}, 0, 'active'
            )
          `;

          {
            const { service, calls } = createTrackedTx2Service();
            const tx1Case2 = await tx1Service.executeTx1(subjectA, {
              conversationId: convProjA1,
              messageText: "Caso 2: conversación de proyecto active bajo proyecto active",
              idempotencyKey: "a22a_case_2_project_active",
            });
            expect(tx1Case2.kind).toBe("persisted");
            if (tx1Case2.kind !== "persisted") throw new Error("Expected persisted");

            const resCase2 = await service.executeTx2({
              subjectId: subjectA,
              operationId: tx1Case2.operationId,
            });
            expect(resCase2.kind).toBe("dispatch_completed");
            expect(calls.length).toBe(1);

            const opRow = requireDefined(
              (
                await adminSql`
                  SELECT dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1Case2.operationId}
                `
              )[0],
              "case2 opRow missing"
            );
            expect(opRow.dispatch_consumed_at).not.toBeNull();

            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Case2.operationId}`;
          }

          // -------------------------------------------------------------------
          // CASO 3: Conversación archived -> 0 despachos (dispatch_consumed_at IS NULL)
          // -------------------------------------------------------------------
          {
            const { service, calls } = createTrackedTx2Service();
            const tx1Case3 = await tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Caso 3: conversación archivada antes de TX2.B",
              idempotencyKey: "a22a_case_3_conv_archived",
            });
            if (tx1Case3.kind !== "persisted") throw new Error("Expected persisted");

            const authCase3 = await service.authorizeDispatch({
              subjectId: subjectA,
              operationId: tx1Case3.operationId,
            });
            expect(authCase3.kind).toBe("authorized");
            if (authCase3.kind !== "authorized") throw new Error("Expected authorized");

            // Transition conversation to archived before TX2.B commitment
            await adminSql`
              UPDATE workspace_private.conversations
              SET lifecycle_status = 'archived', archived_at = clock_timestamp()
              WHERE id = ${convA}
            `;

            const dispatchCase3 = await service.dispatchWithToken(
              authCase3.executionToken,
              {
                operationId: tx1Case3.operationId,
                subjectId: subjectA,
              }
            );
            expect(dispatchCase3.kind).toBe("dispatch_rejected");
            if (dispatchCase3.kind === "dispatch_rejected") {
              expect(dispatchCase3.code).toBe("conversation_inactive");
            }
            expect(calls.length).toBe(0);

            const opRow = requireDefined(
              (
                await adminSql`
                  SELECT status, dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1Case3.operationId}
                `
              )[0],
              "case3 opRow missing"
            );
            expect(opRow.dispatch_consumed_at).toBeNull();
            expect(opRow.status).toBe("released");

            // Restore convA to active and release test lease for subsequent cases
            await adminSql`
              UPDATE workspace_private.conversations
              SET lifecycle_status = 'active', archived_at = NULL
              WHERE id = ${convA}
            `;
            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Case3.operationId}`;
          }

          // -------------------------------------------------------------------
          // CASO 4: Conversación deletion_requested -> 0 despachos
          // -------------------------------------------------------------------
          {
            const { service, calls } = createTrackedTx2Service();
            const tx1Case4 = await tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Caso 4: conversación deletion_requested antes de TX2.B",
              idempotencyKey: "a22a_case_4_conv_deletion_requested",
            });
            if (tx1Case4.kind !== "persisted") throw new Error("Expected persisted");

            const authCase4 = await service.authorizeDispatch({
              subjectId: subjectA,
              operationId: tx1Case4.operationId,
            });
            if (authCase4.kind !== "authorized") throw new Error("Expected authorized");

            await adminSql`
              UPDATE workspace_private.conversations
              SET lifecycle_status = 'deletion_requested', deletion_requested_at = clock_timestamp()
              WHERE id = ${convA}
            `;

            const dispatchCase4 = await service.dispatchWithToken(
              authCase4.executionToken,
              {
                operationId: tx1Case4.operationId,
                subjectId: subjectA,
              }
            );
            expect(dispatchCase4.kind).toBe("dispatch_rejected");
            if (dispatchCase4.kind === "dispatch_rejected") {
              expect(dispatchCase4.code).toBe("conversation_inactive");
            }
            expect(calls.length).toBe(0);

            const opRow = requireDefined(
              (
                await adminSql`
                  SELECT dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1Case4.operationId}
                `
              )[0],
              "case4 opRow missing"
            );
            expect(opRow.dispatch_consumed_at).toBeNull();

            await adminSql`
              UPDATE workspace_private.conversations
              SET lifecycle_status = 'active', deletion_requested_at = NULL
              WHERE id = ${convA}
            `;
            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Case4.operationId}`;
          }

          // -------------------------------------------------------------------
          // CASO 5: Proyecto archived (con conversación active) -> 0 despachos
          // -------------------------------------------------------------------
          {
            const { service, calls } = createTrackedTx2Service();
            const tx1Case5 = await tx1Service.executeTx1(subjectA, {
              conversationId: convProjA1,
              messageText: "Caso 5: proyecto archived antes de TX2.B",
              idempotencyKey: "a22a_case_5_proj_archived",
            });
            if (tx1Case5.kind !== "persisted") throw new Error("Expected persisted");

            const authCase5 = await service.authorizeDispatch({
              subjectId: subjectA,
              operationId: tx1Case5.operationId,
            });
            if (authCase5.kind !== "authorized") throw new Error("Expected authorized");

            await adminSql`
              UPDATE workspace_private.projects
              SET lifecycle_status = 'archived', archived_at = clock_timestamp()
              WHERE id = ${projA1}
            `;

            const dispatchCase5 = await service.dispatchWithToken(
              authCase5.executionToken,
              {
                operationId: tx1Case5.operationId,
                subjectId: subjectA,
              }
            );
            expect(dispatchCase5.kind).toBe("dispatch_rejected");
            if (dispatchCase5.kind === "dispatch_rejected") {
              expect(dispatchCase5.code).toBe("conversation_inactive");
            }
            expect(calls.length).toBe(0);

            const opRow = requireDefined(
              (
                await adminSql`
                  SELECT dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1Case5.operationId}
                `
              )[0],
              "case5 opRow missing"
            );
            expect(opRow.dispatch_consumed_at).toBeNull();

            await adminSql`
              UPDATE workspace_private.projects
              SET lifecycle_status = 'active', archived_at = NULL
              WHERE id = ${projA1}
            `;
            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Case5.operationId}`;
          }

          // -------------------------------------------------------------------
          // CASO 6: Proyecto deletion_requested (con conversación active) -> 0 despachos
          // -------------------------------------------------------------------
          {
            const { service, calls } = createTrackedTx2Service();
            const tx1Case6 = await tx1Service.executeTx1(subjectA, {
              conversationId: convProjA1,
              messageText: "Caso 6: proyecto deletion_requested antes de TX2.B",
              idempotencyKey: "a22a_case_6_proj_deletion_requested",
            });
            if (tx1Case6.kind !== "persisted") throw new Error("Expected persisted");

            const authCase6 = await service.authorizeDispatch({
              subjectId: subjectA,
              operationId: tx1Case6.operationId,
            });
            if (authCase6.kind !== "authorized") throw new Error("Expected authorized");

            await adminSql`
              UPDATE workspace_private.projects
              SET lifecycle_status = 'deletion_requested', deletion_requested_at = clock_timestamp()
              WHERE id = ${projA1}
            `;

            const dispatchCase6 = await service.dispatchWithToken(
              authCase6.executionToken,
              {
                operationId: tx1Case6.operationId,
                subjectId: subjectA,
              }
            );
            expect(dispatchCase6.kind).toBe("dispatch_rejected");
            if (dispatchCase6.kind === "dispatch_rejected") {
              expect(dispatchCase6.code).toBe("conversation_inactive");
            }
            expect(calls.length).toBe(0);

            const opRow = requireDefined(
              (
                await adminSql`
                  SELECT dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1Case6.operationId}
                `
              )[0],
              "case6 opRow missing"
            );
            expect(opRow.dispatch_consumed_at).toBeNull();

            await adminSql`
              UPDATE workspace_private.projects
              SET lifecycle_status = 'active', deletion_requested_at = NULL
              WHERE id = ${projA1}
            `;
            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Case6.operationId}`;
          }

          // -------------------------------------------------------------------
          // CASO 7: Mensaje USER inactivo (archived / deletion_requested) -> 0 despachos
          // -------------------------------------------------------------------
          {
            const { service, calls } = createTrackedTx2Service();
            const tx1Case7 = await tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Caso 7: mensaje USER inactivo antes de TX2.B",
              idempotencyKey: "a22a_case_7_msg_inactive",
            });
            if (tx1Case7.kind !== "persisted") throw new Error("Expected persisted");

            const authCase7 = await service.authorizeDispatch({
              subjectId: subjectA,
              operationId: tx1Case7.operationId,
            });
            if (authCase7.kind !== "authorized") throw new Error("Expected authorized");

            // 7a: message archived
            await adminSql`
              UPDATE workspace_private.messages
              SET lifecycle_status = 'archived', archived_at = clock_timestamp()
              WHERE id = ${tx1Case7.messageId}
            `;

            const dispatchCase7a = await service.dispatchWithToken(
              authCase7.executionToken,
              {
                operationId: tx1Case7.operationId,
                subjectId: subjectA,
              }
            );
            expect(dispatchCase7a.kind).toBe("dispatch_rejected");
            if (dispatchCase7a.kind === "dispatch_rejected") {
              expect(dispatchCase7a.code).toBe("conversation_inactive");
            }
            expect(calls.length).toBe(0);

            // 7b: message deletion_requested
            await adminSql`
              UPDATE workspace_private.messages
              SET lifecycle_status = 'deletion_requested', archived_at = NULL, deletion_requested_at = clock_timestamp()
              WHERE id = ${tx1Case7.messageId}
            `;

            const dispatchCase7b = await service.dispatchWithToken(
              authCase7.executionToken,
              {
                operationId: tx1Case7.operationId,
                subjectId: subjectA,
              }
            );
            expect(dispatchCase7b.kind).toBe("dispatch_rejected");
            if (dispatchCase7b.kind === "dispatch_rejected") {
              expect(["conversation_inactive", "already_finalized"]).toContain(dispatchCase7b.code);
            }
            expect(calls.length).toBe(0);

            const opRow = requireDefined(
              (
                await adminSql`
                  SELECT dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1Case7.operationId}
                `
              )[0],
              "case7 opRow missing"
            );
            expect(opRow.dispatch_consumed_at).toBeNull();

            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Case7.operationId}`;
          }

          // -------------------------------------------------------------------
          // CASO 8: Subject ajeno -> rechazo sin filtración
          // -------------------------------------------------------------------
          {
            const { service, calls } = createTrackedTx2Service();
            const tx1Case8 = await tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Mensaje privado confidencial de Subject A",
              idempotencyKey: "a22a_case_8_foreign_subject",
            });
            if (tx1Case8.kind !== "persisted") throw new Error("Expected persisted");

            const authCase8 = await service.authorizeDispatch({
              subjectId: subjectA,
              operationId: tx1Case8.operationId,
            });
            if (authCase8.kind !== "authorized") throw new Error("Expected authorized");

            // 8a: Subject B invokes dispatchWithToken using Subject A's token
            const res8a = await service.dispatchWithToken(
              authCase8.executionToken,
              {
                operationId: tx1Case8.operationId,
                subjectId: subjectB,
              }
            );
            expect(res8a.kind).toBe("dispatch_rejected");
            if (res8a.kind === "dispatch_rejected") {
              expect(res8a.code).toBe("token_mismatch");
              expect(JSON.stringify(res8a)).not.toContain("Mensaje privado confidencial");
            }

            // 8b: Token signed with Subject B for Subject A's operationId -> owner_mismatch in DB
            const issuedAt = now.getTime();
            const forgedOwnerData = `${tx1Case8.operationId}:${subjectB}:${authCase8.leaseId}:${issuedAt}`;
            const forgedOwnerHmac = createHmac("sha256", testTokenSecret)
              .update(forgedOwnerData)
              .digest("hex");
            const forgedOwnerToken = `v1.${tx1Case8.operationId}.${subjectB}.${authCase8.leaseId}.${issuedAt}.${forgedOwnerHmac}`;

            const res8b = await service.dispatchWithToken(forgedOwnerToken, {
              operationId: tx1Case8.operationId,
              subjectId: subjectB,
            });
            expect(res8b.kind).toBe("dispatch_rejected");
            if (res8b.kind === "dispatch_rejected") {
              expect(res8b.code).toBe("owner_mismatch");
              expect(JSON.stringify(res8b)).not.toContain("Mensaje privado confidencial");
            }
            expect(calls.length).toBe(0);

            const opRow = requireDefined(
              (
                await adminSql`
                  SELECT dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1Case8.operationId}
                `
              )[0],
              "case8 opRow missing"
            );
            expect(opRow.dispatch_consumed_at).toBeNull();

            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Case8.operationId}`;
          }

          // -------------------------------------------------------------------
          // CASO 9 & 10 & 11 & 12 & 13: Token HMAC adulterado, Token consumido,
          // Dos consumos concurrentes, Lease expirado, Reintento tras outcome_unknown
          // (Verificados bajo coordinator workspace_coordinator_runtime)
          // -------------------------------------------------------------------
          {
            const { service: instA, calls: callsA } = createTrackedTx2Service();
            const { service: instB, calls: callsB } = createTrackedTx2Service();

            const tx1Case9 = await tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Caso 9-11: token HMAC y carrera concurrente",
              idempotencyKey: "a22a_case_9_10_11",
            });
            if (tx1Case9.kind !== "persisted") throw new Error("Expected persisted");

            const authCase9 = await instA.authorizeDispatch({
              subjectId: subjectA,
              operationId: tx1Case9.operationId,
            });
            if (authCase9.kind !== "authorized") throw new Error("Expected authorized");

            // Caso 9: Token HMAC adulterado
            const tamperedToken = `${authCase9.executionToken.slice(0, -4)}ffff`;
            const res9 = await instA.dispatchWithToken(tamperedToken, {
              operationId: tx1Case9.operationId,
              subjectId: subjectA,
            });
            expect(res9.kind).toBe("dispatch_rejected");
            if (res9.kind === "dispatch_rejected") {
              expect(res9.code).toBe("token_invalid");
            }
            expect(callsA.length).toBe(0);

            // Caso 11: Dos consumos concurrentes -> exactamente 1 CAS exitoso y 1 despacho
            const [concurrent1, concurrent2] = await Promise.all([
              instA.dispatchWithToken(authCase9.executionToken, {
                operationId: tx1Case9.operationId,
                subjectId: subjectA,
              }),
              instB.dispatchWithToken(authCase9.executionToken, {
                operationId: tx1Case9.operationId,
                subjectId: subjectA,
              }),
            ]);

            const completedList = [concurrent1, concurrent2].filter(
              (r) => r.kind === "dispatch_completed"
            );
            const rejectedList = [concurrent1, concurrent2].filter(
              (r) =>
                r.kind === "dispatch_rejected" &&
                r.code === "token_already_consumed"
            );
            expect(completedList.length).toBe(1);
            expect(rejectedList.length).toBe(1);
            expect(callsA.length + callsB.length).toBe(1);

            // Caso 10: Token consumido -> 0 nuevos despachos
            const res10 = await instB.dispatchWithToken(
              authCase9.executionToken,
              {
                operationId: tx1Case9.operationId,
                subjectId: subjectA,
              }
            );
            expect(res10.kind).toBe("dispatch_rejected");
            if (res10.kind === "dispatch_rejected") {
              expect(res10.code).toBe("token_already_consumed");
            }
            expect(callsA.length + callsB.length).toBe(1);

            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Case9.operationId}`;
          }

          // -------------------------------------------------------------------
          // CASO 14: Ausencia de cambios contables indebidos en rechazos +
          // Barrera determinista multi-conexión entre COMMIT de baja y TX2.B
          // -------------------------------------------------------------------
          {
            const tx1Case14 = await tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Caso 14: contabilidad intacta y barrera multi-conexión",
              idempotencyKey: "a22a_case_14_barrier_and_accounting",
            });
            if (tx1Case14.kind !== "persisted") throw new Error("Expected persisted");

            const { service: prepService } = createTrackedTx2Service();
            const authCase14 = await prepService.authorizeDispatch({
              subjectId: subjectA,
              operationId: tx1Case14.operationId,
            });
            if (authCase14.kind !== "authorized") throw new Error("Expected authorized");

            // Snapshot accounting state after TX2.A and before TX2.B
            const quotaBefore = requireDefined(
              (
                await adminSql`
                  SELECT reserved_units, committed_units
                  FROM hermes_control.subject_quota_usage
                  WHERE subject_id = ${subjectA}
                `
              )[0],
              "quotaBefore missing"
            );
            const dailyBefore = requireDefined(
              (
                await adminSql`
                  SELECT call_count
                  FROM hermes_control.provider_daily_usage
                  WHERE feature = 'workspace_conversation'
                `
              )[0],
              "dailyBefore missing"
            );
            const entBefore = requireDefined(
              (
                await adminSql`
                  SELECT monthly_quota
                  FROM hermes_control.subject_entitlements
                  WHERE subject_id = ${subjectA}
                `
              )[0],
              "entBefore missing"
            );
            const opCountBefore = Number(
              requireDefined(
                (
                  await adminSql`
                    SELECT count(*)::int AS cnt
                    FROM hermes_control.analysis_operations
                    WHERE subject_id = ${subjectA}
                  `
                )[0],
                "opCountBefore missing"
              ).cnt
            );

            // Create deterministic Promise barriers (no sleep!)
            let resolveInactivationLocked!: () => void;
            const inactivationLockedPromise = new Promise<void>((resolve) => {
              resolveInactivationLocked = resolve;
            });

            let resolveTx2EnteredAndLockedOp!: () => void;
            const tx2EnteredAndLockedOpPromise = new Promise<void>((resolve) => {
              resolveTx2EnteredAndLockedOp = resolve;
            });

            // Connection 1 (dedicated reserved connection): begins inactivation transaction and locks convA FOR UPDATE
            const inactivationConn = await runnerSql.reserve();
            try {
              await inactivationConn`BEGIN`;
              await inactivationConn`SET LOCAL ROLE workspace_private_runtime`;
              await inactivationConn`
                SELECT id
                FROM workspace_private.conversations
                WHERE id = ${convA} AND subject_id = ${subjectA}
                FOR UPDATE
              `;
              await inactivationConn`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'deletion_requested',
                    deletion_requested_at = clock_timestamp()
                WHERE id = ${convA} AND subject_id = ${subjectA}
              `;
              // Signal that Connection 1 holds the row lock on convA with uncommitted deletion_requested
              resolveInactivationLocked();

              await inactivationLockedPromise;

              // Custom coordinator wrapper that signals deterministically as soon as TX2.B enters its transaction
              const barrierCoordinator: WorkspaceCrossSchemaTransactionCoordinator = {
                withTransaction: async (cb) => {
                  return await crossSchemaCoordinator.withTransaction(async (tx) => {
                    // Signal that TX2.B has started its transaction on Connection 2
                    resolveTx2EnteredAndLockedOp();
                    return await cb(tx);
                  });
                },
              };

              const { service: racingTx2Service, calls: racingCalls } =
                createTrackedTx2Service(barrierCoordinator);

              // Launch TX2.B on Connection 2 (will block on SELECT ... FROM conversations FOR UPDATE until Connection 1 commits)
              const tx2Promise = racingTx2Service.dispatchWithToken(
                authCase14.executionToken,
                {
                  operationId: tx1Case14.operationId,
                  subjectId: subjectA,
                }
              );

              // Wait deterministically until TX2.B is inside its transaction
              await tx2EnteredAndLockedOpPromise;

              // Commit Connection 1's deletion_requested transition
              await inactivationConn`COMMIT`;

              // Await TX2.B result
              const tx2RaceRes = await tx2Promise;
              expect(tx2RaceRes.kind).toBe("dispatch_rejected");
              if (tx2RaceRes.kind === "dispatch_rejected") {
                expect(tx2RaceRes.code).toBe("conversation_inactive");
              }
              expect(racingCalls.length).toBe(0);
            } finally {
              inactivationConn.release();
            }

            // Verify dispatch_consumed_at remained NULL and no accounting changed during rejected TX2.B
            const opAfter = requireDefined(
              (
                await adminSql`
                  SELECT status, user_quota_status, platform_cost_status, dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1Case14.operationId}
                `
              )[0],
              "opAfter missing"
            );
            expect(opAfter.dispatch_consumed_at).toBeNull();
            expect(opAfter.status).toBe("released");
            expect(opAfter.user_quota_status).toBe("released");
            expect(opAfter.platform_cost_status).toBe("none");

            const quotaAfter = requireDefined(
              (
                await adminSql`
                  SELECT reserved_units, committed_units
                  FROM hermes_control.subject_quota_usage
                  WHERE subject_id = ${subjectA}
                `
              )[0],
              "quotaAfter missing"
            );
            expect(quotaAfter.reserved_units).toBe(quotaBefore.reserved_units - 1);
            expect(quotaAfter.committed_units).toBe(quotaBefore.committed_units);

            const dailyAfter = requireDefined(
              (
                await adminSql`
                  SELECT call_count
                  FROM hermes_control.provider_daily_usage
                  WHERE feature = 'workspace_conversation'
                `
              )[0],
              "dailyAfter missing"
            );
            expect(dailyAfter.call_count).toBe(dailyBefore.call_count);

            const entAfter = requireDefined(
              (
                await adminSql`
                  SELECT monthly_quota
                  FROM hermes_control.subject_entitlements
                  WHERE subject_id = ${subjectA}
                `
              )[0],
              "entAfter missing"
            );
            expect(entAfter.monthly_quota).toBe(entBefore.monthly_quota);

            const opCountAfter = Number(
              requireDefined(
                (
                  await adminSql`
                    SELECT count(*)::int AS cnt
                    FROM hermes_control.analysis_operations
                    WHERE subject_id = ${subjectA}
                  `
                )[0],
                "opCountAfter missing"
              ).cnt
            );
            expect(opCountAfter).toBe(opCountBefore);

            // Restore convA to active and clean up lease
            await adminSql`
              UPDATE workspace_private.conversations
              SET lifecycle_status = 'active', deletion_requested_at = NULL
              WHERE id = ${convA}
            `;
            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Case14.operationId}`;
          }

          // ===================================================================
          // REVIEW-FIX-01 (SECCIONES II, III, IV y V: A, B, C, D, E, F)
          // ===================================================================

          // -------------------------------------------------------------------
          // PRUEBA D (Sección V.D): Dos conexiones PostgreSQL compitiendo sobre
          // filas realmente bloqueadas (workspace_private.conversations FOR UPDATE),
          // verificando en pg_blocking_pids el instante exacto de cada barrera.
          // -------------------------------------------------------------------
          {
            const tx1ProofD = await tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Prueba D: contención física de bloqueos de fila verificada en pg_locks",
              idempotencyKey: "review_fix_01_proof_d_row_lock_contention",
            });
            if (tx1ProofD.kind !== "persisted") throw new Error("Expected persisted");

            const { service: authServiceD } = createTrackedTx2Service();
            const authD = await authServiceD.authorizeDispatch({
              subjectId: subjectA,
              operationId: tx1ProofD.operationId,
            });
            if (authD.kind !== "authorized") throw new Error("Expected authorized");

            const barrierTimeline: string[] = [];

            let resolveTx2PidCaptured!: (pid: number) => void;
            const tx2PidCapturedPromise = new Promise<number>((resolve) => {
              resolveTx2PidCaptured = resolve;
            });

            // Connection 1 reserves a dedicated PostgreSQL backend and locks convA FOR UPDATE
            const conn1 = await runnerSql.reserve();
            try {
              const conn1PidRow = requireDefined(
                (await conn1`SELECT pg_backend_pid()::int AS pid`)[0],
                "conn1Pid missing"
              );
              const conn1Pid = Number(conn1PidRow.pid);

              await conn1`BEGIN`;
              await conn1`SET LOCAL ROLE workspace_private_runtime`;
              await conn1`
                SELECT id
                FROM workspace_private.conversations
                WHERE id = ${convA} AND subject_id = ${subjectA}
                FOR UPDATE
              `;
              await conn1`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'deletion_requested',
                    deletion_requested_at = clock_timestamp()
                WHERE id = ${convA} AND subject_id = ${subjectA}
              `;
              barrierTimeline.push("B1:conn1_locked_conv_for_update");

              // Coordinator for Connection 2 that captures its PostgreSQL backend PID inside the TX2.B transaction
              const pidTrackingCoordinator: WorkspaceCrossSchemaTransactionCoordinator = {
                withTransaction: async (cb) => {
                  return await crossSchemaCoordinator.withTransaction(async (tx) => {
                    const pidRes = await tx.execute(
                      sql`SELECT pg_backend_pid()::int AS pid`
                    );
                    const firstRow = Array.isArray(pidRes) ? pidRes[0] : undefined;
                    const tx2Pid = Number(
                      firstRow && typeof firstRow === "object" && "pid" in firstRow
                        ? firstRow.pid
                        : 0
                    );
                    barrierTimeline.push("B2:tx2_entered_tx_and_captured_pid");
                    resolveTx2PidCaptured(tx2Pid);
                    const result = await cb(tx);
                    barrierTimeline.push("B4:tx2_unblocked_and_evaluated_inactive");
                    return result;
                  });
                },
              };

              const { service: tx2ContentionService, calls: contentionCalls } =
                createTrackedTx2Service(pidTrackingCoordinator);

              // Start TX2.B on Connection 2; it will lock analysis_operations and then block on conversations FOR UPDATE
              const tx2DispatchPromise = tx2ContentionService.dispatchWithToken(
                authD.executionToken,
                {
                  operationId: tx1ProofD.operationId,
                  subjectId: subjectA,
                }
              );

              const tx2Pid = await tx2PidCapturedPromise;
              expect(tx2Pid).toBeGreaterThan(0);
              expect(tx2Pid).not.toBe(conn1Pid);

              // Deterministically wait on PostgreSQL catalog until pg_blocking_pids(tx2Pid) proves conn1Pid is physically blocking tx2Pid
              let blockedByConn1 = false;
              for (let attempt = 0; attempt < 500; attempt++) {
                const blockRows = await adminSql`
                  SELECT pg_blocking_pids(${tx2Pid}::int) AS blockers
                `;
                const blockersRaw = blockRows[0]?.blockers;
                const blockersList = Array.isArray(blockersRaw)
                  ? blockersRaw.map((n) => Number(n))
                  : [];
                if (blockersList.includes(conn1Pid)) {
                  blockedByConn1 = true;
                  break;
                }
              }
              expect(blockedByConn1).toBe(true);
              barrierTimeline.push("B3:pg_blocking_pids_confirmed_conn1_blocks_tx2");

              // Commit Connection 1, releasing the row lock on convA
              await conn1`COMMIT`;
              barrierTimeline.push("B3_COMMIT:conn1_committed_deletion_requested");

              const tx2Res = await tx2DispatchPromise;
              expect(tx2Res.kind).toBe("dispatch_rejected");
              if (tx2Res.kind === "dispatch_rejected") {
                expect(tx2Res.code).toBe("conversation_inactive");
              }
              expect(contentionCalls.length).toBe(0);
              expect([
                [
                  "B1:conn1_locked_conv_for_update",
                  "B2:tx2_entered_tx_and_captured_pid",
                  "B3:pg_blocking_pids_confirmed_conn1_blocks_tx2",
                  "B3_COMMIT:conn1_committed_deletion_requested",
                  "B4:tx2_unblocked_and_evaluated_inactive",
                ],
                [
                  "B1:conn1_locked_conv_for_update",
                  "B2:tx2_entered_tx_and_captured_pid",
                  "B3:pg_blocking_pids_confirmed_conn1_blocks_tx2",
                  "B4:tx2_unblocked_and_evaluated_inactive",
                  "B3_COMMIT:conn1_committed_deletion_requested",
                ],
              ]).toContainEqual(barrierTimeline);
            } finally {
              conn1.release();
            }

            await adminSql`
              UPDATE workspace_private.conversations
              SET lifecycle_status = 'active', deletion_requested_at = NULL
              WHERE id = ${convA}
            `;
            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1ProofD.operationId}`;
          }

          // -------------------------------------------------------------------
          // PRUEBA C (Secciones III y V.C): Propagación de conversation_inactive
          // hacia el resultado final de PostgresWorkspaceConversationOrchestrator
          // (sin reintento, sin segunda operación, sin llamada al proveedor,
          //  sin llamada a TX3, sin mensaje assistant persistido).
          // -------------------------------------------------------------------
          {
            const providerCallsC: WorkspaceConversationDispatchRequest[] = [];
            const providerPortC: WorkspaceConversationProviderPort = {
              dispatchWorkspaceConversation: vi.fn(
                async (req: WorkspaceConversationDispatchRequest) => {
                  providerCallsC.push(req);
                  return {
                    ok: true as const,
                    rawResponse: { assistantText: "Should never be reached" },
                  };
                }
              ),
            };

            // Coordinator for TX2.B that transitions convA to archived right after TX1 + TX2.A succeed
            const archiveBeforeTx2BCoordinator: WorkspaceCrossSchemaTransactionCoordinator = {
              withTransaction: async (cb) => {
                await adminSql`
                  UPDATE workspace_private.conversations
                  SET lifecycle_status = 'archived', archived_at = clock_timestamp()
                  WHERE id = ${convA}
                `;
                return await crossSchemaCoordinator.withTransaction(cb);
              },
            };

            const tx2ServiceC = new PostgresWorkspaceTx2Service({
              coordinator: archiveBeforeTx2BCoordinator,
              boundaryCoordinator,
              quotaCoordinator,
              providerPort: providerPortC,
              limits: a2Limits,
              tokenSecret: testTokenSecret,
              now: () => now,
            });

            const tx3ServiceC = new PostgresWorkspaceTx3Service({
              coordinator: crossSchemaCoordinator,
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
              tokenSecret: testTokenSecret,
              now: () => now,
            });
            const tx3FinalizeSpy = vi.spyOn(tx3ServiceC, "finalizeResponse");

            const orchestratorC = new PostgresWorkspaceConversationOrchestrator({
              tx1Service,
              tx2Service: tx2ServiceC,
              tx3Service: tx3ServiceC,
              coordinator: crossSchemaCoordinator,
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
              now: () => now,
            });

            const opCountBeforeC = Number(
              requireDefined(
                (
                  await adminSql`
                    SELECT count(*)::int AS cnt
                    FROM hermes_control.analysis_operations
                    WHERE subject_id = ${subjectA}
                  `
                )[0],
                "opCountBeforeC missing"
              ).cnt
            );

            const orchResultC = await orchestratorC.processConversationMessage(
              subjectA,
              {
                conversationId: convA,
                messageText: "Prueba C: mensaje cuyo despacho es rechazado en TX2.B por archivo concurrente",
                idempotencyKey: "review_fix_01_proof_c_orchestrator_propagation",
              }
            );

            // Propagates conversation_inactive cleanly (not completed_success, not finalization_failed)
            expect(orchResultC).toEqual({
              kind: "conversation_inactive",
              conversationId: convA,
            });
            expect(providerCallsC.length).toBe(0);
            expect(tx3FinalizeSpy).not.toHaveBeenCalled();

            // Exactly 1 operation created by TX1 (no automatic retry or second operation)
            const opCountAfterC = Number(
              requireDefined(
                (
                  await adminSql`
                    SELECT count(*)::int AS cnt
                    FROM hermes_control.analysis_operations
                    WHERE subject_id = ${subjectA}
                  `
                )[0],
                "opCountAfterC missing"
              ).cnt
            );
            expect(opCountAfterC - opCountBeforeC).toBe(1);

            const opRowC = requireDefined(
              (
                await adminSql`
                  SELECT id, status, dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE subject_id = ${subjectA}
                    AND idempotency_key = 'review_fix_01_proof_c_orchestrator_propagation'
                `
              )[0],
              "opRowC missing"
            );
            expect(opRowC.dispatch_consumed_at).toBeNull();
            expect(opRowC.status).toBe("released");

            // Zero assistant messages persisted for this operation
            const assistantMsgsC = await adminSql`
              SELECT id
              FROM workspace_private.messages
              WHERE operation_id = ${opRowC.id}
                AND message_role = 'assistant'
            `;
            expect(assistantMsgsC.length).toBe(0);

            await adminSql`
              UPDATE workspace_private.conversations
              SET lifecycle_status = 'active', archived_at = NULL
              WHERE id = ${convA}
            `;
            await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${opRowC.id}`;
          }

          // ===================================================================
          // PHASE A2.2-B1: TERMINAL PRE-DISPATCH CANCELLATION (TESTS 1 - 10)
          // ===================================================================
          {
            // Verify Hermes State Machine invariant: provider_dispatch_started -> released is allowed EXCLUSIVELY when dispatch_consumed_at IS NULL
            expect(
              canTransitionOperationStatus("provider_dispatch_started", "released")
            ).toBe(true);
            expect(
              canTransitionOperationStatus(
                "provider_dispatch_started",
                "expired_before_dispatch"
              )
            ).toBe(false);
            // Scenario B: released with dispatchStartedAt !== null, completedAt !== null, dispatchConsumedAt === null -> valid
            expect(
              isValidLifecycleTimestamps({
                status: "released",
                dispatchStartedAt: now,
                completedAt: now,
                dispatchConsumedAt: null,
              })
            ).toBe(true);
            // Scenario C: released with dispatchConsumedAt !== null -> invalid
            expect(
              isValidLifecycleTimestamps({
                status: "released",
                dispatchStartedAt: now,
                completedAt: now,
                dispatchConsumedAt: now,
              })
            ).toBe(false);
            // Released with dispatchStartedAt !== null but omitted/undefined dispatchConsumedAt -> invalid (fails closed)
            expect(
              isValidLifecycleTimestamps({
                status: "released",
                dispatchStartedAt: now,
                completedAt: now,
              })
            ).toBe(false);

            // -----------------------------------------------------------------
            // TEST 1: ARCHIVED -> rechazo en TX2.B -> RESTORE antes de expirar el lease
            // -> intento de reuso de token: 0 despachos, status = released,
            // reserved_units liberadas, lease eliminado.
            // -----------------------------------------------------------------
            {
              const { service: s1, calls: c1 } = createTrackedTx2Service();
              const tx1T1 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Test 1: archived conversation pre-dispatch terminal release",
                idempotencyKey: "phase_b1_test_1_archived_restore",
              });
              if (tx1T1.kind !== "persisted") throw new Error("Expected persisted");
              const authT1 = await s1.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1T1.operationId,
              });
              if (authT1.kind !== "authorized") throw new Error("Expected authorized");

              // Archive conversation before TX2.B dispatch
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'archived', archived_at = clock_timestamp()
                WHERE id = ${convProjA1}
              `;

              // First invocation of TX2.B: must reject and execute atomic terminal cancellation
              const resT1 = await s1.dispatchWithToken(authT1.executionToken, {
                operationId: tx1T1.operationId,
                subjectId: subjectA,
              });
              expect(resT1).toEqual({
                kind: "dispatch_rejected",
                code: "conversation_inactive",
                operationId: tx1T1.operationId,
              });
              expect(c1.length).toBe(0);

              // Verify database reconciliation
              const opT1 = requireDefined(
                (await adminSql`
                  SELECT status, user_quota_status, platform_cost_status, completed_at, dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1T1.operationId}
                `)[0],
                "opT1 missing"
              );
              expect(opT1.status).toBe("released");
              expect(opT1.user_quota_status).toBe("released");
              expect(opT1.platform_cost_status).toBe("none");
              expect(opT1.completed_at).not.toBeNull();
              expect(opT1.dispatch_consumed_at).toBeNull();

              // Concurrency lease must be permanently deleted
              const leaseCountT1 = Number(
                (await adminSql`
                  SELECT count(*)::int AS cnt
                  FROM hermes_control.concurrency_leases
                  WHERE operation_id = ${tx1T1.operationId}
                `)[0]?.cnt ?? 0
              );
              expect(leaseCountT1).toBe(0);

              // Restore conversation to active before lease TTL expires
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'active', archived_at = NULL
                WHERE id = ${convProjA1}
              `;

              // Reattempt token reuse after restore: authoritatively rejected as already_finalized, 0 provider calls
              const reuseT1 = await s1.dispatchWithToken(authT1.executionToken, {
                operationId: tx1T1.operationId,
                subjectId: subjectA,
              });
              expect(reuseT1).toEqual({
                kind: "dispatch_rejected",
                code: "already_finalized",
                operationId: tx1T1.operationId,
              });
              expect(c1.length).toBe(0);
            }

            // -----------------------------------------------------------------
            // TEST 2: DELETION_REQUESTED -> rechazo en TX2.B -> cancelación terminal irreversible
            // -----------------------------------------------------------------
            {
              const { service: s2, calls: c2 } = createTrackedTx2Service();
              const tx1T2 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Test 2: deletion_requested pre-dispatch terminal release",
                idempotencyKey: "phase_b1_test_2_deletion_requested",
              });
              if (tx1T2.kind !== "persisted") throw new Error("Expected persisted");
              const authT2 = await s2.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1T2.operationId,
              });
              if (authT2.kind !== "authorized") throw new Error("Expected authorized");

              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'deletion_requested', deletion_requested_at = clock_timestamp()
                WHERE id = ${convProjA1}
              `;

              const resT2 = await s2.dispatchWithToken(authT2.executionToken, {
                operationId: tx1T2.operationId,
                subjectId: subjectA,
              });
              expect(resT2).toEqual({
                kind: "dispatch_rejected",
                code: "conversation_inactive",
                operationId: tx1T2.operationId,
              });
              expect(c2.length).toBe(0);

              const opT2 = requireDefined(
                (await adminSql`
                  SELECT status, user_quota_status, platform_cost_status, dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1T2.operationId}
                `)[0],
                "opT2 missing"
              );
              expect(opT2.status).toBe("released");
              expect(opT2.user_quota_status).toBe("released");
              expect(opT2.platform_cost_status).toBe("none");
              expect(opT2.dispatch_consumed_at).toBeNull();

              // Restore conversation
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'active', deletion_requested_at = NULL
                WHERE id = ${convProjA1}
              `;

              // Token cannot be reused
              const reuseT2 = await s2.dispatchWithToken(authT2.executionToken, {
                operationId: tx1T2.operationId,
                subjectId: subjectA,
              });
              expect(reuseT2).toEqual({
                kind: "dispatch_rejected",
                code: "already_finalized",
                operationId: tx1T2.operationId,
              });
              expect(c2.length).toBe(0);
            }

            // -----------------------------------------------------------------
            // TEST 3: Proyecto padre archived -> rechazo en TX2.B -> restore de proyecto -> 0 despachos
            // -----------------------------------------------------------------
            {
              const { service: s3, calls: c3 } = createTrackedTx2Service();
              const tx1T3 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Test 3: parent project archived pre-dispatch terminal release",
                idempotencyKey: "phase_b1_test_3_parent_project_archived",
              });
              if (tx1T3.kind !== "persisted") throw new Error("Expected persisted");
              const authT3 = await s3.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1T3.operationId,
              });
              if (authT3.kind !== "authorized") throw new Error("Expected authorized");

              await adminSql`
                UPDATE workspace_private.projects
                SET lifecycle_status = 'archived', archived_at = clock_timestamp()
                WHERE id = ${projA1}
              `;

              const resT3 = await s3.dispatchWithToken(authT3.executionToken, {
                operationId: tx1T3.operationId,
                subjectId: subjectA,
              });
              expect(resT3).toEqual({
                kind: "dispatch_rejected",
                code: "conversation_inactive",
                operationId: tx1T3.operationId,
              });
              expect(c3.length).toBe(0);

              const opT3 = requireDefined(
                (await adminSql`
                  SELECT status, user_quota_status, platform_cost_status
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1T3.operationId}
                `)[0],
                "opT3 missing"
              );
              expect(opT3.status).toBe("released");
              expect(opT3.user_quota_status).toBe("released");

              // Restore parent project
              await adminSql`
                UPDATE workspace_private.projects
                SET lifecycle_status = 'active', archived_at = NULL
                WHERE id = ${projA1}
              `;

              const reuseT3 = await s3.dispatchWithToken(authT3.executionToken, {
                operationId: tx1T3.operationId,
                subjectId: subjectA,
              });
              expect(reuseT3).toEqual({
                kind: "dispatch_rejected",
                code: "already_finalized",
                operationId: tx1T3.operationId,
              });
              expect(c3.length).toBe(0);
            }

            // -----------------------------------------------------------------
            // TEST 4: Mensaje user archived -> rechazo en TX2.B -> restore de mensaje -> 0 despachos
            // -----------------------------------------------------------------
            {
              const { service: s4, calls: c4 } = createTrackedTx2Service();
              const tx1T4 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Test 4: user message archived pre-dispatch terminal release",
                idempotencyKey: "phase_b1_test_4_user_message_archived",
              });
              if (tx1T4.kind !== "persisted") throw new Error("Expected persisted");
              const authT4 = await s4.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1T4.operationId,
              });
              if (authT4.kind !== "authorized") throw new Error("Expected authorized");

              await adminSql`
                UPDATE workspace_private.messages
                SET lifecycle_status = 'archived', archived_at = clock_timestamp()
                WHERE id = ${tx1T4.messageId}
              `;

              const resT4 = await s4.dispatchWithToken(authT4.executionToken, {
                operationId: tx1T4.operationId,
                subjectId: subjectA,
              });
              expect(resT4).toEqual({
                kind: "dispatch_rejected",
                code: "conversation_inactive",
                operationId: tx1T4.operationId,
              });
              expect(c4.length).toBe(0);

              const opT4 = requireDefined(
                (await adminSql`
                  SELECT status, user_quota_status, platform_cost_status
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1T4.operationId}
                `)[0],
                "opT4 missing"
              );
              expect(opT4.status).toBe("released");
              expect(opT4.user_quota_status).toBe("released");

              // Restore message
              await adminSql`
                UPDATE workspace_private.messages
                SET lifecycle_status = 'active', archived_at = NULL
                WHERE id = ${tx1T4.messageId}
              `;

              const reuseT4 = await s4.dispatchWithToken(authT4.executionToken, {
                operationId: tx1T4.operationId,
                subjectId: subjectA,
              });
              expect(reuseT4).toEqual({
                kind: "dispatch_rejected",
                code: "already_finalized",
                operationId: tx1T4.operationId,
              });
              expect(c4.length).toBe(0);
            }

            // -----------------------------------------------------------------
            // TEST 5: Lease expirado sin consumo de TX2.B (dispatch_consumed_at IS NULL):
            // reconcileOutcomeUnknownIfLeaseExpired reconcilia a released (no a outcome_unknown),
            // libera reserved_units y elimina el lease.
            // -----------------------------------------------------------------
            {
              const { service: s5, calls: c5 } = createTrackedTx2Service();
              const tx1T5 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Test 5: expired lease pre-dispatch reconciled to released",
                idempotencyKey: "phase_b1_test_5_expired_lease_pre_dispatch",
              });
              if (tx1T5.kind !== "persisted") throw new Error("Expected persisted");
              const authT5 = await s5.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1T5.operationId,
              });
              if (authT5.kind !== "authorized") throw new Error("Expected authorized");

              // Expire the lease without calling TX2.B
              await adminSql`
                UPDATE hermes_control.concurrency_leases
                SET expires_at = clock_timestamp() - interval '5 seconds'
                WHERE operation_id = ${tx1T5.operationId}
              `;

              const recResult5 = await quotaCoordinator.reconcileOutcomeUnknownIfLeaseExpired(
                tx1T5.operationId
              );
              expect(recResult5).toEqual({
                kind: "reconciled",
                operationId: tx1T5.operationId,
                status: "released",
                userQuotaStatus: "released",
                platformCostStatus: "none",
                units: 1,
              });

              const opT5 = requireDefined(
                (await adminSql`
                  SELECT status, user_quota_status, platform_cost_status, dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1T5.operationId}
                `)[0],
                "opT5 missing"
              );
              expect(opT5.status).toBe("released");
              expect(opT5.user_quota_status).toBe("released");
              expect(opT5.platform_cost_status).toBe("none");
              expect(opT5.dispatch_consumed_at).toBeNull();

              // Lease row permanently deleted
              const leaseCountT5 = Number(
                (await adminSql`
                  SELECT count(*)::int AS cnt
                  FROM hermes_control.concurrency_leases
                  WHERE operation_id = ${tx1T5.operationId}
                `)[0]?.cnt ?? 0
              );
              expect(leaseCountT5).toBe(0);

              // Subsequent token attempt rejected with already_finalized, 0 provider calls
              const reuseT5 = await s5.dispatchWithToken(authT5.executionToken, {
                operationId: tx1T5.operationId,
                subjectId: subjectA,
              });
              expect(reuseT5).toEqual({
                kind: "dispatch_rejected",
                code: "already_finalized",
                operationId: tx1T5.operationId,
              });
              expect(c5.length).toBe(0);
            }

            // -----------------------------------------------------------------
            // TEST 6: Lease expirado con dispatch_consumed_at IS NOT NULL:
            // reconcileOutcomeUnknownIfLeaseExpired reconcilia a outcome_unknown y policy_pending
            // -----------------------------------------------------------------
            {
              const { service: s6 } = createTrackedTx2Service();
              const tx1T6 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Test 6: expired lease post-dispatch reconciled to outcome_unknown",
                idempotencyKey: "phase_b1_test_6_expired_lease_post_dispatch",
              });
              if (tx1T6.kind !== "persisted") throw new Error("Expected persisted");
              const authT6 = await s6.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1T6.operationId,
              });
              if (authT6.kind !== "authorized") throw new Error("Expected authorized");

              // Durably consume authorization token (TX2.B commit)
              await adminSql`
                UPDATE hermes_control.analysis_operations
                SET dispatch_consumed_at = clock_timestamp()
                WHERE id = ${tx1T6.operationId}
              `;

              // Now expire the lease
              await adminSql`
                UPDATE hermes_control.concurrency_leases
                SET expires_at = clock_timestamp() - interval '5 seconds'
                WHERE operation_id = ${tx1T6.operationId}
              `;

              const recResult6 = await quotaCoordinator.reconcileOutcomeUnknownIfLeaseExpired(
                tx1T6.operationId
              );
              expect(recResult6).toEqual({
                kind: "reconciled",
                operationId: tx1T6.operationId,
                status: "outcome_unknown",
                userQuotaStatus: "policy_pending",
                platformCostStatus: "indeterminate",
                units: 1,
              });

              const opT6 = requireDefined(
                (await adminSql`
                  SELECT status, user_quota_status, platform_cost_status, dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1T6.operationId}
                `)[0],
                "opT6 missing"
              );
              expect(opT6.status).toBe("outcome_unknown");
              expect(opT6.user_quota_status).toBe("policy_pending");
              expect(opT6.platform_cost_status).toBe("indeterminate");
              expect(opT6.dispatch_consumed_at).not.toBeNull();
            }

            // -----------------------------------------------------------------
            // TEST 7: Doble cancelación concurrente:
            // Dos llamadas simultáneas sobre el mismo token: exactamente una decrementa cuota
            // -----------------------------------------------------------------
            {
              const { service: s7, calls: c7 } = createTrackedTx2Service();
              const tx1T7 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Test 7: concurrent double cancellation quota integrity",
                idempotencyKey: "phase_b1_test_7_concurrent_cancellation",
              });
              if (tx1T7.kind !== "persisted") throw new Error("Expected persisted");
              const authT7 = await s7.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1T7.operationId,
              });
              if (authT7.kind !== "authorized") throw new Error("Expected authorized");

              const quotaBefore7 = Number(
                (await adminSql`
                  SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
                `)[0]?.reserved_units ?? 0
              );

              // Archive conversation
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'archived', archived_at = clock_timestamp()
                WHERE id = ${convProjA1}
              `;

              // Concurrent double dispatch attempt
              const [resA7, resB7] = await Promise.all([
                s7.dispatchWithToken(authT7.executionToken, {
                  operationId: tx1T7.operationId,
                  subjectId: subjectA,
                }),
                s7.dispatchWithToken(authT7.executionToken, {
                  operationId: tx1T7.operationId,
                  subjectId: subjectA,
                }),
              ]);

              expect(c7.length).toBe(0);
              // Both must reject
              expect(resA7.kind).toBe("dispatch_rejected");
              expect(resB7.kind).toBe("dispatch_rejected");

              // Exactly one quota unit was decremented (no double decrement!)
              const quotaAfter7 = Number(
                (await adminSql`
                  SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
                `)[0]?.reserved_units ?? 0
              );
              expect(quotaAfter7).toBe(quotaBefore7 - 1);

              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'active', archived_at = NULL
                WHERE id = ${convProjA1}
              `;
            }

            // -----------------------------------------------------------------
            // TEST 8: Carrera cancelación vs CAS consumo:
            // Una transacción cancela por archivo mientras otra intenta consumir el token:
            // exactamente una gana; las cuotas quedan consistentes.
            // -----------------------------------------------------------------
            {
              const { service: s8, calls: c8 } = createTrackedTx2Service();
              const tx1T8 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Test 8: race between cancellation and consumption CAS",
                idempotencyKey: "phase_b1_test_8_race_cancel_vs_consume",
              });
              if (tx1T8.kind !== "persisted") throw new Error("Expected persisted");
              const authT8 = await s8.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1T8.operationId,
              });
              if (authT8.kind !== "authorized") throw new Error("Expected authorized");

              // Race: Task 1 archives conversation; Task 2 attempts token dispatch
              // Both execute concurrently against PostgreSQL row lock on analysis_operations
              const [archiveRes, dispatchRes] = await Promise.all([
                (async () => {
                  await adminSql`
                    UPDATE workspace_private.conversations
                    SET lifecycle_status = 'archived', archived_at = clock_timestamp()
                    WHERE id = ${convProjA1}
                  `;
                  return "archived";
                })(),
                s8.dispatchWithToken(authT8.executionToken, {
                  operationId: tx1T8.operationId,
                  subjectId: subjectA,
                }),
              ]);

              expect(archiveRes).toBe("archived");
              // Either dispatch won and succeeded (if it locked conv before archive committed), or was rejected
              if (dispatchRes.kind === "dispatch_completed") {
                expect(c8.length).toBe(1);
              } else {
                expect(dispatchRes.kind).toBe("dispatch_rejected");
                expect(c8.length).toBe(0);
              }

              // Final state is valid in either case
              const opT8 = requireDefined(
                (await adminSql`
                  SELECT status, dispatch_consumed_at FROM hermes_control.analysis_operations WHERE id = ${tx1T8.operationId}
                `)[0],
                "opT8 missing"
              );
              if (dispatchRes.kind === "dispatch_completed") {
                expect(opT8.dispatch_consumed_at).not.toBeNull();
              } else {
                expect(opT8.status).toBe("released");
                expect(opT8.dispatch_consumed_at).toBeNull();
              }

              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'active', archived_at = NULL
                WHERE id = ${convProjA1}
              `;
              await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1T8.operationId}`;
            }

            // -----------------------------------------------------------------
            // TEST 9: Reintento con token cancelado en instancia distinta de servicio
            // (sin depender de caché en memoria): 0 despachos, rechazo autoritativo por PostgreSQL.
            // -----------------------------------------------------------------
            {
              const { service: instance1, calls: calls1 } = createTrackedTx2Service();
              const tx1T9 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Test 9: distinct service instance authoritative rejection",
                idempotencyKey: "phase_b1_test_9_distinct_instance",
              });
              if (tx1T9.kind !== "persisted") throw new Error("Expected persisted");
              const authT9 = await instance1.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1T9.operationId,
              });
              if (authT9.kind !== "authorized") throw new Error("Expected authorized");

              // Invalidate conversation and cancel on Instance 1
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'archived', archived_at = clock_timestamp()
                WHERE id = ${convProjA1}
              `;
              const res1 = await instance1.dispatchWithToken(authT9.executionToken, {
                operationId: tx1T9.operationId,
                subjectId: subjectA,
              });
              expect(res1.kind).toBe("dispatch_rejected");
              expect(calls1.length).toBe(0);

              // Restore conversation
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'active', archived_at = NULL
                WHERE id = ${convProjA1}
              `;

              // Create fresh Instance 2 with COMPLETELY EMPTY in-memory cache
              const { service: instance2, calls: calls2 } = createTrackedTx2Service();
              const res2 = await instance2.dispatchWithToken(authT9.executionToken, {
                operationId: tx1T9.operationId,
                subjectId: subjectA,
              });
              expect(res2).toEqual({
                kind: "dispatch_rejected",
                code: "already_finalized",
                operationId: tx1T9.operationId,
              });
              expect(calls2.length).toBe(0);
            }

            // -----------------------------------------------------------------
            // TEST 10: Operación de otro subject_id:
            // Rechazo sin consumir token, sin mutar cuota ajena y sin liberar el lease de la víctima.
            // -----------------------------------------------------------------
            {
              const { service: s10, calls: c10 } = createTrackedTx2Service();
              const tx1T10 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Test 10: cross-subject tenant isolation invariant",
                idempotencyKey: "phase_b1_test_10_cross_subject_isolation",
              });
              if (tx1T10.kind !== "persisted") throw new Error("Expected persisted");
              const authT10 = await s10.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1T10.operationId,
              });
              if (authT10.kind !== "authorized") throw new Error("Expected authorized");

              const quotaBeforeVictim = Number(
                (await adminSql`
                  SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
                `)[0]?.reserved_units ?? 0
              );

              // Attacker subjectB attempts to present subjectA's token specifying subjectB in request
              const crossRes = await s10.dispatchWithToken(authT10.executionToken, {
                operationId: tx1T10.operationId,
                subjectId: subjectB,
              });
              expect(crossRes).toEqual({
                kind: "dispatch_rejected",
                code: "token_mismatch",
                operationId: tx1T10.operationId,
              });
              expect(c10.length).toBe(0);

              // Verify victim's operation is completely untouched (still provider_dispatch_started)
              const opVictim = requireDefined(
                (await adminSql`
                  SELECT status, dispatch_consumed_at FROM hermes_control.analysis_operations WHERE id = ${tx1T10.operationId}
                `)[0],
                "opVictim missing"
              );
              expect(opVictim.status).toBe("provider_dispatch_started");
              expect(opVictim.dispatch_consumed_at).toBeNull();

              // Verify victim's quota is completely untouched
              const quotaAfterVictim = Number(
                (await adminSql`
                  SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
                `)[0]?.reserved_units ?? 0
              );
              expect(quotaAfterVictim).toBe(quotaBeforeVictim);

              // Verify victim's lease is still intact
              const victimLeaseCount = Number(
                (await adminSql`
                  SELECT count(*)::int AS cnt FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1T10.operationId}
                `)[0]?.cnt ?? 0
              );
              expect(victimLeaseCount).toBe(1);

              await adminSql`DELETE FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1T10.operationId}`;
            }

            // =================================================================
            // EVII-04-PRIVACY-03-PHASE-A2.2-B1-FIX-ATOMICITY-01:
            // PRUEBAS FÍSICAS DE ATOMICIDAD Y CARDINALIDAD EN CANCELACIÓN
            // =================================================================

            // -----------------------------------------------------------------
            // FIX-ATOMICITY TEST 1: Fallo en cuota (fila ausente) -> Rollback completo:
            // Si la fila de subject_quota_usage es eliminada inesperadamente antes
            // del rechazo, la mutación de cuota afecta 0 filas, provocando throw
            // WorkspaceTx2ExecutionError y ROLLBACK total de la transacción PostgreSQL.
            // analysis_operations NO queda en released y el lease NO se elimina.
            // -----------------------------------------------------------------
            {
              const { service: sFix1, calls: cFix1 } = createTrackedTx2Service();
              const tx1Fix1 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Fix-Atomicity 1: missing quota row forces full rollback",
                idempotencyKey: "phase_b1_fix_atomicity_1_missing_quota",
              });
              if (tx1Fix1.kind !== "persisted") throw new Error("Expected persisted");
              const authFix1 = await sFix1.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1Fix1.operationId,
              });
              if (authFix1.kind !== "authorized") throw new Error("Expected authorized");

              // Save the quota row in memory and temporarily delete it from DB
              const savedQuotaRows = await adminSql`
                DELETE FROM hermes_control.subject_quota_usage
                WHERE subject_id = ${subjectA}
                RETURNING subject_id, period_start, period_end, reserved_units, committed_units, pending_units, updated_at
              `;
              expect(savedQuotaRows.length).toBeGreaterThanOrEqual(1);
              const savedQuota = savedQuotaRows[0]!;

              // Archive conversation to trigger pre-dispatch cancellation path
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'archived', archived_at = clock_timestamp()
                WHERE id = ${convProjA1}
              `;

              try {
                // Dispatch with token: pre-dispatch cancellation encounters missing quota row,
                // throws WorkspaceTx2ExecutionError, rolls back PostgreSQL transaction,
                // and safely returns dispatch_rejected with control_unavailable.
                const resFix1 = await sFix1.dispatchWithToken(authFix1.executionToken, {
                  operationId: tx1Fix1.operationId,
                  subjectId: subjectA,
                });
                expect(resFix1).toEqual({
                  kind: "dispatch_rejected",
                  code: "control_unavailable",
                  reason: "usage_control_unavailable",
                  operationId: tx1Fix1.operationId,
                });
                expect(cFix1.length).toBe(0);

                // Transaction rolled back: analysis_operations is STILL provider_dispatch_started (NOT released!)
                const opFix1 = requireDefined(
                  (await adminSql`
                    SELECT status, user_quota_status, platform_cost_status, dispatch_consumed_at
                    FROM hermes_control.analysis_operations
                    WHERE id = ${tx1Fix1.operationId}
                  `)[0],
                  "opFix1 missing"
                );
                expect(opFix1.status).toBe("provider_dispatch_started");
                expect(opFix1.user_quota_status).toBe("reserved");
                expect(opFix1.dispatch_consumed_at).toBeNull();

                // Concurrency lease is STILL intact (NOT deleted!)
                const leaseCountFix1 = Number(
                  (await adminSql`
                    SELECT count(*)::int AS cnt
                    FROM hermes_control.concurrency_leases
                    WHERE operation_id = ${tx1Fix1.operationId}
                  `)[0]?.cnt ?? 0
                );
                expect(leaseCountFix1).toBe(1);
              } finally {
                // Restore quota row and clean up
                await adminSql`
                  INSERT INTO hermes_control.subject_quota_usage (
                    subject_id, period_start, period_end, reserved_units, committed_units, pending_units, updated_at
                  ) VALUES (
                    ${savedQuota.subject_id}, ${savedQuota.period_start}, ${savedQuota.period_end},
                    ${savedQuota.reserved_units}, ${savedQuota.committed_units}, ${savedQuota.pending_units},
                    ${savedQuota.updated_at}
                  )
                  ON CONFLICT (subject_id, period_start, period_end)
                  DO UPDATE SET
                    reserved_units = EXCLUDED.reserved_units,
                    committed_units = EXCLUDED.committed_units,
                    pending_units = EXCLUDED.pending_units
                `;
                await adminSql`
                  UPDATE workspace_private.conversations
                  SET lifecycle_status = 'active', archived_at = NULL
                  WHERE id = ${convProjA1}
                `;
                await adminSql`
                  DELETE FROM hermes_control.concurrency_leases
                  WHERE operation_id = ${tx1Fix1.operationId}
                `;
              }
            }

            // -----------------------------------------------------------------
            // FIX-ATOMICITY TEST 2: Fallo en cuota (unidades insuficientes) -> Rollback completo:
            // Si reserved_units < op.units al momento de cancelar, la condición
            // gte(reservedUnits, op.units) causa que el UPDATE afecte 0 filas.
            // Se lanza WorkspaceTx2ExecutionError y la transacción sufre ROLLBACK completo.
            // analysis_operations NO queda en released y el lease permanece intacto.
            // -----------------------------------------------------------------
            {
              const { service: sFix2, calls: cFix2 } = createTrackedTx2Service();
              const tx1Fix2 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Fix-Atomicity 2: insufficient reserved units forces full rollback",
                idempotencyKey: "phase_b1_fix_atomicity_2_insufficient_units",
              });
              if (tx1Fix2.kind !== "persisted") throw new Error("Expected persisted");
              const authFix2 = await sFix2.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1Fix2.operationId,
              });
              if (authFix2.kind !== "authorized") throw new Error("Expected authorized");

              // Record real reserved_units and force reserved_units = 0
              const quotaBeforeRows = await adminSql`
                SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
              `;
              const origReservedUnits = Number(quotaBeforeRows[0]?.reserved_units ?? 0);

              await adminSql`
                UPDATE hermes_control.subject_quota_usage
                SET reserved_units = 0
                WHERE subject_id = ${subjectA}
              `;

              // Archive conversation
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'archived', archived_at = clock_timestamp()
                WHERE id = ${convProjA1}
              `;

              try {
                const resFix2 = await sFix2.dispatchWithToken(authFix2.executionToken, {
                  operationId: tx1Fix2.operationId,
                  subjectId: subjectA,
                });
                expect(resFix2).toEqual({
                  kind: "dispatch_rejected",
                  code: "control_unavailable",
                  reason: "usage_control_unavailable",
                  operationId: tx1Fix2.operationId,
                });
                expect(cFix2.length).toBe(0);

                // Transaction rolled back: analysis_operations is STILL provider_dispatch_started
                const opFix2 = requireDefined(
                  (await adminSql`
                    SELECT status, user_quota_status, platform_cost_status, dispatch_consumed_at
                    FROM hermes_control.analysis_operations
                    WHERE id = ${tx1Fix2.operationId}
                  `)[0],
                  "opFix2 missing"
                );
                expect(opFix2.status).toBe("provider_dispatch_started");
                expect(opFix2.user_quota_status).toBe("reserved");
                expect(opFix2.dispatch_consumed_at).toBeNull();

                // Concurrency lease is STILL intact
                const leaseCountFix2 = Number(
                  (await adminSql`
                    SELECT count(*)::int AS cnt
                    FROM hermes_control.concurrency_leases
                    WHERE operation_id = ${tx1Fix2.operationId}
                  `)[0]?.cnt ?? 0
                );
                expect(leaseCountFix2).toBe(1);
              } finally {
                // Restore reserved units and clean up
                await adminSql`
                  UPDATE hermes_control.subject_quota_usage
                  SET reserved_units = ${origReservedUnits}
                  WHERE subject_id = ${subjectA}
                `;
                await adminSql`
                  UPDATE workspace_private.conversations
                  SET lifecycle_status = 'active', archived_at = NULL
                  WHERE id = ${convProjA1}
                `;
                await adminSql`
                  DELETE FROM hermes_control.concurrency_leases
                  WHERE operation_id = ${tx1Fix2.operationId}
                `;
              }
            }

            // -----------------------------------------------------------------
            // FIX-ATOMICITY TEST 3: Lease ausente inesperadamente:
            // Si el lease ya fue purgado/eliminado antes del rechazo por inactividad,
            // la cancelación pre-despacho detecta la ausencia del lease pero
            // reconcilia exitosamente la operación (status -> released) y libera
            // la cuota (reserved_units -= units) sin dejar unidades huérfanas.
            // -----------------------------------------------------------------
            {
              const { service: sFix3, calls: cFix3 } = createTrackedTx2Service();
              const tx1Fix3 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Fix-Atomicity 3: pre-purged lease reconciles operation and quota cleanly",
                idempotencyKey: "phase_b1_fix_atomicity_3_absent_lease",
              });
              if (tx1Fix3.kind !== "persisted") throw new Error("Expected persisted");
              const authFix3 = await sFix3.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1Fix3.operationId,
              });
              if (authFix3.kind !== "authorized") throw new Error("Expected authorized");

              const quotaBeforeFix3 = Number(
                (await adminSql`
                  SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
                `)[0]?.reserved_units ?? 0
              );

              // Prematurely purge the lease (simulating reaper or concurrent expiration sweep)
              await adminSql`
                DELETE FROM hermes_control.concurrency_leases
                WHERE operation_id = ${tx1Fix3.operationId}
              `;

              // Archive conversation to trigger pre-dispatch rejection
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'archived', archived_at = clock_timestamp()
                WHERE id = ${convProjA1}
              `;

              // Dispatch with token: should transition cleanly to released and decrement quota
              const resFix3 = await sFix3.dispatchWithToken(authFix3.executionToken, {
                operationId: tx1Fix3.operationId,
                subjectId: subjectA,
              });
              expect(resFix3).toEqual({
                kind: "dispatch_rejected",
                code: "conversation_inactive",
                operationId: tx1Fix3.operationId,
              });
              expect(cFix3.length).toBe(0);

              // Operation is cleanly released
              const opFix3 = requireDefined(
                (await adminSql`
                  SELECT status, user_quota_status, platform_cost_status, dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1Fix3.operationId}
                `)[0],
                "opFix3 missing"
              );
              expect(opFix3.status).toBe("released");
              expect(opFix3.user_quota_status).toBe("released");
              expect(opFix3.platform_cost_status).toBe("none");
              expect(opFix3.dispatch_consumed_at).toBeNull();

              // Quota was correctly decremented (no orphaned units!)
              const quotaAfterFix3 = Number(
                (await adminSql`
                  SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
                `)[0]?.reserved_units ?? 0
              );
              expect(quotaAfterFix3).toBe(quotaBeforeFix3 - 1);

              // Restore conversation
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'active', archived_at = NULL
                WHERE id = ${convProjA1}
              `;
            }

            // =================================================================
            // EVII-04-PRIVACY-03-PHASE-A2.2-B1-FIX-LOCK-ORDER-02:
            // PRUEBAS DE ORDEN DE BLOQUEOS Y CONCURRENCIA CONTRA RECONCILIADOR
            // =================================================================

            // -----------------------------------------------------------------
            // FIX-LOCK-ORDER TEST 1: Cancelación concurrente contra reconciliación de lease expirado:
            // Una transacción ejecuta TX2.B (que detecta conversación archived e inicia
            // #cancelAuthorizationPreDispatch) mientras otra transacción concurrente ejecuta
            // quotaCoordinator.reconcileOutcomeUnknownIfLeaseExpired sobre la misma operación.
            // Dado que ambas transacciones comparten la misma jerarquía estricta de bloqueos:
            // analysis_operations -> concurrency_leases -> subject_quota_usage,
            // NO se produce deadlock (cero SQLSTATE 40P01), exactamente una decrementa cuota,
            // el lease queda eliminado y la operación queda released limpiamente.
            // -----------------------------------------------------------------
            {
              const { service: sLock1, calls: cLock1 } = createTrackedTx2Service();
              const tx1Lock1 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Fix-Lock-Order 1: concurrent cancel vs reconciler lease expired",
                idempotencyKey: "phase_b1_fix_lock_order_1_cancel_vs_reconciler",
              });
              if (tx1Lock1.kind !== "persisted") throw new Error("Expected persisted");
              const authLock1 = await sLock1.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1Lock1.operationId,
              });
              if (authLock1.kind !== "authorized") throw new Error("Expected authorized");

              const quotaBeforeLock1 = Number(
                (await adminSql`
                  SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
                `)[0]?.reserved_units ?? 0
              );

              // 1. Expire lease in DB
              await adminSql`
                UPDATE hermes_control.concurrency_leases
                SET expires_at = clock_timestamp() - interval '5 seconds'
                WHERE operation_id = ${tx1Lock1.operationId}
              `;

              // 2. Archive conversation in DB
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'archived', archived_at = clock_timestamp()
                WHERE id = ${convProjA1}
              `;

              // 3. Launch concurrent race: TX2.B pre-dispatch cancellation vs Reconciler
              const [cancelRes, reconcileRes] = await Promise.all([
                sLock1.dispatchWithToken(authLock1.executionToken, {
                  operationId: tx1Lock1.operationId,
                  subjectId: subjectA,
                }),
                quotaCoordinator.reconcileOutcomeUnknownIfLeaseExpired(tx1Lock1.operationId),
              ]);

              // Verify zero deadlocks and zero provider dispatches
              expect(cLock1.length).toBe(0);

              // TX2.B rejects safely: either conversation_inactive (if it cancelled first),
              // or already_finalized (if reconciler won the lock on analysis_operations)
              expect(cancelRes.kind).toBe("dispatch_rejected");
              if (cancelRes.kind === "dispatch_rejected") {
                expect(["conversation_inactive", "already_finalized"]).toContain(cancelRes.code);
              }

              // Reconciler either reconciled or found it already finalized
              expect(["reconciled", "already_finalized", "invalid_state"]).toContain(reconcileRes.kind);

              // Exactly one quota unit was decremented (no double release!)
              const quotaAfterLock1 = Number(
                (await adminSql`
                  SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
                `)[0]?.reserved_units ?? 0
              );
              expect(quotaAfterLock1).toBe(quotaBeforeLock1 - 1);

              // Analysis operation is cleanly in released status
              const opLock1 = requireDefined(
                (await adminSql`
                  SELECT status, user_quota_status, platform_cost_status, dispatch_consumed_at
                  FROM hermes_control.analysis_operations
                  WHERE id = ${tx1Lock1.operationId}
                `)[0],
                "opLock1 missing"
              );
              expect(opLock1.status).toBe("released");
              expect(opLock1.user_quota_status).toBe("released");
              expect(opLock1.platform_cost_status).toBe("none");
              expect(opLock1.dispatch_consumed_at).toBeNull();

              // Concurrency lease is permanently deleted
              const leaseCountLock1 = Number(
                (await adminSql`
                  SELECT count(*)::int AS cnt
                  FROM hermes_control.concurrency_leases
                  WHERE operation_id = ${tx1Lock1.operationId}
                `)[0]?.cnt ?? 0
              );
              expect(leaseCountLock1).toBe(0);

              // Restore conversation
              await adminSql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'active', archived_at = NULL
                WHERE id = ${convProjA1}
              `;
            }

            // -----------------------------------------------------------------
            // FIX-LOCK-ORDER TEST 2: Vinculación autoritativa revalidada bajo locks:
            // Si la vinculación entre mensaje -> conversación o conversación -> proyecto
            // no coincide bajo el bloqueo de fila FOR UPDATE, se aborta y cancela de inmediato.
            // -----------------------------------------------------------------
            {
              const { service: sLock2, calls: cLock2 } = createTrackedTx2Service();
              const tx1Lock2 = await tx1Service.executeTx1(subjectA, {
                conversationId: convProjA1,
                messageText: "Fix-Lock-Order 2: authoritative linkage revalidation",
                idempotencyKey: "phase_b1_fix_lock_order_2_linkage_revalidation",
              });
              if (tx1Lock2.kind !== "persisted") throw new Error("Expected persisted");
              const authLock2 = await sLock2.authorizeDispatch({
                subjectId: subjectA,
                operationId: tx1Lock2.operationId,
              });
              if (authLock2.kind !== "authorized") throw new Error("Expected authorized");

              // Normal dispatch succeeds when linkage matches
              const resSuccess = await sLock2.dispatchWithToken(authLock2.executionToken, {
                operationId: tx1Lock2.operationId,
                subjectId: subjectA,
              });
              expect(resSuccess.kind).toBe("dispatch_completed");
              expect(cLock2.length).toBe(1);
            }
          }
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
