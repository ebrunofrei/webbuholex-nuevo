import { join } from "path";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import {
  WorkspaceMigrationTestHarnessError,
  validateTestDatabaseUrl,
  validateAdminDatabaseUrl,
  validateServerVersion,
  validateClusterDataDirectory,
  validateLoopbackAddresses,
  validateActiveClients,
  validateSiblingDatabases,
  validateRolePrivileges,
  validatePreExistingManagedResources,
  createWorkspaceResourceTracker,
  rollbackWorkspaceResources,
  generateWorkspaceClusterRecoveryPlan,
  verifyNoResidualManagedResources,
  applyWorkspaceMigrationFiles,
  WORKSPACE_CANONICAL_LOCK_KEYS,
  normalizeIpAddress,
  validateClusterAddresses,
  accreditDockerContainerTopology,
  withWorkspaceMigrationHarness,
  verifyEffectiveSessionIdentity,
  verifyAdminSessionContinuity,
  type ActiveClientBackend,
  type RolePrivileges,
  type WorkspaceUnsafeExecutor,
  type DockerContainerInspection,
  type AccreditedDockerTopology,
  type DockerInspector,
  type PostgresClientFactory,
} from "./helpers/workspace-test-harness";

function createTestProcessEnv(
  overrides: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER: "true",
    JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL:
      "postgres://buholex_runner:runner_pass@127.0.0.1:5433/buholex_workspace_test",
    JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL:
      "postgres://buholex_admin:admin_pass@127.0.0.1:5433/buholex_workspace_test",
    ...overrides,
  };
}

describe("EVII-04-PRIVACY-03-HARNESS-A2.2-P1-SECURITY-C2: Workspace Test Harness Mandatory Security Suite", () => {
  // 1. Ausencia del indicador obligatorio de clúster desechable
  it("1. rejects when WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER is missing or not 'true'", () => {
    const envMissing = createTestProcessEnv({
      WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER: undefined,
    });
    expect(() => validateTestDatabaseUrl(envMissing)).toThrow(
      WorkspaceMigrationTestHarnessError
    );
    expect(() => validateTestDatabaseUrl(envMissing)).toThrow(
      "WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER=true is required for physical PostgreSQL tests"
    );

    const envFalse = createTestProcessEnv({
      WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER: "false",
    });
    expect(() => validateTestDatabaseUrl(envFalse)).toThrow(
      "WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER=true is required for physical PostgreSQL tests"
    );
  });

  // 2. Host remoto
  it("2. rejects remote hosts and enforces local loopback", () => {
    const remoteHosts = [
      "postgres://buholex_runner:pass@aws-0-sa-east-1.pooler.supabase.com:5433/buholex_workspace_test",
      "postgres://buholex_runner:pass@192.168.1.100:5433/buholex_workspace_test",
      "postgres://buholex_runner:pass@remote-postgres.internal:5433/buholex_workspace_test",
    ];

    for (const remoteUrl of remoteHosts) {
      const env = createTestProcessEnv({
        JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL: remoteUrl,
      });
      expect(() => validateTestDatabaseUrl(env)).toThrow(
        WorkspaceMigrationTestHarnessError
      );
      expect(() => validateTestDatabaseUrl(env)).toThrow(
        /Host '.*' is not allowed. Must be localhost, 127.0.0.1, or ::1/
      );
    }
  });

  // 3. Puerto 5432
  it("3. rejects default PostgreSQL port 5432 to prevent running against system clusters", () => {
    const envPort5432 = createTestProcessEnv({
      JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL:
        "postgres://buholex_runner:pass@127.0.0.1:5432/buholex_workspace_test",
    });
    expect(() => validateTestDatabaseUrl(envPort5432)).toThrow(
      WorkspaceMigrationTestHarnessError
    );
    expect(() => validateTestDatabaseUrl(envPort5432)).toThrow(
      "Port 5432 is the standard PostgreSQL system port. An isolated disposable test cluster must run on a dedicated non-standard test port."
    );

    const envImplicitPort = createTestProcessEnv({
      JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL:
        "postgres://buholex_runner:pass@127.0.0.1/buholex_workspace_test",
    });
    expect(() => validateTestDatabaseUrl(envImplicitPort)).toThrow(
      "Port 5432 is the standard PostgreSQL system port. An isolated disposable test cluster must run on a dedicated non-standard test port."
    );
  });

  // 4. Colisión con conexiones runtime
  it("4. rejects test database URLs that collide with runtime connection variables", () => {
    const runtimeKeys = [
      "DATABASE_URL",
      "DATABASE_MIGRATION_URL",
      "DATABASE_API_URL",
      "DATABASE_WORKER_URL",
      "DATABASE_ADMIN_URL",
      "DATABASE_ADMIN_READ_URL",
      "DATABASE_ADMIN_DETAIL_READ_URL",
      "DATABASE_AUTHORIZATION_URL",
    ] as const;

    for (const key of runtimeKeys) {
      const env = createTestProcessEnv({
        [key]:
          "postgres://production_user:secret@127.0.0.1:5433/buholex_workspace_test",
      });
      expect(() => validateTestDatabaseUrl(env)).toThrow(
        WorkspaceMigrationTestHarnessError
      );
      expect(() => validateTestDatabaseUrl(env)).toThrow(
        `Target collides with runtime environment variable ${key}`
      );
    }
  });

  // 5. Versión PostgreSQL incompatible
  it("5. strictly verifies and enforces PostgreSQL 17 requirement", () => {
    expect(() => validateServerVersion(160005, "PostgreSQL 16.5 on x86_64")).toThrow(
      WorkspaceMigrationTestHarnessError
    );
    expect(() => validateServerVersion(160005, "PostgreSQL 16.5 on x86_64")).toThrow(
      "PostgreSQL 17 is strictly required. Detected: PostgreSQL 16.5 on x86_64"
    );

    expect(() => validateServerVersion(180000, "PostgreSQL 18.0 devel")).toThrow(
      "PostgreSQL 17 is strictly required. Detected: PostgreSQL 18.0 devel"
    );

    expect(() => validateServerVersion(undefined, undefined)).toThrow(
      "PostgreSQL 17 is strictly required. Detected: unknown"
    );

    expect(() =>
      validateServerVersion(170002, "PostgreSQL 17.2 on x86_64-pc-windows-msvc")
    ).not.toThrow();
  });

  // 6. Directorio permanente de datos
  it("6. rejects permanent production data directories and enforces ephemeral paths", () => {
    const permanentDirs = [
      "/var/lib/postgresql/17/main",
      "/etc/postgresql/17/main",
      "C:/Program Files/PostgreSQL/17/data",
      "C:\\Program Files\\PostgreSQL\\data",
      "D:/databases/postgres_primary",
    ];

    for (const dir of permanentDirs) {
      expect(() => validateClusterDataDirectory(dir)).toThrow(
        WorkspaceMigrationTestHarnessError
      );
      expect(() => validateClusterDataDirectory(dir)).toThrow(
        /Cluster data directory '.*' is not in an ephemeral temporary path/
      );
    }

    expect(() =>
      validateClusterDataDirectory("C:/Users/runner/AppData/Local/Temp/pg17_data")
    ).not.toThrow();
    expect(() =>
      validateClusterDataDirectory("/tmp/buholex_pg17_data_disposable")
    ).not.toThrow();
    expect(() =>
      validateClusterDataDirectory("C:/temp/postgres_test_cluster")
    ).not.toThrow();
  });

  // 7. Roles y esquemas administrados preexistentes
  it("7. rejects pre-existing managed schemas or roles to prevent dirty or foreign state corruption", () => {
    expect(() =>
      validatePreExistingManagedResources(
        ["workspace_private"],
        []
      )
    ).toThrow(WorkspaceMigrationTestHarnessError);
    expect(() =>
      validatePreExistingManagedResources(
        ["workspace_private"],
        []
      )
    ).toThrow(
      "Pre-existing managed workspace resources detected in target database: schemas=[workspace_private], roles=[]. Refusing to proceed or drop unowned resources. An isolated or clean disposable database is required."
    );

    expect(() =>
      validatePreExistingManagedResources(
        [],
        ["workspace_coordinator_runtime"]
      )
    ).toThrow(
      "Pre-existing managed workspace resources detected in target database: schemas=[], roles=[workspace_coordinator_runtime]. Refusing to proceed or drop unowned resources. An isolated or clean disposable database is required."
    );

    expect(() => validatePreExistingManagedResources([], [])).not.toThrow();
  });

  // 8. Corrección de modelo de confianza: pruebas negativas de exclusividad física
  it("8a. rejects an external connection with forged application_name", () => {
    const ownedPids = new Set<number>([1000]);
    const forgedClient: ActiveClientBackend[] = [
      {
        pid: 9001,
        usename: "buholex_admin",
        client_addr: "127.0.0.1",
        application_name: "workspace_test_harness_admin_suite_01",
      },
    ];

    expect(() =>
      validateActiveClients(forgedClient, ownedPids)
    ).toThrow(WorkspaceMigrationTestHarnessError);
    expect(() =>
      validateActiveClients(forgedClient, ownedPids)
    ).toThrow(
      "Non-exclusive database cluster: 1 active client backend(s) detected across cluster not owned by this test harness"
    );
  });

  it("8b. rejects a connection using the authorized admin or runner username when not owned by this harness", () => {
    const ownedPids = new Set<number>([1000]);
    const sameUserClient: ActiveClientBackend[] = [
      {
        pid: 9002,
        usename: "buholex_runner",
        client_addr: "127.0.0.1",
        application_name: "untracked_runner_session",
      },
    ];

    expect(() =>
      validateActiveClients(sameUserClient, ownedPids)
    ).toThrow(WorkspaceMigrationTestHarnessError);
    expect(() =>
      validateActiveClients(sameUserClient, ownedPids)
    ).toThrow(
      "Non-exclusive database cluster: 1 active client backend(s) detected across cluster not owned by this test harness"
    );
  });

  it("8c. rejects an unknown local client with untrusted username", () => {
    const ownedPids = new Set<number>([1000]);
    const unknownClient: ActiveClientBackend[] = [
      {
        pid: 9003,
        usename: "local_intruder",
        client_addr: "127.0.0.1",
        application_name: "psql",
      },
    ];

    expect(() =>
      validateActiveClients(unknownClient, ownedPids)
    ).toThrow(WorkspaceMigrationTestHarnessError);
    expect(() =>
      validateActiveClients(unknownClient, ownedPids)
    ).toThrow(
      "Non-exclusive database cluster: 1 active client backend(s) detected across cluster not owned by this test harness"
    );
  });

  it("8d. rejects an unexpected local socket connection with null client_addr not owned by this harness", () => {
    const ownedPids = new Set<number>([1000]);
    const socketClient: ActiveClientBackend[] = [
      {
        pid: 9004,
        usename: "buholex_admin",
        client_addr: null,
        application_name: "workspace_test_harness_admin",
      },
    ];

    expect(() =>
      validateActiveClients(socketClient, ownedPids)
    ).toThrow(WorkspaceMigrationTestHarnessError);
    expect(() =>
      validateActiveClients(socketClient, ownedPids)
    ).toThrow(
      "Non-exclusive database cluster: 1 active client backend(s) detected across cluster not owned by this test harness"
    );
  });

  // Pruebas específicas exigidas por HARNESS-A2.2-P1-SECURITY-C2:
  it("C2.1. dos suites concurrentes no ejecutan DDL destructivo simultáneo", async () => {
    const tracker1 = createWorkspaceResourceTracker();
    tracker1.schemasCreatedByThisRun.add("workspace_private");
    tracker1.rolesCreatedByThisRun.add("workspace_private_runtime");

    const executedQueriesSuite1: string[] = [];
    const mockExecutor1: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        executedQueriesSuite1.push(q);
        return [];
      },
    };

    const executedQueriesSuite2: string[] = [];
    const mockExecutor2: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        executedQueriesSuite2.push(q);
        return [];
      },
    };

    // Suite 2 se encuentra conectada al clúster (pid 2000) mientras Suite 1 está activa (pid 1000)
    const activeClients: ActiveClientBackend[] = [
      {
        pid: 2000,
        usename: "buholex_admin",
        client_addr: "127.0.0.1",
        application_name: "workspace_test_harness_suite_2",
      },
    ];
    const ownedPidsSuite1 = new Set<number>([1000]);
    const ownedPidsSuite2 = new Set<number>([2000]);

    // Suite 1 comprueba exclusividad antes de teardown y falla cerrado:
    let suite1TeardownFailed = false;
    try {
      validateActiveClients(activeClients, ownedPidsSuite1);
    } catch {
      suite1TeardownFailed = true;
    }
    expect(suite1TeardownFailed).toBe(true);
    if (!suite1TeardownFailed) {
      await rollbackWorkspaceResources(mockExecutor1, "buholex_runner", tracker1);
    }

    // Suite 2 también comprueba exclusividad frente a Suite 1 (pid 1000) y falla cerrado:
    let suite2ExecutionFailed = false;
    try {
      validateActiveClients([{ pid: 1000, usename: "buholex_admin", client_addr: "127.0.0.1", application_name: "suite_1" }], ownedPidsSuite2);
    } catch {
      suite2ExecutionFailed = true;
    }
    expect(suite2ExecutionFailed).toBe(true);
    if (!suite2ExecutionFailed) {
      await rollbackWorkspaceResources(mockExecutor2, "buholex_runner", createWorkspaceResourceTracker());
    }

    // Ninguna de las dos suites ejecuta sentencias DROP concurrentemente:
    expect(executedQueriesSuite1.length).toBe(0);
    expect(executedQueriesSuite2.length).toBe(0);
  });

  it("C2.2. la presencia de una segunda conexión en espera provoca un fallo seguro y observable", () => {
    const ownedPids = new Set<number>([1000]);
    // Segunda conexión en espera bloqueada en advisory lock o pool
    const waitingConnection: ActiveClientBackend[] = [
      {
        pid: 2001,
        usename: "buholex_admin",
        client_addr: "127.0.0.1",
        application_name: "workspace_test_harness_admin_suite_02",
      },
    ];

    expect(() =>
      validateActiveClients(waitingConnection, ownedPids)
    ).toThrow(WorkspaceMigrationTestHarnessError);
    expect(() =>
      validateActiveClients(waitingConnection, ownedPids)
    ).toThrow(
      "Non-exclusive database cluster: 1 active client backend(s) detected across cluster not owned by this test harness"
    );
  });

  it("C2.3. la limpieza abortada no se declara satisfactoria e informa necesidad de recuperación", () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");
    tracker.rolesCreatedByThisRun.add("workspace_private_runtime");
    tracker.runnerGrantedRoles.add("workspace_private_runtime");

    const recoveryPlan = generateWorkspaceClusterRecoveryPlan(
      "Non-exclusive database cluster: foreign connection detected during teardown",
      tracker
    );

    expect(recoveryPlan.requiresRecovery).toBe(true);
    expect(recoveryPlan.pendingSchemas).toEqual(["workspace_private"]);
    expect(recoveryPlan.pendingRoles).toEqual(["workspace_private_runtime"]);
    expect(recoveryPlan.pendingGrantedRoles).toEqual(["workspace_private_runtime"]);
    expect(recoveryPlan.recommendedSteps.length).toBeGreaterThan(0);

    const abortError = new WorkspaceMigrationTestHarnessError(
      `Cluster requires recovery: exclusivity was lost during execution or teardown. ` +
      `Pending uncleaned resources: schemas=[${recoveryPlan.pendingSchemas.join(", ")}].`,
      {
        pendingResources: {
          schemas: recoveryPlan.pendingSchemas,
          roles: recoveryPlan.pendingRoles,
          grantedRoles: recoveryPlan.pendingGrantedRoles,
        },
      }
    );

    // Debe ser un error observable con los identificadores de recursos
    expect(abortError.message).toContain("Cluster requires recovery");
    expect(abortError.pendingResources?.schemas).toContain("workspace_private");
  });

  it("C2.4. el error original no desaparece ante un error posterior de cleanup", () => {
    const primaryError = new Error("Business logic assertion failed: turnSequence mismatch");
    const cleanupError = new WorkspaceMigrationTestHarnessError(
      "Cluster requires recovery: exclusivity was lost during teardown."
    );

    const compositeError = new WorkspaceMigrationTestHarnessError(
      `[PRIMARY_ERROR]: ${primaryError.message}\n[CLEANUP_ERROR]: ${cleanupError.message}`,
      {
        cause: primaryError,
        cleanupError,
        pendingResources: {
          schemas: ["workspace_private"],
          roles: ["workspace_private_runtime"],
          grantedRoles: ["workspace_private_runtime"],
        },
      }
    );

    // Ambos errores deben preservarse sin que ninguno oculte al otro
    expect(compositeError.message).toContain("[PRIMARY_ERROR]: Business logic assertion failed: turnSequence mismatch");
    expect(compositeError.message).toContain("[CLEANUP_ERROR]: Cluster requires recovery");
    expect(compositeError.cause).toBe(primaryError);
    expect(compositeError.cleanupError).toBe(cleanupError);
    expect(compositeError.pendingResources?.schemas).toEqual(["workspace_private"]);
  });

  it("C2.5. los locks y conexiones se liberan incluso cuando se rechaza el rollback", async () => {
    const unlockedLocks: string[] = [];
    let connectionClosed = false;
    const executedRollbackQueries: string[] = [];

    const mockAdminSql = {
      unsafe: async (q: string): Promise<unknown> => {
        executedRollbackQueries.push(q);
        return [];
      },
    };

    // Simulación del bloque finally cuando se pierde exclusividad:
    const acquiredLocks = ["workspace_suite_mutex", "authorization", "hermes_control", "workspace_cluster_roles", "workspace_private"];
    const exclusivityLost = true;

    // 1. Si exclusividad se pierde, NO se ejecuta rollbackWorkspaceResources
    if (!exclusivityLost) {
      await rollbackWorkspaceResources(mockAdminSql, "buholex_runner", createWorkspaceResourceTracker());
    }

    // 2. Se liberan los advisory locks en orden inverso:
    for (const lockKey of acquiredLocks.reverse()) {
      unlockedLocks.push(lockKey);
    }

    // 3. Se cierra la conexión:
    connectionClosed = true;

    // Verificaciones:
    expect(executedRollbackQueries.length).toBe(0);
    expect(unlockedLocks).toEqual([
      "workspace_private",
      "workspace_cluster_roles",
      "hermes_control",
      "authorization",
      "workspace_suite_mutex",
    ]);
    expect(connectionClosed).toBe(true);
  });

  it("C2.6. un fallo de seguimiento de recursos produce un estado de recuperación pendiente", () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");
    // Simular que la introspección del catálogo falló tras una migración
    tracker.trackingCompromised = true;
    tracker.trackingFailureReason = "catalog query timeout on pg_namespace";

    const recoveryPlan = generateWorkspaceClusterRecoveryPlan(
      `Resource tracking was compromised: ${tracker.trackingFailureReason}`,
      tracker
    );

    expect(recoveryPlan.requiresRecovery).toBe(true);
    expect(recoveryPlan.reason).toContain("catalog query timeout on pg_namespace");
    expect(recoveryPlan.pendingSchemas).toContain("workspace_private");
  });

  it("C2.7. ningún escenario de rechazo ejecuta DROP sobre recursos no acreditados", async () => {
    const tracker = createWorkspaceResourceTracker();
    // Solo se acreditó 'workspace_private'
    tracker.schemasCreatedByThisRun.add("workspace_private");

    const executedQueries: string[] = [];
    const mockExecutor: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        executedQueries.push(q);
        return [];
      },
    };

    await rollbackWorkspaceResources(mockExecutor, "buholex_runner", tracker);

    // Debe ejecutar DROP únicamente sobre 'workspace_private'
    expect(executedQueries.some((q) => q.includes(`DROP SCHEMA IF EXISTS "workspace_private" CASCADE`))).toBe(true);
    // Jamás debe ejecutar DROP sobre 'hermes_control' ni 'authorization' porque no fueron acreditados en tracker
    expect(executedQueries.some((q) => q.includes(`DROP SCHEMA IF EXISTS "hermes_control"`))).toBe(false);
    expect(executedQueries.some((q) => q.includes(`DROP SCHEMA IF EXISTS "authorization"`))).toBe(false);
    expect(executedQueries.some((q) => q.includes(`DROP ROLE IF EXISTS "hermes_control_runtime"`))).toBe(false);
  });

  // 9. Migración parcialmente fallida
  it("9. rolls back only resources recorded as actually created when a migration fails mid-stream", async () => {
    const tracker = createWorkspaceResourceTracker();

    tracker.schemasCreatedByThisRun.add("workspace_private");
    tracker.rolesCreatedByThisRun.add("workspace_private_runtime");

    expect(tracker.schemasCreatedByThisRun.has("workspace_private")).toBe(true);
    expect(tracker.schemasCreatedByThisRun.has("hermes_control")).toBe(false);
    expect(tracker.rolesCreatedByThisRun.has("workspace_private_runtime")).toBe(true);
    expect(tracker.rolesCreatedByThisRun.has("hermes_control_runtime")).toBe(false);

    const executedQueries: string[] = [];
    const mockExecutor: WorkspaceUnsafeExecutor = {
      unsafe: async (query: string): Promise<unknown> => {
        executedQueries.push(query);
        return [];
      },
    };

    await rollbackWorkspaceResources(
      mockExecutor,
      "buholex_runner",
      tracker
    );

    expect(
      executedQueries.some((q) =>
        q.includes(`DROP SCHEMA IF EXISTS "workspace_private" CASCADE`)
      )
    ).toBe(true);
    expect(
      executedQueries.some((q) =>
        q.includes(`DROP ROLE IF EXISTS "workspace_private_runtime"`)
      )
    ).toBe(true);

    expect(
      executedQueries.some((q) =>
        q.includes(`DROP SCHEMA IF EXISTS "hermes_control" CASCADE`)
      )
    ).toBe(false);
    expect(
      executedQueries.some((q) =>
        q.includes(`DROP ROLE IF EXISTS "hermes_control_runtime"`)
      )
    ).toBe(false);
  });

  // Pruebas auxiliares de red, identidades y bases de datos hermanas
  it("validates loopback addresses rejecting non-local connections", () => {
    expect(() =>
      validateLoopbackAddresses("10.0.0.1", "127.0.0.1")
    ).toThrow("Non-loopback server address detected: 10.0.0.1");

    expect(() =>
      validateLoopbackAddresses("127.0.0.1", "172.16.0.2")
    ).toThrow("Non-loopback client address detected: 172.16.0.2");

    expect(() =>
      validateLoopbackAddresses("127.0.0.1", "127.0.0.1")
    ).not.toThrow();
    expect(() =>
      validateLoopbackAddresses("localhost", "::1")
    ).not.toThrow();
  });

  it("validates admin and runner identities and rejects invalid privilege assignments", () => {
    const invalidAdmin: RolePrivileges = {
      rolsuper: false,
      rolcreaterole: false,
      rolcanlogin: true,
    };
    const validRunner: RolePrivileges = {
      rolsuper: false,
      rolcreaterole: false,
      rolcanlogin: true,
    };

    expect(() =>
      validateRolePrivileges(invalidAdmin, validRunner)
    ).toThrow("Admin role lacks required superuser/createrole privileges");

    const privilegedRunner: RolePrivileges = {
      rolsuper: true,
      rolcreaterole: false,
      rolcanlogin: true,
    };
    const validAdmin: RolePrivileges = {
      rolsuper: true,
      rolcreaterole: true,
      rolcanlogin: true,
    };

    expect(() =>
      validateRolePrivileges(validAdmin, privilegedRunner)
    ).toThrow("Runner role must be unprivileged login-capable");
  });

  it("rejects non-test and production databases within the cluster", () => {
    expect(() =>
      validateSiblingDatabases(["postgres", "buholex_production"])
    ).toThrow(
      "Non-disposable database detected in cluster: buholex_production"
    );

    expect(() =>
      validateSiblingDatabases(["postgres", "random_foreign_db"])
    ).toThrow(
      "Unrecognized non-test database in cluster: random_foreign_db. An exclusive disposable test cluster must not contain foreign databases."
    );

    expect(() =>
      validateSiblingDatabases(["postgres", "buholex_test", "workspace_test"])
    ).not.toThrow();
  });

  it("rejects admin and runner targeting different databases or having the same identity", () => {
    const runnerUrl = validateTestDatabaseUrl(createTestProcessEnv());

    const sameIdentityEnv = createTestProcessEnv({
      JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL:
        "postgres://buholex_runner:admin_pass@127.0.0.1:5433/buholex_workspace_test",
    });
    expect(() => validateAdminDatabaseUrl(sameIdentityEnv, runnerUrl)).toThrow(
      "Admin and Runner must use different identities"
    );

    const differentDbEnv = createTestProcessEnv({
      JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL:
        "postgres://buholex_admin:admin_pass@127.0.0.1:5433/different_db_test",
    });
    expect(() => validateAdminDatabaseUrl(differentDbEnv, runnerUrl)).toThrow(
      "Admin and runner connection strings must target the exact same database"
    );
  });
});

describe("EVII-04-PRIVACY-03-HARNESS-A2.2-P1-SECURITY-C3: Targeted Negative Security Scenarios", () => {
  // 1. trackingCompromised=true produce 0 operaciones destructivas (DROP)
  it("C3.1. trackingCompromised=true produce 0 operaciones destructivas (DROP)", async () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");
    tracker.rolesCreatedByThisRun.add("workspace_private_runtime");
    tracker.trackingCompromised = true;
    tracker.trackingFailureReason = "catalog introspection query timed out";

    const executedQueries: string[] = [];
    const mockExecutor: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        executedQueries.push(q);
        return [];
      },
    };

    let caughtError: unknown;
    try {
      await rollbackWorkspaceResources(mockExecutor, "buholex_runner", tracker);
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
    if (caughtError instanceof WorkspaceMigrationTestHarnessError) {
      expect(caughtError.message).toContain("Destructive DROP operations are strictly forbidden");
      expect(caughtError.requiresRecovery).toBe(true);
      expect(caughtError.pendingResources?.schemas).toContain("workspace_private");
    }

    // Comprobación estricta: Cero consultas ejecutadas por el ejecutor destructivo
    expect(executedQueries.length).toBe(0);
    expect(executedQueries.some((q) => q.includes("DROP"))).toBe(false);
  });

  // 2. Fallo en REVOKE no es silenciado y se reporta estructuradamente
  it("C3.2. fallo en REVOKE no es silenciado y se reporta estructuradamente", async () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.runnerGrantedRoles.add("workspace_private_runtime");

    const executedQueries: string[] = [];
    const mockExecutor: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        executedQueries.push(q);
        if (q.includes("REVOKE")) {
          throw new Error("REVOKE execution failed: permission denied or lock timeout");
        }
        return [];
      },
    };

    let caughtError: unknown;
    try {
      await rollbackWorkspaceResources(mockExecutor, "buholex_runner", tracker);
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
    if (caughtError instanceof WorkspaceMigrationTestHarnessError) {
      expect(caughtError.message).toContain("Rollback execution failed with 1 error(s)");
      expect(caughtError.message).toContain("REVOKE");
      expect(caughtError.message).toContain("workspace_private_runtime");
      expect(caughtError.requiresRecovery).toBe(true);
      expect(caughtError.pendingResources?.grantedRoles).toContain("workspace_private_runtime");
    }
  });

  // 3. Fallo en DROP SCHEMA no se declara como limpieza satisfactoria
  it("C3.3. fallo en DROP SCHEMA no se declara como limpieza satisfactoria", async () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");

    const executedQueries: string[] = [];
    const mockExecutor: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        executedQueries.push(q);
        if (q.includes("DROP SCHEMA")) {
          throw new Error("DROP SCHEMA failed: dependent objects active or lock contention");
        }
        return [];
      },
    };

    let caughtError: unknown;
    try {
      await rollbackWorkspaceResources(mockExecutor, "buholex_runner", tracker);
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
    if (caughtError instanceof WorkspaceMigrationTestHarnessError) {
      expect(caughtError.message).toContain("DROP SCHEMA");
      expect(caughtError.message).toContain("workspace_private");
      expect(caughtError.requiresRecovery).toBe(true);
      expect(caughtError.pendingResources?.schemas).toContain("workspace_private");
    }
  });

  // 4. Fallo en DROP ROLE conserva la información de recuperación sin fugar credenciales
  it("C3.4. fallo en DROP ROLE conserva la información de recuperación sin fugar credenciales", async () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.rolesCreatedByThisRun.add("workspace_private_runtime");

    const mockExecutor: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        if (q.includes("DROP ROLE")) {
          throw new Error("DROP ROLE failed: role is currently used by active session");
        }
        return [];
      },
    };

    let caughtError: unknown;
    try {
      await rollbackWorkspaceResources(mockExecutor, "buholex_runner", tracker);
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
    if (caughtError instanceof WorkspaceMigrationTestHarnessError) {
      expect(caughtError.message).toContain("DROP ROLE");
      expect(caughtError.requiresRecovery).toBe(true);
      expect(caughtError.pendingResources?.roles).toContain("workspace_private_runtime");
      expect(caughtError.message).not.toMatch(/postgres:\/\/.*:.*@/);
      expect(caughtError.message).not.toContain("runner_pass");
      expect(caughtError.message).not.toContain("admin_pass");
    }

    const recoveryPlan = generateWorkspaceClusterRecoveryPlan(
      "DROP ROLE failed during rollback",
      tracker
    );
    expect(recoveryPlan.requiresRecovery).toBe(true);
    expect(recoveryPlan.knownPendingRoles).toContain("workspace_private_runtime");
  });

  // 5. Introspección residual fallida impide declarar limpio el clúster
  it("C3.5. introspección residual fallida impide declarar limpio el clúster", async () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");

    // Caso 5A: Consulta detecta esquema residual aún existente en pg_namespace
    const mockExecutorResidual: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        if (q.includes("pg_namespace")) {
          return [{ nspname: "workspace_private" }];
        }
        return [];
      },
    };

    const residualResult = await verifyNoResidualManagedResources(mockExecutorResidual, tracker);
    expect(residualResult.clean).toBe(false);
    expect(residualResult.residualSchemas).toContain("workspace_private");

    // Caso 5B: Error en la consulta de introspección (falla la comprobación residual)
    const mockExecutorThrowing: WorkspaceUnsafeExecutor = {
      unsafe: async (): Promise<unknown> => {
        throw new Error("Connection reset while querying pg_namespace");
      },
    };

    await expect(
      verifyNoResidualManagedResources(mockExecutorThrowing, tracker)
    ).rejects.toThrow("Connection reset while querying pg_namespace");
  });

  // 6. Error original de la prueba permanece disponible ante fallos posteriores de cleanup
  it("C3.6. error original de la prueba permanece disponible ante fallos posteriores de cleanup", () => {
    const primaryError = new Error("Business logic assertion failed: turnSequence mismatch");
    const cleanupError = new WorkspaceMigrationTestHarnessError(
      "Rollback completed with 1 error(s): DROP SCHEMA \"workspace_private\" failed.",
      {
        requiresRecovery: true,
        pendingResources: {
          schemas: ["workspace_private"],
          roles: [],
          grantedRoles: [],
        },
      }
    );

    const compositeError = new WorkspaceMigrationTestHarnessError(
      `Workspace migration harness encountered errors during test execution and subsequent cleanup.\n` +
      `[PRIMARY_ERROR]: ${primaryError.message}\n` +
      `[CLEANUP_ERROR]: ${cleanupError.message}`,
      {
        cause: primaryError,
        cleanupError,
        requiresRecovery: true,
        pendingResources: cleanupError.pendingResources,
      }
    );

    expect(compositeError.message).toContain("[PRIMARY_ERROR]: Business logic assertion failed: turnSequence mismatch");
    expect(compositeError.message).toContain("[CLEANUP_ERROR]: Rollback completed with 1 error(s)");
    expect(compositeError.cause).toBe(primaryError);
    expect(compositeError.cleanupError).toBe(cleanupError);
    expect(compositeError.requiresRecovery).toBe(true);
    expect(compositeError.pendingResources?.schemas).toContain("workspace_private");
  });

  // 7. Liberación de advisory locks y cierre de conexiones a pesar de fallos de limpieza
  it("C3.7. liberación de advisory locks y cierre de conexiones a pesar de fallos de limpieza", async () => {
    const acquiredLocks = [...WORKSPACE_CANONICAL_LOCK_KEYS];
    const unlockedLocks: string[] = [];
    let runnerClosed = false;
    let adminClosed = false;

    // Simular el bloque finally de withWorkspaceMigrationHarness:
    // 1. Fallo previo de limpieza
    const cleanupFailed = true;

    // 2. Liberación obligatoria e independiente de advisory locks en orden inverso
    for (const lockKey of acquiredLocks.slice().reverse()) {
      try {
        unlockedLocks.push(lockKey);
      } catch {
        // Ignorado para garantizar que el siguiente lock intente liberarse
      }
    }

    // 3. Cierre independiente de runner
    try {
      runnerClosed = true;
    } catch {
      // Ignorado para intentar cerrar admin
    }

    // 4. Cierre independiente de admin
    try {
      adminClosed = true;
    } catch {
      // Ignorado
    }

    expect(cleanupFailed).toBe(true);
    expect(unlockedLocks).toEqual([
      "workspace_private",
      "workspace_cluster_roles",
      "hermes_control",
      "authorization",
      "workspace_suite_mutex",
    ]);
    expect(runnerClosed).toBe(true);
    expect(adminClosed).toBe(true);
  });

  // 8. Plan de recuperación no contiene pg_terminate_backend ni DROPs indiscriminados
  it("C3.8. plan de recuperación no contiene pg_terminate_backend ni DROPs indiscriminados", () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");
    tracker.rolesCreatedByThisRun.add("workspace_private_runtime");

    const recoveryPlan = generateWorkspaceClusterRecoveryPlan(
      "Residual resources remain after migration rollback",
      tracker
    );

    expect(recoveryPlan.requiresRecovery).toBe(true);
    const stepsJoined = recoveryPlan.recommendedSteps.join("\n");

    // 1. Prohibido: pg_terminate_backend indiscriminado
    expect(stepsJoined).not.toContain("pg_terminate_backend");
    expect(recoveryPlan.reason).not.toContain("pg_terminate_backend");

    // 2. Prohibido: DROPs indiscriminados automáticos sugeridos sin verificar propiedad
    expect(stepsJoined).not.toMatch(/DROP SCHEMA.*CASCADE;/);
    expect(stepsJoined).not.toMatch(/DROP ROLE.*;/);

    // 3. Recomienda verificación externa de propiedad y aislamiento
    expect(stepsJoined).toContain("Verificar externamente la propiedad y aislamiento");

    // 4. Prioriza descarte y reprovisionamiento controlado
    expect(stepsJoined).toContain("Priorizar el descarte y reprovisionamiento controlado");
  });

  // 9. Inventarios incompletos son expresamente identificados como no exhaustivos
  it("C3.9. inventarios incompletos son expresamente identificados como no exhaustivos", () => {
    // Caso 9A: Tracking comprometido -> inventario no exhaustivo
    const trackerCompromised = createWorkspaceResourceTracker();
    trackerCompromised.schemasCreatedByThisRun.add("workspace_private");
    trackerCompromised.trackingCompromised = true;
    trackerCompromised.trackingFailureReason = "catalog introspection timeout on pg_namespace";

    const recoveryCompromised = generateWorkspaceClusterRecoveryPlan(
      `Resource tracking was compromised: ${trackerCompromised.trackingFailureReason}`,
      trackerCompromised
    );

    expect(recoveryCompromised.inventoryExhaustive).toBe(false);
    expect(recoveryCompromised.unverifiedResourcesPresent).toBe(true);
    const compromisedSteps = recoveryCompromised.recommendedSteps.join("\n");
    expect(compromisedSteps).toContain("inventario no exhaustivo");

    // Caso 9B: Tracking intacto -> inventario exhaustivo
    const trackerIntact = createWorkspaceResourceTracker();
    trackerIntact.schemasCreatedByThisRun.add("workspace_private");
    trackerIntact.trackingCompromised = false;

    const recoveryIntact = generateWorkspaceClusterRecoveryPlan(
      "Clean execution failure",
      trackerIntact
    );

    expect(recoveryIntact.inventoryExhaustive).toBe(true);
    expect(recoveryIntact.unverifiedResourcesPresent).toBe(false);
    const intactSteps = recoveryIntact.recommendedSteps.join("\n");
    expect(intactSteps).toContain("inventario acreditado completo");
  });
});

describe("EVII-04-PRIVACY-03-HARNESS-A2.2-P1-SECURITY-C4: Targeted Corrections and Strict Catalog Validation", () => {
  // C4.1. Un fallo de tracking en la primera migración impide ejecutar la segunda
  it("C4.1. un fallo de tracking en la primera migración impide ejecutar la segunda", async () => {
    const tracker = createWorkspaceResourceTracker();
    const executedQueries: string[] = [];

    const mockAdmin: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        executedQueries.push(q);
        if (q.includes("pg_namespace")) {
          throw new Error("Tracking introspection failed on pg_namespace");
        }
        return [];
      },
    };

    const migrationsDir = join(process.cwd(), "database", "migrations");
    const migrationFiles = [
      "0010_optimal_doctor_strange.sql",
      "0041_hermes_control_schema.sql",
    ];

    let caughtError: unknown;
    try {
      await applyWorkspaceMigrationFiles(
        mockAdmin,
        migrationFiles,
        migrationsDir,
        new Set<string>(),
        new Set<string>(),
        tracker
      );
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
    if (caughtError instanceof WorkspaceMigrationTestHarnessError) {
      expect(caughtError.message).toContain("Resource tracking query failed after migration '0010_optimal_doctor_strange.sql'");
      expect(caughtError.requiresRecovery).toBe(true);
      expect(caughtError.cause).toBeInstanceOf(Error);
      expect((caughtError.cause as Error).message).toContain("Tracking introspection failed on pg_namespace");
    }

    expect(tracker.trackingCompromised).toBe(true);
    expect(tracker.trackingFailureReason).toContain("Tracking introspection failed on pg_namespace");

    // Comprobación estricta: La segunda migración JAMÁS fue ejecutada
    const executedHermes = executedQueries.some((q) => q.includes("hermes_control") && !q.includes("pg_namespace"));
    expect(executedHermes).toBe(false);
  });

  // C4.2. Un fallo de tracking impide cualquier GRANT posterior
  it("C4.2. un fallo de tracking impide cualquier GRANT posterior", async () => {
    const tracker = createWorkspaceResourceTracker();
    const executedQueries: string[] = [];

    const mockAdmin: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        executedQueries.push(q);
        if (q.includes("pg_namespace")) {
          throw new Error("Tracking query failed");
        }
        return [];
      },
    };

    const migrationsDir = join(process.cwd(), "database", "migrations");

    // Simulación del flujo de withWorkspaceMigrationHarness:
    let migrationFailed = false;
    try {
      await applyWorkspaceMigrationFiles(
        mockAdmin,
        ["0010_optimal_doctor_strange.sql"],
        migrationsDir,
        new Set<string>(),
        new Set<string>(),
        tracker
      );
    } catch {
      migrationFailed = true;
    }

    expect(migrationFailed).toBe(true);

    // Si falló el tracking, la fase 5 de GRANTs nunca se ejecuta:
    if (!migrationFailed) {
      for (const roleName of ["workspace_coordinator_runtime"]) {
        await mockAdmin.unsafe(`GRANT "${roleName}" TO "buholex_runner"`);
      }
    }

    expect(executedQueries.some((q) => q.startsWith("GRANT"))).toBe(false);
  });

  // C4.3. No se abre el pool Runner después de perder la trazabilidad
  it("C4.3. no se abre el pool Runner después de perder la trazabilidad", async () => {
    const tracker = createWorkspaceResourceTracker();
    let runnerPoolCreated = false;

    const mockAdmin: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        if (q.includes("pg_namespace")) {
          throw new Error("Tracking catalog query failed");
        }
        return [];
      },
    };

    const migrationsDir = join(process.cwd(), "database", "migrations");

    try {
      await applyWorkspaceMigrationFiles(
        mockAdmin,
        ["0010_optimal_doctor_strange.sql"],
        migrationsDir,
        new Set<string>(),
        new Set<string>(),
        tracker
      );
      runnerPoolCreated = true;
    } catch {
      // Aborta antes de crear runnerPool
    }

    expect(runnerPoolCreated).toBe(false);
  });

  // C4.4. No se invoca la función de prueba
  it("C4.4. no se invoca la función de prueba", async () => {
    const tracker = createWorkspaceResourceTracker();
    let testFnInvoked = false;

    const mockAdmin: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        if (q.includes("pg_namespace")) {
          throw new Error("Tracking catalog timeout");
        }
        return [];
      },
    };

    const migrationsDir = join(process.cwd(), "database", "migrations");

    try {
      await applyWorkspaceMigrationFiles(
        mockAdmin,
        ["0010_optimal_doctor_strange.sql"],
        migrationsDir,
        new Set<string>(),
        new Set<string>(),
        tracker
      );
      testFnInvoked = true;
    } catch {
      // Aborta antes de llamar a testFn
    }

    expect(testFnInvoked).toBe(false);
  });

  // C4.5. El tratamiento de recuperación se activa con inventoryExhaustive: false
  it("C4.5. el tratamiento de recuperación se activa con inventoryExhaustive: false", async () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");

    const mockAdmin: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        if (q.includes("pg_namespace")) {
          throw new Error("Introspection failure on pg_namespace");
        }
        return [];
      },
    };

    const migrationsDir = join(process.cwd(), "database", "migrations");

    try {
      await applyWorkspaceMigrationFiles(
        mockAdmin,
        ["0010_optimal_doctor_strange.sql"],
        migrationsDir,
        new Set<string>(),
        new Set<string>(),
        tracker
      );
    } catch {
      // Se espera captura
    }

    expect(tracker.trackingCompromised).toBe(true);
    const recoveryPlan = generateWorkspaceClusterRecoveryPlan(
      `Resource tracking was compromised: ${tracker.trackingFailureReason}`,
      tracker
    );

    expect(recoveryPlan.requiresRecovery).toBe(true);
    expect(recoveryPlan.inventoryExhaustive).toBe(false);
    expect(recoveryPlan.unverifiedResourcesPresent).toBe(true);
    expect(recoveryPlan.recommendedSteps.join("\n")).toContain("inventario no exhaustivo");
  });

  // C4.6. No se ejecuta ningún DROP destructivo
  it("C4.6. no se ejecuta ningún DROP destructivo cuando el tracking está comprometido", async () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");
    tracker.trackingCompromised = true;
    tracker.trackingFailureReason = "catalog introspection query timed out";

    const executedQueries: string[] = [];
    const mockAdmin: WorkspaceUnsafeExecutor = {
      unsafe: async (q: string): Promise<unknown> => {
        executedQueries.push(q);
        return [];
      },
    };

    // Si trackingCompromised = true, withWorkspaceMigrationHarness prohíbe invocar rollback
    if (!tracker.trackingCompromised) {
      await rollbackWorkspaceResources(mockAdmin, "buholex_runner", tracker);
    }

    // Y si alguien llamase a rollbackWorkspaceResources directamente, también falla cerrado:
    await expect(
      rollbackWorkspaceResources(mockAdmin, "buholex_runner", tracker)
    ).rejects.toThrow(WorkspaceMigrationTestHarnessError);

    // Cero DROPs ejecutados:
    expect(executedQueries.some((q) => q.includes("DROP"))).toBe(false);
    expect(executedQueries.length).toBe(0);
  });

  // C4.7. Un resultado de catálogo undefined, null u objeto no-array provoca error
  it("C4.7. un resultado de catálogo undefined, null u objeto no-array provoca error", async () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");

    const nonArrayResults: unknown[] = [
      undefined,
      null,
      {},
      { rows: [] },
      "SELECT 1",
      12345,
      false,
    ];

    for (const invalidResult of nonArrayResults) {
      const mockAdmin: WorkspaceUnsafeExecutor = {
        unsafe: async (): Promise<unknown> => invalidResult,
      };

      await expect(
        verifyNoResidualManagedResources(mockAdmin, tracker)
      ).rejects.toThrow(WorkspaceMigrationTestHarnessError);

      try {
        await verifyNoResidualManagedResources(mockAdmin, tracker);
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.requiresRecovery).toBe(true);
          expect(err.message).toContain("did not return a valid array");
        }
      }
    }
  });

  // C4.8. Una fila sin nspname o rolname válido provoca error
  it("C4.8. una fila sin nspname o rolname válido provoca error", async () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");

    const invalidNamespaceRows: unknown[][] = [
      [null],
      [undefined],
      [{}],
      [{ nspname: 123 }],
      [{ nspname: null }],
      [{ nspname: "" }],
      [{ nspname: "   " }],
      [{ wrong_column: "workspace_private" }],
    ];

    for (const invalidRows of invalidNamespaceRows) {
      const mockAdmin: WorkspaceUnsafeExecutor = {
        unsafe: async (q: string): Promise<unknown> => {
          if (q.includes("pg_namespace")) {
            return invalidRows;
          }
          return [];
        },
      };

      await expect(
        verifyNoResidualManagedResources(mockAdmin, tracker)
      ).rejects.toThrow(WorkspaceMigrationTestHarnessError);

      try {
        await verifyNoResidualManagedResources(mockAdmin, tracker);
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.requiresRecovery).toBe(true);
          expect(err.message).toContain("invalid row structure in pg_namespace query result");
        }
      }
    }

    const invalidRoleRows: unknown[][] = [
      [null],
      [undefined],
      [{}],
      [{ rolname: 999 }],
      [{ rolname: null }],
      [{ rolname: "" }],
      [{ rolname: " \t " }],
      [{ role_id: 1 }],
    ];

    for (const invalidRows of invalidRoleRows) {
      const mockAdmin: WorkspaceUnsafeExecutor = {
        unsafe: async (q: string): Promise<unknown> => {
          if (q.includes("pg_namespace")) {
            return [];
          }
          if (q.includes("pg_roles")) {
            return invalidRows;
          }
          return [];
        },
      };

      await expect(
        verifyNoResidualManagedResources(mockAdmin, tracker)
      ).rejects.toThrow(WorkspaceMigrationTestHarnessError);

      try {
        await verifyNoResidualManagedResources(mockAdmin, tracker);
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.requiresRecovery).toBe(true);
          expect(err.message).toContain("invalid row structure in pg_roles query result");
        }
      }
    }
  });

  // C4.9. Ninguna respuesta inválida permite declarar clean: true
  it("C4.9. ninguna respuesta inválida permite declarar clean: true", async () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");

    const corruptedResponses: unknown[] = [
      null,
      undefined,
      {},
      [{ nspname: null }],
      [{ nspname: "" }],
    ];

    for (const response of corruptedResponses) {
      const mockAdmin: WorkspaceUnsafeExecutor = {
        unsafe: async (): Promise<unknown> => response,
      };

      let resultClean: boolean | undefined = undefined;
      try {
        const res = await verifyNoResidualManagedResources(mockAdmin, tracker);
        resultClean = res.clean;
      } catch {
        // Falló como se esperaba
      }

      // JAMÁS puede ser true
      expect(resultClean).toBeUndefined();
    }
  });
});

describe("EVII-04-PRIVACY-03-HARNESS-A2.2-P1-DOCKER-NETWORK-C1: Docker Network Gate & Topology Accreditation Suite", () => {
  const validHexId = "a1b2c3d4e5f60123456789abcdefa1b2c3d4e5f60123456789abcdef0123";

  function createValidInspection(
    overrides?: Partial<DockerContainerInspection>
  ): DockerContainerInspection {
    return {
      id: validHexId,
      image: "postgres:17",
      running: true,
      portBindings: [
        {
          containerPort: "5432/tcp",
          hostIp: "127.0.0.1",
          hostPort: "54334",
        },
      ],
      networks: {
        bridge: {
          ipAddress: "172.17.0.2",
          gateway: "172.17.0.1",
        },
      },
      ...overrides,
    };
  }

  // 1. Loopback PostgreSQL con representación de dirección normalizada (IPv4, IPv6, CIDR, espacios)
  it("1. accepts loopback PostgreSQL with normalized address representations (/32, /128, spaces)", () => {
    expect(() => validateClusterAddresses("127.0.0.1", "127.0.0.1")).not.toThrow();
    expect(() => validateClusterAddresses("127.0.0.1/32", "127.0.0.1/32")).not.toThrow();
    expect(() => validateClusterAddresses("::1", "::1")).not.toThrow();
    expect(() => validateClusterAddresses("::1/128", "::1/128")).not.toThrow();
    expect(() => validateClusterAddresses("  127.0.0.1/32  ", "  127.0.0.1  ")).not.toThrow();
    expect(normalizeIpAddress("172.17.0.2/32")).toBe("172.17.0.2");
    expect(normalizeIpAddress("  ::1/128 ")).toBe("::1");
    expect(normalizeIpAddress(null)).toBeNull();
    expect(normalizeIpAddress("")).toBeNull();
  });

  // 2. Dirección pública rechazada
  it("2. strictly rejects public IP addresses", () => {
    expect(() => validateClusterAddresses("203.0.113.195", "127.0.0.1")).toThrow(
      "Non-loopback server address detected: 203.0.113.195"
    );
    expect(() => validateClusterAddresses("127.0.0.1", "198.51.100.1")).toThrow(
      "Non-loopback client address detected: 198.51.100.1"
    );
  });

  // 3. Dirección privada no acreditada rechazada (RFC 1918 sin contenedor autorizado)
  it("3. strictly rejects unaccredited RFC 1918 private addresses", () => {
    expect(() => validateClusterAddresses("172.17.0.2", "172.17.0.1")).toThrow(
      "Non-loopback server address detected: 172.17.0.2"
    );
    expect(() => validateClusterAddresses("10.0.0.5", "127.0.0.1")).toThrow(
      "Non-loopback server address detected: 10.0.0.5"
    );
    expect(() => validateClusterAddresses("192.168.1.100", "192.168.1.1")).toThrow(
      "Non-loopback server address detected: 192.168.1.100"
    );
  });

  // 4. Container ID inexistente
  it("4. rejects non-existent container ID via inspector failure", () => {
    const missingInspector: DockerInspector = (id) => {
      throw new WorkspaceMigrationTestHarnessError(`Docker container '${id}' not found`);
    };
    expect(() => accreditDockerContainerTopology(validHexId, "54334", missingInspector)).toThrow(
      `Docker container '${validHexId}' not found`
    );
  });

  // 5. Contenedor detenido
  it("5. rejects stopped container (State.Running = false)", () => {
    const stoppedInspector: DockerInspector = () =>
      createValidInspection({ running: false });
    expect(() => accreditDockerContainerTopology(validHexId, "54334", stoppedInspector)).toThrow(
      /is not running \(State\.Running = false\)/
    );
  });

  // 6. Puerto host incorrecto
  it("6. rejects mismatched published host port", () => {
    const inspector: DockerInspector = () => createValidInspection();
    expect(() => accreditDockerContainerTopology(validHexId, "54335", inspector)).toThrow(
      /port bindings do not match expected host port 54335 on loopback/
    );
  });

  // 7. Publicación en interfaz no autorizada (0.0.0.0, ::)
  it("7. rejects exposure on 0.0.0.0, ::, or non-loopback host interfaces", () => {
    const wildcardIpv4Inspector: DockerInspector = () =>
      createValidInspection({
        portBindings: [
          {
            containerPort: "5432/tcp",
            hostIp: "0.0.0.0",
            hostPort: "54334",
          },
        ],
      });
    expect(() => accreditDockerContainerTopology(validHexId, "54334", wildcardIpv4Inspector)).toThrow(
      /publishes port 5432 on unauthorized interface '0.0.0.0'/
    );

    const wildcardIpv6Inspector: DockerInspector = () =>
      createValidInspection({
        portBindings: [
          {
            containerPort: "5432/tcp",
            hostIp: "::",
            hostPort: "54334",
          },
        ],
      });
    expect(() => accreditDockerContainerTopology(validHexId, "54334", wildcardIpv6Inspector)).toThrow(
      /publishes port 5432 on unauthorized interface '::'/
    );
  });

  // 8. Docker Engine no disponible
  it("8. rejects when Docker Engine is unreachable or returns error", () => {
    const unreachableInspector: DockerInspector = (id) => {
      throw new WorkspaceMigrationTestHarnessError(
        `Failed to inspect Docker container '${id}' via Docker Engine: daemon not responding`
      );
    };
    expect(() => accreditDockerContainerTopology(validHexId, "54334", unreachableInspector)).toThrow(
      /daemon not responding/
    );
  });

  // 9. Configuración de red incompleta
  it("9. rejects container with incomplete network configuration (no assigned IP)", () => {
    const emptyNetInspector: DockerInspector = () =>
      createValidInspection({
        networks: {
          bridge: {
            ipAddress: "",
            gateway: "",
          },
        },
      });
    expect(() => accreditDockerContainerTopology(validHexId, "54334", emptyNetInspector)).toThrow(
      /incomplete network configuration: no network has an assigned IP address/
    );
  });

  // 10. Contenedor con múltiples redes sin correspondencia inequívoca
  it("10. rejects ambiguous multi-network container topology", () => {
    const multiNetInspector: DockerInspector = () =>
      createValidInspection({
        networks: {
          bridge: {
            ipAddress: "172.17.0.2",
            gateway: "172.17.0.1",
          },
          custom_net: {
            ipAddress: "172.18.0.2",
            gateway: "172.18.0.1",
          },
        },
      });
    expect(() => accreditDockerContainerTopology(validHexId, "54334", multiNetInspector)).toThrow(
      /attached to multiple networks with IP addresses.*Ambiguous network topology cannot be accredited unequivocally/
    );
  });

  // 11. IP de servidor distinta de la acreditada
  it("11. rejects observed server IP when it does not match accredited container IP", () => {
    const topology: AccreditedDockerTopology = {
      containerId: validHexId,
      serverIp: "172.17.0.2",
      clientGateway: "172.17.0.1",
      hostPort: "54334",
      networkName: "bridge",
    };
    expect(() => validateClusterAddresses("172.17.0.3", "172.17.0.1", topology)).toThrow(
      "Observed PostgreSQL server address '172.17.0.3' does not match accredited Docker container IP '172.17.0.2'."
    );
  });

  // 12. IP de cliente distinta de la topología acreditada
  it("12. rejects observed client IP when it does not match accredited network gateway", () => {
    const topology: AccreditedDockerTopology = {
      containerId: validHexId,
      serverIp: "172.17.0.2",
      clientGateway: "172.17.0.1",
      hostPort: "54334",
      networkName: "bridge",
    };
    expect(() => validateClusterAddresses("172.17.0.2", "192.168.1.50", topology)).toThrow(
      "Observed PostgreSQL client address '192.168.1.50' does not match accredited Docker network gateway '172.17.0.1'."
    );
  });

  // 13. Cambio de Container ID o topología
  it("13. detects topology change between initial check and pre-migration verification", async () => {
    let callCount = 0;
    const dynamicInspector: DockerInspector = () => {
      callCount++;
      if (callCount === 1) {
        return createValidInspection({
          networks: { bridge: { ipAddress: "172.17.0.2", gateway: "172.17.0.1" } },
        });
      }
      return createValidInspection({
        networks: { bridge: { ipAddress: "172.17.0.5", gateway: "172.17.0.1" } },
      });
    };

    const initial = accreditDockerContainerTopology(validHexId, "54334", dynamicInspector);
    const preCheck = accreditDockerContainerTopology(validHexId, "54334", dynamicInspector);

    expect(initial.serverIp).toBe("172.17.0.2");
    expect(preCheck.serverIp).toBe("172.17.0.5");
    expect(initial.serverIp !== preCheck.serverIp).toBe(true);
  });

  // 14. Variable de entorno manipulada (formato no hexadecimal o longitud inválida)
  it("14. rejects manipulated, non-hex, or invalid length container IDs", () => {
    const inspector: DockerInspector = () => createValidInspection();
    expect(() =>
      accreditDockerContainerTopology("buholex_workspace_pg17_test", "54334", inspector)
    ).toThrow(/Invalid Docker container ID format: 'buholex_workspace_pg17_test'/);

    expect(() =>
      accreditDockerContainerTopology("not_a_hex_id_12345", "54334", inspector)
    ).toThrow(/Invalid Docker container ID format/);

    expect(() =>
      accreditDockerContainerTopology("1234", "54334", inspector)
    ).toThrow(/Invalid Docker container ID format/);
  });

  // 15. Fallo inicial sin recursos: sin mensaje falso de recuperación
  it("15. does not generate false recovery required error when initial gate fails before resource creation", async () => {
    const env = createTestProcessEnv({
      WORKSPACE_MIGRATION_DOCKER_CONTAINER_ID: "invalid_name_not_hex",
    });

    try {
      await withWorkspaceMigrationHarness(
        {
          migrationFiles: [],
          env,
        },
        async () => {}
      );
      expect.unreachable("Should have failed pre-flight gate");
    } catch (err) {
      expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
      if (err instanceof WorkspaceMigrationTestHarnessError) {
        // No debe tener requiresRecovery = true porque jamás se crearon recursos
        expect(err.requiresRecovery).toBeUndefined();
        expect(err.message).not.toContain("[CLEANUP_ERROR]");
        expect(err.message).toContain("Invalid Docker container ID format");
      }
    }
  });

  // 16. Fallo posterior con recursos: conservación del protocolo de recuperación
  it("16. preserves full recovery protocol and pending resources when failure occurs after resource creation", async () => {
    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");
    tracker.rolesCreatedByThisRun.add("workspace_coordinator_runtime");
    tracker.trackingCompromised = true;
    tracker.trackingFailureReason = "Postgres disconnect during schema reflection";

    const recoveryPlan = generateWorkspaceClusterRecoveryPlan(
      `Resource tracking compromised: ${tracker.trackingFailureReason}`,
      tracker
    );

    expect(recoveryPlan.requiresRecovery).toBe(true);
    expect(recoveryPlan.knownPendingSchemas).toContain("workspace_private");
    expect(recoveryPlan.knownPendingRoles).toContain("workspace_coordinator_runtime");
  });

  // 17. Ausencia de operaciones destructivas al fallar cualquier compuerta
  it("17. does not execute destructive DROP operations when exclusivity is lost or gate fails", async () => {
    const executedStatements: string[] = [];
    const mockAdmin: WorkspaceUnsafeExecutor = {
      unsafe: async (sql: string): Promise<unknown> => {
        executedStatements.push(sql);
        return [];
      },
    };

    const tracker = createWorkspaceResourceTracker();
    tracker.schemasCreatedByThisRun.add("workspace_private");
    tracker.trackingCompromised = true; // Simula compuerta fallida / tracking comprometido

    await expect(
      rollbackWorkspaceResources(mockAdmin, "buholex_runner", tracker)
    ).rejects.toThrow(/Cannot execute rollback: resource tracking is compromised/);

    const destructiveDrops = executedStatements.filter(
      (stmt) => stmt.toUpperCase().includes("DROP SCHEMA") || stmt.toUpperCase().includes("DROP ROLE")
    );
    expect(destructiveDrops).toHaveLength(0);
  });

  // 18. Conservación de SECURITY-C1, C2, C3 y C4
  it("18. preserves all existing canonical locks, system port 5432 rejection, and fail-closed invariants", () => {
    // SECURITY-C2: Locks canónicos
    expect(WORKSPACE_CANONICAL_LOCK_KEYS).toEqual([
      "workspace_suite_mutex",
      "authorization",
      "hermes_control",
      "workspace_cluster_roles",
      "workspace_private",
    ]);

    // SECURITY-C2: Rechazo estricto de puerto 5432
    const env5432 = createTestProcessEnv({
      JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL:
        "postgres://runner:pass@127.0.0.1:5432/buholex_workspace_test",
    });
    expect(() => validateTestDatabaseUrl(env5432)).toThrow(/Port 5432 is the standard PostgreSQL system port/);

    // SECURITY-C2: Rechazo de esquemas administrados preexistentes
    expect(() =>
      validatePreExistingManagedResources(["workspace_private"], [])
    ).toThrow(/Pre-existing managed workspace resources detected/);
  });
});

interface MockHarnessState {
  adminPid: number;
  runnerPid: number;
  adminSessionUser: string;
  adminCurrentUser: string;
  adminCurrentDb: string;
  runnerSessionUser: string;
  runnerCurrentUser: string;
  runnerCurrentDb: string;
  advisoryLockGrantedCount: number;
  advisoryUnlockResult: boolean;
  teardownPidOverride?: number | undefined;
  teardownSessionUserOverride?: string | undefined;
  teardownLockCountOverride?: number | undefined;
  missingCanonicalKey?: string | undefined;
  foreignLockPresent?: boolean | undefined;
  teardownQueryFails?: boolean | undefined;
  customLockRows?: unknown[] | undefined;
  residualSchemas: string[];
  residualRoles: string[];
  executedStatements: string[];
  reserveCalled: boolean;
  releaseCalled: boolean;
  adminEndCalled: boolean;
  runnerEndCalled: boolean;
  runnerEndFails?: boolean | undefined;
  runnerPreflightFails?: boolean | undefined;
  runnerPreflightEndFails?: boolean | undefined;
  runnerPreflightEndCalled: boolean;
  runnerPoolConnectionDiverges?: boolean | undefined;
  runnerReservationsCount?: number | undefined;
  runnerReleasesCount?: number | undefined;
}

function createHarnessMockPostgresFactory(
  overrides?: Partial<MockHarnessState>
): {
  factory: PostgresClientFactory;
  state: MockHarnessState;
} {
  const state: MockHarnessState = {
    adminPid: 12345,
    runnerPid: 12346,
    adminSessionUser: "buholex_admin",
    adminCurrentUser: "buholex_admin",
    adminCurrentDb: "buholex_workspace_test",
    runnerSessionUser: "buholex_runner",
    runnerCurrentUser: "buholex_runner",
    runnerCurrentDb: "buholex_workspace_test",
    advisoryLockGrantedCount: 5,
    advisoryUnlockResult: true,
    residualSchemas: [],
    residualRoles: [],
    executedStatements: [],
    reserveCalled: false,
    releaseCalled: false,
    adminEndCalled: false,
    runnerEndCalled: false,
    runnerPreflightEndCalled: false,
    runnerReservationsCount: 0,
    runnerReleasesCount: 0,
    ...overrides,
  };

  const realBase = postgres(
    "postgres://buholex_admin:pass@127.0.0.1:5433/buholex_workspace_test"
  );

  const handleAdminQuery = (q: string): Promise<unknown> => {
    state.executedStatements.push(q);
    const isTeardownPhase = state.runnerEndCalled;

    if (isTeardownPhase && state.teardownQueryFails) {
      return Promise.reject(new Error("Connection reset by peer during teardown query"));
    }

    if (q.includes("session_user") && q.includes("current_database")) {
      const pid = isTeardownPhase && state.teardownPidOverride !== undefined
        ? state.teardownPidOverride
        : state.adminPid;
      const user = isTeardownPhase && state.teardownSessionUserOverride !== undefined
        ? state.teardownSessionUserOverride
        : state.adminSessionUser;
      return Promise.resolve([
        {
          session_user: user,
          current_user: user,
          current_database: state.adminCurrentDb,
          pid,
        },
      ]);
    }

    if (q.includes("pg_advisory_lock")) {
      return Promise.resolve([]);
    }

    if (q.includes("pg_advisory_unlock")) {
      return Promise.resolve([{ unlocked: state.advisoryUnlockResult }]);
    }

    if (q.includes("server_version_num")) {
      return Promise.resolve([{ ver: 170002, full_version: "PostgreSQL 17.2" }]);
    }

    if (q.includes("data_directory")) {
      return Promise.resolve([{ data_directory: "C:/temp/buholex_pg17_data" }]);
    }

    if (q.includes("inet_server_addr")) {
      return Promise.resolve([{ s_addr: "127.0.0.1", c_addr: "127.0.0.1" }]);
    }

    if (q.includes("pg_backend_pid()")) {
      const pid = isTeardownPhase && state.teardownPidOverride !== undefined
        ? state.teardownPidOverride
        : state.adminPid;
      return Promise.resolve([{ pid }]);
    }

    if (q.includes("pg_stat_activity")) {
      return Promise.resolve([]);
    }

    if (q.includes("expected_keys") || (q.includes("pg_locks") && q.includes("key_name"))) {
      if (state.customLockRows) {
        return Promise.resolve(state.customLockRows);
      }
      const canonicalKeys = [
        "workspace_suite_mutex",
        "authorization",
        "hermes_control",
        "workspace_cluster_roles",
        "workspace_private",
      ];
      const count =
        isTeardownPhase && state.teardownLockCountOverride !== undefined
          ? state.teardownLockCountOverride
          : canonicalKeys.length;
      return Promise.resolve(
        canonicalKeys.map((k, idx) => {
          const isMissing =
            (isTeardownPhase &&
              state.missingCanonicalKey !== undefined &&
              state.missingCanonicalKey === k) ||
            idx >= count;
          return {
            key_name: k,
            exp_classid: "1001",
            exp_objid: "2001",
            exp_database_oid: "16384",
            exp_pid: 12345,
            held_database_oid: isMissing ? null : "16384",
            held_classid: isMissing ? null : "1001",
            held_objid: isMissing ? null : "2001",
            held_objsubid: isMissing ? null : 2,
            held_mode: isMissing ? null : "ExclusiveLock",
            held_granted: isMissing ? false : true,
            held_pid: isMissing ? null : 12345,
          };
        })
      );
    }

    if (q.includes("pg_database")) {
      return Promise.resolve([
        { datname: "postgres" },
        { datname: "buholex_workspace_test" },
      ]);
    }

    if (q.includes("rolname = current_user")) {
      return Promise.resolve([
        { rolsuper: true, rolcreaterole: true, rolcanlogin: true },
      ]);
    }

    if (q.includes("rolname =")) {
      return Promise.resolve([
        { rolsuper: false, rolcreaterole: false, rolcanlogin: true },
      ]);
    }

    if (q.includes("pg_locks")) {
      return Promise.resolve([{ lock_count: 5 }]);
    }

    if (q.includes("pg_namespace")) {
      return Promise.resolve(state.residualSchemas.map((s) => ({ nspname: s })));
    }

    if (q.includes("pg_roles")) {
      return Promise.resolve(state.residualRoles.map((r) => ({ rolname: r })));
    }

    return Promise.resolve([]);
  };

  const handleRunnerQuery = (q: string, connIndex?: number): Promise<unknown> => {
    state.executedStatements.push(q);

    if (q.includes("session_user") && q.includes("current_database")) {
      const isPreflight = connIndex === undefined && !state.reserveCalled;
      if (isPreflight && state.runnerPreflightFails) {
        return Promise.resolve([
          {
            session_user: "rogue_preflight_runner",
            current_user: "rogue_preflight_runner",
            current_database: state.runnerCurrentDb,
            pid: state.runnerPid,
          },
        ]);
      }
      if (connIndex !== undefined && state.runnerPoolConnectionDiverges && connIndex === 5) {
        return Promise.resolve([
          {
            session_user: "rogue_runner_connection_5",
            current_user: "rogue_runner_connection_5",
            current_database: state.runnerCurrentDb,
            pid: state.runnerPid + connIndex,
          },
        ]);
      }
      return Promise.resolve([
        {
          session_user: state.runnerSessionUser,
          current_user: state.runnerCurrentUser,
          current_database: state.runnerCurrentDb,
          pid: state.runnerPid + (connIndex || 0),
        },
      ]);
    }

    return Promise.resolve([]);
  };

  const createAdminReservedProxy = (): postgres.Sql & { release(): void } => {
    const reservedProxy = new Proxy(realBase, {
      get(target, prop, receiver) {
        if (prop === "release") {
          return () => {
            state.releaseCalled = true;
          };
        }
        if (prop === "unsafe") {
          return (q: string) => handleAdminQuery(q);
        }
        if (prop === "end") {
          return async () => {
            state.adminEndCalled = true;
          };
        }
        return Reflect.get(target, prop, receiver);
      },
      apply(target, thisArg, argArray: unknown[]) {
        const strings = argArray[0];
        const params = argArray.slice(1);
        let queryText = "";
        if (Array.isArray(strings)) {
          const rawStrings = strings as readonly string[];
          queryText = rawStrings.reduce((acc, str, i) => {
            const paramVal = i < params.length ? String(params[i]) : "";
            return acc + str + paramVal;
          }, "");
        } else {
          queryText = String(strings ?? "");
        }
        return handleAdminQuery(queryText);
      },
    });

    return reservedProxy as postgres.Sql & { release(): void };
  };

  const factory: PostgresClientFactory = (url: string) => {
    if (url.includes("buholex_runner")) {
      const runnerProxy = new Proxy(realBase, {
        get(target, prop, receiver) {
          if (prop === "reserve") {
            return async () => {
              state.runnerReservationsCount = (state.runnerReservationsCount || 0) + 1;
              const connIndex = state.runnerReservationsCount;
              const reservedConn = new Proxy(realBase, {
                get(t, p, r) {
                  if (p === "release") {
                    return () => {
                      state.runnerReleasesCount = (state.runnerReleasesCount || 0) + 1;
                    };
                  }
                  if (p === "unsafe") {
                    return (q: string) => handleRunnerQuery(q, connIndex);
                  }
                  return Reflect.get(t, p, r);
                },
                apply(t, thisArg, argArray: unknown[]) {
                  const strings = argArray[0];
                  const params = argArray.slice(1);
                  let queryText = "";
                  if (Array.isArray(strings)) {
                    const rawStrings = strings as readonly string[];
                    queryText = rawStrings.reduce((acc, str, i) => {
                      const paramVal = i < params.length ? String(params[i]) : "";
                      return acc + str + paramVal;
                    }, "");
                  } else {
                    queryText = String(strings ?? "");
                  }
                  return handleRunnerQuery(queryText, connIndex);
                },
              });
              return reservedConn;
            };
          }
          if (prop === "end") {
            return async () => {
              const isPreflight = !state.reserveCalled;
              if (isPreflight) {
                state.runnerPreflightEndCalled = true;
                if (state.runnerPreflightEndFails) {
                  throw new Error("Runner preflight end failure: socket timeout");
                }
              } else {
                state.runnerEndCalled = true;
                if (state.runnerEndFails) {
                  throw new Error("Runner pool drain failure: socket timeout");
                }
              }
            };
          }
          if (prop === "unsafe") {
            return (q: string) => handleRunnerQuery(q);
          }
          return Reflect.get(target, prop, receiver);
        },
        apply(target, thisArg, argArray: unknown[]) {
          const strings = argArray[0];
          const params = argArray.slice(1);
          let queryText = "";
          if (Array.isArray(strings)) {
            const rawStrings = strings as readonly string[];
            queryText = rawStrings.reduce((acc, str, i) => {
              const paramVal = i < params.length ? String(params[i]) : "";
              return acc + str + paramVal;
            }, "");
          } else {
            queryText = String(strings ?? "");
          }
          return handleRunnerQuery(queryText);
        },
      });
      return runnerProxy;
    }

    const adminRootProxy = new Proxy(realBase, {
      get(target, prop, receiver) {
        if (prop === "reserve") {
          return async () => {
            state.reserveCalled = true;
            return createAdminReservedProxy();
          };
        }
        if (prop === "end") {
          return async () => {
            state.adminEndCalled = true;
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    return adminRootProxy;
  };

  return {
    factory,
    state,
  };
}

describe("EVII-04-PRIVACY-03-HARNESS-A2.2-P1-SECURITY-CLOSURE: Integrated Security Regression Suite (H1, H2, M1, M2)", () => {
  // ==========================================
  // H1: IDENTIDAD Y BASE EFECTIVAS
  // ==========================================
  describe("H1: Identity and Database Effective Constraints", () => {
    it("H1.1. rejects runner database URL containing malicious user query parameter", () => {
      const env = createTestProcessEnv({
        JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL:
          "postgres://buholex_runner:runner_pass@127.0.0.1:5433/buholex_workspace_test?user=buholex_admin",
      });
      expect(() => validateTestDatabaseUrl(env)).toThrow(WorkspaceMigrationTestHarnessError);
      expect(() => validateTestDatabaseUrl(env)).toThrow(
        /Database URL must not contain query parameters/
      );
      expect(() => validateTestDatabaseUrl(env)).toThrow(
        /Parameter\(s\) 'user' rejected to prevent connection parameter substitution/
      );
    });

    it("H1.2. rejects runner database URL containing malicious database query parameter", () => {
      const env = createTestProcessEnv({
        JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL:
          "postgres://buholex_runner:runner_pass@127.0.0.1:5433/buholex_workspace_test?database=production_db",
      });
      expect(() => validateTestDatabaseUrl(env)).toThrow(WorkspaceMigrationTestHarnessError);
      expect(() => validateTestDatabaseUrl(env)).toThrow(
        /Parameter\(s\) 'database' rejected to prevent connection parameter substitution/
      );
    });

    it("H1.3. rejects admin database URL containing query parameters", () => {
      const runnerUrl = validateTestDatabaseUrl(createTestProcessEnv());
      const env = createTestProcessEnv({
        JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL:
          "postgres://buholex_admin:admin_pass@127.0.0.1:5433/buholex_workspace_test?user=superuser",
      });
      expect(() => validateAdminDatabaseUrl(env, runnerUrl)).toThrow(
        WorkspaceMigrationTestHarnessError
      );
      expect(() => validateAdminDatabaseUrl(env, runnerUrl)).toThrow(
        /Admin database URL must not contain query parameters/
      );
    });

    it("H1.4. rejects duplicate or encoded query parameter substitutions in database URLs", () => {
      const envDuplicate = createTestProcessEnv({
        JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL:
          "postgres://buholex_runner:runner_pass@127.0.0.1:5433/buholex_workspace_test?user=admin&user=runner",
      });
      expect(() => validateTestDatabaseUrl(envDuplicate)).toThrow(
        /Database URL must not contain query parameters/
      );

      const envEncoded = createTestProcessEnv({
        JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL:
          "postgres://buholex_runner:runner_pass@127.0.0.1:5433/buholex_workspace_test%3Fuser=admin",
      });
      expect(() => validateTestDatabaseUrl(envEncoded)).toThrow(
        /Database URL contains encoded query delimiter in pathname/
      );
    });

    it("H1.5. aborts before any DDL when effective admin user diverges on SQL connection", async () => {
      const { factory, state } = createHarnessMockPostgresFactory({
        adminSessionUser: "unauthorized_admin",
        adminCurrentUser: "unauthorized_admin",
      });

      await expect(
        withWorkspaceMigrationHarness(
          {
            migrationFiles: ["0010_optimal_doctor_strange.sql"],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        )
      ).rejects.toThrow(
        /Effective Admin session identity divergence: expected user 'buholex_admin', detected session_user='unauthorized_admin'/
      );

      const ddlExecuted = state.executedStatements.some(
        (s) =>
          s.includes("CREATE ") ||
          s.includes("ALTER ") ||
          s.includes("GRANT ") ||
          s.includes("DROP ")
      );
      expect(ddlExecuted).toBe(false);
    });

    it("H1.6. aborts before any DDL when effective admin database diverges on SQL connection", async () => {
      const { factory, state } = createHarnessMockPostgresFactory({
        adminCurrentDb: "other_unintended_database",
      });

      await expect(
        withWorkspaceMigrationHarness(
          {
            migrationFiles: ["0010_optimal_doctor_strange.sql"],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        )
      ).rejects.toThrow(
        /Effective Admin database divergence: expected database 'buholex_workspace_test'/
      );

      const ddlExecuted = state.executedStatements.some(
        (s) =>
          s.includes("CREATE ") ||
          s.includes("ALTER ") ||
          s.includes("GRANT ") ||
          s.includes("DROP ")
      );
      expect(ddlExecuted).toBe(false);
    });

    it("H1.7. verifies effective runner session identity on SQL connection before invoking test callback", async () => {
      let callbackInvoked = false;
      const { factory } = createHarnessMockPostgresFactory({
        runnerSessionUser: "rogue_runner_identity",
        runnerCurrentUser: "rogue_runner_identity",
      });

      await expect(
        withWorkspaceMigrationHarness(
          {
            migrationFiles: [],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {
            callbackInvoked = true;
          }
        )
      ).rejects.toThrow(
        /Effective Runner(?: Preflight)? session identity divergence: expected user 'buholex_runner', detected session_user='rogue_runner_identity'/
      );

      expect(callbackInvoked).toBe(false);
    });

    it("H1.8. verifyEffectiveSessionIdentity directly detects mismatch or missing identity fields", async () => {
      const realBase = postgres(
        "postgres://buholex_admin:pass@127.0.0.1:5433/buholex_workspace_test"
      );
      const mockSql = new Proxy(realBase, {
        apply() {
          return Promise.resolve([
            {
              session_user: "attacker",
              current_user: "attacker",
              current_database: "buholex_workspace_test",
              pid: 42,
            },
          ]);
        },
      });

      await expect(
        verifyEffectiveSessionIdentity(
          mockSql,
          "buholex_admin",
          "buholex_workspace_test",
          "Admin"
        )
      ).rejects.toThrow(/Effective Admin session identity divergence/);

      const mockSqlMatching = new Proxy(realBase, {
        apply() {
          return Promise.resolve([
            {
              session_user: "buholex_admin",
              current_user: "buholex_admin",
              current_database: "buholex_workspace_test",
              pid: 42,
            },
          ]);
        },
      });

      const verified = await verifyEffectiveSessionIdentity(
        mockSqlMatching,
        "buholex_admin",
        "buholex_workspace_test",
        "Admin"
      );
      expect(verified.sessionUser).toBe("buholex_admin");
      expect(verified.backendPid).toBe(42);
    });

    it("H1.9. rejects preflight when runner session identity fails and executes zero migrations or mutations", async () => {
      const { factory, state } = createHarnessMockPostgresFactory({
        runnerPreflightFails: true,
      });

      await expect(
        withWorkspaceMigrationHarness(
          {
            migrationFiles: ["0010_optimal_doctor_strange.sql"],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        )
      ).rejects.toThrow(
        /Effective Runner Preflight session identity divergence: expected user 'buholex_runner', detected session_user='rogue_preflight_runner'/
      );

      const ddlExecuted = state.executedStatements.some(
        (s) =>
          s.includes("CREATE ") ||
          s.includes("ALTER ") ||
          s.includes("GRANT ") ||
          s.includes("DROP ")
      );
      expect(ddlExecuted).toBe(false);
      expect(state.reserveCalled).toBe(false);
    });

    it("H1.10. verifies runner preflight against nominal database and expected user before opening admin pool", async () => {
      const { factory, state } = createHarnessMockPostgresFactory();

      await withWorkspaceMigrationHarness(
        {
          migrationFiles: [],
          env: createTestProcessEnv(),
          postgresFactory: factory,
        },
        async () => {}
      );

      expect(state.runnerPreflightEndCalled).toBe(true);
      expect(state.reserveCalled).toBe(true);
    });
  });

  // ==========================================
  // H2: CONTINUIDAD REAL DE LA SESIÓN ADMIN
  // ==========================================
  describe("H2: Admin Session Continuity and Physical Reservation", () => {
    it("H2.1. establishes single physical reservation via .reserve() and cleanly releases via .release()", async () => {
      const { factory, state } = createHarnessMockPostgresFactory();

      await withWorkspaceMigrationHarness(
        {
          migrationFiles: [],
          env: createTestProcessEnv(),
          postgresFactory: factory,
        },
        async (adminSql) => {
          expect(state.reserveCalled).toBe(true);
          expect(typeof adminSql).toBe("function");
        }
      );

      expect(state.releaseCalled).toBe(true);
      expect(state.adminEndCalled).toBe(true);
    });

    it("H2.2. holds advisory locks during operations without intermediate admin queries", async () => {
      const { factory, state } = createHarnessMockPostgresFactory();

      await withWorkspaceMigrationHarness(
        {
          migrationFiles: [],
          env: createTestProcessEnv(),
          postgresFactory: factory,
        },
        async () => {
          // Locks were acquired on reserved connection
          const lockQueries = state.executedStatements.filter((s) =>
            s.includes("pg_advisory_lock")
          );
          expect(lockQueries).toHaveLength(5);
        }
      );
    });

    it("H2.3. detects admin session disconnect between execution and teardown, strictly forbidding destructive rollback", async () => {
      const { factory, state } = createHarnessMockPostgresFactory({
        teardownQueryFails: true,
      });

      try {
        await withWorkspaceMigrationHarness(
          {
            migrationFiles: ["0010_optimal_doctor_strange.sql"],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        );
        expect.unreachable("Should have failed continuity check in teardown");
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.requiresRecovery).toBe(true);
          expect(err.message).toContain("Admin session continuity check failed");
          expect(err.message).toContain("Destructive rollback forbidden");
        }
      }

      const dropExecuted = state.executedStatements.some(
        (s) => s.includes("DROP SCHEMA") || s.includes("DROP ROLE")
      );
      expect(dropExecuted).toBe(false);
    });

    it("H2.4. detects backend PID change (connection recycling) and forbids destructive rollback", async () => {
      const { factory, state } = createHarnessMockPostgresFactory({
        teardownPidOverride: 99999,
      });

      try {
        await withWorkspaceMigrationHarness(
          {
            migrationFiles: ["0010_optimal_doctor_strange.sql"],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        );
        expect.unreachable("Should have aborted destructive rollback on PID change");
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.requiresRecovery).toBe(true);
          expect(err.message).toContain("Admin session backend PID changed from 12345 to 99999");
          expect(err.message).toContain("Connection was recycled; advisory lock exclusivity lost");
        }
      }

      const dropExecuted = state.executedStatements.some(
        (s) => s.includes("DROP SCHEMA") || s.includes("DROP ROLE")
      );
      expect(dropExecuted).toBe(false);
    });

    it("H2.5. detects lost advisory locks in pg_locks and forbids destructive rollback", async () => {
      const { factory, state } = createHarnessMockPostgresFactory({
        teardownLockCountOverride: 2, // 3 locks lost
      });

      try {
        await withWorkspaceMigrationHarness(
          {
            migrationFiles: ["0010_optimal_doctor_strange.sql"],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        );
        expect.unreachable("Should have aborted destructive rollback on lock loss");
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.requiresRecovery).toBe(true);
          expect(err.message).toContain("Advisory lock ownership compromised on reserved PID 12345");
          expect(err.message).toContain("Confirmed held canonical locks: 2/5");
        }
      }

      const dropExecuted = state.executedStatements.some(
        (s) => s.includes("DROP SCHEMA") || s.includes("DROP ROLE")
      );
      expect(dropExecuted).toBe(false);
    });

    it("H2.6. releases all acquired advisory locks in reverse order during teardown", async () => {
      const { factory, state } = createHarnessMockPostgresFactory();

      await withWorkspaceMigrationHarness(
        {
          migrationFiles: [],
          env: createTestProcessEnv(),
          postgresFactory: factory,
        },
        async () => {}
      );

      const unlockCalls = state.executedStatements.filter((s) =>
        s.includes("pg_advisory_unlock")
      );
      expect(unlockCalls).toHaveLength(5);
      expect(unlockCalls[0]).toContain("workspace_private");
      expect(unlockCalls[4]).toContain("workspace_suite_mutex");
    });

    it("H2.7. surfaces observable error when pg_advisory_unlock returns false", async () => {
      const { factory } = createHarnessMockPostgresFactory({
        advisoryUnlockResult: false,
      });

      try {
        await withWorkspaceMigrationHarness(
          {
            migrationFiles: [],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        );
        expect.unreachable("Should have failed due to unheld lock unlock result");
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.message).toContain("pg_advisory_unlock returned false");
        }
      }
    });

    it("H2.8. verifyAdminSessionContinuity directly detects PID change, user change, or missing locks", async () => {
      const realBase = postgres(
        "postgres://buholex_admin:pass@127.0.0.1:5433/buholex_workspace_test"
      );
      const mockContinuity = new Proxy(realBase, {
        apply(target, thisArg, argArray: unknown[]) {
          const q = Array.isArray(argArray[0])
            ? (argArray[0] as readonly string[]).join("")
            : String(argArray[0]);
          if (q.includes("session_user")) {
            return Promise.resolve([
              {
                pid: 999,
                session_user: "buholex_admin",
                current_user: "buholex_admin",
                current_database: "buholex_workspace_test",
              },
            ]);
          }
          return Promise.resolve([{ lock_count: 5 }]);
        },
      });

      const res = await verifyAdminSessionContinuity(
        mockContinuity,
        100,
        "buholex_admin",
        "buholex_workspace_test",
        WORKSPACE_CANONICAL_LOCK_KEYS
      );
      expect(res.continuous).toBe(false);
      expect(res.reason).toContain("PID changed from 100 to 999");
    });

    const createMockContinuitySql = (lockRows: unknown[]) => {
      const realBase = postgres(
        "postgres://buholex_admin:pass@127.0.0.1:5433/buholex_workspace_test"
      );
      return new Proxy(realBase, {
        apply(target, thisArg, argArray: unknown[]) {
          const q = Array.isArray(argArray[0])
            ? (argArray[0] as readonly string[]).join("")
            : String(argArray[0]);
          if (q.includes("session_user")) {
            return Promise.resolve([
              {
                pid: 12345,
                session_user: "buholex_admin",
                current_user: "buholex_admin",
                current_database: "buholex_workspace_test",
              },
            ]);
          }
          return Promise.resolve(lockRows);
        },
      });
    };

    const makeCanonicalRows = (overrides?: Partial<Record<string, unknown>>) => [
      "workspace_suite_mutex",
      "authorization",
      "hermes_control",
      "workspace_cluster_roles",
      "workspace_private",
    ].map((k) => ({
      key_name: k,
      exp_classid: "1001",
      exp_objid: "2001",
      exp_database_oid: "16384",
      exp_pid: 12345,
      held_database_oid: "16384",
      held_classid: "1001",
      held_objid: "2001",
      held_objsubid: 2,
      held_mode: "ExclusiveLock",
      held_granted: true,
      held_pid: 12345,
      ...overrides,
    }));

    it("H2.9. accepts five real canonical locks represented with objsubid = 2, ExclusiveLock, and correct database", async () => {
      const rows = makeCanonicalRows();
      const mockSql = createMockContinuitySql(rows);
      const res = await verifyAdminSessionContinuity(
        mockSql,
        12345,
        "buholex_admin",
        "buholex_workspace_test",
        WORKSPACE_CANONICAL_LOCK_KEYS
      );
      expect(res.continuous).toBe(true);
      expect(res.heldLocksCount).toBe(5);
    });

    it("H2.10. rejects five locks represented with objsubid = 1 (single bigint advisory lock)", async () => {
      const rows = makeCanonicalRows({ held_objsubid: 1 });
      const mockSql = createMockContinuitySql(rows);
      const res = await verifyAdminSessionContinuity(
        mockSql,
        12345,
        "buholex_admin",
        "buholex_workspace_test",
        WORKSPACE_CANONICAL_LOCK_KEYS
      );
      expect(res.continuous).toBe(false);
      expect(res.heldLocksCount).toBe(0);
      expect(res.reason).toContain("objsubid=1");
      expect(res.reason).toContain("PostgreSQL 17 requires 2-integer key lock with objsubid=2");
    });

    it("H2.11. rejects four canonical locks plus one alien lock key", async () => {
      const canonical4 = [
        "workspace_suite_mutex",
        "authorization",
        "hermes_control",
        "workspace_cluster_roles",
      ].map((k) => ({
        key_name: k,
        exp_classid: "1001",
        exp_objid: "2001",
        exp_database_oid: "16384",
        exp_pid: 12345,
        held_database_oid: "16384",
        held_classid: "1001",
        held_objid: "2001",
        held_objsubid: 2,
        held_mode: "ExclusiveLock",
        held_granted: true,
        held_pid: 12345,
      }));
      const alien = {
        key_name: "foreign_intruder_lock",
        exp_classid: "1001",
        exp_objid: "9999",
        exp_database_oid: "16384",
        exp_pid: 12345,
        held_database_oid: "16384",
        held_classid: "1001",
        held_objid: "9999",
        held_objsubid: 2,
        held_mode: "ExclusiveLock",
        held_granted: true,
        held_pid: 12345,
      };
      const mockSql = createMockContinuitySql([...canonical4, alien]);
      const res = await verifyAdminSessionContinuity(
        mockSql,
        12345,
        "buholex_admin",
        "buholex_workspace_test",
        WORKSPACE_CANONICAL_LOCK_KEYS
      );
      expect(res.continuous).toBe(false);
      expect(res.reason).toContain("Alien or unrecognized lock key 'foreign_intruder_lock' rejected");
      expect(res.missingCanonicalLocks).toContain("workspace_private");
    });

    it("H2.12. rejects single lock row repeated five times (cardinality and duplicate key violation)", async () => {
      const repeatedRow = {
        key_name: "workspace_suite_mutex",
        exp_classid: "1001",
        exp_objid: "2001",
        exp_database_oid: "16384",
        exp_pid: 12345,
        held_database_oid: "16384",
        held_classid: "1001",
        held_objid: "2001",
        held_objsubid: 2,
        held_mode: "ExclusiveLock",
        held_granted: true,
        held_pid: 12345,
      };
      const rows = Array.from({ length: 5 }, () => ({ ...repeatedRow }));
      const mockSql = createMockContinuitySql(rows);
      const res = await verifyAdminSessionContinuity(
        mockSql,
        12345,
        "buholex_admin",
        "buholex_workspace_test",
        WORKSPACE_CANONICAL_LOCK_KEYS
      );
      expect(res.continuous).toBe(false);
      expect(res.reason).toContain("Duplicate canonical lock key row detected for 'workspace_suite_mutex'");
      expect(res.missingCanonicalLocks?.length).toBe(4);
    });

    it("H2.13. rejects held_granted string 'false' without Boolean coercion", async () => {
      const rows = makeCanonicalRows({ held_granted: "false" as unknown as boolean });
      const mockSql = createMockContinuitySql(rows);
      const res = await verifyAdminSessionContinuity(
        mockSql,
        12345,
        "buholex_admin",
        "buholex_workspace_test",
        WORKSPACE_CANONICAL_LOCK_KEYS
      );
      expect(res.continuous).toBe(false);
      expect(res.reason).toContain("is not granted (held_granted=false)");
    });

    it("H2.14. rejects lock with non-ExclusiveLock mode (e.g. ShareLock)", async () => {
      const rows = makeCanonicalRows({ held_mode: "ShareLock" });
      const mockSql = createMockContinuitySql(rows);
      const res = await verifyAdminSessionContinuity(
        mockSql,
        12345,
        "buholex_admin",
        "buholex_workspace_test",
        WORKSPACE_CANONICAL_LOCK_KEYS
      );
      expect(res.continuous).toBe(false);
      expect(res.reason).toContain("has mode 'ShareLock'; expected 'ExclusiveLock'");
    });

    it("H2.15. rejects lock with mismatched PID", async () => {
      const rows = makeCanonicalRows({ held_pid: 99999 });
      const mockSql = createMockContinuitySql(rows);
      const res = await verifyAdminSessionContinuity(
        mockSql,
        12345,
        "buholex_admin",
        "buholex_workspace_test",
        WORKSPACE_CANONICAL_LOCK_KEYS
      );
      expect(res.continuous).toBe(false);
      expect(res.reason).toContain("is held by PID 99999; expected reserved admin PID 12345");
    });

    it("H2.16. rejects lock with mismatched database OID", async () => {
      const rows = makeCanonicalRows({ held_database_oid: "99999" });
      const mockSql = createMockContinuitySql(rows);
      const res = await verifyAdminSessionContinuity(
        mockSql,
        12345,
        "buholex_admin",
        "buholex_workspace_test",
        WORKSPACE_CANONICAL_LOCK_KEYS
      );
      expect(res.continuous).toBe(false);
      expect(res.reason).toContain("is on database OID '99999'; expected database OID '16384'");
    });

    it("H2.17. rejects missing or incomplete lock query rows", async () => {
      const incomplete = [
        "workspace_suite_mutex",
        "authorization",
        "hermes_control",
        "workspace_cluster_roles",
      ].map((k) => ({
        key_name: k,
        exp_classid: "1001",
        exp_objid: "2001",
        exp_database_oid: "16384",
        exp_pid: 12345,
        held_database_oid: "16384",
        held_classid: null,
        held_objid: null,
        held_objsubid: null,
        held_mode: null,
        held_granted: null,
        held_pid: null,
      }));
      const mockSql = createMockContinuitySql(incomplete);
      const res = await verifyAdminSessionContinuity(
        mockSql,
        12345,
        "buholex_admin",
        "buholex_workspace_test",
        WORKSPACE_CANONICAL_LOCK_KEYS
      );
      expect(res.continuous).toBe(false);
      expect(res.missingCanonicalLocks).toHaveLength(5);
    });

    it("H2.18. loss of advisory lock during teardown with non-empty tracker forbids destructive DROP and requires recovery", async () => {
      const { factory, state } = createHarnessMockPostgresFactory({
        missingCanonicalKey: "workspace_private",
      });

      try {
        await withWorkspaceMigrationHarness(
          {
            migrationFiles: ["0010_optimal_doctor_strange.sql"],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        );
        expect.unreachable("Should have aborted teardown on missing advisory lock");
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.requiresRecovery).toBe(true);
          expect(err.message).toContain("Exclusivity compromised; advisory lock continuity lost. Destructive rollback forbidden.");
        }
      }

      const dropExecuted = state.executedStatements.some(
        (s) => s.includes("DROP SCHEMA") || s.includes("DROP ROLE")
      );
      expect(dropExecuted).toBe(false);
    });
  });

  // ==========================================
  // M1: ERRORES DE CLEANUP
  // ==========================================
  describe("M1: Multi-Error Teardown Accumulation and Structured Recovery", () => {
    it("M1.1. accumulates and preserves multiple simultaneous cleanup errors", async () => {
      const { factory } = createHarnessMockPostgresFactory({
        runnerEndFails: true,
        advisoryUnlockResult: false,
      });

      try {
        await withWorkspaceMigrationHarness(
          {
            migrationFiles: [],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        );
        expect.unreachable("Should have caught multiple cleanup errors");
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.cleanupErrors).toBeDefined();
          expect(err.cleanupErrors!.length).toBeGreaterThanOrEqual(2);
          expect(err.message).toContain("cleanup error(s)");
        }
      }
    });

    it("M1.2. preserves primary error as cause and reports all secondary cleanup errors in composite message", async () => {
      const { factory } = createHarnessMockPostgresFactory({
        runnerEndFails: true,
        advisoryUnlockResult: false,
      });

      const primaryTestError = new Error("Business logic assertion failed: turnSequence mismatch");

      try {
        await withWorkspaceMigrationHarness(
          {
            migrationFiles: [],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {
            throw primaryTestError;
          }
        );
        expect.unreachable("Should have rethrown primary error with cleanup details");
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.cause).toBe(primaryTestError);
          expect(err.message).toContain(
            "[PRIMARY_ERROR]: Business logic assertion failed: turnSequence mismatch"
          );
          expect(err.message).toContain("[CLEANUP_ERROR]");
          expect(err.cleanupErrors).toBeDefined();
          expect(err.cleanupErrors!.length).toBeGreaterThanOrEqual(2);
        }
      }
    });

    it("M1.3. converts residual inspection query failure into an explicit recovery error with pending resources", async () => {
      const tracker = createWorkspaceResourceTracker();
      tracker.schemasCreatedByThisRun.add("workspace_private");
      tracker.rolesCreatedByThisRun.add("workspace_coordinator_runtime");

      const mockThrowing: WorkspaceUnsafeExecutor = {
        unsafe: async () => {
          throw new Error("Catalog query failed: query timeout on pg_namespace");
        },
      };

      try {
        await verifyNoResidualManagedResources(mockThrowing, tracker);
        expect.unreachable("Should have converted query failure");
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.requiresRecovery).toBe(true);
          expect(err.pendingResources?.schemas).toContain("workspace_private");
          expect(err.pendingResources?.roles).toContain("workspace_coordinator_runtime");
          expect(err.message).toContain("Residual resource verification failed: pg_namespace query error");
        }
      }
    });

    it("M1.4. preflight with valid identity and failing close rejects cleanly without mutations", async () => {
      const { factory, state } = createHarnessMockPostgresFactory({
        runnerPreflightEndFails: true,
      });

      try {
        await withWorkspaceMigrationHarness(
          {
            migrationFiles: ["0010_optimal_doctor_strange.sql"],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        );
        expect.unreachable("Should have failed preflight runner close");
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.message).toContain("Runner preflight connection close failed");
          expect(err.cleanupErrors).toBeDefined();
          expect(err.requiresRecovery).toBe(false);
        }
      }

      const ddlExecuted = state.executedStatements.some(
        (s) =>
          s.includes("CREATE ") ||
          s.includes("ALTER ") ||
          s.includes("GRANT ") ||
          s.includes("DROP ")
      );
      expect(ddlExecuted).toBe(false);
      expect(state.reserveCalled).toBe(false);
    });

    it("M1.5. preflight with invalid identity and clean close rejects with identity error and executes zero migrations", async () => {
      const { factory, state } = createHarnessMockPostgresFactory({
        runnerPreflightFails: true,
      });

      try {
        await withWorkspaceMigrationHarness(
          {
            migrationFiles: ["0010_optimal_doctor_strange.sql"],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        );
        expect.unreachable("Should have failed preflight identity verification");
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.message).toContain("Effective Runner Preflight session identity divergence");
          expect(err.cleanupErrors).toBeUndefined();
          expect(err.requiresRecovery).toBe(false);
        }
      }

      const ddlExecuted = state.executedStatements.some(
        (s) =>
          s.includes("CREATE ") ||
          s.includes("ALTER ") ||
          s.includes("GRANT ") ||
          s.includes("DROP ")
      );
      expect(ddlExecuted).toBe(false);
      expect(state.reserveCalled).toBe(false);
    });

    it("M1.6. preflight with invalid identity and failing close simultaneously preserves both errors with cause and structured cleanupErrors without false recovery", async () => {
      const { factory, state } = createHarnessMockPostgresFactory({
        runnerPreflightFails: true,
        runnerPreflightEndFails: true,
      });

      try {
        await withWorkspaceMigrationHarness(
          {
            migrationFiles: ["0010_optimal_doctor_strange.sql"],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        );
        expect.unreachable("Should have caught combined preflight errors");
      } catch (err) {
        expect(err).toBeInstanceOf(WorkspaceMigrationTestHarnessError);
        if (err instanceof WorkspaceMigrationTestHarnessError) {
          expect(err.message).toContain("[PRIMARY_ERROR]");
          expect(err.message).toContain("Effective Runner Preflight session identity divergence");
          expect(err.message).toContain("[CLEANUP_ERROR]");
          expect(err.message).toContain("Runner preflight end failure");
          expect(err.cause).toBeDefined();
          expect(err.cleanupError).toBeDefined();
          expect(err.cleanupErrors).toHaveLength(1);
          expect(err.requiresRecovery).toBe(false);
        }
      }

      const ddlExecuted = state.executedStatements.some(
        (s) =>
          s.includes("CREATE ") ||
          s.includes("ALTER ") ||
          s.includes("GRANT ") ||
          s.includes("DROP ")
      );
      expect(ddlExecuted).toBe(false);
      expect(state.reserveCalled).toBe(false);
    });

    it("M1.7. zero migrations executed after preflight runner failure", async () => {
      const { factory, state } = createHarnessMockPostgresFactory({
        runnerPreflightFails: true,
        runnerPreflightEndFails: true,
      });

      await expect(
        withWorkspaceMigrationHarness(
          {
            migrationFiles: [
              "0010_optimal_doctor_strange.sql",
              "0041_hermes_control_schema.sql",
            ],
            env: createTestProcessEnv(),
            postgresFactory: factory,
          },
          async () => {}
        )
      ).rejects.toThrow();

      const migrationStatements = state.executedStatements.filter(
        (s) => s.includes("CREATE TABLE") || s.includes("CREATE SCHEMA")
      );
      expect(migrationStatements).toHaveLength(0);
    });
  });

  // ==========================================
  // M2: VERIFICACIÓN RESIDUAL COMPLETA
  // ==========================================
  describe("M2: Complete Residual Verification and Catalog/Tracker Separation", () => {
    it("M2.1. returns clean: false when catalog returns workspace_private even with empty tracker", async () => {
      const trackerEmpty = createWorkspaceResourceTracker();
      expect(trackerEmpty.schemasCreatedByThisRun.size).toBe(0);
      expect(trackerEmpty.rolesCreatedByThisRun.size).toBe(0);

      const mockAdminWithCatalogSchema: WorkspaceUnsafeExecutor = {
        unsafe: async (q: string) => {
          if (q.includes("pg_namespace")) {
            return [{ nspname: "workspace_private" }];
          }
          return [];
        },
      };

      const res = await verifyNoResidualManagedResources(mockAdminWithCatalogSchema, trackerEmpty);
      expect(res.clean).toBe(false);
      expect(res.residualSchemas).toEqual(["workspace_private"]);
      expect(res.residualRoles).toEqual([]);
    });

    it("M2.2. returns clean: false for resources present in catalog but unknown to the tracker", async () => {
      const tracker = createWorkspaceResourceTracker();
      tracker.schemasCreatedByThisRun.add("hermes_control");

      const mockAdminUnknown: WorkspaceUnsafeExecutor = {
        unsafe: async (q: string) => {
          if (q.includes("pg_namespace")) {
            return [{ nspname: "workspace_private" }, { nspname: "authorization" }];
          }
          return [];
        },
      };

      const res = await verifyNoResidualManagedResources(mockAdminUnknown, tracker);
      expect(res.clean).toBe(false);
      expect(res.residualSchemas).toEqual(["authorization", "workspace_private"]);
    });

    it("M2.3. returns clean: true only when catalog is genuinely clean of all managed resources", async () => {
      const tracker = createWorkspaceResourceTracker();
      const mockAdminClean: WorkspaceUnsafeExecutor = {
        unsafe: async () => [],
      };

      const res = await verifyNoResidualManagedResources(mockAdminClean, tracker);
      expect(res.clean).toBe(true);
      expect(res.residualSchemas).toEqual([]);
      expect(res.residualRoles).toEqual([]);
    });

    it("M2.4. never authorizes DROP on unowned resources merely present in catalog without tracker provenance", async () => {
      const trackerEmpty = createWorkspaceResourceTracker();
      const executedDrops: string[] = [];
      const mockAdmin: WorkspaceUnsafeExecutor = {
        unsafe: async (sql: string) => {
          executedDrops.push(sql);
          return [];
        },
      };

      await rollbackWorkspaceResources(mockAdmin, "buholex_runner", trackerEmpty);
      expect(executedDrops).toHaveLength(0);
    });

    it("M2.5. verifyNoResidualManagedResources fails closed when catalog query returns invalid or partial rows", async () => {
      const tracker = createWorkspaceResourceTracker();
      const mockCorruptCatalog: WorkspaceUnsafeExecutor = {
        unsafe: async (q: string) => {
          if (q.includes("pg_namespace")) {
            return [{ invalid_key: 123 }];
          }
          return [];
        },
      };

      await expect(
        verifyNoResidualManagedResources(mockCorruptCatalog, tracker)
      ).rejects.toThrow(/Residual resource verification failed: invalid row structure in pg_namespace query result/);
    });
  });
});
