import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { z } from "zod";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@/database/schema";
import {
  workspacePrivateSchema,
  workspaceProjects,
  workspaceConversations,
  WORKSPACE_LIFECYCLE_STATUSES,
  WORKSPACE_CONVERSATION_SCOPE_KINDS,
  WORKSPACE_TX1_EXECUTION_STEPS,
  isWorkspaceLifecycleStatus,
  isWorkspaceConversationScopeKind,
  isValidWorkspaceConversationScope,
  assertValidWorkspaceConversationScope,
  executeWorkspaceTx1AtomicSequence,
  type WorkspaceLifecycleStatus,
  type WorkspaceConversationScopeKind,
  type WorkspaceTx1GeneratedIds,
  type WorkspaceTx1InsertedOperation,
  type WorkspaceTx1InsertedReferencingRecord,
  type WorkspaceTx1CapacityReservation,
} from "@/database/schema/workspace-private";
import { subjectIdentities } from "@/database/schema/hermes-control";
import {
  withWorkspacePrivateRole,
  type WorkspacePrivateRoleDatabaseScope,
  type WorkspacePrivateRoleTransactionScope,
} from "@/database/roles";
import { readWorkspacePrivateDatabaseConfig } from "@/database/config";
import {
  JurisprudenceMigrationTestHarnessError,
  validateTestDatabaseUrl,
  validateAdminDatabaseUrl,
  inspectColumns,
  inspectForeignKeys,
  requireDefined,
  requireStringField,
} from "./helpers/jurisprudence-migration-harness";

export const TX1_TX3_CROSS_SCHEMA_RUNTIME_STATUS =
  "DESIGN_PENDING / NOT_PHYSICALLY_VERIFIED" as const;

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

interface InMemorySubjectRow {
  readonly id: string;
  readonly provider: "auth0" | "supabase";
  readonly providerSubjectId: string;
}

interface InMemoryProjectRow {
  readonly id: string;
  readonly subjectId: string;
  readonly lifecycleStatus: WorkspaceLifecycleStatus;
}

interface InMemoryConversationRow {
  readonly id: string;
  readonly subjectId: string;
  readonly scopeKind: WorkspaceConversationScopeKind;
  readonly projectId: string | null;
  readonly lastTurnSequence: number;
  readonly lifecycleStatus: WorkspaceLifecycleStatus;
}

interface InMemoryOperationRow {
  readonly id: string;
  readonly subjectId: string;
}

interface InMemoryReferencingTurnRow {
  readonly id: string;
  readonly operationId: string;
  readonly subjectId: string;
  readonly conversationId: string;
}

/**
 * Deterministic in-memory relational constraint verifier for unit-level contract tests
 * (TESTED_WITH_MOCKS). Physical PostgreSQL verification is strictly separated in Block F.
 */
class WorkspaceRelationalConstraintStore {
  private subjects = new Map<string, InMemorySubjectRow>();
  private projects = new Map<string, InMemoryProjectRow>();
  private conversations = new Map<string, InMemoryConversationRow>();
  private operations = new Map<string, InMemoryOperationRow>();
  private turns = new Map<string, InMemoryReferencingTurnRow>();
  private reservedUnitsBySubject = new Map<string, number>();

  public async runTransaction<T>(work: () => Promise<T>): Promise<T> {
    const subjectsSnap = new Map(this.subjects);
    const projectsSnap = new Map(this.projects);
    const conversationsSnap = new Map(this.conversations);
    const operationsSnap = new Map(this.operations);
    const turnsSnap = new Map(this.turns);
    const reservedSnap = new Map(this.reservedUnitsBySubject);

    try {
      return await work();
    } catch (err) {
      this.subjects = subjectsSnap;
      this.projects = projectsSnap;
      this.conversations = conversationsSnap;
      this.operations = operationsSnap;
      this.turns = turnsSnap;
      this.reservedUnitsBySubject = reservedSnap;
      throw err;
    }
  }

  public insertSubject(row: InMemorySubjectRow): void {
    if (this.subjects.has(row.id)) {
      throw new Error(
        "23505: duplicate key value violates unique constraint subject_identities_pkey"
      );
    }
    this.subjects.set(row.id, row);
  }

  public insertProject(row: InMemoryProjectRow): InMemoryProjectRow {
    if (!this.subjects.has(row.subjectId)) {
      throw new Error(
        "23503: insert or update on table projects violates foreign key constraint projects_subject_id_fk"
      );
    }
    if (!isWorkspaceLifecycleStatus(row.lifecycleStatus)) {
      throw new Error(
        "23514: new row for relation projects violates check constraint projects_lifecycle_status_check"
      );
    }
    if (this.projects.has(row.id)) {
      throw new Error(
        "23505: duplicate key value violates unique constraint projects_pkey"
      );
    }
    this.projects.set(row.id, row);
    return row;
  }

  public insertConversation(
    row: InMemoryConversationRow
  ): InMemoryConversationRow {
    if (!this.subjects.has(row.subjectId)) {
      throw new Error(
        "23503: insert or update on table conversations violates foreign key constraint conversations_subject_id_fk"
      );
    }
    if (!isWorkspaceConversationScopeKind(row.scopeKind)) {
      throw new Error(
        "23514: new row for relation conversations violates check constraint conversations_scope_kind_check"
      );
    }
    if (
      !isValidWorkspaceConversationScope({
        scopeKind: row.scopeKind,
        projectId: row.projectId,
      })
    ) {
      throw new Error(
        "23514: new row for relation conversations violates check constraint conversations_scope_project_check"
      );
    }
    if (row.lastTurnSequence < 0) {
      throw new Error(
        "23514: new row for relation conversations violates check constraint conversations_last_turn_sequence_check"
      );
    }
    if (!isWorkspaceLifecycleStatus(row.lifecycleStatus)) {
      throw new Error(
        "23514: new row for relation conversations violates check constraint conversations_lifecycle_status_check"
      );
    }
    if (row.projectId !== null) {
      const targetProject = this.projects.get(row.projectId);
      if (!targetProject || targetProject.subjectId !== row.subjectId) {
        throw new Error(
          "23503: insert or update on table conversations violates foreign key constraint conversations_project_subject_fk"
        );
      }
    }
    if (this.conversations.has(row.id)) {
      throw new Error(
        "23505: duplicate key value violates unique constraint conversations_pkey"
      );
    }
    this.conversations.set(row.id, row);
    return row;
  }

  public insertOperation(row: InMemoryOperationRow): InMemoryOperationRow {
    if (!this.subjects.has(row.subjectId)) {
      throw new Error(
        "23503: insert or update on table analysis_operations violates foreign key constraint analysis_operations_subject_id_fk"
      );
    }
    if (this.operations.has(row.id)) {
      throw new Error(
        "23505: duplicate key value violates unique constraint analysis_operations_pkey"
      );
    }
    this.operations.set(row.id, row);
    return row;
  }

  public insertReferencingTurn(
    row: InMemoryReferencingTurnRow
  ): InMemoryReferencingTurnRow {
    const conversation = this.conversations.get(row.conversationId);
    if (!conversation || conversation.subjectId !== row.subjectId) {
      throw new Error(
        "23503: insert or update on table referencing_turn violates foreign key constraint turn_conversation_subject_fk"
      );
    }
    const operation = this.operations.get(row.operationId);
    if (!operation || operation.subjectId !== row.subjectId) {
      throw new Error(
        "23503: insert or update on table referencing_turn violates foreign key constraint turn_operation_subject_fk"
      );
    }
    this.turns.set(row.id, row);
    return row;
  }

  public reserveCapacity(
    subjectId: string,
    operationId: string,
    units: number
  ): void {
    const op = this.operations.get(operationId);
    if (!op || op.subjectId !== subjectId) {
      throw new Error("23503: operation missing for capacity reservation");
    }
    if (units < 1) {
      throw new Error("23514: reserved units must be >= 1");
    }
    const current = this.reservedUnitsBySubject.get(subjectId) ?? 0;
    this.reservedUnitsBySubject.set(subjectId, current + units);
  }

  public getCounts(): {
    readonly operations: number;
    readonly turns: number;
    readonly reservedUnits: number;
  } {
    let totalReserved = 0;
    for (const val of this.reservedUnitsBySubject.values()) {
      totalReserved += val;
    }
    return {
      operations: this.operations.size,
      turns: this.turns.size,
      reservedUnits: totalReserved,
    };
  }
}

export const MAX_POSTGRES_ERROR_CAUSE_DEPTH = 5 as const;

export function getPostgresErrorCode(error: unknown): string | undefined {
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

function getRecordField(row: unknown, key: string): unknown {
  if (typeof row === "object" && row !== null && key in row) {
    return Reflect.get(row, key);
  }
  return undefined;
}

const WORKSPACE_MIGRATION_CHAIN_FILES = [
  "0010_optimal_doctor_strange.sql",
  "0041_hermes_control_schema.sql",
  "0042_hermes_control_lease_lock_privilege.sql",
  "0043_supabase_auth_provider_support.sql",
  "0044_operator_authorization_runtime.sql",
  "0045_workspace_private_foundation.sql",
] as const;

export const WORKSPACE_MANAGED_SCHEMAS = [
  "authorization",
  "hermes_control",
  "workspace_private",
] as const;

export const WORKSPACE_TEST_ROLES = [
  "workspace_private_runtime",
  "workspace_private_login",
  "hermes_control_runtime",
  "hermes_control_login",
  "operator_authorization_runtime",
  "complaints_authorization_runtime",
  "complaints_authorization_login",
] as const;

export type WorkspaceTestRoleName = (typeof WORKSPACE_TEST_ROLES)[number];

/**
 * Canonical advisory lock namespace reconciled with withFixedSchemas in
 * tests/helpers/jurisprudence-migration-harness.ts so no two suites can
 * concurrently mutate authorization, hermes_control, workspace_private,
 * or cluster-level roles on the same disposable test instance.
 */
export const WORKSPACE_CANONICAL_LOCK_NAMESPACE =
  "jurisprudence_harness" as const;

export const WORKSPACE_CANONICAL_LOCK_KEYS = [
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

function isWorkspaceTestRoleName(value: string): value is WorkspaceTestRoleName {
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

export interface ValidatedWorkspaceTestEnvironment {
  readonly runnerUrl: URL;
  readonly adminUrl: URL;
  readonly runnerRoleName: string;
  readonly adminRoleName: string;
  readonly targetDatabaseKey: string;
}

/**
 * Validates that test URLs point to an explicitly confirmed disposable isolated
 * local *_test PostgreSQL cluster, with distinct admin and runner principals and
 * zero collisions against any runtime DATABASE_* variable. Never leaks credentials.
 */
export function validateWorkspaceTestEnvironment(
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

  if (isWorkspaceTestRoleName(runnerRoleName)) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Runner role (${runnerRoleName}) must not be one of the managed migration roles`
    );
  }
  if (isWorkspaceTestRoleName(adminRoleName)) {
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

export interface WorkspaceRoleIdentityCatalogRow {
  readonly rolname: string;
  readonly rolsuper: boolean;
  readonly rolcreaterole: boolean;
  readonly rolcreatedb: boolean;
  readonly rolcanlogin: boolean;
  readonly rolbypassrls: boolean;
}

export interface WorkspaceRunnerMembershipPrivilegeRow {
  readonly granted_role: string;
  readonly admin_option: boolean;
  readonly granted_is_super: boolean;
  readonly granted_is_createrole: boolean;
}

/**
 * Pure verifier enforcing Section III identity invariants:
 * - Admin principal must be login-capable with SUPERUSER or CREATEROLE.
 * - Runner principal must be distinct from admin, login-capable, and must NOT
 *   have SUPERUSER, CREATEROLE, CREATEDB, BYPASSRLS, admin_option on any role,
 *   or membership in any administrative role.
 */
export function assertVerifiedWorkspaceIdentities(input: {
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

async function verifyWorkspaceTestIdentitiesOnDb(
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

export interface WorkspacePreExistingCatalogSnapshot {
  readonly existingSchemas: readonly string[];
  readonly existingRoles: readonly string[];
  readonly externalDatabaseNames: readonly string[];
  readonly crossDatabaseDependencies: readonly {
    readonly roleName: string;
    readonly databaseName: string;
  }[];
}

/**
 * Enforces Section II & V non-destructive preflight invariants:
 * - Refuses to drop pre-existing schemas (authorization, hermes_control, workspace_private).
 * - Refuses to drop or mutate pre-existing cluster roles in WORKSPACE_TEST_ROLES.
 * - Refuses to run destructive role operations if non-system sibling databases or
 *   cross-database shared dependencies exist in the cluster.
 */
export function assertPristineWorkspaceCatalogSnapshot(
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

async function inspectWorkspaceCatalogSnapshot(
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

export interface WorkspaceControlledResourceTracker {
  readonly schemasCreatedByThisRun: Set<string>;
  readonly rolesCreatedByThisRun: Set<WorkspaceTestRoleName>;
  readonly runnerGrantedRoles: Set<WorkspaceTestRoleName>;
}

export interface WorkspaceCleanupSafetySnapshot {
  readonly externalMembershipEdges: readonly {
    readonly grantedRole: string;
    readonly memberRole: string;
  }[];
  readonly crossDatabaseDependencies: readonly {
    readonly roleName: string;
    readonly databaseName: string;
  }[];
}

/**
 * Verifies before cleanup that none of the roles created by this run have
 * acquired external membership edges or cross-database dependencies.
 */
export function assertSafeControlledRoleCleanup(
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
      isWorkspaceTestRoleName(granted) &&
      tracker.rolesCreatedByThisRun.has(granted);
    const memberControlled =
      isWorkspaceTestRoleName(member) &&
      tracker.rolesCreatedByThisRun.has(member);

    if (grantedControlled !== memberControlled) {
      const isExpectedRunnerGrant =
        grantedControlled &&
        isWorkspaceTestRoleName(granted) &&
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
          isWorkspaceTestRoleName(d.roleName) &&
          tracker.rolesCreatedByThisRun.has(d.roleName)
      ),
  });

  // 1. Revoke runner memberships granted by this test run
  for (const grantedRole of tracker.runnerGrantedRoles) {
    await adminSql.unsafe(`REVOKE ${grantedRole} FROM ${runnerRoleName}`);
  }

  // 2. Revoke internal memberships between roles created by this test run
  for (const row of membershipRows) {
    const granted = requireStringField(row, "granted_role");
    const member = requireStringField(row, "member_role");
    if (
      isWorkspaceTestRoleName(granted) &&
      tracker.rolesCreatedByThisRun.has(granted) &&
      isWorkspaceTestRoleName(member) &&
      tracker.rolesCreatedByThisRun.has(member)
    ) {
      await adminSql.unsafe(`REVOKE ${granted} FROM ${member}`);
    }
  }

  // 3. Drop only schemas created by this run in reverse dependency order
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

  // 4. Drop only roles created by this run after removing local database privileges
  for (const roleName of WORKSPACE_TEST_ROLES) {
    if (!tracker.rolesCreatedByThisRun.has(roleName)) {
      continue;
    }
    await adminSql.unsafe(`DROP OWNED BY ${roleName}`);
    await adminSql.unsafe(`DROP ROLE ${roleName}`);
  }
}

async function withAppliedWorkspaceMigrations<T>(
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

    // III. Verify admin and runner identities before acquiring locks or running migrations
    await verifyWorkspaceTestIdentitiesOnDb(
      adminReserved,
      runnerSql,
      validated.runnerRoleName
    );

    // IV. Acquire canonical advisory locks in deterministic sorted order
    for (const lockKey of WORKSPACE_CANONICAL_LOCK_KEYS) {
      await adminReserved`
        SELECT pg_advisory_lock(
          hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
          hashtext(${lockKey})
        )
      `;
      acquiredLocks.push(lockKey);
    }

    // II & V. Fail closed if any target schema, cluster role, or sibling DB pre-exists
    const preflightSnapshot = await inspectWorkspaceCatalogSnapshot(
      adminReserved
    );
    assertPristineWorkspaceCatalogSnapshot(preflightSnapshot);

    // Apply real migrations from disk and record created schemas/roles
    for (const fileName of WORKSPACE_MIGRATION_CHAIN_FILES) {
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
        if (isWorkspaceTestRoleName(rName)) {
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

describe("EVII-01A / EVII-01A-FIX-01: Workspace Private PostgreSQL Foundation, Least-Privilege Roles & TX1 Contract", () => {
  const migrationsDir = join(process.cwd(), "database", "migrations");
  const journalPath = join(migrationsDir, "meta", "_journal.json");
  const migration45Path = join(
    migrationsDir,
    "0045_workspace_private_foundation.sql"
  );
  const migration45Sql = readFileSync(migration45Path, "utf8");
  const workspacePrivateSchemaSource = readFileSync(
    join(process.cwd(), "database", "schema", "workspace-private.ts"),
    "utf8"
  );

  // ============================================================
  // A. Migration 0045 Discovery & Journal Coherence
  // ============================================================
  describe("A. Migration 0045 Discovery & Journal Coherence", () => {
    it("registers 0045_workspace_private_foundation as consecutive idx 45 after 0044", () => {
      const journalRaw = readFileSync(journalPath, "utf8");
      const journal = journalSchema.parse(JSON.parse(journalRaw));

      const entry44 = journal.entries.find((e) => e.idx === 44);
      const entry45 = journal.entries.find((e) => e.idx === 45);

      expect(entry44).toBeDefined();
      expect(entry44?.tag).toBe("0044_operator_authorization_runtime");

      expect(entry45).toBeDefined();
      expect(entry45?.tag).toBe("0045_workspace_private_foundation");

      const files = readdirSync(migrationsDir);
      expect(files).toContain("0045_workspace_private_foundation.sql");
    });

    it("creates only workspace_private schema and the 2 foundational structural tables (projects, conversations)", () => {
      expect(workspacePrivateSchema.schemaName).toBe("workspace_private");
      expect(migration45Sql).toContain(
        'CREATE SCHEMA IF NOT EXISTS "workspace_private";'
      );

      const tableMatches =
        migration45Sql.match(
          /CREATE TABLE IF NOT EXISTS "workspace_private"\."([^"]+)"/g
        ) ?? [];
      expect(tableMatches).toEqual([
        'CREATE TABLE IF NOT EXISTS "workspace_private"."projects"',
        'CREATE TABLE IF NOT EXISTS "workspace_private"."conversations"',
      ]);
    });

    it("does not introduce unencrypted confidential columns, plaintext SHA-256 hashes, or partial credit/document tables", () => {
      const upperSql = migration45Sql.toUpperCase();
      expect(upperSql).not.toContain("SHA256");
      expect(upperSql).not.toContain("PLAINTEXT");
      expect(upperSql).not.toContain("CIPHERTEXT");
      expect(upperSql).not.toContain("DOCUMENTS");
      expect(upperSql).not.toContain("MESSAGES");
      expect(upperSql).not.toContain("WALLET");
      expect(upperSql).not.toContain("LEDGER");
    });
  });

  // ============================================================
  // B. Drizzle Schema Metadata, Canonical Identity & Composite FKs
  // ============================================================
  describe("B. Drizzle Schema Metadata, Canonical Identity & Composite FKs", () => {
    it("anchors projects.subject_id and conversations.subject_id to hermes_control.subject_identities(id) with ON DELETE RESTRICT", () => {
      const projectsConfig = getTableConfig(workspaceProjects);
      const conversationsConfig = getTableConfig(workspaceConversations);

      expect(projectsConfig.schema).toBe("workspace_private");
      expect(projectsConfig.name).toBe("projects");
      expect(conversationsConfig.schema).toBe("workspace_private");
      expect(conversationsConfig.name).toBe("conversations");

      const projectSubjectFk = projectsConfig.foreignKeys[0];
      expect(projectSubjectFk).toBeDefined();
      if (!projectSubjectFk) {
        throw new Error("Expected projects subject_id foreign key");
      }
      expect(projectSubjectFk.onDelete).toBe("restrict");
      const projectFkRef = projectSubjectFk.reference();
      expect(projectFkRef.columns.map((c) => c.name)).toEqual(["subject_id"]);
      expect(projectFkRef.foreignTable).toBe(subjectIdentities);
      expect(projectFkRef.foreignColumns.map((c) => c.name)).toEqual(["id"]);

      expect(migration45Sql).toContain(
        'ALTER TABLE "workspace_private"."projects" ADD CONSTRAINT "projects_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "hermes_control"."subject_identities"("id") ON DELETE restrict ON UPDATE no action;'
      );
      expect(migration45Sql).toContain(
        'ALTER TABLE "workspace_private"."conversations" ADD CONSTRAINT "conversations_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "hermes_control"."subject_identities"("id") ON DELETE restrict ON UPDATE no action;'
      );
    });

    it("defines composite UNIQUE(id, subject_id) on both projects and conversations", () => {
      const projectsConfig = getTableConfig(workspaceProjects);
      const conversationsConfig = getTableConfig(workspaceConversations);

      const projCompositeUniq = projectsConfig.uniqueConstraints.find(
        (u) => u.name === "projects_id_subject_id_uniq"
      );
      expect(projCompositeUniq).toBeDefined();
      expect(projCompositeUniq?.columns.map((c) => c.name)).toEqual([
        "id",
        "subject_id",
      ]);

      const convCompositeUniq = conversationsConfig.uniqueConstraints.find(
        (u) => u.name === "conversations_id_subject_id_uniq"
      );
      expect(convCompositeUniq).toBeDefined();
      expect(convCompositeUniq?.columns.map((c) => c.name)).toEqual([
        "id",
        "subject_id",
      ]);

      expect(migration45Sql).toContain(
        'CONSTRAINT "projects_id_subject_id_uniq" UNIQUE("id","subject_id")'
      );
      expect(migration45Sql).toContain(
        'CONSTRAINT "conversations_id_subject_id_uniq" UNIQUE("id","subject_id")'
      );
    });

    it("defines composite FOREIGN KEY (project_id, subject_id) -> workspace_private.projects(id, subject_id) ON DELETE RESTRICT", () => {
      const conversationsConfig = getTableConfig(workspaceConversations);
      const compositeFk = conversationsConfig.foreignKeys.find(
        (fk) => fk.getName() === "conversations_project_subject_fk"
      );

      expect(compositeFk).toBeDefined();
      if (!compositeFk) {
        throw new Error("Expected conversations_project_subject_fk");
      }
      expect(compositeFk.onDelete).toBe("restrict");
      expect(compositeFk.onUpdate).toBe("no action");

      const ref = compositeFk.reference();
      expect(ref.columns.map((c) => c.name)).toEqual([
        "project_id",
        "subject_id",
      ]);
      expect(ref.foreignTable).toBe(workspaceProjects);
      expect(ref.foreignColumns.map((c) => c.name)).toEqual([
        "id",
        "subject_id",
      ]);

      expect(migration45Sql).toContain(
        'ALTER TABLE "workspace_private"."conversations" ADD CONSTRAINT "conversations_project_subject_fk" FOREIGN KEY ("project_id","subject_id") REFERENCES "workspace_private"."projects"("id","subject_id") ON DELETE restrict ON UPDATE no action;'
      );
    });

    it("enforces scope_kind ('general' vs 'project') and project_id nullability CHECK constraints", () => {
      const conversationsConfig = getTableConfig(workspaceConversations);
      const checkNames = conversationsConfig.checks.map((c) => c.name);

      expect(checkNames).toContain("conversations_scope_kind_check");
      expect(checkNames).toContain("conversations_scope_project_check");
      expect(checkNames).toContain("conversations_last_turn_sequence_check");
      expect(checkNames).toContain("conversations_lifecycle_status_check");

      expect(migration45Sql).toContain(
        'CONSTRAINT "conversations_scope_project_check" CHECK (("scope_kind" = \'general\' AND "project_id" IS NULL) OR ("scope_kind" = \'project\' AND "project_id" IS NOT NULL))'
      );
    });
  });

  // ============================================================
  // C. Ownership, Cross-User Isolation & Scope Validation (TESTED_WITH_MOCKS)
  // ============================================================
  describe("C. Ownership, Cross-User Isolation & Scope Validation (TESTED_WITH_MOCKS)", () => {
    const subjectA = "11111111-1111-4111-8111-111111111111";
    const subjectB = "22222222-2222-4222-8222-222222222222";
    const missingSubject = "99999999-9999-4999-8999-999999999999";
    const projectA1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const projectB1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    it("1. permits valid creation of projects and conversations when subject_id exists in hermes_control.subject_identities", () => {
      const store = new WorkspaceRelationalConstraintStore();
      store.insertSubject({
        id: subjectA,
        provider: "supabase",
        providerSubjectId: "user_a",
      });

      const createdProject = store.insertProject({
        id: projectA1,
        subjectId: subjectA,
        lifecycleStatus: "active",
      });
      expect(createdProject.subjectId).toBe(subjectA);

      const generalConv = store.insertConversation({
        id: "cccccccc-cccc-4ccc-8ccc-ccccccccccc1",
        subjectId: subjectA,
        scopeKind: "general",
        projectId: null,
        lastTurnSequence: 0,
        lifecycleStatus: "active",
      });
      expect(generalConv.scopeKind).toBe("general");
      expect(generalConv.projectId).toBeNull();

      const projectConv = store.insertConversation({
        id: "cccccccc-cccc-4ccc-8ccc-ccccccccccc2",
        subjectId: subjectA,
        scopeKind: "project",
        projectId: projectA1,
        lastTurnSequence: 0,
        lifecycleStatus: "active",
      });
      expect(projectConv.scopeKind).toBe("project");
      expect(projectConv.projectId).toBe(projectA1);
    });

    it("2. rejects creation of projects or conversations when subject_id does not exist (FK violation 23503)", () => {
      const store = new WorkspaceRelationalConstraintStore();

      expect(() =>
        store.insertProject({
          id: projectA1,
          subjectId: missingSubject,
          lifecycleStatus: "active",
        })
      ).toThrow(/23503.*projects_subject_id_fk/);

      expect(() =>
        store.insertConversation({
          id: "cccccccc-cccc-4ccc-8ccc-ccccccccccc1",
          subjectId: missingSubject,
          scopeKind: "general",
          projectId: null,
          lastTurnSequence: 0,
          lifecycleStatus: "active",
        })
      ).toThrow(/23503.*conversations_subject_id_fk/);
    });

    it("3. rejects cross-user association when subject B attempts to attach a conversation to subject A's project_id (composite FK 23503)", () => {
      const store = new WorkspaceRelationalConstraintStore();
      store.insertSubject({
        id: subjectA,
        provider: "auth0",
        providerSubjectId: "auth0|a",
      });
      store.insertSubject({
        id: subjectB,
        provider: "auth0",
        providerSubjectId: "auth0|b",
      });

      store.insertProject({
        id: projectA1,
        subjectId: subjectA,
        lifecycleStatus: "active",
      });
      store.insertProject({
        id: projectB1,
        subjectId: subjectB,
        lifecycleStatus: "active",
      });

      expect(() =>
        store.insertConversation({
          id: "cccccccc-cccc-4ccc-8ccc-ccccccccccc3",
          subjectId: subjectB,
          scopeKind: "project",
          projectId: projectA1,
          lastTurnSequence: 0,
          lifecycleStatus: "active",
        })
      ).toThrow(/23503.*conversations_project_subject_fk/);
    });

    it("4 & 5. validates scope_kind='general' (project_id IS NULL) vs scope_kind='project' (project_id IS NOT NULL)", () => {
      expect(WORKSPACE_CONVERSATION_SCOPE_KINDS).toEqual([
        "general",
        "project",
      ]);
      expect(WORKSPACE_LIFECYCLE_STATUSES).toEqual([
        "active",
        "archived",
        "deletion_requested",
        "deleted",
      ]);

      expect(
        isValidWorkspaceConversationScope({
          scopeKind: "general",
          projectId: null,
        })
      ).toBe(true);
      expect(
        isValidWorkspaceConversationScope({
          scopeKind: "general",
          projectId: projectA1,
        })
      ).toBe(false);
      expect(
        isValidWorkspaceConversationScope({
          scopeKind: "project",
          projectId: projectA1,
        })
      ).toBe(true);
      expect(
        isValidWorkspaceConversationScope({
          scopeKind: "project",
          projectId: null,
        })
      ).toBe(false);

      expect(() =>
        assertValidWorkspaceConversationScope({
          scopeKind: "general",
          projectId: projectA1,
        })
      ).toThrow(/Invalid workspace conversation scope combination/);

      expect(() =>
        assertValidWorkspaceConversationScope({
          scopeKind: "project",
          projectId: null,
        })
      ).toThrow(/Invalid workspace conversation scope combination/);

      const store = new WorkspaceRelationalConstraintStore();
      store.insertSubject({
        id: subjectA,
        provider: "supabase",
        providerSubjectId: "user_a",
      });
      store.insertProject({
        id: projectA1,
        subjectId: subjectA,
        lifecycleStatus: "active",
      });

      expect(() =>
        store.insertConversation({
          id: "cccccccc-cccc-4ccc-8ccc-ccccccccccc4",
          subjectId: subjectA,
          scopeKind: "general",
          projectId: projectA1,
          lastTurnSequence: 0,
          lifecycleStatus: "active",
        })
      ).toThrow(/23514.*conversations_scope_project_check/);

      expect(() =>
        store.insertConversation({
          id: "cccccccc-cccc-4ccc-8ccc-ccccccccccc5",
          subjectId: subjectA,
          scopeKind: "project",
          projectId: null,
          lastTurnSequence: 0,
          lifecycleStatus: "active",
        })
      ).toThrow(/23514.*conversations_scope_project_check/);
    });
  });

  // ============================================================
  // D. Least-Privilege Roles, Grants & Fail-Closed Role Wrapper
  // ============================================================
  describe("D. Least-Privilege Roles, Grants & Fail-Closed Role Wrapper", () => {
    it("revokes all PUBLIC privileges on schema and tables and sets default privileges", () => {
      expect(migration45Sql).toContain(
        'REVOKE ALL ON SCHEMA "workspace_private" FROM PUBLIC;'
      );
      expect(migration45Sql).toContain(
        'ALTER DEFAULT PRIVILEGES IN SCHEMA "workspace_private" REVOKE ALL ON TABLES FROM PUBLIC;'
      );
      expect(migration45Sql).toContain(
        'ALTER DEFAULT PRIVILEGES IN SCHEMA "workspace_private" REVOKE ALL ON SEQUENCES FROM PUBLIC;'
      );
      expect(migration45Sql).toContain(
        'ALTER DEFAULT PRIVILEGES IN SCHEMA "workspace_private" REVOKE ALL ON FUNCTIONS FROM PUBLIC;'
      );
      expect(migration45Sql).toContain(
        'REVOKE ALL ON ALL TABLES IN SCHEMA "workspace_private" FROM PUBLIC;'
      );
    });

    it("provisions workspace_private_runtime (NOLOGIN NOINHERIT) and workspace_private_login (LOGIN NOINHERIT) with PostgreSQL 17 non-inheriting SET membership", () => {
      expect(migration45Sql).toContain(
        "CREATE ROLE workspace_private_runtime NOLOGIN NOINHERIT;"
      );
      expect(migration45Sql).toContain(
        "CREATE ROLE workspace_private_login LOGIN NOINHERIT;"
      );
      expect(migration45Sql).toContain(
        "GRANT workspace_private_runtime TO workspace_private_login WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;"
      );
      expect(migration45Sql.toUpperCase()).not.toContain("PASSWORD");
    });

    it("grants strictly SELECT, INSERT, UPDATE on workspace_private tables to workspace_private_runtime and grants ZERO workspace_private privileges to hermes_control_runtime", () => {
      const grants = migration45Sql.match(/GRANT [^;]+;/g) ?? [];
      expect(grants).toEqual([
        "GRANT workspace_private_runtime TO workspace_private_login WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;",
        'GRANT USAGE ON SCHEMA "workspace_private" TO workspace_private_runtime;',
        'GRANT SELECT, INSERT, UPDATE ON TABLE "workspace_private"."projects" TO workspace_private_runtime;',
        'GRANT SELECT, INSERT, UPDATE ON TABLE "workspace_private"."conversations" TO workspace_private_runtime;',
        'GRANT USAGE ON SCHEMA "hermes_control" TO workspace_private_runtime;',
        'GRANT SELECT ON TABLE "hermes_control"."subject_identities" TO workspace_private_runtime;',
      ]);

      // Explicitly verify hermes_control_runtime receives ZERO grants in 0045
      for (const grantLine of grants) {
        expect(grantLine).not.toContain("hermes_control_runtime");
      }

      // Strictly no DELETE, TRUNCATE, or GRANT ALL on workspace_private
      expect(migration45Sql).not.toContain("GRANT DELETE");
      expect(migration45Sql).not.toContain("DELETE ON TABLE");
      expect(migration45Sql).not.toContain("GRANT ALL");
      expect(migration45Sql).not.toContain("TRUNCATE");

      // Zero grants to unrelated schemas
      expect(migration45Sql).not.toContain("complaints_private");
      expect(migration45Sql).not.toContain("payments_private");
      expect(migration45Sql).not.toContain("jurisprudence_internal");
      expect(migration45Sql).not.toContain("authorization");
    });

    it("withWorkspacePrivateRole issues SET LOCAL ROLE workspace_private_runtime inside transaction (TESTED_WITH_MOCKS)", async () => {
      const tx: WorkspacePrivateRoleTransactionScope = {
        execute: vi.fn(async () => undefined),
      };

      const db: WorkspacePrivateRoleDatabaseScope<WorkspacePrivateRoleTransactionScope> =
        {
          transaction: vi.fn(async (callback) => {
            return await callback(tx);
          }),
        };

      const callbackMock = vi.fn(
        async (receivedTx: WorkspacePrivateRoleTransactionScope) => {
          expect(receivedTx).toBe(tx);
          return "workspace_operation_ok";
        }
      );

      const result = await withWorkspacePrivateRole(db, callbackMock);

      expect(db.transaction).toHaveBeenCalledTimes(1);
      expect(tx.execute).toHaveBeenCalledTimes(1);
      expect(tx.execute).toHaveBeenCalledWith(
        sql`SET LOCAL ROLE workspace_private_runtime`
      );
      expect(callbackMock).toHaveBeenCalledTimes(1);
      expect(result).toBe("workspace_operation_ok");
    });

    it("withWorkspacePrivateRole fails closed: if SET LOCAL ROLE fails, callback never runs (TESTED_WITH_MOCKS)", async () => {
      const roleError = new Error(
        "permission denied to set role workspace_private_runtime"
      );

      const tx: WorkspacePrivateRoleTransactionScope = {
        execute: vi.fn(async () => {
          throw roleError;
        }),
      };

      const db: WorkspacePrivateRoleDatabaseScope<WorkspacePrivateRoleTransactionScope> =
        {
          transaction: vi.fn(async (callback) => {
            return await callback(tx);
          }),
        };

      const callbackMock = vi.fn(async () => "must_never_execute");

      await expect(
        withWorkspacePrivateRole(db, callbackMock)
      ).rejects.toThrow("permission denied to set role workspace_private_runtime");
      expect(callbackMock).not.toHaveBeenCalled();
    });

    it("readWorkspacePrivateDatabaseConfig fails closed when DATABASE_WORKSPACE_PRIVATE_URL is missing or invalid", () => {
      expect(() =>
        readWorkspacePrivateDatabaseConfig({
          DATABASE_URL: "postgresql://generic:secret@localhost:5432/postgres",
          DATABASE_HERMES_CONTROL_URL:
            "postgresql://hermes:secret@localhost:5432/postgres",
        })
      ).toThrowError("workspace_private_database_configuration_missing");

      expect(() =>
        readWorkspacePrivateDatabaseConfig({
          DATABASE_WORKSPACE_PRIVATE_URL: "not-a-valid-url",
        })
      ).toThrowError("workspace_private_database_configuration_invalid");

      const validUrl =
        "postgresql://workspace_private_login.tenant:secret@aws-0-sa-east-1.pooler.supabase.com:6543/postgres";
      expect(
        readWorkspacePrivateDatabaseConfig({
          DATABASE_WORKSPACE_PRIVATE_URL: validUrl,
        })
      ).toEqual({
        url: validUrl,
        maxConnections: 1,
        idleTimeoutSeconds: 20,
        connectTimeoutSeconds: 5,
        prepare: false,
      });
    });
  });

  // ============================================================
  // E. Mandatory TX1 Structural Insertion Order, TX1/TX2 Separation & Atomic Rollback
  // ============================================================
  describe("E. Mandatory TX1 Structural Insertion Order, TX1/TX2 Separation & Atomic Rollback", () => {
    const subjectA = "11111111-1111-4111-8111-111111111111";
    const convA = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
    const opA = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
    const turnA = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";

    it("freezes the exact 5-step TX1 execution order and documents strict TX1/TX2 separation without moving lease acquisition to TX1", () => {
      expect(WORKSPACE_TX1_EXECUTION_STEPS).toEqual([
        "generate_server_side_ids",
        "insert_operation_first",
        "insert_referencing_record_second",
        "reserve_capacity_in_transaction",
        "commit_transaction",
      ]);

      expect(workspacePrivateSchemaSource).not.toContain(
        "Reserve capacity/lease in the SAME transaction"
      );
      expect(workspacePrivateSchemaSource).toContain(
        "TX1 NEVER acquires a concurrency lease or dispatches to an external provider."
      );
      expect(workspacePrivateSchemaSource).toContain(
        "TX1_TX3_CROSS_SCHEMA_RUNTIME: DESIGN_PENDING / NOT_PHYSICALLY_VERIFIED"
      );
      expect(TX1_TX3_CROSS_SCHEMA_RUNTIME_STATUS).toBe(
        "DESIGN_PENDING / NOT_PHYSICALLY_VERIFIED"
      );
    });

    it("proves why the inverted order fails: inserting referencing record BEFORE operation violates immediate FK (23503)", () => {
      const store = new WorkspaceRelationalConstraintStore();
      store.insertSubject({
        id: subjectA,
        provider: "supabase",
        providerSubjectId: "user_a",
      });
      store.insertConversation({
        id: convA,
        subjectId: subjectA,
        scopeKind: "general",
        projectId: null,
        lastTurnSequence: 0,
        lifecycleStatus: "active",
      });

      expect(() =>
        store.insertReferencingTurn({
          id: turnA,
          operationId: opA,
          subjectId: subjectA,
          conversationId: convA,
        })
      ).toThrow(/23503.*turn_operation_subject_fk/);
    });

    it("executes the corrected TX1 sequence atomically when operation is inserted first and referencing record second (TESTED_WITH_MOCKS)", async () => {
      const store = new WorkspaceRelationalConstraintStore();
      store.insertSubject({
        id: subjectA,
        provider: "supabase",
        providerSubjectId: "user_a",
      });
      store.insertConversation({
        id: convA,
        subjectId: subjectA,
        scopeKind: "general",
        projectId: null,
        lastTurnSequence: 0,
        lifecycleStatus: "active",
      });

      const callOrder: string[] = [];

      const receipt = await executeWorkspaceTx1AtomicSequence(
        (work) => store.runTransaction(work),
        {
          generateIds: (): WorkspaceTx1GeneratedIds => {
            callOrder.push("1:generateIds");
            return {
              subjectId: subjectA,
              conversationId: convA,
              operationId: opA,
              referencingRecordId: turnA,
            };
          },
          insertOperationFirst: async (
            ids: WorkspaceTx1GeneratedIds
          ): Promise<WorkspaceTx1InsertedOperation> => {
            callOrder.push("2:insertOperationFirst");
            const inserted = store.insertOperation({
              id: ids.operationId,
              subjectId: ids.subjectId,
            });
            return {
              operationId: inserted.id,
              subjectId: inserted.subjectId,
            };
          },
          insertReferencingRecordSecond: async (
            ids: WorkspaceTx1GeneratedIds,
            op: WorkspaceTx1InsertedOperation
          ): Promise<WorkspaceTx1InsertedReferencingRecord> => {
            callOrder.push("3:insertReferencingRecordSecond");
            const inserted = store.insertReferencingTurn({
              id: ids.referencingRecordId,
              operationId: op.operationId,
              subjectId: op.subjectId,
              conversationId: ids.conversationId,
            });
            return {
              recordId: inserted.id,
              operationId: inserted.operationId,
              subjectId: inserted.subjectId,
              conversationId: inserted.conversationId,
            };
          },
          reserveCapacityInTransaction: async (
            _ids: WorkspaceTx1GeneratedIds,
            op: WorkspaceTx1InsertedOperation
          ): Promise<WorkspaceTx1CapacityReservation> => {
            callOrder.push("4:reserveCapacityInTransaction");
            store.reserveCapacity(op.subjectId, op.operationId, 1);
            return {
              operationId: op.operationId,
              subjectId: op.subjectId,
              reservedUnits: 1,
            };
          },
        }
      );

      expect(callOrder).toEqual([
        "1:generateIds",
        "2:insertOperationFirst",
        "3:insertReferencingRecordSecond",
        "4:reserveCapacityInTransaction",
      ]);
      expect(receipt.executedSteps).toEqual(WORKSPACE_TX1_EXECUTION_STEPS);
      expect(store.getCounts()).toEqual({
        operations: 1,
        turns: 1,
        reservedUnits: 1,
      });
    });

    it("rolls back operation, referencing record, and capacity reservation atomically if any step fails (TESTED_WITH_MOCKS)", async () => {
      const store = new WorkspaceRelationalConstraintStore();
      store.insertSubject({
        id: subjectA,
        provider: "supabase",
        providerSubjectId: "user_a",
      });
      store.insertConversation({
        id: convA,
        subjectId: subjectA,
        scopeKind: "general",
        projectId: null,
        lastTurnSequence: 0,
        lifecycleStatus: "active",
      });

      await expect(
        executeWorkspaceTx1AtomicSequence(
          (work) => store.runTransaction(work),
          {
            generateIds: (): WorkspaceTx1GeneratedIds => ({
              subjectId: subjectA,
              conversationId: convA,
              operationId: opA,
              referencingRecordId: turnA,
            }),
            insertOperationFirst: async (
              ids: WorkspaceTx1GeneratedIds
            ): Promise<WorkspaceTx1InsertedOperation> => {
              const inserted = store.insertOperation({
                id: ids.operationId,
                subjectId: ids.subjectId,
              });
              return {
                operationId: inserted.id,
                subjectId: inserted.subjectId,
              };
            },
            insertReferencingRecordSecond: async (
              ids: WorkspaceTx1GeneratedIds,
              op: WorkspaceTx1InsertedOperation
            ): Promise<WorkspaceTx1InsertedReferencingRecord> => {
              const inserted = store.insertReferencingTurn({
                id: ids.referencingRecordId,
                operationId: op.operationId,
                subjectId: op.subjectId,
                conversationId: ids.conversationId,
              });
              return {
                recordId: inserted.id,
                operationId: inserted.operationId,
                subjectId: inserted.subjectId,
                conversationId: inserted.conversationId,
              };
            },
            reserveCapacityInTransaction:
              async (): Promise<WorkspaceTx1CapacityReservation> => {
                throw new Error("quota_exhausted_abort_tx1");
              },
          }
        )
      ).rejects.toThrow("quota_exhausted_abort_tx1");

      expect(store.getCounts()).toEqual({
        operations: 0,
        turns: 0,
        reservedUnits: 0,
      });
    });
  });

  // ============================================================
  // E2. PostgreSQL Harness Hardening: Cluster Isolation, Identity Verification, Canonical Locks & Safe Cleanup
  // ============================================================
  describe("E2. PostgreSQL Harness Hardening: Cluster Isolation, Identity Verification, Canonical Locks & Safe Cleanup", () => {
    const validRunnerUrl =
      "postgresql://ws_runner_user:runner_secret_not_leaked@127.0.0.1:5432/buholex_migration_test";
    const validAdminUrl =
      "postgresql://ws_admin_user:admin_secret_not_leaked@127.0.0.1:5432/buholex_migration_test";

    it("requires explicit disposable isolated cluster opt-in (WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER=true) and never leaks passwords", () => {
      let caughtError: unknown;
      try {
        validateWorkspaceTestEnvironment({
          NODE_ENV: "test",
          JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL: validRunnerUrl,
          JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL: validAdminUrl,
        });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(JurisprudenceMigrationTestHarnessError);
      const errMsg =
        caughtError instanceof Error ? caughtError.message : String(caughtError);
      expect(errMsg).toContain("ISOLATED_TEST_CLUSTER_REQUIRED");
      expect(errMsg).not.toContain("runner_secret_not_leaked");
      expect(errMsg).not.toContain("admin_secret_not_leaked");

      const validated = validateWorkspaceTestEnvironment({
        NODE_ENV: "test",
        JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL: validRunnerUrl,
        JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL: validAdminUrl,
        WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER: "true",
      });
      expect(validated.runnerRoleName).toBe("ws_runner_user");
      expect(validated.adminRoleName).toBe("ws_admin_user");
      expect(validated.targetDatabaseKey).toBe(
        "127.0.0.1:5432/buholex_migration_test"
      );
    });

    it("rejects collisions with DATABASE_WORKSPACE_PRIVATE_URL or DATABASE_HERMES_CONTROL_URL and forbids managed migration roles as connection principals", () => {
      expect(() =>
        validateWorkspaceTestEnvironment({
          NODE_ENV: "test",
          JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL: validRunnerUrl,
          JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL: validAdminUrl,
          WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER: "true",
          DATABASE_WORKSPACE_PRIVATE_URL:
            "postgresql://workspace_private_login:secret@127.0.0.1:5432/buholex_migration_test",
        })
      ).toThrow(/Target database collides with runtime variable DATABASE_WORKSPACE_PRIVATE_URL/);

      expect(() =>
        validateWorkspaceTestEnvironment({
          NODE_ENV: "test",
          JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL:
            "postgresql://workspace_private_login:secret@127.0.0.1:5432/buholex_migration_test",
          JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL: validAdminUrl,
          WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER: "true",
        })
      ).toThrow(/Runner role \(workspace_private_login\) must not be one of the managed migration roles/);
    });

    it("enforces Section III identity checks: runner must not have SUPERUSER, CREATEROLE, CREATEDB, BYPASSRLS, or administrative membership", () => {
      const validAdminRow: WorkspaceRoleIdentityCatalogRow = {
        rolname: "ws_admin_user",
        rolsuper: false,
        rolcreaterole: true,
        rolcreatedb: true,
        rolcanlogin: true,
        rolbypassrls: false,
      };
      const validRunnerRow: WorkspaceRoleIdentityCatalogRow = {
        rolname: "ws_runner_user",
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolcanlogin: true,
        rolbypassrls: false,
      };

      expect(() =>
        assertVerifiedWorkspaceIdentities({
          adminRoleName: "ws_admin_user",
          runnerRoleName: "ws_runner_user",
          adminRow: validAdminRow,
          runnerRow: validRunnerRow,
          runnerMemberships: [],
          runnerSessionCurrentUser: "ws_runner_user",
          runnerSessionUser: "ws_runner_user",
        })
      ).not.toThrow();

      expect(() =>
        assertVerifiedWorkspaceIdentities({
          adminRoleName: "ws_admin_user",
          runnerRoleName: "ws_runner_user",
          adminRow: validAdminRow,
          runnerRow: { ...validRunnerRow, rolsuper: true },
          runnerMemberships: [],
          runnerSessionCurrentUser: "ws_runner_user",
          runnerSessionUser: "ws_runner_user",
        })
      ).toThrow(/Runner role must be unprivileged/);

      expect(() =>
        assertVerifiedWorkspaceIdentities({
          adminRoleName: "ws_admin_user",
          runnerRoleName: "ws_runner_user",
          adminRow: validAdminRow,
          runnerRow: { ...validRunnerRow, rolcreaterole: true },
          runnerMemberships: [],
          runnerSessionCurrentUser: "ws_runner_user",
          runnerSessionUser: "ws_runner_user",
        })
      ).toThrow(/Runner role must be unprivileged/);

      expect(() =>
        assertVerifiedWorkspaceIdentities({
          adminRoleName: "ws_admin_user",
          runnerRoleName: "ws_runner_user",
          adminRow: validAdminRow,
          runnerRow: validRunnerRow,
          runnerMemberships: [
            {
              granted_role: "postgres",
              admin_option: false,
              granted_is_super: true,
              granted_is_createrole: true,
            },
          ],
          runnerSessionCurrentUser: "ws_runner_user",
          runnerSessionUser: "ws_runner_user",
        })
      ).toThrow(/Runner role holds forbidden administrative membership/);
    });

    it("reconciles advisory locks with canonical jurisprudence_harness namespace in deterministic sorted order", () => {
      expect(WORKSPACE_CANONICAL_LOCK_NAMESPACE).toBe("jurisprudence_harness");
      const sortedCopy = [...WORKSPACE_CANONICAL_LOCK_KEYS].sort();
      expect(WORKSPACE_CANONICAL_LOCK_KEYS).toEqual(sortedCopy);
      expect(WORKSPACE_CANONICAL_LOCK_KEYS).toEqual([
        "authorization",
        "hermes_control",
        "workspace_cluster_roles",
        "workspace_private",
      ]);
    });

    it("fails closed before executing any destructive DROP SCHEMA, DROP OWNED BY, or DROP ROLE when schemas, roles, sibling DBs, or cross-DB dependencies pre-exist", () => {
      expect(() =>
        assertPristineWorkspaceCatalogSnapshot({
          existingSchemas: [],
          existingRoles: [],
          externalDatabaseNames: [],
          crossDatabaseDependencies: [],
        })
      ).not.toThrow();

      expect(() =>
        assertPristineWorkspaceCatalogSnapshot({
          existingSchemas: ["authorization"],
          existingRoles: [],
          externalDatabaseNames: [],
          crossDatabaseDependencies: [],
        })
      ).toThrow(
        /Refusing to execute DROP SCHEMA CASCADE on pre-existing schema\(s\): authorization/
      );

      expect(() =>
        assertPristineWorkspaceCatalogSnapshot({
          existingSchemas: [],
          existingRoles: ["hermes_control_runtime"],
          externalDatabaseNames: [],
          crossDatabaseDependencies: [],
        })
      ).toThrow(
        /Refusing to execute DROP OWNED BY or DROP ROLE on pre-existing cluster role\(s\): hermes_control_runtime/
      );

      expect(() =>
        assertPristineWorkspaceCatalogSnapshot({
          existingSchemas: [],
          existingRoles: [],
          externalDatabaseNames: ["buholex_local_dev"],
          crossDatabaseDependencies: [],
        })
      ).toThrow(
        /Refusing cluster-wide role mutation on shared PostgreSQL instance containing sibling database\(s\): buholex_local_dev/
      );

      expect(() =>
        assertSafeControlledRoleCleanup({
          externalMembershipEdges: [
            {
              grantedRole: "workspace_private_runtime",
              memberRole: "external_app_user",
            },
          ],
          crossDatabaseDependencies: [],
        })
      ).toThrow(
        /External role membership edge detected blocking role cleanup: workspace_private_runtime->external_app_user/
      );

      expect(() =>
        assertSafeControlledRoleCleanup({
          externalMembershipEdges: [],
          crossDatabaseDependencies: [
            {
              roleName: "hermes_control_runtime",
              databaseName: "other_project_db",
            },
          ],
        })
      ).toThrow(
        /Cross-database dependency detected in pg_shdepend blocking role cleanup: hermes_control_runtime@other_project_db/
      );
    });

    it("getPostgresErrorCode extracts SQLSTATE from direct error, single cause, multi-layer cause, and respects bounded depth", () => {
      // 1. Direct error with code
      expect(getPostgresErrorCode({ code: "42501" })).toBe("42501");

      // 2. Error encapsulated in single cause (DrizzleQueryError shape)
      const wrappedSingle = new Error("Failed query", {
        cause: { code: "23503" },
      });
      expect(getPostgresErrorCode(wrappedSingle)).toBe("23503");

      // 3. Multiple layers of cause within MAX_POSTGRES_ERROR_CAUSE_DEPTH
      const wrappedMulti = {
        message: "layer_0",
        cause: {
          message: "layer_1",
          cause: {
            message: "layer_2",
            cause: { code: "23514" },
          },
        },
      };
      expect(getPostgresErrorCode(wrappedMulti)).toBe("23514");

      // 4. Object without code, empty code, or non-object values
      expect(getPostgresErrorCode(null)).toBeUndefined();
      expect(getPostgresErrorCode(undefined)).toBeUndefined();
      expect(getPostgresErrorCode("42501")).toBeUndefined();
      expect(getPostgresErrorCode({ message: "no_code" })).toBeUndefined();
      expect(getPostgresErrorCode({ code: "" })).toBeUndefined();
      expect(getPostgresErrorCode({ code: 42501 })).toBeUndefined();

      // 5. Chain exceeding MAX_POSTGRES_ERROR_CAUSE_DEPTH (depth > 5)
      let deepError: unknown = { code: "42501" };
      for (let i = 0; i < MAX_POSTGRES_ERROR_CAUSE_DEPTH + 1; i += 1) {
        deepError = { cause: deepError };
      }
      expect(getPostgresErrorCode(deepError)).toBeUndefined();
    });
  });

  // ============================================================
  // F. Real PostgreSQL Physical Proofs (0045 Migration Artifact, Idempotency, Roles, Constraints & Rollback)
  // ============================================================
  const hasRealPostgresTestConfig = Boolean(
    process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL &&
      process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL &&
      process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true"
  );

  describe("F. Real PostgreSQL Physical Proofs (VERIFIED_ON_REAL_POSTGRESQL when disposable isolated _test cluster configured)", () => {
    if (!hasRealPostgresTestConfig) {
      it.skip(
        "BLOCKED (A–H, J): Requires JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL, JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL, and WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER=true pointing to an isolated disposable *_test PostgreSQL cluster",
        () => {}
      );
      it.skip(
        "FUTURE_GATE_PENDING (I): TX1/TX3 cross-schema atomic write coordinator is DESIGN_PENDING / NOT_PHYSICALLY_VERIFIED in EVII-01A",
        () => {}
      );
      return;
    }

    it("A–H & J. applies real migrations 0010 + 0041–0045, verifies 2nd-application idempotency of 0045, SET LOCAL ROLE, grants, 42501 denials, 23503 FKs, 23514 checks, intra-schema rollback, and role isolation on real PostgreSQL", async () => {
      await withAppliedWorkspaceMigrations(
        process.env,
        migrationsDir,
        async (adminSql, runnerSql) => {
          // A.1. First application of real migration 0045 catalog verification
          const projColsFirst = await inspectColumns(
            adminSql,
            "workspace_private",
            "projects"
          );
          expect(projColsFirst.map((c) => c.column_name)).toEqual([
            "id",
            "subject_id",
            "lifecycle_status",
            "created_at",
            "updated_at",
          ]);

          const convColsFirst = await inspectColumns(
            adminSql,
            "workspace_private",
            "conversations"
          );
          expect(convColsFirst.map((c) => c.column_name)).toEqual([
            "id",
            "subject_id",
            "scope_kind",
            "project_id",
            "last_turn_sequence",
            "lifecycle_status",
            "created_at",
            "updated_at",
          ]);

          // A.2. Second application of 0045_workspace_private_foundation.sql (Idempotency proof - Section VI)
          await adminSql.unsafe(migration45Sql);

          const projColsSecond = await inspectColumns(
            adminSql,
            "workspace_private",
            "projects"
          );
          expect(projColsSecond).toEqual(projColsFirst);

          const convColsSecond = await inspectColumns(
            adminSql,
            "workspace_private",
            "conversations"
          );
          expect(convColsSecond).toEqual(convColsFirst);

          const convFks = await inspectForeignKeys(
            adminSql,
            "workspace_private",
            "conversations"
          );
          const compositeFkCols = convFks.filter(
            (f) => f.constraint_name === "conversations_project_subject_fk"
          );
          expect(compositeFkCols.length).toBe(2);
          const firstCompositeFk = requireDefined(
            compositeFkCols[0],
            "Expected conversations_project_subject_fk"
          );
          expect(firstCompositeFk.delete_rule).toBe("RESTRICT");

          const constraintRows = await adminSql<
            Array<{ conname: string; contype: string }>
          >`
            SELECT con.conname AS conname, con.contype AS contype
            FROM pg_catalog.pg_constraint con
            JOIN pg_catalog.pg_namespace ns ON ns.oid = con.connamespace
            WHERE ns.nspname = 'workspace_private'
            ORDER BY con.conname
          `;
          expect(constraintRows.map((c) => c.conname)).toEqual([
            "conversations_id_subject_id_uniq",
            "conversations_last_turn_sequence_check",
            "conversations_lifecycle_status_check",
            "conversations_pkey",
            "conversations_project_subject_fk",
            "conversations_scope_kind_check",
            "conversations_scope_project_check",
            "conversations_subject_id_fk",
            "projects_id_subject_id_uniq",
            "projects_lifecycle_status_check",
            "projects_pkey",
            "projects_subject_id_fk",
          ]);

          // Verify membership flags on workspace_private_runtime -> workspace_private_login after 2nd apply
          const membershipRows = await adminSql<
            Array<{
              inherit_option: boolean;
              set_option: boolean;
              admin_option: boolean;
            }>
          >`
            SELECT am.inherit_option, am.set_option, am.admin_option
            FROM pg_auth_members am
            JOIN pg_roles r ON r.oid = am.roleid
            JOIN pg_roles m ON m.oid = am.member
            WHERE r.rolname = 'workspace_private_runtime'
              AND m.rolname = 'workspace_private_login'
          `;
          expect(membershipRows.length).toBe(1);
          const membership = requireDefined(
            membershipRows[0],
            "Expected membership row for workspace_private_login"
          );
          expect(membership.inherit_option).toBe(false);
          expect(membership.set_option).toBe(true);
          expect(membership.admin_option).toBe(false);

          // Seed two subjects in hermes_control.subject_identities via admin
          const subjectA = "11111111-1111-4111-8111-111111111111";
          const subjectB = "22222222-2222-4222-8222-222222222222";
          const missingSubject = "99999999-9999-4999-8999-999999999999";
          const projectA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
          const convGeneralA = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
          const convProjectA = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";

          await adminSql`
            INSERT INTO "hermes_control"."subject_identities" ("id", "provider", "provider_subject_id")
            VALUES
              (${subjectA}, 'supabase', 'sub_a'),
              (${subjectB}, 'supabase', 'sub_b')
          `;

          const runnerDb = drizzle(runnerSql, { schema });

          // B & C. SET LOCAL ROLE workspace_private_runtime + SELECT, INSERT, UPDATE allowed
          await withWorkspacePrivateRole(runnerDb, async (tx) => {
            const roleCheck = await tx.execute(
              sql`SELECT current_user AS active_role`
            );
            expect(getRecordField(roleCheck[0], "active_role")).toBe(
              "workspace_private_runtime"
            );

            await tx.execute(sql`
              INSERT INTO "workspace_private"."projects" ("id", "subject_id", "lifecycle_status")
              VALUES (${projectA}, ${subjectA}, 'active')
            `);

            await tx.execute(sql`
              INSERT INTO "workspace_private"."conversations" ("id", "subject_id", "scope_kind", "project_id")
              VALUES
                (${convGeneralA}, ${subjectA}, 'general', NULL),
                (${convProjectA}, ${subjectA}, 'project', ${projectA})
            `);

            await tx.execute(sql`
              UPDATE "workspace_private"."conversations"
              SET "last_turn_sequence" = 1
              WHERE "id" = ${convProjectA} AND "subject_id" = ${subjectA}
            `);

            const rows = await tx.execute(sql`
              SELECT "id", "last_turn_sequence"
              FROM "workspace_private"."conversations"
              WHERE "id" = ${convProjectA}
            `);
            expect(getRecordField(rows[0], "last_turn_sequence")).toBe(1);
          });

          // D. DELETE and non-granted privileges rejected with SQLSTATE 42501
          let deleteErr: unknown;
          try {
            await withWorkspacePrivateRole(runnerDb, async (tx) => {
              await tx.execute(sql`
                DELETE FROM "workspace_private"."projects" WHERE "id" = ${projectA}
              `);
            });
          } catch (err) {
            deleteErr = err;
          }
          expect(getPostgresErrorCode(deleteErr)).toBe("42501");

          let ungrantedInsertErr: unknown;
          try {
            await withWorkspacePrivateRole(runnerDb, async (tx) => {
              await tx.execute(sql`
                INSERT INTO "hermes_control"."subject_identities" ("provider", "provider_subject_id")
                VALUES ('supabase', 'unauthorized_insert')
              `);
            });
          } catch (err) {
            ungrantedInsertErr = err;
          }
          expect(getPostgresErrorCode(ungrantedInsertErr)).toBe("42501");

          // E. Non-existent subject_id rejected with SQLSTATE 23503
          let missingSubjectErr: unknown;
          try {
            await withWorkspacePrivateRole(runnerDb, async (tx) => {
              await tx.execute(sql`
                INSERT INTO "workspace_private"."projects" ("subject_id")
                VALUES (${missingSubject})
              `);
            });
          } catch (err) {
            missingSubjectErr = err;
          }
          expect(getPostgresErrorCode(missingSubjectErr)).toBe("23503");

          // F. Cross-user composite FK rejected with SQLSTATE 23503
          let crossUserFkErr: unknown;
          try {
            await withWorkspacePrivateRole(runnerDb, async (tx) => {
              await tx.execute(sql`
                INSERT INTO "workspace_private"."conversations" ("subject_id", "scope_kind", "project_id")
                VALUES (${subjectB}, 'project', ${projectA})
              `);
            });
          } catch (err) {
            crossUserFkErr = err;
          }
          expect(getPostgresErrorCode(crossUserFkErr)).toBe("23503");

          // G. Invalid general/project scope combinations rejected with SQLSTATE 23514
          let invalidGeneralScopeErr: unknown;
          try {
            await withWorkspacePrivateRole(runnerDb, async (tx) => {
              await tx.execute(sql`
                INSERT INTO "workspace_private"."conversations" ("subject_id", "scope_kind", "project_id")
                VALUES (${subjectA}, 'general', ${projectA})
              `);
            });
          } catch (err) {
            invalidGeneralScopeErr = err;
          }
          expect(getPostgresErrorCode(invalidGeneralScopeErr)).toBe("23514");

          let invalidProjectScopeErr: unknown;
          try {
            await withWorkspacePrivateRole(runnerDb, async (tx) => {
              await tx.execute(sql`
                INSERT INTO "workspace_private"."conversations" ("subject_id", "scope_kind", "project_id")
                VALUES (${subjectA}, 'project', NULL)
              `);
            });
          } catch (err) {
            invalidProjectScopeErr = err;
          }
          expect(getPostgresErrorCode(invalidProjectScopeErr)).toBe("23514");

          // H. Real ROLLBACK inside workspace_private leaves zero uncommitted rows
          const rollbackProjectId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
          await expect(
            withWorkspacePrivateRole(runnerDb, async (tx) => {
              await tx.execute(sql`
                INSERT INTO "workspace_private"."projects" ("id", "subject_id")
                VALUES (${rollbackProjectId}, ${subjectA})
              `);
              throw new Error("force_real_postgres_rollback");
            })
          ).rejects.toThrow("force_real_postgres_rollback");

          const postRollbackRows = await adminSql`
            SELECT "id" FROM "workspace_private"."projects" WHERE "id" = ${rollbackProjectId}
          `;
          expect(postRollbackRows.length).toBe(0);

          // J. Absence of excessive permissions for hermes_control_runtime on workspace_private
          // and for workspace_private_runtime on authorization
          let hermesToWorkspaceErr: unknown;
          try {
            await runnerDb.transaction(async (tx) => {
              await tx.execute(sql`SET LOCAL ROLE hermes_control_runtime`);
              await tx.execute(
                sql`SELECT * FROM "workspace_private"."projects"`
              );
            });
          } catch (err) {
            hermesToWorkspaceErr = err;
          }
          expect(getPostgresErrorCode(hermesToWorkspaceErr)).toBe("42501");

          let workspaceToAuthErr: unknown;
          try {
            await withWorkspacePrivateRole(runnerDb, async (tx) => {
              await tx.execute(sql`SELECT * FROM "authorization"."operators"`);
            });
          } catch (err) {
            workspaceToAuthErr = err;
          }
          expect(getPostgresErrorCode(workspaceToAuthErr)).toBe("42501");
        }
      );
    });

    it.skip(
      "I. FUTURE_GATE_PENDING: Full cross-schema TX1/TX3 atomic write between workspace_private and hermes_control.analysis_operations is DESIGN_PENDING / NOT_PHYSICALLY_VERIFIED until the conversational phase",
      () => {}
    );
  });
});
