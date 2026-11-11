import crypto from "node:crypto";
import { describe, it, expect, vi } from "vitest";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  type DockerVolumeInspection,
} from "./helpers/jurisprudence-evidence-docker-controller";
import {
  EVIDENCE_TEST_ALLOWED_HOST,
  EVIDENCE_TEST_ALLOWED_PORT,
  EVIDENCE_TEST_ALLOWED_PORT_NUM,
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_DOCKER_IMAGE,
  EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX,
  EVIDENCE_TEST_DOCKER_VOLUME_PREFIX,
  EVIDENCE_TEST_DOCKER_LABEL_RUN_ID,
  EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB,
  EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT,
  EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION,
  type DockerContainerInspection,
} from "./helpers/jurisprudence-evidence-test-harness";
import {
  AUTHORIZATION_SCHEMA_VERSION,
  AUTHORIZED_OPERATION_TYPES,
  OperatorAuthorizer,
  InMemoryDispatchClaimLedger,
  OperatorAuthorizationError,
  LedgerStorageError,
  type AuthorizationSessionGrantPayload,
  type DispatchClaim,
  type InMemoryDispatchClaimLedgerStorage,
  type SignedAuthorizationSessionGrant,
  type VerifiedAuthorizationSession,
} from "./helpers/jurisprudence-evidence-operator-authorizer";
import {
  EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE,
  EVIDENCE_DOCKER_HARNESS_VERSION_VALUE,
  EVIDENCE_DOCKER_POSTGRES_DATA_MOUNT_DEST,
  EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST,
  buildDockerMutationCommandSpec,
} from "./helpers/jurisprudence-evidence-docker-mutation-contract";
import {
  MockDockerMutationDispatcher,
  createDeclarativeMockDockerSimulation,
  getMockSimulationTelemetry,
  computeMutationCommandSpecDigest,
  deriveOperationScopeFromCommandSpec,
  type DeclarativeMockDockerScenario,
  type DeclarativePostMutationAnomaly,
  type MockDockerSimulationEngine,
  type SingleUseDispatchCapability,
} from "./helpers/jurisprudence-evidence-docker-mutation-dispatcher";

// =========================================================================
// TEST FIXTURES & CRYPTOGRAPHIC HELPERS
// =========================================================================

const TEST_RUN_ID = "run_20261111_disp01";
const TEST_VOLUME_NAME = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${TEST_RUN_ID}`;
const TEST_CONTAINER_NAME = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${TEST_RUN_ID}`;
const TEST_CONTAINER_ID =
  "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const TEST_IMAGE_DIGEST =
  "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_DAEMON_SERVER_ID = "DOCKER-ENGINE-LOCAL-WIN-0001";
const TEST_SECRET_FILE_PATH =
  "C:/Temp/buholex_secrets_disp01/pg_admin_password.txt";
const TEST_CREATED_AT = "2026-11-11T05:00:00.000Z";
const TEST_KEY_ID = "operator_ed25519_key_01";

interface TestAuthEnvironment {
  readonly authorizer: OperatorAuthorizer;
  readonly ledger: InMemoryDispatchClaimLedger;
  readonly session: VerifiedAuthorizationSession;
  readonly setCurrentTime: (iso: string) => void;
  readonly revokeIdentifier: (id: string) => void;
  readonly signCustomGrant: (
    overrides?: Partial<AuthorizationSessionGrantPayload>
  ) => SignedAuthorizationSessionGrant;
}

interface DeferredSignal {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function createDeferredSignal(): DeferredSignal {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function createTestAuthEnvironment(
  storage?: InMemoryDispatchClaimLedgerStorage,
  grantOverrides?: Partial<AuthorizationSessionGrantPayload>
): Promise<TestAuthEnvironment> {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  let currentNow = new Date("2026-11-11T05:01:00.000Z");
  const revokedIds = new Set<string>();

  const authorizer = new OperatorAuthorizer({
    trustStore: {
      getPublicKey(keyId: string) {
        return keyId === TEST_KEY_ID ? publicKey : undefined;
      },
    },
    revocationRegistry: {
      isRevoked(id: string) {
        return revokedIds.has(id);
      },
    },
    getNow: () => currentNow,
  });

  const signCustomGrant = (
    overrides?: Partial<AuthorizationSessionGrantPayload>
  ): SignedAuthorizationSessionGrant => {
    const payload: AuthorizationSessionGrantPayload = {
      schemaVersion: AUTHORIZATION_SCHEMA_VERSION,
      ticketId: crypto.randomUUID(),
      sessionId: crypto.randomUUID(),
      runId: TEST_RUN_ID,
      operatorIdentity: "operator@buholex.local",
      targetDaemonServerId: TEST_DAEMON_SERVER_ID,
      targetDockerContext: EXPECTED_DOCKER_CONTEXT,
      targetDockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
      targetImmutableImageDigest: TEST_IMAGE_DIGEST,
      targetHostIp: EVIDENCE_TEST_ALLOWED_HOST,
      targetHostPort: EVIDENCE_TEST_ALLOWED_PORT_NUM,
      targetDatabaseName: EVIDENCE_TEST_ALLOWED_DATABASE,
      permittedOperations: [...AUTHORIZED_OPERATION_TYPES],
      issuedAt: "2026-11-11T05:00:00.000Z",
      provisioningExpiresAt: "2026-11-11T05:09:00.000Z",
      cleanupGracePeriodExpiresAt: "2026-11-11T05:24:00.000Z",
      sessionNonce: "0123456789abcdef0123456789abcdef0123456789abcdef",
      ...overrides,
    };

    const payloadJson = JSON.stringify(payload);
    const signatureHex = crypto
      .sign(null, Buffer.from(payloadJson, "utf8"), privateKey)
      .toString("hex");

    return {
      payloadJson,
      keyId: TEST_KEY_ID,
      signatureHex,
    };
  };

  const signedGrant = signCustomGrant(grantOverrides);
  const session = await authorizer.verifySessionGrant(signedGrant);
  const ledger = new InMemoryDispatchClaimLedger(authorizer, storage);

  return {
    authorizer,
    ledger,
    session,
    setCurrentTime(iso: string) {
      currentNow = new Date(iso);
    },
    revokeIdentifier(id: string) {
      revokedIds.add(id);
    },
    signCustomGrant,
  };
}

function buildBaseScenario(
  overrides?: Partial<DeclarativeMockDockerScenario>
): DeclarativeMockDockerScenario {
  return {
    daemon: {
      serverId: TEST_DAEMON_SERVER_ID,
      serverVersion: "27.3.1",
      os: "linux",
      architecture: "x86_64",
      contextName: EXPECTED_DOCKER_CONTEXT,
      endpoint: EXPECTED_DOCKER_ENDPOINT,
      isAmbientCurrent: true,
    },
    images: [
      {
        tag: EVIDENCE_TEST_DOCKER_IMAGE,
        id: TEST_IMAGE_DIGEST,
        repoTags: [EVIDENCE_TEST_DOCKER_IMAGE],
      },
    ],
    initialVolumes: [],
    initialContainers: [],
    steps: [
      { kind: "deterministic_success", expectedOperationType: "CREATE_VOLUME" },
      {
        kind: "deterministic_success",
        expectedOperationType: "RUN_CONTAINER",
        generatedContainerId: TEST_CONTAINER_ID,
      },
      { kind: "deterministic_success", expectedOperationType: "STOP_CONTAINER" },
      { kind: "deterministic_success", expectedOperationType: "REMOVE_CONTAINER" },
      { kind: "deterministic_success", expectedOperationType: "REMOVE_VOLUME" },
    ],
    ...overrides,
  };
}

function buildValidOwnedVolume(runId: string = TEST_RUN_ID): DockerVolumeInspection {
  return {
    name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`,
    driver: "local",
    labels: {
      [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: runId,
      [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]:
        EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE,
      [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
      [EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT]: TEST_CREATED_AT,
    },
  };
}

function buildValidOwnedContainer(
  running: boolean,
  runId: string = TEST_RUN_ID,
  containerId: string = TEST_CONTAINER_ID
): DockerContainerInspection {
  return {
    id: containerId,
    name: `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${runId}`,
    image: EVIDENCE_TEST_DOCKER_IMAGE,
    imageId: TEST_IMAGE_DIGEST,
    running,
    labels: {
      [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: runId,
      [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]:
        EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE,
      [EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT]: String(
        EVIDENCE_TEST_ALLOWED_PORT_NUM
      ),
      [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
      [EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT]: TEST_CREATED_AT,
      [EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION]:
        EVIDENCE_DOCKER_HARNESS_VERSION_VALUE,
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
        name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`,
        destination: EVIDENCE_DOCKER_POSTGRES_DATA_MOUNT_DEST,
        rw: true,
      },
      {
        type: "bind",
        source: TEST_SECRET_FILE_PATH,
        destination: EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST,
        rw: false,
      },
    ],
  };
}

function buildAllFiveCommandSpecs(runId: string = TEST_RUN_ID) {
  const volumeName = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`;
  const containerName = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${runId}`;

  const createVolume = buildDockerMutationCommandSpec({
    operationType: "CREATE_VOLUME",
    signedRunId: runId,
    volumeName,
    createdAt: TEST_CREATED_AT,
  });

  const runContainer = buildDockerMutationCommandSpec({
    operationType: "RUN_CONTAINER",
    signedRunId: runId,
    containerName,
    volumeName,
    immutableImageDigest: TEST_IMAGE_DIGEST,
    secretFilePath: TEST_SECRET_FILE_PATH,
    createdAt: TEST_CREATED_AT,
  });

  const stopContainer = buildDockerMutationCommandSpec({
    operationType: "STOP_CONTAINER",
    signedRunId: runId,
    containerId: TEST_CONTAINER_ID,
    containerName,
  });

  const removeContainer = buildDockerMutationCommandSpec({
    operationType: "REMOVE_CONTAINER",
    signedRunId: runId,
    containerId: TEST_CONTAINER_ID,
    containerName,
  });

  const removeVolume = buildDockerMutationCommandSpec({
    operationType: "REMOVE_VOLUME",
    signedRunId: runId,
    volumeName,
  });

  return {
    createVolume,
    runContainer,
    stopContainer,
    removeContainer,
    removeVolume,
  };
}

// =========================================================================
// TEST SUITE
// =========================================================================

describe("EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I2-P2-I2-I1 — Closed Declarative Mock Mutation Dispatcher", () => {
  describe("1. Full 5-Operation Lifecycle & Post-Dispatch State Verification", () => {
    it("executes CREATE_VOLUME -> RUN_CONTAINER -> STOP_CONTAINER -> REMOVE_CONTAINER -> REMOVE_VOLUME end-to-end with verified state transitions", async () => {
      const { authorizer, ledger, session } = await createTestAuthEnvironment();
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });

      const specs = buildAllFiveCommandSpecs();

      // 1. CREATE_VOLUME
      const capCreateVol = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });
      expect(dispatcher.getCapabilityState(capCreateVol)).toBe("ISSUED");
      expect("transitionAuthority" in capCreateVol).toBe(false);
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);

      const resCreateVol = await dispatcher.executeMutationWithCapability({
        capability: capCreateVol,
        session,
        commandSpec: specs.createVolume,
      });
      expect(dispatcher.getCapabilityState(capCreateVol)).toBe("CONSUMED");
      expect(resCreateVol.claim.status).toBe("SUCCEEDED");
      expect(resCreateVol.classification.category).toBe(
        "CONFIRMED_SUCCESS_CANDIDATE"
      );
      expect(resCreateVol.mutationInvocationCountDelta).toBe(1);
      expect(getMockSimulationTelemetry(engine).currentVolumes).toHaveLength(1);

      // 2. RUN_CONTAINER
      const capRun = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.runContainer,
        resourceGeneration: 1,
      });
      const resRun = await dispatcher.executeMutationWithCapability({
        capability: capRun,
        session,
        commandSpec: specs.runContainer,
      });
      expect(resRun.claim.status).toBe("SUCCEEDED");
      expect(resRun.verifiedContainerId).toBe(TEST_CONTAINER_ID);
      expect(getMockSimulationTelemetry(engine).currentContainers).toHaveLength(1);
      expect(getMockSimulationTelemetry(engine).currentContainers[0]?.running).toBe(
        true
      );

      // 3. STOP_CONTAINER
      const capStop = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.stopContainer,
        resourceGeneration: 1,
      });
      const resStop = await dispatcher.executeMutationWithCapability({
        capability: capStop,
        session,
        commandSpec: specs.stopContainer,
      });
      expect(resStop.claim.status).toBe("SUCCEEDED");
      expect(getMockSimulationTelemetry(engine).currentContainers[0]?.running).toBe(
        false
      );

      // 4. REMOVE_CONTAINER
      const capRmContainer = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.removeContainer,
        resourceGeneration: 1,
      });
      const resRmContainer = await dispatcher.executeMutationWithCapability({
        capability: capRmContainer,
        session,
        commandSpec: specs.removeContainer,
      });
      expect(resRmContainer.claim.status).toBe("SUCCEEDED");
      expect(getMockSimulationTelemetry(engine).currentContainers).toHaveLength(0);

      // 5. REMOVE_VOLUME
      const capRmVol = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.removeVolume,
        resourceGeneration: 1,
      });
      const resRmVol = await dispatcher.executeMutationWithCapability({
        capability: capRmVol,
        session,
        commandSpec: specs.removeVolume,
      });
      expect(resRmVol.claim.status).toBe("SUCCEEDED");
      expect(getMockSimulationTelemetry(engine).currentVolumes).toHaveLength(0);

      const finalTelemetry = getMockSimulationTelemetry(engine);
      expect(finalTelemetry.mutationInvocationCount).toBe(5);
      expect(finalTelemetry.recordedOperations).toEqual([
        "CREATE_VOLUME",
        "RUN_CONTAINER",
        "STOP_CONTAINER",
        "REMOVE_CONTAINER",
        "REMOVE_VOLUME",
      ]);

      const allClaims = await ledger.listClaims(session.grant.sessionId);
      expect(allClaims).toHaveLength(5);
      expect(allClaims.every((c) => c.status === "SUCCEEDED")).toBe(true);
    });
  });

  describe("2. Closed Declarative Simulator Input & Provenance Validation", () => {
    it("rejects forged or cloned simulation engines not registered in module-private WeakMap", async () => {
      const { authorizer, ledger } = await createTestAuthEnvironment();
      const realEngine = createDeclarativeMockDockerSimulation(buildBaseScenario());

      const forgedEngine: MockDockerSimulationEngine = Object.freeze({
        ...realEngine,
      });

      expect(
        () =>
          new MockDockerMutationDispatcher({
            authorizer,
            ledger,
            simulationEngine: forgedEngine,
          })
      ).toThrowError(
        expect.objectContaining({
          diagnosticCode: "UNTRUSTED_SIMULATION_ENGINE",
        })
      );

      expect(() => getMockSimulationTelemetry(forgedEngine)).toThrowError(
        expect.objectContaining({
          diagnosticCode: "UNTRUSTED_SIMULATION_ENGINE",
        })
      );
    });

    it("rejects functions anywhere in declarative scenario input", () => {
      const base = buildBaseScenario();
      const withFunction = {
        ...base,
        maliciousCallback: () => "side-effect",
      };

      expect(() => createDeclarativeMockDockerSimulation(withFunction)).toThrowError(
        expect.objectContaining({
          diagnosticCode: "SCENARIO_FUNCTION_PROHIBITED",
        })
      );
    });

    it("rejects getters and setters without invoking the getter", () => {
      let getterInvoked = false;
      const base = buildBaseScenario();
      const maliciousDaemon: Record<string, unknown> = {
        ...base.daemon,
      };
      Object.defineProperty(maliciousDaemon, "serverId", {
        enumerable: true,
        get() {
          getterInvoked = true;
          return TEST_DAEMON_SERVER_ID;
        },
      });

      expect(() =>
        createDeclarativeMockDockerSimulation({
          ...base,
          daemon: maliciousDaemon,
        })
      ).toThrowError(
        expect.objectContaining({
          diagnosticCode: "SCENARIO_ACCESSOR_PROHIBITED",
        })
      );
      expect(getterInvoked).toBe(false);
    });

    it("rejects symbol properties, proxies, non-plain prototypes, and unexpected keys", () => {
      const base = buildBaseScenario();

      // 1. Symbol key
      const symObj: Record<PropertyKey, unknown> = { ...base };
      symObj[Symbol("secret")] = "hidden";
      expect(() => createDeclarativeMockDockerSimulation(symObj)).toThrowError(
        expect.objectContaining({
          diagnosticCode: "SCENARIO_SYMBOL_PROHIBITED",
        })
      );

      // 2. Proxy
      const proxiedScenario = new Proxy(base, {});
      expect(() =>
        createDeclarativeMockDockerSimulation(proxiedScenario)
      ).toThrowError(
        expect.objectContaining({
          diagnosticCode: "INVALID_SCENARIO_STRUCTURE",
        })
      );

      // 3. Non-plain prototype (class instance)
      class CustomDaemon {
        serverId = TEST_DAEMON_SERVER_ID;
      }
      expect(() =>
        createDeclarativeMockDockerSimulation({
          ...base,
          daemon: new CustomDaemon(),
        })
      ).toThrowError(
        expect.objectContaining({
          diagnosticCode: "SCENARIO_NON_PLAIN_OBJECT_PROHIBITED",
        })
      );

      // 4. Unexpected property in strict schema
      expect(() =>
        createDeclarativeMockDockerSimulation({
          ...base,
          daemon: {
            ...base.daemon,
            unexpectedField: "value",
          },
        })
      ).toThrowError(
        expect.objectContaining({
          diagnosticCode: "INVALID_SCENARIO_STRUCTURE",
        })
      );

      // 5. Malformed image digest in scenario
      expect(() =>
        createDeclarativeMockDockerSimulation({
          ...base,
          images: [
            {
              tag: EVIDENCE_TEST_DOCKER_IMAGE,
              id: "sha256:not-a-64-hex-digest",
              repoTags: [EVIDENCE_TEST_DOCKER_IMAGE],
            },
          ],
        })
      ).toThrowError(
        expect.objectContaining({
          diagnosticCode: "INVALID_SCENARIO_STRUCTURE",
        })
      );
    });

    it("isolates module-private state from caller mutations after scenario enrollment", async () => {
      const { authorizer, ledger, session } = await createTestAuthEnvironment();
      const mutableDaemon: {
        serverId: string;
        serverVersion: string;
        os: string;
        architecture: string;
        contextName: string;
        endpoint: string;
        isAmbientCurrent: boolean;
      } = {
        serverId: TEST_DAEMON_SERVER_ID,
        serverVersion: "27.3.1",
        os: "linux",
        architecture: "x86_64",
        contextName: EXPECTED_DOCKER_CONTEXT,
        endpoint: EXPECTED_DOCKER_ENDPOINT,
        isAmbientCurrent: true,
      };
      const mutableImages = [
        {
          tag: EVIDENCE_TEST_DOCKER_IMAGE,
          id: TEST_IMAGE_DIGEST,
          repoTags: [EVIDENCE_TEST_DOCKER_IMAGE],
        },
      ];
      const mutableSteps = [
        {
          kind: "deterministic_success" as const,
          expectedOperationType: "CREATE_VOLUME" as const,
        },
      ];

      const engine = createDeclarativeMockDockerSimulation({
        daemon: mutableDaemon,
        images: mutableImages,
        steps: mutableSteps,
      });

      // Mutate caller-owned objects after enrollment
      mutableDaemon.serverId = "COMPROMISED-SERVER-ID";
      mutableDaemon.contextName = "default";
      mutableImages.length = 0;
      mutableSteps.length = 0;

      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });
      const specs = buildAllFiveCommandSpecs();

      const cap = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });
      const res = await dispatcher.executeMutationWithCapability({
        capability: cap,
        session,
        commandSpec: specs.createVolume,
      });

      expect(res.claim.status).toBe("SUCCEEDED");
      expect(getMockSimulationTelemetry(engine).daemon.serverId).toBe(
        TEST_DAEMON_SERVER_ID
      );
    });
  });

  describe("3. Single-Use Capability Replay & Concurrency Guarantees", () => {
    it("blocks sequential replay of a consumed capability with zero extra mutation invocations", async () => {
      const { authorizer, ledger, session } = await createTestAuthEnvironment();
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });
      const specs = buildAllFiveCommandSpecs();

      const cap = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      const first = await dispatcher.executeMutationWithCapability({
        capability: cap,
        session,
        commandSpec: specs.createVolume,
      });
      expect(first.claim.status).toBe("SUCCEEDED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

      await expect(
        dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "CAPABILITY_ALREADY_CONSUMED",
        })
      );

      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);
    });

    it("blocks concurrent same-capability replay on the same dispatcher and across two cooperating dispatchers", async () => {
      const { authorizer, ledger, session } = await createTestAuthEnvironment();
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());

      const dispatcherA = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });
      const dispatcherB = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });

      const specs = buildAllFiveCommandSpecs();
      const cap = await dispatcherA.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      const results = await Promise.allSettled([
        dispatcherA.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        }),
        dispatcherB.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        }),
        dispatcherA.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      );

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(2);
      for (const rej of rejected) {
        expect(rej.reason).toMatchObject({
          diagnosticCode: "CAPABILITY_ALREADY_CONSUMED",
        });
      }

      // Exactly one simulated mutation and one boundary entry
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);
      const claim = await ledger.getClaim(cap.claimId);
      expect(claim?.status).toBe("SUCCEEDED");
      expect(
        claim?.transitionHistory.filter(
          (t) => t.toStatus === "DISPATCH_BOUNDARY_ENTERED"
        )
      ).toHaveLength(1);
    });

    it("interleaves concurrent execution with a controlled Promise barrier during boundary storage write", async () => {
      let barrierHoldResolve: (() => void) | undefined;
      let barrierArrivedResolve: (() => void) | undefined;
      const barrierHoldPromise = new Promise<void>((resolve) => {
        barrierHoldResolve = resolve;
      });
      const barrierArrivedPromise = new Promise<void>((resolve) => {
        barrierArrivedResolve = resolve;
      });

      let boundaryWriteAttemptCount = 0;
      let boundaryWriteSuccessCount = 0;

      const controlledStorage: InMemoryDispatchClaimLedgerStorage = {
        async saveClaim(claim: DispatchClaim) {
          if (claim.status === "DISPATCH_BOUNDARY_ENTERED") {
            boundaryWriteAttemptCount += 1;
            // Signal that first dispatcher has arrived at pending boundary storage write
            if (barrierArrivedResolve) {
              barrierArrivedResolve();
            }
            // Hold first dispatcher at pending storage write until barrier is released
            await barrierHoldPromise;
            boundaryWriteSuccessCount += 1;
          }
        },
        getClaim: () => undefined,
        getClaimByIdempotencyKey: () => undefined,
        listClaimsBySession: () => [],
      };

      const { authorizer, ledger, session } =
        await createTestAuthEnvironment(controlledStorage);
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());

      const dispatcherA = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });
      const dispatcherB = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });

      const specs = buildAllFiveCommandSpecs();
      const cap = await dispatcherA.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      // Dispatcher A starts executing and enters the boundary storage barrier
      const executionPromiseA = dispatcherA.executeMutationWithCapability({
        capability: cap,
        session,
        commandSpec: specs.createVolume,
      });

      // Wait until Dispatcher A reaches pending boundary storage write
      await barrierArrivedPromise;
      expect(boundaryWriteAttemptCount).toBe(1);
      expect(boundaryWriteSuccessCount).toBe(0);

      // While Dispatcher A is in flight at the barrier, Cooperating Dispatcher B attempts the same capability
      const executionPromiseB = dispatcherB.executeMutationWithCapability({
        capability: cap,
        session,
        commandSpec: specs.createVolume,
      });

      // While Dispatcher A is in flight, Cooperating Dispatcher A also attempts a concurrent acquire in same session
      const acquirePromiseConcurrent = dispatcherA.acquireDispatchCapability({
        session,
        commandSpec: specs.runContainer,
        resourceGeneration: 1,
      });

      // Neither second execution nor acquire can progress while first execution holds the critical section
      expect(boundaryWriteAttemptCount).toBe(1);
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);

      // Release the barrier so Dispatcher A can finish boundary write and mutation
      if (barrierHoldResolve) {
        barrierHoldResolve();
      }

      const resA = await executionPromiseA;
      expect(resA.claim.status).toBe("SUCCEEDED");
      expect(boundaryWriteSuccessCount).toBe(1);
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

      // Second execution on Dispatcher B must be rejected immediately without entering boundary
      await expect(executionPromiseB).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "CAPABILITY_ALREADY_CONSUMED",
        })
      );

      // Boundary entry was attempted exactly once; mutation invocation count never exceeded 1
      expect(boundaryWriteAttemptCount).toBe(1);
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

      // Concurrent acquire completes after Dispatcher A releases session mutex, but is rejected because volume already created / port collision / etc. or proceeds cleanly
      // Here runContainer succeeds because volume was created by A!
      const capRun = await acquirePromiseConcurrent;
      expect(capRun).toBeDefined();
    });

    it("proves boundary storage failures with barrier: CONFIRMED_NOT_WRITTEN and WRITE_OUTCOME_UNKNOWN prevent mutation", async () => {
      const specs = buildAllFiveCommandSpecs();

      // PART 1: CONFIRMED_NOT_WRITTEN at boundary storage barrier
      {
        let barrierHoldResolve: (() => void) | undefined;
        let barrierArrivedResolve: (() => void) | undefined;
        const barrierHoldPromise = new Promise<void>((resolve) => {
          barrierHoldResolve = resolve;
        });
        const barrierArrivedPromise = new Promise<void>((resolve) => {
          barrierArrivedResolve = resolve;
        });

        let rejectBoundaryEntryOnce = true;
        const storage: InMemoryDispatchClaimLedgerStorage = {
          async saveClaim(claim: DispatchClaim) {
            if (
              claim.status === "DISPATCH_BOUNDARY_ENTERED" &&
              rejectBoundaryEntryOnce
            ) {
              rejectBoundaryEntryOnce = false;
              if (barrierArrivedResolve) {
                barrierArrivedResolve();
              }
              await barrierHoldPromise;
              throw new LedgerStorageError(
                "Boundary write rejected",
                "CONFIRMED_NOT_WRITTEN"
              );
            }
          },
          getClaim: () => undefined,
          getClaimByIdempotencyKey: () => undefined,
          listClaimsBySession: () => [],
        };

        const { authorizer, ledger, session } =
          await createTestAuthEnvironment(storage);
        const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger,
          simulationEngine: engine,
        });

        const cap = await dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.createVolume,
          resourceGeneration: 1,
        });

        const execPromise1 = dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        });

        await barrierArrivedPromise;

        // Second call while first is in flight cannot acquire execution authority
        const execPromise2 = dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        });

        // Release barrier to throw CONFIRMED_NOT_WRITTEN
        if (barrierHoldResolve) {
          barrierHoldResolve();
        }

        await expect(execPromise1).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "STORAGE_ADAPTER_ERROR",
          })
        );
        await expect(execPromise2).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "CAPABILITY_ALREADY_CONSUMED",
          })
        );

        // Capability stays CONSUMED
        expect(dispatcher.getCapabilityState(cap)).toBe("CONSUMED");
        // Zero mutations occurred
        expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);

        // Claim cleanly terminalized to FAILED_CONFIRMED, allowing healthy recovery in generation 2
        const abortedClaim = await ledger.getClaim(cap.claimId);
        expect(abortedClaim?.status).toBe("FAILED_CONFIRMED");

        const capRecovery = await dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.createVolume,
          resourceGeneration: 2,
        });
        const resRecovery = await dispatcher.executeMutationWithCapability({
          capability: capRecovery,
          session,
          commandSpec: specs.createVolume,
        });
        expect(resRecovery.claim.status).toBe("SUCCEEDED");
        expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);
      }

      // PART 2: WRITE_OUTCOME_UNKNOWN at boundary storage barrier
      {
        let barrierHoldResolve: (() => void) | undefined;
        let barrierArrivedResolve: (() => void) | undefined;
        const barrierHoldPromise = new Promise<void>((resolve) => {
          barrierHoldResolve = resolve;
        });
        const barrierArrivedPromise = new Promise<void>((resolve) => {
          barrierArrivedResolve = resolve;
        });

        const storage: InMemoryDispatchClaimLedgerStorage = {
          async saveClaim(claim: DispatchClaim) {
            if (claim.status === "DISPATCH_BOUNDARY_ENTERED") {
              if (barrierArrivedResolve) {
                barrierArrivedResolve();
              }
              await barrierHoldPromise;
              throw new LedgerStorageError(
                "Uncertain boundary write",
                "WRITE_OUTCOME_UNKNOWN"
              );
            }
          },
          getClaim: () => undefined,
          getClaimByIdempotencyKey: () => undefined,
          listClaimsBySession: () => [],
        };

        const { authorizer, ledger, session } =
          await createTestAuthEnvironment(storage);
        const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger,
          simulationEngine: engine,
        });

        const cap = await dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.createVolume,
          resourceGeneration: 1,
        });

        const execPromise = dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        });

        await barrierArrivedPromise;
        if (barrierHoldResolve) {
          barrierHoldResolve();
        }

        await expect(execPromise).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "STORAGE_WRITE_UNCERTAIN",
          })
        );

        // Capability stays CONSUMED, zero mutations occurred
        expect(dispatcher.getCapabilityState(cap)).toBe("CONSUMED");
        expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);

        // Session is permanently latched due to uncertain boundary write
        await expect(
          dispatcher.acquireDispatchCapability({
            session,
            commandSpec: specs.createVolume,
            resourceGeneration: 2,
          })
        ).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
          })
        );
      }
    });

    it("rejects sharing a ledger with a different OperatorAuthorizer or different MockDockerSimulationEngine", async () => {
      const env1 = await createTestAuthEnvironment();
      const env2 = await createTestAuthEnvironment();
      const engine1 = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const engine2 = createDeclarativeMockDockerSimulation(buildBaseScenario());

      new MockDockerMutationDispatcher({
        authorizer: env1.authorizer,
        ledger: env1.ledger,
        simulationEngine: engine1,
      });

      // Different authorizer with same ledger
      expect(
        () =>
          new MockDockerMutationDispatcher({
            authorizer: env2.authorizer,
            ledger: env1.ledger,
            simulationEngine: engine1,
          })
      ).toThrowError(
        expect.objectContaining({
          diagnosticCode: "AUTHORIZER_LEDGER_MISMATCH",
        })
      );

      // Different simulation engine with same ledger
      expect(
        () =>
          new MockDockerMutationDispatcher({
            authorizer: env1.authorizer,
            ledger: env1.ledger,
            simulationEngine: engine2,
          })
      ).toThrowError(
        expect.objectContaining({
          diagnosticCode: "SIMULATION_ENGINE_LEDGER_MISMATCH",
        })
      );
    });

    it("rejects cross-ledger capability misuse and forged capability tokens", async () => {
      const env1 = await createTestAuthEnvironment();
      const env2 = await createTestAuthEnvironment();
      const engine1 = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const engine2 = createDeclarativeMockDockerSimulation(buildBaseScenario());

      const dispatcher1 = new MockDockerMutationDispatcher({
        authorizer: env1.authorizer,
        ledger: env1.ledger,
        simulationEngine: engine1,
      });
      const dispatcher2 = new MockDockerMutationDispatcher({
        authorizer: env2.authorizer,
        ledger: env2.ledger,
        simulationEngine: engine2,
      });

      const specs = buildAllFiveCommandSpecs();
      const cap1 = await dispatcher1.acquireDispatchCapability({
        session: env1.session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      // Cross-ledger capability presented to dispatcher2
      await expect(
        dispatcher2.executeMutationWithCapability({
          capability: cap1,
          session: env2.session,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "CAPABILITY_LEDGER_MISMATCH",
        })
      );

      // Forged capability clone (even copying symbol properties fails WeakMap provenance check)
      const forgedCap: SingleUseDispatchCapability = Object.freeze({
        ...cap1,
      });

      await expect(
        dispatcher1.executeMutationWithCapability({
          capability: forgedCap,
          session: env1.session,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "UNTRUSTED_DISPATCH_CAPABILITY",
        })
      );

      expect(getMockSimulationTelemetry(engine1).mutationInvocationCount).toBe(0);
      expect(getMockSimulationTelemetry(engine2).mutationInvocationCount).toBe(0);
    });

    it("serializes concurrent different operations within the same session without poisoning the healthy session", async () => {
      const { authorizer, ledger, session } = await createTestAuthEnvironment();
      const engine = createDeclarativeMockDockerSimulation(
        buildBaseScenario({
          initialVolumes: [buildValidOwnedVolume()],
          steps: [
            {
              kind: "deterministic_success",
              expectedOperationType: "RUN_CONTAINER",
              generatedContainerId: TEST_CONTAINER_ID,
            },
            {
              kind: "deterministic_success",
              expectedOperationType: "STOP_CONTAINER",
            },
          ],
        })
      );
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });
      const specs = buildAllFiveCommandSpecs();

      // Both RUN_CONTAINER and REMOVE_VOLUME satisfy preconditions while volume exists and no container is running
      const [capRun, capRemoveVol] = await Promise.all([
        dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.runContainer,
          resourceGeneration: 1,
        }),
        dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.removeVolume,
          resourceGeneration: 1,
        }),
      ]);

      // Execute both concurrently: RUN_CONTAINER enters mutex first and launches container;
      // REMOVE_VOLUME enters mutex second, detects VOLUME_IN_USE pre-boundary, transitions its
      // claim to FAILED_CONFIRMED, and invalidates capRemoveVol without poisoning the session!
      const [runOutcome, removeVolOutcome] = await Promise.allSettled([
        dispatcher.executeMutationWithCapability({
          capability: capRun,
          session,
          commandSpec: specs.runContainer,
        }),
        dispatcher.executeMutationWithCapability({
          capability: capRemoveVol,
          session,
          commandSpec: specs.removeVolume,
        }),
      ]);

      expect(runOutcome.status).toBe("fulfilled");
      expect(removeVolOutcome.status).toBe("rejected");
      if (removeVolOutcome.status === "rejected") {
        expect(removeVolOutcome.reason).toMatchObject({
          diagnosticCode: "VOLUME_IN_USE",
        });
      }

      expect(dispatcher.getCapabilityState(capRun)).toBe("CONSUMED");
      expect(dispatcher.getCapabilityState(capRemoveVol)).toBe("INVALIDATED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

      const removeVolClaim = await ledger.getClaim(capRemoveVol.claimId);
      expect(removeVolClaim?.status).toBe("FAILED_CONFIRMED");

      // Session remains healthy and can proceed with STOP_CONTAINER
      const capStop = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.stopContainer,
        resourceGeneration: 1,
      });
      const stopRes = await dispatcher.executeMutationWithCapability({
        capability: capStop,
        session,
        commandSpec: specs.stopContainer,
      });
      expect(stopRes.claim.status).toBe("SUCCEEDED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(2);
    });
  });

  describe("4. Direct External Ledger Contamination Detection & Session Isolation", () => {
    it("detects direct external ledger.claimDispatch calls in the target session and blocks target session", async () => {
      const { authorizer, ledger, session } = await createTestAuthEnvironment();
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });
      const specs = buildAllFiveCommandSpecs();

      // External code bypasses dispatcher and creates a claim directly in the shared ledger
      await ledger.claimDispatch({
        session,
        scope: deriveOperationScopeFromCommandSpec(specs.createVolume),
        resourceGeneration: 1,
      });

      await expect(
        dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.runContainer,
          resourceGeneration: 1,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "EXTERNAL_LEDGER_CONTAMINATION_DETECTED",
        })
      );

      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);
    });

    it("ensures an external claim in Session B does not poison healthy Session A", async () => {
      const {
        authorizer,
        ledger,
        session: sessionA,
        signCustomGrant,
      } = await createTestAuthEnvironment();
      const signedGrantB = signCustomGrant({
        operatorIdentity: "operator_b@buholex.local",
      });
      const sessionB = await authorizer.verifySessionGrant(signedGrantB);
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });
      const specsA = buildAllFiveCommandSpecs(sessionA.grant.runId);
      const specsB = buildAllFiveCommandSpecs(sessionB.grant.runId);

      // External foreign claim is injected directly into Session B
      await ledger.claimDispatch({
        session: sessionB,
        scope: deriveOperationScopeFromCommandSpec(specsB.createVolume),
        resourceGeneration: 1,
      });

      // Session A remains completely healthy and can acquire and execute its capability
      const capA = await dispatcher.acquireDispatchCapability({
        session: sessionA,
        commandSpec: specsA.createVolume,
        resourceGeneration: 1,
      });
      const resA = await dispatcher.executeMutationWithCapability({
        capability: capA,
        session: sessionA,
        commandSpec: specsA.createVolume,
      });

      expect(resA.claim.status).toBe("SUCCEEDED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

      // Meanwhile, contaminated Session B is blocked fail-closed
      await expect(
        dispatcher.acquireDispatchCapability({
          session: sessionB,
          commandSpec: specsB.createVolume,
          resourceGeneration: 1,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "EXTERNAL_LEDGER_CONTAMINATION_DETECTED",
        })
      );
    });

    it("detects external claim tampering between capability acquisition and execution in target session", async () => {
      const { authorizer, ledger, session } = await createTestAuthEnvironment();
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });
      const specs = buildAllFiveCommandSpecs();

      const cap = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      // External code creates an unrelated claim in target session before cap executes
      await ledger.claimDispatch({
        session,
        scope: deriveOperationScopeFromCommandSpec(specs.removeVolume),
        resourceGeneration: 2,
      });

      await expect(
        dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "EXTERNAL_LEDGER_CONTAMINATION_DETECTED",
        })
      );

      expect(dispatcher.getCapabilityState(cap)).toBe("INVALIDATED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);
    });

    it("detects tampering of a dispatcher-owned claim and blocks its affected session", async () => {
      const { authorizer, ledger, session } = await createTestAuthEnvironment();
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });
      const specs = buildAllFiveCommandSpecs();

      const cap = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      // Out-of-band tampering directly removes or mutates the claim in ledger's listClaims
      const originalList = ledger.listClaims.bind(ledger);
      ledger.listClaims = async (sessId?: string) => {
        const claims = await originalList(sessId);
        return claims.map((c) => {
          if (c.claimId === cap.claimId) {
            return {
              ...c,
              transitionHistory: [
                {
                  fromStatus: "UNCLAIMED",
                  toStatus: "CLAIMED",
                  timestamp: c.claimedAt,
                  details: "Tampered transition history out-of-band",
                },
              ],
            };
          }
          return c;
        });
      };

      await expect(
        dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "EXTERNAL_LEDGER_CONTAMINATION_DETECTED",
        })
      );

      expect(dispatcher.getCapabilityState(cap)).toBe("INVALIDATED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);
    });

    it("fails closed with distinct diagnostic code on true globally unresolvable integrity failure", async () => {
      const { authorizer, session } = await createTestAuthEnvironment();
      const corruptLedger = new InMemoryDispatchClaimLedger(authorizer);
      // Corrupt listClaims to simulate an unresolvable global ledger crash
      corruptLedger.listClaims = async () => {
        throw new Error("Disk / memory corruption prevented listing claims");
      };

      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger: corruptLedger,
        simulationEngine: engine,
      });
      const specs = buildAllFiveCommandSpecs();

      await expect(
        dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.createVolume,
          resourceGeneration: 1,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "LEDGER_INTEGRITY_READ_FAILED",
        })
      );
    });
  });

  describe("5. Pre-Dispatch Security Regressions (Daemon, Grant, Scope, Digest & Ownership)", () => {
    it("rejects wrong daemon Server.ID, wrong context, non-current ambient context, wrong endpoint, and non-Linux OS", async () => {
      const { authorizer, session } = await createTestAuthEnvironment();
      const specs = buildAllFiveCommandSpecs();

      const cases: Array<{
        patch: Partial<DeclarativeMockDockerScenario["daemon"]>;
        expectedCode: string;
      }> = [
        {
          patch: { serverId: "DIFFERENT-DAEMON-SERVER-ID-999" },
          expectedCode: "DAEMON_SERVER_ID_MISMATCH",
        },
        {
          patch: { contextName: "default" },
          expectedCode: "CONTEXT_NOT_APPROVED",
        },
        {
          patch: { isAmbientCurrent: false },
          expectedCode: "CONTEXT_NOT_CURRENT",
        },
        {
          patch: { endpoint: "tcp://127.0.0.1:2375" },
          expectedCode: "ENDPOINT_PATH_MISMATCH",
        },
        {
          patch: { os: "windows" },
          expectedCode: "DAEMON_PLATFORM_UNAUTHORIZED",
        },
      ];

      for (const testCase of cases) {
        const base = buildBaseScenario();
        const engine = createDeclarativeMockDockerSimulation({
          ...base,
          daemon: {
            ...base.daemon,
            ...testCase.patch,
          },
        });
        const localLedger = new InMemoryDispatchClaimLedger(authorizer);
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger: localLedger,
          simulationEngine: engine,
        });

        await expect(
          dispatcher.acquireDispatchCapability({
            session,
            commandSpec: specs.createVolume,
            resourceGeneration: 1,
          })
        ).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: testCase.expectedCode,
          })
        );
        expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);
      }
    });

    it("rejects expired provisioning window and revoked session both at acquisition and before boundary entry", async () => {
      const env = await createTestAuthEnvironment();
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer: env.authorizer,
        ledger: env.ledger,
        simulationEngine: engine,
      });
      const specs = buildAllFiveCommandSpecs();

      // Acquire capability while session is valid
      const cap = await dispatcher.acquireDispatchCapability({
        session: env.session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      // Advance clock past provisioningExpiresAt (05:09:00Z) before executing capability
      env.setCurrentTime("2026-11-11T05:10:00.000Z");

      await expect(
        dispatcher.executeMutationWithCapability({
          capability: cap,
          session: env.session,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "PROVISIONING_AUTHORIZATION_EXPIRED",
        })
      );

      expect(dispatcher.getCapabilityState(cap)).toBe("INVALIDATED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);
      const claim = await env.ledger.getClaim(cap.claimId);
      expect(claim?.status).toBe("FAILED_CONFIRMED");

      // Rewind clock and test revocation between acquisition and execution
      env.setCurrentTime("2026-11-11T05:02:00.000Z");
      const cap2 = await dispatcher.acquireDispatchCapability({
        session: env.session,
        commandSpec: specs.createVolume,
        resourceGeneration: 2,
      });

      env.revokeIdentifier(env.session.grant.ticketId);

      await expect(
        dispatcher.executeMutationWithCapability({
          capability: cap2,
          session: env.session,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "AUTHORIZATION_REVOKED",
        })
      );

      expect(dispatcher.getCapabilityState(cap2)).toBe("INVALIDATED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);
    });

    it("rejects wrong session, wrong runId, wrong resourceGeneration, command digest mismatch, and wrong image digest", async () => {
      const env = await createTestAuthEnvironment();
      const otherSession = await env.authorizer.verifySessionGrant(
        env.signCustomGrant({
          sessionId: crypto.randomUUID(),
          ticketId: crypto.randomUUID(),
        })
      );
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer: env.authorizer,
        ledger: env.ledger,
        simulationEngine: engine,
      });
      const specs = buildAllFiveCommandSpecs();

      // Invalid resourceGeneration (0)
      await expect(
        dispatcher.acquireDispatchCapability({
          session: env.session,
          commandSpec: specs.createVolume,
          resourceGeneration: 0,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "INVALID_RESOURCE_GENERATION",
        })
      );

      // Wrong runId in commandSpec
      const wrongRunSpecs = buildAllFiveCommandSpecs("run_20261111_foreign9");
      await expect(
        dispatcher.acquireDispatchCapability({
          session: env.session,
          commandSpec: wrongRunSpecs.createVolume,
          resourceGeneration: 1,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "CLAIM_COMMAND_RUN_ID_MISMATCH",
        })
      );

      // Wrong image digest in commandSpec
      const wrongDigestRunSpec = buildDockerMutationCommandSpec({
        operationType: "RUN_CONTAINER",
        signedRunId: TEST_RUN_ID,
        containerName: TEST_CONTAINER_NAME,
        volumeName: TEST_VOLUME_NAME,
        immutableImageDigest:
          "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
        secretFilePath: TEST_SECRET_FILE_PATH,
        createdAt: TEST_CREATED_AT,
      });
      await expect(
        dispatcher.acquireDispatchCapability({
          session: env.session,
          commandSpec: wrongDigestRunSpec,
          resourceGeneration: 1,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "CLAIM_COMMAND_IMAGE_DIGEST_MISMATCH",
        })
      );

      // Acquire valid capability, then present wrong session at execution
      const cap1 = await dispatcher.acquireDispatchCapability({
        session: env.session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });
      await expect(
        dispatcher.executeMutationWithCapability({
          capability: cap1,
          session: otherSession,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "CAPABILITY_SESSION_MISMATCH",
        })
      );
      expect(dispatcher.getCapabilityState(cap1)).toBe("INVALIDATED");

      // Acquire valid capability, then present modified commandSpec (different createdAt -> different digest)
      const cap2 = await dispatcher.acquireDispatchCapability({
        session: env.session,
        commandSpec: specs.createVolume,
        resourceGeneration: 2,
      });
      const alteredCreateVolSpec = buildDockerMutationCommandSpec({
        operationType: "CREATE_VOLUME",
        signedRunId: TEST_RUN_ID,
        volumeName: TEST_VOLUME_NAME,
        createdAt: "2026-11-11T05:00:01.000Z",
      });
      expect(computeMutationCommandSpecDigest(alteredCreateVolSpec)).not.toBe(
        cap2.commandSpecDigest
      );

      await expect(
        dispatcher.executeMutationWithCapability({
          capability: cap2,
          session: env.session,
          commandSpec: alteredCreateVolSpec,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "COMMAND_SPEC_DIGEST_MISMATCH",
        })
      );
      expect(dispatcher.getCapabilityState(cap2)).toBe("INVALIDATED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);
    });

    it("rejects pre-existing collisions, foreign volumes without labels, and containers with invalid/writable mounts", async () => {
      const { authorizer, session } = await createTestAuthEnvironment();
      const specs = buildAllFiveCommandSpecs();

      // 1. Pre-existing volume collision on CREATE_VOLUME, container collision & port occupied on RUN_CONTAINER
      {
        const engine = createDeclarativeMockDockerSimulation(
          buildBaseScenario({
            initialVolumes: [buildValidOwnedVolume()],
            initialContainers: [buildValidOwnedContainer(true)],
          })
        );
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger: new InMemoryDispatchClaimLedger(authorizer),
          simulationEngine: engine,
        });
        await expect(
          dispatcher.acquireDispatchCapability({
            session,
            commandSpec: specs.createVolume,
            resourceGeneration: 1,
          })
        ).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "VOLUME_NAME_COLLISION",
          })
        );
        await expect(
          dispatcher.acquireDispatchCapability({
            session,
            commandSpec: specs.runContainer,
            resourceGeneration: 1,
          })
        ).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "CONTAINER_NAME_COLLISION",
          })
        );

        // Foreign running container occupying port 5433
        const foreignPortContainer: DockerContainerInspection = {
          ...buildValidOwnedContainer(true, "run_20261111_other999"),
          id: "b2b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f99",
        };
        const enginePortOccupied = createDeclarativeMockDockerSimulation(
          buildBaseScenario({
            initialVolumes: [buildValidOwnedVolume()],
            initialContainers: [foreignPortContainer],
          })
        );
        const dispatcherPortOccupied = new MockDockerMutationDispatcher({
          authorizer,
          ledger: new InMemoryDispatchClaimLedger(authorizer),
          simulationEngine: enginePortOccupied,
        });
        await expect(
          dispatcherPortOccupied.acquireDispatchCapability({
            session,
            commandSpec: specs.runContainer,
            resourceGeneration: 1,
          })
        ).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "PORT_OCCUPIED",
          })
        );
      }

      // 2. Foreign volume (matching name, missing ownership labels) on RUN_CONTAINER and REMOVE_VOLUME
      {
        const engine = createDeclarativeMockDockerSimulation(
          buildBaseScenario({
            initialVolumes: [{ name: TEST_VOLUME_NAME, driver: "local" }],
          })
        );
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger: new InMemoryDispatchClaimLedger(authorizer),
          simulationEngine: engine,
        });
        await expect(
          dispatcher.acquireDispatchCapability({
            session,
            commandSpec: specs.runContainer,
            resourceGeneration: 1,
          })
        ).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "FOREIGN_VOLUME_REJECTED",
          })
        );
        await expect(
          dispatcher.acquireDispatchCapability({
            session,
            commandSpec: specs.removeVolume,
            resourceGeneration: 1,
          })
        ).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "FOREIGN_VOLUME_REJECTED",
          })
        );
      }

      // 3. Container with writable secret mount or missing ownership label on STOP_CONTAINER
      {
        const baseContainer = buildValidOwnedContainer(true);
        const writableSecretContainer: DockerContainerInspection = {
          ...baseContainer,
          mounts: [
            baseContainer.mounts[0]!,
            {
              type: "bind",
              source: TEST_SECRET_FILE_PATH,
              destination: EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST,
              rw: true, // Forbidden writable secret mount
            },
          ],
        };
        const engine = createDeclarativeMockDockerSimulation(
          buildBaseScenario({
            initialVolumes: [buildValidOwnedVolume()],
            initialContainers: [writableSecretContainer],
          })
        );
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger: new InMemoryDispatchClaimLedger(authorizer),
          simulationEngine: engine,
        });
        await expect(
          dispatcher.acquireDispatchCapability({
            session,
            commandSpec: specs.stopContainer,
            resourceGeneration: 1,
          })
        ).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "SECRET_MOUNT_NOT_READONLY",
          })
        );
      }

      // 4. PURGE_SECRETS fails closed at command construction
      expect(() =>
        buildDockerMutationCommandSpec({
          operationType: "PURGE_SECRETS",
          signedRunId: TEST_RUN_ID,
          secretDirectoryPath: "C:/Temp/buholex_secrets_disp01",
        })
      ).toThrowError(
        expect.objectContaining({
          diagnosticCode: "SECRET_PATH_OWNERSHIP_UNVERIFIED",
        })
      );
    });
  });

  describe("6. Post-Dispatch Uncertainty, Transport Failures & Post-State Anomalies", () => {
    it("maps nonzero exit, timeout, abort, lost response, and malformed stdout to OUTCOME_UNKNOWN (and optional BLOCKED) and latches session", async () => {
      const specs = buildAllFiveCommandSpecs();

      const failureDirectives: Array<{
        step: DeclarativeMockDockerScenario["steps"][number];
        expectedCode: string;
        terminalizeAsBlocked?: boolean;
      }> = [
        {
          step: {
            kind: "subprocess_exit",
            exitCode: 125,
            stdout: "",
            stderr: "docker: Error response from daemon: conflict.",
          },
          expectedCode: "DOCKER_MUTATION_OUTCOME_UNCERTAIN",
        },
        {
          step: {
            kind: "subprocess_exit",
            exitCode: 0,
            stdout: "wrong_volume_name_echoed\n",
            stderr: "",
          },
          expectedCode: "VOLUME_STDOUT_IDENTITY_MISMATCH",
        },
        {
          step: {
            kind: "transport_error",
            errorKind: "ETIMEDOUT",
            message: "Command timed out after 5000ms",
          },
          expectedCode: "DOCKER_TIMEOUT",
        },
        {
          step: {
            kind: "transport_error",
            errorKind: "AbortError",
            message: "The operation was aborted",
          },
          expectedCode: "DOCKER_ABORTED",
        },
        {
          step: {
            kind: "transport_error",
            errorKind: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
            message: "stdout maxBuffer length exceeded",
          },
          expectedCode: "DOCKER_BUFFER_OVERFLOW",
        },
        {
          step: {
            kind: "lost_response",
            reason: "IPC channel closed before exit event",
          },
          expectedCode: "DOCKER_RESPONSE_LOST",
          terminalizeAsBlocked: true,
        },
      ];

      for (const item of failureDirectives) {
        const { authorizer, ledger, session } = await createTestAuthEnvironment();
        const engine = createDeclarativeMockDockerSimulation(
          buildBaseScenario({
            steps: [item.step],
          })
        );
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger,
          simulationEngine: engine,
        });

        const cap = await dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.createVolume,
          resourceGeneration: 1,
        });

        const result = await dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
          terminalizeUnknownAsBlocked: item.terminalizeAsBlocked,
        });

        expect(result.classification.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
        if (result.classification.category === "DISPATCH_OUTCOME_UNKNOWN") {
          expect(result.classification.diagnosticCode).toBe(item.expectedCode);
        }
        expect(result.claim.status).toBe(
          item.terminalizeAsBlocked ? "BLOCKED" : "OUTCOME_UNKNOWN"
        );
        expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

        // Session is permanently latched: subsequent capability acquisition fails closed
        await expect(
          dispatcher.acquireDispatchCapability({
            session,
            commandSpec: specs.createVolume,
            resourceGeneration: 2,
          })
        ).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
          })
        );
      }
    });

    it("downgrades exit-code-0 results to OUTCOME_UNKNOWN when post-dispatch inspection detects missing proof or daemon drift", async () => {
      const specs = buildAllFiveCommandSpecs();

      // 1. CREATE_VOLUME exits 0 but resource is omitted in simulated state
      {
        const { authorizer, ledger, session } = await createTestAuthEnvironment();
        const engine = createDeclarativeMockDockerSimulation(
          buildBaseScenario({
            steps: [
              {
                kind: "deterministic_success",
                expectedOperationType: "CREATE_VOLUME",
                postMutationAnomaly: { anomaly: "omit_created_resource" },
              },
            ],
          })
        );
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger,
          simulationEngine: engine,
        });

        const cap = await dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.createVolume,
          resourceGeneration: 1,
        });
        const res = await dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        });

        expect(res.classification.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
        expect(res.claim.status).toBe("OUTCOME_UNKNOWN");
      }

      // 2. CREATE_VOLUME exits 0 but daemon Server.ID drifts before post-inspection
      {
        const { authorizer, ledger, session } = await createTestAuthEnvironment();
        const engine = createDeclarativeMockDockerSimulation(
          buildBaseScenario({
            steps: [
              {
                kind: "deterministic_success",
                expectedOperationType: "CREATE_VOLUME",
                postMutationAnomaly: {
                  anomaly: "daemon_server_id_drift",
                  driftedServerId: "DRIFTED-DAEMON-SERVER-ID-999",
                },
              },
            ],
          })
        );
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger,
          simulationEngine: engine,
        });

        const cap = await dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.createVolume,
          resourceGeneration: 1,
        });
        const res = await dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        });

        expect(res.classification.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
        expect(res.claim.status).toBe("OUTCOME_UNKNOWN");
      }

      // 3. STOP_CONTAINER exits 0 but container remains running
      {
        const { authorizer, ledger, session } = await createTestAuthEnvironment();
        const engine = createDeclarativeMockDockerSimulation(
          buildBaseScenario({
            initialVolumes: [buildValidOwnedVolume()],
            initialContainers: [buildValidOwnedContainer(true)],
            steps: [
              {
                kind: "deterministic_success",
                expectedOperationType: "STOP_CONTAINER",
                postMutationAnomaly: {
                  anomaly: "leave_container_running_after_stop",
                },
              },
            ],
          })
        );
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger,
          simulationEngine: engine,
        });

        const cap = await dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.stopContainer,
          resourceGeneration: 1,
        });
        const res = await dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.stopContainer,
        });

        expect(res.classification.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
        if (res.classification.category === "DISPATCH_OUTCOME_UNKNOWN") {
          expect(res.classification.diagnosticCode).toBe(
            "CONTAINER_STILL_RUNNING_AFTER_STOP"
          );
        }
        expect(res.claim.status).toBe("OUTCOME_UNKNOWN");
      }

      // 4. REMOVE_VOLUME exits 0 but volume still exists in simulated state
      {
        const { authorizer, ledger, session } = await createTestAuthEnvironment();
        const engine = createDeclarativeMockDockerSimulation(
          buildBaseScenario({
            initialVolumes: [buildValidOwnedVolume()],
            steps: [
              {
                kind: "deterministic_success",
                expectedOperationType: "REMOVE_VOLUME",
                postMutationAnomaly: {
                  anomaly: "leave_resource_present_after_remove",
                },
              },
            ],
          })
        );
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger,
          simulationEngine: engine,
        });

        const cap = await dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.removeVolume,
          resourceGeneration: 1,
        });
        const res = await dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.removeVolume,
        });

        expect(res.classification.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
        if (res.classification.category === "DISPATCH_OUTCOME_UNKNOWN") {
          expect(res.classification.diagnosticCode).toBe(
            "VOLUME_LINGERING_AFTER_REMOVE"
          );
        }
        expect(res.claim.status).toBe("OUTCOME_UNKNOWN");
      }

      // 5. RUN_CONTAINER exits 0 with corrupted container inspection (missing secret mount)
      {
        const { authorizer, ledger, session } = await createTestAuthEnvironment();
        const corruptedContainer: DockerContainerInspection = {
          ...buildValidOwnedContainer(true),
          mounts: [buildValidOwnedContainer(true).mounts[0]!], // Missing secret bind mount
        };
        const engine = createDeclarativeMockDockerSimulation(
          buildBaseScenario({
            initialVolumes: [buildValidOwnedVolume()],
            steps: [
              {
                kind: "deterministic_success",
                expectedOperationType: "RUN_CONTAINER",
                generatedContainerId: TEST_CONTAINER_ID,
                postMutationAnomaly: {
                  anomaly: "corrupt_container_inspection",
                  patchedInspection: corruptedContainer,
                },
              },
            ],
          })
        );
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger,
          simulationEngine: engine,
        });

        const cap = await dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.runContainer,
          resourceGeneration: 1,
        });
        const res = await dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.runContainer,
        });

        expect(res.classification.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
        expect(res.claim.status).toBe("OUTCOME_UNKNOWN");
      }

      // 6. REMOVE_CONTAINER exits 0 but container still lingers
      {
        const { authorizer, ledger, session } = await createTestAuthEnvironment();
        const engine = createDeclarativeMockDockerSimulation(
          buildBaseScenario({
            initialVolumes: [buildValidOwnedVolume()],
            initialContainers: [buildValidOwnedContainer(false)],
            steps: [
              {
                kind: "deterministic_success",
                expectedOperationType: "REMOVE_CONTAINER",
                postMutationAnomaly: {
                  anomaly: "leave_resource_present_after_remove",
                },
              },
            ],
          })
        );
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger,
          simulationEngine: engine,
        });

        const cap = await dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.removeContainer,
          resourceGeneration: 1,
        });
        const res = await dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.removeContainer,
        });

        expect(res.classification.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
        if (res.classification.category === "DISPATCH_OUTCOME_UNKNOWN") {
          expect(res.classification.diagnosticCode).toBe(
            "CONTAINER_LINGERING_AFTER_REMOVE"
          );
        }
        expect(res.claim.status).toBe("OUTCOME_UNKNOWN");
      }

      // 7. CREATE_VOLUME post-dispatch inspection rejects wrong driver or corrupted ownership labels
      {
        if (specs.createVolume.operationType !== "CREATE_VOLUME") {
          throw new Error("Expected CREATE_VOLUME spec");
        }
        const validCreateVolLabels = specs.createVolume.metadata.labels;
        const anomalyDriversAndLabels: Array<{
          name: string;
          anomaly: DeclarativePostMutationAnomaly;
        }> = [
          {
            name: "Unapproved volume driver",
            anomaly: { anomaly: "corrupt_volume_driver", driver: "nfs" },
          },
          {
            name: "Wrong harness version label",
            anomaly: {
              anomaly: "corrupt_volume_labels",
              labels: {
                ...validCreateVolLabels,
                [EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION]: "E3-I2-P1A-OLD",
              },
            },
          },
          {
            name: "Wrong created_at label",
            anomaly: {
              anomaly: "corrupt_volume_labels",
              labels: {
                ...validCreateVolLabels,
                [EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT]:
                  "2026-11-11T00:00:00.000Z",
              },
            },
          },
          {
            name: "Missing required label (managed_by missing)",
            anomaly: {
              anomaly: "corrupt_volume_labels",
              labels: {
                [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: TEST_RUN_ID,
                [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]:
                  EVIDENCE_TEST_ALLOWED_DATABASE,
                [EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT]:
                  validCreateVolLabels[EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT],
              },
            },
          },
          {
            name: "Incorrect managed_by label",
            anomaly: {
              anomaly: "corrupt_volume_labels",
              labels: {
                ...validCreateVolLabels,
                [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "unauthorized-manager",
              },
            },
          },
          {
            name: "Wrong run_id label",
            anomaly: {
              anomaly: "corrupt_volume_labels",
              labels: {
                ...validCreateVolLabels,
                [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: "run_20261111_other999",
              },
            },
          },
          {
            name: "Wrong target database label",
            anomaly: {
              anomaly: "corrupt_volume_labels",
              labels: {
                ...validCreateVolLabels,
                [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: "unapproved_db",
              },
            },
          },
        ];

        for (const testCase of anomalyDriversAndLabels) {
          const { authorizer, ledger, session } =
            await createTestAuthEnvironment();
          const engine = createDeclarativeMockDockerSimulation(
            buildBaseScenario({
              steps: [
                {
                  kind: "deterministic_success",
                  expectedOperationType: "CREATE_VOLUME",
                  postMutationAnomaly: testCase.anomaly,
                },
              ],
            })
          );
          const dispatcher = new MockDockerMutationDispatcher({
            authorizer,
            ledger,
            simulationEngine: engine,
          });

          const cap = await dispatcher.acquireDispatchCapability({
            session,
            commandSpec: specs.createVolume,
            resourceGeneration: 1,
          });
          const res = await dispatcher.executeMutationWithCapability({
            capability: cap,
            session,
            commandSpec: specs.createVolume,
          });

          expect(res.classification.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
          expect(res.claim.status).toBe("OUTCOME_UNKNOWN");
          expect(dispatcher.getCapabilityState(cap)).toBe("CONSUMED");
        }
      }
    });
  });

  describe("7. Storage Failure Matrix (CONFIRMED_NOT_WRITTEN, WRITE_OUTCOME_UNKNOWN & Unclassified)", () => {
    it("handles claim creation storage failures: CONFIRMED_NOT_WRITTEN rolls back cleanly; WRITE_OUTCOME_UNKNOWN latches session", async () => {
      const specs = buildAllFiveCommandSpecs();
      let failMode: "CONFIRMED_NOT_WRITTEN" | "WRITE_OUTCOME_UNKNOWN" | "NONE" =
        "CONFIRMED_NOT_WRITTEN";

      const storage: InMemoryDispatchClaimLedgerStorage = {
        saveClaim() {
          if (failMode === "CONFIRMED_NOT_WRITTEN") {
            throw new LedgerStorageError(
              "Transient pre-write rejection",
              "CONFIRMED_NOT_WRITTEN"
            );
          }
          if (failMode === "WRITE_OUTCOME_UNKNOWN") {
            throw new LedgerStorageError(
              "Disk flush timeout",
              "WRITE_OUTCOME_UNKNOWN"
            );
          }
        },
        getClaim: () => undefined,
        getClaimByIdempotencyKey: () => undefined,
        listClaimsBySession: () => [],
      };

      const { authorizer, ledger, session } =
        await createTestAuthEnvironment(storage);
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });

      // 1. CONFIRMED_NOT_WRITTEN on claim creation: no capability issued, session not latched
      await expect(
        dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.createVolume,
          resourceGeneration: 1,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "STORAGE_ADAPTER_ERROR",
        })
      );
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);

      // Recover storage -> same operation and generation succeeds!
      failMode = "NONE";
      const cap = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });
      const res = await dispatcher.executeMutationWithCapability({
        capability: cap,
        session,
        commandSpec: specs.createVolume,
      });
      expect(res.claim.status).toBe("SUCCEEDED");

      // 2. WRITE_OUTCOME_UNKNOWN on next claim creation permanently latches session
      failMode = "WRITE_OUTCOME_UNKNOWN";
      await expect(
        dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.runContainer,
          resourceGeneration: 1,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "STORAGE_WRITE_UNCERTAIN",
        })
      );

      failMode = "NONE";
      await expect(
        dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.runContainer,
          resourceGeneration: 2,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
        })
      );
    });

    it("handles boundary-entry storage failures: capability remains CONSUMED, zero simulations run, and CONFIRMED_NOT_WRITTEN cleanly terminalizes claim", async () => {
      const specs = buildAllFiveCommandSpecs();
      let rejectBoundaryEntryOnce = true;

      const storage: InMemoryDispatchClaimLedgerStorage = {
        saveClaim(claim: DispatchClaim) {
          if (
            claim.status === "DISPATCH_BOUNDARY_ENTERED" &&
            rejectBoundaryEntryOnce
          ) {
            rejectBoundaryEntryOnce = false;
            throw new LedgerStorageError(
              "Boundary write rejected before persistence",
              "CONFIRMED_NOT_WRITTEN"
            );
          }
        },
        getClaim: () => undefined,
        getClaimByIdempotencyKey: () => undefined,
        listClaimsBySession: () => [],
      };

      const { authorizer, ledger, session } =
        await createTestAuthEnvironment(storage);
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });

      const cap1 = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      await expect(
        dispatcher.executeMutationWithCapability({
          capability: cap1,
          session,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "STORAGE_ADAPTER_ERROR",
        })
      );

      // Capability remains irreversibly CONSUMED and zero simulations ran
      expect(dispatcher.getCapabilityState(cap1)).toBe("CONSUMED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);

      // Aborted claim was terminalized to FAILED_CONFIRMED so session can issue a new capability (generation 2)
      const abortedClaim = await ledger.getClaim(cap1.claimId);
      expect(abortedClaim?.status).toBe("FAILED_CONFIRMED");

      const cap2 = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 2,
      });
      const res2 = await dispatcher.executeMutationWithCapability({
        capability: cap2,
        session,
        commandSpec: specs.createVolume,
      });
      expect(res2.claim.status).toBe("SUCCEEDED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

      // Now test WRITE_OUTCOME_UNKNOWN on boundary entry and pre-boundary rejection persistence failure
      let failBoundaryUncertain = false;
      let failPreBoundaryTerminalization = false;
      const storage2: InMemoryDispatchClaimLedgerStorage = {
        saveClaim(claim: DispatchClaim) {
          if (
            claim.status === "DISPATCH_BOUNDARY_ENTERED" &&
            failBoundaryUncertain
          ) {
            throw new LedgerStorageError(
              "Uncertain boundary write",
              "WRITE_OUTCOME_UNKNOWN"
            );
          }
          if (
            claim.status === "FAILED_CONFIRMED" &&
            failPreBoundaryTerminalization
          ) {
            throw new LedgerStorageError(
              "Failed to persist FAILED_CONFIRMED",
              "CONFIRMED_NOT_WRITTEN"
            );
          }
        },
        getClaim: () => undefined,
        getClaimByIdempotencyKey: () => undefined,
        listClaimsBySession: () => [],
      };

      const envA = await createTestAuthEnvironment(storage2);
      const engineA = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcherA = new MockDockerMutationDispatcher({
        authorizer: envA.authorizer,
        ledger: envA.ledger,
        simulationEngine: engineA,
      });

      const capA = await dispatcherA.acquireDispatchCapability({
        session: envA.session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });
      failBoundaryUncertain = true;
      await expect(
        dispatcherA.executeMutationWithCapability({
          capability: capA,
          session: envA.session,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "STORAGE_WRITE_UNCERTAIN",
        })
      );
      expect(dispatcherA.getCapabilityState(capA)).toBe("CONSUMED");
      expect(getMockSimulationTelemetry(engineA).mutationInvocationCount).toBe(0);

      // Session in dispatcherA is permanently latched
      failBoundaryUncertain = false;
      await expect(
        dispatcherA.acquireDispatchCapability({
          session: envA.session,
          commandSpec: specs.createVolume,
          resourceGeneration: 2,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
        })
      );

      // Pre-boundary rejection persistence failure blocks session when clean terminalization cannot be proven
      const envB = await createTestAuthEnvironment(storage2);
      const engineB = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcherB = new MockDockerMutationDispatcher({
        authorizer: envB.authorizer,
        ledger: envB.ledger,
        simulationEngine: engineB,
      });
      const capB = await dispatcherB.acquireDispatchCapability({
        session: envB.session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });
      failPreBoundaryTerminalization = true;
      envB.revokeIdentifier(envB.session.grant.sessionId);

      await expect(
        dispatcherB.executeMutationWithCapability({
          capability: capB,
          session: envB.session,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "AUTHORIZATION_REVOKED",
        })
      );
      expect(dispatcherB.getCapabilityState(capB)).toBe("INVALIDATED");
      expect(getMockSimulationTelemetry(engineB).mutationInvocationCount).toBe(0);

      // Session is latched because FAILED_CONFIRMED could not be persisted
      await expect(
        dispatcherB.acquireDispatchCapability({
          session: envB.session,
          commandSpec: specs.createVolume,
          resourceGeneration: 2,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
        })
      );
    });

    it("permanently latches session when terminal persistence fails after simulated invocation (even on CONFIRMED_NOT_WRITTEN or unclassified error)", async () => {
      const specs = buildAllFiveCommandSpecs();

      for (const failureType of ["CONFIRMED_NOT_WRITTEN", "UNCLASSIFIED"] as const) {
        const storage: InMemoryDispatchClaimLedgerStorage = {
          saveClaim(claim: DispatchClaim) {
            if (claim.status === "SUCCEEDED") {
              if (failureType === "CONFIRMED_NOT_WRITTEN") {
                throw new LedgerStorageError(
                  "Terminal write rejected",
                  "CONFIRMED_NOT_WRITTEN"
                );
              }
              throw new Error("Unexpected raw storage crash");
            }
          },
          getClaim: () => undefined,
          getClaimByIdempotencyKey: () => undefined,
          listClaimsBySession: () => [],
        };

        const { authorizer, ledger, session } =
          await createTestAuthEnvironment(storage);
        const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
        const dispatcher = new MockDockerMutationDispatcher({
          authorizer,
          ledger,
          simulationEngine: engine,
        });

        const cap = await dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.createVolume,
          resourceGeneration: 1,
        });

        await expect(
          dispatcher.executeMutationWithCapability({
            capability: cap,
            session,
            commandSpec: specs.createVolume,
          })
        ).rejects.toThrowError(OperatorAuthorizationError);

        expect(dispatcher.getCapabilityState(cap)).toBe("CONSUMED");
        expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

        // Session is permanently blocked from any further dispatch
        await expect(
          dispatcher.acquireDispatchCapability({
            session,
            commandSpec: specs.runContainer,
            resourceGeneration: 1,
          })
        ).rejects.toThrowError(
          expect.objectContaining({
            diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
          })
        );
      }
    });
  });

  describe("8. R2 Hardening — Container ID Collisions, Post-Boundary Exceptions & Cross-Session Concurrency", () => {
    it("detects container ID collision on RUN_CONTAINER, preserves foreign container untouched, maps to DISPATCH_OUTCOME_UNKNOWN, and permanently latches session", async () => {
      const { authorizer, ledger, session } = await createTestAuthEnvironment();
      const specs = buildAllFiveCommandSpecs();

      // Foreign pre-existing container with same ID but different name, runId, and port
      const foreignContainerId = TEST_CONTAINER_ID;
      const foreignContainer: DockerContainerInspection = {
        id: foreignContainerId,
        name: "foreign_unrelated_container_999",
        image: EVIDENCE_TEST_DOCKER_IMAGE,
        imageId: TEST_IMAGE_DIGEST,
        running: true,
        labels: {
          [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: "foreign_run_999",
          [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE,
          [EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT]: "9999",
          [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
          [EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT]: TEST_CREATED_AT,
          [EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION]: EVIDENCE_DOCKER_HARNESS_VERSION_VALUE,
        },
        portBindings: [
          {
            hostIp: EVIDENCE_TEST_ALLOWED_HOST,
            hostPort: "9999",
            containerPort: "5432/tcp",
          },
        ],
        mounts: [],
      };

      const scenario = buildBaseScenario({
        initialVolumes: [buildValidOwnedVolume(TEST_RUN_ID)],
        initialContainers: [foreignContainer],
        steps: [
          {
            kind: "deterministic_success",
            expectedOperationType: "RUN_CONTAINER",
            generatedContainerId: foreignContainerId,
          },
        ],
      });

      const engine = createDeclarativeMockDockerSimulation(scenario);
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });

      const cap = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.runContainer,
        resourceGeneration: 1,
      });

      const result = await dispatcher.executeMutationWithCapability({
        capability: cap,
        session,
        commandSpec: specs.runContainer,
      });

      // Claim mapped to OUTCOME_UNKNOWN, classification diagnostic code is CONTAINER_ID_COLLISION
      expect(result.claim.status).toBe("OUTCOME_UNKNOWN");
      expect(result.classification.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
      if (result.classification.category === "DISPATCH_OUTCOME_UNKNOWN") {
        expect(result.classification.diagnosticCode).toBe("CONTAINER_ID_COLLISION");
      }
      expect(dispatcher.getCapabilityState(cap)).toBe("CONSUMED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

      // Verify foreign container state in simulation was preserved untouched
      const telemetry = getMockSimulationTelemetry(engine);
      const simulatedContainer = telemetry.currentContainers.find(
        (c) => c.id === foreignContainerId
      );
      expect(simulatedContainer).toBeDefined();
      expect(simulatedContainer?.name).toBe("foreign_unrelated_container_999");
      expect(simulatedContainer?.labels?.[EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]).toBe("foreign_run_999");

      // Session is permanently latched against future dispatches
      await expect(
        dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.runContainer,
          resourceGeneration: 2,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
        })
      );
    });

    it("catches unexpected exceptions after DISPATCH_BOUNDARY_ENTERED, permanently latches session with POST_DISPATCH_UNEXPECTED_EXCEPTION, and transitions claim to OUTCOME_UNKNOWN", async () => {
      const { authorizer, ledger, session } = await createTestAuthEnvironment();
      const specs = buildAllFiveCommandSpecs();
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });

      const cap = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      // Pre-boundary validation in executeMutationWithCapability uses crypto.createHash.
      // We want crypto.createHash to throw only AFTER boundary entry (e.g. during step 9 or step 10).
      let hashCallCount = 0;
      const originalCreateHash = crypto.createHash;
      const spy = vi.spyOn(crypto, "createHash").mockImplementation((algorithm, options) => {
        hashCallCount += 1;
        // Calls 1 and 2 are step 7 pre-validation (command digest & pre-inspection digest).
        // Call 3 occurs inside executeDeclarativeMutationStep (line 1593) AFTER boundary entry!
        if (hashCallCount === 3) {
          throw new Error("Simulated unexpected internal crypto failure during simulation step");
        }
        return originalCreateHash(algorithm, options);
      });

      try {
        await expect(
          dispatcher.executeMutationWithCapability({
            capability: cap,
            session,
            commandSpec: specs.createVolume,
          })
        ).rejects.toThrow("Simulated unexpected internal crypto failure during simulation step");
      } finally {
        spy.mockRestore();
      }

      // Capability is CONSUMED and can never be reused
      expect(dispatcher.getCapabilityState(cap)).toBe("CONSUMED");

      // Claim is transitioned to OUTCOME_UNKNOWN
      const claim = await ledger.getClaim(cap.claimId);
      expect(claim?.status).toBe("OUTCOME_UNKNOWN");
      expect(claim?.transitionHistory.some((t) => t.toStatus === "OUTCOME_UNKNOWN")).toBe(true);

      // Session is permanently latched with POST_DISPATCH_UNEXPECTED_EXCEPTION
      await expect(
        dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.createVolume,
          resourceGeneration: 2,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
        })
      );
    });

    it("preserves session latch when OUTCOME_UNKNOWN transition persistence fails in storage", async () => {
      const specs = buildAllFiveCommandSpecs();

      // Storage rejects when persisting OUTCOME_UNKNOWN
      const storage: InMemoryDispatchClaimLedgerStorage = {
        saveClaim(claim: DispatchClaim) {
          if (claim.status === "OUTCOME_UNKNOWN") {
            throw new LedgerStorageError(
              "Storage disk full during uncertainty terminalization",
              "WRITE_OUTCOME_UNKNOWN"
            );
          }
        },
        getClaim: () => undefined,
        getClaimByIdempotencyKey: () => undefined,
        listClaimsBySession: () => [],
      };

      const { authorizer, ledger, session } = await createTestAuthEnvironment(storage);
      // Transport error step forces outcome to DISPATCH_OUTCOME_UNKNOWN
      const scenario = buildBaseScenario({
        steps: [
          {
            kind: "transport_error",
            expectedOperationType: "CREATE_VOLUME",
            errorKind: "ETIMEDOUT",
            message: "Simulated connection timeout",
          },
        ],
      });
      const engine = createDeclarativeMockDockerSimulation(scenario);
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });

      const cap = await dispatcher.acquireDispatchCapability({
        session,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      await expect(
        dispatcher.executeMutationWithCapability({
          capability: cap,
          session,
          commandSpec: specs.createVolume,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "STORAGE_WRITE_UNCERTAIN",
        })
      );

      expect(dispatcher.getCapabilityState(cap)).toBe("CONSUMED");

      // Session remains permanently latched due to OUTCOME_UNKNOWN_PERSISTENCE_FAILED
      await expect(
        dispatcher.acquireDispatchCapability({
          session,
          commandSpec: specs.createVolume,
          resourceGeneration: 2,
        })
      ).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
        })
      );
    });

    it("serializes concurrent dispatches from distinct sessions targeting the same canonical resource via engineMutationMutex without sleep or timeouts", async () => {
      const sessionAAtBoundary = createDeferredSignal();
      const releaseSessionABarrier = createDeferredSignal();

      const storage: InMemoryDispatchClaimLedgerStorage = {
        async saveClaim(claim: DispatchClaim) {
          if (
            claim.operation.sessionId === sessionA.grant.sessionId &&
            claim.status === "DISPATCH_BOUNDARY_ENTERED"
          ) {
            sessionAAtBoundary.resolve();
            await releaseSessionABarrier.promise;
          }
        },
        getClaim: () => undefined,
        getClaimByIdempotencyKey: () => undefined,
        listClaimsBySession: () => [],
      };

      const env = await createTestAuthEnvironment(storage);
      const grantA = env.signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: TEST_RUN_ID,
      });
      const sessionA = await env.authorizer.verifySessionGrant(grantA);

      const grantB = env.signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: TEST_RUN_ID,
      });
      const sessionB = await env.authorizer.verifySessionGrant(grantB);

      const specs = buildAllFiveCommandSpecs();
      const engine = createDeclarativeMockDockerSimulation(buildBaseScenario());
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer: env.authorizer,
        ledger: env.ledger,
        simulationEngine: engine,
      });

      const capA = await dispatcher.acquireDispatchCapability({
        session: sessionA,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      const capB = await dispatcher.acquireDispatchCapability({
        session: sessionB,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      const executionAPromise = dispatcher.executeMutationWithCapability({
        capability: capA,
        session: sessionA,
        commandSpec: specs.createVolume,
      });

      // Await deterministic arrival signal at boundary storage write
      await sessionAAtBoundary.promise;

      // Session B attempts executeMutationWithCapability and queues behind engineMutationMutex
      const executionBPromise = dispatcher.executeMutationWithCapability({
        capability: capB,
        session: sessionB,
        commandSpec: specs.createVolume,
      });

      // Assert Session A is at boundary, Session B is still CLAIMED, and 0 mutations have executed
      expect((await env.ledger.getClaim(capA.claimId))?.status).toBe("DISPATCH_BOUNDARY_ENTERED");
      expect((await env.ledger.getClaim(capB.claimId))?.status).toBe("CLAIMED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);

      // Release Session A
      releaseSessionABarrier.resolve();

      const resultA = await executionAPromise;
      expect(resultA.claim.status).toBe("SUCCEEDED");

      // Session B unblocks, revalidates inside engineMutationMutex, sees volume already exists, and fails pre-boundary
      await expect(executionBPromise).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "VOLUME_NAME_COLLISION",
        })
      );

      // Exactly 1 simulated mutation occurred
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

      // Verify Session B claim is FAILED_CONFIRMED (never entered DISPATCH_BOUNDARY_ENTERED)
      const claimB = await env.ledger.getClaim(capB.claimId);
      expect(claimB?.status).toBe("FAILED_CONFIRMED");
      expect(claimB?.transitionHistory.some((t) => t.toStatus === "DISPATCH_BOUNDARY_ENTERED")).toBe(false);
    });

    it("serializes RUN_CONTAINER vs REMOVE_VOLUME competing for the same data volume deterministically via engineMutationMutex", async () => {
      const sessionAAtBoundary = createDeferredSignal();
      const releaseSessionABarrier = createDeferredSignal();

      const storage: InMemoryDispatchClaimLedgerStorage = {
        async saveClaim(claim: DispatchClaim) {
          if (
            claim.operation.sessionId === sessionA.grant.sessionId &&
            claim.status === "DISPATCH_BOUNDARY_ENTERED"
          ) {
            sessionAAtBoundary.resolve();
            await releaseSessionABarrier.promise;
          }
        },
        getClaim: () => undefined,
        getClaimByIdempotencyKey: () => undefined,
        listClaimsBySession: () => [],
      };

      const env = await createTestAuthEnvironment(storage);
      const grantA = env.signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: TEST_RUN_ID,
      });
      const sessionA = await env.authorizer.verifySessionGrant(grantA);

      const grantB = env.signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: TEST_RUN_ID,
      });
      const sessionB = await env.authorizer.verifySessionGrant(grantB);

      const specs = buildAllFiveCommandSpecs();

      // Data volume exists initially, no container exists
      const scenario = buildBaseScenario({
        initialVolumes: [buildValidOwnedVolume(TEST_RUN_ID)],
        initialContainers: [],
        steps: [
          {
            kind: "deterministic_success",
            expectedOperationType: "RUN_CONTAINER",
            generatedContainerId: TEST_CONTAINER_ID,
          },
        ],
      });

      const engine = createDeclarativeMockDockerSimulation(scenario);
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer: env.authorizer,
        ledger: env.ledger,
        simulationEngine: engine,
      });

      // Session A acquires capability for RUN_CONTAINER (volume exists and is unreferenced)
      const capA = await dispatcher.acquireDispatchCapability({
        session: sessionA,
        commandSpec: specs.runContainer,
        resourceGeneration: 1,
      });

      // Session B acquires capability for REMOVE_VOLUME (volume exists and is unreferenced)
      const capB = await dispatcher.acquireDispatchCapability({
        session: sessionB,
        commandSpec: specs.removeVolume,
        resourceGeneration: 1,
      });

      // Session A starts execution and pauses at boundary storage write inside engineMutationMutex
      const executionAPromise = dispatcher.executeMutationWithCapability({
        capability: capA,
        session: sessionA,
        commandSpec: specs.runContainer,
      });

      await sessionAAtBoundary.promise;

      // Session B attempts executeMutationWithCapability for REMOVE_VOLUME
      // With the old target-identity lock, Session B would NOT have been blocked (vol: vs container:)
      // With engineMutationMutex, Session B is queued behind Session A
      const executionBPromise = dispatcher.executeMutationWithCapability({
        capability: capB,
        session: sessionB,
        commandSpec: specs.removeVolume,
      });

      // Assert Session A is at boundary, Session B is still CLAIMED, and 0 mutations have executed
      expect((await env.ledger.getClaim(capA.claimId))?.status).toBe("DISPATCH_BOUNDARY_ENTERED");
      expect((await env.ledger.getClaim(capB.claimId))?.status).toBe("CLAIMED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);

      // Release Session A: launches container that mounts the volume
      releaseSessionABarrier.resolve();

      const resultA = await executionAPromise;
      expect(resultA.claim.status).toBe("SUCCEEDED");

      // Session B unblocks, revalidates preconditions inside engineMutationMutex,
      // detects that the volume is now in use by the newly launched container, and fails pre-boundary
      await expect(executionBPromise).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "VOLUME_IN_USE",
        })
      );

      // Exactly 1 simulated mutation occurred
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

      // Verify Session B claim is FAILED_CONFIRMED (never entered boundary)
      const claimB = await env.ledger.getClaim(capB.claimId);
      expect(claimB?.status).toBe("FAILED_CONFIRMED");
      expect(claimB?.transitionHistory.some((t) => t.toStatus === "DISPATCH_BOUNDARY_ENTERED")).toBe(false);
    });

    it("serializes two RUN_CONTAINER operations competing for host port 5433 deterministically via engineMutationMutex", async () => {
      const sessionAAtBoundary = createDeferredSignal();
      const releaseSessionABarrier = createDeferredSignal();

      const storage: InMemoryDispatchClaimLedgerStorage = {
        async saveClaim(claim: DispatchClaim) {
          if (
            claim.operation.sessionId === sessionA.grant.sessionId &&
            claim.status === "DISPATCH_BOUNDARY_ENTERED"
          ) {
            sessionAAtBoundary.resolve();
            await releaseSessionABarrier.promise;
          }
        },
        getClaim: () => undefined,
        getClaimByIdempotencyKey: () => undefined,
        listClaimsBySession: () => [],
      };

      const env = await createTestAuthEnvironment(storage);

      const runIdA = "run_20261111_port_a";
      const runIdB = "run_20261111_port_b";

      const grantA = env.signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: runIdA,
      });
      const sessionA = await env.authorizer.verifySessionGrant(grantA);

      const grantB = env.signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: runIdB,
      });
      const sessionB = await env.authorizer.verifySessionGrant(grantB);

      const specA = buildDockerMutationCommandSpec({
        operationType: "RUN_CONTAINER",
        signedRunId: runIdA,
        containerName: `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${runIdA}`,
        volumeName: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runIdA}`,
        immutableImageDigest: TEST_IMAGE_DIGEST,
        secretFilePath: TEST_SECRET_FILE_PATH,
        createdAt: TEST_CREATED_AT,
      });

      const specB = buildDockerMutationCommandSpec({
        operationType: "RUN_CONTAINER",
        signedRunId: runIdB,
        containerName: `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${runIdB}`,
        volumeName: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runIdB}`,
        immutableImageDigest: TEST_IMAGE_DIGEST,
        secretFilePath: TEST_SECRET_FILE_PATH,
        createdAt: TEST_CREATED_AT,
      });

      // Both data volumes exist initially; host port 5433 is free initially
      const scenario = buildBaseScenario({
        initialVolumes: [
          buildValidOwnedVolume(runIdA),
          buildValidOwnedVolume(runIdB),
        ],
        initialContainers: [],
        steps: [
          {
            kind: "deterministic_success",
            expectedOperationType: "RUN_CONTAINER",
            generatedContainerId: TEST_CONTAINER_ID,
          },
        ],
      });

      const engine = createDeclarativeMockDockerSimulation(scenario);
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer: env.authorizer,
        ledger: env.ledger,
        simulationEngine: engine,
      });

      // Both sessions acquire capability because port 5433 is currently free
      const capA = await dispatcher.acquireDispatchCapability({
        session: sessionA,
        commandSpec: specA,
        resourceGeneration: 1,
      });

      const capB = await dispatcher.acquireDispatchCapability({
        session: sessionB,
        commandSpec: specB,
        resourceGeneration: 1,
      });

      // Session A starts execution and pauses at boundary storage write inside engineMutationMutex
      const executionAPromise = dispatcher.executeMutationWithCapability({
        capability: capA,
        session: sessionA,
        commandSpec: specA,
      });

      await sessionAAtBoundary.promise;

      // Session B attempts executeMutationWithCapability for its container (also requesting host port 5433)
      // Different targetResourceIdentity, so old resourceMutex would have allowed Session B to race!
      // engineMutationMutex holds Session B in queue.
      const executionBPromise = dispatcher.executeMutationWithCapability({
        capability: capB,
        session: sessionB,
        commandSpec: specB,
      });

      expect((await env.ledger.getClaim(capA.claimId))?.status).toBe("DISPATCH_BOUNDARY_ENTERED");
      expect((await env.ledger.getClaim(capB.claimId))?.status).toBe("CLAIMED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);

      // Release Session A: occupies host port 5433
      releaseSessionABarrier.resolve();

      const resultA = await executionAPromise;
      expect(resultA.claim.status).toBe("SUCCEEDED");

      // Session B unblocks, revalidates inside engineMutationMutex, detects port 5433 occupied, and fails pre-boundary
      await expect(executionBPromise).rejects.toThrowError(
        expect.objectContaining({
          diagnosticCode: "PORT_OCCUPIED",
        })
      );

      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);

      const claimB = await env.ledger.getClaim(capB.claimId);
      expect(claimB?.status).toBe("FAILED_CONFIRMED");
      expect(claimB?.transitionHistory.some((t) => t.toStatus === "DISPATCH_BOUNDARY_ENTERED")).toBe(false);
    });

    it("serializes CREATE_VOLUME vs RUN_CONTAINER when the data volume does not yet exist deterministically via engineMutationMutex", async () => {
      const sessionAAtBoundary = createDeferredSignal();
      const releaseSessionABarrier = createDeferredSignal();

      const storage: InMemoryDispatchClaimLedgerStorage = {
        async saveClaim(claim: DispatchClaim) {
          if (
            claim.operation.sessionId === sessionA.grant.sessionId &&
            claim.status === "DISPATCH_BOUNDARY_ENTERED"
          ) {
            sessionAAtBoundary.resolve();
            await releaseSessionABarrier.promise;
          }
        },
        getClaim: () => undefined,
        getClaimByIdempotencyKey: () => undefined,
        listClaimsBySession: () => [],
      };

      const env = await createTestAuthEnvironment(storage);
      const grantA = env.signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: TEST_RUN_ID,
      });
      const sessionA = await env.authorizer.verifySessionGrant(grantA);

      const grantB = env.signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: TEST_RUN_ID,
      });
      const sessionB = await env.authorizer.verifySessionGrant(grantB);

      const specs = buildAllFiveCommandSpecs();

      // Volume does NOT exist initially
      const scenario = buildBaseScenario({
        initialVolumes: [],
        initialContainers: [],
        steps: [
          {
            kind: "deterministic_success",
            expectedOperationType: "CREATE_VOLUME",
          },
        ],
      });

      const engine = createDeclarativeMockDockerSimulation(scenario);
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer: env.authorizer,
        ledger: env.ledger,
        simulationEngine: engine,
      });

      // Session A acquires capability for CREATE_VOLUME
      const capA = await dispatcher.acquireDispatchCapability({
        session: sessionA,
        commandSpec: specs.createVolume,
        resourceGeneration: 1,
      });

      // Session A starts execution and pauses at boundary storage write inside engineMutationMutex
      const executionAPromise = dispatcher.executeMutationWithCapability({
        capability: capA,
        session: sessionA,
        commandSpec: specs.createVolume,
      });

      await sessionAAtBoundary.promise;

      // Session B now attempts acquireDispatchCapability for RUN_CONTAINER
      // Inside acquireDispatchCapability, engineMutationMutex is required before inspecting preconditions!
      // Session B queues behind Session A.
      const acquireBPromise = dispatcher.acquireDispatchCapability({
        session: sessionB,
        commandSpec: specs.runContainer,
        resourceGeneration: 1,
      });

      expect((await env.ledger.getClaim(capA.claimId))?.status).toBe("DISPATCH_BOUNDARY_ENTERED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);

      // Release Session A: volume is created and SUCCEEDED
      releaseSessionABarrier.resolve();

      const resultA = await executionAPromise;
      expect(resultA.claim.status).toBe("SUCCEEDED");

      // Session B unblocks, enters engineMutationMutex, inspects preconditions, finds volume NOW EXISTS,
      // and successfully acquires capability!
      const capB = await acquireBPromise;
      expect(capB.kind).toBe("single_use_dispatch_capability");
      expect(capB.operationType).toBe("RUN_CONTAINER");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);
    });

    it("serializes STOP_CONTAINER vs REMOVE_CONTAINER competing on the same container ID deterministically via engineMutationMutex", async () => {
      const sessionAAtBoundary = createDeferredSignal();
      const releaseSessionABarrier = createDeferredSignal();

      const storage: InMemoryDispatchClaimLedgerStorage = {
        async saveClaim(claim: DispatchClaim) {
          if (
            claim.operation.sessionId === sessionA.grant.sessionId &&
            claim.status === "DISPATCH_BOUNDARY_ENTERED"
          ) {
            sessionAAtBoundary.resolve();
            await releaseSessionABarrier.promise;
          }
        },
        getClaim: () => undefined,
        getClaimByIdempotencyKey: () => undefined,
        listClaimsBySession: () => [],
      };

      const env = await createTestAuthEnvironment(storage);
      const grantA = env.signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: TEST_RUN_ID,
      });
      const sessionA = await env.authorizer.verifySessionGrant(grantA);

      const grantB = env.signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: TEST_RUN_ID,
      });
      const sessionB = await env.authorizer.verifySessionGrant(grantB);

      const specs = buildAllFiveCommandSpecs();

      // Container is initially running
      const scenario = buildBaseScenario({
        initialVolumes: [buildValidOwnedVolume(TEST_RUN_ID)],
        initialContainers: [
          buildValidOwnedContainer(true, TEST_RUN_ID, TEST_CONTAINER_ID),
        ],
        steps: [
          {
            kind: "deterministic_success",
            expectedOperationType: "STOP_CONTAINER",
          },
        ],
      });

      const engine = createDeclarativeMockDockerSimulation(scenario);
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer: env.authorizer,
        ledger: env.ledger,
        simulationEngine: engine,
      });

      // Session A acquires capability for STOP_CONTAINER (container is running)
      const capA = await dispatcher.acquireDispatchCapability({
        session: sessionA,
        commandSpec: specs.stopContainer,
        resourceGeneration: 1,
      });

      // Session A starts execution and pauses at boundary storage write inside engineMutationMutex
      const executionAPromise = dispatcher.executeMutationWithCapability({
        capability: capA,
        session: sessionA,
        commandSpec: specs.stopContainer,
      });

      await sessionAAtBoundary.promise;

      // Session B now attempts acquireDispatchCapability for REMOVE_CONTAINER
      // (Preconditions require container to be stopped; if Session B evaluated while container was running,
      // it would reject with CONTAINER_STILL_RUNNING).
      // Because acquireDispatchCapability acquires engineMutationMutex, Session B waits for Session A to stop it!
      const acquireBPromise = dispatcher.acquireDispatchCapability({
        session: sessionB,
        commandSpec: specs.removeContainer,
        resourceGeneration: 1,
      });

      expect((await env.ledger.getClaim(capA.claimId))?.status).toBe("DISPATCH_BOUNDARY_ENTERED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(0);

      // Release Session A: stops the container
      releaseSessionABarrier.resolve();

      const resultA = await executionAPromise;
      expect(resultA.claim.status).toBe("SUCCEEDED");

      // Session B unblocks, inspects container inside engineMutationMutex, finds it stopped, and succeeds!
      const capB = await acquireBPromise;
      expect(capB.kind).toBe("single_use_dispatch_capability");
      expect(capB.operationType).toBe("REMOVE_CONTAINER");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(1);
    });

    it("serializes dispatches from distinct sessions targeting independent resources through engineMutationMutex while maintaining session isolation and sequential success", async () => {
      const { authorizer, ledger, signCustomGrant } = await createTestAuthEnvironment();

      const runIdA = "run_20261111_cross_a";
      const runIdB = "run_20261111_cross_b";

      const grantA = signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: runIdA,
      });
      const sessionA = await authorizer.verifySessionGrant(grantA);

      const grantB = signCustomGrant({
        ticketId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        runId: runIdB,
      });
      const sessionB = await authorizer.verifySessionGrant(grantB);

      const specA = buildDockerMutationCommandSpec({
        operationType: "CREATE_VOLUME",
        signedRunId: runIdA,
        volumeName: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runIdA}`,
        createdAt: TEST_CREATED_AT,
      });

      const specB = buildDockerMutationCommandSpec({
        operationType: "CREATE_VOLUME",
        signedRunId: runIdB,
        volumeName: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runIdB}`,
        createdAt: TEST_CREATED_AT,
      });

      const scenario = buildBaseScenario({
        steps: [
          { kind: "deterministic_success", expectedOperationType: "CREATE_VOLUME" },
          { kind: "deterministic_success", expectedOperationType: "CREATE_VOLUME" },
        ],
      });
      const engine = createDeclarativeMockDockerSimulation(scenario);
      const dispatcher = new MockDockerMutationDispatcher({
        authorizer,
        ledger,
        simulationEngine: engine,
      });

      // Both sessions acquire capabilities (serialized through engineMutationMutex)
      const capA = await dispatcher.acquireDispatchCapability({
        session: sessionA,
        commandSpec: specA,
        resourceGeneration: 1,
      });

      const capB = await dispatcher.acquireDispatchCapability({
        session: sessionB,
        commandSpec: specB,
        resourceGeneration: 1,
      });

      // Execute dispatches: engineMutationMutex serializes execution, preserving session isolation
      const resA = await dispatcher.executeMutationWithCapability({
        capability: capA,
        session: sessionA,
        commandSpec: specA,
      });

      const resB = await dispatcher.executeMutationWithCapability({
        capability: capB,
        session: sessionB,
        commandSpec: specB,
      });

      expect(resA.claim.status).toBe("SUCCEEDED");
      expect(resB.claim.status).toBe("SUCCEEDED");
      expect(getMockSimulationTelemetry(engine).mutationInvocationCount).toBe(2);

      // Both volumes exist in simulation
      const finalTelemetry = getMockSimulationTelemetry(engine);
      expect(
        finalTelemetry.currentVolumes.some(
          (v) => v.name === `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runIdA}`
        )
      ).toBe(true);
      expect(
        finalTelemetry.currentVolumes.some(
          (v) => v.name === `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runIdB}`
        )
      ).toBe(true);
    });
  });
});
