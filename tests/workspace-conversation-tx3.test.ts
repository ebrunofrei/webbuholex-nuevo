/**
 * EVII-01B.3D-FIX-01: Workspace TX3 Encrypted Response Persistence & Authoritative Clock/Origin Verification
 *
 * Physical verification of:
 * 1. Respuesta legítima TX2 -> TX3 finalizada con token de autoridad
 * 2. Intento de respuesta no autorizada rechazado (tampered payload, forged token, wrong operation)
 * 3. Reutilización de autorización sin segundo despacho
 * 4. Error de lectura del reloj PostgreSQL (estructura inválida)
 * 5. Fecha inválida o estructura inesperada (NaN date, unparseable string, missing now)
 * 6. Rollback íntegro ante error de reloj (conserva operación, lease y cuota en DB)
 * 7. Replay idempotente (already_finalized)
 * 8. Cuota técnica capturada una sola vez (reserved -> committed)
 * 9. Concurrency lease liberado una sola vez
 * 10. Aislamiento estricto entre sujetos (owner_mismatch)
 * 11. Regresiones TX1 y TX2
 * 12. Regresiones Hermes Control y jurisprudencia
 */

import { describe, expect, it, vi } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import { type WorkspaceCoordinatorTransaction } from "@/database/roles";
import {
  decryptWorkspaceMessagePayload,
} from "@/lib/security/workspace-message-encryption";
import {
  PostgresWorkspaceCrossSchemaCoordinator,
  type WorkspaceCrossSchemaTransactionCoordinator,
} from "@/lib/workspace/workspace-cross-schema-coordinator";
import { PostgresWorkspaceTx1Service } from "@/lib/workspace/workspace-tx1-service";
import {
  PostgresWorkspaceTx2Service,
} from "@/lib/workspace/workspace-tx2-service";
import {
  type WorkspaceConversationDispatchRequest,
  type WorkspaceConversationProviderOutcome,
  type WorkspaceConversationProviderPort,
  computeResponseFingerprint,
} from "@/lib/workspace/workspace-tx2-types";
import {
  PostgresWorkspaceTx3Service,
  executeTx3FromTx2Result,
} from "@/lib/workspace/workspace-tx3-service";
import { PostgresWorkspaceConversationOrchestrator } from "@/lib/workspace/workspace-conversation-orchestrator";
import {
  parsePersistedAssistantPayload,
  WORKSPACE_ASSISTANT_ENVELOPE_FORMAT,
} from "@/lib/workspace/workspace-conversation-orchestrator-types";
import {
  WORKSPACE_TX3_STATUS_FLAGS,
  WorkspaceTx3ClockError,
  parseAuthoritativeClockTimestamp,
  verifyResponseAuthorityToken,
  normalizeWorkspaceProviderResponse,
  workspaceAssistantCitationSchema,
  workspaceAssistantUsageSchema,
  workspaceAssistantProviderMetadataSchema,
  workspaceAssistantResponseContentSchema,
  workspaceTx3FinalizeInputSchema,
} from "@/lib/workspace/workspace-tx3-types";
import { PostgresHermesProviderBoundaryCoordinator } from "@/lib/hermes/control/hermes-provider-boundary-coordinator";
import { PostgresHermesQuotaCoordinator } from "@/lib/hermes/control/hermes-quota-coordinator";
import type { HermesProviderBoundaryLimits } from "@/lib/hermes/control/hermes-provider-boundary-coordinator";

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
] as const;

class JurisprudenceMigrationTestHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JurisprudenceMigrationTestHarnessError";
  }
}

function requireStringField(row: unknown, key: string): string {
  if (
    typeof row === "object" &&
    row !== null &&
    key in row &&
    typeof (row as Record<string, unknown>)[key] === "string"
  ) {
    return (row as Record<string, unknown>)[key] as string;
  }
  throw new JurisprudenceMigrationTestHarnessError(
    `Expected string field "${key}" in row`
  );
}

function validateTestDatabaseUrl(env: NodeJS.ProcessEnv): URL {
  const rawUrl = env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL;
  if (!rawUrl) {
    throw new JurisprudenceMigrationTestHarnessError(
      "JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL must be defined"
    );
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new JurisprudenceMigrationTestHarnessError(
      "Invalid JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL format"
    );
  }
  const protocol = parsedUrl.protocol;
  if (protocol !== "postgres:" && protocol !== "postgresql:") {
    throw new JurisprudenceMigrationTestHarnessError(
      `Invalid protocol: ${protocol}`
    );
  }
  const hostname = parsedUrl.hostname;
  if (
    hostname !== "127.0.0.1" &&
    hostname !== "localhost" &&
    hostname !== "::1"
  ) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Host ${hostname} is not a loopback interface`
    );
  }
  return parsedUrl;
}

function validateAdminDatabaseUrl(
  env: NodeJS.ProcessEnv,
  runnerUrl: URL
): URL {
  const rawAdminUrl = env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL;
  if (!rawAdminUrl) {
    throw new JurisprudenceMigrationTestHarnessError(
      "JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL must be defined"
    );
  }
  let adminUrl: URL;
  try {
    adminUrl = new URL(rawAdminUrl);
  } catch {
    throw new JurisprudenceMigrationTestHarnessError(
      "Invalid JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL format"
    );
  }
  const protocol = adminUrl.protocol;
  if (protocol !== "postgres:" && protocol !== "postgresql:") {
    throw new JurisprudenceMigrationTestHarnessError(
      `Invalid admin protocol: ${protocol}`
    );
  }
  const hostname = adminUrl.hostname;
  if (
    hostname !== "127.0.0.1" &&
    hostname !== "localhost" &&
    hostname !== "::1"
  ) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Admin host ${hostname} is not a loopback interface`
    );
  }
  const runnerPort = runnerUrl.port || "5432";
  const adminPort = adminUrl.port || "5432";
  if (hostname !== runnerUrl.hostname || adminPort !== runnerPort) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Admin and runner connection strings must target the exact same PostgreSQL instance"
    );
  }
  if (adminUrl.pathname !== runnerUrl.pathname) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Admin and runner connection strings must target the exact same database"
    );
  }
  return adminUrl;
}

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

describe("EVII-01B.3D-FIX-01: Workspace TX3 Response Authority & Authoritative PostgreSQL Clock", () => {
  describe("1. Static Contracts, Invariants & Clock Fail-Closed Unit Proofs", () => {
    it("verifies migration 0052 file exists and grants minimal least-privilege lease finalization", () => {
      const migrationFile = join(
        process.cwd(),
        "database",
        "migrations",
        "0052_workspace_coordinator_lease_finalization.sql"
      );
      expect(existsSync(migrationFile)).toBe(true);

      const sqlContent = readFileSync(migrationFile, "utf8");
      expect(sqlContent).toContain("GRANT SELECT, UPDATE, DELETE ON TABLE");
      expect(sqlContent).toContain('"hermes_control"."concurrency_leases"');
      expect(sqlContent).toContain("TO workspace_coordinator_runtime");
      expect(sqlContent).not.toContain("GRANT INSERT");
      expect(sqlContent).not.toContain('"hermes_control"."provider_daily_usage"');
    });

    it("verifies migration journal tracks 0052", () => {
      const journalFile = join(
        process.cwd(),
        "database",
        "migrations",
        "meta",
        "_journal.json"
      );
      const journal = JSON.parse(readFileSync(journalFile, "utf8")) as {
        entries: Array<{ idx: number; tag: string }>;
      };
      const entry52 = journal.entries.find((e) => e.idx === 52);
      expect(entry52).toBeDefined();
      expect(entry52?.tag).toBe("0052_workspace_coordinator_lease_finalization");
    });

    it("verifies migration 0055 file exists and declares resolution_mode with CHECK constraints", () => {
      const migrationFile = join(
        process.cwd(),
        "database",
        "migrations",
        "0055_analysis_operations_resolution_mode.sql"
      );
      expect(existsSync(migrationFile)).toBe(true);

      const sqlContent = readFileSync(migrationFile, "utf8");
      expect(sqlContent).toContain('"resolution_mode" varchar(32)');
      expect(sqlContent).toContain('"analysis_operations_resolution_mode_check"');
      expect(sqlContent).toContain('"analysis_operations_resolution_mode_invariants_check"');
      expect(sqlContent).toContain("'persisted', 'discarded_inactive'");
      expect(sqlContent).toContain("'completed_success'");
      expect(sqlContent).toContain("'workspace_conversation'");
      expect(sqlContent).not.toContain("DEFAULT 'persisted'");
    });

    it("verifies migration journal tracks 0055", () => {
      const journalFile = join(
        process.cwd(),
        "database",
        "migrations",
        "meta",
        "_journal.json"
      );
      const journal = JSON.parse(readFileSync(journalFile, "utf8")) as {
        entries: Array<{ idx: number; tag: string }>;
      };
      const entry55 = journal.entries.find((e) => e.idx === 55);
      expect(entry55).toBeDefined();
      expect(entry55?.tag).toBe("0055_analysis_operations_resolution_mode");
    });

    it("verifies status flags for TX1, TX2, and TX3", () => {
      expect(WORKSPACE_TX3_STATUS_FLAGS.TX1_PERSISTENCE_PHYSICALLY_VERIFIED).toBe(
        "PHYSICALLY_VERIFIED"
      );
      expect(WORKSPACE_TX3_STATUS_FLAGS.TX2_DURABLE_DISPATCH_PHYSICALLY_VERIFIED).toBe(
        "PHYSICALLY_VERIFIED"
      );
      expect(WORKSPACE_TX3_STATUS_FLAGS.TX3_ATOMIC_RESPONSE_FINALIZATION_PHYSICALLY_VERIFIED).toBe(
        "PHYSICALLY_VERIFIED"
      );
    });

    it("parses valid Date and string timestamps via parseAuthoritativeClockTimestamp", () => {
      const testDate = new Date("2026-10-30T12:00:00.000Z");
      expect(parseAuthoritativeClockTimestamp([{ now: testDate }])).toEqual(testDate);

      const parsedFromString = parseAuthoritativeClockTimestamp([
        { now: "2026-10-30T12:00:00.000Z" },
      ]);
      expect(parsedFromString).toEqual(testDate);
    });

    it("fails closed on malformed clock query rows without falling back to local time", () => {
      expect(() => parseAuthoritativeClockTimestamp(null)).toThrow(WorkspaceTx3ClockError);
      expect(() => parseAuthoritativeClockTimestamp({})).toThrow(WorkspaceTx3ClockError);
      expect(() => parseAuthoritativeClockTimestamp([])).toThrow(WorkspaceTx3ClockError);
      expect(() => parseAuthoritativeClockTimestamp([{}, {}])).toThrow(WorkspaceTx3ClockError);
      expect(() => parseAuthoritativeClockTimestamp([{ other: "val" }])).toThrow(
        WorkspaceTx3ClockError
      );
      expect(() => parseAuthoritativeClockTimestamp([{ now: new Date(NaN) }])).toThrow(
        WorkspaceTx3ClockError
      );
      expect(() => parseAuthoritativeClockTimestamp([{ now: "invalid-date-string" }])).toThrow(
        WorkspaceTx3ClockError
      );
      expect(() => parseAuthoritativeClockTimestamp([{ now: 12345678 }])).toThrow(
        WorkspaceTx3ClockError
      );
    });

    it("verifies response authority token correctly and rejects tampering", () => {
      const secret = "test_super_secret_token_key_at_least_32_bytes_length";
      const opId = "11111111-1111-4111-8111-111111111111";
      const subId = "22222222-2222-4222-8222-222222222222";
      const leaseId = "33333333-3333-4333-8333-333333333333";
      const validResponse = { text: "Legitimate assistant response" };

      // Verify legitimate token matching
      const fp = computeResponseFingerprint(validResponse);
      const issuedAt = Date.now();
      const hmac = createHmac("sha256", secret)
        .update(`resp_auth:${opId}:${subId}:${leaseId}:${fp}:${issuedAt}`)
        .digest("hex");
      const validToken = `v1.resp.${opId}.${subId}.${leaseId}.${fp}.${issuedAt}.${hmac}`;

      expect(
        verifyResponseAuthorityToken({
          operationId: opId,
          subjectId: subId,
          leaseId,
          providerResponse: validResponse,
          responseAuthorityToken: validToken,
          tokenSecret: secret,
        })
      ).toBe(true);

      // Rejects tampered response text
      expect(
        verifyResponseAuthorityToken({
          operationId: opId,
          subjectId: subId,
          leaseId,
          providerResponse: { text: "Tampered response" },
          responseAuthorityToken: validToken,
          tokenSecret: secret,
        })
      ).toBe(false);

      // Rejects wrong operation
      expect(
        verifyResponseAuthorityToken({
          operationId: "44444444-4444-4444-8444-444444444444",
          subjectId: subId,
          leaseId,
          providerResponse: validResponse,
          responseAuthorityToken: validToken,
          tokenSecret: secret,
        })
      ).toBe(false);
    });

    it("normalizes provider responses safely and strips secrets and headers", () => {
      const validRaw = {
        assistantText: "Este es el análisis legal estructurado.",
        providerModel: {
          provider: "mock-llm",
          model: "hermes-legal-v1",
        },
        usage: {
          promptTokens: 120,
          completionTokens: 80,
          totalTokens: 200,
        },
        citations: [
          {
            title: "Casación N.° 1234-2022 Lima",
            year: 2022,
            source: "Poder Judicial del Perú",
          },
        ],
        technicalMetadata: {
          latencyMs: 340,
          finishReason: "stop",
          authorization: "Bearer secret-token-must-be-stripped",
          apiKey: "sk-secret-must-be-stripped",
        },
      };

      const normalized = normalizeWorkspaceProviderResponse(validRaw);
      expect(normalized).not.toBeNull();
      expect(normalized?.assistantText).toBe("Este es el análisis legal estructurado.");
      expect(normalized?.providerModel?.model).toBe("hermes-legal-v1");
      expect(normalized?.usage?.totalTokens).toBe(200);
      expect(normalized?.citations).toHaveLength(1);
      expect(normalized?.citations[0]?.title).toBe("Casación N.° 1234-2022 Lima");

      // Verify secrets stripped
      expect(normalized?.technicalMetadata?.latencyMs).toBe(340);
      expect(normalized?.technicalMetadata?.authorization).toBeUndefined();
      expect(normalized?.technicalMetadata?.apiKey).toBeUndefined();
    });

    it("validates Zod contracts for citations, usage, and finalize input requiring authority token", () => {
      expect(
        workspaceAssistantCitationSchema.safeParse({
          title: "Expediente N.° 00123-2021",
        }).success
      ).toBe(true);

      expect(
        workspaceAssistantUsageSchema.safeParse({
          promptTokens: 10,
          completionTokens: 20,
          totalTokens: 30,
        }).success
      ).toBe(true);

      expect(
        workspaceAssistantProviderMetadataSchema.safeParse({
          provider: "openai",
          model: "gpt-4o",
        }).success
      ).toBe(true);

      expect(
        workspaceAssistantResponseContentSchema.safeParse({
          assistantText: "Valid text",
          citations: [],
        }).success
      ).toBe(true);

      // Fails if responseAuthorityToken is missing
      expect(
        workspaceTx3FinalizeInputSchema.safeParse({
          operationId: "11111111-1111-4111-8111-111111111111",
          subjectId: "22222222-2222-4222-8222-222222222222",
          leaseId: "33333333-3333-4333-8333-333333333333",
          conversationId: "44444444-4444-4444-8444-444444444444",
          providerResponse: { text: "Hello" },
        }).success
      ).toBe(false);

      // Succeeds when valid responseAuthorityToken is present
      expect(
        workspaceTx3FinalizeInputSchema.safeParse({
          operationId: "11111111-1111-4111-8111-111111111111",
          subjectId: "22222222-2222-4222-8222-222222222222",
          leaseId: "33333333-3333-4333-8333-333333333333",
          conversationId: "44444444-4444-4444-8444-444444444444",
          responseAuthorityToken: "v1.resp.token_must_be_at_least_32_characters_length",
          providerResponse: { text: "Hello" },
        }).success
      ).toBe(true);
    });
  });

  describe("2. Real PostgreSQL Physical Proofs (VERIFIED_ON_REAL_POSTGRESQL)", () => {
    const isTestDbConfigured =
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL) &&
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL) &&
      process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true";

    it.skipIf(!isTestDbConfigured)(
      "EVII-04-PRIVACY-03-PHASE-A2.2-B2: executes all 13 physical proofs for TX3 Drain/Discard on PostgreSQL 17",
      async () => {
        await withAppliedWorkspaceConversationMigrations(async (adminSql, runnerSql) => {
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

          await adminSql`
            INSERT INTO hermes_control.subject_entitlements (
              subject_id, plan_tier, status, monthly_quota, period_start, period_end
            ) VALUES
              (${subjectA}, 'pro', 'active', 50, ${periodStartIso}, ${periodEndIso}),
              (${subjectB}, 'pro', 'active', 50, ${periodStartIso}, ${periodEndIso})
          `;

          // Setup Projects for Project-Scoped Conversations
          const projActive = "55555555-5555-4555-8555-555555555551";
          const projArchived = "55555555-5555-4555-8555-555555555552";
          const projDelReq = "55555555-5555-4555-8555-555555555553";

          await adminSql`
            INSERT INTO workspace_private.projects (id, subject_id, lifecycle_status, deletion_requested_at)
            VALUES
              (${projActive}, ${subjectA}, 'active', NULL),
              (${projArchived}, ${subjectA}, 'archived', NULL),
              (${projDelReq}, ${subjectA}, 'deletion_requested', ${now.toISOString()})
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

          let shouldProviderFail = false;
          let inFlightBarrier: {
            signalStarted: () => void;
            promiseToWait: Promise<void>;
          } | null = null;
          const b2ProviderCalls: WorkspaceConversationDispatchRequest[] = [];
          const fakeProviderPort: WorkspaceConversationProviderPort = {
            dispatchWorkspaceConversation: vi.fn(async (req: WorkspaceConversationDispatchRequest): Promise<WorkspaceConversationProviderOutcome> => {
              b2ProviderCalls.push(req);
              if (inFlightBarrier) {
                inFlightBarrier.signalStarted();
                await inFlightBarrier.promiseToWait;
              }
              if (shouldProviderFail) {
                return {
                  ok: false,
                  code: "provider_timeout",
                  message: "gateway_timeout_upstream",
                };
              }
              return {
                ok: true,
                rawResponse: {
                  assistantText: "Respuesta persistible o descartable de prueba.",
                  providerModel: { provider: "mock-llm", model: "hermes-pro-1" },
                  usage: { promptTokens: 30, completionTokens: 20, totalTokens: 50 },
                },
              };
            }),
          };

          const limits: HermesProviderBoundaryLimits = {
            concurrencyLimit: 10,
            dailyProviderCallLimit: 50,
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

          const tx3Service = new PostgresWorkspaceTx3Service({
            coordinator: crossSchemaCoordinator,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          const orchestrator = new PostgresWorkspaceConversationOrchestrator({
            tx1Service,
            tx2Service,
            tx3Service,
            coordinator: crossSchemaCoordinator,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            now: () => now,
          });

          const sqlErrorsDetected: Array<{ code: string; message: string }> = [];
          const recordSqlError = (err: unknown) => {
            if (typeof err === "object" && err !== null && "code" in err) {
              const code = String((err as Record<string, unknown>).code);
              sqlErrorsDetected.push({ code, message: String(err) });
            }
          };

          // =========================================================================
          // PRUEBA 1: Recurso activo durante todo el flujo
          // =========================================================================
          const conv1 = "33333333-3333-4333-8333-333333333341";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${conv1}, ${subjectA}, 'project', ${projActive}, 0, 'active')
          `;

          const tx1Res1 = await tx1Service.executeTx1(subjectA, {
            conversationId: conv1,
            messageText: "Pregunta prueba 1 recurso activo",
            idempotencyKey: "p1_active_idem",
          });
          expect(tx1Res1.kind).toBe("persisted");

          const tx2Res1 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1Res1.operationId,
          });
          expect(tx2Res1.kind).toBe("dispatch_completed");
          if (tx2Res1.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          const tx3Res1 = await executeTx3FromTx2Result(tx3Service, tx2Res1, {
            subjectId: subjectA,
            conversationId: conv1,
          });
          expect(tx3Res1.kind).toBe("finalized");
          if (tx3Res1.kind === "finalized") {
            expect(tx3Res1.status).toBe("completed_success");
            expect(tx3Res1.resolutionMode).toBe("persisted");
            expect(tx3Res1.userQuotaStatus).toBe("committed");
            expect(tx3Res1.platformCostStatus).toBe("assumed_incurred");
            expect(tx3Res1.leaseReleased).toBe(true);
            expect(tx3Res1.turnSequence).toBe(2);
          }

          const p1Op = await adminSql`
            SELECT resolution_mode, status FROM hermes_control.analysis_operations WHERE id = ${tx1Res1.operationId}::uuid
          `;
          expect(p1Op[0]!["resolution_mode"]).toBe("persisted");
          expect(p1Op[0]!["status"]).toBe("completed_success");

          // Verificar en DB: 1 mensaje assistant, last_turn_sequence = 2, lease eliminado
          const p1Msgs = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${conv1}::uuid AND message_role = 'assistant'
          `;
          expect(Number(p1Msgs[0]!["count"])).toBe(1);

          const p1Conv = await adminSql`
            SELECT last_turn_sequence FROM workspace_private.conversations WHERE id = ${conv1}::uuid
          `;
          expect(Number(p1Conv[0]!["last_turn_sequence"])).toBe(2);

          const p1Lease = await adminSql`
            SELECT count(*) AS count FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Res1.operationId}::uuid
          `;
          expect(Number(p1Lease[0]!["count"])).toBe(0);

          // =========================================================================
          // PRUEBA 2: Conversación archived mientras el proveedor está en vuelo
          // =========================================================================
          const conv2 = "33333333-3333-4333-8333-333333333342";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${conv2}, ${subjectA}, 'general', NULL, 0, 'active')
          `;

          const tx1Res2 = await tx1Service.executeTx1(subjectA, {
            conversationId: conv2,
            messageText: "Pregunta prueba 2 archived en vuelo",
            idempotencyKey: "p2_archived_idem",
          });
          expect(tx1Res2.kind).toBe("persisted");

          const tx2Res2 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1Res2.operationId,
          });
          expect(tx2Res2.kind).toBe("dispatch_completed");
          if (tx2Res2.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Archivar conversación MIENTRAS el proveedor ya fue despachado (dispatch_consumed_at IS NOT NULL)
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
            WHERE id = ${conv2}::uuid
          `;

          const tx3Res2 = await executeTx3FromTx2Result(tx3Service, tx2Res2, {
            subjectId: subjectA,
            conversationId: conv2,
          });
          expect(tx3Res2.kind).toBe("discarded_inactive");
          if (tx3Res2.kind === "discarded_inactive") {
            expect(tx3Res2.status).toBe("completed_success");
            expect(tx3Res2.resolutionMode).toBe("discarded_inactive");
            expect(tx3Res2.userQuotaStatus).toBe("committed");
            expect(tx3Res2.platformCostStatus).toBe("assumed_incurred");
            expect(tx3Res2.leaseReleased).toBe(true);
            expect("normalizedResponse" in tx3Res2).toBe(false);
          }

          const p2Op = await adminSql`
            SELECT resolution_mode, status FROM hermes_control.analysis_operations WHERE id = ${tx1Res2.operationId}::uuid
          `;
          expect(p2Op[0]!["resolution_mode"]).toBe("discarded_inactive");
          expect(p2Op[0]!["status"]).toBe("completed_success");

          // Esperado: 0 mensajes assistant nuevos
          const p2Msgs = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${conv2}::uuid AND message_role = 'assistant'
          `;
          expect(Number(p2Msgs[0]!["count"])).toBe(0);

          // Esperado: last_turn_sequence intacto (= 1 del user message)
          const p2Conv = await adminSql`
            SELECT last_turn_sequence FROM workspace_private.conversations WHERE id = ${conv2}::uuid
          `;
          expect(Number(p2Conv[0]!["last_turn_sequence"])).toBe(1);

          // Lease liberado
          const p2Lease = await adminSql`
            SELECT count(*) AS count FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Res2.operationId}::uuid
          `;
          expect(Number(p2Lease[0]!["count"])).toBe(0);

          // Verificar que el orquestador traduce a conversation_inactive sin exponer datos
          const orchReplayRes = await orchestrator.processConversationMessage(subjectA, {
            conversationId: conv2,
            messageText: "Pregunta prueba 2 archived en vuelo",
            idempotencyKey: "p2_archived_idem",
          });
          expect(orchReplayRes.kind).toBe("conversation_inactive");

          // =========================================================================
          // PRUEBA 3: Conversación deletion_requested durante el proveedor en vuelo
          // =========================================================================
          const conv3 = "33333333-3333-4333-8333-333333333343";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${conv3}, ${subjectA}, 'general', NULL, 0, 'active')
          `;

          const tx1Res3 = await tx1Service.executeTx1(subjectA, {
            conversationId: conv3,
            messageText: "Pregunta prueba 3 deletion_requested en vuelo",
            idempotencyKey: "p3_del_req_idem",
          });
          expect(tx1Res3.kind).toBe("persisted");

          const tx2Res3 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1Res3.operationId,
          });
          expect(tx2Res3.kind).toBe("dispatch_completed");
          if (tx2Res3.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // deletion_requested en vuelo
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'deletion_requested', deletion_requested_at = ${now.toISOString()}
            WHERE id = ${conv3}::uuid
          `;

          const tx3Res3 = await executeTx3FromTx2Result(tx3Service, tx2Res3, {
            subjectId: subjectA,
            conversationId: conv3,
          });
          expect(tx3Res3.kind).toBe("discarded_inactive");

          const p3Msgs = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${conv3}::uuid AND message_role = 'assistant'
          `;
          expect(Number(p3Msgs[0]!["count"])).toBe(0);

          const p3Conv = await adminSql`
            SELECT last_turn_sequence FROM workspace_private.conversations WHERE id = ${conv3}::uuid
          `;
          expect(Number(p3Conv[0]!["last_turn_sequence"])).toBe(1);

          // =========================================================================
          // PRUEBA 4: Proyecto padre archived mientras la conversación sigue active
          // =========================================================================
          const proj4 = "55555555-5555-4555-8555-555555555554";
          const conv4 = "33333333-3333-4333-8333-333333333344";
          await adminSql`
            INSERT INTO workspace_private.projects (id, subject_id, lifecycle_status)
            VALUES (${proj4}, ${subjectA}, 'active')
          `;
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${conv4}, ${subjectA}, 'project', ${proj4}, 0, 'active')
          `;

          const tx1Res4 = await tx1Service.executeTx1(subjectA, {
            conversationId: conv4,
            messageText: "Pregunta prueba 4 proyecto archived",
            idempotencyKey: "p4_proj_archived_idem",
          });
          expect(tx1Res4.kind).toBe("persisted");

          const tx2Res4 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1Res4.operationId,
          });
          expect(tx2Res4.kind).toBe("dispatch_completed");
          if (tx2Res4.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Archivar SOLO el proyecto padre; conversación permanece active
          await adminSql`
            UPDATE workspace_private.projects
            SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
            WHERE id = ${proj4}::uuid
          `;

          const tx3Res4 = await executeTx3FromTx2Result(tx3Service, tx2Res4, {
            subjectId: subjectA,
            conversationId: conv4,
          });
          expect(tx3Res4.kind).toBe("discarded_inactive");

          const p4Msgs = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${conv4}::uuid AND message_role = 'assistant'
          `;
          expect(Number(p4Msgs[0]!["count"])).toBe(0);

          // =========================================================================
          // PRUEBA 5: Proyecto deletion_requested
          // =========================================================================
          const proj5 = "55555555-5555-4555-8555-555555555555";
          const conv5 = "33333333-3333-4333-8333-333333333345";
          await adminSql`
            INSERT INTO workspace_private.projects (id, subject_id, lifecycle_status)
            VALUES (${proj5}, ${subjectA}, 'active')
          `;
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${conv5}, ${subjectA}, 'project', ${proj5}, 0, 'active')
          `;

          const tx1Res5 = await tx1Service.executeTx1(subjectA, {
            conversationId: conv5,
            messageText: "Pregunta prueba 5 proyecto deletion_requested",
            idempotencyKey: "p5_proj_del_req_idem",
          });
          expect(tx1Res5.kind).toBe("persisted");

          const tx2Res5 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1Res5.operationId,
          });
          expect(tx2Res5.kind).toBe("dispatch_completed");
          if (tx2Res5.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          await adminSql`
            UPDATE workspace_private.projects
            SET lifecycle_status = 'deletion_requested', deletion_requested_at = ${now.toISOString()}
            WHERE id = ${proj5}::uuid
          `;

          const tx3Res5 = await executeTx3FromTx2Result(tx3Service, tx2Res5, {
            subjectId: subjectA,
            conversationId: conv5,
          });
          expect(tx3Res5.kind).toBe("discarded_inactive");

          const p5Msgs = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${conv5}::uuid AND message_role = 'assistant'
          `;
          expect(Number(p5Msgs[0]!["count"])).toBe(0);

          // =========================================================================
          // PRUEBA 6: Mensaje USER inactivo antes de TX3
          // =========================================================================
          const conv6 = "33333333-3333-4333-8333-333333333346";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${conv6}, ${subjectA}, 'general', NULL, 0, 'active')
          `;

          const tx1Res6 = await tx1Service.executeTx1(subjectA, {
            conversationId: conv6,
            messageText: "Pregunta prueba 6 user message inactivo",
            idempotencyKey: "p6_user_msg_inactive_idem",
          });
          expect(tx1Res6.kind).toBe("persisted");

          const tx2Res6 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1Res6.operationId,
          });
          expect(tx2Res6.kind).toBe("dispatch_completed");
          if (tx2Res6.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Archivar el mensaje USER antes de TX3
          await adminSql`
            UPDATE workspace_private.messages
            SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
            WHERE id = ${tx1Res6.messageId}::uuid
          `;

          const tx3Res6 = await executeTx3FromTx2Result(tx3Service, tx2Res6, {
            subjectId: subjectA,
            conversationId: conv6,
          });
          expect(tx3Res6.kind).toBe("discarded_inactive");

          const p6Msgs = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${conv6}::uuid AND message_role = 'assistant'
          `;
          expect(Number(p6Msgs[0]!["count"])).toBe(0);

          // =========================================================================
          // PRUEBA 7: ARCHIVE después de que TX3 adquirió bloqueos de fila
          // Precedencia transaccional clara sin persistencias posteriores a baja confirmada
          // =========================================================================
          const conv7 = "33333333-3333-4333-8333-333333333347";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${conv7}, ${subjectA}, 'general', NULL, 0, 'active')
          `;

          const tx1Res7 = await tx1Service.executeTx1(subjectA, {
            conversationId: conv7,
            messageText: "Pregunta prueba 7 precedencia transaccional",
            idempotencyKey: "p7_precedence_idem",
          });
          expect(tx1Res7.kind).toBe("persisted");

          const tx2Res7 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1Res7.operationId,
          });
          expect(tx2Res7.kind).toBe("dispatch_completed");
          if (tx2Res7.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Caso B: Baja confirmada previamente -> TX3 no debe persistir assistant
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
            WHERE id = ${conv7}::uuid
          `;

          const tx3Res7 = await executeTx3FromTx2Result(tx3Service, tx2Res7, {
            subjectId: subjectA,
            conversationId: conv7,
          });
          expect(tx3Res7.kind).toBe("discarded_inactive");

          const p7Msgs = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${conv7}::uuid AND message_role = 'assistant'
          `;
          expect(Number(p7Msgs[0]!["count"])).toBe(0);

          // =========================================================================
          // PRUEBA 8: Reintento de TX3 después de descarte
          // Esperado: 0 nuevas filas y 0 doble cargo
          // =========================================================================
          const quotaBeforeReplay = await adminSql`
            SELECT reserved_units, committed_units
            FROM hermes_control.subject_quota_usage
            WHERE subject_id = ${subjectA}::uuid
          `;
          const committedBefore = Number(quotaBeforeReplay[0]!["committed_units"]);

          const replayRes2 = await executeTx3FromTx2Result(tx3Service, tx2Res2, {
            subjectId: subjectA,
            conversationId: conv2,
          });
          expect(replayRes2.kind).toBe("discarded_inactive");
          if (replayRes2.kind === "discarded_inactive") {
            expect(replayRes2.resolutionMode).toBe("discarded_inactive");
          }

          // PRUEBA C: DISCARD -> RESTORE -> REPLAY (inmutable)
          // Restaurar conv2 a 'active'
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'active', archived_at = NULL
            WHERE id = ${conv2}::uuid
          `;
          const restoreReplayRes = await executeTx3FromTx2Result(tx3Service, tx2Res2, {
            subjectId: subjectA,
            conversationId: conv2,
          });
          expect(restoreReplayRes.kind).toBe("discarded_inactive");
          if (restoreReplayRes.kind === "discarded_inactive") {
            expect(restoreReplayRes.resolutionMode).toBe("discarded_inactive");
          }
          // Y devolver conv2 a archived
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
            WHERE id = ${conv2}::uuid
          `;

          // 0 nuevas filas en messages
          const p8Msgs = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${conv2}::uuid
          `;
          expect(Number(p8Msgs[0]!["count"])).toBe(1); // Sólo el mensaje user inicial

          // 0 doble cargo en cuota
          const quotaAfterReplay = await adminSql`
            SELECT reserved_units, committed_units
            FROM hermes_control.subject_quota_usage
            WHERE subject_id = ${subjectA}::uuid
          `;
          const committedAfter = Number(quotaAfterReplay[0]!["committed_units"]);
          expect(committedAfter).toBe(committedBefore);

          // =========================================================================
          // PRUEBA 9: Dos finalizaciones simultáneas
          // Esperado: una sola transición terminal
          // =========================================================================
          const conv9 = "33333333-3333-4333-8333-333333333349";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${conv9}, ${subjectA}, 'general', NULL, 0, 'active')
          `;

          const tx1Res9 = await tx1Service.executeTx1(subjectA, {
            conversationId: conv9,
            messageText: "Pregunta prueba 9 finalizaciones concurrentes",
            idempotencyKey: "p9_concurrent_idem",
          });
          expect(tx1Res9.kind).toBe("persisted");

          const tx2Res9 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1Res9.operationId,
          });
          expect(tx2Res9.kind).toBe("dispatch_completed");
          if (tx2Res9.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Disparar simultáneamente dos llamadas TX3
          const [res9A, res9B] = await Promise.all([
            executeTx3FromTx2Result(tx3Service, tx2Res9, {
              subjectId: subjectA,
              conversationId: conv9,
            }).catch((err) => {
              recordSqlError(err);
              throw err;
            }),
            executeTx3FromTx2Result(tx3Service, tx2Res9, {
              subjectId: subjectA,
              conversationId: conv9,
            }).catch((err) => {
              recordSqlError(err);
              throw err;
            }),
          ]);

          const kinds9 = [res9A.kind, res9B.kind].sort();
          expect(kinds9).toEqual(["already_finalized", "finalized"]);

          // Exactamente 1 mensaje assistant insertado
          const p9Msgs = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${conv9}::uuid AND message_role = 'assistant'
          `;
          expect(Number(p9Msgs[0]!["count"])).toBe(1);

          // =========================================================================
          // PRUEBA 10: Subject B intenta finalizar operación de Subject A
          // Esperado: rechazo fail-closed
          // =========================================================================
          const conv10B = "33333333-3333-4333-8333-333333333350";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${conv10B}, ${subjectB}, 'general', NULL, 0, 'active')
          `;

          // Sujeto B intenta finalizar tx2Res1 con su propio subjectId pero token de A
          const crossSubjectRes = await tx3Service.finalizeResponse({
            operationId: tx1Res1.operationId,
            subjectId: subjectB,
            leaseId: tx2Res1.leaseId,
            conversationId: conv10B,
            responseAuthorityToken: tx2Res1.responseAuthorityToken,
            providerResponse: tx2Res1.providerResponse,
          });
          expect(crossSubjectRes.kind).toBe("response_invalid");

          // Bridge executeTx3FromTx2Result rechaza owner_mismatch
          const bridgeMismatchRes = await executeTx3FromTx2Result(tx3Service, tx2Res1, {
            subjectId: subjectB,
            conversationId: conv10B,
          });
          expect(bridgeMismatchRes.kind).toBe("owner_mismatch");

          // =========================================================================
          // PRUEBA 11: Errores/timeout después de dispatch_consumed_at
          // Esperado: outcome_unknown preservado
          // =========================================================================
          const conv11 = "33333333-3333-4333-8333-333333333351";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${conv11}, ${subjectA}, 'general', NULL, 0, 'active')
          `;

          const tx1Res11 = await tx1Service.executeTx1(subjectA, {
            conversationId: conv11,
            messageText: "Pregunta prueba 11 timeout de proveedor",
            idempotencyKey: "p11_timeout_idem",
          });
          expect(tx1Res11.kind).toBe("persisted");

          // Simular fallo de proveedor después del consumo de token
          shouldProviderFail = true;
          const tx2Res11 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1Res11.operationId,
          });
          shouldProviderFail = false;

          expect(tx2Res11.kind).toBe("dispatch_uncertain_outcome");
          if (tx2Res11.kind === "dispatch_uncertain_outcome") {
            expect(tx2Res11.status).toBe("outcome_unknown");
            expect(tx2Res11.userQuotaStatus).toBe("policy_pending");
            expect(tx2Res11.platformCostStatus).toBe("indeterminate");
          }

          // En DB: operación en outcome_unknown con policy_pending
          const op11Db = await adminSql`
            SELECT status, user_quota_status, platform_cost_status
            FROM hermes_control.analysis_operations
            WHERE id = ${tx1Res11.operationId}::uuid
          `;
          expect(op11Db[0]!["status"]).toBe("outcome_unknown");
          expect(op11Db[0]!["user_quota_status"]).toBe("policy_pending");

          // Intento de finalizar con TX3 debe ser rechazado como consistency_failure
          const badTx3OnTimeout = await tx3Service.finalizeResponse({
            operationId: tx1Res11.operationId,
            subjectId: subjectA,
            leaseId: "00000000-0000-4000-8000-000000000000",
            conversationId: conv11,
            responseAuthorityToken: "v1.resp.bad.token.signature.at.least.32.characters.long",
            providerResponse: { assistantText: "text" },
          });
          expect(badTx3OnTimeout.kind).toBe("response_invalid");

          expect(b2ProviderCalls.length).toBeGreaterThan(0);

          // =========================================================================
          // PRUEBA 12: Reconciliación de cuota y lease en todos los caminos terminales
          // =========================================================================
          // Operaciones terminales:
          // Op1: completed_success (finalized) -> 1 unit committed
          // Op2: completed_success (discarded_inactive) -> 1 unit committed
          // Op3: completed_success (discarded_inactive) -> 1 unit committed
          // Op4: completed_success (discarded_inactive) -> 1 unit committed
          // Op5: completed_success (discarded_inactive) -> 1 unit committed
          // Op6: completed_success (discarded_inactive) -> 1 unit committed
          // Op7: completed_success (discarded_inactive) -> 1 unit committed
          // Op9: completed_success (finalized) -> 1 unit committed
          // Op11: outcome_unknown -> 1 unit policy_pending
          // Total Op A: 8 committed + 1 pending = 9 units. reserved_units = 0!
          const quotaFinal = await adminSql`
            SELECT reserved_units, committed_units, pending_units
            FROM hermes_control.subject_quota_usage
            WHERE subject_id = ${subjectA}::uuid
          `;
          expect(Number(quotaFinal[0]!["reserved_units"])).toBe(0);
          expect(Number(quotaFinal[0]!["committed_units"])).toBe(8);
          expect(Number(quotaFinal[0]!["pending_units"])).toBe(1);

          // Cero leases activos para operaciones terminales (op1, 2, 3, 4, 5, 6, 7, 9)
          const terminalOpIds = [
            tx1Res1.operationId,
            tx1Res2.operationId,
            tx1Res3.operationId,
            tx1Res4.operationId,
            tx1Res5.operationId,
            tx1Res6.operationId,
            tx1Res7.operationId,
            tx1Res9.operationId,
          ];
          for (const opId of terminalOpIds) {
            const lingering = await adminSql`
              SELECT count(*) AS count FROM hermes_control.concurrency_leases
              WHERE operation_id = ${opId}::uuid
            `;
            expect(Number(lingering[0]!["count"])).toBe(0);
          }

          // =========================================================================
          // PRUEBA 13: Sin SQLSTATE 40P01 ni 23503 en los escenarios concurrentes
          // =========================================================================
          const deadlockErrors = sqlErrorsDetected.filter(e => e.code === "40P01");
          const fkErrors = sqlErrorsDetected.filter(e => e.code === "23503");
          expect(deadlockErrors).toHaveLength(0);
          expect(fkErrors).toHaveLength(0);

          // Limpiar el lease en incertidumbre de Op11 para permitir nuevos despachos de Subject A
          await adminSql`
            DELETE FROM hermes_control.concurrency_leases
            WHERE operation_id = ${tx1Res11.operationId}::uuid
          `;

          // =========================================================================
          // PRUEBA 14: Distinción Rigurosa de Idempotencia (Section II)
          // =========================================================================
          // Caso A: Finalización exitosa persistida (asistente presente) -> already_finalized
          const convIdemA = "33333333-3333-4333-8333-333333333371";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${convIdemA}, ${subjectA}, 'general', NULL, 0, 'active')
          `;
          const tx1IdemA = await tx1Service.executeTx1(subjectA, {
            conversationId: convIdemA,
            messageText: "Pregunta Caso A Idempotencia",
            idempotencyKey: "idem_case_a_idempotence",
          });
          expect(tx1IdemA.kind).toBe("persisted");
          const tx2IdemA = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1IdemA.operationId,
          });
          expect(tx2IdemA.kind).toBe("dispatch_completed");
          if (tx2IdemA.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          const tx3IdemA = await executeTx3FromTx2Result(tx3Service, tx2IdemA, {
            subjectId: subjectA,
            conversationId: convIdemA,
          });
          expect(tx3IdemA.kind).toBe("finalized");

          // Replay con mensaje asistente existente -> Caso A (already_finalized)
          const replayIdemA = await executeTx3FromTx2Result(tx3Service, tx2IdemA, {
            subjectId: subjectA,
            conversationId: convIdemA,
          });
          expect(replayIdemA.kind).toBe("already_finalized");

          // Caso C: Inconsistencia de persistencia o ausencia inesperada de mensaje.
          // Operación en completed_success sin mensaje asistente, pero recursos siguen activos.
          // El sistema DEBE fallar cerrado retornando consistency_failure (Fail Closed), nunca clasificar C como B.
          const convCorrupt = "33333333-3333-4333-8333-333333333372";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${convCorrupt}, ${subjectA}, 'general', NULL, 0, 'active')
          `;
          const tx1Corrupt = await tx1Service.executeTx1(subjectA, {
            conversationId: convCorrupt,
            messageText: "Pregunta Caso C Corrupción",
            idempotencyKey: "idem_case_c_corruption",
          });
          expect(tx1Corrupt.kind).toBe("persisted");
          const tx2Corrupt = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1Corrupt.operationId,
          });
          expect(tx2Corrupt.kind).toBe("dispatch_completed");
          if (tx2Corrupt.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Forzar en DB status = completed_success directamente SIN mensaje assistant
          await adminSql`
            UPDATE hermes_control.analysis_operations
            SET status = 'completed_success', user_quota_status = 'committed', platform_cost_status = 'assumed_incurred'
            WHERE id = ${tx1Corrupt.operationId}::uuid
          `;

          // Al re-ejecutar TX3 sobre este estado inconsistente:
          // Recursos activos + 0 mensajes asistente -> consistency_failure (fail closed)
          const corruptRes = await executeTx3FromTx2Result(tx3Service, tx2Corrupt, {
            subjectId: subjectA,
            conversationId: convCorrupt,
          });
          expect(corruptRes.kind).toBe("consistency_failure");
          if (corruptRes.kind === "consistency_failure") {
            expect(corruptRes.reason).toBe("operation_completed_without_assistant_message");
          }

          // Limpiar el lease de la operación corrupta para permitir despachos subsiguientes
          await adminSql`
            DELETE FROM hermes_control.concurrency_leases
            WHERE operation_id = ${tx1Corrupt.operationId}::uuid
          `;

          // PRUEBA D: PERSIST -> pérdida anómala de assistant -> ARCHIVE -> REPLAY -> consistency_failure
          const convPruebaD = "33333333-3333-4333-8333-333333333373";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${convPruebaD}, ${subjectA}, 'general', NULL, 0, 'active')
          `;
          const tx1D = await tx1Service.executeTx1(subjectA, {
            conversationId: convPruebaD,
            messageText: "Pregunta Prueba D",
            idempotencyKey: "idem_prueba_d",
          });
          expect(tx1D.kind).toBe("persisted");
          const tx2D = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1D.operationId,
          });
          expect(tx2D.kind).toBe("dispatch_completed");
          if (tx2D.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");
          const tx3D = await executeTx3FromTx2Result(tx3Service, tx2D, {
            subjectId: subjectA,
            conversationId: convPruebaD,
          });
          expect(tx3D.kind).toBe("finalized");
          // Pérdida anómala de assistant
          await adminSql`
            DELETE FROM workspace_private.messages
            WHERE conversation_id = ${convPruebaD}::uuid AND message_role = 'assistant'
          `;
          // ARCHIVE conversación
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
            WHERE id = ${convPruebaD}::uuid
          `;
          // Replay
          const replayD = await executeTx3FromTx2Result(tx3Service, tx2D, {
            subjectId: subjectA,
            conversationId: convPruebaD,
          });
          expect(replayD.kind).toBe("consistency_failure");
          if (replayD.kind === "consistency_failure") {
            expect(replayD.reason).toBe("operation_completed_without_assistant_message");
          }

          // PRUEBA E: LEGACY NULL con assistant válido -> already_finalized
          const convPruebaE = "33333333-3333-4333-8333-333333333374";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${convPruebaE}, ${subjectA}, 'general', NULL, 0, 'active')
          `;
          const tx1E = await tx1Service.executeTx1(subjectA, {
            conversationId: convPruebaE,
            messageText: "Pregunta Prueba E Legacy NULL",
            idempotencyKey: "idem_prueba_e",
          });
          expect(tx1E.kind).toBe("persisted");
          const tx2E = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1E.operationId,
          });
          expect(tx2E.kind).toBe("dispatch_completed");
          if (tx2E.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");
          const tx3E = await executeTx3FromTx2Result(tx3Service, tx2E, {
            subjectId: subjectA,
            conversationId: convPruebaE,
          });
          expect(tx3E.kind).toBe("finalized");
          // Simular fila legacy pre-0055: resolution_mode = NULL
          await adminSql`
            UPDATE hermes_control.analysis_operations
            SET resolution_mode = NULL
            WHERE id = ${tx1E.operationId}::uuid
          `;
          const replayE = await executeTx3FromTx2Result(tx3Service, tx2E, {
            subjectId: subjectA,
            conversationId: convPruebaE,
          });
          expect(replayE.kind).toBe("already_finalized");
          if (replayE.kind === "already_finalized") {
            expect(replayE.resolutionMode).toBeNull();
          }

          // PRUEBA F: LEGACY NULL sin assistant -> consistency_failure
          const convPruebaF = "33333333-3333-4333-8333-333333333375";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${convPruebaF}, ${subjectA}, 'general', NULL, 0, 'active')
          `;
          const tx1F = await tx1Service.executeTx1(subjectA, {
            conversationId: convPruebaF,
            messageText: "Pregunta Prueba F Legacy NULL sin assistant",
            idempotencyKey: "idem_prueba_f",
          });
          expect(tx1F.kind).toBe("persisted");
          const tx2F = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1F.operationId,
          });
          expect(tx2F.kind).toBe("dispatch_completed");
          if (tx2F.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");
          // Poner operation en completed_success, resolution_mode = NULL, sin insertar assistant
          await adminSql`
            UPDATE hermes_control.analysis_operations
            SET status = 'completed_success', resolution_mode = NULL, user_quota_status = 'committed', platform_cost_status = 'assumed_incurred'
            WHERE id = ${tx1F.operationId}::uuid
          `;
          const replayF = await executeTx3FromTx2Result(tx3Service, tx2F, {
            subjectId: subjectA,
            conversationId: convPruebaF,
          });
          expect(replayF.kind).toBe("consistency_failure");
          if (replayF.kind === "consistency_failure") {
            expect(replayF.reason).toBe("operation_completed_without_assistant_message");
          }
          await adminSql`
            DELETE FROM hermes_control.concurrency_leases
            WHERE operation_id = ${tx1F.operationId}::uuid
          `;

          // PRUEBA G: discarded_inactive con assistant inesperado -> consistency_failure
          const convPruebaG = "33333333-3333-4333-8333-333333333376";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${convPruebaG}, ${subjectA}, 'general', NULL, 0, 'active')
          `;
          const tx1G = await tx1Service.executeTx1(subjectA, {
            conversationId: convPruebaG,
            messageText: "Pregunta Prueba G discarded con assistant",
            idempotencyKey: "idem_prueba_g",
          });
          expect(tx1G.kind).toBe("persisted");
          const tx2G = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1G.operationId,
          });
          expect(tx2G.kind).toBe("dispatch_completed");
          if (tx2G.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");
          // Archivar conversación para provocar Drain/Discard
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
            WHERE id = ${convPruebaG}::uuid
          `;
          const tx3G = await executeTx3FromTx2Result(tx3Service, tx2G, {
            subjectId: subjectA,
            conversationId: convPruebaG,
          });
          expect(tx3G.kind).toBe("discarded_inactive");
          // Insertar anómalamente un mensaje assistant para esta operación
          await adminSql`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
              key_version, algorithm, nonce, ciphertext, auth_tag, operation_id, created_at, updated_at
            ) VALUES (
              gen_random_uuid(), ${subjectA}, ${convPruebaG}, 2, 'assistant', 'active',
              'key_v1', 'aes-256-gcm', '000000000000000000000000', '0000', '00000000000000000000000000000000',
              ${tx1G.operationId}::uuid, ${now.toISOString()}, ${now.toISOString()}
            )
          `;
          const replayG = await executeTx3FromTx2Result(tx3Service, tx2G, {
            subjectId: subjectA,
            conversationId: convPruebaG,
          });
          expect(replayG.kind).toBe("consistency_failure");
          if (replayG.kind === "consistency_failure") {
            expect(replayG.reason).toBe("discarded_operation_has_assistant_message");
          }

          // PRUEBA J: Intento de resolución inválida contra constraints DDL -> rechazo físico PostgreSQL
          let constraintError1Caught = false;
          try {
            await adminSql`
              UPDATE hermes_control.analysis_operations
              SET resolution_mode = 'invalid_mode_value'
              WHERE id = ${tx1IdemA.operationId}::uuid
            `;
          } catch (err: unknown) {
            if (typeof err === "object" && err !== null && "code" in err) {
              const code = String((err as Record<string, unknown>).code);
              if (code === "23514") {
                constraintError1Caught = true;
              }
            }
          }
          expect(constraintError1Caught).toBe(true);

          let constraintError2Caught = false;
          try {
            await adminSql`
              UPDATE hermes_control.analysis_operations
              SET status = 'pending', resolution_mode = 'persisted'
              WHERE id = ${tx1IdemA.operationId}::uuid
            `;
          } catch (err: unknown) {
            if (typeof err === "object" && err !== null && "code" in err) {
              const code = String((err as Record<string, unknown>).code);
              if (code === "23514") {
                constraintError2Caught = true;
              }
            }
          }
          expect(constraintError2Caught).toBe(true);

          // PRUEBA K: Subject ajeno intentando replay -> rechazo fail-closed (owner_mismatch)
          const replayK = await executeTx3FromTx2Result(tx3Service, tx2IdemA, {
            subjectId: subjectB,
            conversationId: convIdemA,
          });
          expect(replayK.kind).toBe("owner_mismatch");

          // PRUEBA L: Operación persisted, conversación posteriormente archivada, replay por el orquestador
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
            WHERE id = ${convIdemA}::uuid
          `;
          const orchReplayL = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convIdemA,
            messageText: "Pregunta Caso A Idempotencia",
            idempotencyKey: "idem_case_a_idempotence",
          });
          expect(orchReplayL.kind).toBe("conversation_inactive");
          expect("assistantText" in orchReplayL).toBe(false);

          // PRUEBA M: Operaciones Jurisprudencia y otras features Hermes -> resolution_mode permanece NULL
          const jurOpId = "44444444-4444-4444-8444-444444444499";
          await adminSql`
            INSERT INTO hermes_control.analysis_operations (
              id, subject_id, idempotency_key, feature, request_fingerprint,
              record_id, record_version,
              status, user_quota_status, platform_cost_status, units,
              quota_period_start, quota_period_end, reserved_expires_at, created_at, updated_at
            ) VALUES (
              ${jurOpId}, ${subjectA}, 'idem_jur_feature_test', 'jurisprudence_interpretation', 'fingerprint_jur_1',
              'rec_jur_test_1', 1,
              'completed_success', 'committed', 'assumed_incurred', 1,
              ${periodStartIso}, ${periodEndIso}, ${now.toISOString()}, ${now.toISOString()}, ${now.toISOString()}
            )
          `;
          const jurOpDb = await adminSql`
            SELECT resolution_mode, feature, status
            FROM hermes_control.analysis_operations
            WHERE id = ${jurOpId}::uuid
          `;
          expect(jurOpDb[0]!["resolution_mode"]).toBeNull();
          expect(jurOpDb[0]!["feature"]).toBe("jurisprudence_interpretation");
          expect(jurOpDb[0]!["status"]).toBe("completed_success");

          // =========================================================================
          // PRUEBA 15: Proveedor en Vuelo con Orquestación Real y Barrera (Section III)
          // =========================================================================
          const convInFlight = "33333333-3333-4333-8333-333333333381";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${convInFlight}, ${subjectA}, 'general', NULL, 0, 'active')
          `;

          let signalFlightStarted!: () => void;
          const flightStartedPromise = new Promise<void>((resolve) => {
            signalFlightStarted = resolve;
          });

          let resolveFlightWait!: () => void;
          const flightWaitPromise = new Promise<void>((resolve) => {
            resolveFlightWait = resolve;
          });

          inFlightBarrier = {
            signalStarted: signalFlightStarted,
            promiseToWait: flightWaitPromise,
          };

          // 1. TX1 persiste mensaje, 2. TX2.B compromete dispatch_consumed_at, 3. Proveedor inicia dispatch
          const flightOrchPromise = orchestrator.processConversationMessage(subjectA, {
            conversationId: convInFlight,
            messageText: "Mensaje de prueba para proveedor en vuelo",
            idempotencyKey: "idem_flight_real_orchestrator",
          });

          // 4. Esperar a que el proveedor quede bloqueado en la barrera
          await flightStartedPromise;

          // Verificar que dispatch_consumed_at fue confirmado antes del descarte
          const opFlightDb = await adminSql`
            SELECT status, dispatch_consumed_at
            FROM hermes_control.analysis_operations
            WHERE subject_id = ${subjectA}::uuid AND idempotency_key = 'idem_flight_real_orchestrator'
          `;
          expect(opFlightDb[0]!["status"]).toBe("provider_dispatch_started");
          expect(opFlightDb[0]!["dispatch_consumed_at"]).not.toBeNull();

          // 5. Una segunda conexión PostgreSQL cambia la conversación a deletion_requested y confirma COMMIT
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'deletion_requested', deletion_requested_at = ${now.toISOString()}
            WHERE id = ${convInFlight}::uuid
          `;

          // 6. La barrera libera al proveedor
          resolveFlightWait();
          inFlightBarrier = null;

          // 7. TX3 procesa la respuesta
          const flightOrchRes = await flightOrchPromise;
          expect(flightOrchRes.kind).toBe("conversation_inactive");
          expect("assistantText" in flightOrchRes).toBe(false);

          // Verificaciones Section III:
          // 0 mensajes assistant nuevos
          const msgsFlight = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${convInFlight}::uuid AND message_role = 'assistant'
          `;
          expect(Number(msgsFlight[0]!["count"])).toBe(0);

          // last_turn_sequence sin incremento
          const convFlightDb = await adminSql`
            SELECT last_turn_sequence FROM workspace_private.conversations
            WHERE id = ${convInFlight}::uuid
          `;
          expect(Number(convFlightDb[0]!["last_turn_sequence"])).toBe(1);

          // Operación terminal coherente
          const opFlightFinal = await adminSql`
            SELECT status, user_quota_status, platform_cost_status
            FROM hermes_control.analysis_operations
            WHERE subject_id = ${subjectA}::uuid AND idempotency_key = 'idem_flight_real_orchestrator'
          `;
          expect(opFlightFinal[0]!["status"]).toBe("completed_success");
          expect(opFlightFinal[0]!["user_quota_status"]).toBe("committed");
          expect(opFlightFinal[0]!["platform_cost_status"]).toBe("assumed_incurred");

          // Lease eliminado
          const leaseFlight = await adminSql`
            SELECT count(*) AS count FROM hermes_control.concurrency_leases
            WHERE operation_id = (
              SELECT id FROM hermes_control.analysis_operations
              WHERE subject_id = ${subjectA}::uuid AND idempotency_key = 'idem_flight_real_orchestrator'
            )
          `;
          expect(Number(leaseFlight[0]!["count"])).toBe(0);

          const flightOpRow = await adminSql`
            SELECT id FROM hermes_control.analysis_operations
            WHERE subject_id = ${subjectA}::uuid AND idempotency_key = 'idem_flight_real_orchestrator'
          `;
          const flightOpId = String(flightOpRow[0]!["id"]);

          // Ningún segundo despacho
          const flightDispatches = b2ProviderCalls.filter(
            (c) => c.operationId === flightOpId
          );
          expect(flightDispatches).toHaveLength(1);

          // =========================================================================
          // PRUEBA 16: Precedencia Transaccional FÍSICA con Dos Conexiones (Section IV)
          // =========================================================================
          const adminConnUrl = process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL!;
          expect(adminConnUrl).toBeDefined();

          // CASO A: ARCHIVE adquiere FOR UPDATE y confirma antes de que TX3 evalúe lifecycle_status
          // Resultado: Drain/Discard
          const convCaseA = "33333333-3333-4333-8333-333333333361";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${convCaseA}, ${subjectA}, 'general', NULL, 0, 'active')
          `;
          const tx1ResCaseA = await tx1Service.executeTx1(subjectA, {
            conversationId: convCaseA,
            messageText: "Pregunta Caso A precedencia",
            idempotencyKey: "idem_case_a_precedence",
          });
          expect(tx1ResCaseA.kind).toBe("persisted");

          const tx2ResCaseA = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1ResCaseA.operationId,
          });
          expect(tx2ResCaseA.kind).toBe("dispatch_completed");
          if (tx2ResCaseA.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Conexión independiente ejecuta ARCHIVE con FOR UPDATE y confirma COMMIT antes de TX3
          const clientArchSql = postgres(adminConnUrl, { max: 1 });
          try {
            await clientArchSql.begin(async (sqlTx) => {
              await sqlTx`
                SELECT id FROM workspace_private.conversations
                WHERE id = ${convCaseA}::uuid
                FOR UPDATE
              `;
              await sqlTx`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
                WHERE id = ${convCaseA}::uuid
              `;
            });
          } finally {
            await clientArchSql.end();
          }

          // TX3 evalúa lifecycle_status bajo bloqueo y aplica Drain/Discard
          const tx3ResCaseA = await executeTx3FromTx2Result(tx3Service, tx2ResCaseA, {
            subjectId: subjectA,
            conversationId: convCaseA,
          });
          expect(tx3ResCaseA.kind).toBe("discarded_inactive");
          if (tx3ResCaseA.kind === "discarded_inactive") {
            expect(tx3ResCaseA.status).toBe("completed_success");
            expect(tx3ResCaseA.userQuotaStatus).toBe("committed");
            expect(tx3ResCaseA.leaseReleased).toBe(true);
          }

          const msgsCaseA = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${convCaseA}::uuid AND message_role = 'assistant'
          `;
          expect(Number(msgsCaseA[0]!["count"])).toBe(0);

          // CASO B: TX3 adquiere bloqueos autoritativos antes de ARCHIVE.
          // ARCHIVE debe esperar el COMMIT de TX3 para modificar el recurso.
          // Demostrado mediante pg_blocking_pids en PostgreSQL.
          const convCaseB = "33333333-3333-4333-8333-333333333362";
          await adminSql`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES (${convCaseB}, ${subjectA}, 'general', NULL, 0, 'active')
          `;
          const tx1ResCaseB = await tx1Service.executeTx1(subjectA, {
            conversationId: convCaseB,
            messageText: "Pregunta Caso B precedencia",
            idempotencyKey: "idem_case_b_precedence",
          });
          expect(tx1ResCaseB.kind).toBe("persisted");

          const tx2ResCaseB = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1ResCaseB.operationId,
          });
          expect(tx2ResCaseB.kind).toBe("dispatch_completed");
          if (tx2ResCaseB.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          const client2Sql = postgres(adminConnUrl, { max: 1 });
          const client2PidRes = await client2Sql`SELECT pg_backend_pid() AS pid`;
          const client2Pid = Number(client2PidRes[0]!["pid"]);

          let onConvLockedSignal!: () => void;
          const convLockedPromise = new Promise<void>((res) => {
            onConvLockedSignal = res;
          });

          let resumeTx3Signal!: () => void;
          const resumeTx3Promise = new Promise<void>((res) => {
            resumeTx3Signal = res;
          });

          // TX3 service con hook que pausa TX3 tras bloquear la fila en workspace_private.conversations
          const precedenceTx3Service = new PostgresWorkspaceTx3Service({
            coordinator: crossSchemaCoordinator,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            tokenSecret: testTokenSecret,
            now: () => now,
            onConversationLocked: async () => {
              onConvLockedSignal();
              await resumeTx3Promise;
            },
          });

          // Iniciar TX3 en segundo plano
          const tx3ExecutionPromise = executeTx3FromTx2Result(precedenceTx3Service, tx2ResCaseB, {
            subjectId: subjectA,
            conversationId: convCaseB,
          });

          // Esperar a que TX3 adquiera el bloqueo FOR UPDATE sobre convCaseB
          await convLockedPromise;

          // Conexión 2 envía inmediatamente la actualización sobre la fila bloqueada
          const archivePromise = (async () => {
            await client2Sql`
              UPDATE workspace_private.conversations
              SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
              WHERE id = ${convCaseB}::uuid
            `;
          })();

          // Demostrar bloqueo en PostgreSQL mediante pg_blocking_pids
          try {
            let blockersDetected = false;
            for (let attempt = 0; attempt < 50; attempt++) {
              const blockingStat = await adminSql`
                SELECT pg_blocking_pids(${client2Pid}) AS blockers
              `;
              const blockers = blockingStat[0]?.["blockers"];
              if (Array.isArray(blockers) && blockers.length > 0) {
                blockersDetected = true;
                break;
              }
              await new Promise((r) => setTimeout(r, 25));
            }
            expect(blockersDetected).toBe(true);
          } finally {
            // Liberar TX3 siempre para que finalice normalmente y realice COMMIT
            resumeTx3Signal();
          }

          // TX3 finaliza exitosamente como finalized
          const tx3ResCaseB = await tx3ExecutionPromise;
          expect(tx3ResCaseB.kind).toBe("finalized");
          if (tx3ResCaseB.kind === "finalized") {
            expect(tx3ResCaseB.status).toBe("completed_success");
            expect(tx3ResCaseB.turnSequence).toBe(2);
          }

          // ARCHIVE se confirma después de que TX3 liberó el bloqueo
          await archivePromise;
          await client2Sql.end();

          // Verificar que el mensaje assistant fue persistido legítimamente
          const msgsCaseB = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${convCaseB}::uuid AND message_role = 'assistant'
          `;
          expect(Number(msgsCaseB[0]!["count"])).toBe(1);

          // Verificar que la conversación ahora refleja 'archived' aplicada a posteriori
          const finalConvCaseB = await adminSql`
            SELECT lifecycle_status, last_turn_sequence
            FROM workspace_private.conversations
            WHERE id = ${convCaseB}::uuid
          `;
          expect(finalConvCaseB[0]!["lifecycle_status"]).toBe("archived");
          expect(Number(finalConvCaseB[0]!["last_turn_sequence"])).toBe(2);
        });
      },
      60_000
    );

    it.skipIf(!isTestDbConfigured)(
      "executes all required physical proofs 1 through 12 on physical PostgreSQL 17",
      async () => {
        await withAppliedWorkspaceConversationMigrations(async (adminSql, runnerSql) => {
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
          const fakeProviderPort: WorkspaceConversationProviderPort = {
            dispatchWorkspaceConversation: vi.fn(async (req: WorkspaceConversationDispatchRequest): Promise<WorkspaceConversationProviderOutcome> => {
              mockProviderCalls.push(req);
              return {
                ok: true,
                rawResponse: {
                  assistantText: "Respuesta del asistente legal sobre derecho laboral peruano.",
                  providerModel: { provider: "mock-llm", model: "hermes-pro-1" },
                  usage: { promptTokens: 50, completionTokens: 40, totalTokens: 90 },
                },
              };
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

          const tx3Service = new PostgresWorkspaceTx3Service({
            coordinator: crossSchemaCoordinator,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          // =========================================================================
          // PRUEBA 1: Respuesta legítima TX2 -> TX3 finalizada
          // =========================================================================
          const tx1Res = await tx1Service.executeTx1(subjectA, {
            conversationId: convA,
            messageText: "Hola, necesito consulta sobre despido arbitrario",
            idempotencyKey: "tx3_flow_idem_1",
          });
          expect(tx1Res.kind).toBe("persisted");
          const opId1 = tx1Res.operationId;
          expect(tx1Res.messageId).toBeDefined();
          expect(tx1Res.turnSequence).toBe(1);

          // TX2 authorization & dispatch
          const tx2Res = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: opId1,
          });
          expect(tx2Res.kind).toBe("dispatch_completed");
          if (tx2Res.kind !== "dispatch_completed") {
            throw new Error("Expected dispatch_completed");
          }
          expect(tx2Res.leaseId).toBeDefined();
          expect(tx2Res.responseAuthorityToken).toBeDefined();

          // TX3 response finalization via integrated bridge
          const tx3Res = await executeTx3FromTx2Result(tx3Service, tx2Res, {
            subjectId: subjectA,
            conversationId: convA,
          });

          expect(tx3Res.kind).toBe("finalized");
          if (tx3Res.kind !== "finalized") {
            throw new Error("Expected finalized");
          }
          expect(tx3Res.operationId).toBe(opId1);
          expect(tx3Res.subjectId).toBe(subjectA);
          expect(tx3Res.conversationId).toBe(convA);
          expect(tx3Res.status).toBe("completed_success");
          expect(tx3Res.userQuotaStatus).toBe("committed");
          expect(tx3Res.platformCostStatus).toBe("assumed_incurred");
          expect(tx3Res.leaseReleased).toBe(true);
          expect(tx3Res.turnSequence).toBe(2);

          // Verificar persistencia cifrada y descifrado con llave legítima
          const assistantMsgRows = await adminSql`
            SELECT id, turn_sequence, message_role, key_version, algorithm, nonce, ciphertext, auth_tag, operation_id
            FROM workspace_private.messages
            WHERE id = ${tx3Res.messageId}::uuid
          `;
          expect(assistantMsgRows).toHaveLength(1);
          const rawAssistantMsg = assistantMsgRows[0]!;
          expect(rawAssistantMsg["message_role"]).toBe("assistant");
          expect(rawAssistantMsg["algorithm"]).toBe("aes-256-gcm");

          const decryptedText = decryptWorkspaceMessagePayload({
            envelope: {
              keyVersion: rawAssistantMsg["key_version"] as string,
              algorithm: "aes-256-gcm",
              nonce: rawAssistantMsg["nonce"] as string,
              ciphertext: rawAssistantMsg["ciphertext"] as string,
              authTag: rawAssistantMsg["auth_tag"] as string,
            },
            key: testKey,
            aad: {
              subjectId: subjectA,
              conversationId: convA,
              turnSequence: 2,
              messageRole: "assistant",
            },
          });
          const parsedAssistant = parsePersistedAssistantPayload(decryptedText);
          expect(parsedAssistant.assistantText).toBe("Respuesta del asistente legal sobre derecho laboral peruano.");
          expect(decryptedText).toContain(WORKSPACE_ASSISTANT_ENVELOPE_FORMAT);

          // =========================================================================
          // PRUEBA 2: Intento de respuesta no autorizada rechazado
          // =========================================================================
          // Operación 2 para pruebas de autoridad
          const tx1Res2 = await tx1Service.executeTx1(subjectA, {
            conversationId: convA,
            messageText: "Pregunta para verificar autoridad de respuesta",
            idempotencyKey: "tx3_authority_idem_2",
          });
          expect(tx1Res2.kind).toBe("persisted");
          const opId2 = tx1Res2.operationId;

          const tx2Res2 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: opId2,
          });
          expect(tx2Res2.kind).toBe("dispatch_completed");
          if (tx2Res2.kind !== "dispatch_completed") {
            throw new Error("Expected dispatch_completed");
          }

          // Intento A: Modificar el payload manteniendo el token legítimo
          const tamperedAttempt = await tx3Service.finalizeResponse({
            operationId: opId2,
            subjectId: subjectA,
            leaseId: tx2Res2.leaseId,
            conversationId: convA,
            responseAuthorityToken: tx2Res2.responseAuthorityToken,
            providerResponse: { assistantText: "Texto alterado que el proveedor nunca generó" },
          });
          expect(tamperedAttempt.kind).toBe("response_invalid");
          if (tamperedAttempt.kind === "response_invalid") {
            expect(tamperedAttempt.reason).toBe("response_authority_unauthorized");
          }

          // Intento B: Token forjado con secreto desconocido
          const forgedToken = "v1.resp." + opId2 + "." + subjectA + "." + tx2Res2.leaseId + ".fakefp.12345.badhmacbadhmacbadhmacbadhmacbadhmac";
          const forgedAttempt = await tx3Service.finalizeResponse({
            operationId: opId2,
            subjectId: subjectA,
            leaseId: tx2Res2.leaseId,
            conversationId: convA,
            responseAuthorityToken: forgedToken,
            providerResponse: tx2Res2.providerResponse,
          });
          expect(forgedAttempt.kind).toBe("response_invalid");
          if (forgedAttempt.kind === "response_invalid") {
            expect(forgedAttempt.reason).toBe("response_authority_unauthorized");
          }

          // Intento C: Token de otra operación reutilizado en opId2
          const crossOpAttempt = await tx3Service.finalizeResponse({
            operationId: opId2,
            subjectId: subjectA,
            leaseId: tx2Res2.leaseId,
            conversationId: convA,
            responseAuthorityToken: tx2Res.responseAuthorityToken, // Token de opId1!
            providerResponse: tx2Res2.providerResponse,
          });
          expect(crossOpAttempt.kind).toBe("response_invalid");

          // =========================================================================
          // PRUEBA 3: Reutilización de autorización sin segundo despacho
          // =========================================================================
          // Finalizar opId2 legítimamente
          const legitimateFin2 = await executeTx3FromTx2Result(tx3Service, tx2Res2, {
            subjectId: subjectA,
            conversationId: convA,
          });
          expect(legitimateFin2.kind).toBe("finalized");

          // Re-intentar la finalización con los mismos parámetros
          const replayFin2 = await executeTx3FromTx2Result(tx3Service, tx2Res2, {
            subjectId: subjectA,
            conversationId: convA,
          });
          expect(replayFin2.kind).toBe("already_finalized");

          // Cero segundo despacho al proveedor
          expect(mockProviderCalls).toHaveLength(2); // op1 y op2 una sola vez cada una

          // =========================================================================
          // PRUEBAS 4, 5, 6: Error de reloj PostgreSQL y Rollback Íntegro
          // =========================================================================
          // Operación 3 para prueba física de reloj
          const tx1Res3 = await tx1Service.executeTx1(subjectA, {
            conversationId: convA,
            messageText: "Pregunta 3 para test de reloj y rollback",
            idempotencyKey: "tx3_clock_idem_3",
          });
          expect(tx1Res3.kind).toBe("persisted");
          const opId3 = tx1Res3.operationId;
          const tx2Res3 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: opId3,
          });
          expect(tx2Res3.kind).toBe("dispatch_completed");
          if (tx2Res3.kind !== "dispatch_completed") {
            throw new Error("Expected dispatch_completed");
          }

          // Crear un coordinador que simula fallo en clock_timestamp() dentro de la transacción
          const faultyClockCoordinator: WorkspaceCrossSchemaTransactionCoordinator = {
            withTransaction: async <T>(
              operation: (tx: WorkspaceCoordinatorTransaction) => Promise<T>
            ): Promise<T> => {
              return await crossSchemaCoordinator.withTransaction(async (tx) => {
                const originalExecute = tx.execute.bind(tx);
                const proxyTx = new Proxy(tx, {
                  get(target, prop, receiver) {
                    if (prop === "execute") {
                      return async (query: Parameters<typeof originalExecute>[0]) => {
                        const queryStr = JSON.stringify(query);
                        if (queryStr.includes("clock_timestamp")) {
                          return [{ corrupted_field: "no_now_here" }];
                        }
                        return await originalExecute(query);
                      };
                    }
                    return Reflect.get(target, prop, receiver);
                  },
                });

                return await operation(proxyTx);
              });
            },
          };

          const faultyClockTx3Service = new PostgresWorkspaceTx3Service({
            coordinator: faultyClockCoordinator,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          // PRUEBA 4 & 5: Debe fallar cerrado arrojando WorkspaceTx3ClockError tipado
          await expect(
            faultyClockTx3Service.finalizeResponse({
              operationId: opId3,
              subjectId: subjectA,
              leaseId: tx2Res3.leaseId,
              conversationId: convA,
              responseAuthorityToken: tx2Res3.responseAuthorityToken,
              providerResponse: tx2Res3.providerResponse,
            })
          ).rejects.toThrow(WorkspaceTx3ClockError);

          // PRUEBA 6: Rollback íntegro ante error de reloj
          // Operación permanece en provider_dispatch_started, lease permanece activo, cuota permanece reserved
          const op3Db = await adminSql`
            SELECT status, user_quota_status FROM hermes_control.analysis_operations
            WHERE id = ${opId3}::uuid
          `;
          expect(op3Db[0]!["status"]).toBe("provider_dispatch_started");
          expect(op3Db[0]!["user_quota_status"]).toBe("reserved");

          const lease3Db = await adminSql`
            SELECT lease_id FROM hermes_control.concurrency_leases
            WHERE lease_id = ${tx2Res3.leaseId}::uuid
          `;
          expect(lease3Db).toHaveLength(1); // Lease NO eliminado

          const noAssistantMsg = await adminSql`
            SELECT id FROM workspace_private.messages
            WHERE operation_id = ${opId3}::uuid AND message_role = 'assistant'
          `;
          expect(noAssistantMsg).toHaveLength(0); // Mensaje NO insertado

          // Ahora finalizar opId3 exitosamente con el coordinador legítimo
          const successfulFin3 = await executeTx3FromTx2Result(tx3Service, tx2Res3, {
            subjectId: subjectA,
            conversationId: convA,
          });
          expect(successfulFin3.kind).toBe("finalized");

          // =========================================================================
          // PRUEBA 7: Replay idempotente
          // =========================================================================
          const replay3 = await tx3Service.finalizeResponse({
            operationId: opId3,
            subjectId: subjectA,
            leaseId: tx2Res3.leaseId,
            conversationId: convA,
            responseAuthorityToken: tx2Res3.responseAuthorityToken,
            providerResponse: tx2Res3.providerResponse,
          });
          expect(replay3.kind).toBe("already_finalized");
          if (replay3.kind === "already_finalized") {
            expect(replay3.status).toBe("completed_success");
            expect(replay3.userQuotaStatus).toBe("committed");
          }

          // =========================================================================
          // PRUEBA 8 & 9: Cuota técnica capturada y Lease liberado una sola vez
          // =========================================================================
          // 3 operaciones completadas (op1, op2, op3): committed_units = 3, reserved_units = 0
          const finalQuota = await adminSql`
            SELECT reserved_units, committed_units, pending_units
            FROM hermes_control.subject_quota_usage
            WHERE subject_id = ${subjectA}::uuid
          `;
          expect(Number(finalQuota[0]!["reserved_units"])).toBe(0);
          expect(Number(finalQuota[0]!["committed_units"])).toBe(3);
          expect(Number(finalQuota[0]!["pending_units"])).toBe(0);

          // Leases de op1, op2, op3 están todos liberados (ya no existen en concurrency_leases)
          const allLeases = await adminSql`
            SELECT lease_id FROM hermes_control.concurrency_leases
            WHERE operation_id IN (${opId1}::uuid, ${opId2}::uuid, ${opId3}::uuid)
          `;
          expect(allLeases).toHaveLength(0);

          // =========================================================================
          // PRUEBA 10: Aislamiento entre sujetos
          // =========================================================================
          // Caso 1: Sujeto B intenta usar el token emitido para Sujeto A (rechazo criptográfico)
          const subjectTokenMismatchRes = await tx3Service.finalizeResponse({
            operationId: opId3,
            subjectId: subjectB, // Sujeto B intenta finalizar con token de Sujeto A
            leaseId: tx2Res3.leaseId,
            conversationId: convB,
            responseAuthorityToken: tx2Res3.responseAuthorityToken,
            providerResponse: tx2Res3.providerResponse,
          });
          expect(subjectTokenMismatchRes.kind).toBe("response_invalid");

          // Caso 2: Sujeto B con token firmado para Sujeto B sobre opId3 ajena (rechazo durable en PostgreSQL)
          const fp3 = computeResponseFingerprint(tx2Res3.providerResponse);
          const issuedAt = Date.now();
          const forgedHmac = createHmac("sha256", testTokenSecret)
            .update(`resp_auth:${opId3}:${subjectB}:${tx2Res3.leaseId}:${fp3}:${issuedAt}`)
            .digest("hex");
          const tokenForSubjectB = `v1.resp.${opId3}.${subjectB}.${tx2Res3.leaseId}.${fp3}.${issuedAt}.${forgedHmac}`;

          const subjectDbMismatchRes = await tx3Service.finalizeResponse({
            operationId: opId3,
            subjectId: subjectB, // Sujeto B intenta apropiarse de opId3 que en DB pertenece a Sujeto A
            leaseId: tx2Res3.leaseId,
            conversationId: convB,
            responseAuthorityToken: tokenForSubjectB,
            providerResponse: tx2Res3.providerResponse,
          });
          expect(subjectDbMismatchRes.kind).toBe("owner_mismatch");

          // =========================================================================
          // PRUEBA 11 & 12: Regresiones hermes control y jurisprudencia
          // =========================================================================
          const jurCheck = await adminSql`
            SELECT count(*) AS count FROM hermes_control.analysis_operations
            WHERE feature = 'jurisprudence_interpretation'
          `;
          expect(Number(jurCheck[0]!["count"])).toBe(0);
        });
      },
      60_000
    );
  });
});
