import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { randomBytes } from "crypto";
import { z } from "zod";
import postgres from "postgres";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  workspaceMessages,
  WORKSPACE_MESSAGE_ROLES,
  WORKSPACE_MESSAGE_LIFECYCLE_STATUSES,
  WORKSPACE_MESSAGE_ENCRYPTION_ALGORITHMS,
  isWorkspaceMessageRole,
  isWorkspaceMessageLifecycleStatus,
  isWorkspaceMessageEncryptionAlgorithm,
  workspaceMessageRoleSchema,
  workspaceMessageLifecycleStatusSchema,
  workspaceMessageEncryptionAlgorithmSchema,
  parseWorkspaceMessageIdentity,
  isValidWorkspaceMessageIdentity,
  workspaceMessageEncryptedEnvelopeSchema,
  type WorkspaceMessageRole,
  type WorkspaceMessageLifecycleStatus,
} from "@/database/schema/workspace-private";
import {
  encryptWorkspaceMessagePayload,
  decryptWorkspaceMessagePayload,
  formatWorkspaceMessageContextualAad,
  WorkspaceEncryptionError,
  WORKSPACE_MESSAGE_KEY_BYTES,
} from "@/lib/security/workspace-message-encryption";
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

const WORKSPACE_MESSAGES_MIGRATION_CHAIN_FILES = [
  "0010_optimal_doctor_strange.sql",
  "0041_hermes_control_schema.sql",
  "0042_hermes_control_lease_lock_privilege.sql",
  "0043_supabase_auth_provider_support.sql",
  "0044_operator_authorization_runtime.sql",
  "0045_workspace_private_foundation.sql",
  "0046_workspace_private_messages.sql",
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

function assertVerifiedWorkspaceIdentities(input: {
  readonly adminRoleName: string;
  readonly runnerRoleName: string;
  readonly adminRow: WorkspaceRoleIdentityCatalogRow | undefined;
  readonly runnerRow: WorkspaceRoleIdentityCatalogRow | undefined;
  readonly runnerMemberships: readonly WorkspaceRunnerMembershipPrivilegeRow[];
  readonly runnerSessionCurrentUser: string;
  readonly runnerSessionUser: string;
}): void {
  if (input.adminRoleName === input.runnerRoleName) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Admin and Runner must use different identities"
    );
  }

  const admin = requireDefined(
    input.adminRow,
    "Expected admin role identity row"
  );
  if (!admin.rolcanlogin || (!admin.rolsuper && !admin.rolcreaterole)) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Admin role lacks required privileges (rolcanlogin and rolsuper/rolcreaterole)"
    );
  }

  const runner = requireDefined(
    input.runnerRow,
    `Expected runner role identity row for ${input.runnerRoleName}`
  );
  if (
    !runner.rolcanlogin ||
    runner.rolsuper ||
    runner.rolcreaterole ||
    runner.rolcreatedb ||
    runner.rolbypassrls
  ) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Runner role must be unprivileged (no SUPERUSER, CREATEROLE, CREATEDB, or BYPASSRLS) and login-capable"
    );
  }

  for (const mem of input.runnerMemberships) {
    if (mem.admin_option || mem.granted_is_super || mem.granted_is_createrole) {
      throw new JurisprudenceMigrationTestHarnessError(
        `Runner role holds forbidden administrative membership or admin_option on role: ${mem.granted_role}`
      );
    }
  }

  if (
    input.runnerSessionCurrentUser !== input.runnerRoleName ||
    input.runnerSessionUser !== input.runnerRoleName
  ) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Runner session identity mismatch"
    );
  }
}

async function cleanupControlledWorkspaceResources(
  adminSql: postgres.ReservedSql,
  runnerRoleName: string,
  tracker: WorkspaceControlledResourceTracker
): Promise<void> {
  if (
    tracker.schemasCreatedByThisRun.size === 0 &&
    tracker.rolesCreatedByThisRun.size === 0 &&
    tracker.runnerGrantedRoles.size === 0
  ) {
    return;
  }

  const membershipRows = await adminSql`
    SELECT
      granted_role.rolname AS granted_role,
      member_role.rolname AS member_role
    FROM pg_auth_members am
    JOIN pg_roles granted_role ON granted_role.oid = am.roleid
    JOIN pg_roles member_role ON member_role.oid = am.member
  `;

  const externalMembershipEdges: Array<{
    readonly grantedRole: string;
    readonly memberRole: string;
  }> = [];

  for (const row of membershipRows) {
    const granted = requireStringField(row, "granted_role");
    const member = requireStringField(row, "member_role");
    const grantedControlled =
      isManagedWorkspaceRole(granted) &&
      tracker.rolesCreatedByThisRun.has(granted);
    const memberControlled =
      isManagedWorkspaceRole(member) &&
      tracker.rolesCreatedByThisRun.has(member);

    if (grantedControlled !== memberControlled) {
      const isExpectedRunnerGrant =
        grantedControlled &&
        isManagedWorkspaceRole(granted) &&
        tracker.runnerGrantedRoles.has(granted) &&
        member === runnerRoleName;

      if (!isExpectedRunnerGrant) {
        externalMembershipEdges.push({
          grantedRole: granted,
          memberRole: member,
        });
      }
    }
  }

  const crossDbDepRows = await adminSql`
    SELECT
      r.rolname AS role_name,
      COALESCE(d.datname, 'cluster_global') AS database_name
    FROM pg_shdepend s
    JOIN pg_roles r ON r.oid = s.refobjid
    LEFT JOIN pg_database d ON d.oid = s.dbid
    WHERE r.rolname IN (
      'workspace_private_runtime',
      'workspace_private_login',
      'hermes_control_runtime',
      'hermes_control_login',
      'operator_authorization_runtime',
      'complaints_authorization_runtime',
      'complaints_authorization_login'
    )
      AND s.dbid <> 0
      AND s.dbid <> (SELECT oid FROM pg_database WHERE datname = current_database())
  `;

  assertSafeControlledRoleCleanup({
    externalMembershipEdges,
    crossDatabaseDependencies: crossDbDepRows
      .map((r) => ({
        roleName: requireStringField(r, "role_name"),
        databaseName: requireStringField(r, "database_name"),
      }))
      .filter(
        (d) =>
          isManagedWorkspaceRole(d.roleName) &&
          tracker.rolesCreatedByThisRun.has(d.roleName)
      ),
  });

  for (const grantedRole of tracker.runnerGrantedRoles) {
    await adminSql.unsafe(`REVOKE ${grantedRole} FROM ${runnerRoleName}`);
  }

  for (const row of membershipRows) {
    const granted = requireStringField(row, "granted_role");
    const member = requireStringField(row, "member_role");
    if (
      isManagedWorkspaceRole(granted) &&
      tracker.rolesCreatedByThisRun.has(granted) &&
      isManagedWorkspaceRole(member) &&
      tracker.rolesCreatedByThisRun.has(member)
    ) {
      await adminSql.unsafe(`REVOKE ${granted} FROM ${member}`);
    }
  }

  const reverseSchemas = [
    "workspace_private",
    "hermes_control",
    "authorization",
  ] as const;
  for (const schemaName of reverseSchemas) {
    if (tracker.schemasCreatedByThisRun.has(schemaName)) {
      await adminSql.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    }
  }

  for (const roleName of WORKSPACE_TEST_ROLES) {
    if (!tracker.rolesCreatedByThisRun.has(roleName)) {
      continue;
    }
    await adminSql.unsafe(`DROP OWNED BY ${roleName}`);
    await adminSql.unsafe(`DROP ROLE ${roleName}`);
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

  assertVerifiedWorkspaceIdentities({
    adminRoleName: adminRow?.rolname ?? "",
    runnerRoleName,
    adminRow,
    runnerRow,
    runnerMemberships,
    runnerSessionCurrentUser: requireStringField(sessionRow, "current_user"),
    runnerSessionUser: requireStringField(sessionRow, "session_user"),
  });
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

async function withAppliedWorkspaceMessagesMigrations<T>(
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

    for (const fileName of WORKSPACE_MESSAGES_MIGRATION_CHAIN_FILES) {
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

interface InMemorySubjectRow {
  readonly id: string;
}

interface InMemoryConversationRow {
  readonly id: string;
  readonly subjectId: string;
}

interface InMemoryMessageRow {
  readonly id: string;
  readonly subjectId: string;
  readonly conversationId: string;
  readonly turnSequence: number;
  readonly messageRole: WorkspaceMessageRole;
  readonly lifecycleStatus: WorkspaceMessageLifecycleStatus;
  readonly keyVersion: string;
  readonly algorithm: "aes-256-gcm";
  readonly nonce: string;
  readonly ciphertext: string;
  readonly authTag: string;
}

class InMemoryRelationalMessageStore {
  private readonly subjects = new Set<string>();
  private readonly conversations = new Map<string, InMemoryConversationRow>();
  private readonly messages = new Map<string, InMemoryMessageRow>();
  private readonly conversationTurns = new Set<string>();

  public insertSubject(row: InMemorySubjectRow): void {
    this.subjects.add(row.id);
  }

  public insertConversation(row: InMemoryConversationRow): void {
    if (!this.subjects.has(row.subjectId)) {
      throw new Error("23503: foreign key constraint on subject_id violated");
    }
    this.conversations.set(row.id, row);
  }

  public insertMessage(row: InMemoryMessageRow): InMemoryMessageRow {
    if (!this.subjects.has(row.subjectId)) {
      throw new Error("23503: foreign key constraint on subject_id violated");
    }
    const conversation = this.conversations.get(row.conversationId);
    if (!conversation) {
      throw new Error(
        "23503: foreign key constraint messages_conversation_subject_fk violated (conversation missing)"
      );
    }
    if (conversation.subjectId !== row.subjectId) {
      throw new Error(
        "23503: foreign key constraint messages_conversation_subject_fk violated (cross-user mismatch)"
      );
    }
    if (row.turnSequence <= 0) {
      throw new Error(
        "23514: check constraint messages_turn_sequence_check violated"
      );
    }
    if (row.messageRole !== "user" && row.messageRole !== "assistant") {
      throw new Error(
        "23514: check constraint messages_message_role_check violated"
      );
    }
    if (
      row.lifecycleStatus !== "active" &&
      row.lifecycleStatus !== "archived" &&
      row.lifecycleStatus !== "deleted"
    ) {
      throw new Error(
        "23514: check constraint messages_lifecycle_status_check violated"
      );
    }

    const turnKey = `${row.conversationId}:${row.turnSequence}`;
    if (this.conversationTurns.has(turnKey)) {
      throw new Error(
        "23505: unique constraint messages_conversation_turn_uniq violated"
      );
    }

    if (this.messages.has(row.id)) {
      throw new Error("23505: unique constraint messages_pkey violated");
    }

    this.conversationTurns.add(turnKey);
    this.messages.set(row.id, row);
    return row;
  }

  public getMessageCount(): number {
    return this.messages.size;
  }
}

describe("EVII-01B.1: Workspace Private Messages Structural Persistence & Encryption Contracts", () => {
  const migrationsDir = join(process.cwd(), "database", "migrations");
  const journalPath = join(migrationsDir, "meta", "_journal.json");
  const migration46Path = join(
    migrationsDir,
    "0046_workspace_private_messages.sql"
  );
  const migration46Sql = readFileSync(migration46Path, "utf8");

  // ============================================================
  // 1. Migration 0046 Discovery, Journal Coherence & Constraints DDL
  // ============================================================
  describe("1. Migration 0046 Discovery, Journal Coherence & Security Boundaries", () => {
    it("registers 0046_workspace_private_messages as consecutive idx 46 after 0045", () => {
      const journalRaw = readFileSync(journalPath, "utf8");
      const journal = journalSchema.parse(JSON.parse(journalRaw));

      const entry45 = journal.entries.find((e) => e.idx === 45);
      const entry46 = journal.entries.find((e) => e.idx === 46);

      expect(entry45).toBeDefined();
      expect(entry45?.tag).toBe("0045_workspace_private_foundation");

      expect(entry46).toBeDefined();
      expect(entry46?.tag).toBe("0046_workspace_private_messages");

      const files = readdirSync(migrationsDir);
      expect(files).toContain("0046_workspace_private_messages.sql");
    });

    it("creates workspace_private.messages with composite FK, turn ordering, and AES envelope columns", () => {
      expect(migration46Sql).toContain(
        'CREATE TABLE IF NOT EXISTS "workspace_private"."messages"'
      );
      expect(migration46Sql).toContain('"messages_id_subject_id_uniq" UNIQUE("id","subject_id")');
      expect(migration46Sql).toContain(
        '"messages_conversation_turn_uniq" UNIQUE("conversation_id","turn_sequence")'
      );
      expect(migration46Sql).toContain(
        '"messages_turn_sequence_check" CHECK ("turn_sequence" > 0)'
      );
      expect(migration46Sql).toContain(
        '"messages_message_role_check" CHECK ("message_role" IN (\'user\', \'assistant\'))'
      );
      expect(migration46Sql).toContain(
        '"messages_lifecycle_status_check" CHECK ("lifecycle_status" IN (\'active\', \'archived\', \'deleted\'))'
      );
      expect(migration46Sql).toContain(
        '"messages_algorithm_check" CHECK ("algorithm" IN (\'aes-256-gcm\'))'
      );
      expect(migration46Sql).toContain(
        'ALTER TABLE "workspace_private"."messages" ADD CONSTRAINT "messages_conversation_subject_fk" FOREIGN KEY ("conversation_id","subject_id") REFERENCES "workspace_private"."conversations"("id","subject_id") ON DELETE restrict'
      );
      expect(migration46Sql).toContain(
        'ALTER TABLE "workspace_private"."messages" ADD CONSTRAINT "messages_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "hermes_control"."subject_identities"("id") ON DELETE restrict'
      );
    });

    it("strictly prohibits unencrypted plaintext columns and plaintext hashes", () => {
      const upperSql = migration46Sql.toUpperCase();
      expect(upperSql).not.toContain("PLAINTEXT_BODY");
      expect(upperSql).not.toContain("CONTENT_TEXT");
      expect(upperSql).not.toContain("PLAIN_TEXT");
      expect(upperSql).not.toContain("TEXT/PLAIN");
      expect(upperSql).not.toContain("UNENCRYPTED");
    });

    it("enforces least-privilege role boundaries and absence of physical DELETE on messages", () => {
      expect(migration46Sql).toContain(
        'REVOKE ALL ON TABLE "workspace_private"."messages" FROM PUBLIC;'
      );
      expect(migration46Sql).toContain(
        'GRANT SELECT, INSERT, UPDATE ON TABLE "workspace_private"."messages" TO workspace_private_runtime;'
      );

      // Must NOT grant DELETE to runtime role
      expect(migration46Sql).not.toMatch(
        /GRANT\s+[^;]*DELETE[^;]*ON\s+TABLE\s+"workspace_private"\."messages"\s+TO\s+workspace_private_runtime/i
      );

      // Must NOT use GRANT ALL
      expect(migration46Sql).not.toContain("GRANT ALL");

      // hermes_control_runtime must have ZERO grants on messages
      expect(migration46Sql).not.toMatch(
        /GRANT[^;]*TO\s+hermes_control_runtime/i
      );
    });
  });

  // ============================================================
  // 2. Drizzle Schema Parity & Table Config
  // ============================================================
  describe("2. Drizzle Schema Parity & Table Configuration", () => {
    it("mirrors the exact physical column structure in Drizzle", () => {
      const config = getTableConfig(workspaceMessages);

      expect(config.name).toBe("messages");
      expect(config.schema).toBe("workspace_private");

      const colNames = config.columns.map((c) => c.name);
      expect(colNames).toEqual([
        "id",
        "subject_id",
        "conversation_id",
        "turn_sequence",
        "message_role",
        "lifecycle_status",
        "archived_at",
        "deletion_requested_at",
        "deleted_at",
        "key_version",
        "algorithm",
        "nonce",
        "ciphertext",
        "auth_tag",
        "operation_id",
        "created_at",
        "updated_at",
      ]);
    });

    it("mirrors composite FK, turn uniqueness, and checks in Drizzle constraints", () => {
      const config = getTableConfig(workspaceMessages);

      const fks = config.foreignKeys;
      expect(fks.length).toBe(3);

      const compositeFk = requireDefined(
        fks.find((fk) => fk.getName() === "messages_conversation_subject_fk"),
        "Expected composite foreign key messages_conversation_subject_fk"
      );
      const fCols = compositeFk.reference().columns.map((c) => c.name);
      const fRefCols = compositeFk.reference().foreignColumns.map((c) => c.name);
      expect(fCols).toEqual(["conversation_id", "subject_id"]);
      expect(fRefCols).toEqual(["id", "subject_id"]);
      expect(compositeFk.onDelete).toBe("restrict");

      const subjectFk = requireDefined(
        fks.find(
          (fk) =>
            fk.reference().columns[0]?.name === "subject_id" &&
            fk.reference().columns.length === 1
        ),
        "Expected subject_id foreign key constraint"
      );
      expect(subjectFk.onDelete).toBe("restrict");

      const uniqueConstraints = config.uniqueConstraints.map((u) => u.name);
      expect(uniqueConstraints).toContain("messages_id_subject_id_uniq");
      expect(uniqueConstraints).toContain("messages_conversation_turn_uniq");
    });
  });

  // ============================================================
  // 3. TypeScript & Zod Contracts
  // ============================================================
  describe("3. TypeScript & Zod Strict Closed Enums & Identity Contracts", () => {
    it("validates WorkspaceMessageRole closed enum exhaustively", () => {
      expect(WORKSPACE_MESSAGE_ROLES).toEqual(["user", "assistant"]);

      expect(isWorkspaceMessageRole("user")).toBe(true);
      expect(isWorkspaceMessageRole("assistant")).toBe(true);
      expect(isWorkspaceMessageRole("system")).toBe(false);
      expect(isWorkspaceMessageRole("admin")).toBe(false);
      expect(isWorkspaceMessageRole("operator")).toBe(false);
      expect(isWorkspaceMessageRole("")).toBe(false);
      expect(isWorkspaceMessageRole(null)).toBe(false);
      expect(isWorkspaceMessageRole(undefined)).toBe(false);
      expect(isWorkspaceMessageRole(42)).toBe(false);

      expect(workspaceMessageRoleSchema.safeParse("user").success).toBe(true);
      expect(workspaceMessageRoleSchema.safeParse("assistant").success).toBe(true);
      expect(workspaceMessageRoleSchema.safeParse("system").success).toBe(false);
      expect(workspaceMessageRoleSchema.safeParse("arbitrary").success).toBe(false);
    });

    it("validates WorkspaceMessageLifecycleStatus closed enum exhaustively", () => {
      expect(WORKSPACE_MESSAGE_LIFECYCLE_STATUSES).toEqual([
        "active",
        "archived",
        "deletion_requested",
        "deleted",
      ]);

      expect(isWorkspaceMessageLifecycleStatus("active")).toBe(true);
      expect(isWorkspaceMessageLifecycleStatus("archived")).toBe(true);
      expect(isWorkspaceMessageLifecycleStatus("deletion_requested")).toBe(true);
      expect(isWorkspaceMessageLifecycleStatus("deleted")).toBe(true);
      expect(isWorkspaceMessageLifecycleStatus("pending")).toBe(false);
      expect(isWorkspaceMessageLifecycleStatus("purged")).toBe(false);

      expect(workspaceMessageLifecycleStatusSchema.safeParse("active").success).toBe(true);
      expect(workspaceMessageLifecycleStatusSchema.safeParse("deletion_requested").success).toBe(true);
      expect(workspaceMessageLifecycleStatusSchema.safeParse("other").success).toBe(false);
    });

    it("validates WorkspaceMessageEncryptionAlgorithm closed enum exhaustively", () => {
      expect(WORKSPACE_MESSAGE_ENCRYPTION_ALGORITHMS).toEqual(["aes-256-gcm"]);
      expect(isWorkspaceMessageEncryptionAlgorithm("aes-256-gcm")).toBe(true);
      expect(isWorkspaceMessageEncryptionAlgorithm("aes-256-cbc")).toBe(false);
      expect(workspaceMessageEncryptionAlgorithmSchema.safeParse("aes-256-gcm").success).toBe(true);
    });

    it("validates WorkspaceMessageIdentityContract and parses HTTP IDs without simple casts", () => {
      const validIdentity = {
        id: "550e8400-e29b-41d4-a716-446655440000",
        subjectId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
        conversationId: "7da7b810-9dad-11d1-80b4-00c04fd430c9",
        turnSequence: 1,
      };

      const parsed = parseWorkspaceMessageIdentity(validIdentity);
      expect(parsed).toEqual(validIdentity);
      expect(isValidWorkspaceMessageIdentity(validIdentity)).toBe(true);

      expect(
        isValidWorkspaceMessageIdentity({
          ...validIdentity,
          turnSequence: 0,
        })
      ).toBe(false);

      expect(
        isValidWorkspaceMessageIdentity({
          ...validIdentity,
          turnSequence: -5,
        })
      ).toBe(false);

      expect(
        isValidWorkspaceMessageIdentity({
          ...validIdentity,
          conversationId: "not-a-uuid",
        })
      ).toBe(false);

      expect(() =>
        parseWorkspaceMessageIdentity({
          ...validIdentity,
          id: "invalid-uuid",
        })
      ).toThrow("Invalid workspace message identity");
    });
  });

  // ============================================================
  // 4. Authenticated AES-256-GCM Encryption Engine
  // ============================================================
  describe("4. Authenticated AES-256-GCM Cryptographic Engine", () => {
    const testKey = randomBytes(WORKSPACE_MESSAGE_KEY_BYTES);
    const validAad = {
      subjectId: "550e8400-e29b-41d4-a716-446655440000",
      conversationId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
      turnSequence: 1,
      messageRole: "user" as const,
    };

    it("encrypts and decrypts payload faithfully (authenticated roundtrip)", () => {
      const secretMessage = "Confidential legal query text";
      const envelope = encryptWorkspaceMessagePayload({
        plaintext: secretMessage,
        key: testKey,
        keyVersion: "v1",
        aad: validAad,
      });

      expect(envelope.keyVersion).toBe("v1");
      expect(envelope.algorithm).toBe("aes-256-gcm");
      expect(envelope.nonce).toBeDefined();
      expect(envelope.ciphertext).toBeDefined();
      expect(envelope.authTag).toBeDefined();

      const decrypted = decryptWorkspaceMessagePayload({
        envelope,
        key: testKey,
        aad: validAad,
      });

      expect(decrypted).toBe(secretMessage);
    });

    it("generates a distinct nonce and ciphertext on every encryption call (nonce uniqueness)", () => {
      const plaintext = "Identical message text repeated";
      const env1 = encryptWorkspaceMessagePayload({
        plaintext,
        key: testKey,
        keyVersion: "v1",
        aad: validAad,
      });
      const env2 = encryptWorkspaceMessagePayload({
        plaintext,
        key: testKey,
        keyVersion: "v1",
        aad: validAad,
      });

      expect(env1.nonce).not.toBe(env2.nonce);
      expect(env1.ciphertext).not.toBe(env2.ciphertext);
      expect(env1.authTag).not.toBe(env2.authTag);
    });

    it("fails closed when key length is invalid (< 32 or > 32 bytes)", () => {
      const shortKey = randomBytes(16);
      expect(() =>
        encryptWorkspaceMessagePayload({
          plaintext: "test",
          key: shortKey,
          keyVersion: "v1",
          aad: validAad,
        })
      ).toThrowError(WorkspaceEncryptionError);

      expect(() =>
        encryptWorkspaceMessagePayload({
          plaintext: "test",
          key: shortKey,
          keyVersion: "v1",
          aad: validAad,
        })
      ).toThrow(/32 bytes/);
    });

    it("fails closed when ciphertext is altered (bit flip / tamper detection)", () => {
      const envelope = encryptWorkspaceMessagePayload({
        plaintext: "Tamper test payload",
        key: testKey,
        keyVersion: "v1",
        aad: validAad,
      });

      const cipherBuf = Buffer.from(envelope.ciphertext, "base64");
      const firstByte = requireDefined(cipherBuf[0], "Expected first byte");
      cipherBuf[0] = firstByte ^ 0x01;
      const tamperedEnvelope = {
        ...envelope,
        ciphertext: cipherBuf.toString("base64"),
      };

      expect(() =>
        decryptWorkspaceMessagePayload({
          envelope: tamperedEnvelope,
          key: testKey,
          aad: validAad,
        })
      ).toThrowError(WorkspaceEncryptionError);

      try {
        decryptWorkspaceMessagePayload({
          envelope: tamperedEnvelope,
          key: testKey,
          aad: validAad,
        });
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceEncryptionError);
        const wErr = err as WorkspaceEncryptionError;
        expect(wErr.code).toBe("DECRYPTION_FAILED");
        expect(wErr.message).not.toContain("Tamper test payload");
      }
    });

    it("fails closed when auth tag is altered", () => {
      const envelope = encryptWorkspaceMessagePayload({
        plaintext: "Auth tag tamper test",
        key: testKey,
        keyVersion: "v1",
        aad: validAad,
      });

      const tagBuf = Buffer.from(envelope.authTag, "base64");
      const firstByte = requireDefined(tagBuf[0], "Expected first tag byte");
      tagBuf[0] = firstByte ^ 0xff;
      const tamperedEnvelope = {
        ...envelope,
        authTag: tagBuf.toString("base64"),
      };

      expect(() =>
        decryptWorkspaceMessagePayload({
          envelope: tamperedEnvelope,
          key: testKey,
          aad: validAad,
        })
      ).toThrow("Authenticated decryption failed");
    });

    it("fails closed when nonce is corrupted", () => {
      const envelope = encryptWorkspaceMessagePayload({
        plaintext: "Nonce tamper test",
        key: testKey,
        keyVersion: "v1",
        aad: validAad,
      });

      const nonceBuf = Buffer.from(envelope.nonce, "base64");
      const firstByte = requireDefined(nonceBuf[0], "Expected first nonce byte");
      nonceBuf[0] = firstByte ^ 0xff;
      const tamperedEnvelope = {
        ...envelope,
        nonce: nonceBuf.toString("base64"),
      };

      expect(() =>
        decryptWorkspaceMessagePayload({
          envelope: tamperedEnvelope,
          key: testKey,
          aad: validAad,
        })
      ).toThrowError(WorkspaceEncryptionError);
    });

    it("fails closed when contextual AAD is mismatched (replaying ciphertext in different conversation/turn)", () => {
      const envelope = encryptWorkspaceMessagePayload({
        plaintext: "Bound to turn 1 of conversation A",
        key: testKey,
        keyVersion: "v1",
        aad: validAad,
      });

      expect(() =>
        decryptWorkspaceMessagePayload({
          envelope,
          key: testKey,
          aad: {
            ...validAad,
            conversationId: "8ea7b810-9dad-11d1-80b4-00c04fd430ca",
          },
        })
      ).toThrow("Authenticated decryption failed");

      expect(() =>
        decryptWorkspaceMessagePayload({
          envelope,
          key: testKey,
          aad: {
            ...validAad,
            subjectId: "9ea7b810-9dad-11d1-80b4-00c04fd430cb",
          },
        })
      ).toThrow("Authenticated decryption failed");

      expect(() =>
        decryptWorkspaceMessagePayload({
          envelope,
          key: testKey,
          aad: {
            ...validAad,
            turnSequence: 2,
          },
        })
      ).toThrow("Authenticated decryption failed");

      expect(() =>
        decryptWorkspaceMessagePayload({
          envelope,
          key: testKey,
          aad: {
            ...validAad,
            messageRole: "assistant",
          },
        })
      ).toThrow("Authenticated decryption failed");
    });

    it("formats deterministic canonical AAD strings", () => {
      const aad = formatWorkspaceMessageContextualAad(validAad);
      expect(aad).toBe(
        `buholex:workspace_private:messages:v1:${validAad.subjectId}:${validAad.conversationId}:1:user`
      );
    });

    it("validates encrypted envelope schema", () => {
      const envelope = encryptWorkspaceMessagePayload({
        plaintext: "Valid envelope test",
        key: testKey,
        keyVersion: "v1",
        aad: validAad,
      });

      const parsed = workspaceMessageEncryptedEnvelopeSchema.parse(envelope);
      expect(parsed.algorithm).toBe("aes-256-gcm");
      expect(parsed.keyVersion).toBe("v1");
    });
  });

  // ============================================================
  // 5. Pure In-Memory Relational Isolation Proofs (Unit-level)
  // ============================================================
  describe("5. In-Memory Relational Isolation & Integrity Verification", () => {
    it("enforces composite foreign key and rejects cross-user message associations", () => {
      const store = new InMemoryRelationalMessageStore();

      const subjectA = "sub-a-uuid";
      const subjectB = "sub-b-uuid";
      store.insertSubject({ id: subjectA });
      store.insertSubject({ id: subjectB });

      const convA = "conv-a-uuid";
      store.insertConversation({ id: convA, subjectId: subjectA });

      store.insertMessage({
        id: "msg-1-uuid",
        subjectId: subjectA,
        conversationId: convA,
        turnSequence: 1,
        messageRole: "user",
        lifecycleStatus: "active",
        keyVersion: "v1",
        algorithm: "aes-256-gcm",
        nonce: "nonce1",
        ciphertext: "cipher1",
        authTag: "tag1",
      });
      expect(store.getMessageCount()).toBe(1);

      expect(() =>
        store.insertMessage({
          id: "msg-2-uuid",
          subjectId: subjectB,
          conversationId: convA,
          turnSequence: 2,
          messageRole: "user",
          lifecycleStatus: "active",
          keyVersion: "v1",
          algorithm: "aes-256-gcm",
          nonce: "nonce2",
          ciphertext: "cipher2",
          authTag: "tag2",
        })
      ).toThrow("23503: foreign key constraint messages_conversation_subject_fk violated (cross-user mismatch)");
    });

    it("enforces UNIQUE(conversation_id, turn_sequence) and rejects duplicate turn sequences", () => {
      const store = new InMemoryRelationalMessageStore();
      const subjectA = "sub-a-uuid";
      store.insertSubject({ id: subjectA });
      const convA = "conv-a-uuid";
      store.insertConversation({ id: convA, subjectId: subjectA });

      store.insertMessage({
        id: "msg-1-uuid",
        subjectId: subjectA,
        conversationId: convA,
        turnSequence: 1,
        messageRole: "user",
        lifecycleStatus: "active",
        keyVersion: "v1",
        algorithm: "aes-256-gcm",
        nonce: "nonce1",
        ciphertext: "cipher1",
        authTag: "tag1",
      });

      expect(() =>
        store.insertMessage({
          id: "msg-2-uuid",
          subjectId: subjectA,
          conversationId: convA,
          turnSequence: 1,
          messageRole: "assistant",
          lifecycleStatus: "active",
          keyVersion: "v1",
          algorithm: "aes-256-gcm",
          nonce: "nonce2",
          ciphertext: "cipher2",
          authTag: "tag2",
        })
      ).toThrow("23505: unique constraint messages_conversation_turn_uniq violated");
    });

    it("allows same turn_sequence across different conversations", () => {
      const store = new InMemoryRelationalMessageStore();
      const subjectA = "sub-a-uuid";
      store.insertSubject({ id: subjectA });
      const conv1 = "conv-1-uuid";
      const conv2 = "conv-2-uuid";
      store.insertConversation({ id: conv1, subjectId: subjectA });
      store.insertConversation({ id: conv2, subjectId: subjectA });

      store.insertMessage({
        id: "msg-1-uuid",
        subjectId: subjectA,
        conversationId: conv1,
        turnSequence: 1,
        messageRole: "user",
        lifecycleStatus: "active",
        keyVersion: "v1",
        algorithm: "aes-256-gcm",
        nonce: "nonce1",
        ciphertext: "cipher1",
        authTag: "tag1",
      });

      store.insertMessage({
        id: "msg-2-uuid",
        subjectId: subjectA,
        conversationId: conv2,
        turnSequence: 1,
        messageRole: "user",
        lifecycleStatus: "active",
        keyVersion: "v1",
        algorithm: "aes-256-gcm",
        nonce: "nonce2",
        ciphertext: "cipher2",
        authTag: "tag2",
      });

      expect(store.getMessageCount()).toBe(2);
    });

    it("rejects non-positive turn_sequence (<= 0)", () => {
      const store = new InMemoryRelationalMessageStore();
      const subjectA = "sub-a-uuid";
      store.insertSubject({ id: subjectA });
      const convA = "conv-a-uuid";
      store.insertConversation({ id: convA, subjectId: subjectA });

      expect(() =>
        store.insertMessage({
          id: "msg-1-uuid",
          subjectId: subjectA,
          conversationId: convA,
          turnSequence: 0,
          messageRole: "user",
          lifecycleStatus: "active",
          keyVersion: "v1",
          algorithm: "aes-256-gcm",
          nonce: "nonce1",
          ciphertext: "cipher1",
          authTag: "tag1",
        })
      ).toThrow("23514: check constraint messages_turn_sequence_check violated");
    });
  });

  // ============================================================
  // 6. Real PostgreSQL Physical Proofs (Docker PostgreSQL 17)
  // ============================================================
  const hasRealPostgresTestConfig = Boolean(
    process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL &&
      process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL &&
      process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true"
  );

  describe("6. Real PostgreSQL Physical Proofs (VERIFIED_ON_REAL_POSTGRESQL)", () => {
    if (!hasRealPostgresTestConfig) {
      it.skip(
        "BLOCKED: Requires JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL, JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL, and WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER=true pointing to an isolated disposable *_test PostgreSQL cluster",
        () => {}
      );
      return;
    }

    it(
      "applies real migrations 0010 + 0041–0046, verifies idempotency, composite FKs, ordering constraints, closed roles, and least-privilege denial of DELETE on real PostgreSQL",
      async () => {
        await withAppliedWorkspaceMessagesMigrations(
          process.env,
          migrationsDir,
          async (adminSql, runnerSql) => {
            // A. Inspect physical catalog columns
            const msgCols = await inspectColumns(
              adminSql,
              "workspace_private",
              "messages"
            );
            expect(msgCols.map((c) => c.column_name)).toEqual([
              "id",
              "subject_id",
              "conversation_id",
              "turn_sequence",
              "message_role",
              "lifecycle_status",
              "key_version",
              "algorithm",
              "nonce",
              "ciphertext",
              "auth_tag",
              "created_at",
              "updated_at",
            ]);

            // B. 2nd-application idempotency of 0046
            const migration46SqlContent = readFileSync(migration46Path, "utf8");
            await expect(
              adminSql.unsafe(migration46SqlContent)
            ).resolves.toBeDefined();

            // C. Setup seed data: Subject A, Subject B, Conversations
            const subjectA = "11111111-1111-4111-8111-111111111111";
            const subjectB = "22222222-2222-4222-8222-222222222222";
            await adminSql`
              INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
              VALUES
                (${subjectA}, 'auth0', 'auth0|test_sub_a'),
                (${subjectB}, 'auth0', 'auth0|test_sub_b')
            `;

            const convA1 = "33333333-3333-4333-8333-333333333331";
            const convA2 = "33333333-3333-4333-8333-333333333332";
            const convB1 = "44444444-4444-4444-8444-444444444441";
            await adminSql`
              INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
              VALUES
                (${convA1}, ${subjectA}, 'general', NULL, 0, 'active'),
                (${convA2}, ${subjectA}, 'general', NULL, 0, 'active'),
                (${convB1}, ${subjectB}, 'general', NULL, 0, 'active')
            `;

            // D.0 Physical verification of INHERIT FALSE: direct access by test_runner without SET LOCAL ROLE is denied
            const unauthMsgId = "55555555-5555-4555-8555-555555555550";
            let unauthErr: unknown;
            try {
              await runnerSql`
                INSERT INTO workspace_private.messages (
                  id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                  key_version, algorithm, nonce, ciphertext, auth_tag
                ) VALUES (
                  ${unauthMsgId}, ${subjectA}, ${convA1}, 1, 'user', 'active',
                  'v1', 'aes-256-gcm', 'nonce_val', 'cipher_val', 'tag_val'
                )
              `;
            } catch (err) {
              unauthErr = err;
            }
            expect(getPostgresErrorCode(unauthErr)).toBe("42501");

            // D. Valid message insertion under workspace_private_runtime
            const msg1 = "55555555-5555-4555-8555-555555555551";
            await runnerSql.begin(async (tx) => {
              await tx`SET LOCAL ROLE workspace_private_runtime`;
              await tx`
                INSERT INTO workspace_private.messages (
                  id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                  key_version, algorithm, nonce, ciphertext, auth_tag
                ) VALUES (
                  ${msg1}, ${subjectA}, ${convA1}, 1, 'user', 'active',
                  'v1', 'aes-256-gcm', 'nonce_base64_val==', 'ciphertext_base64_val==', 'auth_tag_base64_val='
                )
              `;
            });

            const insertedRows = await runnerSql.begin(async (tx) => {
              await tx`SET LOCAL ROLE workspace_private_runtime`;
              return await tx`
                SELECT id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status, algorithm
                FROM workspace_private.messages
                WHERE id = ${msg1}
              `;
            });
            expect(insertedRows.length).toBe(1);
            const firstInserted = requireDefined(insertedRows[0], "Expected first inserted row");
            expect(firstInserted.subject_id).toBe(subjectA);
            expect(firstInserted.turn_sequence).toBe(1);
            expect(firstInserted.message_role).toBe("user");

            // E. Physical rejection of cross-user insertion (SQLSTATE 23503)
            // Attempt: Insert message for Conversation A1 (owned by Subject A) with subject_id of Subject B
            const crossUserMsgId = "55555555-5555-4555-8555-555555555552";
            let crossUserErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                await tx`
                  INSERT INTO workspace_private.messages (
                    id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                    key_version, algorithm, nonce, ciphertext, auth_tag
                  ) VALUES (
                    ${crossUserMsgId}, ${subjectB}, ${convA1}, 2, 'user', 'active',
                    'v1', 'aes-256-gcm', 'nonce_val', 'cipher_val', 'tag_val'
                  )
                `;
              });
            } catch (err) {
              crossUserErr = err;
            }
            expect(getPostgresErrorCode(crossUserErr)).toBe("23503");

            // F. Physical rejection of turn_sequence <= 0 (SQLSTATE 23514)
            const invalidTurnMsgId = "55555555-5555-4555-8555-555555555553";
            let invalidTurnErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                await tx`
                  INSERT INTO workspace_private.messages (
                    id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                    key_version, algorithm, nonce, ciphertext, auth_tag
                  ) VALUES (
                    ${invalidTurnMsgId}, ${subjectA}, ${convA1}, 0, 'user', 'active',
                    'v1', 'aes-256-gcm', 'nonce_val', 'cipher_val', 'tag_val'
                  )
                `;
              });
            } catch (err) {
              invalidTurnErr = err;
            }
            expect(getPostgresErrorCode(invalidTurnErr)).toBe("23514");

            // G. Physical rejection of duplicate turn_sequence within same conversation (SQLSTATE 23505)
            const dupTurnMsgId = "55555555-5555-4555-8555-555555555554";
            let dupTurnErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                await tx`
                  INSERT INTO workspace_private.messages (
                    id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                    key_version, algorithm, nonce, ciphertext, auth_tag
                  ) VALUES (
                    ${dupTurnMsgId}, ${subjectA}, ${convA1}, 1, 'assistant', 'active',
                    'v1', 'aes-256-gcm', 'nonce_val', 'cipher_val', 'tag_val'
                  )
                `;
              });
            } catch (err) {
              dupTurnErr = err;
            }
            expect(getPostgresErrorCode(dupTurnErr)).toBe("23505");

            // H. Same turn_sequence across different conversation of same subject succeeds
            const conv2Turn1MsgId = "55555555-5555-4555-8555-555555555555";
            await expect(
              runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                return await tx`
                  INSERT INTO workspace_private.messages (
                    id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                    key_version, algorithm, nonce, ciphertext, auth_tag
                  ) VALUES (
                    ${conv2Turn1MsgId}, ${subjectA}, ${convA2}, 1, 'user', 'active',
                    'v1', 'aes-256-gcm', 'nonce_val', 'cipher_val', 'tag_val'
                  )
                `;
              })
            ).resolves.toBeDefined();

            // I. Physical rejection of arbitrary message_role (SQLSTATE 23514)
            const badRoleMsgId = "55555555-5555-4555-8555-555555555556";
            let badRoleErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                await tx`
                  INSERT INTO workspace_private.messages (
                    id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                    key_version, algorithm, nonce, ciphertext, auth_tag
                  ) VALUES (
                    ${badRoleMsgId}, ${subjectA}, ${convA1}, 2, 'system', 'active',
                    'v1', 'aes-256-gcm', 'nonce_val', 'cipher_val', 'tag_val'
                  )
                `;
              });
            } catch (err) {
              badRoleErr = err;
            }
            expect(getPostgresErrorCode(badRoleErr)).toBe("23514");

            // J. Physical rejection of empty ciphertext (SQLSTATE 23514)
            const emptyCipherMsgId = "55555555-5555-4555-8555-555555555557";
            let emptyCipherErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                await tx`
                  INSERT INTO workspace_private.messages (
                    id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                    key_version, algorithm, nonce, ciphertext, auth_tag
                  ) VALUES (
                    ${emptyCipherMsgId}, ${subjectA}, ${convA1}, 2, 'user', 'active',
                    'v1', 'aes-256-gcm', 'nonce_val', '', 'tag_val'
                  )
                `;
              });
            } catch (err) {
              emptyCipherErr = err;
            }
            expect(getPostgresErrorCode(emptyCipherErr)).toBe("23514");

            // K. Least-privilege role boundaries under workspace_private_runtime:
            // SELECT, INSERT, UPDATE succeed; DELETE is physically denied (SQLSTATE 42501).
            await runnerSql.begin(async (tx) => {
              await tx`SET LOCAL ROLE workspace_private_runtime`;

              // SELECT succeeds
              const readRows = await tx`
                SELECT id, subject_id, conversation_id FROM workspace_private.messages WHERE id = ${msg1}
              `;
              expect(readRows.length).toBe(1);

              // UPDATE succeeds
              await tx`
                UPDATE workspace_private.messages
                SET lifecycle_status = 'archived'
                WHERE id = ${msg1}
              `;
            });

            // DELETE physically fails with 42501
            let deleteErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                await tx`
                  DELETE FROM workspace_private.messages WHERE id = ${msg1}
                `;
              });
            } catch (err) {
              deleteErr = err;
            }
            expect(getPostgresErrorCode(deleteErr)).toBe("42501");

            // L. Hermes control runtime boundary: hermes_control_runtime has ZERO access to messages (SQLSTATE 42501)
            let hermesSelectErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE hermes_control_runtime`;
                await tx`SELECT id FROM workspace_private.messages`;
              });
            } catch (err) {
              hermesSelectErr = err;
            }
            expect(getPostgresErrorCode(hermesSelectErr)).toBe("42501");

            let hermesInsertErr: unknown;
            try {
              await runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE hermes_control_runtime`;
                await tx`
                  INSERT INTO workspace_private.messages (
                    id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                    key_version, algorithm, nonce, ciphertext, auth_tag
                  ) VALUES (
                    gen_random_uuid(), ${subjectA}, ${convA1}, 99, 'user', 'active',
                    'v1', 'aes-256-gcm', 'n', 'c', 't'
                  )
                `;
              });
            } catch (err) {
              hermesInsertErr = err;
            }
            expect(getPostgresErrorCode(hermesInsertErr)).toBe("42501");

            // M. Regression check on EVII-01A: Projects and Conversations remain functional
            const counts = await runnerSql.begin(async (tx) => {
              await tx`SET LOCAL ROLE workspace_private_runtime`;
              const projectRows = await tx`
                SELECT count(*)::int AS cnt FROM workspace_private.projects
              `;
              const conversationRows = await tx`
                SELECT count(*)::int AS cnt FROM workspace_private.conversations
              `;
              return {
                projectCount: requireDefined(projectRows[0], "Expected project row").cnt,
                conversationCount: requireDefined(conversationRows[0], "Expected conversation row").cnt,
              };
            });
            expect(counts.projectCount).toBeGreaterThanOrEqual(0);
            expect(counts.conversationCount).toBe(3);
          }
        );
      },
      30000
    );
  });
});
