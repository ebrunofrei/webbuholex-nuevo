import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { z } from "zod";
import postgres from "postgres";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  workspaceMessages,
  WORKSPACE_MESSAGE_ROLES,
  parseWorkspaceMessageIdentity,
  isValidWorkspaceMessageIdentity,
  isWorkspaceMessageOperationalBinding,
  parseWorkspaceMessageOperationalBinding,
  validateMessageOperationBinding,
  type WorkspaceMessageOperationalBinding,
} from "@/database/schema/workspace-private";
import { analysisOperations } from "@/database/schema/hermes-control";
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
    } else {
      break;
    }
  }
  return undefined;
}

const WORKSPACE_OPERATIONAL_BINDING_MIGRATION_CHAIN_FILES = [
  "0010_optimal_doctor_strange.sql",
  "0041_hermes_control_schema.sql",
  "0042_hermes_control_lease_lock_privilege.sql",
  "0043_supabase_auth_provider_support.sql",
  "0044_operator_authorization_runtime.sql",
  "0045_workspace_private_foundation.sql",
  "0046_workspace_private_messages.sql",
  "0047_workspace_messages_operation_binding.sql",
] as const;

const WORKSPACE_TEST_ROLES = [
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
  readonly targetDatabaseKey: string;
}

function validateWorkspaceTestEnvironment(
  env: NodeJS.ProcessEnv
): ValidatedWorkspaceTestEnvironment {
  const runnerUrl = validateTestDatabaseUrl(env);
  const adminUrl = validateAdminDatabaseUrl(env, runnerUrl);

  if (env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER !== "true") {
    throw new JurisprudenceMigrationTestHarnessError(
      "ISOLATED_TEST_CLUSTER_REQUIRED: Set WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER=true only when targeting an isolated disposable PostgreSQL test cluster"
    );
  }

  const currentPort = runnerUrl.port || "5432";
  const dbName = runnerUrl.pathname.slice(1);
  const targetDatabaseKey = `${runnerUrl.hostname}:${currentPort}/${dbName}`;

  for (const key of WORKSPACE_ADDITIONAL_RUNTIME_ENV_KEYS) {
    const rawVal = env[key];
    if (!rawVal) {
      continue;
    }
    let parsedRuntime: URL;
    try {
      parsedRuntime = new URL(rawVal);
    } catch {
      continue;
    }
    const runtimePort = parsedRuntime.port || "5432";
    const runtimeDb = parsedRuntime.pathname.slice(1);
    const runtimeKey = `${parsedRuntime.hostname}:${runtimePort}/${runtimeDb}`;
    if (runtimeKey === targetDatabaseKey) {
      throw new JurisprudenceMigrationTestHarnessError(
        `Target database collides with runtime variable ${key}`
      );
    }
  }

  const runnerRoleName = validateSafePostgresIdentifier(
    decodeURIComponent(runnerUrl.username),
    "runner role"
  );
  const adminRoleName = validateSafePostgresIdentifier(
    decodeURIComponent(adminUrl.username),
    "admin role"
  );

  if (isManagedWorkspaceRole(runnerRoleName)) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Runner role (${runnerRoleName}) must not be one of the managed migration roles`
    );
  }
  if (isManagedWorkspaceRole(adminRoleName)) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Admin role (${adminRoleName}) must not be one of the managed migration roles`
    );
  }

  return {
    runnerUrl,
    adminUrl,
    runnerRoleName,
    adminRoleName,
    targetDatabaseKey,
  };
}

interface WorkspaceControlledResourceTracker {
  readonly schemasCreatedByThisRun: Set<string>;
  readonly rolesCreatedByThisRun: Set<WorkspaceTestRoleName>;
  readonly runnerGrantedRoles: Set<WorkspaceTestRoleName>;
}

interface WorkspaceRoleIdentityCatalogRow {
  readonly rolname: string;
  readonly rolsuper: boolean;
  readonly rolcreaterole: boolean;
  readonly rolcreatedb: boolean;
  readonly rolcanlogin: boolean;
  readonly rolbypassrls: boolean;
}

interface WorkspaceRunnerMembershipPrivilegeRow {
  readonly granted_role: string;
  readonly admin_option: boolean;
  readonly granted_is_super: boolean;
  readonly granted_is_createrole: boolean;
}

interface WorkspacePreExistingCatalogSnapshot {
  readonly existingSchemas: readonly string[];
  readonly existingRoles: readonly string[];
  readonly externalDatabaseNames: readonly string[];
  readonly crossDatabaseDependencies: readonly {
    readonly roleName: string;
    readonly databaseName: string;
  }[];
}

interface WorkspaceCleanupSafetySnapshot {
  readonly externalMembershipEdges: readonly {
    readonly grantedRole: string;
    readonly memberRole: string;
  }[];
  readonly crossDatabaseDependencies: readonly {
    readonly roleName: string;
    readonly databaseName: string;
  }[];
}

function assertSafeControlledRoleCleanup(
  snapshot: WorkspaceCleanupSafetySnapshot
): void {
  if (snapshot.externalMembershipEdges.length > 0) {
    const edges = snapshot.externalMembershipEdges
      .map((e) => `${e.grantedRole}->${e.memberRole}`)
      .join(", ");
    throw new JurisprudenceMigrationTestHarnessError(
      `External role membership edge detected blocking role cleanup: ${edges}`
    );
  }

  if (snapshot.crossDatabaseDependencies.length > 0) {
    const deps = snapshot.crossDatabaseDependencies
      .map((d) => `${d.roleName}@${d.databaseName}`)
      .join(", ");
    throw new JurisprudenceMigrationTestHarnessError(
      `Cross-database dependency detected in pg_shdepend blocking role cleanup: ${deps}`
    );
  }
}

function assertPristineWorkspaceCatalogSnapshot(
  snapshot: WorkspacePreExistingCatalogSnapshot
): void {
  if (snapshot.existingSchemas.length > 0) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Refusing to execute DROP SCHEMA CASCADE on pre-existing schema(s): ${snapshot.existingSchemas.join(", ")}`
    );
  }

  if (snapshot.existingRoles.length > 0) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Refusing to execute DROP OWNED BY or DROP ROLE on pre-existing cluster role(s): ${snapshot.existingRoles.join(", ")}`
    );
  }

  if (snapshot.externalDatabaseNames.length > 0) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Refusing cluster-wide role mutation on shared PostgreSQL instance containing sibling database(s): ${snapshot.externalDatabaseNames.join(", ")}`
    );
  }

  if (snapshot.crossDatabaseDependencies.length > 0) {
    const formatted = snapshot.crossDatabaseDependencies
      .map((d) => `${d.roleName}@${d.databaseName}`)
      .join(", ");
    throw new JurisprudenceMigrationTestHarnessError(
      `Refusing role mutation due to cross-database pg_shdepend object(s): ${formatted}`
    );
  }
}

async function verifyTestIdentities(
  adminSql: postgres.ReservedSql,
  runnerSql: postgres.Sql,
  runnerRoleName: string
): Promise<void> {
  const adminRows = await adminSql`
    SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolcanlogin, rolbypassrls
    FROM pg_roles
    WHERE rolname = current_user
  `;
  const runnerRows = await adminSql`
    SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolcanlogin, rolbypassrls
    FROM pg_roles
    WHERE rolname = ${runnerRoleName}
  `;
  const membershipRows = await adminSql`
    SELECT
      r.rolname AS granted_role,
      am.admin_option AS admin_option,
      r.rolsuper AS granted_is_super,
      r.rolcreaterole AS granted_is_createrole
    FROM pg_auth_members am
    JOIN pg_roles r ON r.oid = am.roleid
    JOIN pg_roles m ON m.oid = am.member
    WHERE m.rolname = ${runnerRoleName}
  `;
  const sessionRows = await runnerSql`
    SELECT current_user AS current_user, session_user AS session_user
  `;

  const parseIdentityRow = (
    row: Record<string, unknown> | undefined
  ): WorkspaceRoleIdentityCatalogRow | undefined => {
    if (!row) {
      return undefined;
    }
    return {
      rolname: requireStringField(row, "rolname"),
      rolsuper: Boolean(row.rolsuper),
      rolcreaterole: Boolean(row.rolcreaterole),
      rolcreatedb: Boolean(row.rolcreatedb),
      rolcanlogin: Boolean(row.rolcanlogin),
      rolbypassrls: Boolean(row.rolbypassrls),
    };
  };

  const adminRow = parseIdentityRow(adminRows[0]);
  const runnerRow = parseIdentityRow(runnerRows[0]);
  const runnerMemberships: WorkspaceRunnerMembershipPrivilegeRow[] =
    membershipRows.map((r) => ({
      granted_role: requireStringField(r, "granted_role"),
      admin_option: Boolean(r.admin_option),
      granted_is_super: Boolean(r.granted_is_super),
      granted_is_createrole: Boolean(r.granted_is_createrole),
    }));

  const sessionRow = requireDefined(
    sessionRows[0],
    "Expected runner session identity row"
  );

  if (!adminRow || !runnerRow) {
    throw new JurisprudenceMigrationTestHarnessError("Identity rows missing");
  }

  for (const m of runnerMemberships) {
    if (m.granted_is_super || m.granted_is_createrole || m.admin_option) {
      throw new JurisprudenceMigrationTestHarnessError(
        "Runner membership has unauthorized privileges"
      );
    }
  }

  expect(adminRow.rolsuper || adminRow.rolcreaterole).toBe(true);
  expect(runnerRow.rolsuper).toBe(false);
  expect(runnerRow.rolcanlogin).toBe(true);
  expect(requireStringField(sessionRow, "session_user")).toBe(runnerRoleName);
}

async function inspectCatalogSnapshot(
  adminSql: postgres.ReservedSql
): Promise<WorkspacePreExistingCatalogSnapshot> {
  const schemaRows = await adminSql`
    SELECT nspname
    FROM pg_namespace
    WHERE nspname IN ('authorization', 'hermes_control', 'workspace_private')
    ORDER BY nspname
  `;
  const roleRows = await adminSql`
    SELECT rolname
    FROM pg_roles
    WHERE rolname IN (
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
  const siblingDbRows = await adminSql`
    SELECT datname
    FROM pg_database
    WHERE datistemplate = false
      AND datname <> current_database()
      AND datname <> 'postgres'
    ORDER BY datname
  `;
  const crossDbDepRows = await adminSql`
    SELECT
      r.rolname AS role_name,
      d.datname AS database_name
    FROM pg_shdepend s
    JOIN pg_roles r ON r.oid = s.objid
    JOIN pg_database d ON d.oid = s.dbid
    WHERE s.classid = 'pg_authid'::regclass
      AND r.rolname IN (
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
    existingRoles: roleRows.map((r) => requireStringField(r, "rolname")),
    externalDatabaseNames: siblingDbRows.map((r) =>
      requireStringField(r, "datname")
    ),
    crossDatabaseDependencies: crossDbDepRows.map((r) => ({
      roleName: requireStringField(r, "role_name"),
      databaseName: requireStringField(r, "database_name"),
    })),
  };
}

async function cleanupControlledWorkspaceResources(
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
      'workspace_private_runtime', 'workspace_private_login',
      'hermes_control_runtime', 'hermes_control_login',
      'operator_authorization_runtime', 'complaints_authorization_runtime',
      'complaints_authorization_login'
    )
    AND m.rolname <> ${runnerRoleName}
    AND m.rolname NOT IN (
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

async function withAppliedWorkspaceOperationalMigrations<T>(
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

    for (const fileName of WORKSPACE_OPERATIONAL_BINDING_MIGRATION_CHAIN_FILES) {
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
        const rName = requireStringField(rRow, "rolname");
        if (isManagedWorkspaceRole(rName)) {
          tracker.rolesCreatedByThisRun.add(rName);
        }
      }
    }

    await adminReserved.unsafe(
      `GRANT workspace_private_runtime TO ${validated.runnerRoleName} WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`
    );
    tracker.runnerGrantedRoles.add("workspace_private_runtime");

    await adminReserved.unsafe(
      `GRANT hermes_control_runtime TO ${validated.runnerRoleName} WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`
    );
    tracker.runnerGrantedRoles.add("hermes_control_runtime");

    return await fn(adminReserved, runnerSql);
  } finally {
    let cleanupErr: unknown;
    if (adminReserved) {
      try {
        await cleanupControlledWorkspaceResources(
          adminReserved,
          validated.runnerRoleName,
          tracker
        );
      } catch (err) {
        cleanupErr = err;
      }

      for (const lockKey of [...acquiredLocks].reverse()) {
        try {
          const unlockRows = await adminReserved`
            SELECT pg_advisory_unlock(
              hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
              hashtext(${lockKey})
            ) AS unlocked
          `;
          const unlockRow = requireDefined(
            unlockRows[0],
            `Expected advisory unlock result row for ${lockKey}`
          );
          if (unlockRow.unlocked !== true && !cleanupErr) {
            cleanupErr = new JurisprudenceMigrationTestHarnessError(
              `PostgreSQL advisory lock (${lockKey}) was not released by the owning session`
            );
          }
        } catch (unlockError) {
          if (!cleanupErr) {
            cleanupErr = unlockError;
          }
        }
      }

      adminReserved.release();
    }

    await runnerSql.end({ timeout: 5 });
    await adminPool.end({ timeout: 5 });

    if (cleanupErr) {
      throw cleanupErr;
    }
  }
}

describe("EVII-01B.2: Operational Binding & Idempotent Identity Contracts", () => {
  const migrationsDir = join(process.cwd(), "database", "migrations");
  const journalPath = join(migrationsDir, "meta", "_journal.json");
  const migration47Path = join(
    migrationsDir,
    "0047_workspace_messages_operation_binding.sql"
  );
  const migration47Sql = readFileSync(migration47Path, "utf8");

  describe("1. Migration 0047 Discovery, Journal Coherence & DDL", () => {
    it("registers 0047_workspace_messages_operation_binding as consecutive idx 47 after 0046", () => {
      const journalRaw = readFileSync(journalPath, "utf8");
      const journal = journalSchema.parse(JSON.parse(journalRaw));

      const entry46 = journal.entries.find((e) => e.idx === 46);
      const entry47 = journal.entries.find((e) => e.idx === 47);

      expect(entry46).toBeDefined();
      expect(entry46?.tag).toBe("0046_workspace_private_messages");

      expect(entry47).toBeDefined();
      expect(entry47?.tag).toBe("0047_workspace_messages_operation_binding");

      const files = readdirSync(migrationsDir);
      expect(files).toContain("0047_workspace_messages_operation_binding.sql");
    });

    it("verifies DDL contains UNIQUE(id, subject_id), operation_id column, composite FK, and partial UNIQUE index", () => {
      expect(migration47Sql).toContain(
        'ADD CONSTRAINT "analysis_operations_id_subject_id_uniq" UNIQUE ("id", "subject_id")'
      );
      expect(migration47Sql).toContain(
        'ADD COLUMN "operation_id" uuid'
      );
      expect(migration47Sql).toContain(
        'ADD CONSTRAINT "messages_operation_subject_fk"'
      );
      expect(migration47Sql).toContain(
        'FOREIGN KEY ("operation_id", "subject_id")'
      );
      expect(migration47Sql).toContain(
        'REFERENCES "hermes_control"."analysis_operations"("id", "subject_id")'
      );
      expect(migration47Sql).toContain("ON DELETE restrict");
      expect(migration47Sql).toContain("ON UPDATE no action");
      expect(migration47Sql).toContain(
        'CREATE INDEX IF NOT EXISTS "messages_operation_subject_idx"'
      );
      expect(migration47Sql).toContain(
        'CREATE UNIQUE INDEX IF NOT EXISTS "messages_operation_role_uniq"'
      );
      expect(migration47Sql).toContain(
        'WHERE "operation_id" IS NOT NULL'
      );
    });
  });

  describe("2. Drizzle Schema Parity & Table Configuration", () => {
    it("defines composite UNIQUE (id, subject_id) on analysisOperations", () => {
      const config = getTableConfig(analysisOperations);
      const uniqueConstraints = config.uniqueConstraints.map((u) => u.name);
      expect(uniqueConstraints).toContain(
        "analysis_operations_id_subject_id_uniq"
      );

      const targetUniq = requireDefined(
        config.uniqueConstraints.find(
          (u) => u.name === "analysis_operations_id_subject_id_uniq"
        ),
        "Expected analysis_operations_id_subject_id_uniq constraint"
      );
      expect(targetUniq.columns.map((c) => c.name)).toEqual([
        "id",
        "subject_id",
      ]);
    });

    it("defines operation_id column and composite FK on workspaceMessages", () => {
      const config = getTableConfig(workspaceMessages);
      const colNames = config.columns.map((c) => c.name);
      expect(colNames).toContain("operation_id");

      const fks = config.foreignKeys;
      const opFk = requireDefined(
        fks.find((fk) => fk.getName() === "messages_operation_subject_fk"),
        "Expected composite foreign key messages_operation_subject_fk"
      );
      expect(opFk.reference().columns.map((c) => c.name)).toEqual([
        "operation_id",
        "subject_id",
      ]);
      expect(opFk.reference().foreignColumns.map((c) => c.name)).toEqual([
        "id",
        "subject_id",
      ]);
      expect(opFk.onDelete).toBe("restrict");
      expect(opFk.onUpdate).toBe("no action");
    });

    it("defines composite index and partial unique index on workspaceMessages", () => {
      const config = getTableConfig(workspaceMessages);
      const indexNames = config.indexes.map((idx) => idx.config.name);
      expect(indexNames).toContain("messages_operation_subject_idx");
      expect(indexNames).toContain("messages_operation_role_uniq");
    });
  });

  describe("3. TypeScript & Zod Closed Domain Contracts", () => {
    it("validates WorkspaceMessageRole and managed test roles closed enums exhaustively", () => {
      expect(WORKSPACE_MESSAGE_ROLES).toEqual(["user", "assistant"]);
      expect(WORKSPACE_TEST_ROLES.length).toBe(7);
    });

    it("validates WorkspaceMessageIdentityContract with and without operationId", () => {
      const identityWithoutOp = {
        id: "550e8400-e29b-41d4-a716-446655440000",
        subjectId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
        conversationId: "7da7b810-9dad-11d1-80b4-00c04fd430c9",
        turnSequence: 1,
      };

      const parsedWithout = parseWorkspaceMessageIdentity(identityWithoutOp);
      expect(parsedWithout.id).toBe(identityWithoutOp.id);
      expect(parsedWithout.operationId).toBeUndefined();
      expect(isValidWorkspaceMessageIdentity(identityWithoutOp)).toBe(true);

      const identityWithOp = {
        ...identityWithoutOp,
        operationId: "8ea7b810-9dad-11d1-80b4-00c04fd430c0",
      };

      const parsedWith = parseWorkspaceMessageIdentity(identityWithOp);
      expect(parsedWith.operationId).toBe(identityWithOp.operationId);
      expect(isValidWorkspaceMessageIdentity(identityWithOp)).toBe(true);

      const identityWithNullOp = {
        ...identityWithoutOp,
        operationId: null,
      };
      const parsedNull = parseWorkspaceMessageIdentity(identityWithNullOp);
      expect(parsedNull.operationId).toBeNull();
      expect(isValidWorkspaceMessageIdentity(identityWithNullOp)).toBe(true);

      expect(
        isValidWorkspaceMessageIdentity({
          ...identityWithoutOp,
          operationId: "invalid-not-a-uuid",
        })
      ).toBe(false);
    });

    it("validates WorkspaceMessageOperationalBinding discriminated union", () => {
      const unlinked: WorkspaceMessageOperationalBinding = {
        hasOperation: false,
        operationId: null,
      };
      expect(isWorkspaceMessageOperationalBinding(unlinked)).toBe(true);
      expect(parseWorkspaceMessageOperationalBinding(unlinked)).toEqual(unlinked);

      const linked: WorkspaceMessageOperationalBinding = {
        hasOperation: true,
        operationId: "550e8400-e29b-41d4-a716-446655440000",
        subjectId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
        messageRole: "user",
      };
      expect(isWorkspaceMessageOperationalBinding(linked)).toBe(true);
      expect(parseWorkspaceMessageOperationalBinding(linked)).toEqual(linked);

      expect(
        isWorkspaceMessageOperationalBinding({
          hasOperation: true,
          operationId: null,
        })
      ).toBe(false);

      expect(
        isWorkspaceMessageOperationalBinding({
          hasOperation: false,
          operationId: "550e8400-e29b-41d4-a716-446655440000",
        })
      ).toBe(false);
    });

    it("enforces validateMessageOperationBinding ownership and identity validation", () => {
      const subjectA = "11111111-1111-4111-8111-111111111111";
      const subjectB = "22222222-2222-4222-8222-222222222222";
      const op1 = "33333333-3333-4333-8333-333333333333";
      const op2 = "44444444-4444-4444-8444-444444444444";

      // 1. Unlinked binding
      const unlinkedResult = validateMessageOperationBinding({
        messageSubjectId: subjectA,
        operationId: null,
        operation: null,
      });
      expect(unlinkedResult).toEqual({ isBound: false, operationId: null });

      // 2. Valid linked binding
      const linkedResult = validateMessageOperationBinding({
        messageSubjectId: subjectA,
        operationId: op1,
        operation: { id: op1, subjectId: subjectA },
      });
      expect(linkedResult).toEqual({ isBound: true, operationId: op1 });

      // 3. Prohibit cross-user linkage
      expect(() =>
        validateMessageOperationBinding({
          messageSubjectId: subjectA,
          operationId: op1,
          operation: { id: op1, subjectId: subjectB },
        })
      ).toThrow(/Cross-user operational binding prohibited/);

      // 4. Operation ID mismatch
      expect(() =>
        validateMessageOperationBinding({
          messageSubjectId: subjectA,
          operationId: op1,
          operation: { id: op2, subjectId: subjectA },
        })
      ).toThrow(/operationId mismatch/);

      // 5. Non-null operationId with missing operation
      expect(() =>
        validateMessageOperationBinding({
          messageSubjectId: subjectA,
          operationId: op1,
          operation: null,
        })
      ).toThrow(/missing operation object/);

      // 6. Null operationId with unexpected operation
      expect(() =>
        validateMessageOperationBinding({
          messageSubjectId: subjectA,
          operationId: null,
          operation: { id: op1, subjectId: subjectA },
        })
      ).toThrow(/operation object provided for null operationId/);
    });
  });

  // ============================================================
  // 4. Real PostgreSQL Physical Proofs
  // ============================================================
  const hasRealPostgresTestConfig = Boolean(
    process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL &&
      process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL &&
      process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true"
  );

  describe("4. Real PostgreSQL Physical Proofs (VERIFIED_ON_REAL_POSTGRESQL)", () => {
    if (!hasRealPostgresTestConfig) {
      it.skip(
        "BLOCKED: Requires JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL, JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL, and WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER=true pointing to an isolated disposable *_test PostgreSQL cluster",
        () => {}
      );
      return;
    }

    it(
      "applies real migrations 0010 + 0041–0047, verifies idempotency, composite FK, cross-user rejection, NULL policy, turn replay idempotency, ON DELETE RESTRICT, and rollback on real PostgreSQL",
      async () => {
        await withAppliedWorkspaceOperationalMigrations(
          process.env,
          migrationsDir,
          async (adminSql, runnerSql) => {
            // A. Inspect physical catalog columns on workspace_private.messages
            const msgCols = await inspectColumns(
              adminSql,
              "workspace_private",
              "messages"
            );
            const colNames = msgCols.map((c) => c.column_name);
            expect(colNames).toContain("operation_id");

            // B. 2nd-application idempotency of 0047
            await expect(
              adminSql.unsafe(migration47Sql)
            ).resolves.toBeDefined();

            // C. Setup seed subjects
            const subjectA = "11111111-1111-4111-8111-111111111111";
            const subjectB = "22222222-2222-4222-8222-222222222222";
            await adminSql`
              INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
              VALUES
                (${subjectA}, 'auth0', 'auth0|test_sub_a'),
                (${subjectB}, 'auth0', 'auth0|test_sub_b')
            `;

            // D. Setup conversations
            const convA = "33333333-3333-4333-8333-333333333331";
            const convB = "44444444-4444-4444-8444-444444444441";
            await adminSql`
              INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
              VALUES
                (${convA}, ${subjectA}, 'general', NULL, 0, 'active'),
                (${convB}, ${subjectB}, 'general', NULL, 0, 'active')
            `;

            // E. Setup real Hermes analysis operations for Subject A and Subject B (honoring exact existing DDL constraints)
            const opA1 = "55555555-5555-4555-8555-555555555551";
            const opA2 = "55555555-5555-4555-8555-555555555552";
            const opB1 = "66666666-6666-4666-8666-666666666661";
            const now = new Date();
            const periodEnd = new Date(now.getTime() + 86400000 * 30);
            const reservedExpiresAt = new Date(now.getTime() + 60000);

            await adminSql`
              INSERT INTO hermes_control.analysis_operations (
                id, subject_id, idempotency_key, record_id, record_version, status,
                platform_cost_status, user_quota_status, units, quota_period_start,
                quota_period_end, reserved_expires_at
              ) VALUES (
                ${opA1}, ${subjectA}, 'idem_key_op_a1', 'RES-2024-001', 1, 'reserved',
                'none', 'reserved', 1, ${now}, ${periodEnd}, ${reservedExpiresAt}
              ), (
                ${opA2}, ${subjectA}, 'idem_key_op_a2', 'RES-2024-002', 1, 'reserved',
                'none', 'reserved', 1, ${now}, ${periodEnd}, ${reservedExpiresAt}
              ), (
                ${opB1}, ${subjectB}, 'idem_key_op_b1', 'RES-2024-003', 1, 'reserved',
                'none', 'reserved', 1, ${now}, ${periodEnd}, ${reservedExpiresAt}
              )
            `;

            // F. Test direct runner denial without SET LOCAL ROLE (42501)
            const unauthMsgId = "77777777-7777-4777-8777-777777777770";
            let unauthErr: unknown;
            try {
              await runnerSql`
                INSERT INTO workspace_private.messages (
                  id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                  key_version, algorithm, nonce, ciphertext, auth_tag, operation_id
                ) VALUES (
                  ${unauthMsgId}, ${subjectA}, ${convA}, 1, 'user', 'active',
                  'v1', 'aes-256-gcm', 'nonce_val', 'cipher_val', 'tag_val', ${opA1}
                )
              `;
            } catch (err) {
              unauthErr = err;
            }
            expect(getPostgresErrorCode(unauthErr)).toBe("42501");

            // G. Valid operational message insertion under workspace_private_runtime (Subject A linking to opA1)
            const msgA1 = "77777777-7777-4777-8777-777777777771";
            await runnerSql.begin(async (tx) => {
              await tx`SET LOCAL ROLE workspace_private_runtime`;
              await tx`
                INSERT INTO workspace_private.messages (
                  id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                  key_version, algorithm, nonce, ciphertext, auth_tag, operation_id
                ) VALUES (
                  ${msgA1}, ${subjectA}, ${convA}, 1, 'user', 'active',
                  'v1', 'aes-256-gcm', 'nonce_1', 'cipher_1', 'tag_1', ${opA1}
                )
              `;
            });

            // H. Valid assistant response turn linking to the SAME operation opA1
            const msgA2 = "77777777-7777-4777-8777-777777777772";
            await runnerSql.begin(async (tx) => {
              await tx`SET LOCAL ROLE workspace_private_runtime`;
              await tx`
                INSERT INTO workspace_private.messages (
                  id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                  key_version, algorithm, nonce, ciphertext, auth_tag, operation_id
                ) VALUES (
                  ${msgA2}, ${subjectA}, ${convA}, 2, 'assistant', 'active',
                  'v1', 'aes-256-gcm', 'nonce_2', 'cipher_2', 'tag_2', ${opA1}
                )
              `;
            });

            // I. Nullability policy: inserting message with operation_id = NULL succeeds
            const msgA3 = "77777777-7777-4777-8777-777777777773";
            await runnerSql.begin(async (tx) => {
              await tx`SET LOCAL ROLE workspace_private_runtime`;
              await tx`
                INSERT INTO workspace_private.messages (
                  id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                  key_version, algorithm, nonce, ciphertext, auth_tag, operation_id
                ) VALUES (
                  ${msgA3}, ${subjectA}, ${convA}, 3, 'user', 'active',
                  'v1', 'aes-256-gcm', 'nonce_3', 'cipher_3', 'tag_3', NULL
                )
              `;
            });

            // J. Cross-user isolation rejection: Subject B message attempting to reference Subject A's opA2
            const msgBInvalid = "88888888-8888-4888-8888-888888888881";
            let crossUserErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                await tx`
                  INSERT INTO workspace_private.messages (
                    id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                    key_version, algorithm, nonce, ciphertext, auth_tag, operation_id
                  ) VALUES (
                    ${msgBInvalid}, ${subjectB}, ${convB}, 1, 'user', 'active',
                    'v1', 'aes-256-gcm', 'nonce_b', 'cipher_b', 'tag_b', ${opA2}
                  )
                `;
              });
            } catch (err) {
              crossUserErr = err;
            }
            expect(getPostgresErrorCode(crossUserErr)).toBe("23503");

            // K. Non-existent operation rejection: referencing unknown operation UUID fails with 23503
            const ghostOpId = "99999999-9999-4999-8999-999999999999";
            const msgGhostOp = "88888888-8888-4888-8888-888888888882";
            let ghostOpErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                await tx`
                  INSERT INTO workspace_private.messages (
                    id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                    key_version, algorithm, nonce, ciphertext, auth_tag, operation_id
                  ) VALUES (
                    ${msgGhostOp}, ${subjectA}, ${convA}, 4, 'user', 'active',
                    'v1', 'aes-256-gcm', 'nonce_g', 'cipher_g', 'tag_g', ${ghostOpId}
                  )
                `;
              });
            } catch (err) {
              ghostOpErr = err;
            }
            expect(getPostgresErrorCode(ghostOpErr)).toBe("23503");

            // L. Turn-level idempotency / duplicate rejection:
            // Attempting to insert a SECOND user message for the same opA1 fails with unique violation 23505 (messages_operation_role_uniq)
            const msgADupUser = "77777777-7777-4777-8777-777777777774";
            let dupUserErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                await tx`
                  INSERT INTO workspace_private.messages (
                    id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                    key_version, algorithm, nonce, ciphertext, auth_tag, operation_id
                  ) VALUES (
                    ${msgADupUser}, ${subjectA}, ${convA}, 5, 'user', 'active',
                    'v1', 'aes-256-gcm', 'nonce_dup', 'cipher_dup', 'tag_dup', ${opA1}
                  )
                `;
              });
            } catch (err) {
              dupUserErr = err;
            }
            expect(getPostgresErrorCode(dupUserErr)).toBe("23505");

            // M. Idempotent replay: Re-querying by (subject_id, idempotency_key) locates opA1 and its linked messages
            const loadedOpRows = await runnerSql.begin(async (tx) => {
              await tx`SET LOCAL ROLE hermes_control_runtime`;
              return await tx`
                SELECT id, subject_id, idempotency_key, status
                FROM hermes_control.analysis_operations
                WHERE subject_id = ${subjectA} AND idempotency_key = 'idem_key_op_a1'
              `;
            });
            expect(loadedOpRows.length).toBe(1);
            const opRow = requireDefined(loadedOpRows[0], "Expected operation row");
            expect(requireStringField(opRow, "id")).toBe(opA1);

            const linkedMessages = await runnerSql.begin(async (tx) => {
              await tx`SET LOCAL ROLE workspace_private_runtime`;
              return await tx`
                SELECT id, message_role, turn_sequence, operation_id
                FROM workspace_private.messages
                WHERE conversation_id = ${convA} AND operation_id = ${opA1}
                ORDER BY turn_sequence ASC
              `;
            });
            expect(linkedMessages.length).toBe(2);
            const msg0 = requireDefined(linkedMessages[0], "Expected message row 0");
            const msg1 = requireDefined(linkedMessages[1], "Expected message row 1");
            expect(requireStringField(msg0, "message_role")).toBe("user");
            expect(requireStringField(msg1, "message_role")).toBe("assistant");

            // N. ON DELETE RESTRICT: Deleting operation with referencing messages is rejected
            let deleteOpErr: unknown;
            try {
              await adminSql`
                DELETE FROM hermes_control.analysis_operations
                WHERE id = ${opA1}
              `;
            } catch (err) {
              deleteOpErr = err;
            }
            expect(getPostgresErrorCode(deleteOpErr)).toBe("23503");

            // O. Intra-transaction rollback verification within implemented scope
            const rollbackOpId = "55555555-5555-4555-8555-555555555559";
            const rollbackMsgId = "77777777-7777-4777-8777-777777777779";
            await runnerSql.begin(async (tx) => {
              await tx`SET LOCAL ROLE hermes_control_runtime`;
              await tx`
                INSERT INTO hermes_control.analysis_operations (
                  id, subject_id, idempotency_key, record_id, record_version, status,
                  platform_cost_status, user_quota_status, units, quota_period_start,
                  quota_period_end, reserved_expires_at
                ) VALUES (
                  ${rollbackOpId}, ${subjectA}, 'idem_rollback_test', 'RES-2024-003', 1, 'reserved',
                  'none', 'reserved', 1, ${now}, ${periodEnd}, ${reservedExpiresAt}
                )
              `;
              await tx`SET LOCAL ROLE workspace_private_runtime`;
              await tx`
                INSERT INTO workspace_private.messages (
                  id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                  key_version, algorithm, nonce, ciphertext, auth_tag, operation_id
                ) VALUES (
                  ${rollbackMsgId}, ${subjectA}, ${convA}, 6, 'user', 'active',
                  'v1', 'aes-256-gcm', 'nonce_r', 'cipher_r', 'tag_r', ${rollbackOpId}
                )
              `;
              // Force transaction failure and rollback
              throw new Error("simulated_abort_for_rollback");
            }).catch(() => {
              // Expected rollback catch
            });

            // Verify neither record persisted
            const verifyOpRows = await adminSql`
              SELECT id FROM hermes_control.analysis_operations WHERE id = ${rollbackOpId}
            `;
            expect(verifyOpRows.length).toBe(0);

            const verifyMsgRows = await adminSql`
              SELECT id FROM workspace_private.messages WHERE id = ${rollbackMsgId}
            `;
            expect(verifyMsgRows.length).toBe(0);
          }
        );
      }
    );
  });
});
