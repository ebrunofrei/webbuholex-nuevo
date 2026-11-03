import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { z } from "zod";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import {
  analysisOperations,
} from "@/database/schema/hermes-control";
import {
  workspaceMessages,
} from "@/database/schema/workspace-private";
import {
  withWorkspaceCoordinatorRole,
} from "@/database/roles";
import {
  CROSS_SCHEMA_COORDINATOR_STATUS,
  PostgresWorkspaceCrossSchemaCoordinator,
  executeCrossSchemaAtomicBinding,
} from "@/lib/workspace/workspace-cross-schema-coordinator";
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

const MAX_POSTGRES_ERROR_CAUSE_DEPTH = 5 as const;

function getPostgresErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (
    let depth = 0;
    depth <= MAX_POSTGRES_ERROR_CAUSE_DEPTH &&
    typeof current === "object" &&
    current !== null;
    depth += 1
  ) {
    if (
      "code" in current &&
      typeof current.code === "string" &&
      current.code.length > 0
    ) {
      return current.code;
    }
    if ("cause" in current) {
      current = current.cause;
    } else if ("causeError" in current) {
      current = current.causeError;
    } else {
      break;
    }
  }
  return undefined;
}

const WORKSPACE_COORDINATOR_MIGRATION_CHAIN_FILES = [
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
  "DATABASE_JURISPRUDENCE_INTERNAL_URL",
  "DATABASE_JURISPRUDENCE_OUTBOX_URL",
  "DATABASE_JURISPRUDENCE_INTERNAL_WRITE_URL",
  "DATABASE_JURISPRUDENCE_AUTHORIZATION_URL",
  "DATABASE_JURISPRUDENCE_INTERPRETATION_READ_URL",
] as const;

function isManagedWorkspaceRole(value: string): value is WorkspaceTestRoleName {
  return (
    value === "workspace_coordinator_runtime" ||
    value === "workspace_coordinator_login" ||
    value === "workspace_private_runtime" ||
    value === "workspace_private_login" ||
    value === "hermes_control_runtime" ||
    value === "hermes_control_login" ||
    value === "operator_authorization_runtime" ||
    value === "complaints_authorization_runtime" ||
    value === "complaints_authorization_login"
  );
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

interface WorkspaceRoleMembershipEdge {
  readonly grantedRole: string;
  readonly memberRole: string;
}

interface WorkspaceCrossDatabaseDependency {
  readonly roleName: string;
  readonly databaseName: string;
}

interface WorkspaceCatalogSnapshot {
  readonly existingSchemas: readonly string[];
  readonly existingManagedRoles: readonly string[];
  readonly membershipEdges: readonly WorkspaceRoleMembershipEdge[];
  readonly crossDatabaseDependencies: readonly WorkspaceCrossDatabaseDependency[];
}

async function inspectCatalogSnapshot(
  sql: postgres.ReservedSql
): Promise<WorkspaceCatalogSnapshot> {
  const schemaRows = await sql`
    SELECT nspname
    FROM pg_namespace
    WHERE nspname IN ('authorization', 'hermes_control', 'workspace_private')
  `;

  const roleRows = await sql`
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

  const edgeRows = await sql`
    SELECT r.rolname AS granted_role, m.rolname AS member_role
    FROM pg_auth_members am
    JOIN pg_roles r ON r.oid = am.roleid
    JOIN pg_roles m ON m.oid = am.member
    WHERE r.rolname IN (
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

  const crossDbRows = await sql`
    SELECT r.rolname AS role_name, d.datname AS database_name
    FROM pg_shdepend s
    JOIN pg_roles r ON r.oid = s.objid
    JOIN pg_database d ON d.oid = s.dbid
    WHERE s.classid = 'pg_authid'::regclass
      AND r.rolname IN (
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
      AND d.datname <> current_database()
  `;

  return {
    existingSchemas: schemaRows.map((r) => requireStringField(r, "nspname")),
    existingManagedRoles: roleRows.map((r) => requireStringField(r, "rolname")),
    membershipEdges: edgeRows.map((r) => ({
      grantedRole: requireStringField(r, "granted_role"),
      memberRole: requireStringField(r, "member_role"),
    })),
    crossDatabaseDependencies: crossDbRows.map((r) => ({
      roleName: requireStringField(r, "role_name"),
      databaseName: requireStringField(r, "database_name"),
    })),
  };
}

function assertPristineWorkspaceCatalogSnapshot(
  snapshot: WorkspaceCatalogSnapshot
): void {
  if (snapshot.existingSchemas.length > 0) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Pristine catalog assertion failed: found pre-existing schemas: ${snapshot.existingSchemas.join(", ")}`
    );
  }
  if (snapshot.existingManagedRoles.length > 0) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Pristine catalog assertion failed: found pre-existing roles: ${snapshot.existingManagedRoles.join(", ")}`
    );
  }
}

function assertSafeControlledRoleCleanup(input: {
  readonly externalMembershipEdges: readonly WorkspaceRoleMembershipEdge[];
  readonly crossDatabaseDependencies: readonly WorkspaceCrossDatabaseDependency[];
}): void {
  if (input.externalMembershipEdges.length > 0) {
    const serialized = input.externalMembershipEdges
      .map((e) => `${e.grantedRole}->${e.memberRole}`)
      .join(", ");
    throw new JurisprudenceMigrationTestHarnessError(
      `Refusing destructive cleanup: uncontrolled role memberships detected: ${serialized}`
    );
  }
  if (input.crossDatabaseDependencies.length > 0) {
    const serialized = input.crossDatabaseDependencies
      .map((d) => `${d.roleName}@${d.databaseName}`)
      .join(", ");
    throw new JurisprudenceMigrationTestHarnessError(
      `Refusing destructive cleanup: cross-database role dependencies detected: ${serialized}`
    );
  }
}

interface WorkspaceControlledResourceTracker {
  readonly schemasCreatedByThisRun: Set<string>;
  readonly rolesCreatedByThisRun: Set<WorkspaceTestRoleName>;
  readonly runnerGrantedRoles: Set<WorkspaceTestRoleName>;
}

async function verifyTestIdentities(
  adminSql: postgres.ReservedSql,
  runnerSql: postgres.Sql,
  runnerRoleName: string
): Promise<void> {
  const adminRows = await adminSql`SELECT current_user, usesuper FROM pg_user WHERE usename = current_user`;
  if (adminRows.length === 0) {
    throw new JurisprudenceMigrationTestHarnessError("Admin identity could not be verified");
  }
  const adminRow = requireDefined(adminRows[0], "Admin row missing");
  if (adminRow.usesuper !== true) {
    throw new JurisprudenceMigrationTestHarnessError("Admin user must be a superuser on disposable test cluster");
  }

  const runnerRows = await runnerSql`SELECT current_user, usesuper FROM pg_user WHERE usename = current_user`;
  if (runnerRows.length === 0) {
    throw new JurisprudenceMigrationTestHarnessError("Runner identity could not be verified");
  }
  const runnerRow = requireDefined(runnerRows[0], "Runner row missing");
  if (runnerRow.usesuper === true) {
    throw new JurisprudenceMigrationTestHarnessError("Runner user must NEVER be a superuser");
  }
  const verifiedRunnerName = requireStringField(runnerRow, "current_user");
  if (verifiedRunnerName !== runnerRoleName) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Runner name mismatch: expected ${runnerRoleName}, got ${verifiedRunnerName}`
    );
  }
}

async function rollbackWorkspaceResources(
  adminSql: postgres.ReservedSql,
  runnerRoleName: string,
  tracker: WorkspaceControlledResourceTracker
): Promise<void> {
  for (const role of tracker.runnerGrantedRoles) {
    await adminSql.unsafe(`REVOKE ${role} FROM ${runnerRoleName}`);
  }

  for (const schemaName of ["workspace_private", "hermes_control", "authorization"]) {
    if (tracker.schemasCreatedByThisRun.has(schemaName)) {
      await adminSql.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    }
  }

  const roleEdges = await adminSql`
    SELECT r.rolname AS granted_role, m.rolname AS member_role
    FROM pg_auth_members am
    JOIN pg_roles r ON r.oid = am.roleid
    JOIN pg_roles m ON m.oid = am.member
    WHERE r.rolname IN (
      'workspace_coordinator_runtime', 'workspace_coordinator_login',
      'workspace_private_runtime', 'workspace_private_login',
      'hermes_control_runtime', 'hermes_control_login',
      'operator_authorization_runtime', 'complaints_authorization_runtime',
      'complaints_authorization_login'
    )
    AND m.rolname <> ${runnerRoleName}
    AND m.rolname NOT IN (
      'workspace_coordinator_runtime', 'workspace_coordinator_login',
      'workspace_private_runtime', 'workspace_private_login',
      'hermes_control_runtime', 'hermes_control_login',
      'operator_authorization_runtime', 'complaints_authorization_runtime',
      'complaints_authorization_login'
    )
  `;

  const crossDbDeps = await adminSql`
    SELECT r.rolname AS role_name, d.datname AS database_name
    FROM pg_shdepend s
    JOIN pg_roles r ON r.oid = s.objid
    JOIN pg_database d ON d.oid = s.dbid
    WHERE s.classid = 'pg_authid'::regclass
      AND r.rolname IN (
        'workspace_coordinator_runtime', 'workspace_coordinator_login',
        'workspace_private_runtime', 'workspace_private_login',
        'hermes_control_runtime', 'hermes_control_login',
        'operator_authorization_runtime', 'complaints_authorization_runtime',
        'complaints_authorization_login'
      )
      AND d.datname <> current_database()
  `;

  assertSafeControlledRoleCleanup({
    externalMembershipEdges: roleEdges.map((e) => ({
      grantedRole: requireStringField(e, "granted_role"),
      memberRole: requireStringField(e, "member_role"),
    })),
    crossDatabaseDependencies: crossDbDeps.map((d) => ({
      roleName: requireStringField(d, "role_name"),
      databaseName: requireStringField(d, "database_name"),
    })),
  });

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
      await adminSql.unsafe(`DROP OWNED BY ${roleName}`);
      await adminSql.unsafe(`DROP ROLE IF EXISTS ${roleName}`);
    }
  }
}

async function withAppliedWorkspaceCoordinatorMigrations<T>(
  env: NodeJS.ProcessEnv,
  migrationsDir: string,
  fn: (
    adminSql: postgres.ReservedSql,
    runnerSql: postgres.Sql
  ) => Promise<T>
): Promise<T> {
  const validated = validateWorkspaceTestEnvironment(env);

  const adminPool = postgres(validated.adminUrl.toString(), {
    max: 1,
    onnotice: () => {},
  });
  const runnerSql = postgres(validated.runnerUrl.toString(), {
    max: 1,
    onnotice: () => {},
  });

  let adminReserved: postgres.ReservedSql | undefined;
  const acquiredLocks: string[] = [];
  const tracker: WorkspaceControlledResourceTracker = {
    schemasCreatedByThisRun: new Set<string>(),
    rolesCreatedByThisRun: new Set<WorkspaceTestRoleName>(),
    runnerGrantedRoles: new Set<WorkspaceTestRoleName>(),
  };

  try {
    adminReserved = await adminPool.reserve();

    await verifyTestIdentities(
      adminReserved,
      runnerSql,
      validated.runnerRoleName
    );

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

    for (const fileName of WORKSPACE_COORDINATOR_MIGRATION_CHAIN_FILES) {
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
            // Best effort lock release during cleanup
          }
        }
        adminReserved.release();
      }
    }
    await adminPool.end({ timeout: 5 });
    await runnerSql.end({ timeout: 5 });
  }
}

describe("EVII-01B.3A: Workspace Cross-Schema Transaction Coordinator", () => {
  const migrationsDir = join(process.cwd(), "database", "migrations");
  const migration48Path = join(
    migrationsDir,
    "0048_workspace_cross_schema_coordinator.sql"
  );
  const migration48Sql = readFileSync(migration48Path, "utf8");

  // ============================================================
  // 1. Static Contract & Migration Metadata Assertions
  // ============================================================
  describe("1. Static Contract & Migration Integrity", () => {
    it("verifies migration 0048 file exists and has valid DDL", () => {
      expect(migration48Sql.length).toBeGreaterThan(0);
      expect(migration48Sql).toContain("workspace_coordinator_runtime");
      expect(migration48Sql).toContain("workspace_coordinator_login");
      expect(migration48Sql).toContain("GRANT USAGE ON SCHEMA \"workspace_private\"");
      expect(migration48Sql).toContain("GRANT USAGE ON SCHEMA \"hermes_control\"");
      expect(migration48Sql).toContain("GRANT SELECT, INSERT, UPDATE, REFERENCES ON TABLE \"workspace_private\".\"messages\"");
      expect(migration48Sql).toContain("GRANT SELECT, INSERT, UPDATE, REFERENCES ON TABLE \"hermes_control\".\"analysis_operations\"");
    });

    it("verifies zero grant escalation to hermes_control_runtime on workspace_private", () => {
      expect(migration48Sql).not.toMatch(
        /GRANT\s+.*\s+ON\s+.*workspace_private.*\s+TO\s+.*hermes_control_runtime/i
      );
    });

    it("verifies journal metadata reflects migration 0048 at index 48", () => {
      const journalPath = join(migrationsDir, "meta", "_journal.json");
      const journalRaw = JSON.parse(readFileSync(journalPath, "utf8"));
      const parsed = journalSchema.parse(journalRaw);
      const entry48 = parsed.entries.find((e) => e.idx === 48);
      expect(entry48).toBeDefined();
      expect(entry48?.tag).toBe("0048_workspace_cross_schema_coordinator");
    });

    it("verifies CROSS_SCHEMA_COORDINATOR_STATUS distinctions", () => {
      expect(CROSS_SCHEMA_COORDINATOR_STATUS.CROSS_SCHEMA_ATOMICITY).toBe(
        "PHYSICALLY_VERIFIED"
      );
      expect(
        CROSS_SCHEMA_COORDINATOR_STATUS.GENERAL_CONVERSATIONAL_TX1_TX3
      ).toBe("NOT_YET_IMPLEMENTED");
      expect(typeof withWorkspaceCoordinatorRole).toBe("function");
      expect(WORKSPACE_TEST_ROLES).toContain("workspace_coordinator_runtime");
      expect(WORKSPACE_TEST_ROLES).toContain("workspace_coordinator_login");
    });
  });

  // ============================================================
  // 2. Real PostgreSQL Physical Proofs (VERIFIED_ON_REAL_POSTGRESQL)
  // ============================================================
  const hasRealPostgresTestConfig = Boolean(
    process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL &&
      process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL &&
      process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true"
  );

  describe("2. Real PostgreSQL Physical Proofs (VERIFIED_ON_REAL_POSTGRESQL)", () => {
    if (!hasRealPostgresTestConfig) {
      it.skip(
        "BLOCKED: Requires JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL, JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL, and WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER=true pointing to an isolated disposable *_test PostgreSQL cluster",
        () => {}
      );
      return;
    }

    it(
      "executes real physical proofs: single-transaction atomicity across workspace_private and hermes_control, commit, deliberate rollback, role isolation, and regression verification",
      async () => {
        await withAppliedWorkspaceCoordinatorMigrations(
          process.env,
          migrationsDir,
          async (adminSql, runnerSql) => {
            // A. Idempotency of migration 0048 (applying 2nd time does not fail)
            await expect(adminSql.unsafe(migration48Sql)).resolves.toBeDefined();

            // Verify physical columns on messages
            const msgCols = await inspectColumns(adminSql, "workspace_private", "messages");
            expect(msgCols.map((c) => c.column_name)).toContain("operation_id");

            // Setup Seed Subjects
            const subjectA = "11111111-1111-4111-8111-111111111111";
            const subjectB = "22222222-2222-4222-8222-222222222222";
            await adminSql`
              INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
              VALUES
                (${subjectA}, 'auth0', 'auth0|test_sub_a'),
                (${subjectB}, 'auth0', 'auth0|test_sub_b')
            `;

            // Setup Conversation for Subject A
            const convA = "33333333-3333-4333-8333-333333333331";
            const convB = "44444444-4444-4444-8444-444444444441";
            await adminSql`
              INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
              VALUES
                (${convA}, ${subjectA}, 'general', NULL, 0, 'active'),
                (${convB}, ${subjectB}, 'general', NULL, 0, 'active')
            `;

            // Setup Drizzle instance for runnerSql
            const runnerDb = drizzle(runnerSql, { schema });
            const coordinator = new PostgresWorkspaceCrossSchemaCoordinator(runnerDb);

            const now = new Date();
            const periodEnd = new Date(now.getTime() + 86400000 * 30);
            const reservedExpiresAt = new Date(now.getTime() + 60000);
            const nowIso = now.toISOString();
            const periodEndIso = periodEnd.toISOString();
            const reservedExpiresAtIso = reservedExpiresAt.toISOString();

            // ============================================================
            // PROOF G: Reject cross-schema write without adopting authorized role (42501)
            // ============================================================
            const unauthOpId = "55555555-5555-4555-8555-555555555500";
            let unauthErr: unknown;
            try {
              await runnerSql`
                INSERT INTO hermes_control.analysis_operations (
                  id, subject_id, idempotency_key, record_id, record_version, status,
                  platform_cost_status, user_quota_status, units, quota_period_start,
                  quota_period_end, reserved_expires_at
                ) VALUES (
                  ${unauthOpId}, ${subjectA}, 'unauth_key_1', 'RES-2024-001', 1, 'reserved',
                  'none', 'reserved', 1, ${nowIso}, ${periodEndIso}, ${reservedExpiresAtIso}
                )
              `;
            } catch (err) {
              unauthErr = err;
            }
            expect(getPostgresErrorCode(unauthErr)).toBe("42501");

            // ============================================================
            // PROOF A, B, C & F: Joint COMMIT of hermes_control and workspace_private in single transaction
            // ============================================================
            const opCommitId = "55555555-5555-4555-8555-555555555501";
            const msgCommitId = "77777777-7777-4777-8777-777777777701";

            const receipt = await executeCrossSchemaAtomicBinding(coordinator, {
              insertOperation: async (tx) => {
                const [insertedOp] = await tx
                  .insert(analysisOperations)
                  .values({
                    id: opCommitId,
                    subjectId: subjectA,
                    idempotencyKey: "commit_idem_key_1",
                    recordId: "RES-2024-001",
                    recordVersion: 1,
                    status: "reserved",
                    platformCostStatus: "none",
                    userQuotaStatus: "reserved",
                    units: 1,
                    quotaPeriodStart: now,
                    quotaPeriodEnd: periodEnd,
                    reservedExpiresAt: reservedExpiresAt,
                  })
                  .returning({
                    id: analysisOperations.id,
                    subjectId: analysisOperations.subjectId,
                  });
                return requireDefined(insertedOp, "Inserted operation must exist");
              },
              insertMessage: async (tx, op) => {
                const [insertedMsg] = await tx
                  .insert(workspaceMessages)
                  .values({
                    id: msgCommitId,
                    subjectId: op.subjectId,
                    conversationId: convA,
                    turnSequence: 1,
                    messageRole: "user",
                    lifecycleStatus: "active",
                    keyVersion: "v1",
                    algorithm: "aes-256-gcm",
                    nonce: "nonce_c1",
                    ciphertext: "cipher_c1",
                    authTag: "tag_c1",
                    operationId: op.id,
                  })
                  .returning({
                    id: workspaceMessages.id,
                    operationId: workspaceMessages.operationId,
                    subjectId: workspaceMessages.subjectId,
                  });
                return requireDefined(insertedMsg, "Inserted message must exist");
              },
            });

            expect(receipt.status).toBe("COMMITTED");
            expect(receipt.operation.id).toBe(opCommitId);
            expect(receipt.message.id).toBe(msgCommitId);
            expect(receipt.message.operationId).toBe(opCommitId);

            // Physical Verification of Persistent Existence in Database
            const savedOp = await adminSql`
              SELECT id, subject_id, idempotency_key, status
              FROM hermes_control.analysis_operations
              WHERE id = ${opCommitId}
            `;
            expect(savedOp.length).toBe(1);
            expect(requireStringField(savedOp[0]!, "id")).toBe(opCommitId);

            const savedMsg = await adminSql`
              SELECT id, subject_id, conversation_id, operation_id
              FROM workspace_private.messages
              WHERE id = ${msgCommitId}
            `;
            expect(savedMsg.length).toBe(1);
            expect(requireStringField(savedMsg[0]!, "id")).toBe(msgCommitId);
            expect(requireStringField(savedMsg[0]!, "operation_id")).toBe(opCommitId);

            // ============================================================
            // PROOF D & E: Deliberate Failure in Second Write -> Full Cross-Schema ROLLBACK
            // ============================================================
            const opRollbackId = "55555555-5555-4555-8555-555555555502";
            const msgRollbackId = "77777777-7777-4777-8777-777777777702";

            let deliberateFailureError: unknown;
            try {
              await executeCrossSchemaAtomicBinding(coordinator, {
                insertOperation: async (tx) => {
                  const [insertedOp] = await tx
                    .insert(analysisOperations)
                    .values({
                      id: opRollbackId,
                      subjectId: subjectA,
                      idempotencyKey: "rollback_idem_key_1",
                      recordId: "RES-2024-001",
                      recordVersion: 1,
                      status: "reserved",
                      platformCostStatus: "none",
                      userQuotaStatus: "reserved",
                      units: 1,
                      quotaPeriodStart: now,
                      quotaPeriodEnd: periodEnd,
                      reservedExpiresAt: reservedExpiresAt,
                    })
                    .returning({
                      id: analysisOperations.id,
                      subjectId: analysisOperations.subjectId,
                    });
                  return requireDefined(insertedOp, "Inserted operation must exist");
                },
                insertMessage: async (tx, op) => {
                  // DELIBERATE FAILURE: Violate CHECK (turn_sequence > 0) with turnSequence = 0
                  await tx.insert(workspaceMessages).values({
                    id: msgRollbackId,
                    subjectId: op.subjectId,
                    conversationId: convA,
                    turnSequence: 0, // INVALID! Trigger check violation 23514
                    messageRole: "user",
                    lifecycleStatus: "active",
                    keyVersion: "v1",
                    algorithm: "aes-256-gcm",
                    nonce: "nonce_r1",
                    ciphertext: "cipher_r1",
                    authTag: "tag_r1",
                    operationId: op.id,
                  });
                  return { id: msgRollbackId };
                },
              });
            } catch (err) {
              deliberateFailureError = err;
            }

            expect(deliberateFailureError).toBeDefined();
            // Verify physical ROLLBACK: NEITHER row exists in PostgreSQL
            const checkRolledBackOp = await adminSql`
              SELECT id FROM hermes_control.analysis_operations WHERE id = ${opRollbackId}
            `;
            expect(checkRolledBackOp.length).toBe(0);

            const checkRolledBackMsg = await adminSql`
              SELECT id FROM workspace_private.messages WHERE id = ${msgRollbackId}
            `;
            expect(checkRolledBackMsg.length).toBe(0);

            // ============================================================
            // PROOF H: Rejection of access to unauthorized tables and operations (42501)
            // ============================================================
            // H.1: workspace_coordinator_runtime cannot DELETE from workspace_private.messages
            let deleteMsgErr: unknown;
            try {
              await coordinator.withTransaction(async (tx) => {
                await tx.execute(
                  sql`DELETE FROM workspace_private.messages WHERE id = ${msgCommitId}`
                );
              });
            } catch (err) {
              deleteMsgErr = err;
            }
            expect(getPostgresErrorCode(deleteMsgErr)).toBe("42501");

            // H.2: workspace_coordinator_runtime cannot access hermes_control.concurrency_leases
            let leaseAccessErr: unknown;
            try {
              await coordinator.withTransaction(async (tx) => {
                await tx.execute(
                  sql`SELECT lease_id FROM hermes_control.concurrency_leases`
                );
              });
            } catch (err) {
              leaseAccessErr = err;
            }
            expect(getPostgresErrorCode(leaseAccessErr)).toBe("42501");

            // H.3: workspace_coordinator_runtime cannot access authorization schema
            let authSchemaErr: unknown;
            try {
              await coordinator.withTransaction(async (tx) => {
                await tx.execute(sql`SELECT 1 FROM "authorization"."operators"`);
              });
            } catch (err) {
              authSchemaErr = err;
            }
            expect(getPostgresErrorCode(authSchemaErr)).toBe("42501");

            // ============================================================
            // PROOF I: Composite Foreign Key Integrity
            // ============================================================
            // I.1: Cross-user mismatch: Subject B message referencing Subject A operation fails (23503)
            const opSubjectAUnlinked = "55555555-5555-4555-8555-555555555503";
            await adminSql`
              INSERT INTO hermes_control.analysis_operations (
                id, subject_id, idempotency_key, record_id, record_version, status,
                platform_cost_status, user_quota_status, units, quota_period_start,
                quota_period_end, reserved_expires_at
              ) VALUES (
                ${opSubjectAUnlinked}, ${subjectA}, 'idem_cross_user_op', 'RES-2024-002', 1, 'reserved',
                'none', 'reserved', 1, ${nowIso}, ${periodEndIso}, ${reservedExpiresAtIso}
              )
            `;
            const msgSubjectBMismatch = "77777777-7777-4777-8777-777777777703";
            let crossUserFkErr: unknown;
            try {
              await coordinator.withTransaction(async (tx) => {
                await tx.insert(workspaceMessages).values({
                  id: msgSubjectBMismatch,
                  subjectId: subjectB, // MISMATCH with opSubjectA's subjectA
                  conversationId: convB,
                  turnSequence: 1,
                  messageRole: "user",
                  lifecycleStatus: "active",
                  keyVersion: "v1",
                  algorithm: "aes-256-gcm",
                  nonce: "nonce_cu",
                  ciphertext: "cipher_cu",
                  authTag: "tag_cu",
                  operationId: opSubjectAUnlinked,
                });
              });
            } catch (err) {
              crossUserFkErr = err;
            }
            expect(getPostgresErrorCode(crossUserFkErr)).toBe("23503");

            // I.2: Non-existent operation UUID fails (23503)
            const ghostOpUuid = "99999999-9999-4999-8999-999999999999";
            const msgGhostOp = "77777777-7777-4777-8777-777777777704";
            let ghostOpErr: unknown;
            try {
              await coordinator.withTransaction(async (tx) => {
                await tx.insert(workspaceMessages).values({
                  id: msgGhostOp,
                  subjectId: subjectA,
                  conversationId: convA,
                  turnSequence: 2,
                  messageRole: "user",
                  lifecycleStatus: "active",
                  keyVersion: "v1",
                  algorithm: "aes-256-gcm",
                  nonce: "nonce_gh",
                  ciphertext: "cipher_gh",
                  authTag: "tag_gh",
                  operationId: ghostOpUuid,
                });
              });
            } catch (err) {
              ghostOpErr = err;
            }
            expect(getPostgresErrorCode(ghostOpErr)).toBe("23503");

            // ============================================================
            // PROOF J: Jurisprudence Existing Runtime Regression Verification
            // ============================================================
            // J.1: hermes_control_runtime STILL CANNOT read or write workspace_private.messages (42501)
            let hermesOnWorkspaceErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE hermes_control_runtime`;
                await tx`SELECT id FROM workspace_private.messages LIMIT 1`;
              });
            } catch (err) {
              hermesOnWorkspaceErr = err;
            }
            expect(getPostgresErrorCode(hermesOnWorkspaceErr)).toBe("42501");

            // J.2: workspace_private_runtime STILL CANNOT write to hermes_control.analysis_operations (42501)
            let workspaceOnHermesErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                await tx`
                  INSERT INTO hermes_control.analysis_operations (
                    id, subject_id, idempotency_key, record_id, record_version, status,
                    platform_cost_status, user_quota_status, units, quota_period_start,
                    quota_period_end, reserved_expires_at
                  ) VALUES (
                    ${"55555555-5555-4555-8555-555555555599"}, ${subjectA}, 'idem_fail_wp',
                    'RES-2024-001', 1, 'reserved', 'none', 'reserved', 1,
                    ${nowIso}, ${periodEndIso}, ${reservedExpiresAtIso}
                  )
                `;
              });
            } catch (err) {
              workspaceOnHermesErr = err;
            }
            expect(getPostgresErrorCode(workspaceOnHermesErr)).toBe("42501");

            // J.3: hermes_control_runtime CAN operate on hermes_control.analysis_operations
            const jurisprudenceOpId = "55555555-5555-4555-8555-555555555588";
            await runnerSql.begin(async (tx) => {
              await tx`SET LOCAL ROLE hermes_control_runtime`;
              await tx`
                INSERT INTO hermes_control.analysis_operations (
                  id, subject_id, idempotency_key, record_id, record_version, status,
                  platform_cost_status, user_quota_status, units, quota_period_start,
                  quota_period_end, reserved_expires_at
                ) VALUES (
                  ${jurisprudenceOpId}, ${subjectA}, 'idem_jurisprudence_ok',
                  'RES-2024-003', 1, 'reserved', 'none', 'reserved', 1,
                  ${nowIso}, ${periodEndIso}, ${reservedExpiresAtIso}
                )
              `;
            });
            const checkJurisprudenceOp = await adminSql`
              SELECT id FROM hermes_control.analysis_operations WHERE id = ${jurisprudenceOpId}
            `;
            expect(checkJurisprudenceOp.length).toBe(1);
          }
        );
      }
    );
  });
});
