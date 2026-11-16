/**
 * DISPOSABLE POSTGRESQL 17 LAB: COMPREHENSIVE OFFLINE VERIFICATION SUITE
 *
 * TASK: EVII-04-COGNITIVE-02-C3-C1
 *
 * Covers required validation areas A through L:
 * A. Rechazo de destinos remotos (host validation, loopback restriction).
 * B. Rechazo de puertos no autorizados (strict 5433 enforcement).
 * C. Rechazo de bases no desechables (strict buholex_evidence_disposable_test).
 * D. Sanitización de entorno (fail-closed environment allowlist, no remote daemons).
 * E. No exposición de secretos (clean credential generation, no passwords in args/labels).
 * F. Validación de identidad del contenedor (strict 64-hex ID, prefix, sha256 image digest).
 * G. Validación de volúmenes (ephemeral volume naming, no extra mounts).
 * H. Protección ante teardown ajeno (foreign container/volume rejection).
 * I. Rechazo de ACL inseguras (NTFS inheritance, unauthorized groups detection).
 * J. Preparación coherente de roles y conexiones (NOINHERIT, SET LOCAL ROLE, revokes).
 * K. Fallos de bootstrap simulado (statement failure handling, fail-closed state transition).
 * L. Limpieza simulada ante errores (error-recovery teardown planning, orphan detection).
 *
 * ZERO UNSAFE TYPE CASTS. ZERO ESLINT SUPPRESSIONS.
 * RUNS 100% IN-MEMORY WITHOUT REAL DOCKER OR POSTGRESQL CONNECTIONS.
 */

import { describe, it, expect, vi } from "vitest";
import {
  validateEvidenceTestDatabaseDestination,
  generateTestCredentials,
  sanitizeChildProcessEnvironment,
  planDockerRun,
  planDockerTeardown,
  validateDockerContainerInspection,
  EVIDENCE_TEST_ALLOWED_HOST,
  EVIDENCE_TEST_ALLOWED_PORT,
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_RUNNER_USER,
  EVIDENCE_TEST_ADMIN_USER,
  EVIDENCE_TEST_DOCKER_IMAGE,
  EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX,
  EVIDENCE_TEST_DOCKER_VOLUME_PREFIX,
  EVIDENCE_TEST_DOCKER_LABEL_RUN_ID,
  EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB,
  type DockerContainerInspection,
} from "./helpers/jurisprudence-evidence-test-harness";
import {
  DisposableDockerController,
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  type ControllerDependencies,
  type DockerContextInfo,
  type DockerMetadataReader,
  type DockerVolumeInspection,
  type PortAvailabilityProbe,
  type WindowsAclValidator,
  type WindowsAclInspectionResult,
} from "./helpers/jurisprudence-evidence-docker-controller";
import {
  buildSchemaBootstrapSql,
  getCanonicalBootstrapSteps,
  CANONICAL_BOOTSTRAP_STEP_COUNT,
  SYNTHETIC_EVIDENCE_FIXTURES,
} from "./fixtures/jurisprudence-evidence-test-schema";
import {
  splitBootstrapSqlStatements,
  executeSimulatedBootstrap,
  auditOrphanResources,
  type SimulatedBootstrapExecutor,
} from "./helpers/jurisprudence-evidence-bootstrap-runner";

// ---------------------------------------------------------------------------
// Test Constants & Typed Mocks
// ---------------------------------------------------------------------------

const MOCK_RUN_ID = "run_evidence_lab_c3c1_001";
const MOCK_VALID_CONTAINER_ID = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
const MOCK_VALID_IMAGE_SHA = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const MOCK_SECRET_DIR = "C:/tmp/buholex_evidence_secrets";
const MOCK_SECRET_FILE = `${MOCK_SECRET_DIR}/pg_admin_password.txt`;

const VALID_RUNNER_URL = `postgres://${EVIDENCE_TEST_RUNNER_USER}:mock_pw@${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;
const VALID_ADMIN_URL = `postgres://${EVIDENCE_TEST_ADMIN_USER}:mock_admin_pw@${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;

function createMockDependencies(overrides?: Partial<ControllerDependencies>): ControllerDependencies {
  const defaultContext: DockerContextInfo = {
    name: EXPECTED_DOCKER_CONTEXT,
    endpoint: EXPECTED_DOCKER_ENDPOINT,
    isCurrent: true,
    serverVersion: "27.0.0",
  };

  const defaultDocker: DockerMetadataReader = {
    getCurrentContext: vi.fn(async () => defaultContext),
    inspectImage: vi.fn(async (tagOrId) => {
      if (tagOrId === EVIDENCE_TEST_DOCKER_IMAGE || tagOrId === MOCK_VALID_IMAGE_SHA) {
        return { id: MOCK_VALID_IMAGE_SHA, repoTags: [EVIDENCE_TEST_DOCKER_IMAGE] };
      }
      return undefined;
    }),
    findContainerByName: vi.fn(async () => undefined),
    findVolumeByName: vi.fn(async () => undefined),
    inspectContainerById: vi.fn(async () => undefined),
  };

  const defaultPortProbe: PortAvailabilityProbe = {
    isPortAvailable: vi.fn(async () => true),
  };

  const defaultAclResult: WindowsAclInspectionResult = {
    path: MOCK_SECRET_DIR,
    exists: true,
    isDirectory: true,
    isSymbolicLink: false,
    isReparsePoint: false,
    isInheritanceDisabled: true,
    ownerSid: "S-1-5-21-3623811015-3361044348-30300820-1013",
    ownerName: "test-user",
    explicitAccessEntries: [{ identity: "test-user", mask: "FullControl", type: "Allow" }],
    unauthorizedGroupAccessDetected: false,
    dockerServiceAccountAccessible: true,
    compliant: true,
  };

  const defaultFileAclResult: WindowsAclInspectionResult = {
    path: `${MOCK_SECRET_DIR}/pg_admin_password.txt`,
    exists: true,
    isDirectory: false,
    isSymbolicLink: false,
    isReparsePoint: false,
    isInheritanceDisabled: true,
    ownerSid: "S-1-5-21-3623811015-3361044348-30300820-1013",
    ownerName: "test-user",
    explicitAccessEntries: [{ identity: "test-user", mask: "FullControl", type: "Allow" }],
    unauthorizedGroupAccessDetected: false,
    dockerServiceAccountAccessible: true,
    compliant: true,
  };

  const defaultAclValidator: WindowsAclValidator = {
    inspectDirectoryAcl: vi.fn(async () => defaultAclResult),
    inspectFileAcl: vi.fn(async () => defaultFileAclResult),
  };

  return {
    docker: overrides?.docker ?? defaultDocker,
    portProbe: overrides?.portProbe ?? defaultPortProbe,
    aclValidator: overrides?.aclValidator ?? defaultAclValidator,
    diagnostics: overrides?.diagnostics,
  };
}

function createSampleInspection(runId: string, containerId: string = MOCK_VALID_CONTAINER_ID): DockerContainerInspection {
  const containerName = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${runId}`;
  const volumeName = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`;

  return {
    id: containerId,
    name: `/${containerName}`,
    image: EVIDENCE_TEST_DOCKER_IMAGE,
    imageId: MOCK_VALID_IMAGE_SHA,
    running: true,
    labels: {
      [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: runId,
      [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
      [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
    },
    portBindings: [
      {
        hostIp: EVIDENCE_TEST_ALLOWED_HOST,
        hostPort: EVIDENCE_TEST_ALLOWED_PORT,
        containerPort: "5432/tcp",
      },
    ],
    mounts: [
      {
        type: "volume",
        name: volumeName,
        destination: "/var/lib/postgresql/data",
        rw: true,
      },
      {
        type: "bind",
        source: MOCK_SECRET_FILE,
        destination: "/run/secrets/pg_admin_password",
        rw: false,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Unit Suite: Cases A through L
// ---------------------------------------------------------------------------

describe("EVII-04-COGNITIVE-02-C3-C1: Evidence Bridge Disposable Lab Offline Verification", () => {
  // Case A: Rechazo de destinos remotos
  it("Case A: Rechazo de destinos remotos - strictly rejects non-127.0.0.1 hosts, localhost, and cloud endpoints", () => {
    // Valid destination passes
    expect(() => validateEvidenceTestDatabaseDestination(VALID_RUNNER_URL)).not.toThrow();

    // Host rejection
    expect(() =>
      validateEvidenceTestDatabaseDestination(
        `postgres://${EVIDENCE_TEST_RUNNER_USER}:mock@192.168.1.50:5433/${EVIDENCE_TEST_ALLOWED_DATABASE}`
      )
    ).toThrow("HOST_FORBIDDEN");

    expect(() =>
      validateEvidenceTestDatabaseDestination(
        `postgres://${EVIDENCE_TEST_RUNNER_USER}:mock@db.buholex.internal:5433/${EVIDENCE_TEST_ALLOWED_DATABASE}`
      )
    ).toThrow("HOST_FORBIDDEN");

    // Localhost rejected in favor of exact IPv4 loopback 127.0.0.1
    expect(() =>
      validateEvidenceTestDatabaseDestination(
        `postgres://${EVIDENCE_TEST_RUNNER_USER}:mock@localhost:5433/${EVIDENCE_TEST_ALLOWED_DATABASE}`
      )
    ).toThrow("HOST_LOCALHOST_FORBIDDEN");
  });

  // Case B: Rechazo de puertos no autorizados
  it("Case B: Rechazo de puertos no autorizados - rejects any port other than dedicated test port 5433", () => {
    expect(() =>
      validateEvidenceTestDatabaseDestination(
        `postgres://${EVIDENCE_TEST_RUNNER_USER}:mock@${EVIDENCE_TEST_ALLOWED_HOST}:5432/${EVIDENCE_TEST_ALLOWED_DATABASE}`
      )
    ).toThrow("PORT_FORBIDDEN");

    expect(() =>
      validateEvidenceTestDatabaseDestination(
        `postgres://${EVIDENCE_TEST_RUNNER_USER}:mock@${EVIDENCE_TEST_ALLOWED_HOST}:6543/${EVIDENCE_TEST_ALLOWED_DATABASE}`
      )
    ).toThrow("PORT_FORBIDDEN");
  });

  // Case C: Rechazo de bases no desechables
  it("Case C: Rechazo de bases no desechables - rejects production, staging, and default postgres databases", () => {
    expect(() =>
      validateEvidenceTestDatabaseDestination(
        `postgres://${EVIDENCE_TEST_RUNNER_USER}:mock@${EVIDENCE_TEST_ALLOWED_HOST}:5433/buholex_production`
      )
    ).toThrow("DATABASE_NAME_FORBIDDEN");

    expect(() =>
      validateEvidenceTestDatabaseDestination(
        `postgres://${EVIDENCE_TEST_RUNNER_USER}:mock@${EVIDENCE_TEST_ALLOWED_HOST}:5433/buholex_staging`
      )
    ).toThrow("DATABASE_NAME_FORBIDDEN");

    expect(() =>
      validateEvidenceTestDatabaseDestination(
        `postgres://${EVIDENCE_TEST_RUNNER_USER}:mock@${EVIDENCE_TEST_ALLOWED_HOST}:5433/postgres`
      )
    ).toThrow("DATABASE_NAME_FORBIDDEN");
  });

  // Case D: Sanitización de entorno
  it("Case D: Sanitización de entorno - strips foreign credentials and rejects remote Docker daemon redirection", () => {
    // Child environment preserves safe system keys
    const cleanEnv = sanitizeChildProcessEnvironment();
    expect(cleanEnv.NODE_ENV).toBe("test");

    // Rejection of remote DOCKER_HOST / DOCKER_CONTEXT
    expect(() =>
      sanitizeChildProcessEnvironment({ DOCKER_HOST: "tcp://remote-docker:2375" })
    ).toThrow("ENV_REDIRECTION_DOCKER");

    expect(() =>
      sanitizeChildProcessEnvironment({ DOCKER_CONTEXT: "remote-swarm" })
    ).toThrow("ENV_REDIRECTION_DOCKER");

    // Rejection of arbitrary DATABASE_* variables
    expect(() =>
      sanitizeChildProcessEnvironment({ DATABASE_URL: "postgres://evil" })
    ).toThrow("ENV_CONTAMINATION_DATABASE");
  });

  // Case E: No exposición de secretos
  it("Case E: No exposición de secretos - passwords reside only in memory/file, never in CLI args or Docker labels", () => {
    const creds = generateTestCredentials();
    expect(creds.adminPassword.length).toBeGreaterThanOrEqual(32);
    expect(creds.readPassword.length).toBeGreaterThanOrEqual(32);
    expect(creds.adminPassword).not.toBe(creds.readPassword);

    const plan = planDockerRun({
      runId: MOCK_RUN_ID,
      passwordFilePath: MOCK_SECRET_FILE,
    });

    // 1. Password is NOT passed in args
    expect(plan.args.some((arg) => arg.includes("POSTGRES_PASSWORD="))).toBe(false);
    expect(plan.args.includes("POSTGRES_PASSWORD_FILE=/run/secrets/pg_admin_password")).toBe(true);

    // 2. Secret is mounted read-only
    const secretMountArg = plan.args.find((a) => a.includes("/run/secrets/pg_admin_password:ro"));
    expect(secretMountArg).toBeDefined();

    // 3. Password is NOT in labels
    const labelArgs = plan.args.filter((_, i) => plan.args[i - 1] === "--label");
    for (const label of labelArgs) {
      expect(label).not.toContain(creds.adminPassword);
      expect(label).not.toContain(creds.readPassword);
    }
  });

  // Case F: Validación de identidad del contenedor
  it("Case F: Validación de identidad del contenedor - validates strict 64-hex ID, prefix, and sha256 image digest", () => {
    const validInspection = createSampleInspection(MOCK_RUN_ID);
    const validResult = validateDockerContainerInspection(validInspection, {
      expectedRunId: MOCK_RUN_ID,
      expectedContainerId: MOCK_VALID_CONTAINER_ID,
      expectedImageId: MOCK_VALID_IMAGE_SHA,
      expectedSecretSourcePath: MOCK_SECRET_FILE,
      validationMode: "connection",
    });
    expect(validResult.valid).toBe(true);

    // Mismatched container ID fails closed
    const invalidInspection: DockerContainerInspection = {
      ...validInspection,
      id: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    };
    const invalidResult = validateDockerContainerInspection(invalidInspection, {
      expectedRunId: MOCK_RUN_ID,
      expectedContainerId: MOCK_VALID_CONTAINER_ID,
      expectedImageId: MOCK_VALID_IMAGE_SHA,
      expectedSecretSourcePath: MOCK_SECRET_FILE,
      validationMode: "connection",
    });
    expect(invalidResult.valid).toBe(false);
    if (!invalidResult.valid) {
      expect(invalidResult.diagnosticCode).toBe("CONTAINER_ID_MISMATCH");
    }
  });

  // Case G: Validación de volúmenes
  it("Case G: Validación de volúmenes - validates dedicated volume prefix and rejects unexpected mounts", () => {
    const baseInspection = createSampleInspection(MOCK_RUN_ID);

    // Extra mount injection fails closed
    const tamperedInspection: DockerContainerInspection = {
      ...baseInspection,
      mounts: [
        ...baseInspection.mounts,
        {
          type: "bind",
          source: "C:/sensitive_host_path",
          destination: "/mnt/host",
          rw: true,
        },
      ],
    };

    const result = validateDockerContainerInspection(tamperedInspection, {
      expectedRunId: MOCK_RUN_ID,
      expectedContainerId: MOCK_VALID_CONTAINER_ID,
      expectedImageId: MOCK_VALID_IMAGE_SHA,
      expectedSecretSourcePath: MOCK_SECRET_FILE,
      validationMode: "connection",
    });

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.diagnosticCode).toBe("MOUNTS_COUNT_INVALID");
    }
  });

  // Case H: Protección estricta y validación de identidad del volumen en teardown
  it("Case H: Protección ante teardown ajeno y validación de identidad de volumen - verifies volume teardown gates", async () => {
    const deps = createMockDependencies();
    const controller = new DisposableDockerController(
      {
        runId: MOCK_RUN_ID,
        immutableImageId: MOCK_VALID_IMAGE_SHA,
        secretDirectoryPath: MOCK_SECRET_DIR,
      },
      deps
    );

    // 1. Teardown without container startup transitions to partial_cleanup
    await controller.initiateTeardown();
    await expect(controller.planContainerStop()).rejects.toThrow("MISSING_OWNERSHIP_EVIDENCE");
    expect(controller.state).toBe("partial_cleanup");

    // Helper to setup a controller in container_removed state for volume removal tests
    const setupControllerForVolumeRemoval = async (volumeResult: DockerVolumeInspection | undefined) => {
      const inspectContainerMock = vi.fn(async () => createSampleInspection(MOCK_RUN_ID));
      const depsForTest = createMockDependencies({
        docker: {
          ...deps.docker,
          findVolumeByName: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(volumeResult),
          inspectContainerById: inspectContainerMock,
        },
      });

      const ctrl = new DisposableDockerController(
        {
          runId: MOCK_RUN_ID,
          immutableImageId: MOCK_VALID_IMAGE_SHA,
          secretDirectoryPath: MOCK_SECRET_DIR,
        },
        depsForTest
      );

      await ctrl.verifyApprovedEndpoint();
      await ctrl.verifyImageIdentity();
      await ctrl.checkResourceCollisions();
      await ctrl.verifyPortAvailability();
      await ctrl.verifySecretStorageSecurity("S-1-5-21-3623811015-3361044348-30300820-1013");
      ctrl.planVolumeCreation();
      ctrl.planContainerLaunch({
        kind: "simulation_receipt",
        containerId: MOCK_VALID_CONTAINER_ID,
        createdAt: new Date().toISOString(),
      });
      ctrl.evaluateContainerInspection(createSampleInspection(MOCK_RUN_ID));

      await ctrl.initiateTeardown();
      await ctrl.planContainerStop();
      await ctrl.planContainerRemoval();

      return ctrl;
    };

    // 2. Volumen legítimo
    const legitimateVolume: DockerVolumeInspection = {
      name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${MOCK_RUN_ID}`,
      driver: "local",
      labels: {
        [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: MOCK_RUN_ID,
        [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
        [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
      },
    };
    const ctrlLegit = await setupControllerForVolumeRemoval(legitimateVolume);
    const volumePlan = await ctrlLegit.planVolumeRemoval();
    expect(volumePlan.kind).toBe("simulation_plan_only");
    expect(volumePlan.step).toBe("remove_volume");
    expect(volumePlan.targetId).toBe(`${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${MOCK_RUN_ID}`);
    expect(ctrlLegit.state).toBe("volume_removed");

    // 3. target_database ausente
    const volMissingTargetDb: DockerVolumeInspection = {
      name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${MOCK_RUN_ID}`,
      driver: "local",
      labels: {
        [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: MOCK_RUN_ID,
        [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
      },
    };
    const ctrlMissingDb = await setupControllerForVolumeRemoval(volMissingTargetDb);
    await expect(ctrlMissingDb.planVolumeRemoval()).rejects.toThrow("FOREIGN_VOLUME_REJECTED");
    expect(ctrlMissingDb.state).toBe("teardown_failed");

    // 4. target_database incorrecta
    const volWrongTargetDb: DockerVolumeInspection = {
      name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${MOCK_RUN_ID}`,
      driver: "local",
      labels: {
        [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: MOCK_RUN_ID,
        [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
        [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: "wrong_database_target",
      },
    };
    const ctrlWrongDb = await setupControllerForVolumeRemoval(volWrongTargetDb);
    await expect(ctrlWrongDb.planVolumeRemoval()).rejects.toThrow("FOREIGN_VOLUME_REJECTED");
    expect(ctrlWrongDb.state).toBe("teardown_failed");

    // 5. runId incorrecto
    const volWrongRunId: DockerVolumeInspection = {
      name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${MOCK_RUN_ID}`,
      driver: "local",
      labels: {
        [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: "run_other_foreign_session",
        [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
        [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
      },
    };
    const ctrlWrongRun = await setupControllerForVolumeRemoval(volWrongRunId);
    await expect(ctrlWrongRun.planVolumeRemoval()).rejects.toThrow("FOREIGN_VOLUME_REJECTED");
    expect(ctrlWrongRun.state).toBe("teardown_failed");

    // 6. managed_by incorrecto
    const volWrongManagedBy: DockerVolumeInspection = {
      name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${MOCK_RUN_ID}`,
      driver: "local",
      labels: {
        [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: MOCK_RUN_ID,
        [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "foreign-unauthorized-orchestrator",
        [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
      },
    };
    const ctrlWrongMgr = await setupControllerForVolumeRemoval(volWrongManagedBy);
    await expect(ctrlWrongMgr.planVolumeRemoval()).rejects.toThrow("FOREIGN_VOLUME_REJECTED");
    expect(ctrlWrongMgr.state).toBe("teardown_failed");

    // 7. Nombre incorrecto
    const volWrongName: DockerVolumeInspection = {
      name: "buholex_evidence_disposable_vol_unrelated_name",
      driver: "local",
      labels: {
        [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: MOCK_RUN_ID,
        [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
        [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
      },
    };
    const ctrlWrongName = await setupControllerForVolumeRemoval(volWrongName);
    await expect(ctrlWrongName.planVolumeRemoval()).rejects.toThrow("FOREIGN_VOLUME_REJECTED");
    expect(ctrlWrongName.state).toBe("teardown_failed");

    // 8. Driver incorrecto
    const volWrongDriver: DockerVolumeInspection = {
      name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${MOCK_RUN_ID}`,
      driver: "overlay2",
      labels: {
        [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: MOCK_RUN_ID,
        [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
        [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
      },
    };
    const ctrlWrongDriver = await setupControllerForVolumeRemoval(volWrongDriver);
    await expect(ctrlWrongDriver.planVolumeRemoval()).rejects.toThrow("FOREIGN_VOLUME_REJECTED");
    expect(ctrlWrongDriver.state).toBe("teardown_failed");

    // 9. Recurso ajeno protegido (missing labels object)
    const foreignVolume: DockerVolumeInspection = {
      name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${MOCK_RUN_ID}`,
      driver: "local",
    };
    const ctrlForeign = await setupControllerForVolumeRemoval(foreignVolume);
    await expect(ctrlForeign.planVolumeRemoval()).rejects.toThrow("FOREIGN_VOLUME_REJECTED");
    expect(ctrlForeign.state).toBe("teardown_failed");
  });

  // Case I: Seguridad exhaustiva de secretos Windows y reparse points
  it("Case I: Seguridad exhaustiva de secretos Windows y reparse points - validates directory, file ACLs and reparse point rejections", async () => {
    const validOwnerSid = "S-1-5-21-3623811015-3361044348-30300820-1013";

    const baseValidDirAcl: WindowsAclInspectionResult = {
      path: MOCK_SECRET_DIR,
      exists: true,
      isDirectory: true,
      isSymbolicLink: false,
      isReparsePoint: false,
      isInheritanceDisabled: true,
      ownerSid: validOwnerSid,
      ownerName: "test-user",
      explicitAccessEntries: [{ identity: "test-user", mask: "FullControl", type: "Allow" }],
      unauthorizedGroupAccessDetected: false,
      dockerServiceAccountAccessible: true,
      compliant: true,
    };

    const baseValidFileAcl: WindowsAclInspectionResult = {
      path: `${MOCK_SECRET_DIR}/pg_admin_password.txt`,
      exists: true,
      isDirectory: false,
      isSymbolicLink: false,
      isReparsePoint: false,
      isInheritanceDisabled: true,
      ownerSid: validOwnerSid,
      ownerName: "test-user",
      explicitAccessEntries: [{ identity: "test-user", mask: "FullControl", type: "Allow" }],
      unauthorizedGroupAccessDetected: false,
      dockerServiceAccountAccessible: true,
      compliant: true,
    };

    const setupControllerWithAcl = async (
      dirAcl: WindowsAclInspectionResult,
      fileAcl: WindowsAclInspectionResult
    ) => {
      const aclValidator: WindowsAclValidator = {
        inspectDirectoryAcl: vi.fn(async () => dirAcl),
        inspectFileAcl: vi.fn(async () => fileAcl),
      };

      const deps = createMockDependencies({
        aclValidator,
      });

      const ctrl = new DisposableDockerController(
        {
          runId: MOCK_RUN_ID,
          immutableImageId: MOCK_VALID_IMAGE_SHA,
          secretDirectoryPath: MOCK_SECRET_DIR,
        },
        deps
      );

      await ctrl.verifyApprovedEndpoint();
      await ctrl.verifyImageIdentity();
      await ctrl.checkResourceCollisions();
      await ctrl.verifyPortAvailability();
      return ctrl;
    };

    // 1. Directorio y archivo secreto legítimos
    const ctrlLegit = await setupControllerWithAcl(baseValidDirAcl, baseValidFileAcl);
    await ctrlLegit.verifySecretStorageSecurity(validOwnerSid);
    expect(ctrlLegit.state).toBe("secret_prepared");

    // 2. Inexistencia del archivo secreto (exists: false) produce fallo cerrado
    const ctrlFileNotExists = await setupControllerWithAcl(
      baseValidDirAcl,
      { ...baseValidFileAcl, exists: false }
    );
    await expect(ctrlFileNotExists.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_FILE_NOT_FOUND");
    expect(ctrlFileNotExists.state).toBe("startup_failed");

    // 3. Permisos inseguros de directorio (Everyone detectado)
    const ctrlInsecureDir = await setupControllerWithAcl(
      { ...baseValidDirAcl, unauthorizedGroupAccessDetected: true, compliant: false },
      baseValidFileAcl
    );
    await expect(ctrlInsecureDir.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_ACL_UNAUTHORIZED_GROUP");
    expect(ctrlInsecureDir.state).toBe("startup_failed");

    // 4. Permisos inseguros de archivo secreto
    const ctrlInsecureFile = await setupControllerWithAcl(
      baseValidDirAcl,
      { ...baseValidFileAcl, unauthorizedGroupAccessDetected: true, compliant: false }
    );
    await expect(ctrlInsecureFile.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_FILE_UNAUTHORIZED_GROUP");
    expect(ctrlInsecureFile.state).toBe("startup_failed");

    // 5. Herencia insegura en directorio
    const ctrlInheritedDir = await setupControllerWithAcl(
      { ...baseValidDirAcl, isInheritanceDisabled: false },
      baseValidFileAcl
    );
    await expect(ctrlInheritedDir.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_ACL_INHERITANCE_NOT_DISABLED");
    expect(ctrlInheritedDir.state).toBe("startup_failed");

    // 6. Herencia insegura en archivo secreto
    const ctrlInheritedFile = await setupControllerWithAcl(
      baseValidDirAcl,
      { ...baseValidFileAcl, isInheritanceDisabled: false }
    );
    await expect(ctrlInheritedFile.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_FILE_INHERITANCE_NOT_DISABLED");
    expect(ctrlInheritedFile.state).toBe("startup_failed");

    // 7. Propietario incorrecto en directorio
    const ctrlWrongDirOwner = await setupControllerWithAcl(
      { ...baseValidDirAcl, ownerSid: "S-1-5-21-9999999999-9999999999-9999999999-9999" },
      baseValidFileAcl
    );
    await expect(ctrlWrongDirOwner.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_ACL_OWNER_MISMATCH");
    expect(ctrlWrongDirOwner.state).toBe("startup_failed");

    // 8. Propietario incorrecto en archivo
    const ctrlWrongFileOwner = await setupControllerWithAcl(
      baseValidDirAcl,
      { ...baseValidFileAcl, ownerSid: "S-1-5-21-9999999999-9999999999-9999999999-9999" }
    );
    await expect(ctrlWrongFileOwner.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_FILE_OWNER_MISMATCH");
    expect(ctrlWrongFileOwner.state).toBe("startup_failed");

    // 9. Directorio es symlink / junction / reparse point
    const ctrlReparseDir = await setupControllerWithAcl(
      { ...baseValidDirAcl, isReparsePoint: true },
      baseValidFileAcl
    );
    await expect(ctrlReparseDir.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_DIR_REPARSE_POINT_REJECTED");
    expect(ctrlReparseDir.state).toBe("startup_failed");

    // 10. Archivo es symlink / reparse point
    const ctrlReparseFile = await setupControllerWithAcl(
      baseValidDirAcl,
      { ...baseValidFileAcl, isReparsePoint: true }
    );
    await expect(ctrlReparseFile.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_FILE_REPARSE_POINT_REJECTED");
    expect(ctrlReparseFile.state).toBe("startup_failed");

    // 11. Redirección de directorio a ruta no confiable
    const ctrlRedirectDir = await setupControllerWithAcl(
      { ...baseValidDirAcl, targetPath: "C:/untrusted_location/secrets" },
      baseValidFileAcl
    );
    await expect(ctrlRedirectDir.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_DIR_REDIRECTION_REJECTED");
    expect(ctrlRedirectDir.state).toBe("startup_failed");

    // 12. Redirección de archivo a ruta no confiable
    const ctrlRedirectFile = await setupControllerWithAcl(
      baseValidDirAcl,
      { ...baseValidFileAcl, targetPath: "C:/untrusted_location/password.txt" }
    );
    await expect(ctrlRedirectFile.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_FILE_REDIRECTION_REJECTED");
    expect(ctrlRedirectFile.state).toBe("startup_failed");

    // 13. Fallo de inspección ACL en archivo
    const ctrlNonCompliantFile = await setupControllerWithAcl(
      baseValidDirAcl,
      { ...baseValidFileAcl, compliant: false, diagnosticCode: "SECRET_FILE_ACL_DEFECTIVE" }
    );
    await expect(ctrlNonCompliantFile.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_FILE_ACL_DEFECTIVE");
    expect(ctrlNonCompliantFile.state).toBe("startup_failed");

    // 14. Ausencia de efectos destructivos: el fallo bloquea el preflight checklist sin avanzar a creación de volumen
    expect(ctrlNonCompliantFile.preflightChecklist.secretStorageVerified).toBe(false);
    expect(() => ctrlNonCompliantFile.planVolumeCreation()).toThrow("PREFLIGHT_INCOMPLETE");

    // 15. Incomplete Directory ACL (omitted isReparsePoint) fails closed
    const incompleteDir = { ...baseValidDirAcl };
    Reflect.deleteProperty(incompleteDir, "isReparsePoint");
    const ctrlIncompleteDir = await setupControllerWithAcl(incompleteDir, baseValidFileAcl);
    await expect(ctrlIncompleteDir.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_DIR_INCOMPLETE_RESULT");
    expect(ctrlIncompleteDir.state).toBe("startup_failed");

    // 16. Incomplete File ACL (omitted isSymbolicLink) fails closed
    const incompleteFile = { ...baseValidFileAcl };
    Reflect.deleteProperty(incompleteFile, "isSymbolicLink");
    const ctrlIncompleteFile = await setupControllerWithAcl(baseValidDirAcl, incompleteFile);
    await expect(ctrlIncompleteFile.verifySecretStorageSecurity(validOwnerSid)).rejects.toThrow("SECRET_FILE_INCOMPLETE_RESULT");
    expect(ctrlIncompleteFile.state).toBe("startup_failed");
  });

  // Case J: Preparación coherente de roles y conexiones
  it("Case J: Preparación coherente de roles y conexiones - validates SQL bootstrap role hierarchy and boundary revokes", () => {
    const bootstrapSql = buildSchemaBootstrapSql({
      readPasswordScramSha256: "scram_sha_256_mock_secret",
    });

    // 1. Published records schema and table
    expect(bootstrapSql).toContain('CREATE SCHEMA IF NOT EXISTS "jurisprudence_public"');
    expect(bootstrapSql).toContain('CREATE TABLE IF NOT EXISTS "jurisprudence_public"."published_records"');
    expect(bootstrapSql).toContain('search_vector" tsvector GENERATED ALWAYS AS');

    // 2. Roles: runtime (NOLOGIN), login (WITH LOGIN NOINHERIT)
    expect(bootstrapSql).toContain("CREATE ROLE jurisprudence_public_read_runtime NOLOGIN");
    expect(bootstrapSql).toContain("CREATE ROLE jurisprudence_public_read_login WITH LOGIN");
    expect(bootstrapSql).toContain("NOINHERIT");

    // 3. Authorized role assumption via SET LOCAL ROLE
    expect(bootstrapSql).toContain("GRANT jurisprudence_public_read_runtime TO jurisprudence_public_read_login");

    // 4. Boundary revokes on private schemas
    expect(bootstrapSql).toContain('REVOKE ALL ON SCHEMA workspace_private FROM PUBLIC');
    expect(bootstrapSql).toContain('REVOKE ALL ON SCHEMA hermes_control FROM PUBLIC');

    // 5. Synthetic fixtures
    expect(bootstrapSql).toContain("synth-rec-001");
    expect(bootstrapSql).toContain(SYNTHETIC_EVIDENCE_FIXTURES[0]!.title);

    // 6. Canonical bootstrap steps single source of truth verification
    const canonicalSteps = getCanonicalBootstrapSteps({
      readPasswordScramSha256: "scram_sha_256_mock_secret",
    });
    expect(canonicalSteps.length).toBe(CANONICAL_BOOTSTRAP_STEP_COUNT);
    expect(canonicalSteps.length).toBe(21);
    expect(canonicalSteps.find((s) => s.id === "step_11_create_roles_block")?.group).toBe("create_roles");
  });

  // Case K: Fallos de bootstrap simulado
  it("Case K: Fallos de bootstrap simulado - DDL failure halts bootstrap and transitions controller to startup_failed", async () => {
    const deps = createMockDependencies();
    const controller = new DisposableDockerController(
      {
        runId: MOCK_RUN_ID,
        immutableImageId: MOCK_VALID_IMAGE_SHA,
        secretDirectoryPath: MOCK_SECRET_DIR,
      },
      deps
    );

    // Fast-forward controller to inspection_validated state
    await controller.verifyApprovedEndpoint();
    await controller.verifyImageIdentity();
    await controller.checkResourceCollisions();
    await controller.verifyPortAvailability();
    await controller.verifySecretStorageSecurity("S-1-5-21-3623811015-3361044348-30300820-1013");
    controller.planVolumeCreation();
    controller.planContainerLaunch({
      kind: "simulation_receipt",
      containerId: MOCK_VALID_CONTAINER_ID,
      createdAt: new Date().toISOString(),
    });
    controller.evaluateContainerInspection(createSampleInspection(MOCK_RUN_ID));
    expect(controller.state).toBe("inspection_validated");

    // Mock an executor that fails at the role grant statement
    const failingExecutor: SimulatedBootstrapExecutor = {
      execute: vi.fn(async (stmt, step) => {
        if (step.group === "grant_privileges") {
          return { ok: false, error: "permission_denied_simulated_failure" };
        }
        return { ok: true };
      }),
    };

    const bootstrapSql = buildSchemaBootstrapSql({
      readPasswordScramSha256: "scram_mock",
    });

    const receipt = await executeSimulatedBootstrap({
      controller,
      adminUrl: VALID_ADMIN_URL,
      bootstrapSql,
      executor: failingExecutor,
    });

    // 1. Receipt reports failure at exact group
    expect(receipt.success).toBe(false);
    if (!receipt.success) {
      expect(receipt.failedAtGroup).toBe("grant_privileges");
      expect(receipt.error).toContain("permission_denied_simulated_failure");
    }

    // 2. Controller transitioned to startup_failed
    expect(controller.state).toBe("startup_failed");

    // 3. Readiness assessment is blocked
    expect(() => controller.assessTestReadiness(VALID_RUNNER_URL)).toThrow("CONTROLLER_NOT_READY");

    // 4. Parsing failure in executeSimulatedBootstrap executes 0 statements and transitions to startup_failed
    const controllerParseFail = new DisposableDockerController(
      {
        runId: MOCK_RUN_ID,
        immutableImageId: MOCK_VALID_IMAGE_SHA,
        secretDirectoryPath: MOCK_SECRET_DIR,
      },
      deps
    );
    await controllerParseFail.verifyApprovedEndpoint();
    await controllerParseFail.verifyImageIdentity();
    await controllerParseFail.checkResourceCollisions();
    await controllerParseFail.verifyPortAvailability();
    await controllerParseFail.verifySecretStorageSecurity("S-1-5-21-3623811015-3361044348-30300820-1013");
    controllerParseFail.planVolumeCreation();
    controllerParseFail.planContainerLaunch({
      kind: "simulation_receipt",
      containerId: MOCK_VALID_CONTAINER_ID,
      createdAt: new Date().toISOString(),
    });
    controllerParseFail.evaluateContainerInspection(createSampleInspection(MOCK_RUN_ID));

    const parseFailReceipt = await executeSimulatedBootstrap({
      controller: controllerParseFail,
      adminUrl: VALID_ADMIN_URL,
      bootstrapSql: "CREATE SCHEMA test; DO $$ BEGIN -- unclosed block without matching dollar tag",
      executor: { execute: vi.fn(async () => ({ ok: true })) },
    });

    expect(parseFailReceipt.success).toBe(false);
    if (!parseFailReceipt.success) {
      expect(parseFailReceipt.statementsExecuted).toBe(0);
      expect(parseFailReceipt.diagnosticCode).toBe("BOOTSTRAP_SQL_PARSING_FAILED");
    }
    expect(controllerParseFail.state).toBe("startup_failed");
    expect(() => controllerParseFail.assessTestReadiness(VALID_RUNNER_URL)).toThrow("CONTROLLER_NOT_READY");
  });

  // Case L: Limpieza simulada ante errores
  it("Case L: Limpieza simulada ante errores - handles teardown recovery from startup failure and audits orphan resources", async () => {
    const deps = createMockDependencies();
    const controller = new DisposableDockerController(
      {
        runId: MOCK_RUN_ID,
        immutableImageId: MOCK_VALID_IMAGE_SHA,
        secretDirectoryPath: MOCK_SECRET_DIR,
      },
      deps
    );

    // Simulate startup failure during preflight
    await controller.verifyApprovedEndpoint();
    controller.recordBootstrapFailure(new Error("simulated_early_preflight_abort"));
    expect(controller.state).toBe("startup_failed");

    // Orderly teardown initiation from failed state
    await controller.initiateTeardown();
    expect(controller.state).toBe("teardown_started");

    // Teardown structural planning
    const teardownPlan = planDockerTeardown(MOCK_RUN_ID, MOCK_VALID_CONTAINER_ID);
    expect(teardownPlan.kind).toBe("plan_only");
    expect(teardownPlan.plannedCommands.length).toBe(3);
    expect(teardownPlan.plannedCommands[0]?.description).toContain("Graceful container stop");
    expect(teardownPlan.plannedCommands[1]?.description).toContain("Remove stopped container");
    expect(teardownPlan.plannedCommands[2]?.description).toContain("Remove dedicated test volume");

    // Orphan resource audit: verifies distinction between active run, managed orphans, and alien resources
    const mockContainers: DockerContainerInspection[] = [
      createSampleInspection(MOCK_RUN_ID), // Active
      createSampleInspection("run_orphan_002", "1111111111111111111111111111111111111111111111111111111111111111"), // Managed orphan from past run
      {
        id: "2222222222222222222222222222222222222222222222222222222222222222",
        name: `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}alien_container`,
        image: "postgres:17",
        imageId: MOCK_VALID_IMAGE_SHA,
        running: true,
        labels: {}, // Unmanaged: missing managed_by label
        portBindings: [],
        mounts: [],
      },
      {
        id: "3333333333333333333333333333333333333333333333333333333333333333",
        name: "unrelated_production_web",
        image: "node:22",
        imageId: "sha256:abcdef",
        running: true,
        labels: {},
        portBindings: [],
        mounts: [],
      },
      {
        id: "4444444444444444444444444444444444444444444444444444444444444444",
        name: `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}mismatched_container_name`,
        image: "postgres:17",
        imageId: MOCK_VALID_IMAGE_SHA,
        running: true,
        labels: {
          [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: "run_other_label_id",
          [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
          [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
        },
        portBindings: [],
        mounts: [],
      },
    ];

    const mockVolumes: DockerVolumeInspection[] = [
      {
        name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${MOCK_RUN_ID}`,
        driver: "local",
        labels: {
          [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: MOCK_RUN_ID,
          [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
          [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
        },
      },
      {
        name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}orphan_vol`,
        driver: "local",
        labels: {
          [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: "orphan_vol",
          [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
          [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
        },
      },
      {
        name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}mismatched_vol_name`,
        driver: "local",
        labels: {
          [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: "run_different_vol_label",
          [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
          [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
        },
      },
      {
        name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}vol_missing_target_db`,
        driver: "local",
        labels: {
          [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: "vol_missing_target_db",
          [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
        },
      },
      {
        name: "unrelated_redis_data",
        driver: "local",
      },
    ];

    const auditReport = auditOrphanResources(mockContainers, mockVolumes, MOCK_RUN_ID);

    expect(auditReport.activeContainers.length).toBe(1);
    expect(auditReport.activeContainers[0]?.id).toBe(MOCK_VALID_CONTAINER_ID);
    expect(auditReport.activeContainers[0]?.safeToTeardown).toBe(false);

    expect(auditReport.managedOrphanContainers.length).toBe(1);
    expect(auditReport.managedOrphanContainers[0]?.safeToTeardown).toBe(false);

    expect(auditReport.foreignProtectedContainers.length).toBe(3);
    expect(auditReport.foreignProtectedContainers.every((c) => !c.safeToTeardown)).toBe(true);

    expect(auditReport.activeVolumes.length).toBe(1);
    expect(auditReport.activeVolumes[0]?.safeToTeardown).toBe(false);

    expect(auditReport.managedOrphanVolumes.length).toBe(1);
    expect(auditReport.managedOrphanVolumes[0]?.safeToTeardown).toBe(false);

    expect(auditReport.foreignProtectedVolumes.length).toBe(3);
    expect(auditReport.foreignProtectedVolumes.every((v) => !v.safeToTeardown)).toBe(true);
  });

  // Case M: Verificación exhaustiva del parser SQL de bootstrap
  it("Case M: Verificación exhaustiva del parser SQL de bootstrap - splits multi-statement lines, dollar-quoted blocks, and fails closed on unclosed quotes", () => {
    // 1. Multiple statements on a single line
    const multiStmt = 'CREATE SCHEMA "alpha"; CREATE TABLE "alpha"."t1" ("id" int);';
    const multiSteps = splitBootstrapSqlStatements(multiStmt);
    expect(multiSteps.length).toBe(2);
    expect(multiSteps[0]?.group).toBe("create_schemas");
    expect(multiSteps[1]?.group).toBe("create_tables");

    // 2. DO $$ block with internal semicolons
    const doBlock = `
    DO $$
    BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'test_role') THEN
            CREATE ROLE test_role NOLOGIN;
        END IF;
    END $$;
    `;
    const doSteps = splitBootstrapSqlStatements(doBlock);
    expect(doSteps.length).toBe(1);
    expect(doSteps[0]?.group).toBe("create_roles");
    expect(doSteps[0]?.sql).toContain("CREATE ROLE test_role NOLOGIN;");

    // 3. Tagged dollar quote ($fn$ ... $fn$)
    const taggedSql = "CREATE FUNCTION my_func() RETURNS void AS $fn$ BEGIN PERFORM 1; END; $fn$ LANGUAGE plpgsql;";
    const taggedSteps = splitBootstrapSqlStatements(taggedSql);
    expect(taggedSteps.length).toBe(1);
    expect(taggedSteps[0]?.sql).toContain("$fn$ BEGIN PERFORM 1; END; $fn$");

    // 4. Single-line and multi-line comments
    const commentedSql = `
    -- Single line comment
    /* Multi line
       comment */
    CREATE SCHEMA "beta";
    `;
    const commentedSteps = splitBootstrapSqlStatements(commentedSql);
    expect(commentedSteps.length).toBe(1);
    expect(commentedSteps[0]?.sql).toBe('CREATE SCHEMA "beta"');

    // 5. Semicolons inside single-quoted strings
    const strWithSemi = "INSERT INTO \"t\" VALUES ('semicolon; inside; string');";
    const strSteps = splitBootstrapSqlStatements(strWithSemi);
    expect(strSteps.length).toBe(1);
    expect(strSteps[0]?.sql).toContain("'semicolon; inside; string'");

    // 6. Bootstrap SQL real completo matches exact canonical step count
    const realSql = buildSchemaBootstrapSql({
      readPasswordScramSha256: "scram_sha_256_mock_secret",
    });
    const realSteps = splitBootstrapSqlStatements(realSql);
    expect(realSteps.length).toBe(CANONICAL_BOOTSTRAP_STEP_COUNT);
    expect(realSteps.length).toBe(21);
    expect(realSteps.some((s) => s.group === "create_roles")).toBe(true);
    expect(realSteps.some((s) => s.group === "grant_privileges")).toBe(true);
    expect(realSteps.some((s) => s.group === "seed_fixtures")).toBe(true);

    // 7. Double-quoted identifiers with internal semicolons (not split into multiple steps)
    const doubleQuotedSql = 'CREATE TABLE "my;schema"."table;with;semi" ("id" int);';
    const doubleQuotedSteps = splitBootstrapSqlStatements(doubleQuotedSql);
    expect(doubleQuotedSteps.length).toBe(1);
    expect(doubleQuotedSteps[0]?.sql).toBe('CREATE TABLE "my;schema"."table;with;semi" ("id" int)');

    // 8. Comments preserve whitespace token separators without word fusion
    const commentTokenSql = "SELECT 1 -- inline comment\nFROM published_records;";
    const commentSteps = splitBootstrapSqlStatements(commentTokenSql);
    expect(commentSteps.length).toBe(1);
    expect(commentSteps[0]?.sql).toContain("SELECT 1");
    expect(commentSteps[0]?.sql).toContain("FROM published_records");
    expect(commentSteps[0]?.sql).not.toContain("SELECT 1FROM");

    // 9. Fail-closed on unclosed dollar quote
    expect(() => splitBootstrapSqlStatements("DO $$ BEGIN SELECT 1;")).toThrow("BOOTSTRAP_SQL_PARSING_FAILED");

    // 10. Fail-closed on unclosed single quote
    expect(() => splitBootstrapSqlStatements("INSERT INTO t VALUES ('unclosed;")).toThrow("BOOTSTRAP_SQL_PARSING_FAILED");

    // 11. Fail-closed on unclosed double quote
    expect(() => splitBootstrapSqlStatements('CREATE TABLE "unclosed;')).toThrow("BOOTSTRAP_SQL_PARSING_FAILED");
  });
});
