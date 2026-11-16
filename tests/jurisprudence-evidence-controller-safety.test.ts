/**
 * DISPOSABLE DOCKER CONTROLLER MOCKED SAFETY TESTS
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P1B-P1-R3
 *
 * Comprehensive unit tests for DisposableDockerController using injected
 * mock adapters. Validates pure non-executable plans, simulation-scoped
 * lifecycle progression, preflight checklist enforcement, teardown proof
 * requirements, Windows ACL checks, and fail-closed error handling.
 *
 * ZERO UNSAFE TYPE CASTS. ZERO ESLINT SUPPRESSIONS.
 * RUNS ENTIRELY IN-MEMORY WITHOUT REAL DOCKER, PROCESSES, OR SQL CONNECTIONS.
 */

import { describe, it, expect } from "vitest";
import {
  DisposableDockerController,
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  EXPECTED_DOCKER_IMAGE_TAG,
  validateSecretFileName,
  countBootstrapSqlStatements,
  type ControllerDependencies,
  type ControllerInitializationOptions,
  type DockerContextInfo,
  type DockerMetadataReader,
  type DockerVolumeInspection,
  type PortAvailabilityProbe,
  type WindowsAclValidator,
  type WindowsAclInspectionResult,
  type SimulatedContainerReceipt,
  type PureAbsenceVerificationResult,
  type LifecycleDiagnosticsObserver,
} from "./helpers/jurisprudence-evidence-docker-controller";
import {
  type DockerContainerInspection,
  EVIDENCE_TEST_ALLOWED_HOST,
  EVIDENCE_TEST_ALLOWED_PORT,
  EVIDENCE_TEST_ALLOWED_PORT_NUM,
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_RUNNER_USER,
  EVIDENCE_TEST_ADMIN_USER,
  EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX,
  EVIDENCE_TEST_DOCKER_VOLUME_PREFIX,
  EVIDENCE_TEST_DOCKER_LABEL_RUN_ID,
  EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB,
  createDisposableEvidenceDatabaseClientFactory,
} from "./helpers/jurisprudence-evidence-test-harness";

const VALID_RUN_ID = "ctrl-audit-run-1234";
const VALID_CONTAINER_ID_64 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const VALID_IMAGE_ID_SHA256 = "sha256:31ba9c94a03ada9988f2bb493a22a75eef3a185884533e5cdbcd498ea835b08f";
const VALID_SECRET_DIR = "C:/tmp/buholex_evidence_secrets/run1234";
const VALID_SECRET_FILE = `${VALID_SECRET_DIR}/pg_admin_password.txt`;
const VALID_OWNER_SID = "S-1-5-21-1234567890-1234567890-1234567890-1001";

const VALID_ADMIN_URL = `postgres://${EVIDENCE_TEST_ADMIN_USER}:mock_admin_pwd@${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;
const VALID_RUNNER_URL = `postgres://${EVIDENCE_TEST_RUNNER_USER}:mock_read_pwd@${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;
const VALID_BOOTSTRAP_SQL = "CREATE SCHEMA IF NOT EXISTS buholex; CREATE TABLE buholex.evidence_test (id serial);";

const VALID_SIMULATED_RECEIPT: SimulatedContainerReceipt = {
  kind: "simulation_receipt",
  containerId: VALID_CONTAINER_ID_64,
  createdAt: "2026-11-10T14:00:00.000Z",
};

interface MockDependencyControls {
  currentContext: DockerContextInfo;
  imageInfo?: { id: string; repoTags: readonly string[] } | undefined;
  containerByName?: { id: string; name: string; running: boolean } | undefined;
  volumeByName?: DockerVolumeInspection | undefined;
  containerInspection?: DockerContainerInspection | undefined;
  portAvailable: boolean;
  aclResult: WindowsAclInspectionResult;
  fileAclResult?: WindowsAclInspectionResult | undefined;
}

function createSampleValidInspection(
  runId: string,
  containerId: string = VALID_CONTAINER_ID_64
): DockerContainerInspection {
  const containerName = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${runId}`;
  const volumeName = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`;

  return {
    id: containerId,
    name: `/${containerName}`,
    image: EXPECTED_DOCKER_IMAGE_TAG,
    imageId: VALID_IMAGE_ID_SHA256,
    running: true,
    labels: {
      [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: runId,
      [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
      [EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT]: String(EVIDENCE_TEST_ALLOWED_PORT_NUM),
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
        source: VALID_SECRET_FILE,
        destination: "/run/secrets/pg_admin_password",
        rw: false,
      },
    ],
  };
}

function createMockControls(overrides?: Partial<MockDependencyControls>): MockDependencyControls {
  return {
    currentContext: {
      name: EXPECTED_DOCKER_CONTEXT,
      endpoint: EXPECTED_DOCKER_ENDPOINT,
      isCurrent: true,
      serverVersion: "29.9.2",
    },
    imageInfo: {
      id: VALID_IMAGE_ID_SHA256,
      repoTags: ["postgres:17"],
    },
    containerByName: undefined,
    volumeByName: undefined,
    containerInspection: createSampleValidInspection(VALID_RUN_ID),
    portAvailable: true,
    aclResult: {
      path: VALID_SECRET_DIR,
      exists: true,
      isDirectory: true,
      isSymbolicLink: false,
      isReparsePoint: false,
      isInheritanceDisabled: true,
      ownerSid: VALID_OWNER_SID,
      ownerName: "USER",
      explicitAccessEntries: [
        { identity: "USER", mask: "FullControl", type: "Allow" },
      ],
      unauthorizedGroupAccessDetected: false,
      dockerServiceAccountAccessible: true,
      compliant: true,
    },
    fileAclResult: {
      path: VALID_SECRET_FILE,
      exists: true,
      isDirectory: false,
      isSymbolicLink: false,
      isReparsePoint: false,
      isInheritanceDisabled: true,
      ownerSid: VALID_OWNER_SID,
      ownerName: "USER",
      explicitAccessEntries: [
        { identity: "USER", mask: "FullControl", type: "Allow" },
      ],
      unauthorizedGroupAccessDetected: false,
      dockerServiceAccountAccessible: true,
      compliant: true,
    },
    ...overrides,
  };
}

function createMockDependencies(controls: MockDependencyControls): ControllerDependencies {
  const docker: DockerMetadataReader = {
    getCurrentContext: async () => controls.currentContext,
    inspectImage: async () => controls.imageInfo,
    findContainerByName: async (name: string) => {
      if (controls.containerByName && controls.containerByName.name === name) {
        return controls.containerByName;
      }
      return undefined;
    },
    findVolumeByName: async (name: string) => {
      if (controls.volumeByName && controls.volumeByName.name === name) {
        return controls.volumeByName;
      }
      return undefined;
    },
    inspectContainerById: async () => controls.containerInspection,
  };

  const portProbe: PortAvailabilityProbe = {
    isPortAvailable: async () => controls.portAvailable,
  };

  const aclValidator: WindowsAclValidator = {
    inspectDirectoryAcl: async () => controls.aclResult,
    inspectFileAcl: async (filePath: string) => {
      if (!controls.fileAclResult) {
        throw new Error(
          `Test mock configuration defect: fileAclResult is required but not configured for path '${filePath}'`
        );
      }
      return controls.fileAclResult;
    },
  };

  return {
    docker,
    portProbe,
    aclValidator,
  };
}

function createDefaultController(
  controls: MockDependencyControls = createMockControls(),
  optionsOverrides?: Partial<ControllerInitializationOptions>
): DisposableDockerController {
  const options: ControllerInitializationOptions = {
    runId: VALID_RUN_ID,
    immutableImageId: VALID_IMAGE_ID_SHA256,
    secretDirectoryPath: VALID_SECRET_DIR,
    secretFileName: "pg_admin_password.txt",
    ...optionsOverrides,
  };
  const deps = createMockDependencies(controls);
  return new DisposableDockerController(options, deps);
}

/**
 * Executes full simulated startup progression following prerequisite ordering.
 */
async function runFullSimulatedProgression(
  controller: DisposableDockerController,
  receipt: SimulatedContainerReceipt = VALID_SIMULATED_RECEIPT,
  inspection: DockerContainerInspection = createSampleValidInspection(VALID_RUN_ID),
  ownerSid: string = VALID_OWNER_SID
): Promise<void> {
  await controller.verifyApprovedEndpoint();
  await controller.verifyImageIdentity();
  await controller.checkResourceCollisions();
  await controller.verifyPortAvailability();
  await controller.verifySecretStorageSecurity(ownerSid);
  controller.planVolumeCreation();
  controller.planContainerLaunch(receipt);
  controller.evaluateContainerInspection(inspection);
  controller.planDatabaseReadinessAndBootstrap(VALID_ADMIN_URL, VALID_BOOTSTRAP_SQL);
}

describe("EVII-04-EVIDENCE-BRIDGE-E3-I2-P1B-P1-R3: Disposable Docker Controller Foundation & Mocked Safety Tests", () => {
  // =========================================================================
  // SCENARIO 1: Remote Docker Endpoint Rejected
  // =========================================================================
  it("1. Remote Docker endpoint rejected (ENDPOINT_REMOTE_REJECTED / CONTEXT_NOT_APPROVED)", async () => {
    // 1a. Remote TCP endpoint
    const remoteControls = createMockControls({
      currentContext: {
        name: EXPECTED_DOCKER_CONTEXT,
        endpoint: "tcp://remote-docker.cloud.internal:2375",
        isCurrent: true,
      },
    });
    const ctrl1 = createDefaultController(remoteControls);
    await expect(ctrl1.verifyApprovedEndpoint()).rejects.toThrowError(
      /ENDPOINT_REMOTE_REJECTED/
    );
    expect(ctrl1.state).toBe("startup_failed");

    // 1b. Unauthorized context name
    const foreignContextControls = createMockControls({
      currentContext: {
        name: "foreign-builder",
        endpoint: EXPECTED_DOCKER_ENDPOINT,
        isCurrent: true,
      },
    });
    const ctrl2 = createDefaultController(foreignContextControls);
    await expect(ctrl2.verifyApprovedEndpoint()).rejects.toThrowError(
      /CONTEXT_NOT_APPROVED/
    );
    expect(ctrl2.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 2: Image Identity Verification Failure
  // =========================================================================
  it("2. Image identity verification failure (IMAGE_NOT_FOUND / IMAGE_ID_MISMATCH)", async () => {
    // 2a. Image missing locally
    const missingImageControls = createMockControls({ imageInfo: undefined });
    const ctrl1 = createDefaultController(missingImageControls);
    await ctrl1.verifyApprovedEndpoint();
    await expect(ctrl1.verifyImageIdentity()).rejects.toThrowError(/IMAGE_NOT_FOUND/);
    expect(ctrl1.state).toBe("startup_failed");

    // 2b. Image ID mismatch
    const wrongDigest = "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
    const wrongImageControls = createMockControls({
      imageInfo: { id: wrongDigest, repoTags: ["postgres:17"] },
    });
    const ctrl2 = createDefaultController(wrongImageControls);
    await ctrl2.verifyApprovedEndpoint();
    await expect(ctrl2.verifyImageIdentity()).rejects.toThrowError(/IMAGE_ID_MISMATCH/);
    expect(ctrl2.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 3: Preflight Container Name Collision
  // =========================================================================
  it("3. Preflight container name collision (CONTAINER_NAME_COLLISION)", async () => {
    const collisionControls = createMockControls({
      containerByName: {
        id: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
        name: `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${VALID_RUN_ID}`,
        running: true,
      },
    });
    const ctrl = createDefaultController(collisionControls);
    await ctrl.verifyApprovedEndpoint();
    await ctrl.verifyImageIdentity();
    await expect(ctrl.checkResourceCollisions()).rejects.toThrowError(
      /CONTAINER_NAME_COLLISION/
    );
    expect(ctrl.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 4: Preflight Volume Name Collision
  // =========================================================================
  it("4. Preflight volume name collision (VOLUME_NAME_COLLISION)", async () => {
    const collisionControls = createMockControls({
      volumeByName: {
        name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${VALID_RUN_ID}`,
        driver: "local",
      },
    });
    const ctrl = createDefaultController(collisionControls);
    await ctrl.verifyApprovedEndpoint();
    await ctrl.verifyImageIdentity();
    await expect(ctrl.checkResourceCollisions()).rejects.toThrowError(
      /VOLUME_NAME_COLLISION/
    );
    expect(ctrl.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 5: Port Occupancy Collision
  // =========================================================================
  it("5. Port occupancy collision (PORT_OCCUPIED)", async () => {
    const portOccupiedControls = createMockControls({ portAvailable: false });
    const ctrl = createDefaultController(portOccupiedControls);
    await ctrl.verifyApprovedEndpoint();
    await ctrl.verifyImageIdentity();
    await ctrl.checkResourceCollisions();
    await expect(ctrl.verifyPortAvailability()).rejects.toThrowError(/PORT_OCCUPIED/);
    expect(ctrl.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 6: Insecure Windows ACL Detection
  // =========================================================================
  it("6. Insecure Windows ACL detection (SECRET_ACL_UNAUTHORIZED_GROUP / SECRET_ACL_INHERITANCE_NOT_DISABLED / SECRET_DIR_INVALID)", async () => {
    // 6a. Directory does not exist
    const nonExistentControls = createMockControls({
      aclResult: {
        path: VALID_SECRET_DIR,
        exists: false,
        isDirectory: false,
        isSymbolicLink: false,
        isReparsePoint: false,
        isInheritanceDisabled: true,
        ownerSid: VALID_OWNER_SID,
        explicitAccessEntries: [],
        unauthorizedGroupAccessDetected: false,
        dockerServiceAccountAccessible: true,
        compliant: false,
        diagnosticCode: "SECRET_DIR_NOT_FOUND",
      },
    });
    const ctrl1 = createDefaultController(nonExistentControls);
    await ctrl1.verifyApprovedEndpoint();
    await ctrl1.verifyImageIdentity();
    await ctrl1.checkResourceCollisions();
    await ctrl1.verifyPortAvailability();
    await expect(ctrl1.verifySecretStorageSecurity(VALID_OWNER_SID)).rejects.toThrowError(/SECRET_DIR_INVALID/);
    expect(ctrl1.state).toBe("startup_failed");

    // 6b. Unauthorized group detected
    const unauthorizedGroupControls = createMockControls({
      aclResult: {
        path: VALID_SECRET_DIR,
        exists: true,
        isDirectory: true,
        isSymbolicLink: false,
        isReparsePoint: false,
        isInheritanceDisabled: true,
        ownerSid: VALID_OWNER_SID,
        explicitAccessEntries: [],
        unauthorizedGroupAccessDetected: true,
        dockerServiceAccountAccessible: true,
        compliant: false,
        diagnosticCode: "SECRET_ACL_UNAUTHORIZED_GROUP",
      },
    });
    const ctrl2 = createDefaultController(unauthorizedGroupControls);
    await ctrl2.verifyApprovedEndpoint();
    await ctrl2.verifyImageIdentity();
    await ctrl2.checkResourceCollisions();
    await ctrl2.verifyPortAvailability();
    await expect(ctrl2.verifySecretStorageSecurity(VALID_OWNER_SID)).rejects.toThrowError(
      /SECRET_ACL_VERIFICATION_FAILED|SECRET_ACL_UNAUTHORIZED_GROUP/
    );
    expect(ctrl2.state).toBe("startup_failed");

    // 6c. Inheritance not disabled
    const inheritanceEnabledControls = createMockControls({
      aclResult: {
        path: VALID_SECRET_DIR,
        exists: true,
        isDirectory: true,
        isSymbolicLink: false,
        isReparsePoint: false,
        isInheritanceDisabled: false,
        ownerSid: VALID_OWNER_SID,
        explicitAccessEntries: [],
        unauthorizedGroupAccessDetected: false,
        dockerServiceAccountAccessible: true,
        compliant: false,
        diagnosticCode: "SECRET_ACL_INHERITANCE_NOT_DISABLED",
      },
    });
    const ctrl3 = createDefaultController(inheritanceEnabledControls);
    await ctrl3.verifyApprovedEndpoint();
    await ctrl3.verifyImageIdentity();
    await ctrl3.checkResourceCollisions();
    await ctrl3.verifyPortAvailability();
    await expect(ctrl3.verifySecretStorageSecurity(VALID_OWNER_SID)).rejects.toThrowError(
      /SECRET_ACL_INHERITANCE_NOT_DISABLED/
    );
    expect(ctrl3.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 7: Simulated Container ID Format Validation
  // =========================================================================
  it("7. Simulated container ID format validation (CONTAINER_ID_FORMAT_INVALID)", async () => {
    const ctrl = createDefaultController();
    await ctrl.verifyApprovedEndpoint();
    await ctrl.verifyImageIdentity();
    await ctrl.checkResourceCollisions();
    await ctrl.verifyPortAvailability();
    await ctrl.verifySecretStorageSecurity(VALID_OWNER_SID);
    ctrl.planVolumeCreation();

    const shortReceipt: SimulatedContainerReceipt = {
      kind: "simulation_receipt",
      containerId: "short-id",
      createdAt: new Date().toISOString(),
    };

    expect(() => ctrl.planContainerLaunch(shortReceipt)).toThrowError(
      /CONTAINER_ID_FORMAT_INVALID/
    );
    expect(ctrl.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 8: Live Container Inspection Validation Failure
  // =========================================================================
  it("8. Live container inspection validation failure (CONTAINER_ID_MISMATCH)", async () => {
    const ctrl = createDefaultController();
    await ctrl.verifyApprovedEndpoint();
    await ctrl.verifyImageIdentity();
    await ctrl.checkResourceCollisions();
    await ctrl.verifyPortAvailability();
    await ctrl.verifySecretStorageSecurity(VALID_OWNER_SID);
    ctrl.planVolumeCreation();
    ctrl.planContainerLaunch(VALID_SIMULATED_RECEIPT);

    // Foreign inspection container ID
    const foreignInspection = createSampleValidInspection(
      VALID_RUN_ID,
      "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
    );

    expect(() => ctrl.evaluateContainerInspection(foreignInspection)).toThrowError(
      /CONTAINER_ID_MISMATCH/
    );
    expect(ctrl.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 9: Mount Volume Identity Mismatch
  // =========================================================================
  it("9. Mount volume identity mismatch (VOLUME_IDENTITY_MISMATCH)", async () => {
    const ctrl = createDefaultController();
    await ctrl.verifyApprovedEndpoint();
    await ctrl.verifyImageIdentity();
    await ctrl.checkResourceCollisions();
    await ctrl.verifyPortAvailability();
    await ctrl.verifySecretStorageSecurity(VALID_OWNER_SID);
    ctrl.planVolumeCreation();
    ctrl.planContainerLaunch(VALID_SIMULATED_RECEIPT);

    const sample = createSampleValidInspection(VALID_RUN_ID);
    const badMountInspection: DockerContainerInspection = {
      ...sample,
      mounts: [
        {
          type: "volume",
          name: "foreign_volume_name",
          destination: "/var/lib/postgresql/data",
          rw: true,
        },
        sample.mounts[1]!,
      ],
    };

    expect(() => ctrl.evaluateContainerInspection(badMountInspection)).toThrowError(
      /VOLUME_IDENTITY_MISMATCH/
    );
    expect(ctrl.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 10: Unexpected Extra Mounts
  // =========================================================================
  it("10. Unexpected extra mounts rejected (MOUNTS_COUNT_INVALID)", async () => {
    const ctrl = createDefaultController();
    await ctrl.verifyApprovedEndpoint();
    await ctrl.verifyImageIdentity();
    await ctrl.checkResourceCollisions();
    await ctrl.verifyPortAvailability();
    await ctrl.verifySecretStorageSecurity(VALID_OWNER_SID);
    ctrl.planVolumeCreation();
    ctrl.planContainerLaunch(VALID_SIMULATED_RECEIPT);

    const sample = createSampleValidInspection(VALID_RUN_ID);
    const extraMountInspection: DockerContainerInspection = {
      ...sample,
      mounts: [
        ...sample.mounts,
        {
          type: "bind",
          source: "C:/sensitive/data",
          destination: "/mnt/extra",
          rw: true,
        },
      ],
    };

    expect(() => ctrl.evaluateContainerInspection(extraMountInspection)).toThrowError(
      /MOUNTS_COUNT_INVALID/
    );
    expect(ctrl.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 11: Inspection Freshness Evaluation
  // =========================================================================
  it("11. Inspection freshness evaluation (isInspectionEvidenceFresh)", async () => {
    const ctrl = createDefaultController();
    expect(ctrl.isInspectionEvidenceFresh()).toBe(false);

    await runFullSimulatedProgression(ctrl);
    expect(ctrl.isInspectionEvidenceFresh(60000)).toBe(true);
    // Setting maxAge to -1 ms should evaluate to false (stale)
    expect(ctrl.isInspectionEvidenceFresh(-1)).toBe(false);
  });

  // =========================================================================
  // SCENARIO 12: Illegal Lifecycle Transitions
  // =========================================================================
  it("12. Illegal lifecycle transitions fail closed (ILLEGAL_LIFECYCLE_TRANSITION)", () => {
    const ctrl = createDefaultController();
    // Cannot evaluate inspection when initialized
    const inspection = createSampleValidInspection(VALID_RUN_ID);
    expect(() => ctrl.evaluateContainerInspection(inspection)).toThrowError(
      /ILLEGAL_LIFECYCLE_TRANSITION/
    );
    expect(ctrl.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 13: Premature Test Readiness Assessment
  // =========================================================================
  it("13. Premature test readiness assessment (CONTROLLER_NOT_READY)", () => {
    const ctrl = createDefaultController();
    expect(() => ctrl.assessTestReadiness(VALID_RUNNER_URL)).toThrowError(
      /CONTROLLER_NOT_READY/
    );
  });

  // =========================================================================
  // SCENARIO 14: Post-Teardown Test Readiness Assessment
  // =========================================================================
  it("14. Post-teardown test readiness assessment (TEARDOWN_ALREADY_STARTED)", async () => {
    const ctrl = createDefaultController();
    await runFullSimulatedProgression(ctrl);
    await ctrl.initiateTeardown();

    expect(() => ctrl.assessTestReadiness(VALID_RUNNER_URL)).toThrowError(
      /TEARDOWN_ALREADY_STARTED/
    );
  });

  // =========================================================================
  // SCENARIO 15: Wrong Cleanup Target on Container Stop Planning
  // =========================================================================
  it("15. Wrong cleanup target on container stop planning (WRONG_CLEANUP_TARGET)", async () => {
    const controls = createMockControls();
    const ctrl = createDefaultController(controls);
    await runFullSimulatedProgression(ctrl);
    await ctrl.initiateTeardown();

    // Container vanished before reinspection
    controls.containerInspection = undefined;

    await expect(ctrl.planContainerStop()).rejects.toThrowError(/WRONG_CLEANUP_TARGET/);
    expect(ctrl.state).toBe("partial_cleanup");
  });

  // =========================================================================
  // SCENARIO 16: Missing Ownership Evidence for Container Stop Planning
  // =========================================================================
  it("16. Missing ownership evidence for container stop planning (MISSING_OWNERSHIP_EVIDENCE)", async () => {
    const ctrl = createDefaultController();
    // Simulate failing before container created, then tearing down
    await ctrl.verifyApprovedEndpoint();
    await ctrl.initiateTeardown();

    await expect(ctrl.planContainerStop()).rejects.toThrowError(
      /MISSING_OWNERSHIP_EVIDENCE/
    );
    expect(ctrl.state).toBe("partial_cleanup");
  });

  // =========================================================================
  // SCENARIO 17: Startup Failure Path Transitions to startup_failed
  // =========================================================================
  it("17. Startup failure path transitions to startup_failed", async () => {
    const badPortControls = createMockControls({ portAvailable: false });
    const ctrl = createDefaultController(badPortControls);
    await ctrl.verifyApprovedEndpoint();
    await ctrl.verifyImageIdentity();
    await ctrl.checkResourceCollisions();

    await expect(ctrl.verifyPortAvailability()).rejects.toThrowError(/PORT_OCCUPIED/);
    expect(ctrl.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 18: Teardown Failure Path Transitions to teardown_failed
  // =========================================================================
  it("18. Teardown failure path transitions to teardown_failed on foreign container ID mismatch", async () => {
    const controls = createMockControls();
    const ctrl = createDefaultController(controls);
    await runFullSimulatedProgression(ctrl);
    await ctrl.initiateTeardown();

    // Reinspection returns a foreign container ID
    controls.containerInspection = createSampleValidInspection(
      VALID_RUN_ID,
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    );

    await expect(ctrl.planContainerStop()).rejects.toThrowError(
      /CONTAINER_ID_MISMATCH/
    );
    expect(ctrl.state).toBe("teardown_failed");
  });

  // =========================================================================
  // SCENARIO 19: Reused Resource Collision Detection
  // =========================================================================
  it("19. Reused resource collision detection rejects occupied container name", async () => {
    const collisionControls = createMockControls({
      containerByName: {
        id: VALID_CONTAINER_ID_64,
        name: `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${VALID_RUN_ID}`,
        running: false, // Even stopped containers cause collision
      },
    });
    const ctrl = createDefaultController(collisionControls);
    await ctrl.verifyApprovedEndpoint();
    await ctrl.verifyImageIdentity();

    await expect(ctrl.checkResourceCollisions()).rejects.toThrowError(
      /CONTAINER_NAME_COLLISION/
    );
    expect(ctrl.state).toBe("startup_failed");
  });

  // =========================================================================
  // SCENARIO 20: Identity Immutability
  // =========================================================================
  it("20. Identity immutability: identity and receipt objects are frozen", () => {
    const ctrl = createDefaultController();
    expect(Object.isFrozen(ctrl.identity)).toBe(true);
    expect(Reflect.set(ctrl.identity, "runId", "hacked-run-id")).toBe(false);
    expect(ctrl.identity.runId).toBe(VALID_RUN_ID);
  });

  // =========================================================================
  // SECTION VII: TEN FOCUSED REGRESSIONS (R3 AUDIT CORRECTIONS)
  // =========================================================================
  describe("Section VII: Ten Focused Regressions (R3 Audit Corrections)", () => {
    // Regression 1: Full stop identity mismatch
    it("Regression 1: Full stop identity mismatch fails closed via validateDockerContainerInspection", async () => {
      const controls = createMockControls();
      const ctrl = createDefaultController(controls);
      await runFullSimulatedProgression(ctrl);
      await ctrl.initiateTeardown();

      // Tamper image tag in container inspection
      const tampered = createSampleValidInspection(VALID_RUN_ID);
      controls.containerInspection = {
        ...tampered,
        image: "postgres:16-alpine", // Unauthorized image tag
      };

      await expect(ctrl.planContainerStop()).rejects.toThrowError(
        /IMAGE_TAG_UNAUTHORIZED/
      );
      expect(ctrl.state).toBe("teardown_failed");
    });

    // Regression 2: Full removal identity mismatch
    it("Regression 2: Full removal identity mismatch fails closed via validateDockerContainerInspection", async () => {
      const controls = createMockControls();
      const ctrl = createDefaultController(controls);
      await runFullSimulatedProgression(ctrl);
      await ctrl.initiateTeardown();
      await ctrl.planContainerStop();

      // Tamper port bindings in removal inspection
      const tampered = createSampleValidInspection(VALID_RUN_ID);
      controls.containerInspection = {
        ...tampered,
        portBindings: [
          {
            hostIp: "0.0.0.0", // Forbidden non-localhost host IP
            hostPort: EVIDENCE_TEST_ALLOWED_PORT,
            containerPort: "5432/tcp",
          },
        ],
      };

      await expect(ctrl.planContainerRemoval()).rejects.toThrowError(
        /PORT_BINDING_MISMATCH/
      );
      expect(ctrl.state).toBe("teardown_failed");
    });

    // Regression 3: Missing removal inspection
    it("Regression 3: Missing removal inspection fails closed without producing removal plan", async () => {
      const controls = createMockControls();
      const ctrl = createDefaultController(controls);
      await runFullSimulatedProgression(ctrl);
      await ctrl.initiateTeardown();
      await ctrl.planContainerStop();

      // Container inspection returns undefined for removal check
      controls.containerInspection = undefined;

      await expect(ctrl.planContainerRemoval()).rejects.toThrowError(
        /MISSING_REMOVAL_INSPECTION/
      );
      expect(ctrl.state).toBe("partial_cleanup");
    });

    // Regression 4: Missing expected owner SID
    it("Regression 4: Missing expected owner SID is rejected (SECRET_ACL_OWNER_SID_INVALID)", async () => {
      const ctrl = createDefaultController();
      await ctrl.verifyApprovedEndpoint();
      await ctrl.verifyImageIdentity();
      await ctrl.checkResourceCollisions();
      await ctrl.verifyPortAvailability();

      // Empty or invalid SID
      await expect(ctrl.verifySecretStorageSecurity("")).rejects.toThrowError(
        /SECRET_ACL_OWNER_SID_INVALID/
      );
      expect(ctrl.state).toBe("startup_failed");
    });

    // Regression 5: Incorrect expected owner SID
    it("Regression 5: Incorrect expected owner SID fails closed (SECRET_ACL_OWNER_MISMATCH)", async () => {
      const ctrl = createDefaultController();
      await ctrl.verifyApprovedEndpoint();
      await ctrl.verifyImageIdentity();
      await ctrl.checkResourceCollisions();
      await ctrl.verifyPortAvailability();

      const foreignSid = "S-1-5-21-9999999999-9999999999-9999999999-9999";
      await expect(ctrl.verifySecretStorageSecurity(foreignSid)).rejects.toThrowError(
        /SECRET_ACL_OWNER_MISMATCH/
      );
      expect(ctrl.state).toBe("startup_failed");
    });

    // Regression 6: Docker service accessibility explicitly false
    it("Regression 6: Docker service accessibility explicitly false fails closed (SECRET_ACL_DOCKER_INACCESSIBLE)", async () => {
      const controls = createMockControls({
        aclResult: {
          path: VALID_SECRET_DIR,
          exists: true,
          isDirectory: true,
          isSymbolicLink: false,
          isReparsePoint: false,
          isInheritanceDisabled: true,
          ownerSid: VALID_OWNER_SID,
          ownerName: "USER",
          explicitAccessEntries: [
            { identity: "USER", mask: "FullControl", type: "Allow" },
          ],
          unauthorizedGroupAccessDetected: false,
          dockerServiceAccountAccessible: false, // Inaccessible to Docker Desktop
          compliant: true,
        },
      });
      const ctrl = createDefaultController(controls);
      await ctrl.verifyApprovedEndpoint();
      await ctrl.verifyImageIdentity();
      await ctrl.checkResourceCollisions();
      await ctrl.verifyPortAvailability();

      await expect(ctrl.verifySecretStorageSecurity(VALID_OWNER_SID)).rejects.toThrowError(
        /SECRET_ACL_DOCKER_INACCESSIBLE/
      );
      expect(ctrl.state).toBe("startup_failed");
    });

    // Regression 7: Docker context isCurrent false
    it("Regression 7: Docker context isCurrent false fails closed (CONTEXT_NOT_CURRENT)", async () => {
      const controls = createMockControls({
        currentContext: {
          name: EXPECTED_DOCKER_CONTEXT,
          endpoint: EXPECTED_DOCKER_ENDPOINT,
          isCurrent: false, // Inactive context
        },
      });
      const ctrl = createDefaultController(controls);

      await expect(ctrl.verifyApprovedEndpoint()).rejects.toThrowError(
        /CONTEXT_NOT_CURRENT/
      );
      expect(ctrl.state).toBe("startup_failed");
    });

    // Regression 8: Missing or mismatched ownership labels on teardown
    it("Regression 8: Missing or mismatched ownership labels on teardown fails closed", async () => {
      const controls = createMockControls();
      const ctrl = createDefaultController(controls);
      await runFullSimulatedProgression(ctrl);
      await ctrl.initiateTeardown();

      // Mismatched run ID label in live inspection
      const sample = createSampleValidInspection(VALID_RUN_ID);
      controls.containerInspection = {
        ...sample,
        labels: {
          ...sample.labels,
          [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: "foreign-run-9999",
        },
      };

      await expect(ctrl.planContainerStop()).rejects.toThrowError(
        /LABEL_RUN_ID_MISMATCH/
      );
      expect(ctrl.state).toBe("teardown_failed");
    });

    // Regression 9: Unexpected data volume or secret mount on teardown
    it("Regression 9: Unexpected data volume or secret mount on teardown fails closed", async () => {
      const controls = createMockControls();
      const ctrl = createDefaultController(controls);
      await runFullSimulatedProgression(ctrl);
      await ctrl.initiateTeardown();

      // Extraneous mount detected during teardown
      const sample = createSampleValidInspection(VALID_RUN_ID);
      controls.containerInspection = {
        ...sample,
        mounts: [
          ...sample.mounts,
          {
            type: "bind",
            source: "C:/unauthorized/mount",
            destination: "/unauthorized",
            rw: true,
          },
        ],
      };

      await expect(ctrl.planContainerStop()).rejects.toThrowError(
        /MOUNTS_COUNT_INVALID/
      );
      expect(ctrl.state).toBe("teardown_failed");
    });

    // Regression 10: Simulation cannot claim physical secret deletion
    it("Regression 10: Simulation cannot claim physical secret deletion", async () => {
      const controls = createMockControls();
      const ctrl = createDefaultController(controls);
      await runFullSimulatedProgression(ctrl);
      await ctrl.initiateTeardown();
      await ctrl.planContainerStop();
      await ctrl.planContainerRemoval();
      await ctrl.planVolumeRemoval();
      ctrl.planSecretPurge();

      const result: PureAbsenceVerificationResult = await ctrl.verifyAbsenceOfResources();
      expect(result.kind).toBe("simulation_absence_only");
      expect(result.verified).toBe(true);
      expect(result.physicalSecretsPurgeVerified).toBe(false);
      expect(result.physicalExecutionAuthorized).toBe(false);
      expect(result.note).toContain("strictly deferred to P1B-P2");

      // Verify client factory remains hard-closed
      const factory = createDisposableEvidenceDatabaseClientFactory(VALID_RUNNER_URL);
      expect(() =>
        factory({
          url: VALID_RUNNER_URL,
          maxConnections: 1,
          idleTimeoutSeconds: 10,
          connectTimeoutSeconds: 5,
          prepare: false,
        })
      ).toThrowError(/EVIDENCE_PHYSICAL_CONTROLLER_REQUIRED/);
    });

    // Regression 11: Secret file not found fails closed (SECRET_FILE_NOT_FOUND)
    it("Regression 11: Secret file not found fails closed (SECRET_FILE_NOT_FOUND)", async () => {
      const controls = createMockControls({
        fileAclResult: {
          path: VALID_SECRET_FILE,
          exists: false,
          isDirectory: false,
          isSymbolicLink: false,
          isReparsePoint: false,
          isInheritanceDisabled: true,
          ownerSid: VALID_OWNER_SID,
          ownerName: "USER",
          explicitAccessEntries: [],
          unauthorizedGroupAccessDetected: false,
          dockerServiceAccountAccessible: true,
          compliant: false,
          diagnosticCode: "SECRET_FILE_NOT_FOUND",
        },
      });
      const ctrl = createDefaultController(controls);
      await ctrl.verifyApprovedEndpoint();
      await ctrl.verifyImageIdentity();
      await ctrl.checkResourceCollisions();
      await ctrl.verifyPortAvailability();

      await expect(ctrl.verifySecretStorageSecurity(VALID_OWNER_SID)).rejects.toThrowError(
        /SECRET_FILE_NOT_FOUND/
      );
      expect(ctrl.state).toBe("startup_failed");
    });

    // Regression 12: Secret file reparse point fails closed (SECRET_FILE_REPARSE_POINT_REJECTED)
    it("Regression 12: Secret file reparse point fails closed (SECRET_FILE_REPARSE_POINT_REJECTED)", async () => {
      const controls = createMockControls({
        fileAclResult: {
          path: VALID_SECRET_FILE,
          exists: true,
          isDirectory: false,
          isSymbolicLink: true,
          isReparsePoint: true,
          isInheritanceDisabled: true,
          ownerSid: VALID_OWNER_SID,
          ownerName: "USER",
          explicitAccessEntries: [
            { identity: "USER", mask: "FullControl", type: "Allow" },
          ],
          unauthorizedGroupAccessDetected: false,
          dockerServiceAccountAccessible: true,
          compliant: true,
        },
      });
      const ctrl = createDefaultController(controls);
      await ctrl.verifyApprovedEndpoint();
      await ctrl.verifyImageIdentity();
      await ctrl.checkResourceCollisions();
      await ctrl.verifyPortAvailability();

      await expect(ctrl.verifySecretStorageSecurity(VALID_OWNER_SID)).rejects.toThrowError(
        /SECRET_FILE_REPARSE_POINT_REJECTED/
      );
      expect(ctrl.state).toBe("startup_failed");
    });

    // Regression 13: Secret file unauthorized group access fails closed (SECRET_FILE_UNAUTHORIZED_GROUP)
    it("Regression 13: Secret file unauthorized group access fails closed (SECRET_FILE_UNAUTHORIZED_GROUP)", async () => {
      const controls = createMockControls({
        fileAclResult: {
          path: VALID_SECRET_FILE,
          exists: true,
          isDirectory: false,
          isSymbolicLink: false,
          isReparsePoint: false,
          isInheritanceDisabled: true,
          ownerSid: VALID_OWNER_SID,
          ownerName: "USER",
          explicitAccessEntries: [
            { identity: "USER", mask: "FullControl", type: "Allow" },
          ],
          unauthorizedGroupAccessDetected: true,
          dockerServiceAccountAccessible: true,
          compliant: false,
        },
      });
      const ctrl = createDefaultController(controls);
      await ctrl.verifyApprovedEndpoint();
      await ctrl.verifyImageIdentity();
      await ctrl.checkResourceCollisions();
      await ctrl.verifyPortAvailability();

      await expect(ctrl.verifySecretStorageSecurity(VALID_OWNER_SID)).rejects.toThrowError(
        /SECRET_FILE_UNAUTHORIZED_GROUP/
      );
      expect(ctrl.state).toBe("startup_failed");
    });

    // Regression 14: Secret file owner mismatch fails closed (SECRET_FILE_OWNER_MISMATCH)
    it("Regression 14: Secret file owner mismatch fails closed (SECRET_FILE_OWNER_MISMATCH)", async () => {
      const foreignSid = "S-1-5-21-9999999999-9999999999-9999999999-9999";
      const controls = createMockControls({
        fileAclResult: {
          path: VALID_SECRET_FILE,
          exists: true,
          isDirectory: false,
          isSymbolicLink: false,
          isReparsePoint: false,
          isInheritanceDisabled: true,
          ownerSid: foreignSid,
          ownerName: "ATTACKER",
          explicitAccessEntries: [
            { identity: "ATTACKER", mask: "FullControl", type: "Allow" },
          ],
          unauthorizedGroupAccessDetected: false,
          dockerServiceAccountAccessible: true,
          compliant: true,
        },
      });
      const ctrl = createDefaultController(controls);
      await ctrl.verifyApprovedEndpoint();
      await ctrl.verifyImageIdentity();
      await ctrl.checkResourceCollisions();
      await ctrl.verifyPortAvailability();

      await expect(ctrl.verifySecretStorageSecurity(VALID_OWNER_SID)).rejects.toThrowError(
        /SECRET_FILE_OWNER_MISMATCH/
      );
      expect(ctrl.state).toBe("startup_failed");
    });

    // Regression 15: secretFileName validation rejects path traversal, colons, Windows reserved names
    it("Regression 15: secretFileName validation rejects dangerous paths and reserved names", () => {
      expect(() => validateSecretFileName("../pass.txt")).toThrowError(/SECRET_FILE_NAME_PATH_SEPARATOR/);
      expect(() => validateSecretFileName("/pass.txt")).toThrowError(/SECRET_FILE_NAME_PATH_SEPARATOR/);
      expect(() => validateSecretFileName("C:/pass.txt")).toThrowError(/SECRET_FILE_NAME_PATH_SEPARATOR/);
      expect(() => validateSecretFileName("pass:stream")).toThrowError(/SECRET_FILE_NAME_COLON_REJECTED/);
      expect(() => validateSecretFileName("CON.txt")).toThrowError(/SECRET_FILE_NAME_RESERVED/);
      expect(() => validateSecretFileName("AUX")).toThrowError(/SECRET_FILE_NAME_RESERVED/);
      expect(() => validateSecretFileName("..")).toThrowError(/SECRET_FILE_NAME_TRAVERSAL/);
      expect(() => validateSecretFileName(".")).toThrowError(/SECRET_FILE_NAME_TRAVERSAL/);
      expect(() => validateSecretFileName("")).toThrowError(/SECRET_FILE_NAME_EMPTY/);
      expect(() => validateSecretFileName("  ")).toThrowError(/SECRET_FILE_NAME_EMPTY/);
      expect(() => validateSecretFileName("pass.txt ")).toThrowError(/SECRET_FILE_NAME_INVALID/);

      // Valid names
      expect(validateSecretFileName("pg_admin_password.txt")).toBe("pg_admin_password.txt");
      expect(validateSecretFileName("custom_secret.key")).toBe("custom_secret.key");

      // Controller rejects invalid secretFileName at construction
      const deps = createMockDependencies(createMockControls());
      expect(
        () =>
          new DisposableDockerController(
            {
              runId: VALID_RUN_ID,
              immutableImageId: VALID_IMAGE_ID_SHA256,
              secretDirectoryPath: VALID_SECRET_DIR,
              secretFileName: "../traversal.txt",
            },
            deps
          )
      ).toThrowError(/SECRET_FILE_NAME_PATH_SEPARATOR/);
    });

    // Regression 16: Windows ACL inspection result with omitted isReparsePoint or isSymbolicLink fails closed
    it("Regression 16: Windows ACL inspection result with omitted isReparsePoint or isSymbolicLink fails closed", async () => {
      // 16a. Directory ACL incomplete
      const baseDirAcl = {
        path: VALID_SECRET_DIR,
        exists: true,
        isDirectory: true,
        isSymbolicLink: false,
        isReparsePoint: false,
        isInheritanceDisabled: true,
        ownerSid: VALID_OWNER_SID,
        ownerName: "USER",
        explicitAccessEntries: [
          { identity: "USER", mask: "FullControl", type: "Allow" as const },
        ],
        unauthorizedGroupAccessDetected: false,
        dockerServiceAccountAccessible: true,
        compliant: true,
      };
      Reflect.deleteProperty(baseDirAcl, "isReparsePoint");

      const incompleteDirControls = createMockControls({
        aclResult: baseDirAcl,
      });
      const ctrl1 = createDefaultController(incompleteDirControls);
      await ctrl1.verifyApprovedEndpoint();
      await ctrl1.verifyImageIdentity();
      await ctrl1.checkResourceCollisions();
      await ctrl1.verifyPortAvailability();
      await expect(ctrl1.verifySecretStorageSecurity(VALID_OWNER_SID)).rejects.toThrowError(
        /SECRET_DIR_INCOMPLETE_RESULT/
      );
      expect(ctrl1.state).toBe("startup_failed");

      // 16b. File ACL incomplete
      const baseFileAcl = {
        path: VALID_SECRET_FILE,
        exists: true,
        isDirectory: false,
        isSymbolicLink: false,
        isReparsePoint: false,
        isInheritanceDisabled: true,
        ownerSid: VALID_OWNER_SID,
        ownerName: "USER",
        explicitAccessEntries: [
          { identity: "USER", mask: "FullControl", type: "Allow" as const },
        ],
        unauthorizedGroupAccessDetected: false,
        dockerServiceAccountAccessible: true,
        compliant: true,
      };
      Reflect.deleteProperty(baseFileAcl, "isSymbolicLink");

      const incompleteFileControls = createMockControls({
        fileAclResult: baseFileAcl,
      });
      const ctrl2 = createDefaultController(incompleteFileControls);
      await ctrl2.verifyApprovedEndpoint();
      await ctrl2.verifyImageIdentity();
      await ctrl2.checkResourceCollisions();
      await ctrl2.verifyPortAvailability();
      await expect(ctrl2.verifySecretStorageSecurity(VALID_OWNER_SID)).rejects.toThrowError(
        /SECRET_FILE_INCOMPLETE_RESULT/
      );
      expect(ctrl2.state).toBe("startup_failed");
    });

    // Regression 17: Mock without configured fileAclResult throws explicit configuration defect rather than fabricating positive evidence
    it("Regression 17: Mock without configured fileAclResult throws explicit configuration defect", async () => {
      const controls = createMockControls();
      controls.fileAclResult = undefined; // Intentionally unconfigured

      const deps = createMockDependencies(controls);
      const ctrl = new DisposableDockerController(
        {
          runId: VALID_RUN_ID,
          immutableImageId: VALID_IMAGE_ID_SHA256,
          secretDirectoryPath: VALID_SECRET_DIR,
        },
        deps
      );
      await ctrl.verifyApprovedEndpoint();
      await ctrl.verifyImageIdentity();
      await ctrl.checkResourceCollisions();
      await ctrl.verifyPortAvailability();

      await expect(ctrl.verifySecretStorageSecurity(VALID_OWNER_SID)).rejects.toThrowError(
        /Test mock configuration defect: fileAclResult is required but not configured/
      );
      expect(ctrl.state).toBe("startup_failed");
      expect(ctrl.preflightChecklist.secretStorageVerified).toBe(false);
    });

    // Regression 18: Dependency inspector exception transitions controller to startup_failed and invalidates accreditation
    it("Regression 18: Dependency inspector exception transitions controller to startup_failed and invalidates accreditation", async () => {
      const controls = createMockControls();

      // Force docker.getCurrentContext to reject
      const failingDocker: DockerMetadataReader = {
        getCurrentContext: async () => {
          throw new Error("Docker pipe connection refused: daemon unreachable");
        },
        inspectImage: async () => controls.imageInfo,
        findContainerByName: async () => undefined,
        findVolumeByName: async () => undefined,
        inspectContainerById: async () => controls.containerInspection,
      };

      const failingCtrl = new DisposableDockerController(
        {
          runId: VALID_RUN_ID,
          immutableImageId: VALID_IMAGE_ID_SHA256,
          secretDirectoryPath: VALID_SECRET_DIR,
        },
        {
          docker: failingDocker,
          portProbe: { isPortAvailable: async () => true },
          aclValidator: {
            inspectDirectoryAcl: async () => controls.aclResult,
            inspectFileAcl: async () => controls.fileAclResult!,
          },
        }
      );

      await expect(failingCtrl.verifyApprovedEndpoint()).rejects.toThrowError(
        /Docker pipe connection refused/
      );
      expect(failingCtrl.state).toBe("startup_failed");
      expect(failingCtrl.preflightChecklist.endpointVerified).toBe(false);
      expect(() => failingCtrl.assertPreflightComplete()).toThrowError(/PREFLIGHT_INCOMPLETE/);
    });

    // Regression 19: Re-inspection failure after prior successful verification invalidates accreditation and transitions to startup_failed
    it("Regression 19: Re-inspection failure after prior successful verification invalidates accreditation", async () => {
      let imageLookupSucceeds = true;
      const controls = createMockControls();

      const mutableDocker: DockerMetadataReader = {
        getCurrentContext: async () => controls.currentContext,
        inspectImage: async () => {
          if (!imageLookupSucceeds) {
            throw new Error("Image inspect socket timed out");
          }
          return controls.imageInfo;
        },
        findContainerByName: async () => undefined,
        findVolumeByName: async () => undefined,
        inspectContainerById: async () => controls.containerInspection,
      };

      const ctrl = new DisposableDockerController(
        {
          runId: VALID_RUN_ID,
          immutableImageId: VALID_IMAGE_ID_SHA256,
          secretDirectoryPath: VALID_SECRET_DIR,
        },
        {
          docker: mutableDocker,
          portProbe: { isPortAvailable: async () => true },
          aclValidator: {
            inspectDirectoryAcl: async () => controls.aclResult,
            inspectFileAcl: async () => controls.fileAclResult!,
          },
        }
      );

      // First run passes
      await ctrl.verifyImageIdentity();
      expect(ctrl.preflightChecklist.imageVerified).toBe(true);
      expect(ctrl.state).toBe("initialized");

      // Second run fails
      imageLookupSucceeds = false;
      await expect(ctrl.verifyImageIdentity()).rejects.toThrowError(/Image inspect socket timed out/);
      expect(ctrl.preflightChecklist.imageVerified).toBe(false);
      expect(ctrl.state).toBe("startup_failed");
    });

    // Regression 20: Diagnostic observer onTransition throwing exception does not impede lifecycle transition
    it("Regression 20: Diagnostic observer onTransition throwing does not impede state transition", async () => {
      const controls = createMockControls();
      const faultyObserver: LifecycleDiagnosticsObserver = {
        onTransition: () => {
          throw new Error("Telemetry observer transport timeout");
        },
        onError: () => {},
      };

      const ctrl = new DisposableDockerController(
        {
          runId: VALID_RUN_ID,
          immutableImageId: VALID_IMAGE_ID_SHA256,
          secretDirectoryPath: VALID_SECRET_DIR,
        },
        {
          ...createMockDependencies(controls),
          diagnostics: faultyObserver,
        }
      );

      await ctrl.verifyApprovedEndpoint();
      await ctrl.verifyImageIdentity();
      await ctrl.checkResourceCollisions();
      await ctrl.verifyPortAvailability();

      // Transition to secret_prepared must succeed despite faulty observer
      await ctrl.verifySecretStorageSecurity(VALID_OWNER_SID);
      expect(ctrl.state).toBe("secret_prepared");
      expect(ctrl.preflightChecklist.secretStorageVerified).toBe(true);
    });

    // Regression 21: Diagnostic observer onError throwing exception does not impede startup_failed transition
    it("Regression 21: Diagnostic observer onError throwing does not impede startup_failed transition", async () => {
      const controls = createMockControls();
      const faultyObserver: LifecycleDiagnosticsObserver = {
        onTransition: () => {},
        onError: () => {
          throw new Error("Telemetry error pipeline crash");
        },
      };

      const ctrl = new DisposableDockerController(
        {
          runId: VALID_RUN_ID,
          immutableImageId: VALID_IMAGE_ID_SHA256,
          secretDirectoryPath: VALID_SECRET_DIR,
        },
        {
          ...createMockDependencies(controls),
          diagnostics: faultyObserver,
        }
      );

      // Recording failure must transition to startup_failed without uncaught observer exception
      ctrl.recordBootstrapFailure(new Error("Database connection dropped"));
      expect(ctrl.state).toBe("startup_failed");
    });

    // Regression 22: countBootstrapSqlStatements accurately counts statements across dollar quotes and comments
    it("Regression 22: countBootstrapSqlStatements accurately counts statements across dollar quotes and comments", () => {
      const sqlWithDoBlock = `
        -- Header comment
        CREATE SCHEMA IF NOT EXISTS "s1";
        DO $$
        BEGIN
          PERFORM 1;
          PERFORM 2;
        END $$;
        CREATE TABLE "s1"."t1" ("id" int);
      `;
      expect(countBootstrapSqlStatements(sqlWithDoBlock)).toBe(3);

      const sqlWithDoubleQuotes = `
        CREATE TABLE "my;schema"."my;table" ("id" int);
        INSERT INTO "my;schema"."my;table" VALUES (1);
      `;
      expect(countBootstrapSqlStatements(sqlWithDoubleQuotes)).toBe(2);

      const emptySql = "   ";
      expect(countBootstrapSqlStatements(emptySql)).toBe(0);
    });
  });
});
