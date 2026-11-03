import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { z } from "zod";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import { analysisOperations } from "@/database/schema/hermes-control";
import {
  workspaceMessages,
} from "@/database/schema/workspace-private";
import { PostgresWorkspaceCrossSchemaCoordinator } from "@/lib/workspace/workspace-cross-schema-coordinator";
import {
  PostgresWorkspaceTx1Service,
} from "@/lib/workspace/workspace-tx1-service";
import {
  WORKSPACE_CONVERSATION_FEATURE,
  WORKSPACE_TX1_STATUS_FLAGS,
  WorkspaceConversationOwnershipError,
  WorkspaceConversationIdempotencyConflictError,
  WorkspaceConversationValidationError,
  WorkspaceConversationConsistencyError,
  WorkspaceConversationQuotaExhaustedError,
  WorkspaceConversationEntitlementError,
} from "@/lib/workspace/workspace-conversation-types";
import {
  decryptWorkspaceMessagePayload,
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

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

function getPostgresErrorCode(err: unknown, currentDepth = 0): string | undefined {
  if (currentDepth > MAX_POSTGRES_ERROR_CAUSE_DEPTH || !isRecord(err)) {
    return undefined;
  }
  const directCode = err["code"];
  if (typeof directCode === "string" && /^[0-9A-Z]{5}$/.test(directCode)) {
    return directCode;
  }
  if ("cause" in err) {
    return getPostgresErrorCode(err["cause"], currentDepth + 1);
  }
  return undefined;
}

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
      max: 5,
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
            // Best effort lock release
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

describe("EVII-01B.3B & FIX-01: Conversational Operations, Real Quotas & Concurrent TX1", () => {
  const migrationsDir = join(process.cwd(), "database", "migrations");
  const migration49Sql = readFileSync(
    join(migrationsDir, "0049_workspace_conversational_operations.sql"),
    "utf8"
  );
  const journalContent = readFileSync(
    join(migrationsDir, "meta", "_journal.json"),
    "utf8"
  );
  const journal = journalSchema.parse(JSON.parse(journalContent));

  describe("1. Static Metadata & Contract Invariants", () => {
    it("verifies migration 0049 file exists and contains feature-scoped constraints", () => {
      expect(migration49Sql).toContain('ADD COLUMN "feature" varchar(32)');
      expect(migration49Sql).toContain('ADD COLUMN "request_fingerprint" varchar(128)');
      expect(migration49Sql).toContain("analysis_operations_feature_check");
      expect(migration49Sql).toContain("analysis_operations_feature_record_check");
    });

    it("verifies journal metadata reflects migration 0049 at index 49", () => {
      const entry49 = journal.entries.find((e) => e.idx === 49);
      expect(entry49).toBeDefined();
      expect(entry49?.tag).toBe("0049_workspace_conversational_operations");
    });

    it("verifies TX1 status flags distinguishing TX1 persistence from TX2/TX3", () => {
      expect(WORKSPACE_TX1_STATUS_FLAGS.TX1_PERSISTENCE_PHYSICALLY_VERIFIED).toBe(
        "PHYSICALLY_VERIFIED"
      );
      expect(WORKSPACE_TX1_STATUS_FLAGS.TX2_PROVIDER_DISPATCH_NOT_IMPLEMENTED).toBe(
        "NOT_IMPLEMENTED"
      );
      expect(WORKSPACE_TX1_STATUS_FLAGS.TX3_RESULT_FINALIZATION_NOT_IMPLEMENTED).toBe(
        "NOT_IMPLEMENTED"
      );
    });

    it("verifies WORKSPACE_TEST_ROLES integrity", () => {
      expect(WORKSPACE_TEST_ROLES).toContain("workspace_coordinator_runtime");
      expect(WORKSPACE_TEST_ROLES).toContain("workspace_coordinator_login");
    });
  });

  describe("1B. Parent Project Guard & Replay Hardening on PostgresWorkspaceTx1Service (EVII-04-PRIVACY-03-PHASE-A1)", () => {
    const SUBJECT_A = "11111111-1111-4111-8111-111111111111";
    const SUBJECT_B = "22222222-2222-4222-8222-222222222222";
    const testKey = Buffer.from(
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "hex"
    );
    const testKeyVersion = "key_v1";
    const testFingerprintSecret = "test_super_secret_fingerprint_key_at_least_32_bytes";
    const fixedNow = new Date("2026-10-30T12:00:00.000Z");
    const periodStart = new Date(fixedNow.getTime() - 86400000);
    const periodEnd = new Date(fixedNow.getTime() + 86400000 * 29);

    interface Tx1MockProject {
      id: string;
      subjectId: string;
      lifecycleStatus: string;
    }

    interface Tx1MockConversation {
      id: string;
      subjectId: string;
      scopeKind: string;
      projectId: string | null;
      lastTurnSequence: number;
      lifecycleStatus: string;
    }

    interface Tx1MockOperation {
      id: string;
      subjectId: string;
      idempotencyKey: string;
      status: string;
      userQuotaStatus: string;
      requestFingerprint: string;
    }

    interface Tx1MockMessage {
      id: string;
      subjectId: string;
      conversationId: string;
      operationId: string;
      turnSequence: number;
      messageRole: string;
      lifecycleStatus: string;
    }

    function createInMemoryTx1Harness(state: {
      projects: Tx1MockProject[];
      conversations: Tx1MockConversation[];
      operations: Tx1MockOperation[];
      messages: Tx1MockMessage[];
      reservedQuotaCount: number;
      monthlyQuota?: number;
      queryLog?: string[];
    }) {
      const mockDb = drizzle.mock({ schema });
      const monthlyQuota = state.monthlyQuota ?? 50;
      let txChain: Promise<unknown> = Promise.resolve();

      const executeQuery = (
        query: string,
        params: readonly unknown[]
      ): { readonly objects: unknown[]; readonly values: unknown[][] } => {
        state.queryLog?.push(query);
        const normalized = query.replace(/\s+/g, " ").trim().toLowerCase();

        if (
          normalized.startsWith("set local role") ||
          normalized.includes("pg_advisory_xact_lock")
        ) {
          return { objects: [], values: [] };
        }

        // Step 1: Select from hermes_control.analysis_operations
        if (
          normalized.startsWith("select") &&
          normalized.includes('from "hermes_control"."analysis_operations"')
        ) {
          const subjectParam = String(params[0] ?? "");
          const idemKeyParam = String(params[1] ?? "");
          const matched = state.operations.filter(
            (op) => op.subjectId === subjectParam && op.idempotencyKey === idemKeyParam
          );
          return {
            objects: matched,
            values: matched.map((op) => [
              op.id,
              op.status,
              op.userQuotaStatus,
              op.requestFingerprint,
            ]),
          };
        }

        // Step 1: Select from workspace_private.messages
        if (
          normalized.startsWith("select") &&
          normalized.includes('from "workspace_private"."messages"')
        ) {
          const subjectParam = String(params[0] ?? "");
          const opIdParam = String(params[1] ?? "");
          const roleParam = String(params[2] ?? "");
          const matched = state.messages.filter(
            (m) =>
              m.subjectId === subjectParam &&
              m.operationId === opIdParam &&
              m.messageRole === roleParam
          );
          return {
            objects: matched,
            values: matched.map((m) => [
              m.id,
              m.conversationId,
              m.turnSequence,
              m.lifecycleStatus,
            ]),
          };
        }

        // Step 1 & Step 2: Select from workspace_private.conversations
        if (
          normalized.startsWith("select") &&
          normalized.includes('from "workspace_private"."conversations"')
        ) {
          const convIdParam = String(params[0] ?? "");
          const subjectParam = String(params[1] ?? "");
          const matched = state.conversations.filter(
            (c) => c.id === convIdParam && c.subjectId === subjectParam
          );
          const includesLastTurn = normalized.includes('"last_turn_sequence"');
          return {
            objects: matched,
            values: matched.map((c) =>
              includesLastTurn
                ? [
                    c.id,
                    c.scopeKind,
                    c.projectId,
                    c.lastTurnSequence,
                    c.lifecycleStatus,
                  ]
                : [c.id, c.scopeKind, c.projectId, c.lifecycleStatus]
            ),
          };
        }

        // Parent project select on workspace_private.projects
        if (
          normalized.startsWith("select") &&
          normalized.includes('from "workspace_private"."projects"')
        ) {
          const projIdParam = String(params[0] ?? "");
          const subjectParam = String(params[1] ?? "");
          const matched = state.projects.filter(
            (p) => p.id === projIdParam && p.subjectId === subjectParam
          );
          return {
            objects: matched,
            values: matched.map((p) => [p.id, p.lifecycleStatus]),
          };
        }

        // Step 3: Select from hermes_control.subject_entitlements
        if (
          normalized.startsWith("select") &&
          normalized.includes('from "hermes_control"."subject_entitlements"')
        ) {
          return {
            objects: [
              {
                planTier: "pro",
                status: "active",
                monthlyQuota,
                periodStart,
                periodEnd,
              },
            ],
            values: [["pro", "active", monthlyQuota, periodStart, periodEnd]],
          };
        }

        // Step 4: Quota reservation INSERT INTO hermes_control.subject_quota_usage
        if (
          normalized.includes('insert into "hermes_control"."subject_quota_usage"')
        ) {
          if (state.reservedQuotaCount + 1 > monthlyQuota) {
            return { objects: [], values: [] };
          }
          state.reservedQuotaCount += 1;
          return {
            objects: [{ subject_id: String(params[0] ?? "") }],
            values: [[String(params[0] ?? "")]],
          };
        }

        // Step 7: Insert into hermes_control.analysis_operations
        if (
          normalized.startsWith('insert into "hermes_control"."analysis_operations"')
        ) {
          state.operations.push({
            id: String(params[0] ?? ""),
            subjectId: String(params[1] ?? ""),
            idempotencyKey: String(params[2] ?? ""),
            requestFingerprint: String(params[4] ?? ""),
            status: String(params[5] ?? "reserved"),
            userQuotaStatus: String(params[7] ?? "reserved"),
          });
          return { objects: [], values: [] };
        }

        // Step 8: Insert into workspace_private.messages
        if (
          normalized.startsWith('insert into "workspace_private"."messages"')
        ) {
          state.messages.push({
            id: String(params[0] ?? ""),
            subjectId: String(params[1] ?? ""),
            conversationId: String(params[2] ?? ""),
            turnSequence: Number(params[3] ?? 1),
            messageRole: String(params[4] ?? "user"),
            lifecycleStatus: String(params[5] ?? "active"),
            operationId: String(params[11] ?? ""),
          });
          return { objects: [], values: [] };
        }

        // Step 9: Update workspace_private.conversations
        if (
          normalized.startsWith('update "workspace_private"."conversations"')
        ) {
          const nextSeq = Number(params[0] ?? 1);
          const convIdParam = String(params[2] ?? "");
          const subjectParam = String(params[3] ?? "");
          for (const c of state.conversations) {
            if (c.id === convIdParam && c.subjectId === subjectParam) {
              c.lastTurnSequence = nextSeq;
            }
          }
          return { objects: [], values: [] };
        }

        return { objects: [], values: [] };
      };

      for (const [key, val] of Object.entries(mockDb)) {
        if (key === "$client" && typeof val === "object" && val !== null) {
          Reflect.set(
            val,
            "begin",
            <T>(cb: (txClient: object) => Promise<T>): Promise<T> => {
              const run = txChain.then(() => cb(val));
              txChain = run.then(
                () => undefined,
                () => undefined
              );
              return run;
            }
          );
          Reflect.set(
            val,
            "unsafe",
            (query: string, params: readonly unknown[] = []) => {
              const res = executeQuery(query, params);
              return Object.assign(Promise.resolve(res.objects), {
                values: () => Promise.resolve(res.values),
              });
            }
          );
        }
      }

      const coordinator = new PostgresWorkspaceCrossSchemaCoordinator(mockDb);
      return new PostgresWorkspaceTx1Service({
        coordinator,
        encryptionKey: testKey,
        encryptionKeyVersion: testKeyVersion,
        fingerprintSecret: testFingerprintSecret,
        now: () => fixedNow,
      });
    }

    it("1, 2, 3, 4 y 9: executeTx1 valida proyecto padre activo en scope_kind = project, permite general sin proyecto y rechaza acceso cruzado entre sujetos", async () => {
      const projActive = "22222222-2222-4222-8222-222222222201";
      const projArchived = "22222222-2222-4222-8222-222222222202";
      const projDeleted = "22222222-2222-4222-8222-222222222203";
      const projSubB = "22222222-2222-4222-8222-222222222204";

      const convActiveProj = "33333333-3333-4333-8333-333333333301";
      const convArchivedProj = "33333333-3333-4333-8333-333333333302";
      const convDeletedProj = "33333333-3333-4333-8333-333333333303";
      const convGeneral = "33333333-3333-4333-8333-333333333304";
      const convSubB = "33333333-3333-4333-8333-333333333305";

      const queryLog: string[] = [];
      const state = {
        projects: [
          { id: projActive, subjectId: SUBJECT_A, lifecycleStatus: "active" },
          { id: projArchived, subjectId: SUBJECT_A, lifecycleStatus: "archived" },
          { id: projDeleted, subjectId: SUBJECT_A, lifecycleStatus: "deleted" },
          { id: projSubB, subjectId: SUBJECT_B, lifecycleStatus: "active" },
        ],
        conversations: [
          {
            id: convActiveProj,
            subjectId: SUBJECT_A,
            scopeKind: "project",
            projectId: projActive,
            lastTurnSequence: 0,
            lifecycleStatus: "active",
          },
          {
            id: convArchivedProj,
            subjectId: SUBJECT_A,
            scopeKind: "project",
            projectId: projArchived,
            lastTurnSequence: 0,
            lifecycleStatus: "active",
          },
          {
            id: convDeletedProj,
            subjectId: SUBJECT_A,
            scopeKind: "project",
            projectId: projDeleted,
            lastTurnSequence: 0,
            lifecycleStatus: "active",
          },
          {
            id: convGeneral,
            subjectId: SUBJECT_A,
            scopeKind: "general",
            projectId: null,
            lastTurnSequence: 0,
            lifecycleStatus: "active",
          },
          {
            id: convSubB,
            subjectId: SUBJECT_B,
            scopeKind: "project",
            projectId: projSubB,
            lastTurnSequence: 0,
            lifecycleStatus: "active",
          },
        ],
        operations: [] as Tx1MockOperation[],
        messages: [] as Tx1MockMessage[],
        reservedQuotaCount: 0,
        queryLog,
      };

      const tx1Service = createInMemoryTx1Harness(state);

      // 1. Proyecto activo + conversación activa -> persisted
      const resActive = await tx1Service.executeTx1(SUBJECT_A, {
        conversationId: convActiveProj,
        messageText: "Consulta bajo proyecto activo",
        idempotencyKey: "idem_proj_active_01",
      });
      expect(resActive.kind).toBe("persisted");
      expect(state.reservedQuotaCount).toBe(1);

      // 2. Proyecto archivado + conversación con estado activo -> rechazado con conversation_inactive y sin reserva de cuota
      await expect(
        tx1Service.executeTx1(SUBJECT_A, {
          conversationId: convArchivedProj,
          messageText: "Consulta bajo proyecto archivado",
          idempotencyKey: "idem_proj_archived_01",
        })
      ).rejects.toThrow(/conversation_inactive/);
      expect(state.reservedQuotaCount).toBe(1);

      // 3. Proyecto deleted + conversación con estado activo -> rechazado con conversation_inactive y sin reserva de cuota
      await expect(
        tx1Service.executeTx1(SUBJECT_A, {
          conversationId: convDeletedProj,
          messageText: "Consulta bajo proyecto deleted",
          idempotencyKey: "idem_proj_deleted_01",
        })
      ).rejects.toThrow(/conversation_inactive/);
      expect(state.reservedQuotaCount).toBe(1);

      // 4. Conversación general sin proyecto -> permitida sin consultar workspace_private.projects
      queryLog.length = 0;
      const resGen = await tx1Service.executeTx1(SUBJECT_A, {
        conversationId: convGeneral,
        messageText: "Consulta en conversación general",
        idempotencyKey: "idem_gen_01",
      });
      expect(resGen.kind).toBe("persisted");
      expect(state.reservedQuotaCount).toBe(2);
      expect(
        queryLog.some((q) => q.toLowerCase().includes('from "workspace_private"."projects"'))
      ).toBe(false);

      // 9. Sujeto A intentando acceder a conversación/proyecto de Sujeto B -> rechazado sin filtrar existencia
      await expect(
        tx1Service.executeTx1(SUBJECT_A, {
          conversationId: convSubB,
          messageText: "Intento cruzado",
          idempotencyKey: "idem_cross_01",
        })
      ).rejects.toThrow(/conversation_not_found_or_unauthorized/);
      expect(state.reservedQuotaCount).toBe(2);
    });

    it("5, 6, 7, 10, 11 y 12: bloquea replay cuando la conversación o el proyecto padre pasa a archived o deleted, preserva fingerprint y concurrencia", async () => {
      const projId = "22222222-2222-4222-8222-222222222210";
      const convId = "33333333-3333-4333-8333-333333333310";

      const state = {
        projects: [{ id: projId, subjectId: SUBJECT_A, lifecycleStatus: "active" }],
        conversations: [
          {
            id: convId,
            subjectId: SUBJECT_A,
            scopeKind: "project",
            projectId: projId,
            lastTurnSequence: 0,
            lifecycleStatus: "active",
          },
        ],
        operations: [] as Tx1MockOperation[],
        messages: [] as Tx1MockMessage[],
        reservedQuotaCount: 0,
      };

      const tx1Service = createInMemoryTx1Harness(state);

      // 10. Repetición concurrente de una operación válida y activa -> una sola persistencia y una sola reserva
      const [conc1, conc2] = await Promise.all([
        tx1Service.executeTx1(SUBJECT_A, {
          conversationId: convId,
          messageText: "Mensaje original idempotente",
          idempotencyKey: "idem_replay_lifecycle_01",
        }),
        tx1Service.executeTx1(SUBJECT_A, {
          conversationId: convId,
          messageText: "Mensaje original idempotente",
          idempotencyKey: "idem_replay_lifecycle_01",
        }),
      ]);
      const kinds = [conc1.kind, conc2.kind].sort();
      expect(kinds).toEqual(["persisted", "replay_in_flight"]);
      expect(state.reservedQuotaCount).toBe(1);
      expect(state.operations).toHaveLength(1);

      // Simular finalización completed_success de la operación
      if (state.operations[0]) {
        state.operations[0].status = "completed_success";
        state.operations[0].userQuotaStatus = "committed";
      }

      // Replay mientras conversación y proyecto están activos -> replay_completed
      const activeReplay = await tx1Service.executeTx1(SUBJECT_A, {
        conversationId: convId,
        messageText: "Mensaje original idempotente",
        idempotencyKey: "idem_replay_lifecycle_01",
      });
      expect(activeReplay.kind).toBe("replay_completed");
      expect(state.reservedQuotaCount).toBe(1);

      // 5 & 7. Conversación pasa a archived con operación completed_success -> replay rechazado con conversation_inactive, sin nueva reserva
      if (state.conversations[0]) {
        state.conversations[0].lifecycleStatus = "archived";
      }
      await expect(
        tx1Service.executeTx1(SUBJECT_A, {
          conversationId: convId,
          messageText: "Mensaje original idempotente",
          idempotencyKey: "idem_replay_lifecycle_01",
        })
      ).rejects.toThrow(/conversation_inactive/);
      expect(state.reservedQuotaCount).toBe(1);
      expect(state.operations).toHaveLength(1);

      // El chequeo de fingerprint original sigue vigente ante payload distinto
      await expect(
        tx1Service.executeTx1(SUBJECT_A, {
          conversationId: convId,
          messageText: "Payload adulterado con la misma idempotencyKey",
          idempotencyKey: "idem_replay_lifecycle_01",
        })
      ).rejects.toThrow(WorkspaceConversationIdempotencyConflictError);

      // 6. Conversación pasa a deleted con operación completed_success -> replay rechazado con conversation_inactive
      if (state.conversations[0]) {
        state.conversations[0].lifecycleStatus = "deleted";
      }
      await expect(
        tx1Service.executeTx1(SUBJECT_A, {
          conversationId: convId,
          messageText: "Mensaje original idempotente",
          idempotencyKey: "idem_replay_lifecycle_01",
        })
      ).rejects.toThrow(/conversation_inactive/);
      expect(state.reservedQuotaCount).toBe(1);

      // Restaurar conversación a active pero archivar proyecto padre -> replay rechazado con conversation_inactive
      if (state.conversations[0] && state.projects[0]) {
        state.conversations[0].lifecycleStatus = "active";
        state.projects[0].lifecycleStatus = "archived";
      }
      await expect(
        tx1Service.executeTx1(SUBJECT_A, {
          conversationId: convId,
          messageText: "Mensaje original idempotente",
          idempotencyKey: "idem_replay_lifecycle_01",
        })
      ).rejects.toThrow(/conversation_inactive/);
      expect(state.reservedQuotaCount).toBe(1);
    });
  });

  describe("2. Real PostgreSQL Physical Proofs (VERIFIED_ON_REAL_POSTGRESQL)", () => {
    const isTestDbConfigured =
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL) &&
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL);

    it.skipIf(!isTestDbConfigured)(
      "executes real physical proofs: migration idempotency, conditional constraints, TX1 persistence, concurrent idempotency, real quota reservation, safe replay, and full rollback",
      async () => {
        await withAppliedWorkspaceConversationMigrations(
          async (adminSql, runnerSql) => {
            // PROOF A: Idempotency of Migration 0049
            await expect(adminSql.unsafe(migration49Sql)).resolves.toBeDefined();

            // Verify physical columns on analysis_operations
            const opCols = await inspectColumns(adminSql, "hermes_control", "analysis_operations");
            const colNames = opCols.map((c) => c.column_name);
            expect(colNames).toContain("feature");
            expect(colNames).toContain("request_fingerprint");
            expect(colNames).toContain("record_id");
            expect(colNames).toContain("record_version");

            // Setup Seed Subjects
            const subjectA = "11111111-1111-4111-8111-111111111111";
            const subjectB = "22222222-2222-4222-8222-222222222222";
            const subjectLimited = "99999999-9999-4999-8999-999999999999";
            await adminSql`
              INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
              VALUES
                (${subjectA}, 'auth0', 'auth0|test_sub_a'),
                (${subjectB}, 'auth0', 'auth0|test_sub_b'),
                (${subjectLimited}, 'auth0', 'auth0|test_sub_limited')
            `;

            const now = new Date();
            const periodStart = new Date(now.getTime() - 86400000); // Yesterday
            const periodStartIso = periodStart.toISOString();
            const periodEnd = new Date(now.getTime() + 86400000 * 29); // 29 days ahead
            const periodEndIso = periodEnd.toISOString();
            const reservedExpiresAtIso = new Date(now.getTime() + 60000).toISOString();

            // Setup Commercial Entitlements for Subjects
            // subjectA & subjectB have generous monthly quota (50 units)
            // subjectLimited has quota limit of exactly 1 unit
            await adminSql`
              INSERT INTO hermes_control.subject_entitlements (
                subject_id, plan_tier, status, monthly_quota, period_start, period_end
              ) VALUES
                (${subjectA}, 'pro', 'active', 50, ${periodStartIso}, ${periodEndIso}),
                (${subjectB}, 'pro', 'active', 50, ${periodStartIso}, ${periodEndIso}),
                (${subjectLimited}, 'free', 'active', 1, ${periodStartIso}, ${periodEndIso})
            `;

            // Setup Conversations
            const convA = "33333333-3333-4333-8333-333333333331";
            const convA2 = "33333333-3333-4333-8333-333333333332";
            const convB = "44444444-4444-4444-8444-444444444441";
            const convLimited = "99999999-9999-4999-8999-999999999991";
            await adminSql`
              INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
              VALUES
                (${convA}, ${subjectA}, 'general', NULL, 0, 'active'),
                (${convA2}, ${subjectA}, 'general', NULL, 0, 'active'),
                (${convB}, ${subjectB}, 'general', NULL, 0, 'active'),
                (${convLimited}, ${subjectLimited}, 'general', NULL, 0, 'active')
            `;

            const runnerDb = drizzle(runnerSql, { schema });
            const coordinator = new PostgresWorkspaceCrossSchemaCoordinator(runnerDb);

            const testKey = Buffer.from(
              "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
              "hex"
            );
            const testKeyVersion = "key_v1";
            const testFingerprintSecret = "test_super_secret_fingerprint_key_at_least_32_bytes";

            const tx1Service = new PostgresWorkspaceTx1Service({
              coordinator,
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
              fingerprintSecret: testFingerprintSecret,
              now: () => now,
            });

            // ============================================================
            // PROOF B: Jurisprudence compatibility without regression
            // ============================================================
            // B.1: Valid jurisprudence operation with record_id and record_version succeeds
            const jurOpId = "55555555-5555-4555-8555-555555555501";
            await adminSql`
              INSERT INTO hermes_control.analysis_operations (
                id, subject_id, idempotency_key, feature, record_id, record_version, status,
                platform_cost_status, user_quota_status, units, quota_period_start,
                quota_period_end, reserved_expires_at
              ) VALUES (
                ${jurOpId}, ${subjectA}, 'idem_jur_1', 'jurisprudence_interpretation',
                'RES-2024-001', 1, 'reserved', 'none', 'reserved', 1,
                ${periodStartIso}, ${periodEndIso}, ${reservedExpiresAtIso}
              )
            `;
            const checkJur = await adminSql`SELECT id FROM hermes_control.analysis_operations WHERE id = ${jurOpId}`;
            expect(checkJur.length).toBe(1);

            // B.2: Jurisprudence operation without record_id is REJECTED by conditional check (23514)
            let jurNoRecordErr: unknown;
            try {
              await adminSql`
                INSERT INTO hermes_control.analysis_operations (
                  id, subject_id, idempotency_key, feature, record_id, record_version, status,
                  platform_cost_status, user_quota_status, units, quota_period_start,
                  quota_period_end, reserved_expires_at
                ) VALUES (
                  ${"55555555-5555-4555-8555-555555555502"}, ${subjectA}, 'idem_jur_bad',
                  'jurisprudence_interpretation', NULL, NULL, 'reserved', 'none', 'reserved', 1,
                  ${periodStartIso}, ${periodEndIso}, ${reservedExpiresAtIso}
                )
              `;
            } catch (err) {
              jurNoRecordErr = err;
            }
            expect(getPostgresErrorCode(jurNoRecordErr)).toBe("23514");

            // ============================================================
            // PROOF C: Conversational operation without artificial record_id
            // ============================================================
            // C.1: Conversational operation with fake/artificial record_id is REJECTED by conditional check (23514)
            let convFakeRecordErr: unknown;
            try {
              await adminSql`
                INSERT INTO hermes_control.analysis_operations (
                  id, subject_id, idempotency_key, feature, record_id, record_version, status,
                  platform_cost_status, user_quota_status, units, quota_period_start,
                  quota_period_end, reserved_expires_at
                ) VALUES (
                  ${"55555555-5555-4555-8555-555555555503"}, ${subjectA}, 'idem_conv_fake',
                  'workspace_conversation', 'FAKE-DOC-001', 1, 'reserved', 'none', 'reserved', 1,
                  ${periodStartIso}, ${periodEndIso}, ${reservedExpiresAtIso}
                )
              `;
            } catch (err) {
              convFakeRecordErr = err;
            }
            expect(getPostgresErrorCode(convFakeRecordErr)).toBe("23514");

            // ============================================================
            // PROOF D: Ownership validation
            // ============================================================
            await expect(
              tx1Service.executeTx1(subjectA, {
                conversationId: convB, // Belongs to Subject B!
                messageText: "¿Cuál es el plazo para contestar la demanda?",
                idempotencyKey: "idem_tx1_unauth_owner",
              })
            ).rejects.toThrow(WorkspaceConversationOwnershipError);

            // ============================================================
            // PROOF E: First Attempt Idempotent Insertion (TX1 PERSISTED) + Quota Reservation
            // ============================================================
            const tx1FirstResult = await tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Buenas tardes, necesito analizar la jurisprudencia aplicable.",
              idempotencyKey: "idem_tx1_key_001",
            });

            expect(tx1FirstResult.kind).toBe("persisted");
            if (tx1FirstResult.kind === "persisted") {
              expect(tx1FirstResult.turnSequence).toBe(1);
              expect(tx1FirstResult.status).toBe("reserved");
              expect(tx1FirstResult.userQuotaStatus).toBe("reserved");
              expect(tx1FirstResult.platformCostStatus).toBe("none");
              expect(tx1FirstResult.quotaPeriodStart.toISOString()).toBe(periodStart.toISOString());
              expect(tx1FirstResult.quotaPeriodEnd.toISOString()).toBe(periodEnd.toISOString());

              // Physical check on analysis_operations
              const savedOpRows = await adminSql`
                SELECT id, subject_id, idempotency_key, feature, record_id, record_version, status, request_fingerprint, quota_period_start, quota_period_end
                FROM hermes_control.analysis_operations
                WHERE id = ${tx1FirstResult.operationId}
              `;
              expect(savedOpRows.length).toBe(1);
              const op = requireDefined(savedOpRows[0], "Operation row must exist");
              expect(requireStringField(op, "feature")).toBe(WORKSPACE_CONVERSATION_FEATURE);
              expect(op.record_id).toBeNull();
              expect(op.record_version).toBeNull();
              expect(requireStringField(op, "status")).toBe("reserved");
              expect(requireStringField(op, "request_fingerprint")).toMatch(/^v1:[a-f0-9]{64}$/);

              // Physical check on subject_quota_usage: exactly 1 unit reserved!
              const quotaRows = await adminSql`
                SELECT subject_id, reserved_units, committed_units, pending_units
                FROM hermes_control.subject_quota_usage
                WHERE subject_id = ${subjectA}
              `;
              expect(quotaRows.length).toBe(1);
              expect(quotaRows[0]?.reserved_units).toBe(1);
              expect(quotaRows[0]?.committed_units).toBe(0);
              expect(quotaRows[0]?.pending_units).toBe(0);

              // Physical check on workspace_private.messages
              const savedMsgRows = await adminSql`
                SELECT id, subject_id, conversation_id, turn_sequence, message_role, operation_id, ciphertext, nonce, auth_tag
                FROM workspace_private.messages
                WHERE id = ${tx1FirstResult.messageId}
              `;
              expect(savedMsgRows.length).toBe(1);
              const msg = requireDefined(savedMsgRows[0], "Message row must exist");
              expect(requireStringField(msg, "operation_id")).toBe(tx1FirstResult.operationId);
              expect(requireStringField(msg, "message_role")).toBe("user");
              expect(msg.turn_sequence).toBe(1);

              // Verify decryption with contextual AAD
              const decrypted = decryptWorkspaceMessagePayload({
                envelope: {
                  keyVersion: testKeyVersion,
                  algorithm: "aes-256-gcm",
                  nonce: requireStringField(msg, "nonce"),
                  ciphertext: requireStringField(msg, "ciphertext"),
                  authTag: requireStringField(msg, "auth_tag"),
                },
                key: testKey,
                aad: {
                  subjectId: subjectA,
                  conversationId: convA,
                  turnSequence: 1,
                  messageRole: "user",
                },
              });
              expect(decrypted).toBe("Buenas tardes, necesito analizar la jurisprudencia aplicable.");
            }

            // ============================================================
            // PROOF F: Identical Replay (Zero duplicate messages, Zero additional quota reserved)
            // ============================================================
            const tx1ReplayResult = await tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Buenas tardes, necesito analizar la jurisprudencia aplicable.",
              idempotencyKey: "idem_tx1_key_001",
            });

            expect(tx1ReplayResult.kind).toBe("replay_in_flight");
            if (tx1ReplayResult.kind === "replay_in_flight") {
              if (tx1FirstResult.kind === "persisted") {
                expect(tx1ReplayResult.operationId).toBe(tx1FirstResult.operationId);
                expect(tx1ReplayResult.messageId).toBe(tx1FirstResult.messageId);
                expect(tx1ReplayResult.turnSequence).toBe(1);
                expect(tx1ReplayResult.status).toBe("reserved");
                expect(tx1ReplayResult.userQuotaStatus).toBe("reserved");
              }
            }

            // Verify quota was NOT incremented again (still exactly 1)
            const replayQuotaRows = await adminSql`
              SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
            `;
            expect(replayQuotaRows[0]?.reserved_units).toBe(1);

            // Total messages in convA must still be exactly 1
            const totalMsgs = await adminSql`
              SELECT count(*)::integer AS count FROM workspace_private.messages WHERE conversation_id = ${convA}
            `;
            expect(totalMsgs[0]?.count).toBe(1);

            // ============================================================
            // PROOF G: Idempotency Key Conflict (reused key with different payload)
            // ============================================================
            await expect(
              tx1Service.executeTx1(subjectA, {
                conversationId: convA,
                messageText: "DIFERENTE TEXTO CON LA MISMA IDEMPOTENCY KEY",
                idempotencyKey: "idem_tx1_key_001",
              })
            ).rejects.toThrow(WorkspaceConversationIdempotencyConflictError);

            // ============================================================
            // PROOF H: Concurrent Idempotency - Same Key & Same Payload (Proof A in prompt)
            // ============================================================
            // Two concurrent TX1 requests with exact same key and payload on same subject & conversation
            const concurrentSameKey1 = tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Consulta concurrente idéntica",
              idempotencyKey: "idem_concurrent_same_001",
            });
            const concurrentSameKey2 = tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Consulta concurrente idéntica",
              idempotencyKey: "idem_concurrent_same_001",
            });

            const [sameRes1, sameRes2] = await Promise.all([concurrentSameKey1, concurrentSameKey2]);
            const kinds = [sameRes1.kind, sameRes2.kind].sort();
            expect(kinds).toEqual(["persisted", "replay_in_flight"]);

            // Both results must point to the same operationId and same messageId
            expect(sameRes1.operationId).toBe(sameRes2.operationId);
            expect(sameRes1.messageId).toBe(sameRes2.messageId);
            expect(sameRes1.turnSequence).toBe(sameRes2.turnSequence);

            // Physical verification: exactly 1 operation exists for this key
            const checkConcurrentSameOp = await adminSql`
              SELECT id FROM hermes_control.analysis_operations WHERE idempotency_key = 'idem_concurrent_same_001'
            `;
            expect(checkConcurrentSameOp.length).toBe(1);

            // ============================================================
            // PROOF I: Concurrent Idempotency - Same Key Across Different Conversations (Proof B in prompt)
            // ============================================================
            // Two concurrent requests with same subject and key, but directed to convA vs convA2
            const concurrentDiffConv1 = tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Mensaje en conversación 1",
              idempotencyKey: "idem_cross_conv_001",
            });
            const concurrentDiffConv2 = tx1Service.executeTx1(subjectA, {
              conversationId: convA2,
              messageText: "Mensaje en conversación 2",
              idempotencyKey: "idem_cross_conv_001",
            });

            const diffConvResults = await Promise.allSettled([concurrentDiffConv1, concurrentDiffConv2]);
            const fulfilledDiff = diffConvResults.filter((r) => r.status === "fulfilled");
            const rejectedDiff = diffConvResults.filter((r) => r.status === "rejected");

            expect(fulfilledDiff.length).toBe(1);
            expect(rejectedDiff.length).toBe(1);
            if (rejectedDiff[0]?.status === "rejected") {
              expect(rejectedDiff[0].reason).toBeInstanceOf(
                WorkspaceConversationIdempotencyConflictError
              );
            }

            // ============================================================
            // PROOF J: Concurrent Idempotency - Same Key with Different Payload (Proof C in prompt)
            // ============================================================
            const concurrentDiffPayload1 = tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Texto A para prueba de colisión",
              idempotencyKey: "idem_diff_payload_001",
            });
            const concurrentDiffPayload2 = tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Texto B completamente diferente",
              idempotencyKey: "idem_diff_payload_001",
            });

            const diffPayloadResults = await Promise.allSettled([concurrentDiffPayload1, concurrentDiffPayload2]);
            const fulfilledPayload = diffPayloadResults.filter((r) => r.status === "fulfilled");
            const rejectedPayload = diffPayloadResults.filter((r) => r.status === "rejected");

            expect(fulfilledPayload.length).toBe(1);
            expect(rejectedPayload.length).toBe(1);
            if (rejectedPayload[0]?.status === "rejected") {
              expect(rejectedPayload[0].reason).toBeInstanceOf(
                WorkspaceConversationIdempotencyConflictError
              );
            }

            // ============================================================
            // PROOF K: Quota Limit Enforcement & Over-reservation Rejection (Proof F in prompt)
            // ============================================================
            // subjectLimited has monthlyQuota = 1.
            // Request 1: Succeeds and consumes the 1 available unit.
            const limitedRes1 = await tx1Service.executeTx1(subjectLimited, {
              conversationId: convLimited,
              messageText: "Primer mensaje de usuario limitado",
              idempotencyKey: "idem_limited_001",
            });
            expect(limitedRes1.kind).toBe("persisted");

            // Verify quota is now 1 (limit reached)
            const limitedQuotaRows1 = await adminSql`
              SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectLimited}
            `;
            expect(limitedQuotaRows1[0]?.reserved_units).toBe(1);

            // Request 2 with NEW idempotency key: MUST FAIL with WorkspaceConversationQuotaExhaustedError
            await expect(
              tx1Service.executeTx1(subjectLimited, {
                conversationId: convLimited,
                messageText: "Segundo mensaje que debe ser rechazado por cuota agotada",
                idempotencyKey: "idem_limited_002",
              })
            ).rejects.toThrow(WorkspaceConversationQuotaExhaustedError);

            // Verify no over-reservation occurred (still 1)
            const limitedQuotaRows2 = await adminSql`
              SELECT reserved_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectLimited}
            `;
            expect(limitedQuotaRows2[0]?.reserved_units).toBe(1);

            // Verify no operation was saved for idem_limited_002
            const checkExhaustedOp = await adminSql`
              SELECT id FROM hermes_control.analysis_operations WHERE idempotency_key = 'idem_limited_002'
            `;
            expect(checkExhaustedOp.length).toBe(0);

            // Replay of Request 1 on subjectLimited MUST STILL SUCCEED (does not consume extra quota)
            const limitedReplayRes = await tx1Service.executeTx1(subjectLimited, {
              conversationId: convLimited,
              messageText: "Primer mensaje de usuario limitado",
              idempotencyKey: "idem_limited_001",
            });
            expect(limitedReplayRes.kind).toBe("replay_in_flight");
            expect(limitedReplayRes.operationId).toBe(limitedRes1.operationId);

            // ============================================================
            // PROOF L: Entitlement Validation & Clock/Period Enforcement (Proof G in prompt)
            // ============================================================
            // Subject with non-existent entitlement fails
            const unentitledSubject = "88888888-8888-4888-8888-888888888888";
            await adminSql`
              INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
              VALUES (${unentitledSubject}, 'auth0', 'auth0|unentitled')
            `;
            const unentitledConv = "88888888-8888-4888-8888-888888888881";
            await adminSql`
              INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
              VALUES (${unentitledConv}, ${unentitledSubject}, 'general', NULL, 0, 'active')
            `;

            await expect(
              tx1Service.executeTx1(unentitledSubject, {
                conversationId: unentitledConv,
                messageText: "Intento sin entitlement",
                idempotencyKey: "idem_no_entitlement",
              })
            ).rejects.toThrow(WorkspaceConversationEntitlementError);

            // Subject with inactive entitlement fails
            const inactiveSubject = "77777777-7777-4777-8777-777777777777";
            await adminSql`
              INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
              VALUES (${inactiveSubject}, 'auth0', 'auth0|inactive')
            `;
            const inactiveConv = "77777777-7777-4777-8777-777777777771";
            await adminSql`
              INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
              VALUES (${inactiveConv}, ${inactiveSubject}, 'general', NULL, 0, 'active')
            `;
            await adminSql`
              INSERT INTO hermes_control.subject_entitlements (
                subject_id, plan_tier, status, monthly_quota, period_start, period_end
              ) VALUES
                (${inactiveSubject}, 'pro', 'suspended', 50, ${periodStartIso}, ${periodEndIso})
            `;

            await expect(
              tx1Service.executeTx1(inactiveSubject, {
                conversationId: inactiveConv,
                messageText: "Intento con cuenta inactiva",
                idempotencyKey: "idem_inactive_entitlement",
              })
            ).rejects.toThrow(WorkspaceConversationEntitlementError);

            // ============================================================
            // PROOF M: Orphaned Operation Replay Rejection (Proof I in prompt)
            // ============================================================
            // An existing operation without a linked user message throws WorkspaceConversationConsistencyError
            // (Eliminating fake fallback of empty IDs or turn 0)
            const orphanedOpId = "55555555-5555-4555-8555-555555555555";
            const orphanedKey = "idem_orphaned_op_001";
            const orphanedText = "Mensaje huérfano sin registro en messages";

            // Calculate exact fingerprint for this orphaned payload
            const tx1TestService = new PostgresWorkspaceTx1Service({
              coordinator,
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
              fingerprintSecret: testFingerprintSecret,
              now: () => now,
            });

            // Use the real fingerprint calculator so fingerprint matches
            const { computeWorkspaceRequestFingerprint } = await import(
              "@/lib/workspace/workspace-request-fingerprint"
            );
            const calculatedFp = computeWorkspaceRequestFingerprint({
              subjectId: subjectA,
              conversationId: convA,
              messageText: orphanedText,
              secret: testFingerprintSecret,
            });

            await adminSql`
              INSERT INTO hermes_control.analysis_operations (
                id, subject_id, idempotency_key, feature, request_fingerprint, record_id, record_version, status,
                platform_cost_status, user_quota_status, units, quota_period_start,
                quota_period_end, reserved_expires_at
              ) VALUES (
                ${orphanedOpId}, ${subjectA}, ${orphanedKey}, 'workspace_conversation',
                ${calculatedFp}, NULL, NULL, 'reserved', 'none', 'reserved', 1,
                ${periodStartIso}, ${periodEndIso}, ${reservedExpiresAtIso}
              )
            `;

            // When calling executeTx1, it must throw WorkspaceConversationConsistencyError (never returning empty string IDs or turn 0)
            await expect(
              tx1TestService.executeTx1(subjectA, {
                conversationId: convA,
                messageText: orphanedText,
                idempotencyKey: orphanedKey,
              })
            ).rejects.toThrow(WorkspaceConversationConsistencyError);

            // ============================================================
            // PROOF N: Serialized turn_sequence assignment under row lock
            // ============================================================
            // Two simultaneous requests against convA with distinct idempotency keys
            const concurrentReq1 = tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Mensaje concurrente 1",
              idempotencyKey: "idem_concurrent_001",
            });
            const concurrentReq2 = tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Mensaje concurrente 2",
              idempotencyKey: "idem_concurrent_002",
            });

            const [res1, res2] = await Promise.all([concurrentReq1, concurrentReq2]);
            expect(res1.kind).toBe("persisted");
            expect(res2.kind).toBe("persisted");

            const turnSeqs = [
              res1.kind === "persisted" ? res1.turnSequence : 0,
              res2.kind === "persisted" ? res2.turnSequence : 0,
            ].sort((a, b) => a - b);

            const t0 = turnSeqs[0];
            const t1 = turnSeqs[1];
            expect(t0).toBeDefined();
            expect(t1).toBeDefined();
            if (t0 !== undefined && t1 !== undefined) {
              expect(t1 - t0).toBe(1);
            }

            // ============================================================
            // PROOF O: Joint Rollback upon failure in TX1 (Proof H in prompt)
            // ============================================================
            const failingKey = "idem_tx1_fail_test";
            let tx1FailError: unknown;
            try {
              await coordinator.withTransaction(async (tx) => {
                const failOpId = "55555555-5555-4555-8555-555555555599";
                // Insert operation
                await tx.insert(analysisOperations).values({
                  id: failOpId,
                  subjectId: subjectA,
                  idempotencyKey: failingKey,
                  feature: WORKSPACE_CONVERSATION_FEATURE,
                  recordId: null,
                  recordVersion: null,
                  status: "reserved",
                  platformCostStatus: "none",
                  userQuotaStatus: "reserved",
                  units: 1,
                  quotaPeriodStart: now,
                  quotaPeriodEnd: now,
                  reservedExpiresAt: now,
                });
                // Force check constraint violation on messages (turn_sequence = 0)
                await tx.insert(workspaceMessages).values({
                  id: "77777777-7777-4777-8777-777777777799",
                  subjectId: subjectA,
                  conversationId: convA,
                  turnSequence: 0, // INVALID! Throws 23514
                  messageRole: "user",
                  lifecycleStatus: "active",
                  keyVersion: "v1",
                  algorithm: "aes-256-gcm",
                  nonce: "nonce",
                  ciphertext: "cipher",
                  authTag: "tag",
                  operationId: failOpId,
                });
              });
            } catch (err) {
              tx1FailError = err;
            }
            expect(tx1FailError).toBeDefined();

            // Physical verification: Neither the operation nor message exists
            const checkRolledOp = await adminSql`
              SELECT id FROM hermes_control.analysis_operations WHERE idempotency_key = ${failingKey}
            `;
            expect(checkRolledOp.length).toBe(0);

            // ============================================================
            // PROOF P: Cross-User Idempotency Isolation
            // ============================================================
            // Subject B using the same key string as Subject A operates independently
            const crossUserKey = "idem_shared_key_name";
            const subARes = await tx1Service.executeTx1(subjectA, {
              conversationId: convA,
              messageText: "Mensaje de Subject A",
              idempotencyKey: crossUserKey,
            });
            const subBRes = await tx1Service.executeTx1(subjectB, {
              conversationId: convB,
              messageText: "Mensaje de Subject B con misma clave",
              idempotencyKey: crossUserKey,
            });

            expect(subARes.kind).toBe("persisted");
            expect(subBRes.kind).toBe("persisted");
            expect(subARes.operationId).not.toBe(subBRes.operationId);

            // ============================================================
            // PROOF Q: Least Privilege Boundary Enforcement
            // ============================================================
            // workspace_coordinator_runtime cannot DELETE from messages
            let deleteAttemptErr: unknown;
            try {
              await coordinator.withTransaction(async (tx) => {
                await tx.execute(
                  sql`DELETE FROM workspace_private.messages WHERE conversation_id = ${convA}`
                );
              });
            } catch (err) {
              deleteAttemptErr = err;
            }
            expect(getPostgresErrorCode(deleteAttemptErr)).toBe("42501");

            // ============================================================
            // PROOF R: Absence of provider dispatch and concurrency leases in TX1
            // ============================================================
            // Verify concurrency_leases table is completely empty (TX1 never acquires leases)
            const leaseCount = await adminSql`
              SELECT count(*)::integer AS count FROM hermes_control.concurrency_leases
            `;
            expect(leaseCount[0]?.count).toBe(0);

            // ============================================================
            // PROOF S: Input Validation Failures fail closed before SQL execution
            // ============================================================
            await expect(
              tx1Service.executeTx1(subjectA, {
                conversationId: "invalid-uuid",
                messageText: "Hola",
                idempotencyKey: "key_valid",
              })
            ).rejects.toThrow(WorkspaceConversationValidationError);

            await expect(
              tx1Service.executeTx1(subjectA, {
                conversationId: convA,
                messageText: "", // empty text
                idempotencyKey: "key_valid",
              })
            ).rejects.toThrow(WorkspaceConversationValidationError);

            // ============================================================
            // PROOF T: Parent Project Guard & Replay Hardening (EVII-04-PRIVACY-03-PHASE-A1)
            // ============================================================
            const projTx1Id = "66666666-6666-4666-8666-666666666601";
            const convProjTx1Id = "66666666-6666-4666-8666-666666666602";
            await adminSql`
              INSERT INTO workspace_private.projects (
                id, subject_id, lifecycle_status
              ) VALUES (
                ${projTx1Id}, ${subjectA}, 'active'
              )
            `;
            await adminSql`
              INSERT INTO workspace_private.conversations (
                id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status
              ) VALUES (
                ${convProjTx1Id}, ${subjectA}, 'project', ${projTx1Id}, 0, 'active'
              )
            `;

            const projTurnRes = await tx1Service.executeTx1(subjectA, {
              conversationId: convProjTx1Id,
              messageText: "Mensaje en proyecto activo",
              idempotencyKey: "idem_proj_tx1_phase_a1",
            });
            expect(projTurnRes.kind).toBe("persisted");

            // Archivar proyecto padre -> bloquea nuevo turno y bloquea replay de idempotencyKey previo
            await adminSql`
              UPDATE workspace_private.projects
              SET lifecycle_status = 'archived'
              WHERE id = ${projTx1Id}
            `;
            await expect(
              tx1Service.executeTx1(subjectA, {
                conversationId: convProjTx1Id,
                messageText: "Nuevo turno bajo proyecto archivado",
                idempotencyKey: "idem_proj_tx1_new_blocked",
              })
            ).rejects.toThrow(WorkspaceConversationOwnershipError);

            await expect(
              tx1Service.executeTx1(subjectA, {
                conversationId: convProjTx1Id,
                messageText: "Mensaje en proyecto activo",
                idempotencyKey: "idem_proj_tx1_phase_a1",
              })
            ).rejects.toThrow(WorkspaceConversationOwnershipError);

            // Marcar proyecto padre como deleted -> también bloquea nuevo turno y replay
            await adminSql`
              UPDATE workspace_private.projects
              SET lifecycle_status = 'deleted'
              WHERE id = ${projTx1Id}
            `;
            await expect(
              tx1Service.executeTx1(subjectA, {
                conversationId: convProjTx1Id,
                messageText: "Mensaje en proyecto activo",
                idempotencyKey: "idem_proj_tx1_phase_a1",
              })
            ).rejects.toThrow(WorkspaceConversationOwnershipError);
          }
        );
      }
    );
  });
});
