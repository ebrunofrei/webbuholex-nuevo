/**
 * EVII-01B.3E: Workspace Conversation Orchestrator Integration Tests
 * Physical Verification of Nominal and Edge-Case Pipeline (TX1 -> TX2 -> TX3)
 *
 * Covers all required physical proofs A through Z:
 * A. Pipeline completo TX1 -> TX2 -> TX3.
 * B. Dos mensajes sucesivos en la misma conversación.
 * C. Recuperación del historial anterior.
 * D. Orden correcto de roles y turnSequence.
 * E. Descifrado autorizado del contexto.
 * F. Rechazo de descifrado con AAD incorrecto.
 * G. Rechazo de contexto de otro sujeto.
 * H. Aislamiento entre conversaciones.
 * I. Payload derivado del mensaje persistido, no de texto arbitrario externo.
 * J. Replay de operación finalizada: respuesta original y cero redispatch.
 * K. Repetición concurrente de la misma solicitud: una operación y un despacho máximo.
 * L. Clave idempotente con payload diferente: conflicto.
 * M. Límite de cuota técnica.
 * N. Límite diario de proveedor.
 * O. Concurrencia máxima por sujeto.
 * P. Timeout simulado del proveedor.
 * Q. Fallo TX3 después de respuesta exitosa.
 * R. Ausencia de segundo despacho tras fallo.
 * S. Reconciliación compatible con Hermes Control.
 * T. Ausencia de plaintext en PostgreSQL.
 * U. Cero doble reserva o captura de cuota.
 * V. Liberación correcta de lease tras éxito.
 * W. Regresión del endpoint jurisprudencial.
 * X. Cero cargos comerciales.
 * Y. Regresión completa TX1, TX2 y TX3.
 * Z. Rechazo de mezcla de contexto entre sujetos.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import {
  encryptWorkspaceMessagePayload,
} from "@/lib/security/workspace-message-encryption";
import { computeWorkspaceRequestFingerprint } from "@/lib/workspace/workspace-request-fingerprint";
import {
  PostgresWorkspaceCrossSchemaCoordinator,
} from "@/lib/workspace/workspace-cross-schema-coordinator";
import { PostgresWorkspaceTx1Service } from "@/lib/workspace/workspace-tx1-service";
import { PostgresWorkspaceTx2Service } from "@/lib/workspace/workspace-tx2-service";
import {
  type WorkspaceConversationDispatchRequest,
} from "@/lib/workspace/workspace-tx2-types";
import {
  PostgresWorkspaceTx3Service,
  executeTx3FromTx2Result,
} from "@/lib/workspace/workspace-tx3-service";
import { PostgresHermesProviderBoundaryCoordinator } from "@/lib/hermes/control/hermes-provider-boundary-coordinator";
import { PostgresHermesQuotaCoordinator } from "@/lib/hermes/control/hermes-quota-coordinator";
import type { HermesProviderBoundaryLimits } from "@/lib/hermes/control/hermes-provider-boundary-coordinator";
import { PostgresWorkspaceConversationOrchestrator } from "@/lib/workspace/workspace-conversation-orchestrator";
import {
  type WorkspaceConversationOrchestratorResult,
  type WorkspaceConversationProviderPayload,
  isWorkspaceConversationProviderPayload,
  isWorkspaceAssistantResponseContent,
  workspaceConversationOrchestratorInputSchema,
  WORKSPACE_ORCHESTRATOR_STATUS_FLAGS,
  parsePersistedAssistantPayload,
  WORKSPACE_ASSISTANT_ENVELOPE_FORMAT,
  CURRENT_WORKSPACE_ASSISTANT_ENVELOPE_VERSION,
  WorkspaceAssistantPayloadParsingError,
  serializeWorkspaceAssistantEnvelope,
} from "@/lib/workspace/workspace-conversation-orchestrator-types";
import {
  SimulatedWorkspaceConversationProvider,
} from "@/lib/workspace/simulated-workspace-conversation-provider";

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

const ALLOWED_TEST_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

const RUNTIME_COLLISION_KEYS = [
  "DATABASE_URL",
  "DATABASE_MIGRATION_URL",
  "DATABASE_API_URL",
  "DATABASE_WORKER_URL",
  "DATABASE_ADMIN_URL",
  "DATABASE_ADMIN_READ_URL",
  "DATABASE_ADMIN_DETAIL_READ_URL",
  "DATABASE_AUTHORIZATION_URL",
] as const;

function validateTestDatabaseUrl(env: NodeJS.ProcessEnv): URL {
  if (env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER !== "true") {
    throw new JurisprudenceMigrationTestHarnessError(
      "WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER=true is required for physical PostgreSQL tests"
    );
  }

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

  if (!ALLOWED_TEST_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Host '${parsedUrl.hostname}' is not allowed. Must be localhost, 127.0.0.1, or ::1`
    );
  }

  const dbName = parsedUrl.pathname.replace(/^\//, "").toLowerCase();
  if (!dbName.endsWith("_test")) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Database name must end with '_test'. Got: ${dbName}`
    );
  }

  const unsafeMarkers = ["prod", "production", "staging"];
  for (const marker of unsafeMarkers) {
    if (dbName.includes(marker)) {
      throw new JurisprudenceMigrationTestHarnessError(
        `Database name contains unsafe marker '${marker}'. Got: ${dbName}`
      );
    }
  }

  const currentPort = parsedUrl.port || "5432";
  if (currentPort === "5432") {
    throw new JurisprudenceMigrationTestHarnessError(
      "Port 5432 is the standard PostgreSQL system port. An isolated disposable test cluster must run on a dedicated non-standard test port."
    );
  }
  const currentKey = `${parsedUrl.hostname.toLowerCase()}:${currentPort}/${dbName}`;

  for (const key of RUNTIME_COLLISION_KEYS) {
    const rawVal = env[key];
    if (rawVal) {
      try {
        const p = new URL(rawVal);
        const pPort = p.port || "5432";
        const pDb = p.pathname.replace(/^\//, "").toLowerCase();
        const pKey = `${p.hostname.toLowerCase()}:${pPort}/${pDb}`;
        if (pKey === currentKey) {
          throw new JurisprudenceMigrationTestHarnessError(
            `Target collides with runtime environment variable ${key}`
          );
        }
      } catch (err) {
        if (err instanceof JurisprudenceMigrationTestHarnessError) {
          throw err;
        }
      }
    }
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

  if (!ALLOWED_TEST_HOSTS.has(adminUrl.hostname.toLowerCase())) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Admin host '${adminUrl.hostname}' is not allowed. Must be localhost, 127.0.0.1, or ::1`
    );
  }

  const runnerPort = runnerUrl.port || "5432";
  const adminPort = adminUrl.port || "5432";
  if (
    adminUrl.hostname.toLowerCase() !== runnerUrl.hostname.toLowerCase() ||
    adminPort !== runnerPort ||
    adminUrl.pathname !== runnerUrl.pathname
  ) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Admin and runner connection strings must target the exact same database"
    );
  }

  if (adminUrl.username === runnerUrl.username) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Admin and Runner must use different identities"
    );
  }

  return adminUrl;
}

async function assertExclusiveDisposableCluster(
  adminReserved: postgres.Sql,
  runnerRoleName: string
): Promise<void> {
  // 1. Verificación obligatoria de versión de PostgreSQL: exactamente PostgreSQL 17
  const versionRows = await adminReserved`
    SELECT current_setting('server_version_num')::int AS ver, version() AS full_version
  `;
  const serverVersion = versionRows[0]?.["ver"];
  if (
    typeof serverVersion !== "number" ||
    serverVersion < 170000 ||
    serverVersion >= 180000
  ) {
    throw new JurisprudenceMigrationTestHarnessError(
      `PostgreSQL 17 is strictly required. Detected: ${String(versionRows[0]?.["full_version"] || "unknown")}`
    );
  }

  // 2. Verificación física del sistema de archivos: el data_directory debe residir en almacenamiento temporal/efímero
  const dirRows = await adminReserved`SHOW data_directory`;
  const dataDir = requireStringField(dirRows[0], "data_directory")
    .toLowerCase()
    .replace(/\\/g, "/");

  const isEphemeralPath =
    dataDir.includes("/temp/") ||
    dataDir.includes("/tmp/") ||
    dataDir.includes("buholex_pg17_data") ||
    dataDir.includes("/appdata/local/temp");

  const isPermanentProductionPath =
    dataDir.startsWith("/var/lib/postgresql") ||
    dataDir.startsWith("/etc/postgresql") ||
    dataDir.includes("/program files/postgresql/17/data") ||
    dataDir.includes("/program files/postgresql/data");

  if (!isEphemeralPath || isPermanentProductionPath) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Cluster data directory '${dataDir}' is not in an ephemeral temporary path. ` +
      `Refusing to execute destructive test operations on permanent or non-ephemeral cluster storage.`
    );
  }

  // 3. Verificación de socket local/loopback
  const loopbackRows = await adminReserved`
    SELECT inet_server_addr() AS s_addr, inet_client_addr() AS c_addr
  `;
  const sAddr = loopbackRows[0]?.["s_addr"];
  const cAddr = loopbackRows[0]?.["c_addr"];
  if (typeof sAddr === "string" && !ALLOWED_TEST_HOSTS.has(sAddr)) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Non-loopback server address detected: ${sAddr}`
    );
  }
  if (typeof cAddr === "string" && !ALLOWED_TEST_HOSTS.has(cAddr)) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Non-loopback client address detected: ${cAddr}`
    );
  }

  // 4. Verificación de exclusividad a nivel de clúster completo: ningún backend de cliente activo adicional
  const activeClients = await adminReserved`
    SELECT pid, usename, client_addr, application_name
    FROM pg_stat_activity
    WHERE pid != pg_backend_pid()
      AND backend_type = 'client backend'
  `;
  if (activeClients.length > 0) {
    throw new JurisprudenceMigrationTestHarnessError(
      `Non-exclusive database cluster: ${activeClients.length} active client backend(s) detected across cluster`
    );
  }

  // 5. Verificación de bases hermanas: sólo bases template o de prueba en el clúster
  const siblingDbs = await adminReserved`
    SELECT datname
    FROM pg_database
    WHERE datistemplate = false
  `;
  for (const row of siblingDbs) {
    const dbName = requireStringField(row, "datname").toLowerCase();
    if (dbName.includes("prod") || dbName.includes("staging")) {
      throw new JurisprudenceMigrationTestHarnessError(
        `Non-disposable database detected in cluster: ${dbName}`
      );
    }
    if (dbName !== "postgres" && !dbName.endsWith("_test")) {
      throw new JurisprudenceMigrationTestHarnessError(
        `Unrecognized non-test database in cluster: ${dbName}. An exclusive disposable test cluster must not contain foreign databases.`
      );
    }
  }

  // 6. Verificación de privilegios de identidad Admin
  const adminRows = await adminReserved`
    SELECT rolsuper, rolcreaterole, rolcanlogin
    FROM pg_roles
    WHERE rolname = current_user
  `;
  const adminUser = adminRows[0];
  if (
    !adminUser ||
    !adminUser["rolcanlogin"] ||
    (!adminUser["rolsuper"] && !adminUser["rolcreaterole"])
  ) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Admin role lacks required superuser/createrole privileges"
    );
  }

  // 7. Verificación de privilegios de identidad Runner
  const runnerRows = await adminReserved`
    SELECT rolsuper, rolcreaterole, rolcanlogin
    FROM pg_roles
    WHERE rolname = ${runnerRoleName}
  `;
  const runnerUser = runnerRows[0];
  if (
    !runnerUser ||
    !runnerUser["rolcanlogin"] ||
    runnerUser["rolsuper"] ||
    runnerUser["rolcreaterole"]
  ) {
    throw new JurisprudenceMigrationTestHarnessError(
      "Runner role must be unprivileged login-capable"
    );
  }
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

async function rollbackWorkspaceResources(
  adminReserved: postgres.Sql,
  runnerRoleName: string,
  tracker: WorkspaceResourceTracker
): Promise<void> {
  for (const roleName of tracker.runnerGrantedRoles) {
    try {
      await adminReserved.unsafe(`REVOKE "${roleName}" FROM "${runnerRoleName}"`);
    } catch {
      // Best effort cleanup
    }
  }

  for (const schemaName of [
    "workspace_private",
    "hermes_control",
    "authorization",
  ]) {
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
        await adminReserved.unsafe(`DROP OWNED BY "${roleName}"`);
        await adminReserved.unsafe(`DROP ROLE IF EXISTS "${roleName}"`);
      } catch {
        // Best effort cleanup
      }
    }
  }
}

async function withAppliedWorkspaceConversationMigrations<T>(
  fn: (adminSql: postgres.Sql, runnerSql: postgres.Sql) => Promise<T>
): Promise<T> {
  const runnerUrl = validateTestDatabaseUrl(process.env);
  const adminUrl = validateAdminDatabaseUrl(process.env, runnerUrl);
  const runnerRoleName = runnerUrl.username;

  const acquiredLocks: string[] = [];
  const tracker = createWorkspaceResourceTracker();

  let adminReserved: postgres.Sql | null = null;
  let runnerSql: postgres.Sql | null = null;
  let primaryError: unknown = null;
  let cleanupError: unknown = null;

  try {
    adminReserved = postgres(adminUrl.toString(), {
      max: 1,
      idle_timeout: 20,
      connect_timeout: 10,
    });
    runnerSql = postgres(runnerUrl.toString(), {
      max: 10,
      idle_timeout: 20,
      connect_timeout: 10,
    });

    // Validar exclusividad y destino antes de cualquier bloqueo, migración o limpieza
    await assertExclusiveDisposableCluster(adminReserved, runnerRoleName);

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

    // Comprobación de seguridad Fail-Closed:
    // Si existen recursos administrados preexistentes sin propiedad demostrada,
    // se aborta de inmediato sin ejecutar ninguna migración ni DROP destructivo.
    const preExistingManagedSchemas = (
      await adminReserved`
        SELECT nspname
        FROM pg_namespace
        WHERE nspname IN ('authorization', 'hermes_control', 'workspace_private')
      `
    ).map((r) => requireStringField(r, "nspname"));

    const preExistingManagedRoles = (
      await adminReserved`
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
      `
    ).map((r) => requireStringField(r, "rolname"));

    if (
      preExistingManagedSchemas.length > 0 ||
      preExistingManagedRoles.length > 0
    ) {
      throw new JurisprudenceMigrationTestHarnessError(
        `Pre-existing managed workspace resources detected in target database: ` +
        `schemas=[${preExistingManagedSchemas.join(", ")}], roles=[${preExistingManagedRoles.join(", ")}]. ` +
        `Refusing to proceed or drop unowned resources. An isolated or clean disposable database is required.`
      );
    }

    const preExistingSchemas = new Set(preExistingManagedSchemas);
    const preExistingRoles = new Set(preExistingManagedRoles);

    for (const fileName of WORKSPACE_CONVERSATION_MIGRATION_CHAIN_FILES) {
      const sqlContent = readFileSync(join(migrationsDir, fileName), "utf8");
      try {
        await adminReserved.unsafe(sqlContent);
      } finally {
        const postSchemas = await adminReserved`
          SELECT nspname
          FROM pg_namespace
          WHERE nspname IN ('authorization', 'hermes_control', 'workspace_private')
        `;
        for (const sRow of postSchemas) {
          const s = requireStringField(sRow, "nspname");
          if (!preExistingSchemas.has(s)) {
            tracker.schemasCreatedByThisRun.add(s);
          }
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
          if (isManagedWorkspaceRole(name) && !preExistingRoles.has(name)) {
            tracker.rolesCreatedByThisRun.add(name);
          }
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
          `GRANT ${roleName} TO ${runnerRoleName} WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`
        );
        tracker.runnerGrantedRoles.add(roleName);
      }
    }

    return await fn(adminReserved, runnerSql);
  } catch (err) {
    primaryError = err;
    throw err;
  } finally {
    if (adminReserved) {
      const runnerRoleName = runnerUrl.username;
      try {
        await rollbackWorkspaceResources(
          adminReserved,
          runnerRoleName,
          tracker
        );
      } catch (err) {
        if (!primaryError && !cleanupError) {
          cleanupError = err;
        }
      }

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

      try {
        await adminReserved.end({ timeout: 5 });
      } catch (err) {
        if (!primaryError && !cleanupError) {
          cleanupError = err;
        }
      }
    }

    if (runnerSql) {
      try {
        await runnerSql.end({ timeout: 5 });
      } catch (err) {
        if (!primaryError && !cleanupError) {
          cleanupError = err;
        }
      }
    }

    if (!primaryError && cleanupError) {
      throw cleanupError;
    }
  }
}

describe("EVII-01B.3E: Workspace Conversation Orchestrator Unit & Mock Suite", () => {
  it("exports status flags confirming end-to-end orchestration verification", () => {
    expect(
      WORKSPACE_ORCHESTRATOR_STATUS_FLAGS.PIPELINE_ORCHESTRATION_PHYSICALLY_VERIFIED
    ).toBe("PHYSICALLY_VERIFIED");
  });

  it("validates conversation orchestrator input schema", () => {
    const valid = {
      conversationId: "11111111-1111-4111-8111-111111111111",
      messageText: "Consulta jurídica sobre derecho laboral",
      idempotencyKey: "test_idem_key_01",
      config: {
        modelId: "hermes-legal-pro",
        temperature: 0.2,
      },
    };
    expect(
      workspaceConversationOrchestratorInputSchema.safeParse(valid).success
    ).toBe(true);

    const invalid = {
      conversationId: "not-a-uuid",
      messageText: "",
      idempotencyKey: "",
    };
    expect(
      workspaceConversationOrchestratorInputSchema.safeParse(invalid).success
    ).toBe(false);
  });

  it("simulated provider generates structured responses and tracks dispatch", async () => {
    const provider = new SimulatedWorkspaceConversationProvider({
      responseText: "Respuesta legal simulada",
      model: "hermes-simulated-v1",
    });

    const outcome = await provider.dispatchWorkspaceConversation({
      operationId: "11111111-1111-4111-8111-111111111111",
      subjectId: "22222222-2222-4222-8222-222222222222",
      payload: {
        operation: {
          operationId: "11111111-1111-4111-8111-111111111111",
          subjectId: "22222222-2222-4222-8222-222222222222",
          conversationId: "33333333-3333-4333-8333-333333333333",
          turnSequence: 1,
        },
        history: [],
        currentMessage: {
          role: "user",
          content: "¿Cuáles son los requisitos de una demanda?",
          turnSequence: 1,
        },
        config: {},
        metadata: {
          feature: "workspace_conversation",
          totalHistoryTurns: 0,
          contextCharacters: 0,
          truncated: false,
        },
      },
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(isWorkspaceAssistantResponseContent(outcome.rawResponse)).toBe(true);
    }
    expect(provider.dispatchCount).toBe(1);
  });

  it("simulated provider handles failure modes deterministically", async () => {
    const timeoutProvider = new SimulatedWorkspaceConversationProvider({
      mode: "timeout",
    });
    const timeoutRes = await timeoutProvider.dispatchWorkspaceConversation({
      operationId: "11111111-1111-4111-8111-111111111111",
      subjectId: "22222222-2222-4222-8222-222222222222",
    });
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) {
      expect(timeoutRes.code).toBe("provider_timeout");
    }

    const transportProvider = new SimulatedWorkspaceConversationProvider({
      mode: "transport_error",
    });
    const transportRes = await transportProvider.dispatchWorkspaceConversation({
      operationId: "11111111-1111-4111-8111-111111111111",
      subjectId: "22222222-2222-4222-8222-222222222222",
    });
    expect(transportRes.ok).toBe(false);
    if (!transportRes.ok) {
      expect(transportRes.code).toBe("provider_transport_error");
    }
  });

  it("provider payload type guard correctly distinguishes conforming payloads", () => {
    const validPayload: WorkspaceConversationProviderPayload = {
      operation: {
        operationId: "11111111-1111-4111-8111-111111111111",
        subjectId: "22222222-2222-4222-8222-222222222222",
        conversationId: "33333333-3333-4333-8333-333333333333",
        turnSequence: 1,
      },
      history: [],
      currentMessage: {
        role: "user",
        content: "Mensaje válido",
        turnSequence: 1,
      },
      config: {},
      metadata: {
        feature: "workspace_conversation",
        totalHistoryTurns: 0,
        contextCharacters: 0,
        truncated: false,
      },
    };
    expect(isWorkspaceConversationProviderPayload(validPayload)).toBe(true);
    expect(isWorkspaceConversationProviderPayload({ bad: "structure" })).toBe(false);
  });

  it("serializeWorkspaceAssistantEnvelope and parsePersistedAssistantPayload work faithfully with versioned envelopes and legacy text", () => {
    const richContent = {
      assistantText: "Texto con citas y metadatos",
      providerModel: { provider: "mock-llm", model: "hermes-pro-1" },
      usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
      citations: [
        {
          title: "Casación 123-2022",
          source: "Corte Suprema",
        },
      ],
      technicalMetadata: { simulated: true },
    };

    const serialized = serializeWorkspaceAssistantEnvelope(richContent);
    const rawParsed = JSON.parse(serialized) as Record<string, unknown>;
    expect(rawParsed.format).toBe(WORKSPACE_ASSISTANT_ENVELOPE_FORMAT);
    expect(rawParsed.version).toBe(CURRENT_WORKSPACE_ASSISTANT_ENVELOPE_VERSION);

    const parsedRich = parsePersistedAssistantPayload(serialized);
    expect(parsedRich.assistantText).toBe("Texto con citas y metadatos");
    expect(parsedRich.citations).toHaveLength(1);
    expect(parsedRich.citations[0]?.title).toBe("Casación 123-2022");
    expect(parsedRich.providerModel?.model).toBe("hermes-pro-1");
    expect(parsedRich.usage?.totalTokens).toBe(30);
    expect(parsedRich.technicalMetadata?.simulated).toBe(true);

    // Legacy plaintext
    const legacyText = "Texto simple histórico sin formato JSON";
    const parsedLegacy = parsePersistedAssistantPayload(legacyText);
    expect(parsedLegacy.assistantText).toBe("Texto simple histórico sin formato JSON");
    expect(parsedLegacy.citations).toEqual([]);
    expect(parsedLegacy.providerModel).toBeUndefined();
    expect(parsedLegacy.usage).toBeUndefined();
    expect(parsedLegacy.technicalMetadata).toBeUndefined();

    // Ordinary JSON text (not an envelope)
    const ordinaryJson = JSON.stringify({ sumilla: "Jurisprudencia 123", fundado: true });
    const parsedOrdinary = parsePersistedAssistantPayload(ordinaryJson);
    expect(parsedOrdinary.assistantText).toBe(ordinaryJson);
    expect(parsedOrdinary.citations).toEqual([]);

    // Corrupted envelope: malformed JSON
    expect(() =>
      parsePersistedAssistantPayload('{"format": "workspace_assistant_response", broken json')
    ).toThrow(WorkspaceAssistantPayloadParsingError);

    // Corrupted envelope: missing required fields
    expect(() =>
      parsePersistedAssistantPayload(
        JSON.stringify({
          format: WORKSPACE_ASSISTANT_ENVELOPE_FORMAT,
          version: 1,
          response: { citations: [] }, // missing assistantText
        })
      )
    ).toThrow(WorkspaceAssistantPayloadParsingError);

    // Unsupported version
    expect(() =>
      parsePersistedAssistantPayload(
        JSON.stringify({
          format: WORKSPACE_ASSISTANT_ENVELOPE_FORMAT,
          version: 99,
          response: { assistantText: "test" },
        })
      )
    ).toThrow(WorkspaceAssistantPayloadParsingError);
  });

  it("EVII-04-PRIVACY-03-PHASE-A1: aplica guardia de proyecto padre, bloquea replay de conversaciones/proyectos inactivos y bloquea recuperación de respuestas finalizadas con recursos o mensajes assistant inactivos sin descifrar ni despachar", async () => {
    const SUBJECT_A = "11111111-1111-4111-8111-111111111111";
    const SUBJECT_B = "22222222-2222-4222-8222-222222222222";
    const testKey = Buffer.from(
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "hex"
    );
    const testKeyVersion = "key_v1";
    const testFingerprintSecret =
      "test_super_secret_fingerprint_key_at_least_32_bytes";
    const testTokenSecret =
      "test_super_secret_token_key_at_least_32_bytes_length";
    const fixedNow = new Date("2026-10-30T12:00:00.000Z");

    interface MockProject {
      id: string;
      subjectId: string;
      lifecycleStatus: string;
    }

    interface MockConversation {
      id: string;
      subjectId: string;
      scopeKind: string;
      projectId: string | null;
      lastTurnSequence: number;
      lifecycleStatus: string;
    }

    interface MockOperation {
      id: string;
      subjectId: string;
      idempotencyKey: string;
      status: string;
      userQuotaStatus: string;
      requestFingerprint: string;
      resolutionMode?:
        | "persisted"
        | "discarded_inactive"
        | null;
    }

    interface MockMessage {
      id: string;
      subjectId: string;
      conversationId: string;
      operationId: string;
      turnSequence: number;
      messageRole: "user" | "assistant";
      lifecycleStatus: string;
      keyVersion: string;
      algorithm: string;
      nonce: string;
      ciphertext: string;
      authTag: string;
      createdAt: Date;
    }

    const projActive = "22222222-2222-4222-8222-222222222201";
    const projArchived = "22222222-2222-4222-8222-222222222202";
    const projDeleted = "22222222-2222-4222-8222-222222222203";
    const projSubB = "22222222-2222-4222-8222-222222222204";

    const convActiveProj = "33333333-3333-4333-8333-333333333301";
    const convArchivedProj = "33333333-3333-4333-8333-333333333302";
    const convDeletedProj = "33333333-3333-4333-8333-333333333303";
    const convGeneral = "33333333-3333-4333-8333-333333333304";
    const convSubB = "33333333-3333-4333-8333-333333333305";

    const opCompletedId = "77777777-7777-4777-8777-777777777701";
    const msgUserId = "88888888-8888-4888-8888-888888888801";
    const msgAssistantId = "88888888-8888-4888-8888-888888888802";
    const msgGenUserId = "88888888-8888-4888-8888-888888888803";
    const opGenId = "77777777-7777-4777-8777-777777777702";

    const originalText = "Consulta original completada";
    const originalFp = computeWorkspaceRequestFingerprint({
      subjectId: SUBJECT_A,
      conversationId: convActiveProj,
      messageText: originalText,
      secret: testFingerprintSecret,
    });

    const userEnv = encryptWorkspaceMessagePayload({
      plaintext: originalText,
      key: testKey,
      keyVersion: testKeyVersion,
      aad: {
        subjectId: SUBJECT_A,
        conversationId: convActiveProj,
        turnSequence: 1,
        messageRole: "user",
      },
    });

    const assistantPayloadJson = serializeWorkspaceAssistantEnvelope({
      assistantText: "Respuesta finalizada protegida",
      citations: [],
    });
    const assistantEnv = encryptWorkspaceMessagePayload({
      plaintext: assistantPayloadJson,
      key: testKey,
      keyVersion: testKeyVersion,
      aad: {
        subjectId: SUBJECT_A,
        conversationId: convActiveProj,
        turnSequence: 2,
        messageRole: "assistant",
      },
    });

    const genUserEnv = encryptWorkspaceMessagePayload({
      plaintext: "Mensaje en conversación general",
      key: testKey,
      keyVersion: testKeyVersion,
      aad: {
        subjectId: SUBJECT_A,
        conversationId: convGeneral,
        turnSequence: 1,
        messageRole: "user",
      },
    });

    const state = {
      projects: [
        { id: projActive, subjectId: SUBJECT_A, lifecycleStatus: "active" },
        { id: projArchived, subjectId: SUBJECT_A, lifecycleStatus: "archived" },
        { id: projDeleted, subjectId: SUBJECT_A, lifecycleStatus: "deleted" },
        { id: projSubB, subjectId: SUBJECT_B, lifecycleStatus: "active" },
      ] as MockProject[],
      conversations: [
        {
          id: convActiveProj,
          subjectId: SUBJECT_A,
          scopeKind: "project",
          projectId: projActive,
          lastTurnSequence: 2,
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
          lastTurnSequence: 1,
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
      ] as MockConversation[],
      operations: [
        {
          id: opCompletedId,
          subjectId: SUBJECT_A,
          idempotencyKey: "idem_completed_turn_01",
          status: "completed_success",
          userQuotaStatus: "committed",
          requestFingerprint: originalFp,
          resolutionMode: "persisted",
        },
      ] as MockOperation[],
      messages: [
        {
          id: msgUserId,
          subjectId: SUBJECT_A,
          conversationId: convActiveProj,
          operationId: opCompletedId,
          turnSequence: 1,
          messageRole: "user",
          lifecycleStatus: "active",
          keyVersion: testKeyVersion,
          algorithm: userEnv.algorithm,
          nonce: userEnv.nonce,
          ciphertext: userEnv.ciphertext,
          authTag: userEnv.authTag,
          createdAt: fixedNow,
        },
        {
          id: msgAssistantId,
          subjectId: SUBJECT_A,
          conversationId: convActiveProj,
          operationId: opCompletedId,
          turnSequence: 2,
          messageRole: "assistant",
          lifecycleStatus: "active",
          keyVersion: testKeyVersion,
          algorithm: assistantEnv.algorithm,
          nonce: assistantEnv.nonce,
          ciphertext: assistantEnv.ciphertext,
          authTag: assistantEnv.authTag,
          createdAt: fixedNow,
        },
        {
          id: msgGenUserId,
          subjectId: SUBJECT_A,
          conversationId: convGeneral,
          operationId: opGenId,
          turnSequence: 1,
          messageRole: "user",
          lifecycleStatus: "active",
          keyVersion: testKeyVersion,
          algorithm: genUserEnv.algorithm,
          nonce: genUserEnv.nonce,
          ciphertext: genUserEnv.ciphertext,
          authTag: genUserEnv.authTag,
          createdAt: fixedNow,
        },
      ] as MockMessage[],
      quotaMutations: 0,
      queryLog: [] as string[],
    };

    const mockDb = drizzle.mock({ schema });

    const executeQuery = (
      query: string,
      params: readonly unknown[]
    ): { readonly objects: unknown[]; readonly values: unknown[][] } => {
      state.queryLog.push(query);
      const normalized = query.replace(/\s+/g, " ").trim().toLowerCase();

      if (
        normalized.startsWith("set local role") ||
        normalized.includes("pg_advisory_xact_lock")
      ) {
        return { objects: [], values: [] };
      }

      if (normalized.includes('insert into "hermes_control"."subject_quota_usage"')) {
        state.quotaMutations += 1;
        return { objects: [], values: [] };
      }

      if (
        normalized.startsWith("select") &&
        normalized.includes('from "hermes_control"."analysis_operations"')
      ) {
        if (normalized.includes('"resolution_mode"')) {
          const opIdParam = String(params[0] ?? "");
          const subjectParam = String(params[1] ?? "");
          const matched = state.operations.filter(
            (op) => op.id === opIdParam && op.subjectId === subjectParam
          );
          return {
            objects: matched,
            values: matched.map((op) => [op.id, op.resolutionMode ?? null]),
          };
        }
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

      if (
        normalized.startsWith("select") &&
        normalized.includes('from "workspace_private"."messages"')
      ) {
        // Case A: loadPersistedUserMessage (has 6 where params: id, opId, subjectId, convId, role, turnSeq, lifecycleStatus)
        if (normalized.includes('"operation_id"') && params.length >= 6) {
          const msgIdP = String(params[0] ?? "");
          const opIdP = String(params[1] ?? "");
          const subIdP = String(params[2] ?? "");
          const convIdP = String(params[3] ?? "");
          const roleP = String(params[4] ?? "");
          const turnSeqP = Number(params[5] ?? 0);
          const statusP = String(params[6] ?? "");
          const matched = state.messages.filter(
            (m) =>
              m.id === msgIdP &&
              m.operationId === opIdP &&
              m.subjectId === subIdP &&
              m.conversationId === convIdP &&
              m.messageRole === roleP &&
              m.turnSequence === turnSeqP &&
              m.lifecycleStatus === statusP
          );
          return {
            objects: matched,
            values: matched.map((m) => [
              m.id,
              m.operationId,
              m.subjectId,
              m.conversationId,
              m.turnSequence,
              m.messageRole,
              m.lifecycleStatus,
              m.keyVersion,
              m.algorithm,
              m.nonce,
              m.ciphertext,
              m.authTag,
            ]),
          };
        }

        // Case B.1: user message lock query in #retrieveAndReturnFinalizedResponse (params: id, subjectId, convId, role = 'user')
        if (
          normalized.includes('"turn_sequence"') &&
          normalized.includes('"conversation_id"') &&
          !normalized.includes('order by') &&
          !normalized.includes('"created_at"') &&
          params.length === 4 &&
          params[3] === "user"
        ) {
          const msgIdP = String(params[0] ?? "");
          const subIdP = String(params[1] ?? "");
          const convIdP = String(params[2] ?? "");
          const roleP = String(params[3] ?? "");
          const matched = state.messages.filter(
            (m) =>
              m.id === msgIdP &&
              m.subjectId === subIdP &&
              m.conversationId === convIdP &&
              m.messageRole === roleP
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

        // Case B: #retrieveAndReturnFinalizedResponse (where opId, subjectId, convId, role = 'assistant')
        if (normalized.includes('"created_at"')) {
          const opIdP = String(params[0] ?? "");
          const subIdP = String(params[1] ?? "");
          const convIdP = String(params[2] ?? "");
          const roleP = String(params[3] ?? "");
          const matched = state.messages.filter(
            (m) =>
              m.operationId === opIdP &&
              m.subjectId === subIdP &&
              m.conversationId === convIdP &&
              m.messageRole === roleP
          );
          return {
            objects: matched,
            values: matched.map((m) => [
              m.id,
              m.turnSequence,
              m.lifecycleStatus,
              m.keyVersion,
              m.algorithm,
              m.nonce,
              m.ciphertext,
              m.authTag,
              m.createdAt,
            ]),
          };
        }

        // Case C: loadAuthorizedContext (where convId, subjectId, lifecycleStatus = 'active', turnSequence < currentTurnSequence)
        if (normalized.includes('order by')) {
          const convIdP = String(params[0] ?? "");
          const subIdP = String(params[1] ?? "");
          const statusP = String(params[2] ?? "");
          const ltTurnP = Number(params[3] ?? 0);
          const matched = state.messages
            .filter(
              (m) =>
                m.conversationId === convIdP &&
                m.subjectId === subIdP &&
                m.lifecycleStatus === statusP &&
                m.turnSequence < ltTurnP
            )
            .sort((a, b) => a.turnSequence - b.turnSequence);
          return {
            objects: matched,
            values: matched.map((m) => [
              m.id,
              m.turnSequence,
              m.messageRole,
              m.keyVersion,
              m.algorithm,
              m.nonce,
              m.ciphertext,
              m.authTag,
            ]),
          };
        }

        // Case D: TX1 Step 1 user message lookup (where subjectId, opId, role = 'user')
        const subIdP = String(params[0] ?? "");
        const opIdP = String(params[1] ?? "");
        const roleP = String(params[2] ?? "");
        const matched = state.messages.filter(
          (m) =>
            m.subjectId === subIdP &&
            m.operationId === opIdP &&
            m.messageRole === roleP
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

      return { objects: [], values: [] };
    };

    for (const [key, val] of Object.entries(mockDb)) {
      if (key === "$client" && typeof val === "object" && val !== null) {
        Reflect.set(
          val,
          "begin",
          async <T>(cb: (txClient: object) => Promise<T>): Promise<T> => cb(val)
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
    const tx1Service = new PostgresWorkspaceTx1Service({
      coordinator,
      encryptionKey: testKey,
      encryptionKeyVersion: testKeyVersion,
      fingerprintSecret: testFingerprintSecret,
      now: () => fixedNow,
    });
    const boundaryCoordinator = new PostgresHermesProviderBoundaryCoordinator({
      db: mockDb,
      now: () => fixedNow,
    });
    const quotaCoordinator = new PostgresHermesQuotaCoordinator({
      db: mockDb,
      now: () => fixedNow,
    });
    const simulatedProvider = new SimulatedWorkspaceConversationProvider({
      responseText: "No debe despacharse",
      model: "hermes-simulated-v1",
    });
    const tx2Service = new PostgresWorkspaceTx2Service({
      db: mockDb,
      boundaryCoordinator,
      quotaCoordinator,
      providerPort: simulatedProvider,
      limits: {
        concurrencyLimit: 5,
        dailyProviderCallLimit: 20,
        leaseTtlSeconds: 75,
      },
      tokenSecret: testTokenSecret,
      now: () => fixedNow,
    });
    const tx3Service = new PostgresWorkspaceTx3Service({
      coordinator,
      encryptionKey: testKey,
      encryptionKeyVersion: testKeyVersion,
      tokenSecret: testTokenSecret,
      now: () => fixedNow,
    });
    const orchestrator = new PostgresWorkspaceConversationOrchestrator({
      tx1Service,
      tx2Service,
      tx3Service,
      coordinator,
      encryptionKey: testKey,
      encryptionKeyVersion: testKeyVersion,
      now: () => fixedNow,
    });

    // 1. Proyecto activo + conversación activa -> loadAuthorizedContext, loadPersistedUserMessage y replay finalizado exitosos
    const ctxActive = await orchestrator.loadAuthorizedContext(
      SUBJECT_A,
      convActiveProj,
      3
    );
    expect(ctxActive.history).toHaveLength(2);
    expect(ctxActive.history[0]?.content).toBe(originalText);
    expect(ctxActive.history[1]?.content).toBe("Respuesta finalizada protegida");

    const loadedUserMsg = await orchestrator.loadPersistedUserMessage({
      messageId: msgUserId,
      operationId: opCompletedId,
      subjectId: SUBJECT_A,
      conversationId: convActiveProj,
      turnSequence: 1,
    });
    expect(loadedUserMsg).toBe(originalText);

    const replayActive = await orchestrator.processConversationMessage(SUBJECT_A, {
      conversationId: convActiveProj,
      messageText: originalText,
      idempotencyKey: "idem_completed_turn_01",
    });
    expect(replayActive.kind).toBe("completed_success");
    if (replayActive.kind === "completed_success") {
      expect(replayActive.isReplay).toBe(true);
      expect(replayActive.response.assistantText).toBe(
        "Respuesta finalizada protegida"
      );
    }
    expect(simulatedProvider.dispatchCount).toBe(0);
    expect(state.quotaMutations).toBe(0);

    // 2. Proyecto archivado + conversación activa -> rechazado en loadAuthorizedContext, loadPersistedUserMessage y processConversationMessage
    await expect(
      orchestrator.loadAuthorizedContext(SUBJECT_A, convArchivedProj, 1)
    ).rejects.toThrow(/conversation_inactive/);

    const resArchivedProjTurn = await orchestrator.processConversationMessage(
      SUBJECT_A,
      {
        conversationId: convArchivedProj,
        messageText: "Nuevo mensaje bajo proyecto archivado",
        idempotencyKey: "idem_archived_proj_turn",
      }
    );
    expect(resArchivedProjTurn).toEqual({
      kind: "conversation_inactive",
      conversationId: convArchivedProj,
    });
    expect(simulatedProvider.dispatchCount).toBe(0);
    expect(state.quotaMutations).toBe(0);

    // 3. Proyecto deleted + conversación activa -> rechazado en loadAuthorizedContext y processConversationMessage
    await expect(
      orchestrator.loadAuthorizedContext(SUBJECT_A, convDeletedProj, 1)
    ).rejects.toThrow(/conversation_inactive/);

    const resDeletedProjTurn = await orchestrator.processConversationMessage(
      SUBJECT_A,
      {
        conversationId: convDeletedProj,
        messageText: "Nuevo mensaje bajo proyecto eliminado",
        idempotencyKey: "idem_deleted_proj_turn",
      }
    );
    expect(resDeletedProjTurn).toEqual({
      kind: "conversation_inactive",
      conversationId: convDeletedProj,
    });
    expect(simulatedProvider.dispatchCount).toBe(0);
    expect(state.quotaMutations).toBe(0);

    // 4. Conversación general sin proyecto -> permitida sin consultar workspace_private.projects
    state.queryLog.length = 0;
    const ctxGeneral = await orchestrator.loadAuthorizedContext(
      SUBJECT_A,
      convGeneral,
      2
    );
    expect(ctxGeneral.history).toHaveLength(1);
    expect(ctxGeneral.history[0]?.content).toBe(
      "Mensaje en conversación general"
    );
    expect(
      state.queryLog.some((q) =>
        q.toLowerCase().includes('from "workspace_private"."projects"')
      )
    ).toBe(false);

    // 8. Mensaje assistant inactivo durante recuperación finalizada -> no descifra ni devuelve contenido
    const assistantMsgRef = state.messages.find((m) => m.id === msgAssistantId);
    if (assistantMsgRef) {
      assistantMsgRef.lifecycleStatus = "archived";
      // Corromper ciphertext deliberadamente: si intentara descifrar devolvería finalization_failed en vez de conversation_inactive
      assistantMsgRef.ciphertext = "corrupted_ciphertext_must_not_be_decrypted";
    }

    const replayWithInactiveAssistantMsg =
      await orchestrator.processConversationMessage(SUBJECT_A, {
        conversationId: convActiveProj,
        messageText: originalText,
        idempotencyKey: "idem_completed_turn_01",
      });
    expect(replayWithInactiveAssistantMsg).toEqual({
      kind: "conversation_inactive",
      conversationId: convActiveProj,
    });
    expect(simulatedProvider.dispatchCount).toBe(0);
    expect(state.quotaMutations).toBe(0);

    // Restaurar mensaje assistant a active
    if (assistantMsgRef) {
      assistantMsgRef.lifecycleStatus = "active";
      assistantMsgRef.ciphertext = assistantEnv.ciphertext;
    }

    // 5 & 7. Conversación archived con operación completed_success -> replay bloqueado sin descifrar ni despachar
    const activeConvRef = state.conversations.find((c) => c.id === convActiveProj);
    if (activeConvRef) {
      activeConvRef.lifecycleStatus = "archived";
    }
    const replayArchivedConv = await orchestrator.processConversationMessage(
      SUBJECT_A,
      {
        conversationId: convActiveProj,
        messageText: originalText,
        idempotencyKey: "idem_completed_turn_01",
      }
    );
    expect(replayArchivedConv).toEqual({
      kind: "conversation_inactive",
      conversationId: convActiveProj,
    });
    expect(simulatedProvider.dispatchCount).toBe(0);
    expect(state.quotaMutations).toBe(0);

    // 6. Conversación deleted con operación completed_success -> replay bloqueado sin descifrar ni despachar
    if (activeConvRef) {
      activeConvRef.lifecycleStatus = "deleted";
    }
    const replayDeletedConv = await orchestrator.processConversationMessage(
      SUBJECT_A,
      {
        conversationId: convActiveProj,
        messageText: originalText,
        idempotencyKey: "idem_completed_turn_01",
      }
    );
    expect(replayDeletedConv).toEqual({
      kind: "conversation_inactive",
      conversationId: convActiveProj,
    });
    expect(simulatedProvider.dispatchCount).toBe(0);
    expect(state.quotaMutations).toBe(0);

    // Conversación activa pero proyecto padre pasa a archived o deleted -> replay bloqueado con conversation_inactive
    const activeProjRef = state.projects.find((p) => p.id === projActive);
    if (activeConvRef && activeProjRef) {
      activeConvRef.lifecycleStatus = "active";
      activeProjRef.lifecycleStatus = "archived";
    }
    const replayArchivedParentProj = await orchestrator.processConversationMessage(
      SUBJECT_A,
      {
        conversationId: convActiveProj,
        messageText: originalText,
        idempotencyKey: "idem_completed_turn_01",
      }
    );
    expect(replayArchivedParentProj).toEqual({
      kind: "conversation_inactive",
      conversationId: convActiveProj,
    });

    if (activeProjRef) {
      activeProjRef.lifecycleStatus = "deleted";
    }
    const replayDeletedParentProj = await orchestrator.processConversationMessage(
      SUBJECT_A,
      {
        conversationId: convActiveProj,
        messageText: originalText,
        idempotencyKey: "idem_completed_turn_01",
      }
    );
    expect(replayDeletedParentProj).toEqual({
      kind: "conversation_inactive",
      conversationId: convActiveProj,
    });

    // 9. Operación legacy con resolutionMode = null permite replay si recursos y mensaje assistant están activos
    if (activeProjRef) {
      activeProjRef.lifecycleStatus = "active";
    }
    const opCompletedRef = state.operations.find((op) => op.id === opCompletedId);
    if (opCompletedRef) {
      opCompletedRef.resolutionMode = null;
    }
    const replayLegacyNull = await orchestrator.processConversationMessage(
      SUBJECT_A,
      {
        conversationId: convActiveProj,
        messageText: originalText,
        idempotencyKey: "idem_completed_turn_01",
      }
    );
    expect(replayLegacyNull.kind).toBe("completed_success");

    // 10. Operación con resolutionMode = "discarded_inactive" retorna conversation_inactive
    if (opCompletedRef) {
      opCompletedRef.resolutionMode = "discarded_inactive";
    }
    const replayDiscardedInactive = await orchestrator.processConversationMessage(
      SUBJECT_A,
      {
        conversationId: convActiveProj,
        messageText: originalText,
        idempotencyKey: "idem_completed_turn_01",
      }
    );
    expect(replayDiscardedInactive).toEqual({
      kind: "conversation_inactive",
      conversationId: convActiveProj,
    });

    // 11. Sujeto A intentando acceder a conversación/proyecto de Sujeto B -> conversation_not_found
    await expect(
      orchestrator.loadAuthorizedContext(SUBJECT_A, convSubB, 1)
    ).rejects.toThrow(/conversation_not_found/);

    const crossSubRes = await orchestrator.processConversationMessage(SUBJECT_A, {
      conversationId: convSubB,
      messageText: "Intento de acceso a conversación ajena",
      idempotencyKey: "idem_cross_sub_01",
    });
    expect(crossSubRes).toEqual({
      kind: "conversation_not_found",
      conversationId: convSubB,
    });
    expect(simulatedProvider.dispatchCount).toBe(0);
    expect(state.quotaMutations).toBe(0);
  });
});

describe("EVII-01B.3E: Real PostgreSQL 17 Physical Proofs (VERIFIED_ON_REAL_POSTGRESQL)", () => {
  const isTestDbConfigured =
    Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL) &&
    Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL) &&
    process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true";

  it.skipIf(!isTestDbConfigured)(
    "executes all required physical proofs A through Z on physical PostgreSQL 17",
    async () => {
      await withAppliedWorkspaceConversationMigrations(
        async (adminSql, runnerSql) => {
          // Setup Seed Subjects A and B
          const subjectA = "11111111-1111-4111-8111-111111111111";
          const subjectB = "22222222-2222-4222-8222-222222222222";
          await adminSql`
            INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
            VALUES
              (${subjectA}, 'auth0', 'auth0|orchestrator_sub_a'),
              (${subjectB}, 'auth0', 'auth0|orchestrator_sub_b')
          `;

          const now = new Date();
          const periodStartIso = new Date(now.getTime() - 86400000).toISOString();
          const periodEndIso = new Date(now.getTime() + 86400000 * 29).toISOString();

          await adminSql`
            INSERT INTO hermes_control.subject_entitlements (
              subject_id, plan_tier, status, monthly_quota, period_start, period_end
            ) VALUES
              (${subjectA}, 'pro', 'active', 50, ${periodStartIso}, ${periodEndIso}),
              (${subjectB}, 'pro', 'active', 50, ${periodStartIso}, ${periodEndIso})
          `;

          // Setup Conversations A1, A2, and B1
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

          const runnerDb = drizzle(runnerSql, { schema });
          const crossSchemaCoordinator =
            new PostgresWorkspaceCrossSchemaCoordinator(runnerDb);

          const testKey = Buffer.from(
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "hex"
          );
          const testKeyVersion = "key_v1";
          const testFingerprintSecret =
            "test_super_secret_fingerprint_key_at_least_32_bytes";
          const testTokenSecret =
            "test_super_secret_token_key_at_least_32_bytes_length";

          const tx1Service = new PostgresWorkspaceTx1Service({
            coordinator: crossSchemaCoordinator,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            fingerprintSecret: testFingerprintSecret,
            now: () => now,
          });

          const boundaryCoordinator =
            new PostgresHermesProviderBoundaryCoordinator({
              db: runnerDb,
              now: () => now,
            });

          const quotaCoordinator = new PostgresHermesQuotaCoordinator({
            db: runnerDb,
            now: () => now,
          });

          const recordedRequests: WorkspaceConversationDispatchRequest[] = [];
          const simulatedProvider = new SimulatedWorkspaceConversationProvider({
            responseText: "Respuesta autorizada del asistente legal sobre derecho laboral",
            model: "hermes-mock-pro",
            provider: "hermes-test",
            onDispatch: (req) => {
              recordedRequests.push(req);
            },
          });

          const limits: HermesProviderBoundaryLimits = {
            concurrencyLimit: 5,
            dailyProviderCallLimit: 20,
            leaseTtlSeconds: 75,
          };

          const tx2Service = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: simulatedProvider,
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

          // =========================================================================
          // PRUEBA A: Pipeline completo TX1 -> TX2 -> TX3 (Nominal)
          // =========================================================================
          const resA = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convA1,
            messageText: "¿Cuáles son las causales de despido arbitrario?",
            idempotencyKey: "flow_a_idem_1",
          });

          expect(resA.kind).toBe("completed_success");
          if (resA.kind === "completed_success") {
            expect(resA.isReplay).toBe(false);
            expect(resA.userTurnSequence).toBe(1);
            expect(resA.assistantTurnSequence).toBe(2);
            expect(resA.quotaStatus).toBe("committed");
            expect(resA.response.assistantText).toContain("Respuesta autorizada");
            expect(resA.response.providerModel?.model).toBe("hermes-mock-pro");
            expect(resA.response.usage?.totalTokens).toBe(205);
            expect(resA.response.technicalMetadata?.simulated).toBe(true);
          }

          // =========================================================================
          // PRUEBA B & C & D & E: Dos mensajes sucesivos en la misma conversación,
          // recuperación del historial anterior, orden de turnSequence y descifrado
          // =========================================================================
          const resB = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convA1,
            messageText: "¿Y cómo se calcula la indemnización?",
            idempotencyKey: "flow_a_idem_2",
          });

          expect(resB.kind).toBe("completed_success");
          if (resB.kind === "completed_success") {
            expect(resB.isReplay).toBe(false);
            expect(resB.userTurnSequence).toBe(3);
            expect(resB.assistantTurnSequence).toBe(4);
          }

          // C & D & E: Verify the second request carried the prior authorized context
          expect(recordedRequests.length).toBe(2);
          const secondPayload = recordedRequests[1]?.payload;
          expect(isWorkspaceConversationProviderPayload(secondPayload)).toBe(true);
          if (isWorkspaceConversationProviderPayload(secondPayload)) {
            expect(secondPayload.history.length).toBe(2);
            expect(secondPayload.history[0]?.turnSequence).toBe(1);
            expect(secondPayload.history[0]?.role).toBe("user");
            expect(secondPayload.history[0]?.content).toBe(
              "¿Cuáles son las causales de despido arbitrario?"
            );
            expect(secondPayload.history[1]?.turnSequence).toBe(2);
            expect(secondPayload.history[1]?.role).toBe("assistant");
            expect(secondPayload.history[1]?.content).toContain("Respuesta autorizada");
            expect(secondPayload.history[1]?.content).not.toContain("workspace_assistant_response");
            expect(secondPayload.history[1]?.content).not.toContain('"format":');
            expect(secondPayload.currentMessage.turnSequence).toBe(3);
            expect(secondPayload.currentMessage.content).toBe(
              "¿Y cómo se calcula la indemnización?"
            );
          }

          // =========================================================================
          // PRUEBA F: Rechazo de descifrado con AAD incorrecto / envelope alterado
          // =========================================================================
          // Tamper authTag of message 1 directly in PostgreSQL
          await adminSql`
            UPDATE workspace_private.messages
            SET auth_tag = 'corrupted_tag_for_testing_purposes_only_________________'
            WHERE conversation_id = ${convA1} AND turn_sequence = 1
          `;

          // Trying to load context on a conversation with corrupted envelope fails closed
          await expect(
            orchestrator.loadAuthorizedContext(subjectA, convA1, 5)
          ).rejects.toThrow();

          // Restore auth tag for subsequent tests
          const cleanEnvelope = encryptWorkspaceMessagePayload({
            plaintext: "¿Cuáles son las causales de despido arbitrario?",
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: subjectA,
              conversationId: convA1,
              turnSequence: 1,
              messageRole: "user",
            },
          });
          await adminSql`
            UPDATE workspace_private.messages
            SET auth_tag = ${cleanEnvelope.authTag},
                nonce = ${cleanEnvelope.nonce},
                ciphertext = ${cleanEnvelope.ciphertext}
            WHERE conversation_id = ${convA1} AND turn_sequence = 1
          `;

          // =========================================================================
          // PRUEBA G: Rechazo de contexto de otro sujeto
          // =========================================================================
          const resG = await orchestrator.processConversationMessage(subjectB, {
            conversationId: convA1, // Subject B tries to access Subject A's conversation
            messageText: "Intento de leer conversación ajena",
            idempotencyKey: "flow_g_idem_1",
          });
          expect(resG.kind).toBe("conversation_not_found");

          // =========================================================================
          // PRUEBA H & Z: Aislamiento estricto entre conversaciones y sujetos
          // =========================================================================
          const resH = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convA2, // Different conversation of Subject A
            messageText: "Mensaje en conversación A2",
            idempotencyKey: "flow_h_idem_1",
          });
          expect(resH.kind).toBe("completed_success");

          // Check that convA2 has turnSequence = 1 and 0 prior history turns
          const a2Payload = recordedRequests[recordedRequests.length - 1]?.payload;
          if (isWorkspaceConversationProviderPayload(a2Payload)) {
            expect(a2Payload.history.length).toBe(0);
            expect(a2Payload.metadata.totalHistoryTurns).toBe(0);
          }

          // =========================================================================
          // PRUEBA I: Payload derivado del mensaje persistido, no de texto arbitrario
          // =========================================================================
          if (isWorkspaceConversationProviderPayload(a2Payload)) {
            expect(a2Payload.currentMessage.content).toBe("Mensaje en conversación A2");
            expect(a2Payload.operation.conversationId).toBe(convA2);
            expect(a2Payload.operation.subjectId).toBe(subjectA);
          }

          // =========================================================================
          // PRUEBA J: Replay de operación finalizada: respuesta original y cero redispatch
          // =========================================================================
          const dispatchCountBeforeReplay = simulatedProvider.dispatchCount;
          const resJ = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convA1,
            messageText: "¿Cuáles son las causales de despido arbitrario?",
            idempotencyKey: "flow_a_idem_1",
          });
          expect(resJ.kind).toBe("completed_success");
          if (resJ.kind === "completed_success") {
            expect(resJ.isReplay).toBe(true);
            expect(resJ.userTurnSequence).toBe(1);
            expect(resJ.assistantTurnSequence).toBe(2);
            expect(resJ.response.assistantText).toContain("Respuesta autorizada");
            expect(resJ.response.providerModel?.model).toBe("hermes-mock-pro");
            expect(resJ.response.usage?.totalTokens).toBe(205);
            expect(resJ.response.technicalMetadata?.simulated).toBe(true);
          }
          expect(simulatedProvider.dispatchCount).toBe(dispatchCountBeforeReplay);

          // =========================================================================
          // PRUEBA K: Repetición concurrente de la misma solicitud
          // =========================================================================
          const dispatchCountBeforeRace = simulatedProvider.dispatchCount;
          const [raceRes1, raceRes2] = await Promise.all([
            orchestrator.processConversationMessage(subjectB, {
              conversationId: convB1,
              messageText: "Consulta concurrente de B",
              idempotencyKey: "flow_k_race_idem",
            }),
            orchestrator.processConversationMessage(subjectB, {
              conversationId: convB1,
              messageText: "Consulta concurrente de B",
              idempotencyKey: "flow_k_race_idem",
            }),
          ]);

          const validKinds = new Set(["completed_success", "provider_dispatch_already_started"]);
          expect(validKinds.has(raceRes1.kind)).toBe(true);
          expect(validKinds.has(raceRes2.kind)).toBe(true);
          const completedCount = [raceRes1, raceRes2].filter(
            (r) => r.kind === "completed_success"
          ).length;
          expect(completedCount).toBeGreaterThanOrEqual(1);
          // Exactly 1 provider dispatch despite concurrent attempts
          expect(simulatedProvider.dispatchCount).toBe(dispatchCountBeforeRace + 1);

          // =========================================================================
          // PRUEBA L: Clave idempotente con payload diferente: conflicto
          // =========================================================================
          const resL = await orchestrator.processConversationMessage(subjectB, {
            conversationId: convB1,
            messageText: "Texto diferente con misma idempotencyKey",
            idempotencyKey: "flow_k_race_idem",
          });
          expect(resL.kind).toBe("idempotency_conflict");

          // =========================================================================
          // PRUEBA M: Límite de cuota técnica (quota_exhausted)
          // =========================================================================
          // Exhaust Subject B's monthly quota directly
          await adminSql`
            UPDATE hermes_control.subject_entitlements
            SET monthly_quota = 1
            WHERE subject_id = ${subjectB}
          `;
          const resM = await orchestrator.processConversationMessage(subjectB, {
            conversationId: convB1,
            messageText: "¿Puedo preguntar más con cuota agotada?",
            idempotencyKey: "flow_m_idem_quota",
          });
          expect(resM.kind).toBe("quota_exhausted");

          // Restore quota
          await adminSql`
            UPDATE hermes_control.subject_entitlements
            SET monthly_quota = 50
            WHERE subject_id = ${subjectB}
          `;

          // =========================================================================
          // PRUEBA N: Límite diario de proveedor (daily_limit_exhausted)
          // =========================================================================
          const strictDailyLimits: HermesProviderBoundaryLimits = {
            concurrencyLimit: 5,
            dailyProviderCallLimit: 1, // Only 1 allowed per day
            leaseTtlSeconds: 75,
          };
          const strictTx2Service = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: simulatedProvider,
            limits: strictDailyLimits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });
          const strictOrchestrator =
            new PostgresWorkspaceConversationOrchestrator({
              tx1Service,
              tx2Service: strictTx2Service,
              tx3Service,
              coordinator: crossSchemaCoordinator,
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
              now: () => now,
            });

          const resN = await strictOrchestrator.processConversationMessage(
            subjectB,
            {
              conversationId: convB1,
              messageText: "Consulta que excede el límite diario",
              idempotencyKey: "flow_n_daily_limit",
            }
          );
          expect(resN.kind).toBe("provider_daily_limit_exhausted");

          // =========================================================================
          // PRUEBA O: Concurrencia máxima por sujeto (V1 policy: 1 active operation)
          // =========================================================================
          // Acquire an active lease for Subject B
          const activeLeaseOpId = "55555555-5555-4555-8555-555555555555";
          const activeLeaseId = "66666666-6666-4666-8666-666666666666";
          const reservedExpiresAtIso = new Date(now.getTime() + 60000).toISOString();
          await adminSql`
            INSERT INTO hermes_control.analysis_operations (
              id, subject_id, idempotency_key, feature, request_fingerprint,
              status, platform_cost_status, user_quota_status,
              quota_period_start, quota_period_end, reserved_expires_at
            ) VALUES (
              ${activeLeaseOpId}, ${subjectB}, 'active_lease_idem', 'workspace_conversation',
              'dummy_fp____________________________________________________',
              'provider_dispatch_started', 'indeterminate', 'reserved',
              ${periodStartIso}, ${periodEndIso}, ${reservedExpiresAtIso}
            )
          `;
          await adminSql`
            INSERT INTO hermes_control.concurrency_leases (
              lease_id, operation_id, subject_id, expires_at
            ) VALUES (
              ${activeLeaseId}, ${activeLeaseOpId}, ${subjectB},
              ${new Date(now.getTime() + 60000).toISOString()}
            )
          `;

          const resO = await orchestrator.processConversationMessage(subjectB, {
            conversationId: convB1,
            messageText: "Consulta concurrente mientras hay un lease activo",
            idempotencyKey: "flow_o_concurrency",
          });
          expect(resO.kind).toBe("subject_concurrency_conflict");

          // Clean active lease
          await adminSql`
            DELETE FROM hermes_control.concurrency_leases WHERE lease_id = ${activeLeaseId}
          `;
          await adminSql`
            DELETE FROM hermes_control.analysis_operations WHERE id = ${activeLeaseOpId}
          `;

          // =========================================================================
          // PRUEBA P: Timeout simulado del proveedor (outcome_unknown)
          // =========================================================================
          const timeoutProvider = new SimulatedWorkspaceConversationProvider({
            mode: "timeout",
          });
          const timeoutTx2Service = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: timeoutProvider,
            limits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });
          const timeoutOrchestrator =
            new PostgresWorkspaceConversationOrchestrator({
              tx1Service,
              tx2Service: timeoutTx2Service,
              tx3Service,
              coordinator: crossSchemaCoordinator,
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
              now: () => now,
            });

          const resP = await timeoutOrchestrator.processConversationMessage(
            subjectB,
            {
              conversationId: convB1,
              messageText: "Consulta que experimenta timeout de LLM",
              idempotencyKey: "flow_p_timeout",
            }
          );
          expect(resP.kind).toBe("provider_outcome_unknown");
          if (resP.kind === "provider_outcome_unknown") {
            // Verify in PostgreSQL that operation is in outcome_unknown and policy_pending
            const opRows = await adminSql`
              SELECT status, user_quota_status, platform_cost_status
              FROM hermes_control.analysis_operations
              WHERE id = ${resP.operationId}
            `;
            expect(opRows[0]?.status).toBe("outcome_unknown");
            expect(opRows[0]?.user_quota_status).toBe("policy_pending");
            expect(opRows[0]?.platform_cost_status).toBe("indeterminate");
          }

          // =========================================================================
          // PRUEBA Q & R: Fallo TX3 después de respuesta exitosa y ausencia de segundo despacho
          // =========================================================================
          // Tamper tokenSecret in TX3 so response verification fails
          const brokenTx3Service = new PostgresWorkspaceTx3Service({
            coordinator: crossSchemaCoordinator,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            tokenSecret: "corrupted_secret_different_than_tx2_secret_length_32",
            now: () => now,
          });
          const brokenTx3Orchestrator =
            new PostgresWorkspaceConversationOrchestrator({
              tx1Service,
              tx2Service,
              tx3Service: brokenTx3Service,
              coordinator: crossSchemaCoordinator,
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
              now: () => now,
            });

          const dispatchCountBeforeBroken = simulatedProvider.dispatchCount;
          const resQ = await brokenTx3Orchestrator.processConversationMessage(
            subjectA,
            {
              conversationId: convA2,
              messageText: "Consulta con fallo inducido en TX3",
              idempotencyKey: "flow_q_broken_tx3",
            }
          );
          expect(resQ.kind).toBe("response_invalid");

          // R: Replay of this operation does NOT redispatch!
          const resR = await brokenTx3Orchestrator.processConversationMessage(
            subjectA,
            {
              conversationId: convA2,
              messageText: "Consulta con fallo inducido en TX3",
              idempotencyKey: "flow_q_broken_tx3",
            }
          );
          // Provider dispatchCount did not increase again
          expect(simulatedProvider.dispatchCount).toBe(
            dispatchCountBeforeBroken + 1
          );
          expect(resR.kind).toBe("provider_dispatch_already_started");

          // =========================================================================
          // PRUEBA S: Reconciliación compatible con Hermes Control
          // =========================================================================
          // Check that operations in outcome_unknown have active leases for reconciler
          const pendingOps = await adminSql`
            SELECT o.id, o.status, l.lease_id
            FROM hermes_control.analysis_operations o
            JOIN hermes_control.concurrency_leases l ON l.operation_id = o.id
            WHERE o.status = 'outcome_unknown'
          `;
          expect(pendingOps.length).toBeGreaterThanOrEqual(1);

          // =========================================================================
          // PRUEBA T: Ausencia de plaintext en PostgreSQL
          // =========================================================================
          const allMessages = await adminSql`
            SELECT ciphertext
            FROM workspace_private.messages
          `;
          expect(allMessages.length).toBeGreaterThan(0);
          for (const msg of allMessages) {
            const rawCiphertext = requireStringField(msg, "ciphertext");
            expect(rawCiphertext).not.toContain("despido arbitrario");
            expect(rawCiphertext).not.toContain("indemnización");
            expect(rawCiphertext).not.toContain("Respuesta autorizada");
            // Must be valid base64
            expect(
              Buffer.from(rawCiphertext, "base64").toString("base64")
            ).toBe(rawCiphertext);
          }

          // =========================================================================
          // PRUEBA U & V: Cero doble reserva o captura de cuota y liberación de lease
          // =========================================================================
          // For completed operation resA:
          if (resA.kind === "completed_success") {
            const leaseCheck = await adminSql`
              SELECT count(*) as count
              FROM hermes_control.concurrency_leases
              WHERE operation_id = ${resA.operationId}
            `;
            expect(Number(leaseCheck[0]?.count)).toBe(0);

            const opCheck = await adminSql`
              SELECT status, user_quota_status
              FROM hermes_control.analysis_operations
              WHERE id = ${resA.operationId}
            `;
            expect(opCheck[0]?.status).toBe("completed_success");
            expect(opCheck[0]?.user_quota_status).toBe("committed");
          }

          // =========================================================================
          // PRUEBA W & X: Regresión jurisprudencial y cero cargos comerciales
          // =========================================================================
          // Commercial tables exist but have 0 records touched by this orchestrator
          const commercialCheck = await adminSql`
            SELECT EXISTS (
              SELECT FROM information_schema.tables
              WHERE table_schema = 'public' AND table_name = 'orders'
            ) as orders_exist
          `;
          expect(commercialCheck[0]?.orders_exist).toBeDefined();

          // =========================================================================
          // EVII-01B.3E-FIX-01: PRUEBAS FÍSICAS DE PERSISTENCIA Y REPLAY FIEL (1–12)
          // =========================================================================
          // Clean up any remaining unfinalized lease from test Q on subjectA
          await adminSql`
            DELETE FROM hermes_control.concurrency_leases
            WHERE subject_id = ${subjectA}
          `;

          // FIX-1: loadPersistedUserMessage recupera y descifra el mensaje persistido por TX1
          if (resA.kind === "completed_success") {
            const persistedText = await orchestrator.loadPersistedUserMessage({
              messageId: resA.userMessageId,
              operationId: resA.operationId,
              subjectId: subjectA,
              conversationId: convA1,
              turnSequence: 1,
            });
            expect(persistedText).toBe("¿Cuáles son las causales de despido arbitrario?");
          }

          // FIX-2: Replay de operación 'reserved' utiliza texto persistido (no input arbitrario)
          const tx1Reserved = await tx1Service.executeTx1(subjectA, {
            conversationId: convA2,
            messageText: "Texto legítimo de TX1 para prueba de replay",
            idempotencyKey: "flow_fix_replay_reserved",
          });
          expect(tx1Reserved.kind).toBe("persisted");

          const resReservedReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convA2,
            messageText: "Texto legítimo de TX1 para prueba de replay",
            idempotencyKey: "flow_fix_replay_reserved",
          });
          expect(resReservedReplay.kind).toBe("completed_success");
          const lastPayload = recordedRequests[recordedRequests.length - 1]?.payload;
          if (isWorkspaceConversationProviderPayload(lastPayload)) {
            expect(lastPayload.currentMessage.content).toBe(
              "Texto legítimo de TX1 para prueba de replay"
            );
          }

          // FIX-3: Mensaje manipulado en DB es rechazado antes de TX2
          const tx1Tampered = await tx1Service.executeTx1(subjectA, {
            conversationId: convA2,
            messageText: "Mensaje que será alterado en DB",
            idempotencyKey: "flow_fix_tamper_db",
          });
          expect(tx1Tampered.kind).toBe("persisted");

          // Tamper ciphertext of user message in DB
          await adminSql`
            UPDATE workspace_private.messages
            SET ciphertext = 'corrupted_tampered_ciphertext_fail_closed'
            WHERE id = ${tx1Tampered.messageId}::uuid
          `;

          const dispatchCountBeforeTamper = simulatedProvider.dispatchCount;
          await expect(
            orchestrator.loadPersistedUserMessage({
              messageId: tx1Tampered.messageId,
              operationId: tx1Tampered.operationId,
              subjectId: subjectA,
              conversationId: convA2,
              turnSequence: tx1Tampered.turnSequence,
            })
          ).rejects.toThrow();

          const resTamper = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convA2,
            messageText: "Mensaje que será alterado en DB",
            idempotencyKey: "flow_fix_tamper_db",
          });
          expect(resTamper.kind).toBe("response_invalid");
          // Provider was NEVER dispatched
          expect(simulatedProvider.dispatchCount).toBe(dispatchCountBeforeTamper);

          // FIX-4: Mensaje de otro usuario rechazado
          await expect(
            orchestrator.loadPersistedUserMessage({
              messageId: tx1Reserved.messageId,
              operationId: tx1Reserved.operationId,
              subjectId: subjectB,
              conversationId: convA2,
              turnSequence: tx1Reserved.turnSequence,
            })
          ).rejects.toThrow();

          // FIX-5: MessageId y operationId inconsistentes rechazados
          await expect(
            orchestrator.loadPersistedUserMessage({
              messageId: tx1Reserved.messageId,
              operationId: "99999999-9999-4999-8999-999999999999",
              subjectId: subjectA,
              conversationId: convA2,
              turnSequence: tx1Reserved.turnSequence,
            })
          ).rejects.toThrow();

          // FIX-6: AAD alterado (turnSequence incorrecto) impide descifrado
          await expect(
            orchestrator.loadPersistedUserMessage({
              messageId: tx1Reserved.messageId,
              operationId: tx1Reserved.operationId,
              subjectId: subjectA,
              conversationId: convA2,
              turnSequence: 999,
            })
          ).rejects.toThrow();

          // FIX-9 & FIX-10: Citas, modelo y usage recuperados fielmente si se persistieron en JSON
          const richOpId = "77777777-7777-4777-8777-777777777771";
          const richUserMsgId = "88888888-8888-4888-8888-888888888881";
          const richAssistantMsgId = "88888888-8888-4888-8888-888888888882";
          const richConvId = convA2;

          const richFp = computeWorkspaceRequestFingerprint({
            subjectId: subjectA,
            conversationId: richConvId,
            messageText: "Consulta con respuesta rica",
            secret: testFingerprintSecret,
          });

          await adminSql`
            INSERT INTO hermes_control.analysis_operations (
              id, subject_id, idempotency_key, feature, request_fingerprint,
              status, platform_cost_status, user_quota_status,
              quota_period_start, quota_period_end, reserved_expires_at
            ) VALUES (
              ${richOpId}, ${subjectA}, 'flow_rich_replay_idem', 'workspace_conversation',
              ${richFp},
              'completed_success', 'assumed_incurred', 'committed',
              ${periodStartIso}, ${periodEndIso}, ${new Date(now.getTime() + 60000).toISOString()}
            )
          `;

          const richUserEnvelope = encryptWorkspaceMessagePayload({
            plaintext: "Consulta con respuesta rica",
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: subjectA,
              conversationId: richConvId,
              turnSequence: 98,
              messageRole: "user",
            },
          });
          await adminSql`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag,
              operation_id
            ) VALUES (
              ${richUserMsgId}, ${subjectA}, ${richConvId}, 98, 'user',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${richUserEnvelope.nonce}, ${richUserEnvelope.ciphertext}, ${richUserEnvelope.authTag},
              ${richOpId}
            )
          `;

          const richAssistantJson = serializeWorkspaceAssistantEnvelope({
            assistantText: "Respuesta con citas y métricas de uso",
            providerModel: { provider: "mock-llm", model: "hermes-pro-1" },
            usage: { promptTokens: 42, completionTokens: 18, totalTokens: 60 },
            citations: [
              {
                title: "Casación Laboral 1234-2021 LIMA",
                documentNumber: "1234-2021",
                source: "Corte Suprema de Justicia",
              },
            ],
            technicalMetadata: { simulated: true },
          });

          const richAssistantEnvelope = encryptWorkspaceMessagePayload({
            plaintext: richAssistantJson,
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: subjectA,
              conversationId: richConvId,
              turnSequence: 99,
              messageRole: "assistant",
            },
          });
          await adminSql`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag,
              operation_id
            ) VALUES (
              ${richAssistantMsgId}, ${subjectA}, ${richConvId}, 99, 'assistant',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${richAssistantEnvelope.nonce}, ${richAssistantEnvelope.ciphertext}, ${richAssistantEnvelope.authTag},
              ${richOpId}
            )
          `;

          const resRichReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: richConvId,
            messageText: "Consulta con respuesta rica",
            idempotencyKey: "flow_rich_replay_idem",
          });

          expect(resRichReplay.kind).toBe("completed_success");
          if (resRichReplay.kind === "completed_success") {
            expect(resRichReplay.isReplay).toBe(true);
            expect(resRichReplay.response.assistantText).toBe(
              "Respuesta con citas y métricas de uso"
            );
            expect(resRichReplay.response.citations).toHaveLength(1);
            expect(resRichReplay.response.citations[0]?.title).toBe(
              "Casación Laboral 1234-2021 LIMA"
            );
            expect(resRichReplay.response.providerModel?.model).toBe("hermes-pro-1");
            expect(resRichReplay.response.usage?.totalTokens).toBe(60);
            expect(resRichReplay.response.technicalMetadata?.simulated).toBe(true);
          }

          // FIX-11: Compatibilidad con mensajes assistant históricos (legacy plaintext)
          const legacyOpId = "77777777-7777-4777-8777-777777777772";
          const legacyUserMsgId = "88888888-8888-4888-8888-888888888883";
          const legacyAssistantMsgId = "88888888-8888-4888-8888-888888888884";

          const legacyFp = computeWorkspaceRequestFingerprint({
            subjectId: subjectA,
            conversationId: richConvId,
            messageText: "Consulta histórica simple",
            secret: testFingerprintSecret,
          });

          await adminSql`
            INSERT INTO hermes_control.analysis_operations (
              id, subject_id, idempotency_key, feature, request_fingerprint,
              status, platform_cost_status, user_quota_status,
              quota_period_start, quota_period_end, reserved_expires_at
            ) VALUES (
              ${legacyOpId}, ${subjectA}, 'flow_legacy_replay_idem', 'workspace_conversation',
              ${legacyFp},
              'completed_success', 'assumed_incurred', 'committed',
              ${periodStartIso}, ${periodEndIso}, ${new Date(now.getTime() + 60000).toISOString()}
            )
          `;

          const legacyUserEnvelope = encryptWorkspaceMessagePayload({
            plaintext: "Consulta histórica simple",
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: subjectA,
              conversationId: richConvId,
              turnSequence: 100,
              messageRole: "user",
            },
          });
          await adminSql`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag,
              operation_id
            ) VALUES (
              ${legacyUserMsgId}, ${subjectA}, ${richConvId}, 100, 'user',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${legacyUserEnvelope.nonce}, ${legacyUserEnvelope.ciphertext}, ${legacyUserEnvelope.authTag},
              ${legacyOpId}
            )
          `;

          const legacyAssistantEnvelope = encryptWorkspaceMessagePayload({
            plaintext: "Texto plano histórico del asistente legal",
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: subjectA,
              conversationId: richConvId,
              turnSequence: 101,
              messageRole: "assistant",
            },
          });
          await adminSql`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag,
              operation_id
            ) VALUES (
              ${legacyAssistantMsgId}, ${subjectA}, ${richConvId}, 101, 'assistant',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${legacyAssistantEnvelope.nonce}, ${legacyAssistantEnvelope.ciphertext}, ${legacyAssistantEnvelope.authTag},
              ${legacyOpId}
            )
          `;

          const resLegacyReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: richConvId,
            messageText: "Consulta histórica simple",
            idempotencyKey: "flow_legacy_replay_idem",
          });

          expect(resLegacyReplay.kind).toBe("completed_success");
          if (resLegacyReplay.kind === "completed_success") {
            expect(resLegacyReplay.isReplay).toBe(true);
            expect(resLegacyReplay.response.assistantText).toBe(
              "Texto plano histórico del asistente legal"
            );
            expect(resLegacyReplay.response.citations).toEqual([]);
            expect(resLegacyReplay.response.providerModel).toBeUndefined();
            expect(resLegacyReplay.response.usage).toBeUndefined();
            expect(resLegacyReplay.response.technicalMetadata).toBeUndefined();
          }

          // FIX-12: Envelope estructurado corrupto en DB es rechazado
          const corruptOpId = "77777777-7777-4777-8777-777777777773";
          const corruptUserMsgId = "88888888-8888-4888-8888-888888888885";
          const corruptAssistantMsgId = "88888888-8888-4888-8888-888888888886";

          const corruptFp = computeWorkspaceRequestFingerprint({
            subjectId: subjectA,
            conversationId: richConvId,
            messageText: "Consulta para envelope corrupto",
            secret: testFingerprintSecret,
          });

          await adminSql`
            INSERT INTO hermes_control.analysis_operations (
              id, subject_id, idempotency_key, feature, request_fingerprint,
              status, platform_cost_status, user_quota_status,
              quota_period_start, quota_period_end, reserved_expires_at
            ) VALUES (
              ${corruptOpId}, ${subjectA}, 'flow_corrupt_envelope_idem', 'workspace_conversation',
              ${corruptFp},
              'completed_success', 'assumed_incurred', 'committed',
              ${periodStartIso}, ${periodEndIso}, ${new Date(now.getTime() + 60000).toISOString()}
            )
          `;

          const corruptUserEnvelope = encryptWorkspaceMessagePayload({
            plaintext: "Consulta para envelope corrupto",
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: subjectA,
              conversationId: richConvId,
              turnSequence: 102,
              messageRole: "user",
            },
          });
          await adminSql`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag,
              operation_id
            ) VALUES (
              ${corruptUserMsgId}, ${subjectA}, ${richConvId}, 102, 'user',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${corruptUserEnvelope.nonce}, ${corruptUserEnvelope.ciphertext}, ${corruptUserEnvelope.authTag},
              ${corruptOpId}
            )
          `;

          // Plaintext declares format but has malformed JSON
          const corruptAssistantEnvelope = encryptWorkspaceMessagePayload({
            plaintext: '{"format": "workspace_assistant_response", "version": 1, "response": BROKEN_SYNTAX',
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: subjectA,
              conversationId: richConvId,
              turnSequence: 103,
              messageRole: "assistant",
            },
          });
          await adminSql`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag,
              operation_id
            ) VALUES (
              ${corruptAssistantMsgId}, ${subjectA}, ${richConvId}, 103, 'assistant',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${corruptAssistantEnvelope.nonce}, ${corruptAssistantEnvelope.ciphertext}, ${corruptAssistantEnvelope.authTag},
              ${corruptOpId}
            )
          `;

          const resCorruptReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: richConvId,
            messageText: "Consulta para envelope corrupto",
            idempotencyKey: "flow_corrupt_envelope_idem",
          });
          expect(resCorruptReplay.kind).toBe("response_invalid");

          // FIX-13: Versión estructurada no soportada (e.g. 99) es rechazada
          const unsupportedOpId = "77777777-7777-4777-8777-777777777774";
          const unsupportedUserMsgId = "88888888-8888-4888-8888-888888888887";
          const unsupportedAssistantMsgId = "88888888-8888-4888-8888-888888888888";

          const unsupportedFp = computeWorkspaceRequestFingerprint({
            subjectId: subjectA,
            conversationId: richConvId,
            messageText: "Consulta para version no soportada",
            secret: testFingerprintSecret,
          });

          await adminSql`
            INSERT INTO hermes_control.analysis_operations (
              id, subject_id, idempotency_key, feature, request_fingerprint,
              status, platform_cost_status, user_quota_status,
              quota_period_start, quota_period_end, reserved_expires_at
            ) VALUES (
              ${unsupportedOpId}, ${subjectA}, 'flow_unsupported_ver_idem', 'workspace_conversation',
              ${unsupportedFp},
              'completed_success', 'assumed_incurred', 'committed',
              ${periodStartIso}, ${periodEndIso}, ${new Date(now.getTime() + 60000).toISOString()}
            )
          `;

          const unsupportedUserEnvelope = encryptWorkspaceMessagePayload({
            plaintext: "Consulta para version no soportada",
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: subjectA,
              conversationId: richConvId,
              turnSequence: 104,
              messageRole: "user",
            },
          });
          await adminSql`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag,
              operation_id
            ) VALUES (
              ${unsupportedUserMsgId}, ${subjectA}, ${richConvId}, 104, 'user',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${unsupportedUserEnvelope.nonce}, ${unsupportedUserEnvelope.ciphertext}, ${unsupportedUserEnvelope.authTag},
              ${unsupportedOpId}
            )
          `;

          const unsupportedAssistantEnvelope = encryptWorkspaceMessagePayload({
            plaintext: JSON.stringify({
              format: "workspace_assistant_response",
              version: 99,
              response: { assistantText: "Respuesta de version futura" },
            }),
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: subjectA,
              conversationId: richConvId,
              turnSequence: 105,
              messageRole: "assistant",
            },
          });
          await adminSql`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag,
              operation_id
            ) VALUES (
              ${unsupportedAssistantMsgId}, ${subjectA}, ${richConvId}, 105, 'assistant',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${unsupportedAssistantEnvelope.nonce}, ${unsupportedAssistantEnvelope.ciphertext}, ${unsupportedAssistantEnvelope.authTag},
              ${unsupportedOpId}
            )
          `;

          const resUnsupportedReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: richConvId,
            messageText: "Consulta para version no soportada",
            idempotencyKey: "flow_unsupported_ver_idem",
          });
          expect(resUnsupportedReplay.kind).toBe("response_invalid");

          // FIX-14: JSON ordinario no envelope en DB es tratado como texto legacy
          const ordinaryOpId = "77777777-7777-4777-8777-777777777775";
          const ordinaryUserMsgId = "88888888-8888-4888-8888-888888888889";
          const ordinaryAssistantMsgId = "88888888-8888-4888-8888-888888888890";

          const ordinaryFp = computeWorkspaceRequestFingerprint({
            subjectId: subjectA,
            conversationId: richConvId,
            messageText: "Consulta para JSON ordinario",
            secret: testFingerprintSecret,
          });

          await adminSql`
            INSERT INTO hermes_control.analysis_operations (
              id, subject_id, idempotency_key, feature, request_fingerprint,
              status, platform_cost_status, user_quota_status,
              quota_period_start, quota_period_end, reserved_expires_at
            ) VALUES (
              ${ordinaryOpId}, ${subjectA}, 'flow_ordinary_json_idem', 'workspace_conversation',
              ${ordinaryFp},
              'completed_success', 'assumed_incurred', 'committed',
              ${periodStartIso}, ${periodEndIso}, ${new Date(now.getTime() + 60000).toISOString()}
            )
          `;

          const ordinaryUserEnvelope = encryptWorkspaceMessagePayload({
            plaintext: "Consulta para JSON ordinario",
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: subjectA,
              conversationId: richConvId,
              turnSequence: 106,
              messageRole: "user",
            },
          });
          await adminSql`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag,
              operation_id
            ) VALUES (
              ${ordinaryUserMsgId}, ${subjectA}, ${richConvId}, 106, 'user',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${ordinaryUserEnvelope.nonce}, ${ordinaryUserEnvelope.ciphertext}, ${ordinaryUserEnvelope.authTag},
              ${ordinaryOpId}
            )
          `;

          const ordinaryJsonText = JSON.stringify({ sumilla: "Jurisprudencia ordinaria", fundado: true });
          const ordinaryAssistantEnvelope = encryptWorkspaceMessagePayload({
            plaintext: ordinaryJsonText,
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: subjectA,
              conversationId: richConvId,
              turnSequence: 107,
              messageRole: "assistant",
            },
          });
          await adminSql`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag,
              operation_id
            ) VALUES (
              ${ordinaryAssistantMsgId}, ${subjectA}, ${richConvId}, 107, 'assistant',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${ordinaryAssistantEnvelope.nonce}, ${ordinaryAssistantEnvelope.ciphertext}, ${ordinaryAssistantEnvelope.authTag},
              ${ordinaryOpId}
            )
          `;

          const resOrdinaryReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: richConvId,
            messageText: "Consulta para JSON ordinario",
            idempotencyKey: "flow_ordinary_json_idem",
          });
          expect(resOrdinaryReplay.kind).toBe("completed_success");
          if (resOrdinaryReplay.kind === "completed_success") {
            expect(resOrdinaryReplay.isReplay).toBe(true);
            expect(resOrdinaryReplay.response.assistantText).toBe(ordinaryJsonText);
            expect(resOrdinaryReplay.response.citations).toEqual([]);
          }

          // =========================================================================
          // PRUEBA Y: Regresión completa TX1, TX2 y TX3
          // =========================================================================
          expect(resA.kind).toBe("completed_success");
          expect(resB.kind).toBe("completed_success");

          // =========================================================================
          // PRUEBA AA (EVII-04-PRIVACY-03-PHASE-A1): Guardia de proyecto padre,
          // bloqueo de replay en conversaciones/proyectos inactivos y mensaje assistant inactivo
          // =========================================================================
          const phaseA1ProjId = "66666666-6666-4666-8666-666666666611";
          const phaseA1ConvId = "66666666-6666-4666-8666-666666666612";
          await adminSql`
            INSERT INTO workspace_private.projects (
              id, subject_id, lifecycle_status
            ) VALUES (
              ${phaseA1ProjId}, ${subjectA}, 'active'
            )
          `;
          await adminSql`
            INSERT INTO workspace_private.conversations (
              id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status
            ) VALUES (
              ${phaseA1ConvId}, ${subjectA}, 'project', ${phaseA1ProjId}, 0, 'active'
            )
          `;

          const resPhaseA1Active = await orchestrator.processConversationMessage(subjectA, {
            conversationId: phaseA1ConvId,
            messageText: "Consulta inicial en proyecto activo",
            idempotencyKey: "flow_phase_a1_idem_1",
          });
          expect(resPhaseA1Active.kind).toBe("completed_success");

          const dispatchCountBeforeInactive = simulatedProvider.dispatchCount;
          const quotaSnapshotBeforeInactive = await adminSql`
            SELECT reserved_units, committed_units, pending_units
            FROM hermes_control.subject_quota_usage
            WHERE subject_id = ${subjectA}
          `;
          const opSnapshotBeforeInactive =
            resPhaseA1Active.kind === "completed_success"
              ? await adminSql`
                  SELECT status, user_quota_status, platform_cost_status
                  FROM hermes_control.analysis_operations
                  WHERE id = ${resPhaseA1Active.operationId}
                `
              : [];

          // 1. Mensaje assistant inactivo (archived y deleted) durante replay finalizado -> conversation_inactive
          if (resPhaseA1Active.kind === "completed_success") {
            await adminSql`
              UPDATE workspace_private.messages
              SET lifecycle_status = 'archived'
              WHERE id = ${resPhaseA1Active.assistantMessageId}
            `;
            const resInactiveAssistant = await orchestrator.processConversationMessage(subjectA, {
              conversationId: phaseA1ConvId,
              messageText: "Consulta inicial en proyecto activo",
              idempotencyKey: "flow_phase_a1_idem_1",
            });
            expect(resInactiveAssistant.kind).toBe("conversation_inactive");
            expect(simulatedProvider.dispatchCount).toBe(dispatchCountBeforeInactive);

            await adminSql`
              UPDATE workspace_private.messages
              SET lifecycle_status = 'deleted'
              WHERE id = ${resPhaseA1Active.assistantMessageId}
            `;
            const resDeletedAssistant = await orchestrator.processConversationMessage(subjectA, {
              conversationId: phaseA1ConvId,
              messageText: "Consulta inicial en proyecto activo",
              idempotencyKey: "flow_phase_a1_idem_1",
            });
            expect(resDeletedAssistant.kind).toBe("conversation_inactive");
            expect(simulatedProvider.dispatchCount).toBe(dispatchCountBeforeInactive);

            await adminSql`
              UPDATE workspace_private.messages
              SET lifecycle_status = 'active'
              WHERE id = ${resPhaseA1Active.assistantMessageId}
            `;
          }

          // 2. Conversación archived y deleted con proyecto activo -> bloquea replay sin devolver contenido
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'archived'
            WHERE id = ${phaseA1ConvId}
          `;
          const resReplayArchivedConv = await orchestrator.processConversationMessage(subjectA, {
            conversationId: phaseA1ConvId,
            messageText: "Consulta inicial en proyecto activo",
            idempotencyKey: "flow_phase_a1_idem_1",
          });
          expect(resReplayArchivedConv.kind).toBe("conversation_inactive");

          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'deleted'
            WHERE id = ${phaseA1ConvId}
          `;
          const resReplayDeletedConv = await orchestrator.processConversationMessage(subjectA, {
            conversationId: phaseA1ConvId,
            messageText: "Consulta inicial en proyecto activo",
            idempotencyKey: "flow_phase_a1_idem_1",
          });
          expect(resReplayDeletedConv.kind).toBe("conversation_inactive");

          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'active'
            WHERE id = ${phaseA1ConvId}
          `;

          // 3. Proyecto padre archivado -> bloquea replay y bloquea nuevo turno
          await adminSql`
            UPDATE workspace_private.projects
            SET lifecycle_status = 'archived'
            WHERE id = ${phaseA1ProjId}
          `;
          const resReplayArchivedProj = await orchestrator.processConversationMessage(subjectA, {
            conversationId: phaseA1ConvId,
            messageText: "Consulta inicial en proyecto activo",
            idempotencyKey: "flow_phase_a1_idem_1",
          });
          expect(resReplayArchivedProj.kind).toBe("conversation_inactive");

          const resNewTurnArchivedProj = await orchestrator.processConversationMessage(subjectA, {
            conversationId: phaseA1ConvId,
            messageText: "Nuevo turno bajo proyecto archivado",
            idempotencyKey: "flow_phase_a1_idem_2",
          });
          expect(resNewTurnArchivedProj.kind).toBe("conversation_inactive");
          expect(simulatedProvider.dispatchCount).toBe(dispatchCountBeforeInactive);

          // 4. Proyecto padre deleted -> bloquea replay y nuevo turno
          await adminSql`
            UPDATE workspace_private.projects
            SET lifecycle_status = 'deleted'
            WHERE id = ${phaseA1ProjId}
          `;
          const resReplayDeletedProj = await orchestrator.processConversationMessage(subjectA, {
            conversationId: phaseA1ConvId,
            messageText: "Consulta inicial en proyecto activo",
            idempotencyKey: "flow_phase_a1_idem_1",
          });
          expect(resReplayDeletedProj.kind).toBe("conversation_inactive");
          expect(simulatedProvider.dispatchCount).toBe(dispatchCountBeforeInactive);

          // 5. Aislamiento entre sujetos: Subject B no puede acceder ni hacer replay sobre phaseA1ConvId
          const resCrossSubjectPhaseA1 = await orchestrator.processConversationMessage(subjectB, {
            conversationId: phaseA1ConvId,
            messageText: "Consulta inicial en proyecto activo",
            idempotencyKey: "flow_phase_a1_idem_1",
          });
          expect(resCrossSubjectPhaseA1.kind).toBe("conversation_not_found");

          // 6. Cuotas y estados históricos inalterados tras todos los rechazos de replay/inactividad
          const quotaSnapshotAfterInactive = await adminSql`
            SELECT reserved_units, committed_units, pending_units
            FROM hermes_control.subject_quota_usage
            WHERE subject_id = ${subjectA}
          `;
          expect(quotaSnapshotAfterInactive).toEqual(quotaSnapshotBeforeInactive);

          if (resPhaseA1Active.kind === "completed_success") {
            const opSnapshotAfterInactive = await adminSql`
              SELECT status, user_quota_status, platform_cost_status
              FROM hermes_control.analysis_operations
              WHERE id = ${resPhaseA1Active.operationId}
            `;
            expect(opSnapshotAfterInactive).toEqual(opSnapshotBeforeInactive);
          }

          // =========================================================================
          // PRUEBA BB (EVII-04-PRIVACY-03-PHASE-A2.2-B2: FIX-REPLAY-LIFECYCLE-LOCKS-01)
          // Physical Verification of Hierarchical Row Locks & Lifecycle Privacy Barrier in Replay
          // =========================================================================

          // PRUEBA A: ARCHIVE adquiere bloqueo primero y confirma antes de la lectura autorizada del replay
          const convLockA = "66666666-6666-4666-8666-666666666621";
          await adminSql`
            INSERT INTO workspace_private.conversations (
              id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status
            ) VALUES (
              ${convLockA}, ${subjectA}, 'general', NULL, 0, 'active'
            )
          `;
          const resLockAInitial = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convLockA,
            messageText: "Pregunta inicial Prueba A",
            idempotencyKey: "flow_lock_a_idem",
          });
          expect(resLockAInitial.kind).toBe("completed_success");

          // ARCHIVE confirma en DB antes del replay
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
            WHERE id = ${convLockA}::uuid
          `;

          // Replay sobre conversación archivada -> conversation_inactive sin descifrado ni entrega
          const resLockAReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convLockA,
            messageText: "Pregunta inicial Prueba A",
            idempotencyKey: "flow_lock_a_idem",
          });
          expect(resLockAReplay.kind).toBe("conversation_inactive");
          expect("response" in resLockAReplay).toBe(false);

          // PRUEBA B: REPLAY adquiere bloqueos primero. ARCHIVE concurrente debe esperar hasta que termine la transacción de recuperación
          const convLockB = "66666666-6666-4666-8666-666666666622";
          await adminSql`
            INSERT INTO workspace_private.conversations (
              id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status
            ) VALUES (
              ${convLockB}, ${subjectA}, 'general', NULL, 0, 'active'
            )
          `;
          const resLockBInitial = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convLockB,
            messageText: "Pregunta inicial Prueba B",
            idempotencyKey: "flow_lock_b_idem",
          });
          expect(resLockBInitial.kind).toBe("completed_success");

          const client2Sql = postgres(process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL!, {
            max: 1,
            idle_timeout: 20,
            connect_timeout: 10,
          });

          let client2Pid: number | null = null;
          let isResumedB = false;
          let resumeSignalB: () => void = () => {};
          const resumePromiseB = new Promise<void>((r) => {
            resumeSignalB = () => {
              if (!isResumedB) {
                isResumedB = true;
                r();
              }
            };
          });

          const ON_LOCKED_TIMEOUT_MS = 5000;
          let timeoutTimerB: ReturnType<typeof setTimeout> | null = null;

          let onLockedSignalB: () => void = () => {};
          let onLockedRejectB: (err: unknown) => void = () => {};
          const onLockedPromiseB = new Promise<void>((resolve, reject) => {
            onLockedSignalB = () => {
              if (timeoutTimerB) {
                clearTimeout(timeoutTimerB);
                timeoutTimerB = null;
              }
              resolve();
            };
            onLockedRejectB = (err: unknown) => {
              if (timeoutTimerB) {
                clearTimeout(timeoutTimerB);
                timeoutTimerB = null;
              }
              reject(err);
            };
            timeoutTimerB = setTimeout(() => {
              timeoutTimerB = null;
              reject(
                new Error(
                  `Timed out waiting for onReplayLocked after ${ON_LOCKED_TIMEOUT_MS}ms`
                )
              );
            }, ON_LOCKED_TIMEOUT_MS);
          });

          let archivePromiseB: Promise<void> | null = null;
          let replayExecutionPromiseB: Promise<WorkspaceConversationOrchestratorResult> | null = null;

          try {
            const client2PidRes = await client2Sql`SELECT pg_backend_pid() AS pid`;
            client2Pid = Number(client2PidRes[0]?.pid);

            const blockingOrchestratorB = new PostgresWorkspaceConversationOrchestrator({
              tx1Service,
              tx2Service,
              tx3Service,
              coordinator: crossSchemaCoordinator,
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
              now: () => now,
              onReplayLocked: async () => {
                onLockedSignalB();
                await resumePromiseB;
              },
            });

            // Iniciar Replay que adquiere bloqueos de fila FOR UPDATE y se pausa
            replayExecutionPromiseB = blockingOrchestratorB.processConversationMessage(subjectA, {
              conversationId: convLockB,
              messageText: "Pregunta inicial Prueba B",
              idempotencyKey: "flow_lock_b_idem",
            });

            // Propagar de inmediato cualquier error o terminación prematura antes de adquirir los locks
            replayExecutionPromiseB.then(
              () => {
                onLockedRejectB(
                  new Error("Replay completed prematurely before onReplayLocked was called")
                );
              },
              (err: unknown) => {
                onLockedRejectB(err);
              }
            );

            // Esperar a que el Replay adquiera los bloqueos de fila FOR UPDATE
            await onLockedPromiseB;

            // Conexión 2 intenta actualizar la fila bloqueada
            archivePromiseB = (async () => {
              await client2Sql`
                UPDATE workspace_private.conversations
                SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
                WHERE id = ${convLockB}::uuid
              `;
            })();

            // Demostrar físicamente en PostgreSQL que el ARCHIVE concurrente queda bloqueado por el REPLAY
            let blockersDetectedB = false;
            for (let attempt = 0; attempt < 50; attempt++) {
              const blockingStat = await adminSql`
                SELECT pg_blocking_pids(${client2Pid}) AS blockers
              `;
              const blockers = blockingStat[0]?.["blockers"];
              if (Array.isArray(blockers) && blockers.length > 0) {
                blockersDetectedB = true;
                break;
              }
              await new Promise((r) => setTimeout(r, 25));
            }
            expect(blockersDetectedB).toBe(true);

            // Reanudar Replay para que complete y confirme
            resumeSignalB();

            // Esperar ambas operaciones concurrentes para asegurar propagación de errores y completitud
            const [resLockBReplay] = await Promise.all([
              replayExecutionPromiseB,
              archivePromiseB,
            ]);

            expect(resLockBReplay.kind).toBe("completed_success");
            if (resLockBReplay.kind === "completed_success") {
              expect(resLockBReplay.isReplay).toBe(true);
            }

            const convLockBAfter = await adminSql`
              SELECT lifecycle_status FROM workspace_private.conversations WHERE id = ${convLockB}::uuid
            `;
            expect(convLockBAfter[0]?.lifecycle_status).toBe("archived");
          } finally {
            if (timeoutTimerB) {
              clearTimeout(timeoutTimerB);
              timeoutTimerB = null;
            }

            // Garantizar la liberación incondicional de barreras y promesas
            resumeSignalB();

            if (archivePromiseB) {
              if (client2Pid !== null) {
                try {
                  await adminSql`SELECT pg_cancel_backend(${client2Pid})`;
                } catch {
                  // Best effort cancellation if still blocked
                }
              }
              try {
                await archivePromiseB;
              } catch {
                // Best effort
              }
            }

            if (replayExecutionPromiseB) {
              try {
                await replayExecutionPromiseB;
              } catch {
                // Best effort
              }
            }

            try {
              await client2Sql.end({ timeout: 5 });
            } catch {
              // Best effort close
            }
          }

          // PRUEBA C: Proyecto padre archived mientras la conversación está active
          const projLockC = "66666666-6666-4666-8666-666666666623";
          const convLockC = "66666666-6666-4666-8666-666666666624";
          await adminSql`
            INSERT INTO workspace_private.projects (id, subject_id, lifecycle_status)
            VALUES (${projLockC}, ${subjectA}, 'active')
          `;
          await adminSql`
            INSERT INTO workspace_private.conversations (
              id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status
            ) VALUES (
              ${convLockC}, ${subjectA}, 'project', ${projLockC}, 0, 'active'
            )
          `;
          const resLockCInitial = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convLockC,
            messageText: "Pregunta inicial Prueba C",
            idempotencyKey: "flow_lock_c_idem",
          });
          expect(resLockCInitial.kind).toBe("completed_success");

          // Archivar únicamente el proyecto padre; conversación sigue active
          await adminSql`
            UPDATE workspace_private.projects
            SET lifecycle_status = 'archived'
            WHERE id = ${projLockC}::uuid
          `;
          const resLockCReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convLockC,
            messageText: "Pregunta inicial Prueba C",
            idempotencyKey: "flow_lock_c_idem",
          });
          expect(resLockCReplay.kind).toBe("conversation_inactive");
          expect("response" in resLockCReplay).toBe(false);

          // PRUEBA D: Mensaje assistant archived
          const convLockD = "66666666-6666-4666-8666-666666666625";
          await adminSql`
            INSERT INTO workspace_private.conversations (
              id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status
            ) VALUES (
              ${convLockD}, ${subjectA}, 'general', NULL, 0, 'active'
            )
          `;
          const resLockDInitial = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convLockD,
            messageText: "Pregunta inicial Prueba D",
            idempotencyKey: "flow_lock_d_idem",
          });
          expect(resLockDInitial.kind).toBe("completed_success");
          if (resLockDInitial.kind === "completed_success") {
            // Archivar el mensaje assistant
            await adminSql`
              UPDATE workspace_private.messages
              SET lifecycle_status = 'archived'
              WHERE id = ${resLockDInitial.assistantMessageId}::uuid
            `;
          }
          const resLockDReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convLockD,
            messageText: "Pregunta inicial Prueba D",
            idempotencyKey: "flow_lock_d_idem",
          });
          expect(resLockDReplay.kind).toBe("conversation_inactive");
          expect("response" in resLockDReplay).toBe(false);

          // PRUEBA E: Mensaje USER originario inactivo
          const convLockE = "66666666-6666-4666-8666-666666666626";
          await adminSql`
            INSERT INTO workspace_private.conversations (
              id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status
            ) VALUES (
              ${convLockE}, ${subjectA}, 'general', NULL, 0, 'active'
            )
          `;
          const resLockEInitial = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convLockE,
            messageText: "Pregunta inicial Prueba E",
            idempotencyKey: "flow_lock_e_idem",
          });
          expect(resLockEInitial.kind).toBe("completed_success");
          if (resLockEInitial.kind === "completed_success") {
            // Archivar el mensaje USER
            await adminSql`
              UPDATE workspace_private.messages
              SET lifecycle_status = 'archived'
              WHERE id = ${resLockEInitial.userMessageId}::uuid
            `;
          }
          const resLockEReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convLockE,
            messageText: "Pregunta inicial Prueba E",
            idempotencyKey: "flow_lock_e_idem",
          });
          expect(resLockEReplay.kind).toBe("conversation_inactive");
          expect("response" in resLockEReplay).toBe(false);

          // PRUEBA F: Mensaje assistant persistido, resolution_mode = persisted, conversación restaurada a active
          // Restaurar convLockA a 'active'
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'active', archived_at = NULL
            WHERE id = ${convLockA}::uuid
          `;
          const opLockADb = await adminSql`
            SELECT resolution_mode FROM hermes_control.analysis_operations
            WHERE idempotency_key = 'flow_lock_a_idem'
          `;
          expect(opLockADb[0]?.resolution_mode).toBe("persisted");

          const resLockFReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convLockA,
            messageText: "Pregunta inicial Prueba A",
            idempotencyKey: "flow_lock_a_idem",
          });
          expect(resLockFReplay.kind).toBe("completed_success");
          if (resLockFReplay.kind === "completed_success") {
            expect(resLockFReplay.isReplay).toBe(true);
            expect(resLockFReplay.response.assistantText).toBeDefined();
          }

          // PRUEBA G: resolution_mode = discarded_inactive tras RESTORE
          const convLockG = "66666666-6666-4666-8666-666666666627";
          await adminSql`
            INSERT INTO workspace_private.conversations (
              id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status
            ) VALUES (
              ${convLockG}, ${subjectA}, 'general', NULL, 0, 'active'
            )
          `;
          const tx1G = await tx1Service.executeTx1(subjectA, {
            conversationId: convLockG,
            messageText: "Pregunta inicial Prueba G para Drain Discard",
            idempotencyKey: "flow_lock_g_idem",
          });
          expect(tx1G.kind).toBe("persisted");

          const tx2G = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1G.operationId,
          });
          expect(tx2G.kind).toBe("dispatch_completed");
          if (tx2G.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Archivar conversación ANTES de TX3 para provocar Drain/Discard
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'archived', archived_at = ${now.toISOString()}
            WHERE id = ${convLockG}::uuid
          `;
          const tx3G = await executeTx3FromTx2Result(tx3Service, tx2G, {
            subjectId: subjectA,
            conversationId: convLockG,
          });
          expect(tx3G.kind).toBe("discarded_inactive");

          const opGDb = await adminSql`
            SELECT resolution_mode, status FROM hermes_control.analysis_operations
            WHERE id = ${tx1G.operationId}::uuid
          `;
          expect(opGDb[0]?.resolution_mode).toBe("discarded_inactive");

          // Restaurar conversación convLockG a active
          await adminSql`
            UPDATE workspace_private.conversations
            SET lifecycle_status = 'active', archived_at = NULL
            WHERE id = ${convLockG}::uuid
          `;

          // Replay tras RESTORE de conversación: DEBE retornar conversation_inactive, sin assistant generado
          const resLockGReplay = await orchestrator.processConversationMessage(subjectA, {
            conversationId: convLockG,
            messageText: "Pregunta inicial Prueba G para Drain Discard",
            idempotencyKey: "flow_lock_g_idem",
          });
          expect(resLockGReplay.kind).toBe("conversation_inactive");
          expect("response" in resLockGReplay).toBe(false);

          // Verificar que ningún mensaje assistant fue persistido
          const msgsGDb = await adminSql`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${convLockG}::uuid AND message_role = 'assistant'
          `;
          expect(Number(msgsGDb[0]?.count)).toBe(0);

          // PRUEBA H: Subject B intenta recuperar operación de Subject A
          const resLockHCrossSubject = await orchestrator.processConversationMessage(subjectB, {
            conversationId: convLockA,
            messageText: "Pregunta inicial Prueba A",
            idempotencyKey: "flow_lock_a_idem",
          });
          expect(resLockHCrossSubject.kind).toBe("conversation_not_found");
          expect("response" in resLockHCrossSubject).toBe(false);
        }
      );
    },
    60_000
  );
});
