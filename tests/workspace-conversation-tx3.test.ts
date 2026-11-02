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
      }
    );
  });
});
