/**
 * CLOSED DECLARATIVE MOCK MUTATION DISPATCHER WITH SINGLE-USE DISPATCH AUTHORITY
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I2-P2-I2-I1
 *
 * Implements a strictly mock-only Docker mutation dispatcher integrating the
 * committed P1 operator authorizer / in-memory dispatch claim ledger and the
 * committed I1 pure Docker mutation command contract.
 *
 * SAFETY & ARCHITECTURAL INVARIANTS:
 * 1. CLOSED DECLARATIVE SIMULATION ONLY: Zero child_process imports, zero
 *    filesystem/network/SQL operations, zero DockerCliMetadataReader instances,
 *    and zero caller-supplied executable callbacks or process transports.
 * 2. DESCRIPTOR-FIRST INPUT VALIDATION: Inspects property descriptors and
 *    prototypes before reading any scenario or option property, rejecting
 *    functions, getters, setters, symbols, proxies, and non-plain objects.
 *    Deep-copies validated plain data into module-private state.
 * 3. UNFORGEABLE ENGINE & CAPABILITY PROVENANCE: Simulation engines and
 *    single-use dispatch capabilities are tracked in module-private WeakMaps.
 *    Public string discriminants are never trusted as proof of provenance.
 * 4. LEDGER-BOUND SHARED COORDINATION: Cooperating dispatcher instances
 *    sharing the same InMemoryDispatchClaimLedger share a single coordination
 *    record binding (ledger, authorizer, simulationEngine) and a single
 *    per-session AsyncKeyMutex. Mismatched authorizer or engine bindings fail
 *    closed at construction.
 * 5. SINGLE-USE CAPABILITY CONSUMPTION: Each capability transitions
 *    irreversibly from ISSUED to CONSUMED (or INVALIDATED on pre-boundary
 *    rejection) before ledger.transitionClaim(..., "DISPATCH_BOUNDARY_ENTERED")
 *    is awaited, and never reverts to ISSUED.
 * 6. INDEPENDENT POST-DISPATCH VERIFICATION: Simulated post-state is inspected
 *    independently of raw stdout/exitCode before calling classifyMockMutationOutcome.
 *    Exit code 0 alone never transitions a claim to SUCCEEDED.
 * 7. CONSERVATIVE UNCERTAINTY & STORAGE FAILURE SAFETY: Reconciles all storage
 *    failures (CONFIRMED_NOT_WRITTEN, WRITE_OUTCOME_UNKNOWN, unclassified)
 *    against actual P1 ledger behavior without weakening P1 latches.
 * 8. EXPLICIT SCOPE BOUNDARY: Guarantees at most one simulated mutation
 *    invocation per consumed capability among cooperating dispatchers sharing
 *    the same ledger instance in-process. Does not claim process-wide,
 *    cross-ledger, crash-durable, or physical at-most-once execution.
 * 9. STRICT TYPE DISCIPLINE: Zero unsafe type assertions or lint suppressions.
 */

import crypto from "node:crypto";
import util from "node:util";
import { z } from "zod";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  type DockerVolumeInspection,
} from "./jurisprudence-evidence-docker-controller";
import {
  EVIDENCE_TEST_ALLOWED_HOST,
  EVIDENCE_TEST_ALLOWED_PORT,
  EVIDENCE_TEST_ALLOWED_PORT_NUM,
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_DOCKER_IMAGE,
  EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX,
  EVIDENCE_TEST_DOCKER_LABEL_RUN_ID,
  EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB,
  EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT,
  EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION,
  validateDockerContainerInspection,
  type DockerContainerInspection,
} from "./jurisprudence-evidence-test-harness";
import {
  validateContainerId,
  validateResourceName,
  validateDockerEngineId,
  sanitizeErrorMessage,
  type SubprocessResult,
} from "./jurisprudence-evidence-docker-cli-reader";
import {
  AsyncKeyMutex,
  OperatorAuthorizer,
  InMemoryDispatchClaimLedger,
  OperatorAuthorizationError,
  deriveCanonicalTargetIdentity,
  type AuthorizedOperationScope,
  type AuthorizedOperationType,
  type ClaimTransitionRecord,
  type DispatchClaim,
  type DispatchClaimStatus,
  type DispatchTransitionAuthority,
  type VerifiedAuthorizationSession,
} from "./jurisprudence-evidence-operator-authorizer";
import {
  EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE,
  EVIDENCE_DOCKER_HARNESS_VERSION_VALUE,
  EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST,
  DockerMutationContractError,
  verifyMutationCommandSpecIntegrity,
  validateClaimToCommandIdentity,
  classifyMockMutationOutcome,
  type ClassifiedMockMutationOutcome,
  type DockerMutationCommandSpec,
  type MockMutationRawInvocationState,
  type SupportedDockerMutationOperation,
} from "./jurisprudence-evidence-docker-mutation-contract";

// =========================================================================
// SECTION I: ERROR CONTRACT & BRAND SYMBOLS
// =========================================================================

const MOCK_SIMULATION_ENGINE_BRAND: unique symbol = Symbol(
  "MockDockerSimulationEngine"
);
const SINGLE_USE_CAPABILITY_BRAND: unique symbol = Symbol(
  "SingleUseDispatchCapability"
);

export class MockMutationDispatcherError extends Error {
  readonly diagnosticCode: string;

  constructor(message: string, diagnosticCode: string) {
    super(`[${diagnosticCode}] ${message}`);
    this.name = "MockMutationDispatcherError";
    this.diagnosticCode = diagnosticCode;
    Object.setPrototypeOf(this, MockMutationDispatcherError.prototype);
  }
}

export const DISPATCH_CAPABILITY_LIFECYCLE_STATES = [
  "ISSUED",
  "CONSUMED",
  "INVALIDATED",
] as const;

export type DispatchCapabilityLifecycleState =
  (typeof DISPATCH_CAPABILITY_LIFECYCLE_STATES)[number];

// =========================================================================
// SECTION II: DESCRIPTOR-SAFE PLAIN DATA VALIDATION & DEEP CLONING
// =========================================================================

const FORBIDDEN_PROTOTYPE_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function assertNotProxy(value: unknown, pathLabel: string): void {
  if (util.types.isProxy(value)) {
    throw new MockMutationDispatcherError(
      `Proxy objects are strictly prohibited in ${pathLabel}`,
      "INVALID_SCENARIO_STRUCTURE"
    );
  }
}

/**
 * Validates property descriptors before reading any property values and
 * constructs a fresh deep-copied plain value free of getters, setters,
 * functions, symbols, proxies, or caller-retained mutable references.
 */
function cloneAndValidatePlainDeclarativeValue(
  input: unknown,
  pathLabel: string,
  seen: Set<object> = new Set()
): unknown {
  if (input === undefined || typeof input === "boolean" || typeof input === "string") {
    return input;
  }

  if (typeof input === "number") {
    if (!Number.isFinite(input)) {
      throw new MockMutationDispatcherError(
        `Non-finite number in ${pathLabel} is prohibited`,
        "INVALID_SCENARIO_STRUCTURE"
      );
    }
    return input;
  }

  if (typeof input === "function") {
    throw new MockMutationDispatcherError(
      `Executable functions are strictly prohibited in declarative input at ${pathLabel}`,
      "SCENARIO_FUNCTION_PROHIBITED"
    );
  }

  if (typeof input === "symbol" || typeof input === "bigint" || input === null) {
    throw new MockMutationDispatcherError(
      `Unsupported value type at ${pathLabel}`,
      "INVALID_SCENARIO_STRUCTURE"
    );
  }

  if (typeof input !== "object") {
    throw new MockMutationDispatcherError(
      `Unsupported value at ${pathLabel}`,
      "INVALID_SCENARIO_STRUCTURE"
    );
  }

  assertNotProxy(input, pathLabel);

  if (seen.has(input)) {
    throw new MockMutationDispatcherError(
      `Circular reference detected in declarative input at ${pathLabel}`,
      "INVALID_SCENARIO_STRUCTURE"
    );
  }

  if (Object.getOwnPropertySymbols(input).length > 0) {
    throw new MockMutationDispatcherError(
      `Symbol properties are strictly prohibited at ${pathLabel}`,
      "SCENARIO_SYMBOL_PROHIBITED"
    );
  }

  const proto = Object.getPrototypeOf(input);

  if (Array.isArray(input)) {
    if (proto !== Array.prototype) {
      throw new MockMutationDispatcherError(
        `Array at ${pathLabel} has a non-standard prototype`,
        "INVALID_SCENARIO_STRUCTURE"
      );
    }

    const ownNames = Object.getOwnPropertyNames(input);
    for (const name of ownNames) {
      if (name === "length") {
        continue;
      }
      if (!/^(?:0|[1-9]\d*)$/.test(name)) {
        throw new MockMutationDispatcherError(
          `Array at ${pathLabel} contains unexpected non-index property '${name}'`,
          "INVALID_SCENARIO_STRUCTURE"
        );
      }
      const idx = Number(name);
      if (!Number.isInteger(idx) || idx < 0 || idx >= input.length) {
        throw new MockMutationDispatcherError(
          `Array at ${pathLabel} contains out-of-bounds property '${name}'`,
          "INVALID_SCENARIO_STRUCTURE"
        );
      }
    }

    seen.add(input);
    const clonedArray: unknown[] = [];
    for (let i = 0; i < input.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(input, i);
      if (!desc) {
        throw new MockMutationDispatcherError(
          `Sparse array element at ${pathLabel}[${i}] is prohibited`,
          "INVALID_SCENARIO_STRUCTURE"
        );
      }
      if (
        typeof desc.get === "function" ||
        typeof desc.set === "function" ||
        !("value" in desc) ||
        desc.enumerable !== true
      ) {
        throw new MockMutationDispatcherError(
          `Accessor or non-enumerable descriptor at ${pathLabel}[${i}] is prohibited`,
          "SCENARIO_ACCESSOR_PROHIBITED"
        );
      }
      clonedArray.push(
        cloneAndValidatePlainDeclarativeValue(desc.value, `${pathLabel}[${i}]`, seen)
      );
    }
    seen.delete(input);
    return clonedArray;
  }

  if (proto !== Object.prototype) {
    throw new MockMutationDispatcherError(
      `Non-plain object prototype at ${pathLabel} is strictly prohibited`,
      "SCENARIO_NON_PLAIN_OBJECT_PROHIBITED"
    );
  }

  seen.add(input);
  const clonedObj: Record<string, unknown> = {};
  const ownPropertyNames = Object.getOwnPropertyNames(input);

  for (const key of ownPropertyNames) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      throw new MockMutationDispatcherError(
        `Forbidden prototype-pollution key '${key}' at ${pathLabel}`,
        "SCENARIO_PROTOTYPE_POLLUTION_REJECTED"
      );
    }

    const desc = Object.getOwnPropertyDescriptor(input, key);
    if (
      !desc ||
      typeof desc.get === "function" ||
      typeof desc.set === "function" ||
      !("value" in desc)
    ) {
      throw new MockMutationDispatcherError(
        `Getter or setter property '${key}' at ${pathLabel} is strictly prohibited`,
        "SCENARIO_ACCESSOR_PROHIBITED"
      );
    }

    if (desc.enumerable !== true) {
      throw new MockMutationDispatcherError(
        `Non-enumerable property '${key}' at ${pathLabel} is strictly prohibited`,
        "INVALID_SCENARIO_STRUCTURE"
      );
    }

    const propValue = cloneAndValidatePlainDeclarativeValue(
      desc.value,
      `${pathLabel}.${key}`,
      seen
    );
    if (propValue !== undefined) {
      clonedObj[key] = propValue;
    }
  }

  seen.delete(input);
  return clonedObj;
}

// =========================================================================
// SECTION III: DECLARATIVE MOCK DOCKER SIMULATION SCHEMAS & INTERPRETER
// =========================================================================

export interface DeclarativeMockDaemonState {
  readonly serverId: string;
  readonly serverVersion: string;
  readonly os: string;
  readonly architecture: string;
  readonly contextName: string;
  readonly endpoint: string;
  readonly isAmbientCurrent: boolean;
}

export interface DeclarativeMockImageEntry {
  readonly tag: string;
  readonly id: string;
  readonly repoTags: readonly string[];
}

export type DeclarativePostMutationAnomaly =
  | {
    readonly anomaly: "daemon_server_id_drift";
    readonly driftedServerId: string;
  }
  | {
    readonly anomaly: "context_drift";
    readonly driftedContextName: string;
  }
  | {
    readonly anomaly: "endpoint_drift";
    readonly driftedEndpoint: string;
  }
  | {
    readonly anomaly: "ambient_context_not_current";
  }
  | {
    readonly anomaly: "daemon_os_drift";
    readonly driftedOs: string;
  }
  | {
    readonly anomaly: "omit_created_resource";
  }
  | {
    readonly anomaly: "corrupt_volume_labels";
    readonly labels: Readonly<Record<string, string>>;
  }
  | {
    readonly anomaly: "corrupt_volume_driver";
    readonly driver: string;
  }
  | {
    readonly anomaly: "corrupt_container_inspection";
    readonly patchedInspection: DockerContainerInspection;
  }
  | {
    readonly anomaly: "leave_container_running_after_stop";
  }
  | {
    readonly anomaly: "leave_resource_present_after_remove";
  };

export type DeclarativeMockStepDirective =
  | {
    readonly kind: "deterministic_success";
    readonly expectedOperationType?: SupportedDockerMutationOperation | undefined;
    readonly generatedContainerId?: string | undefined;
    readonly postMutationAnomaly?: DeclarativePostMutationAnomaly | undefined;
  }
  | {
    readonly kind: "subprocess_exit";
    readonly expectedOperationType?: SupportedDockerMutationOperation | undefined;
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
    readonly applyResourceMutationBeforeExit?: boolean | undefined;
    readonly generatedContainerId?: string | undefined;
  }
  | {
    readonly kind: "transport_error";
    readonly expectedOperationType?: SupportedDockerMutationOperation | undefined;
    readonly errorKind:
    | "ETIMEDOUT"
    | "AbortError"
    | "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
    | "ENOENT"
    | "EACCES"
    | "GENERIC_ERROR";
    readonly message: string;
    readonly applyResourceMutationBeforeError?: boolean | undefined;
    readonly generatedContainerId?: string | undefined;
  }
  | {
    readonly kind: "lost_response";
    readonly expectedOperationType?: SupportedDockerMutationOperation | undefined;
    readonly reason?: string | undefined;
    readonly applyResourceMutationBeforeLoss?: boolean | undefined;
    readonly generatedContainerId?: string | undefined;
  };

export interface DeclarativeMockDockerScenario {
  readonly daemon: DeclarativeMockDaemonState;
  readonly images: readonly DeclarativeMockImageEntry[];
  readonly initialVolumes?: readonly DockerVolumeInspection[] | undefined;
  readonly initialContainers?: readonly DockerContainerInspection[] | undefined;
  readonly steps: readonly DeclarativeMockStepDirective[];
}

export interface MockDockerSimulationEngine {
  readonly [MOCK_SIMULATION_ENGINE_BRAND]: "MockDockerSimulationEngine";
  readonly kind: "declarative_mock_docker_simulation_engine";
  readonly engineId: string;
}

export interface MockSimulationTelemetrySnapshot {
  readonly mutationInvocationCount: number;
  readonly inspectionInvocationCount: number;
  readonly nextStepIndex: number;
  readonly recordedCommandDigests: readonly string[];
  readonly recordedOperations: readonly SupportedDockerMutationOperation[];
  readonly daemon: Readonly<DeclarativeMockDaemonState>;
  readonly currentVolumes: readonly DockerVolumeInspection[];
  readonly currentContainers: readonly DockerContainerInspection[];
}

const IMMUTABLE_DIGEST_REGEX = /^sha256:[a-fA-F0-9]{64}$/;
const CONTAINER_ID_64_REGEX = /^[a-fA-F0-9]{64}$/;
const SAFE_SINGLE_LINE_REGEX = /^[^\x00-\x1F\x7F\r\n]+$/;

const stringRecordSchema = z
  .record(
    z.string().min(1).max(128).regex(SAFE_SINGLE_LINE_REGEX),
    z.string().max(512).regex(SAFE_SINGLE_LINE_REGEX)
  )
  .refine((obj) => {
    for (const k of Object.keys(obj)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(k)) {
        return false;
      }
    }
    return true;
  }, "Forbidden key in labels map");

const declarativeContainerPortBindingSchema = z.strictObject({
  hostIp: z.string().min(1).max(64).regex(SAFE_SINGLE_LINE_REGEX),
  hostPort: z.string().min(1).max(16).regex(/^\d+$/),
  containerPort: z.string().min(1).max(32).regex(SAFE_SINGLE_LINE_REGEX),
});

const declarativeContainerMountSchema = z.strictObject({
  type: z.string().min(1).max(32).regex(SAFE_SINGLE_LINE_REGEX),
  name: z.string().min(1).max(128).regex(SAFE_SINGLE_LINE_REGEX).optional(),
  source: z.string().min(1).max(512).regex(SAFE_SINGLE_LINE_REGEX).optional(),
  destination: z.string().min(1).max(512).regex(SAFE_SINGLE_LINE_REGEX),
  rw: z.boolean().optional(),
});

const declarativeContainerInspectionSchema: z.ZodType<DockerContainerInspection> =
  z.strictObject({
    id: z.string().regex(CONTAINER_ID_64_REGEX),
    name: z
      .string()
      .min(1)
      .max(130)
      .refine((n) => {
        try {
          validateResourceName(n);
          return true;
        } catch {
          return false;
        }
      }, "Invalid container resource name"),
    image: z.string().min(1).max(256).regex(SAFE_SINGLE_LINE_REGEX),
    imageId: z.string().regex(IMMUTABLE_DIGEST_REGEX),
    running: z.boolean(),
    labels: stringRecordSchema,
    portBindings: z.array(declarativeContainerPortBindingSchema),
    mounts: z.array(declarativeContainerMountSchema),
  });

const declarativeVolumeInspectionSchema: z.ZodType<DockerVolumeInspection> =
  z.strictObject({
    name: z
      .string()
      .min(1)
      .max(128)
      .refine((n) => {
        try {
          validateResourceName(n);
          return true;
        } catch {
          return false;
        }
      }, "Invalid volume resource name"),
    driver: z.string().min(1).max(64).regex(SAFE_SINGLE_LINE_REGEX),
    labels: stringRecordSchema.optional(),
  });

const declarativeDaemonStateSchema: z.ZodType<DeclarativeMockDaemonState> =
  z.strictObject({
    serverId: z
      .string()
      .min(8)
      .max(128)
      .refine((id) => {
        try {
          validateDockerEngineId(id);
          return true;
        } catch {
          return false;
        }
      }, "Invalid daemon Server.ID format"),
    serverVersion: z.string().min(1).max(64).regex(SAFE_SINGLE_LINE_REGEX),
    os: z.string().min(1).max(32).regex(SAFE_SINGLE_LINE_REGEX),
    architecture: z.string().min(1).max(32).regex(SAFE_SINGLE_LINE_REGEX),
    contextName: z.string().min(1).max(64).regex(SAFE_SINGLE_LINE_REGEX),
    endpoint: z.string().min(1).max(256).regex(SAFE_SINGLE_LINE_REGEX),
    isAmbientCurrent: z.boolean(),
  });

const declarativeImageEntrySchema: z.ZodType<DeclarativeMockImageEntry> =
  z.strictObject({
    tag: z.string().min(1).max(128).regex(SAFE_SINGLE_LINE_REGEX),
    id: z.string().regex(IMMUTABLE_DIGEST_REGEX),
    repoTags: z.array(z.string().min(1).max(128).regex(SAFE_SINGLE_LINE_REGEX)).min(1),
  });

const supportedOpEnum = z.enum([
  "CREATE_VOLUME",
  "RUN_CONTAINER",
  "STOP_CONTAINER",
  "REMOVE_CONTAINER",
  "REMOVE_VOLUME",
]);

const declarativePostMutationAnomalySchema: z.ZodType<DeclarativePostMutationAnomaly> =
  z.discriminatedUnion("anomaly", [
    z.strictObject({
      anomaly: z.literal("daemon_server_id_drift"),
      driftedServerId: z.string().min(1).max(128).regex(SAFE_SINGLE_LINE_REGEX),
    }),
    z.strictObject({
      anomaly: z.literal("context_drift"),
      driftedContextName: z.string().min(1).max(64).regex(SAFE_SINGLE_LINE_REGEX),
    }),
    z.strictObject({
      anomaly: z.literal("endpoint_drift"),
      driftedEndpoint: z.string().min(1).max(256).regex(SAFE_SINGLE_LINE_REGEX),
    }),
    z.strictObject({
      anomaly: z.literal("ambient_context_not_current"),
    }),
    z.strictObject({
      anomaly: z.literal("daemon_os_drift"),
      driftedOs: z.string().min(1).max(32).regex(SAFE_SINGLE_LINE_REGEX),
    }),
    z.strictObject({
      anomaly: z.literal("omit_created_resource"),
    }),
    z.strictObject({
      anomaly: z.literal("corrupt_volume_labels"),
      labels: stringRecordSchema,
    }),
    z.strictObject({
      anomaly: z.literal("corrupt_volume_driver"),
      driver: z.string().min(1).max(64).regex(SAFE_SINGLE_LINE_REGEX),
    }),
    z.strictObject({
      anomaly: z.literal("corrupt_container_inspection"),
      patchedInspection: declarativeContainerInspectionSchema,
    }),
    z.strictObject({
      anomaly: z.literal("leave_container_running_after_stop"),
    }),
    z.strictObject({
      anomaly: z.literal("leave_resource_present_after_remove"),
    }),
  ]);

const declarativeStepDirectiveSchema: z.ZodType<DeclarativeMockStepDirective> =
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("deterministic_success"),
      expectedOperationType: supportedOpEnum.optional(),
      generatedContainerId: z.string().regex(CONTAINER_ID_64_REGEX).optional(),
      postMutationAnomaly: declarativePostMutationAnomalySchema.optional(),
    }),
    z.strictObject({
      kind: z.literal("subprocess_exit"),
      expectedOperationType: supportedOpEnum.optional(),
      exitCode: z.number().int().min(-255).max(255),
      stdout: z.string().max(4096),
      stderr: z.string().max(4096),
      applyResourceMutationBeforeExit: z.boolean().optional(),
      generatedContainerId: z.string().regex(CONTAINER_ID_64_REGEX).optional(),
    }),
    z.strictObject({
      kind: z.literal("transport_error"),
      expectedOperationType: supportedOpEnum.optional(),
      errorKind: z.enum([
        "ETIMEDOUT",
        "AbortError",
        "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
        "ENOENT",
        "EACCES",
        "GENERIC_ERROR",
      ]),
      message: z.string().min(1).max(512),
      applyResourceMutationBeforeError: z.boolean().optional(),
      generatedContainerId: z.string().regex(CONTAINER_ID_64_REGEX).optional(),
    }),
    z.strictObject({
      kind: z.literal("lost_response"),
      expectedOperationType: supportedOpEnum.optional(),
      reason: z.string().min(1).max(512).optional(),
      applyResourceMutationBeforeLoss: z.boolean().optional(),
      generatedContainerId: z.string().regex(CONTAINER_ID_64_REGEX).optional(),
    }),
  ]);

const declarativeScenarioSchema: z.ZodType<DeclarativeMockDockerScenario> =
  z.strictObject({
    daemon: declarativeDaemonStateSchema,
    images: z.array(declarativeImageEntrySchema),
    initialVolumes: z.array(declarativeVolumeInspectionSchema).optional(),
    initialContainers: z.array(declarativeContainerInspectionSchema).optional(),
    steps: z.array(declarativeStepDirectiveSchema),
  });

function freezeVolumeSnapshot(vol: DockerVolumeInspection): DockerVolumeInspection {
  return Object.freeze({
    name: vol.name,
    driver: vol.driver,
    ...(vol.labels !== undefined
      ? { labels: Object.freeze({ ...vol.labels }) }
      : {}),
  });
}

function freezeContainerSnapshot(
  container: DockerContainerInspection
): DockerContainerInspection {
  return Object.freeze({
    id: container.id.toLowerCase(),
    name: container.name.replace(/^\//, ""),
    image: container.image,
    imageId: container.imageId,
    running: container.running,
    labels: Object.freeze({ ...container.labels }),
    portBindings: Object.freeze(
      container.portBindings.map((p) =>
        Object.freeze({
          hostIp: p.hostIp,
          hostPort: p.hostPort,
          containerPort: p.containerPort,
        })
      )
    ),
    mounts: Object.freeze(
      container.mounts.map((m) =>
        Object.freeze({
          type: m.type,
          ...(m.name !== undefined ? { name: m.name } : {}),
          ...(m.source !== undefined ? { source: m.source } : {}),
          destination: m.destination,
          ...(m.rw !== undefined ? { rw: m.rw } : {}),
        })
      )
    ),
  });
}

interface InternalSimulationState {
  daemon: DeclarativeMockDaemonState;
  readonly imagesByTag: Map<string, DeclarativeMockImageEntry>;
  readonly volumesByName: Map<string, DockerVolumeInspection>;
  readonly containersById: Map<string, DockerContainerInspection>;
  readonly steps: readonly DeclarativeMockStepDirective[];
  nextStepIndex: number;
  mutationInvocationCount: number;
  inspectionInvocationCount: number;
  readonly recordedCommandDigests: string[];
  readonly recordedOperations: SupportedDockerMutationOperation[];
}

// Module-private registry of authentic declarative simulation engines
const simulationEngineRegistry = new WeakMap<
  object,
  InternalSimulationState
>();

function assertAuthenticSimulationEngine(
  engine: unknown
): InternalSimulationState {
  if (
    typeof engine !== "object" ||
    engine === null ||
    util.types.isProxy(engine) ||
    Object.getPrototypeOf(engine) !== Object.prototype ||
    !Object.isFrozen(engine)
  ) {
    throw new MockMutationDispatcherError(
      "Untrusted simulation engine: engine must be a frozen plain object created by createDeclarativeMockDockerSimulation",
      "UNTRUSTED_SIMULATION_ENGINE"
    );
  }

  const state = simulationEngineRegistry.get(engine);
  if (
    !state ||
    Reflect.get(engine, MOCK_SIMULATION_ENGINE_BRAND) !==
    "MockDockerSimulationEngine" ||
    Reflect.get(engine, "kind") !== "declarative_mock_docker_simulation_engine"
  ) {
    throw new MockMutationDispatcherError(
      "Untrusted simulation engine: engine was not registered by createDeclarativeMockDockerSimulation",
      "UNTRUSTED_SIMULATION_ENGINE"
    );
  }

  return state;
}

/**
 * Closed factory creating a module-owned declarative Docker simulation engine.
 * Rejects functions, getters, setters, symbols, proxies, non-plain prototypes,
 * and schema violations. Copies all validated plain data into private state.
 */
export function createDeclarativeMockDockerSimulation(
  scenarioInput: unknown
): MockDockerSimulationEngine {
  const clonedPlain = cloneAndValidatePlainDeclarativeValue(
    scenarioInput,
    "scenario"
  );

  const parsed = declarativeScenarioSchema.safeParse(clonedPlain);
  if (!parsed.success) {
    throw new MockMutationDispatcherError(
      "Declarative scenario failed strict schema validation",
      "INVALID_SCENARIO_STRUCTURE"
    );
  }

  const data = parsed.data;

  const imagesByTag = new Map<string, DeclarativeMockImageEntry>();
  for (const img of data.images) {
    if (imagesByTag.has(img.tag)) {
      throw new MockMutationDispatcherError(
        `Duplicate image tag '${img.tag}' in declarative scenario`,
        "INVALID_SCENARIO_STRUCTURE"
      );
    }
    const frozenImg: DeclarativeMockImageEntry = Object.freeze({
      tag: img.tag,
      id: img.id,
      repoTags: Object.freeze([...img.repoTags]),
    });
    imagesByTag.set(img.tag, frozenImg);
  }

  const volumesByName = new Map<string, DockerVolumeInspection>();
  for (const vol of data.initialVolumes ?? []) {
    if (volumesByName.has(vol.name)) {
      throw new MockMutationDispatcherError(
        `Duplicate initial volume '${vol.name}' in declarative scenario`,
        "INVALID_SCENARIO_STRUCTURE"
      );
    }
    volumesByName.set(vol.name, freezeVolumeSnapshot(vol));
  }

  const containersById = new Map<string, DockerContainerInspection>();
  const seenNames = new Set<string>();
  for (const rawContainer of data.initialContainers ?? []) {
    const normalizedId = rawContainer.id.toLowerCase();
    const cleanName = rawContainer.name.replace(/^\//, "");
    if (containersById.has(normalizedId) || seenNames.has(cleanName)) {
      throw new MockMutationDispatcherError(
        `Duplicate initial container '${cleanName}' (${normalizedId}) in declarative scenario`,
        "INVALID_SCENARIO_STRUCTURE"
      );
    }
    seenNames.add(cleanName);
    containersById.set(normalizedId, freezeContainerSnapshot(rawContainer));
  }

  const frozenSteps = Object.freeze(
    data.steps.map((step) => Object.freeze({ ...step }))
  );

  const internalState: InternalSimulationState = {
    daemon: Object.freeze({ ...data.daemon }),
    imagesByTag,
    volumesByName,
    containersById,
    steps: frozenSteps,
    nextStepIndex: 0,
    mutationInvocationCount: 0,
    inspectionInvocationCount: 0,
    recordedCommandDigests: [],
    recordedOperations: [],
  };

  const engineToken: MockDockerSimulationEngine = Object.freeze({
    [MOCK_SIMULATION_ENGINE_BRAND]: "MockDockerSimulationEngine" as const,
    kind: "declarative_mock_docker_simulation_engine" as const,
    engineId: crypto.randomUUID(),
  });

  simulationEngineRegistry.set(engineToken, internalState);
  return engineToken;
}

/**
 * Returns a deeply frozen, read-only telemetry and state snapshot of an
 * enrolled declarative simulation engine for deterministic test assertions.
 */
export function getMockSimulationTelemetry(
  engine: MockDockerSimulationEngine
): MockSimulationTelemetrySnapshot {
  const state = assertAuthenticSimulationEngine(engine);

  return Object.freeze({
    mutationInvocationCount: state.mutationInvocationCount,
    inspectionInvocationCount: state.inspectionInvocationCount,
    nextStepIndex: state.nextStepIndex,
    recordedCommandDigests: Object.freeze([...state.recordedCommandDigests]),
    recordedOperations: Object.freeze([...state.recordedOperations]),
    daemon: Object.freeze({ ...state.daemon }),
    currentVolumes: Object.freeze(
      Array.from(state.volumesByName.values()).map((v) => freezeVolumeSnapshot(v))
    ),
    currentContainers: Object.freeze(
      Array.from(state.containersById.values()).map((c) =>
        freezeContainerSnapshot(c)
      )
    ),
  });
}

// =========================================================================
// SECTION IV: PURE COMMAND DIGEST & SCOPE DERIVATION HELPERS
// =========================================================================

/**
 * Computes a deterministic SHA-256 hex digest over a validated
 * DockerMutationCommandSpec.
 */
export function computeMutationCommandSpecDigest(
  commandSpec: DockerMutationCommandSpec
): string {
  verifyMutationCommandSpecIntegrity(commandSpec);

  const canonicalPayload = JSON.stringify({
    kind: commandSpec.kind,
    operationType: commandSpec.operationType,
    targetResourceIdentity: commandSpec.targetResourceIdentity,
    executablePath: commandSpec.executablePath,
    argv: commandSpec.argv,
    expectedDockerContext: commandSpec.expectedDockerContext,
    expectedDockerEndpoint: commandSpec.expectedDockerEndpoint,
    signedRunId: commandSpec.signedRunId,
    metadata: commandSpec.metadata,
    shellInvocationAllowed: commandSpec.shellInvocationAllowed,
    physicalExecutionAuthorized: commandSpec.physicalExecutionAuthorized,
  });

  return crypto.createHash("sha256").update(canonicalPayload, "utf8").digest("hex");
}

/**
 * Strictly narrows a validated DockerMutationCommandSpec discriminated union
 * to its corresponding AuthorizedOperationScope without type casts.
 */
export function deriveOperationScopeFromCommandSpec(
  commandSpec: DockerMutationCommandSpec
): AuthorizedOperationScope {
  verifyMutationCommandSpecIntegrity(commandSpec);

  switch (commandSpec.operationType) {
    case "CREATE_VOLUME":
      return Object.freeze({
        operationType: "CREATE_VOLUME" as const,
        volumeName: commandSpec.metadata.volumeName,
      });

    case "RUN_CONTAINER":
      return Object.freeze({
        operationType: "RUN_CONTAINER" as const,
        containerName: commandSpec.metadata.containerName,
        volumeName: commandSpec.metadata.volumeName,
        immutableImageDigest: commandSpec.metadata.expectedImmutableImageDigest,
      });

    case "STOP_CONTAINER":
      return Object.freeze({
        operationType: "STOP_CONTAINER" as const,
        containerId: commandSpec.metadata.containerId,
        containerName: commandSpec.metadata.containerName,
      });

    case "REMOVE_CONTAINER":
      return Object.freeze({
        operationType: "REMOVE_CONTAINER" as const,
        containerId: commandSpec.metadata.containerId,
        containerName: commandSpec.metadata.containerName,
      });

    case "REMOVE_VOLUME":
      return Object.freeze({
        operationType: "REMOVE_VOLUME" as const,
        volumeName: commandSpec.metadata.volumeName,
      });
  }
}

// =========================================================================
// SECTION V: INTERNAL STATE INSPECTOR & OWNERSHIP VERIFICATION
// =========================================================================

function findSimulatedContainerByName(
  state: InternalSimulationState,
  containerName: string
): DockerContainerInspection | undefined {
  const cleanTarget = containerName.replace(/^\//, "");
  for (const container of state.containersById.values()) {
    if (container.name.replace(/^\//, "") === cleanTarget) {
      return container;
    }
  }
  return undefined;
}

function verifySimulatedVolumeOwnership(
  volume: DockerVolumeInspection,
  expectedRunId: string,
  expectedVolumeName: string
): { valid: true } | { valid: false; diagnosticCode: string; reason: string } {
  if (volume.name !== expectedVolumeName) {
    return {
      valid: false,
      diagnosticCode: "VOLUME_IDENTITY_MISMATCH",
      reason: `Volume name '${volume.name}' does not match expected '${expectedVolumeName}'`,
    };
  }

  if (volume.driver !== "local") {
    return {
      valid: false,
      diagnosticCode: "FOREIGN_VOLUME_REJECTED",
      reason: `Volume '${volume.name}' has unexpected driver '${volume.driver}'`,
    };
  }

  const labels = volume.labels;
  if (!labels || typeof labels !== "object") {
    return {
      valid: false,
      diagnosticCode: "FOREIGN_VOLUME_REJECTED",
      reason: `Volume '${volume.name}' is missing required ownership labels`,
    };
  }

  if (labels[EVIDENCE_TEST_DOCKER_LABEL_RUN_ID] !== expectedRunId) {
    return {
      valid: false,
      diagnosticCode: "FOREIGN_VOLUME_REJECTED",
      reason: `Volume '${volume.name}' run_id label does not match signedRunId`,
    };
  }

  if (
    labels[EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY] !==
    EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE
  ) {
    return {
      valid: false,
      diagnosticCode: "FOREIGN_VOLUME_REJECTED",
      reason: `Volume '${volume.name}' managed_by label does not match harness value`,
    };
  }

  if (
    labels[EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB] !==
    EVIDENCE_TEST_ALLOWED_DATABASE
  ) {
    return {
      valid: false,
      diagnosticCode: "FOREIGN_VOLUME_REJECTED",
      reason: `Volume '${volume.name}' target_database label does not match allowed test database`,
    };
  }

  if (
    typeof labels[EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT] !== "string" ||
    labels[EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT].length === 0
  ) {
    return {
      valid: false,
      diagnosticCode: "FOREIGN_VOLUME_REJECTED",
      reason: `Volume '${volume.name}' is missing required created_at label`,
    };
  }

  if (
    labels[EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION] !== undefined &&
    labels[EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION] !==
      EVIDENCE_DOCKER_HARNESS_VERSION_VALUE
  ) {
    return {
      valid: false,
      diagnosticCode: "FOREIGN_VOLUME_REJECTED",
      reason: `Volume '${volume.name}' harness_version label mismatch`,
    };
  }

  return { valid: true };
}

function verifySimulatedDaemonTrust(
  state: InternalSimulationState,
  session: VerifiedAuthorizationSession,
  commandSpec: DockerMutationCommandSpec
): void {
  const daemon = state.daemon;

  let validatedServerId: string;
  try {
    validatedServerId = validateDockerEngineId(daemon.serverId);
  } catch {
    throw new MockMutationDispatcherError(
      "Simulated daemon Server.ID is malformed",
      "DAEMON_SERVER_ID_MISMATCH"
    );
  }

  if (validatedServerId !== session.grant.targetDaemonServerId) {
    throw new MockMutationDispatcherError(
      "Simulated daemon Server.ID does not match session grant targetDaemonServerId",
      "DAEMON_SERVER_ID_MISMATCH"
    );
  }

  if (
    daemon.contextName !== EXPECTED_DOCKER_CONTEXT ||
    daemon.contextName !== commandSpec.expectedDockerContext ||
    daemon.contextName !== session.grant.targetDockerContext
  ) {
    throw new MockMutationDispatcherError(
      `Simulated Docker context '${daemon.contextName}' is not '${EXPECTED_DOCKER_CONTEXT}'`,
      "CONTEXT_NOT_APPROVED"
    );
  }

  if (!daemon.isAmbientCurrent) {
    throw new MockMutationDispatcherError(
      "Simulated Docker context 'desktop-linux' is not the ambient active context",
      "CONTEXT_NOT_CURRENT"
    );
  }

  if (
    daemon.endpoint !== EXPECTED_DOCKER_ENDPOINT ||
    daemon.endpoint !== commandSpec.expectedDockerEndpoint ||
    daemon.endpoint !== session.grant.targetDockerEndpoint
  ) {
    throw new MockMutationDispatcherError(
      "Simulated Docker endpoint does not match approved local named pipe",
      "ENDPOINT_PATH_MISMATCH"
    );
  }

  if (daemon.os.toLowerCase() !== "linux") {
    throw new MockMutationDispatcherError(
      `Simulated Docker daemon OS '${daemon.os}' is unauthorized; Linux container engine required`,
      "DAEMON_PLATFORM_UNAUTHORIZED"
    );
  }
}

/**
 * Evaluates pre-dispatch daemon trust, image identity, collision absence,
 * and resource ownership against the module-owned simulation state, returning
 * a deterministic SHA-256 digest of the pre-inspection snapshot.
 */
function inspectAndVerifyPreconditions(
  state: InternalSimulationState,
  session: VerifiedAuthorizationSession,
  commandSpec: DockerMutationCommandSpec
): string {
  state.inspectionInvocationCount += 1;

  verifySimulatedDaemonTrust(state, session, commandSpec);

  const expectedRunId = session.grant.runId;
  if (commandSpec.signedRunId !== expectedRunId) {
    throw new MockMutationDispatcherError(
      "Command signedRunId does not match session grant runId",
      "CLAIM_COMMAND_RUN_ID_MISMATCH"
    );
  }

  switch (commandSpec.operationType) {
    case "CREATE_VOLUME": {
      const targetVolName = commandSpec.metadata.volumeName;
      const existingVol = state.volumesByName.get(targetVolName);
      if (existingVol) {
        throw new MockMutationDispatcherError(
          `Pre-dispatch collision: volume '${targetVolName}' already exists`,
          "VOLUME_NAME_COLLISION"
        );
      }

      return crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            op: "CREATE_VOLUME",
            serverId: state.daemon.serverId,
            context: state.daemon.contextName,
            endpoint: state.daemon.endpoint,
            volumeName: targetVolName,
            volumeExists: false,
          }),
          "utf8"
        )
        .digest("hex");
    }

    case "RUN_CONTAINER": {
      const imageEntry = state.imagesByTag.get(EVIDENCE_TEST_DOCKER_IMAGE);
      if (!imageEntry || !imageEntry.repoTags.includes(EVIDENCE_TEST_DOCKER_IMAGE)) {
        throw new MockMutationDispatcherError(
          `Required image '${EVIDENCE_TEST_DOCKER_IMAGE}' is not present in simulated daemon`,
          "IMAGE_NOT_FOUND"
        );
      }

      if (
        imageEntry.id !== commandSpec.metadata.expectedImmutableImageDigest ||
        imageEntry.id !== session.grant.targetImmutableImageDigest
      ) {
        throw new MockMutationDispatcherError(
          "Simulated image digest does not match expected immutable image digest",
          "IMAGE_DIGEST_MISMATCH"
        );
      }

      const existingContainer = findSimulatedContainerByName(
        state,
        commandSpec.metadata.containerName
      );
      if (existingContainer) {
        throw new MockMutationDispatcherError(
          `Pre-dispatch collision: container '${commandSpec.metadata.containerName}' already exists`,
          "CONTAINER_NAME_COLLISION"
        );
      }

      // Check port 5433 collision across any running container
      for (const c of state.containersById.values()) {
        if (
          c.running &&
          c.portBindings.some(
            (p) =>
              p.hostIp === EVIDENCE_TEST_ALLOWED_HOST &&
              p.hostPort === EVIDENCE_TEST_ALLOWED_PORT
          )
        ) {
          throw new MockMutationDispatcherError(
            `Dedicated test port ${EVIDENCE_TEST_ALLOWED_PORT} is already occupied in simulated daemon`,
            "PORT_OCCUPIED"
          );
        }
      }

      const existingVol = state.volumesByName.get(commandSpec.metadata.volumeName);
      if (!existingVol) {
        throw new MockMutationDispatcherError(
          `Pre-dispatch prerequisite missing: volume '${commandSpec.metadata.volumeName}' does not exist`,
          "DATA_VOLUME_NOT_FOUND"
        );
      }

      const volOwnership = verifySimulatedVolumeOwnership(
        existingVol,
        expectedRunId,
        commandSpec.metadata.volumeName
      );
      if (!volOwnership.valid) {
        throw new MockMutationDispatcherError(
          volOwnership.reason,
          volOwnership.diagnosticCode
        );
      }

      return crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            op: "RUN_CONTAINER",
            serverId: state.daemon.serverId,
            context: state.daemon.contextName,
            endpoint: state.daemon.endpoint,
            imageId: imageEntry.id,
            volumeName: existingVol.name,
            volumeLabels: existingVol.labels,
            containerAbsent: true,
          }),
          "utf8"
        )
        .digest("hex");
    }

    case "STOP_CONTAINER": {
      const targetId = commandSpec.metadata.containerId.toLowerCase();
      const container = state.containersById.get(targetId);
      if (!container) {
        throw new MockMutationDispatcherError(
          `Target container '${targetId}' not found in simulated daemon`,
          "CONTAINER_NOT_FOUND"
        );
      }

      const secretMount = container.mounts.find(
        (m) => m.destination === EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST
      );
      const expectedSecretSource = secretMount?.source ?? "";

      const validation = validateDockerContainerInspection(container, {
        expectedRunId,
        expectedContainerId: targetId,
        expectedImageId: session.grant.targetImmutableImageDigest,
        expectedSecretSourcePath: expectedSecretSource,
        validationMode: "teardown",
      });

      if (!validation.valid) {
        throw new MockMutationDispatcherError(
          `Pre-stop container ownership validation failed: ${validation.reason}`,
          validation.diagnosticCode
        );
      }

      if (!container.running) {
        throw new MockMutationDispatcherError(
          `Target container '${targetId}' is already stopped`,
          "CONTAINER_NOT_RUNNING"
        );
      }

      return crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            op: "STOP_CONTAINER",
            serverId: state.daemon.serverId,
            containerId: container.id,
            containerName: container.name,
            running: container.running,
            imageId: container.imageId,
          }),
          "utf8"
        )
        .digest("hex");
    }

    case "REMOVE_CONTAINER": {
      const targetId = commandSpec.metadata.containerId.toLowerCase();
      const container = state.containersById.get(targetId);
      if (!container) {
        throw new MockMutationDispatcherError(
          `Target container '${targetId}' not found for removal`,
          "CONTAINER_NOT_FOUND"
        );
      }

      const secretMount = container.mounts.find(
        (m) => m.destination === EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST
      );
      const expectedSecretSource = secretMount?.source ?? "";

      const validation = validateDockerContainerInspection(container, {
        expectedRunId,
        expectedContainerId: targetId,
        expectedImageId: session.grant.targetImmutableImageDigest,
        expectedSecretSourcePath: expectedSecretSource,
        validationMode: "teardown",
      });

      if (!validation.valid) {
        throw new MockMutationDispatcherError(
          `Pre-remove container ownership validation failed: ${validation.reason}`,
          validation.diagnosticCode
        );
      }

      if (container.running) {
        throw new MockMutationDispatcherError(
          `Refusing to remove running container '${targetId}'; stop container first`,
          "CONTAINER_STILL_RUNNING"
        );
      }

      return crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            op: "REMOVE_CONTAINER",
            serverId: state.daemon.serverId,
            containerId: container.id,
            containerName: container.name,
            running: container.running,
            imageId: container.imageId,
          }),
          "utf8"
        )
        .digest("hex");
    }

    case "REMOVE_VOLUME": {
      const targetVolName = commandSpec.metadata.volumeName;
      const existingVol = state.volumesByName.get(targetVolName);
      if (!existingVol) {
        throw new MockMutationDispatcherError(
          `Target volume '${targetVolName}' not found for removal`,
          "VOLUME_NOT_FOUND"
        );
      }

      const volOwnership = verifySimulatedVolumeOwnership(
        existingVol,
        expectedRunId,
        targetVolName
      );
      if (!volOwnership.valid) {
        throw new MockMutationDispatcherError(
          volOwnership.reason,
          volOwnership.diagnosticCode
        );
      }

      // Reject volume removal if any container still mounts it or belongs to this runId
      for (const container of state.containersById.values()) {
        const mountsVolume = container.mounts.some(
          (m) => m.type === "volume" && m.name === targetVolName
        );
        const sameRun =
          container.labels[EVIDENCE_TEST_DOCKER_LABEL_RUN_ID] === expectedRunId ||
          container.name.replace(/^\//, "") ===
          `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${expectedRunId}`;
        if (mountsVolume || sameRun) {
          throw new MockMutationDispatcherError(
            `Volume '${targetVolName}' is still referenced by container '${container.id}'`,
            "VOLUME_IN_USE"
          );
        }
      }

      return crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            op: "REMOVE_VOLUME",
            serverId: state.daemon.serverId,
            volumeName: existingVol.name,
            driver: existingVol.driver,
            labels: existingVol.labels,
          }),
          "utf8"
        )
        .digest("hex");
    }
  }
}

function deriveDeterministicContainerId(
  commandSpec: DockerMutationCommandSpec,
  stepIndex: number,
  explicitId?: string
): string {
  if (explicitId !== undefined) {
    return validateContainerId(explicitId).toLowerCase();
  }
  return crypto
    .createHash("sha256")
    .update(
      `simulated-container:${commandSpec.signedRunId}:${stepIndex}:${computeMutationCommandSpecDigest(commandSpec)}`,
      "utf8"
    )
    .digest("hex")
    .toLowerCase();
}

function applySimulatedStateMutation(
  state: InternalSimulationState,
  commandSpec: DockerMutationCommandSpec,
  stepIndex: number,
  explicitContainerId?: string,
  anomaly?: DeclarativePostMutationAnomaly
): string {
  switch (commandSpec.operationType) {
    case "CREATE_VOLUME": {
      const volName = commandSpec.metadata.volumeName;
      if (anomaly?.anomaly !== "omit_created_resource") {
        const driver =
          anomaly?.anomaly === "corrupt_volume_driver"
            ? anomaly.driver
            : commandSpec.metadata.driver;
        const labels =
          anomaly?.anomaly === "corrupt_volume_labels"
            ? anomaly.labels
            : commandSpec.metadata.labels;
        state.volumesByName.set(
          volName,
          freezeVolumeSnapshot({
            name: volName,
            driver,
            labels,
          })
        );
      }
      break;
    }

    case "RUN_CONTAINER": {
      const containerId = deriveDeterministicContainerId(
        commandSpec,
        stepIndex,
        explicitContainerId
      );
      if (state.containersById.has(containerId)) {
        // A declarative generatedContainerId must never replace an existing container entry.
        // Reject collision regardless of whether existing container has different name, runId, or port.
        // Preserve original container completely untouched.
        return containerId;
      }
      if (anomaly?.anomaly !== "omit_created_resource") {
        if (anomaly?.anomaly === "corrupt_container_inspection") {
          state.containersById.set(
            containerId,
            freezeContainerSnapshot(anomaly.patchedInspection)
          );
        } else {
          const createdContainer: DockerContainerInspection = freezeContainerSnapshot({
            id: containerId,
            name: commandSpec.metadata.containerName,
            image: commandSpec.metadata.imageTagReference,
            imageId: commandSpec.metadata.expectedImmutableImageDigest,
            running: true,
            labels: commandSpec.metadata.labels,
            portBindings: [
              {
                hostIp: commandSpec.metadata.hostIp,
                hostPort: String(commandSpec.metadata.hostPort),
                containerPort: `${commandSpec.metadata.containerPort}/tcp`,
              },
            ],
            mounts: [
              {
                type: "volume",
                name: commandSpec.metadata.volumeName,
                destination: commandSpec.metadata.dataVolumeMountDestination,
                rw: true,
              },
              {
                type: "bind",
                source: commandSpec.metadata.normalizedSecretFilePath,
                destination: commandSpec.metadata.secretMountDestination,
                rw: false,
              },
            ],
          });
          state.containersById.set(containerId, createdContainer);
        }
      }
      return containerId;
    }

    case "STOP_CONTAINER": {
      const targetId = commandSpec.metadata.containerId.toLowerCase();
      const existing = state.containersById.get(targetId);
      if (existing && anomaly?.anomaly !== "leave_container_running_after_stop") {
        state.containersById.set(
          targetId,
          freezeContainerSnapshot({
            ...existing,
            running: false,
          })
        );
      }
      return targetId;
    }

    case "REMOVE_CONTAINER": {
      const targetId = commandSpec.metadata.containerId.toLowerCase();
      if (anomaly?.anomaly !== "leave_resource_present_after_remove") {
        state.containersById.delete(targetId);
      }
      return targetId;
    }

    case "REMOVE_VOLUME": {
      const volName = commandSpec.metadata.volumeName;
      if (anomaly?.anomaly !== "leave_resource_present_after_remove") {
        state.volumesByName.delete(volName);
      }
      return volName;
    }
  }

  return commandSpec.metadata.volumeName;
}

function applyPostMutationDaemonAnomaly(
  state: InternalSimulationState,
  anomaly?: DeclarativePostMutationAnomaly
): void {
  if (!anomaly) {
    return;
  }
  switch (anomaly.anomaly) {
    case "daemon_server_id_drift":
      state.daemon = Object.freeze({
        ...state.daemon,
        serverId: anomaly.driftedServerId,
      });
      break;
    case "context_drift":
      state.daemon = Object.freeze({
        ...state.daemon,
        contextName: anomaly.driftedContextName,
      });
      break;
    case "endpoint_drift":
      state.daemon = Object.freeze({
        ...state.daemon,
        endpoint: anomaly.driftedEndpoint,
      });
      break;
    case "ambient_context_not_current":
      state.daemon = Object.freeze({
        ...state.daemon,
        isAmbientCurrent: false,
      });
      break;
    case "daemon_os_drift":
      state.daemon = Object.freeze({
        ...state.daemon,
        os: anomaly.driftedOs,
      });
      break;
    default:
      break;
  }
}

function executeDeclarativeMutationStep(
  state: InternalSimulationState,
  commandSpec: DockerMutationCommandSpec
): MockMutationRawInvocationState {
  const stepIndex = state.nextStepIndex;
  const directive = state.steps[stepIndex];

  state.nextStepIndex += 1;
  state.mutationInvocationCount += 1;
  state.recordedCommandDigests.push(computeMutationCommandSpecDigest(commandSpec));
  state.recordedOperations.push(commandSpec.operationType);

  if (!directive) {
    return {
      stage: "post_dispatch_lost_response",
      reason: "No declarative simulation step remained for dispatch invocation",
    };
  }

  if (
    directive.expectedOperationType !== undefined &&
    directive.expectedOperationType !== commandSpec.operationType
  ) {
    return {
      stage: "post_dispatch_transport_error",
      error: new Error(
        `Declarative step ${stepIndex} expected operation '${directive.expectedOperationType}' but received '${commandSpec.operationType}'`
      ),
    };
  }

  switch (directive.kind) {
    case "deterministic_success": {
      const echoedIdentifier = applySimulatedStateMutation(
        state,
        commandSpec,
        stepIndex,
        directive.generatedContainerId,
        directive.postMutationAnomaly
      );
      applyPostMutationDaemonAnomaly(state, directive.postMutationAnomaly);

      const subprocessResult: SubprocessResult = Object.freeze({
        stdout: `${echoedIdentifier}\n`,
        stderr: "",
        exitCode: 0,
      });

      return {
        stage: "post_dispatch_completed",
        subprocessResult,
      };
    }

    case "subprocess_exit": {
      if (directive.applyResourceMutationBeforeExit === true) {
        applySimulatedStateMutation(
          state,
          commandSpec,
          stepIndex,
          directive.generatedContainerId
        );
      }
      const subprocessResult: SubprocessResult = Object.freeze({
        stdout: directive.stdout,
        stderr: directive.stderr,
        exitCode: directive.exitCode,
      });
      return {
        stage: "post_dispatch_completed",
        subprocessResult,
      };
    }

    case "transport_error": {
      if (directive.applyResourceMutationBeforeError === true) {
        applySimulatedStateMutation(
          state,
          commandSpec,
          stepIndex,
          directive.generatedContainerId
        );
      }
      const synthErr = new Error(directive.message);
      if (directive.errorKind === "AbortError") {
        synthErr.name = "AbortError";
      } else if (directive.errorKind !== "GENERIC_ERROR") {
        Object.defineProperty(synthErr, "code", {
          value: directive.errorKind,
          enumerable: true,
          configurable: true,
        });
      }
      return {
        stage: "post_dispatch_transport_error",
        error: synthErr,
      };
    }

    case "lost_response": {
      if (directive.applyResourceMutationBeforeLoss === true) {
        applySimulatedStateMutation(
          state,
          commandSpec,
          stepIndex,
          directive.generatedContainerId
        );
      }
      return {
        stage: "post_dispatch_lost_response",
        reason: directive.reason,
      };
    }
  }
}

interface InternalPostDispatchVerificationResult {
  readonly passed: boolean;
  readonly diagnosticCode: string;
  readonly reason: string;
  readonly postInspectionDigest?: string | undefined;
  readonly verifiedContainerId?: string | undefined;
}

/**
 * Inspects simulated state independently of the raw mutation result to verify
 * daemon invariance and operation-specific postconditions.
 */
function verifySimulatedPostDispatchState(
  state: InternalSimulationState,
  session: VerifiedAuthorizationSession,
  commandSpec: DockerMutationCommandSpec,
  rawInvocationState: MockMutationRawInvocationState
): InternalPostDispatchVerificationResult {
  state.inspectionInvocationCount += 1;

  try {
    verifySimulatedDaemonTrust(state, session, commandSpec);
  } catch (err: unknown) {
    const code =
      err instanceof MockMutationDispatcherError
        ? err.diagnosticCode
        : "POST_DISPATCH_DAEMON_DRIFT";
    const msg =
      err instanceof Error
        ? sanitizeErrorMessage(err.message)
        : "Post-dispatch daemon identity or context drifted";
    return {
      passed: false,
      diagnosticCode: code,
      reason: msg,
    };
  }

  if (
    rawInvocationState.stage !== "post_dispatch_completed" ||
    rawInvocationState.subprocessResult.exitCode !== 0
  ) {
    return {
      passed: false,
      diagnosticCode: "RAW_INVOCATION_NOT_ZERO_EXIT",
      reason: "Raw invocation did not complete with exit code 0",
    };
  }

  const trimmedStdout = rawInvocationState.subprocessResult.stdout.trim();

  switch (commandSpec.operationType) {
    case "CREATE_VOLUME": {
      const targetVolName = commandSpec.metadata.volumeName;
      const vol = state.volumesByName.get(targetVolName);
      if (!vol) {
        return {
          passed: false,
          diagnosticCode: "VOLUME_OWNERSHIP_VERIFICATION_FAILED",
          reason: `Created volume '${targetVolName}' was not found during post-dispatch inspection`,
        };
      }

      if (vol.driver !== commandSpec.metadata.driver) {
        return {
          passed: false,
          diagnosticCode: "VOLUME_OWNERSHIP_VERIFICATION_FAILED",
          reason: `Created volume driver '${vol.driver}' does not match command metadata driver '${commandSpec.metadata.driver}'`,
        };
      }

      const ownership = verifySimulatedVolumeOwnership(
        vol,
        commandSpec.signedRunId,
        targetVolName
      );
      if (!ownership.valid) {
        return {
          passed: false,
          diagnosticCode: ownership.diagnosticCode,
          reason: ownership.reason,
        };
      }

      const expectedLabels = commandSpec.metadata.labels;
      const actualLabels = vol.labels ?? {};

      for (const [key, expectedVal] of Object.entries(expectedLabels)) {
        if (actualLabels[key] !== expectedVal) {
          return {
            passed: false,
            diagnosticCode: "VOLUME_OWNERSHIP_VERIFICATION_FAILED",
            reason: `Created volume label '${key}' mismatch: expected '${expectedVal}', got '${actualLabels[key] ?? "undefined"}'`,
          };
        }
      }

      for (const actualKey of Object.keys(actualLabels)) {
        if (!(actualKey in expectedLabels)) {
          return {
            passed: false,
            diagnosticCode: "VOLUME_OWNERSHIP_VERIFICATION_FAILED",
            reason: `Created volume contains unexpected ownership label '${actualKey}'`,
          };
        }
      }

      const digest = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            op: "CREATE_VOLUME_POST",
            serverId: state.daemon.serverId,
            volume: vol,
          }),
          "utf8"
        )
        .digest("hex");

      return {
        passed: true,
        diagnosticCode: "OK",
        reason: "Verified volume creation and ownership labels",
        postInspectionDigest: digest,
      };
    }

    case "RUN_CONTAINER": {
      if (!CONTAINER_ID_64_REGEX.test(trimmedStdout)) {
        return {
          passed: false,
          diagnosticCode: "CONTAINER_ID_STDOUT_MALFORMED",
          reason: "Stdout is not a valid 64-hex container ID",
        };
      }

      const candidateId = trimmedStdout.toLowerCase();
      const container = state.containersById.get(candidateId);
      if (!container) {
        return {
          passed: false,
          diagnosticCode: "CONTAINER_OWNERSHIP_VERIFICATION_FAILED",
          reason: `Launched container '${candidateId}' was not found during post-dispatch inspection`,
        };
      }

      if (
        container.name.replace(/^\//, "") !==
        commandSpec.metadata.containerName.replace(/^\//, "")
      ) {
        return {
          passed: false,
          diagnosticCode: "CONTAINER_ID_COLLISION",
          reason: `Post-dispatch container ID collision: container '${candidateId}' belongs to existing container '${container.name}' rather than requested '${commandSpec.metadata.containerName}'`,
        };
      }

      const validation = validateDockerContainerInspection(container, {
        expectedRunId: commandSpec.signedRunId,
        expectedContainerId: candidateId,
        expectedImageId: commandSpec.metadata.expectedImmutableImageDigest,
        expectedSecretSourcePath: commandSpec.metadata.normalizedSecretFilePath,
        validationMode: "connection",
      });

      if (!validation.valid) {
        return {
          passed: false,
          diagnosticCode: validation.diagnosticCode,
          reason: validation.reason,
        };
      }

      if (
        container.labels[EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT] !==
        String(EVIDENCE_TEST_ALLOWED_PORT_NUM) ||
        container.labels[EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT] !==
        commandSpec.metadata.labels[EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT] ||
        container.labels[EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION] !==
        commandSpec.metadata.labels[EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION]
      ) {
        return {
          passed: false,
          diagnosticCode: "CONTAINER_OWNERSHIP_VERIFICATION_FAILED",
          reason: "Container audit labels do not match expected command metadata labels",
        };
      }

      const digest = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            op: "RUN_CONTAINER_POST",
            serverId: state.daemon.serverId,
            container,
          }),
          "utf8"
        )
        .digest("hex");

      return {
        passed: true,
        diagnosticCode: "OK",
        reason: "Verified container launch, image digest, mounts, port, and ownership labels",
        postInspectionDigest: digest,
        verifiedContainerId: candidateId,
      };
    }

    case "STOP_CONTAINER": {
      const targetId = commandSpec.metadata.containerId.toLowerCase();
      const container = state.containersById.get(targetId);
      if (!container) {
        return {
          passed: false,
          diagnosticCode: "CONTAINER_STOP_RECONCILIATION_FAILED",
          reason: `Stopped container '${targetId}' unexpectedly disappeared during stop reconciliation`,
        };
      }

      const secretMount = container.mounts.find(
        (m) => m.destination === EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST
      );
      const validation = validateDockerContainerInspection(container, {
        expectedRunId: commandSpec.signedRunId,
        expectedContainerId: targetId,
        expectedImageId: session.grant.targetImmutableImageDigest,
        expectedSecretSourcePath: secretMount?.source ?? "",
        validationMode: "teardown",
      });

      if (!validation.valid) {
        return {
          passed: false,
          diagnosticCode: validation.diagnosticCode,
          reason: validation.reason,
        };
      }

      if (container.running) {
        return {
          passed: false,
          diagnosticCode: "CONTAINER_STILL_RUNNING_AFTER_STOP",
          reason: `Container '${targetId}' is still running after STOP_CONTAINER`,
        };
      }

      const digest = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            op: "STOP_CONTAINER_POST",
            serverId: state.daemon.serverId,
            containerId: container.id,
            running: container.running,
          }),
          "utf8"
        )
        .digest("hex");

      return {
        passed: true,
        diagnosticCode: "OK",
        reason: "Verified owned container stopped state",
        postInspectionDigest: digest,
        verifiedContainerId: targetId,
      };
    }

    case "REMOVE_CONTAINER": {
      const targetId = commandSpec.metadata.containerId.toLowerCase();
      const byId = state.containersById.get(targetId);
      const byName = findSimulatedContainerByName(
        state,
        commandSpec.metadata.containerName
      );
      if (byId || byName) {
        return {
          passed: false,
          diagnosticCode: "CONTAINER_LINGERING_AFTER_REMOVE",
          reason: `Container '${targetId}' is still present after REMOVE_CONTAINER`,
        };
      }

      const digest = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            op: "REMOVE_CONTAINER_POST",
            serverId: state.daemon.serverId,
            containerId: targetId,
            absent: true,
          }),
          "utf8"
        )
        .digest("hex");

      return {
        passed: true,
        diagnosticCode: "OK",
        reason: "Verified container absence after removal",
        postInspectionDigest: digest,
        verifiedContainerId: targetId,
      };
    }

    case "REMOVE_VOLUME": {
      const targetVolName = commandSpec.metadata.volumeName;
      const vol = state.volumesByName.get(targetVolName);
      if (vol) {
        return {
          passed: false,
          diagnosticCode: "VOLUME_LINGERING_AFTER_REMOVE",
          reason: `Volume '${targetVolName}' is still present after REMOVE_VOLUME`,
        };
      }

      const digest = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            op: "REMOVE_VOLUME_POST",
            serverId: state.daemon.serverId,
            volumeName: targetVolName,
            absent: true,
          }),
          "utf8"
        )
        .digest("hex");

      return {
        passed: true,
        diagnosticCode: "OK",
        reason: "Verified volume absence after removal",
        postInspectionDigest: digest,
      };
    }
  }
}

// =========================================================================
// SECTION VI: LEDGER-BOUND COORDINATION & SINGLE-USE CAPABILITY REGISTRIES
// =========================================================================

export interface SingleUseDispatchCapability {
  readonly [SINGLE_USE_CAPABILITY_BRAND]: "SingleUseDispatchCapability";
  readonly kind: "single_use_dispatch_capability";
  readonly claimId: string;
  readonly sessionId: string;
  readonly ticketId: string;
  readonly signedRunId: string;
  readonly resourceGeneration: number;
  readonly operationType: SupportedDockerMutationOperation;
  readonly targetResourceIdentity: string;
  readonly commandSpecDigest: string;
  readonly preInspectionDigest: string;
}

interface KnownClaimSnapshot {
  readonly claimId: string;
  readonly sessionId: string;
  readonly ticketId: string;
  readonly operationType: AuthorizedOperationType;
  readonly resourceGeneration: number;
  readonly targetResourceIdentity: string;
  readonly idempotencyKey: string;
  readonly status: DispatchClaimStatus;
  readonly claimedAt: string;
  readonly transitionHistory: readonly ClaimTransitionRecord[];
}

interface InternalCapabilityRecord {
  readonly capabilityToken: SingleUseDispatchCapability;
  readonly ledger: InMemoryDispatchClaimLedger;
  readonly authorizer: OperatorAuthorizer;
  readonly simulationEngine: MockDockerSimulationEngine;
  readonly session: VerifiedAuthorizationSession;
  readonly claimId: string;
  readonly sessionId: string;
  readonly ticketId: string;
  readonly signedRunId: string;
  readonly resourceGeneration: number;
  readonly operationType: SupportedDockerMutationOperation;
  readonly targetResourceIdentity: string;
  readonly commandSpecDigest: string;
  readonly preInspectionDigest: string;
  readonly transitionAuthority: DispatchTransitionAuthority;
  state: DispatchCapabilityLifecycleState;
}

interface LedgerCoordinationState {
  readonly ledger: InMemoryDispatchClaimLedger;
  readonly authorizer: OperatorAuthorizer;
  readonly simulationEngine: MockDockerSimulationEngine;
  readonly sessionMutex: AsyncKeyMutex;
  readonly engineMutationMutex: AsyncKeyMutex;
  readonly capabilitiesByClaimId: Map<string, InternalCapabilityRecord>;
  readonly dispatcherOwnedClaimIds: Set<string>;
  readonly knownClaimsById: Map<string, KnownClaimSnapshot>;
  readonly latchedSessions: Map<string, string>;
}

const ledgerCoordinationRegistry = new WeakMap<
  InMemoryDispatchClaimLedger,
  LedgerCoordinationState
>();

const capabilityRegistry = new WeakMap<
  object,
  InternalCapabilityRecord
>();

function snapshotClaim(claim: DispatchClaim): KnownClaimSnapshot {
  return Object.freeze({
    claimId: claim.claimId,
    sessionId: claim.operation.sessionId,
    ticketId: claim.operation.ticketId,
    operationType: claim.operation.operationType,
    resourceGeneration: claim.operation.resourceGeneration,
    targetResourceIdentity: claim.operation.targetResourceIdentity,
    idempotencyKey: claim.operation.idempotencyKey,
    status: claim.status,
    claimedAt: claim.claimedAt,
    transitionHistory: Object.freeze(
      claim.transitionHistory.map((t) =>
        Object.freeze({
          fromStatus: t.fromStatus,
          toStatus: t.toStatus,
          timestamp: t.timestamp,
          details: t.details,
        })
      )
    ),
  });
}

function doesClaimMatchSnapshot(
  actual: DispatchClaim,
  expected: KnownClaimSnapshot
): boolean {
  if (
    actual.claimId !== expected.claimId ||
    actual.operation.sessionId !== expected.sessionId ||
    actual.operation.ticketId !== expected.ticketId ||
    actual.operation.operationType !== expected.operationType ||
    actual.operation.resourceGeneration !== expected.resourceGeneration ||
    actual.operation.targetResourceIdentity !== expected.targetResourceIdentity ||
    actual.operation.idempotencyKey !== expected.idempotencyKey ||
    actual.status !== expected.status ||
    actual.claimedAt !== expected.claimedAt ||
    actual.transitionHistory.length !== expected.transitionHistory.length
  ) {
    return false;
  }

  for (let i = 0; i < expected.transitionHistory.length; i += 1) {
    const a = actual.transitionHistory[i];
    const e = expected.transitionHistory[i];
    if (
      !a ||
      !e ||
      a.fromStatus !== e.fromStatus ||
      a.toStatus !== e.toStatus ||
      a.timestamp !== e.timestamp ||
      a.details !== e.details
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Reconciles the ledger's current claims against the dispatcher coordination
 * snapshot. Detects foreign claims, external transitions, or unknown session
 * activity, latching affected sessions fail-closed.
 *
 * SESSION ISOLATION GUARANTEE:
 * Detects actual interference with the target session. Foreign claims belonging
 * to unrelated sessions latch the foreign session, but do not automatically
 * poison an unrelated healthy target session. However, if any dispatcher-owned
 * claim has been tampered with or disappeared, or if global ledger corruption
 * prevents determining the affected session, it fails closed distinctly.
 */
async function reconcileLedgerIntegrity(
  coordination: LedgerCoordinationState,
  targetSessionId: string
): Promise<void> {
  let allLedgerClaims: readonly DispatchClaim[];
  try {
    allLedgerClaims = await coordination.ledger.listClaims();
  } catch (err: unknown) {
    coordination.latchedSessions.set(
      targetSessionId,
      "LEDGER_INTEGRITY_READ_FAILED"
    );
    throw new MockMutationDispatcherError(
      `Globally unresolvable ledger integrity failure: failed to list claims (${err instanceof Error ? err.message : String(err)})`,
      "LEDGER_INTEGRITY_READ_FAILED"
    );
  }

  // 0. Validate global ledger claim shape and unresolvable corruption
  if (!Array.isArray(allLedgerClaims)) {
    coordination.latchedSessions.set(
      targetSessionId,
      "GLOBAL_LEDGER_CORRUPTION_DETECTED"
    );
    throw new MockMutationDispatcherError(
      "Globally unresolvable ledger integrity failure: ledger returned non-array claim list",
      "GLOBAL_LEDGER_CORRUPTION_DETECTED"
    );
  }

  for (const c of allLedgerClaims) {
    if (
      !c ||
      typeof c !== "object" ||
      typeof c.claimId !== "string" ||
      !c.operation ||
      typeof c.operation !== "object" ||
      typeof c.operation.sessionId !== "string"
    ) {
      coordination.latchedSessions.set(
        targetSessionId,
        "GLOBAL_LEDGER_CORRUPTION_DETECTED"
      );
      throw new MockMutationDispatcherError(
        "Globally unresolvable ledger integrity failure: claim record is structurally malformed or missing sessionId",
        "GLOBAL_LEDGER_CORRUPTION_DETECTED"
      );
    }
  }

  // 1. Check if any known dispatcher-owned claim disappeared or mutated out-of-band
  for (const [knownClaimId, expectedSnap] of coordination.knownClaimsById.entries()) {
    const found = allLedgerClaims.find((c) => c.claimId === knownClaimId);
    if (!found || !doesClaimMatchSnapshot(found, expectedSnap)) {
      // Latch the session that owns the tampered claim
      coordination.latchedSessions.set(
        expectedSnap.sessionId,
        "EXTERNAL_LEDGER_CONTAMINATION_DETECTED"
      );
      if (expectedSnap.sessionId === targetSessionId) {
        throw new MockMutationDispatcherError(
          "Ledger contamination detected: dispatcher-owned claim was modified or removed externally in target session",
          "EXTERNAL_LEDGER_CONTAMINATION_DETECTED"
        );
      }
    }
  }

  // 2. Check foreign claims (claims not created through this coordination state)
  let foreignClaimInTargetSession: DispatchClaim | undefined;
  for (const ledgerClaim of allLedgerClaims) {
    if (!coordination.dispatcherOwnedClaimIds.has(ledgerClaim.claimId)) {
      // Always latch the foreign claim's session fail-closed
      coordination.latchedSessions.set(
        ledgerClaim.operation.sessionId,
        "EXTERNAL_LEDGER_CONTAMINATION_DETECTED"
      );
      if (ledgerClaim.operation.sessionId === targetSessionId) {
        foreignClaimInTargetSession = ledgerClaim;
      }
    }
  }

  if (foreignClaimInTargetSession) {
    throw new MockMutationDispatcherError(
      `Ledger contamination detected: foreign claim '${foreignClaimInTargetSession.claimId}' was created outside cooperating dispatchers in target session`,
      "EXTERNAL_LEDGER_CONTAMINATION_DETECTED"
    );
  }
}

function assertAuthenticCapability(
  capability: unknown
): InternalCapabilityRecord {
  if (
    typeof capability !== "object" ||
    capability === null ||
    util.types.isProxy(capability) ||
    Object.getPrototypeOf(capability) !== Object.prototype ||
    !Object.isFrozen(capability)
  ) {
    throw new MockMutationDispatcherError(
      "Untrusted dispatch capability: capability token must be a frozen plain object issued by MockDockerMutationDispatcher",
      "UNTRUSTED_DISPATCH_CAPABILITY"
    );
  }

  const record = capabilityRegistry.get(capability);
  if (!record || record.capabilityToken !== capability) {
    throw new MockMutationDispatcherError(
      "Untrusted dispatch capability: capability token was not issued by MockDockerMutationDispatcher",
      "UNTRUSTED_DISPATCH_CAPABILITY"
    );
  }

  const cap = record.capabilityToken;
  if (
    cap[SINGLE_USE_CAPABILITY_BRAND] !== "SingleUseDispatchCapability" ||
    cap.kind !== "single_use_dispatch_capability" ||
    cap.claimId !== record.claimId ||
    cap.sessionId !== record.sessionId ||
    cap.ticketId !== record.ticketId ||
    cap.signedRunId !== record.signedRunId ||
    cap.resourceGeneration !== record.resourceGeneration ||
    cap.operationType !== record.operationType ||
    cap.targetResourceIdentity !== record.targetResourceIdentity ||
    cap.commandSpecDigest !== record.commandSpecDigest ||
    cap.preInspectionDigest !== record.preInspectionDigest
  ) {
    throw new MockMutationDispatcherError(
      "Untrusted dispatch capability: capability fields do not match internal binding",
      "UNTRUSTED_DISPATCH_CAPABILITY"
    );
  }

  return record;
}

// =========================================================================
// SECTION VII: MOCK DOCKER MUTATION DISPATCHER
// =========================================================================

export interface MockDockerMutationDispatcherOptions {
  readonly authorizer: OperatorAuthorizer;
  readonly ledger: InMemoryDispatchClaimLedger;
  readonly simulationEngine: MockDockerSimulationEngine;
}

export interface AcquireDispatchCapabilityParams {
  readonly session: VerifiedAuthorizationSession;
  readonly commandSpec: DockerMutationCommandSpec;
  readonly resourceGeneration: number;
  readonly dispatchClaimId?: string | undefined;
}

export interface ExecuteMutationWithCapabilityParams {
  readonly capability: SingleUseDispatchCapability;
  readonly session: VerifiedAuthorizationSession;
  readonly commandSpec: DockerMutationCommandSpec;
  readonly terminalizeUnknownAsBlocked?: boolean | undefined;
}

export interface MockMutationDispatchResult {
  readonly claim: DispatchClaim;
  readonly classification: ClassifiedMockMutationOutcome;
  readonly commandSpecDigest: string;
  readonly preInspectionDigest: string;
  readonly postInspectionDigest?: string | undefined;
  readonly verifiedContainerId?: string | undefined;
  readonly mutationInvocationCountDelta: 0 | 1;
}

export class MockDockerMutationDispatcher {
  private readonly _authorizer: OperatorAuthorizer;
  private readonly _ledger: InMemoryDispatchClaimLedger;
  private readonly _simulationEngine: MockDockerSimulationEngine;
  private readonly _simulationState: InternalSimulationState;
  private readonly _coordination: LedgerCoordinationState;

  constructor(options: MockDockerMutationDispatcherOptions) {
    if (
      !options ||
      typeof options !== "object" ||
      util.types.isProxy(options) ||
      Object.getPrototypeOf(options) !== Object.prototype
    ) {
      throw new MockMutationDispatcherError(
        "Dispatcher options must be a plain object",
        "INVALID_DISPATCHER_OPTIONS"
      );
    }

    for (const key of ["authorizer", "ledger", "simulationEngine"] as const) {
      const desc = Object.getOwnPropertyDescriptor(options, key);
      if (
        !desc ||
        typeof desc.get === "function" ||
        typeof desc.set === "function" ||
        !("value" in desc)
      ) {
        throw new MockMutationDispatcherError(
          `Dispatcher option '${key}' must be a plain data property without accessors`,
          "INVALID_DISPATCHER_OPTIONS"
        );
      }
    }

    if (!(options.authorizer instanceof OperatorAuthorizer)) {
      throw new MockMutationDispatcherError(
        "Dispatcher requires an OperatorAuthorizer instance",
        "INVALID_DISPATCHER_OPTIONS"
      );
    }

    if (!(options.ledger instanceof InMemoryDispatchClaimLedger)) {
      throw new MockMutationDispatcherError(
        "Dispatcher requires an InMemoryDispatchClaimLedger instance",
        "INVALID_DISPATCHER_OPTIONS"
      );
    }

    const simState = assertAuthenticSimulationEngine(options.simulationEngine);

    const existingCoordination = ledgerCoordinationRegistry.get(options.ledger);
    if (existingCoordination) {
      if (existingCoordination.authorizer !== options.authorizer) {
        throw new MockMutationDispatcherError(
          "Shared ledger is already bound to a different OperatorAuthorizer instance",
          "AUTHORIZER_LEDGER_MISMATCH"
        );
      }
      if (existingCoordination.simulationEngine !== options.simulationEngine) {
        throw new MockMutationDispatcherError(
          "Shared ledger is already bound to a different MockDockerSimulationEngine instance",
          "SIMULATION_ENGINE_LEDGER_MISMATCH"
        );
      }
      this._coordination = existingCoordination;
    } else {
      const createdCoordination: LedgerCoordinationState = {
        ledger: options.ledger,
        authorizer: options.authorizer,
        simulationEngine: options.simulationEngine,
        sessionMutex: new AsyncKeyMutex(),
        engineMutationMutex: new AsyncKeyMutex(),
        capabilitiesByClaimId: new Map(),
        dispatcherOwnedClaimIds: new Set(),
        knownClaimsById: new Map(),
        latchedSessions: new Map(),
      };
      ledgerCoordinationRegistry.set(options.ledger, createdCoordination);
      this._coordination = createdCoordination;
    }

    this._authorizer = options.authorizer;
    this._ledger = options.ledger;
    this._simulationEngine = options.simulationEngine;
    this._simulationState = simState;
  }

  getCapabilityState(
    capability: SingleUseDispatchCapability
  ): DispatchCapabilityLifecycleState {
    const record = assertAuthenticCapability(capability);
    return record.state;
  }

  /**
   * Acquires a single-use dispatch capability inside the shared per-session
   * coordination mutex without invoking any simulated mutation.
   */
  async acquireDispatchCapability(
    params: AcquireDispatchCapabilityParams
  ): Promise<SingleUseDispatchCapability> {
    if (
      !params ||
      typeof params !== "object" ||
      util.types.isProxy(params) ||
      Object.getPrototypeOf(params) !== Object.prototype
    ) {
      throw new MockMutationDispatcherError(
        "acquireDispatchCapability params must be a plain object",
        "INVALID_ACQUIRE_PARAMS"
      );
    }

    for (const key of Object.getOwnPropertyNames(params)) {
      const desc = Object.getOwnPropertyDescriptor(params, key);
      if (!desc || typeof desc.get === "function" || typeof desc.set === "function") {
        throw new MockMutationDispatcherError(
          `Property '${key}' on acquireDispatchCapability params must not use accessors`,
          "INVALID_ACQUIRE_PARAMS"
        );
      }
    }

    const { session, commandSpec, resourceGeneration, dispatchClaimId } = params;

    // 1. Verify session authenticity against this dispatcher's authorizer before reading sessionId
    this._authorizer.assertSessionAuthentic(session);
    const sessionId = session.grant.sessionId;
    const sessionLockKey = `dispatcher-session:${sessionId}`;

    return await this._coordination.sessionMutex.runExclusive(
      sessionLockKey,
      async () => {
        // Re-verify session authenticity inside lock
        this._authorizer.assertSessionAuthentic(session);

        // 2. Reconcile ledger state against dispatcher-owned claims
        await reconcileLedgerIntegrity(this._coordination, sessionId);

        // 3. Check dispatcher-level session latch
        const latchReason = this._coordination.latchedSessions.get(sessionId);
        if (latchReason) {
          throw new MockMutationDispatcherError(
            `Session '${sessionId}' is permanently latched by dispatcher coordination (${latchReason})`,
            "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED"
          );
        }

        // 4. Reject any new acquisition if another claim in this session is in DISPATCH_BOUNDARY_ENTERED or OUTCOME_UNKNOWN
        const sessionClaims = await this._ledger.listClaims(sessionId);
        const activeOrUnresolved = sessionClaims.find(
          (c) =>
            c.status === "DISPATCH_BOUNDARY_ENTERED" ||
            c.status === "OUTCOME_UNKNOWN"
        );
        if (activeOrUnresolved) {
          this._coordination.latchedSessions.set(
            sessionId,
            "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED"
          );
          throw new MockMutationDispatcherError(
            "Cannot acquire capability: session has an unresolved or uncertain claim",
            "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED"
          );
        }

        // 5. Verify resourceGeneration
        if (
          typeof resourceGeneration !== "number" ||
          !Number.isInteger(resourceGeneration) ||
          !Number.isFinite(resourceGeneration) ||
          resourceGeneration < 1
        ) {
          throw new MockMutationDispatcherError(
            "Invalid resourceGeneration: must be a positive finite integer >= 1",
            "INVALID_RESOURCE_GENERATION"
          );
        }

        // 6. Verify command specification integrity & compute digest
        verifyMutationCommandSpecIntegrity(commandSpec);
        const commandSpecDigest = computeMutationCommandSpecDigest(commandSpec);

        // 7. Derive operation scope with strict discriminated-union narrowing & validate claim-to-command identity
        const scope = deriveOperationScopeFromCommandSpec(commandSpec);
        const verifiedBinding = validateClaimToCommandIdentity({
          scopeInput: scope,
          commandSpec,
          signedSessionRunId: session.grant.runId,
          expectedImmutableImageDigest: session.grant.targetImmutableImageDigest,
          claimedOperationType: commandSpec.operationType,
          claimedTargetResourceIdentity: commandSpec.targetResourceIdentity,
        });

        // 8. Validate operation scope & current session authorization via P1 authorizer
        this._authorizer.validateOperationScope(session, scope);
        await this._authorizer.assertOperationAuthorized(
          session,
          commandSpec.operationType
        );

        const engineLockKey = `engine-mutation:${this._simulationEngine.engineId}`;
        return await this._coordination.engineMutationMutex.runExclusive(
          engineLockKey,
          async () => {
            // 9. Verify current simulation daemon identity, context, endpoint, OS, and resource preconditions
            const preInspectionDigest = inspectAndVerifyPreconditions(
              this._simulationState,
              session,
              commandSpec
            );

            // 10. Claim dispatch in P1 ledger
            const requestedClaimId = dispatchClaimId ?? crypto.randomUUID();
            let claimResult;
            try {
              claimResult = await this._ledger.claimDispatch({
                session,
                scope,
                resourceGeneration,
                dispatchClaimId: requestedClaimId,
              });
            } catch (err: unknown) {
              // If STORAGE_WRITE_UNCERTAIN retained the new claim in the ledger,
              // record its dispatcher ownership and snapshot so ledger reconciliation
              // distinguishes storage uncertainty from external ledger contamination.
              const retainedClaim = await this._ledger.getClaim(requestedClaimId);
              if (retainedClaim) {
                this._coordination.dispatcherOwnedClaimIds.add(retainedClaim.claimId);
                this._coordination.knownClaimsById.set(
                  retainedClaim.claimId,
                  snapshotClaim(retainedClaim)
                );
              }
              if (
                err instanceof OperatorAuthorizationError &&
                (err.diagnosticCode === "STORAGE_WRITE_UNCERTAIN" ||
                  err.diagnosticCode === "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED")
              ) {
                this._coordination.latchedSessions.set(
                  sessionId,
                  err.diagnosticCode
                );
              }
              throw err;
            }

            const { claim, transitionAuthority } = claimResult;

            // Record claim ownership and snapshot in coordination state
            this._coordination.dispatcherOwnedClaimIds.add(claim.claimId);
            this._coordination.knownClaimsById.set(
              claim.claimId,
              snapshotClaim(claim)
            );

            const capabilityToken: SingleUseDispatchCapability = Object.freeze({
              [SINGLE_USE_CAPABILITY_BRAND]: "SingleUseDispatchCapability" as const,
              kind: "single_use_dispatch_capability" as const,
              claimId: claim.claimId,
              sessionId,
              ticketId: session.grant.ticketId,
              signedRunId: verifiedBinding.signedRunId,
              resourceGeneration,
              operationType: commandSpec.operationType,
              targetResourceIdentity: verifiedBinding.canonicalTargetIdentity,
              commandSpecDigest,
              preInspectionDigest,
            });

            const internalRecord: InternalCapabilityRecord = {
              capabilityToken,
              ledger: this._ledger,
              authorizer: this._authorizer,
              simulationEngine: this._simulationEngine,
              session,
              claimId: claim.claimId,
              sessionId,
              ticketId: session.grant.ticketId,
              signedRunId: verifiedBinding.signedRunId,
              resourceGeneration,
              operationType: commandSpec.operationType,
              targetResourceIdentity: verifiedBinding.canonicalTargetIdentity,
              commandSpecDigest,
              preInspectionDigest,
              transitionAuthority,
              state: "ISSUED",
            };

            this._coordination.capabilitiesByClaimId.set(
              claim.claimId,
              internalRecord
            );
            capabilityRegistry.set(capabilityToken, internalRecord);

            return capabilityToken;
          }
        );
      }
    );
  }

  /**
   * Revalidates all security invariants, irreversibly consumes the single-use
   * capability, transitions the ledger claim to DISPATCH_BOUNDARY_ENTERED,
   * invokes at most one declarative simulation step, independently verifies
   * post-dispatch state, and maps the outcome to the P1 ledger.
   */
  async executeMutationWithCapability(
    params: ExecuteMutationWithCapabilityParams
  ): Promise<MockMutationDispatchResult> {
    if (
      !params ||
      typeof params !== "object" ||
      util.types.isProxy(params) ||
      Object.getPrototypeOf(params) !== Object.prototype
    ) {
      throw new MockMutationDispatcherError(
        "executeMutationWithCapability params must be a plain object",
        "INVALID_EXECUTE_PARAMS"
      );
    }

    for (const key of Object.getOwnPropertyNames(params)) {
      const desc = Object.getOwnPropertyDescriptor(params, key);
      if (!desc || typeof desc.get === "function" || typeof desc.set === "function") {
        throw new MockMutationDispatcherError(
          `Property '${key}' on executeMutationWithCapability params must not use accessors`,
          "INVALID_EXECUTE_PARAMS"
        );
      }
    }

    const { capability, session, commandSpec, terminalizeUnknownAsBlocked } = params;

    // 1. Verify capability provenance before acquiring session lock
    const record = assertAuthenticCapability(capability);

    // 2. Verify ledger, authorizer, and simulation engine bindings match this dispatcher
    if (record.ledger !== this._ledger) {
      throw new MockMutationDispatcherError(
        "Capability was issued for a different InMemoryDispatchClaimLedger instance",
        "CAPABILITY_LEDGER_MISMATCH"
      );
    }

    if (record.authorizer !== this._authorizer) {
      throw new MockMutationDispatcherError(
        "Capability was issued for a different OperatorAuthorizer instance",
        "CAPABILITY_AUTHORIZER_MISMATCH"
      );
    }

    if (record.simulationEngine !== this._simulationEngine) {
      throw new MockMutationDispatcherError(
        "Capability was issued for a different MockDockerSimulationEngine instance",
        "CAPABILITY_ENGINE_MISMATCH"
      );
    }

    const sessionId = record.sessionId;
    const sessionLockKey = `dispatcher-session:${sessionId}`;

    return await this._coordination.sessionMutex.runExclusive(
      sessionLockKey,
      async () => {
        // 3. Check capability lifecycle state inside shared session mutex
        if (record.state === "CONSUMED") {
          throw new MockMutationDispatcherError(
            `Dispatch capability for claim '${record.claimId}' has already been consumed`,
            "CAPABILITY_ALREADY_CONSUMED"
          );
        }

        if (record.state === "INVALIDATED") {
          throw new MockMutationDispatcherError(
            `Dispatch capability for claim '${record.claimId}' was invalidated prior to boundary entry`,
            "CAPABILITY_INVALIDATED"
          );
        }

        // 4. Reconcile ledger state before doing anything else
        try {
          await reconcileLedgerIntegrity(this._coordination, sessionId);
        } catch (err: unknown) {
          record.state = "INVALIDATED";
          throw err;
        }

        // 5. Check dispatcher-level session latch
        const latchReason = this._coordination.latchedSessions.get(sessionId);
        if (latchReason) {
          record.state = "INVALIDATED";
          throw new MockMutationDispatcherError(
            `Session '${sessionId}' is permanently latched (${latchReason})`,
            "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED"
          );
        }

        // 6. Verify current claim in ledger is strictly in CLAIMED state and has never entered DISPATCH_BOUNDARY_ENTERED
        const currentClaim = await this._ledger.getClaim(record.claimId);
        if (
          !currentClaim ||
          currentClaim.status !== "CLAIMED" ||
          currentClaim.transitionHistory.length !== 1 ||
          currentClaim.transitionHistory.some(
            (t) =>
              t.fromStatus === "DISPATCH_BOUNDARY_ENTERED" ||
              t.toStatus === "DISPATCH_BOUNDARY_ENTERED"
          )
        ) {
          record.state = "INVALIDATED";
          this._coordination.latchedSessions.set(
            sessionId,
            "UNEXPECTED_CLAIM_STATE_BEFORE_BOUNDARY"
          );
          throw new MockMutationDispatcherError(
            `Claim '${record.claimId}' is not in initial CLAIMED state prior to boundary entry`,
            "CLAIM_NOT_IN_CLAIMED_STATE"
          );
        }

        // Helper to invalidate capability and terminalize claim pre-boundary on validation failure
        const rejectPreBoundary = async (
          err: unknown,
          fallbackCode: string
        ): Promise<never> => {
          record.state = "INVALIDATED";
          const reasonText =
            err instanceof Error
              ? sanitizeErrorMessage(err.message)
              : "Pre-boundary revalidation failed";

          try {
            const failedClaim = await this._ledger.transitionClaim(
              record.transitionAuthority,
              "FAILED_CONFIRMED",
              `Pre-boundary rejection: ${reasonText}`
            );
            this._coordination.knownClaimsById.set(
              record.claimId,
              snapshotClaim(failedClaim)
            );
          } catch {
            // Sync whatever state the ledger retained after storage failure
            const retained = await this._ledger.getClaim(record.claimId);
            if (retained) {
              this._coordination.knownClaimsById.set(
                record.claimId,
                snapshotClaim(retained)
              );
            }
            // If pre-boundary terminalization fails in storage, permanently block session
            // because the claim could not be cleanly terminalized out of CLAIMED.
            this._coordination.latchedSessions.set(
              sessionId,
              "PRE_BOUNDARY_REJECTION_PERSISTENCE_FAILED"
            );
          }

          if (
            err instanceof MockMutationDispatcherError ||
            err instanceof OperatorAuthorizationError ||
            err instanceof DockerMutationContractError
          ) {
            throw err;
          }

          throw new MockMutationDispatcherError(
            reasonText || "Pre-boundary validation failed",
            fallbackCode
          );
        };

        const engineLockKey = `engine-mutation:${this._simulationEngine.engineId}`;
        return await this._coordination.engineMutationMutex.runExclusive(
          engineLockKey,
          async () => {
            // 7. Revalidate session authenticity, session binding, revocation, TTL, command integrity, digest, scope, and pre-inspection state
            try {
              this._authorizer.assertSessionAuthentic(session);

              if (
                session !== record.session ||
                session.grant.sessionId !== record.sessionId ||
                session.grant.ticketId !== record.ticketId ||
                session.grant.runId !== record.signedRunId
              ) {
                throw new MockMutationDispatcherError(
                  "Session presented at execution does not match capability session binding",
                  "CAPABILITY_SESSION_MISMATCH"
                );
              }

              verifyMutationCommandSpecIntegrity(commandSpec);

              const currentCommandDigest = computeMutationCommandSpecDigest(commandSpec);
              if (
                currentCommandDigest !== record.commandSpecDigest ||
                commandSpec.operationType !== record.operationType ||
                commandSpec.targetResourceIdentity !== record.targetResourceIdentity ||
                commandSpec.signedRunId !== record.signedRunId
              ) {
                throw new MockMutationDispatcherError(
                  "Command specification presented at execution does not match capability command digest or identity",
                  "COMMAND_SPEC_DIGEST_MISMATCH"
                );
              }

              const scope = deriveOperationScopeFromCommandSpec(commandSpec);
              const expectedTargetIdentity = deriveCanonicalTargetIdentity(scope);
              if (
                expectedTargetIdentity !== record.targetResourceIdentity ||
                expectedTargetIdentity !== currentClaim.operation.targetResourceIdentity ||
                currentClaim.operation.resourceGeneration !== record.resourceGeneration
              ) {
                throw new MockMutationDispatcherError(
                  "Operation target identity or resourceGeneration does not match claim",
                  "CLAIM_COMMAND_TARGET_MISMATCH"
                );
              }

              validateClaimToCommandIdentity({
                scopeInput: scope,
                commandSpec,
                signedSessionRunId: session.grant.runId,
                expectedImmutableImageDigest: session.grant.targetImmutableImageDigest,
                claimedOperationType: currentClaim.operation.operationType,
                claimedTargetResourceIdentity:
                  currentClaim.operation.targetResourceIdentity,
              });

              this._authorizer.validateOperationScope(session, scope);
              await this._authorizer.assertOperationAuthorized(
                session,
                commandSpec.operationType
              );

              const recheckedPreInspectionDigest = inspectAndVerifyPreconditions(
                this._simulationState,
                session,
                commandSpec
              );

              if (recheckedPreInspectionDigest !== record.preInspectionDigest) {
                throw new MockMutationDispatcherError(
                  "Simulated daemon or resource state drifted between capability acquisition and dispatch boundary entry",
                  "PRE_DISPATCH_STATE_DRIFT"
                );
              }
            } catch (preValidationErr: unknown) {
              return await rejectPreBoundary(
                preValidationErr,
                "PRE_BOUNDARY_VALIDATION_FAILED"
              );
            }

            // 8. IRREVERSIBLE CONSUMPTION: Mark capability CONSUMED before awaiting boundary transition
            record.state = "CONSUMED";

            let boundaryEnteredClaim: DispatchClaim;
            try {
              boundaryEnteredClaim = await this._ledger.transitionClaim(
                record.transitionAuthority,
                "DISPATCH_BOUNDARY_ENTERED",
                "Entering declarative mock mutation dispatch boundary"
              );
            } catch (boundaryErr: unknown) {
              // Sync whatever claim state the ledger retained after storage error
              const retainedAfterBoundaryErr = await this._ledger.getClaim(
                record.claimId
              );
              if (retainedAfterBoundaryErr) {
                this._coordination.knownClaimsById.set(
                  record.claimId,
                  snapshotClaim(retainedAfterBoundaryErr)
                );
              }

              // Capability remains CONSUMED forever; simulation is NEVER invoked.
              if (
                boundaryErr instanceof OperatorAuthorizationError &&
                boundaryErr.diagnosticCode === "STORAGE_ADAPTER_ERROR"
              ) {
                // CONFIRMED_NOT_WRITTEN rolled the claim back to CLAIMED in memory.
                // Attempt a clean pre-dispatch terminalization to FAILED_CONFIRMED so the
                // session is only released if the abandoned claim is demonstrably closed.
                try {
                  const abortedClaim = await this._ledger.transitionClaim(
                    record.transitionAuthority,
                    "FAILED_CONFIRMED",
                    "Boundary entry rejected with CONFIRMED_NOT_WRITTEN; claim terminalized before simulation"
                  );
                  this._coordination.knownClaimsById.set(
                    record.claimId,
                    snapshotClaim(abortedClaim)
                  );
                } catch {
                  const retainedAfterAbortErr = await this._ledger.getClaim(
                    record.claimId
                  );
                  if (retainedAfterAbortErr) {
                    this._coordination.knownClaimsById.set(
                      record.claimId,
                      snapshotClaim(retainedAfterAbortErr)
                    );
                  }
                  this._coordination.latchedSessions.set(
                    sessionId,
                    "BOUNDARY_ROLLBACK_TERMINALIZATION_FAILED"
                  );
                }
              } else {
                // WRITE_OUTCOME_UNKNOWN or unclassified failure permanently latches the session
                this._coordination.latchedSessions.set(
                  sessionId,
                  "BOUNDARY_ENTRY_PERSISTENCE_UNCERTAIN"
                );
              }
              throw boundaryErr;
            }

            // Verify transition result proves genuine fresh entry into DISPATCH_BOUNDARY_ENTERED
            if (
              boundaryEnteredClaim.status !== "DISPATCH_BOUNDARY_ENTERED" ||
              boundaryEnteredClaim.transitionHistory.length !== 2 ||
              boundaryEnteredClaim.transitionHistory[1]?.fromStatus !== "CLAIMED" ||
              boundaryEnteredClaim.transitionHistory[1]?.toStatus !==
              "DISPATCH_BOUNDARY_ENTERED"
            ) {
              this._coordination.latchedSessions.set(
                sessionId,
                "INVALID_BOUNDARY_TRANSITION_RESULT"
              );
              throw new MockMutationDispatcherError(
                "Boundary transition did not produce expected CLAIMED -> DISPATCH_BOUNDARY_ENTERED history",
                "INVALID_BOUNDARY_TRANSITION_RESULT"
              );
            }

            this._coordination.knownClaimsById.set(
              record.claimId,
              snapshotClaim(boundaryEnteredClaim)
            );

            // 9. Invoke module-owned declarative simulation step EXACTLY ONCE
            let rawInvocationState: MockMutationRawInvocationState;
            try {
              rawInvocationState = executeDeclarativeMutationStep(
                this._simulationState,
                commandSpec
              );
            } catch (simStepErr: unknown) {
              this._coordination.latchedSessions.set(
                sessionId,
                "POST_DISPATCH_UNEXPECTED_EXCEPTION"
              );
              try {
                const unknownClaim = await this._ledger.transitionClaim(
                  record.transitionAuthority,
                  "OUTCOME_UNKNOWN",
                  `Unexpected exception during mock simulation step: ${sanitizeErrorMessage(simStepErr instanceof Error ? simStepErr.message : String(simStepErr))}`
                );
                this._coordination.knownClaimsById.set(
                  record.claimId,
                  snapshotClaim(unknownClaim)
                );
              } catch {
                const retained = await this._ledger.getClaim(record.claimId);
                if (retained) {
                  this._coordination.knownClaimsById.set(
                    record.claimId,
                    snapshotClaim(retained)
                  );
                }
              }
              throw simStepErr;
            }

            // 10. Independently inspect simulated post-state & classify outcome
            let postVerification: InternalPostDispatchVerificationResult;
            try {
              postVerification = verifySimulatedPostDispatchState(
                this._simulationState,
                session,
                commandSpec,
                rawInvocationState
              );
            } catch (postVerifErr: unknown) {
              this._coordination.latchedSessions.set(
                sessionId,
                "POST_DISPATCH_UNEXPECTED_EXCEPTION"
              );
              try {
                const unknownClaim = await this._ledger.transitionClaim(
                  record.transitionAuthority,
                  "OUTCOME_UNKNOWN",
                  `Unexpected exception during post-dispatch verification: ${sanitizeErrorMessage(postVerifErr instanceof Error ? postVerifErr.message : String(postVerifErr))}`
                );
                this._coordination.knownClaimsById.set(
                  record.claimId,
                  snapshotClaim(unknownClaim)
                );
              } catch {
                const retained = await this._ledger.getClaim(record.claimId);
                if (retained) {
                  this._coordination.knownClaimsById.set(
                    record.claimId,
                    snapshotClaim(retained)
                  );
                }
              }
              throw postVerifErr;
            }

            let classification: ClassifiedMockMutationOutcome;
            try {
              if (rawInvocationState.stage === "post_dispatch_completed") {
                const baseClassification = classifyMockMutationOutcome(commandSpec, {
                  stage: "post_dispatch_completed",
                  subprocessResult: rawInvocationState.subprocessResult,
                  postVerificationPassed: postVerification.passed,
                });

                const isUnknownWithOwnershipCode =
                  baseClassification.category === "DISPATCH_OUTCOME_UNKNOWN" &&
                  baseClassification.diagnosticCode ===
                    "CONTAINER_OWNERSHIP_VERIFICATION_FAILED";

                if (
                  !postVerification.passed &&
                  (baseClassification.category === "CONFIRMED_SUCCESS_CANDIDATE" ||
                    postVerification.diagnosticCode === "CONTAINER_ID_COLLISION" ||
                    isUnknownWithOwnershipCode)
                ) {
                  // Reflect DISPATCH_OUTCOME_UNKNOWN with the specific post-verification diagnostic code and reason.
                  classification = Object.freeze({
                    category: "DISPATCH_OUTCOME_UNKNOWN",
                    operationType: commandSpec.operationType,
                    dispatchMayHaveBegun: true,
                    outcomeConfirmed: false,
                    ownershipProven: false,
                    diagnosticCode: postVerification.diagnosticCode,
                    sanitizedReason: postVerification.reason,
                  });
                } else {
                  classification = baseClassification;
                }
              } else {
                classification = classifyMockMutationOutcome(
                  commandSpec,
                  rawInvocationState
                );
              }
            } catch (classifyErr: unknown) {
              this._coordination.latchedSessions.set(
                sessionId,
                "POST_DISPATCH_UNEXPECTED_EXCEPTION"
              );
              try {
                const unknownClaim = await this._ledger.transitionClaim(
                  record.transitionAuthority,
                  "OUTCOME_UNKNOWN",
                  `Unexpected exception during mock outcome classification: ${sanitizeErrorMessage(classifyErr instanceof Error ? classifyErr.message : String(classifyErr))}`
                );
                this._coordination.knownClaimsById.set(
                  record.claimId,
                  snapshotClaim(unknownClaim)
                );
              } catch {
                const retained = await this._ledger.getClaim(record.claimId);
                if (retained) {
                  this._coordination.knownClaimsById.set(
                    record.claimId,
                    snapshotClaim(retained)
                  );
                }
              }
              throw classifyErr;
            }

            // 11. Map classified outcome to P1 ledger terminal status
            const isConfirmedSuccess =
              classification.category === "CONFIRMED_SUCCESS_CANDIDATE" &&
              postVerification.passed;

            if (isConfirmedSuccess) {
              try {
                const succeededClaim = await this._ledger.transitionClaim(
                  record.transitionAuthority,
                  "SUCCEEDED",
                  `Verified mock mutation and post-inspection (${commandSpec.operationType})`
                );
                this._coordination.knownClaimsById.set(
                  record.claimId,
                  snapshotClaim(succeededClaim)
                );

                return Object.freeze({
                  claim: succeededClaim,
                  classification,
                  commandSpecDigest: record.commandSpecDigest,
                  preInspectionDigest: record.preInspectionDigest,
                  ...(postVerification.postInspectionDigest !== undefined
                    ? { postInspectionDigest: postVerification.postInspectionDigest }
                    : {}),
                  ...(postVerification.verifiedContainerId !== undefined
                    ? { verifiedContainerId: postVerification.verifiedContainerId }
                    : {}),
                  mutationInvocationCountDelta: 1 as const,
                });
              } catch (terminalErr: unknown) {
                const retainedAfterSuccessErr = await this._ledger.getClaim(
                  record.claimId
                );
                if (retainedAfterSuccessErr) {
                  this._coordination.knownClaimsById.set(
                    record.claimId,
                    snapshotClaim(retainedAfterSuccessErr)
                  );
                }
                // Terminal persistence failed after simulated mutation ran:
                // Preserve uncertainty and permanently latch the session!
                this._coordination.latchedSessions.set(
                  sessionId,
                  "TERMINAL_SUCCESS_PERSISTENCE_FAILED"
                );
                throw terminalErr;
              }
            }

            // Unverified or uncertain outcome -> DISPATCH_BOUNDARY_ENTERED -> OUTCOME_UNKNOWN
            this._coordination.latchedSessions.set(
              sessionId,
              "DISPATCH_OUTCOME_UNKNOWN"
            );

            let unknownClaim: DispatchClaim;
            try {
              const reasonDetail =
                classification.category === "DISPATCH_OUTCOME_UNKNOWN"
                  ? `${classification.diagnosticCode}: ${classification.sanitizedReason}`
                  : `${postVerification.diagnosticCode}: ${postVerification.reason}`;

              unknownClaim = await this._ledger.transitionClaim(
                record.transitionAuthority,
                "OUTCOME_UNKNOWN",
                reasonDetail
              );
              this._coordination.knownClaimsById.set(
                record.claimId,
                snapshotClaim(unknownClaim)
              );
            } catch (unknownTransitionErr: unknown) {
              const retainedAfterUnknownErr = await this._ledger.getClaim(
                record.claimId
              );
              if (retainedAfterUnknownErr) {
                this._coordination.knownClaimsById.set(
                  record.claimId,
                  snapshotClaim(retainedAfterUnknownErr)
                );
              }
              // Even if CONFIRMED_NOT_WRITTEN rolled the claim back to DISPATCH_BOUNDARY_ENTERED in memory,
              // P1 transitionClaim line 1332 already added sessionId to _sessionLatches, and
              // dispatcher coordination also keeps sessionId permanently latched.
              this._coordination.latchedSessions.set(
                sessionId,
                "OUTCOME_UNKNOWN_PERSISTENCE_FAILED"
              );
              throw unknownTransitionErr;
            }

            let finalClaim = unknownClaim;
            if (terminalizeUnknownAsBlocked === true) {
              try {
                const blockedClaim = await this._ledger.transitionClaim(
                  record.transitionAuthority,
                  "BLOCKED",
                  "Terminalized uncertain mock dispatch outcome as BLOCKED"
                );
                this._coordination.knownClaimsById.set(
                  record.claimId,
                  snapshotClaim(blockedClaim)
                );
                finalClaim = blockedClaim;
              } catch (blockedErr: unknown) {
                const retainedAfterBlockedErr = await this._ledger.getClaim(
                  record.claimId
                );
                if (retainedAfterBlockedErr) {
                  this._coordination.knownClaimsById.set(
                    record.claimId,
                    snapshotClaim(retainedAfterBlockedErr)
                  );
                }
                this._coordination.latchedSessions.set(
                  sessionId,
                  "BLOCKED_TERMINALIZATION_PERSISTENCE_FAILED"
                );
                throw blockedErr;
              }
            }

            return Object.freeze({
              claim: finalClaim,
              classification,
              commandSpecDigest: record.commandSpecDigest,
              preInspectionDigest: record.preInspectionDigest,
              mutationInvocationCountDelta: 1 as const,
            });
          }
        );
      }
    );
  }
}
