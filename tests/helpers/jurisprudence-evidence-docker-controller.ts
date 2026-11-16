/**
 * DISPOSABLE POSTGRESQL 17 DOCKER CONTROLLER FOUNDATION (PURE / MOCK-ONLY)
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P1B-P1-R2
 *
 * Non-executable, pure planning and validation controller foundation for
 * disposable PostgreSQL 17 Docker lifecycle governance.
 *
 * SAFETY INVARIANTS:
 * 1. STRICTLY NON-EXECUTABLE IN P1B-P1: Zero child_process execution, zero
 *    SQL connections, zero filesystem mutations, zero live Docker calls.
 * 2. NO EFFECTFUL INFRASTRUCTURE ADAPTERS: Infrastructure dependencies are
 *    strictly read-only metadata inspectors. No public method invokes mutating
 *    operations or accepts arbitrary executable callbacks.
 * 3. PRECONDITION ORDERING: Explicit typed preflight checklist enforces that
 *    approved endpoint, immutable image, collision absence, port availability,
 *    and Windows ACL compliance are verified before simulated progression.
 * 4. SIMULATION-SCOPED TYPES: Separates simulated plan evaluation from verified
 *    physical execution. Ready state produces `physicalExecutionAuthorized: false`.
 * 5. PURE TEARDOWN PREREQUISITES: Reinspection immediately prior to container
 *    stop and removal planning; volume removal rejects name-only foreign resources.
 * 6. ZERO UNSAFE TYPE CASTS: No `as any`, `as unknown as`, `as never`,
 *    `@ts-ignore`, `@ts-expect-error`, or eslint-disable comments.
 */

import {
  validateRunId,
  validateEvidenceTestDatabaseDestination,
  validateDockerContainerInspection,
  type DockerContainerInspection,
  EVIDENCE_TEST_ALLOWED_HOST,
  EVIDENCE_TEST_ALLOWED_PORT_NUM,
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_RUNNER_USER,
  EVIDENCE_TEST_ADMIN_USER,
  EVIDENCE_TEST_DOCKER_IMAGE,
  EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX,
  EVIDENCE_TEST_DOCKER_VOLUME_PREFIX,
  EVIDENCE_TEST_DOCKER_LABEL_RUN_ID,
  EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB,
} from "./jurisprudence-evidence-test-harness";

// =========================================================================
// SECTION IV: DOCKER ENDPOINT TRUST
// =========================================================================

import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
} from "@/lib/evidence-ledger/contracts/evidence-ledger-primitives";

export { EXPECTED_DOCKER_CONTEXT, EXPECTED_DOCKER_ENDPOINT };
export const EXPECTED_DOCKER_IMAGE_TAG = EVIDENCE_TEST_DOCKER_IMAGE;

export class DisposableDockerControllerError extends Error {
  readonly diagnosticCode: string;

  constructor(message: string, diagnosticCode: string) {
    super(`[${diagnosticCode}] ${message}`);
    this.name = "DisposableDockerControllerError";
    this.diagnosticCode = diagnosticCode;
  }
}

export interface DockerContextInfo {
  readonly name: string;
  readonly endpoint: string;
  readonly isCurrent: boolean;
  readonly serverVersion?: string | undefined;
}

// =========================================================================
// SECTION VII: WINDOWS SECRET DESIGN & ACL INSPECTION
// =========================================================================

export interface WindowsAclAccessEntry {
  readonly identity: string;
  readonly mask: string;
  readonly type: "Allow" | "Deny";
}

export interface WindowsAclInspectionResult {
  readonly path: string;
  readonly exists: boolean;
  readonly isDirectory: boolean;
  readonly isSymbolicLink: boolean;
  readonly isReparsePoint: boolean;
  readonly targetPath?: string | undefined;
  readonly isInheritanceDisabled: boolean;
  readonly ownerSid: string;
  readonly ownerName?: string | undefined;
  readonly explicitAccessEntries: readonly WindowsAclAccessEntry[];
  readonly unauthorizedGroupAccessDetected: boolean;
  readonly dockerServiceAccountAccessible: boolean;
  readonly compliant: boolean;
  readonly diagnosticCode?: string | undefined;
}

// =========================================================================
// SECTION V: IMMUTABLE OWNERSHIP IDENTITY
// =========================================================================

export interface ImmutableClusterOwnershipIdentity {
  readonly runId: string;
  readonly containerName: string;
  readonly volumeName: string;
  readonly immutableImageId: string;
  readonly dockerContext: typeof EXPECTED_DOCKER_CONTEXT;
  readonly dockerEndpoint: typeof EXPECTED_DOCKER_ENDPOINT;
  readonly hostIp: typeof EVIDENCE_TEST_ALLOWED_HOST;
  readonly hostPort: typeof EVIDENCE_TEST_ALLOWED_PORT_NUM;
  readonly targetDatabase: typeof EVIDENCE_TEST_ALLOWED_DATABASE;
  readonly secretDirectoryPath: string;
  readonly secretFilePath: string;
  readonly createdAt: string;
}

// Explicitly simulation-scoped receipt (does not claim real container existence)
export interface SimulatedContainerReceipt {
  readonly kind: "simulation_receipt";
  readonly containerId: string; // 64 hex characters
  readonly createdAt: string;
}

// =========================================================================
// SECTION II & III: PURE PLANNING & SIMULATION-SCOPED TYPES
// =========================================================================

export interface PureVolumePlan {
  readonly kind: "simulation_plan_only";
  readonly volumeName: string;
}

export interface PureContainerPlan {
  readonly kind: "simulation_plan_only";
  readonly containerId: string;
  readonly containerName: string;
  readonly volumeName: string;
  readonly secretFilePath: string;
}

export interface PureInspectionEvaluation {
  readonly kind: "simulation_evaluation_only";
  readonly valid: true;
  readonly containerId: string;
  readonly containerName: string;
  readonly evaluatedAt: string;
}

export interface PureBootstrapPlan {
  readonly kind: "simulation_plan_only";
  readonly adminUrlRedacted: string;
  readonly ddlStatementCount: number;
  readonly targetDatabase: typeof EVIDENCE_TEST_ALLOWED_DATABASE;
}

export interface PureTeardownStepPlan {
  readonly kind: "simulation_plan_only";
  readonly step: "stop" | "remove_container" | "remove_volume" | "purge_secrets";
  readonly targetId: string;
  readonly executionAuthority: "none";
}

export interface TestReadinessAssessment {
  readonly kind: "simulation_only";
  readonly readyForTests: boolean;
  readonly runId: string;
  readonly targetUrl: string;
  readonly physicalExecutionAuthorized: false;
  readonly diagnosticCode?: string | undefined;
}

export interface PureAbsenceVerificationResult {
  readonly kind: "simulation_absence_only";
  readonly verified: boolean;
  readonly containerAbsent: boolean;
  readonly volumeAbsent: boolean;
  readonly portAvailable: boolean;
  readonly physicalSecretsPurgeVerified: false;
  readonly physicalExecutionAuthorized: false;
  readonly note: string;
}

// =========================================================================
// SECTION VI: LIFECYCLE STATE MACHINE & PREFLIGHT CHECKLIST
// =========================================================================

export type ControllerLifecycleState =
  | "initialized"
  | "secret_prepared"
  | "volume_created"
  | "container_created"
  | "inspection_validated"
  | "database_ready"
  | "schema_bootstrapped"
  | "ready_for_tests"
  | "teardown_started"
  | "container_stopped"
  | "container_removed"
  | "volume_removed"
  | "secrets_purged"
  | "absence_verified"
  | "startup_failed"
  | "teardown_failed"
  | "partial_cleanup";

const VALID_LIFECYCLE_TRANSITIONS: Readonly<Record<ControllerLifecycleState, readonly ControllerLifecycleState[]>> = {
  initialized: ["secret_prepared", "startup_failed", "teardown_started"],
  secret_prepared: ["volume_created", "startup_failed", "teardown_started"],
  volume_created: ["container_created", "startup_failed", "teardown_started"],
  container_created: ["inspection_validated", "startup_failed", "teardown_started"],
  inspection_validated: ["database_ready", "startup_failed", "teardown_started"],
  database_ready: ["schema_bootstrapped", "startup_failed", "teardown_started"],
  schema_bootstrapped: ["ready_for_tests", "startup_failed", "teardown_started"],
  ready_for_tests: ["teardown_started", "startup_failed"],
  startup_failed: ["teardown_started"],
  teardown_started: ["container_stopped", "partial_cleanup", "teardown_failed"],
  container_stopped: ["container_removed", "partial_cleanup", "teardown_failed"],
  container_removed: ["volume_removed", "partial_cleanup", "teardown_failed"],
  volume_removed: ["secrets_purged", "partial_cleanup", "teardown_failed"],
  secrets_purged: ["absence_verified", "partial_cleanup", "teardown_failed"],
  absence_verified: [], // Terminal success
  teardown_failed: [], // Terminal failure
  partial_cleanup: [], // Terminal partial failure
};

export function canTransitionLifecycle(
  fromState: ControllerLifecycleState,
  toState: ControllerLifecycleState
): boolean {
  const allowed = VALID_LIFECYCLE_TRANSITIONS[fromState];
  return allowed.includes(toState);
}

export interface ControllerPreflightChecklist {
  endpointVerified: boolean;
  imageVerified: boolean;
  noCollisionsVerified: boolean;
  portAvailableVerified: boolean;
  secretStorageVerified: boolean;
}

// =========================================================================
// SECTION II & III: READ-ONLY INFRASTRUCTURE INTERFACES (ZERO MUTATING METHODS)
// =========================================================================

export interface DockerVolumeInspection {
  readonly name: string;
  readonly driver: string;
  readonly labels?: Readonly<Record<string, string>> | undefined;
}

export interface DockerMetadataReader {
  getCurrentContext(): Promise<DockerContextInfo>;
  inspectImage(tagOrId: string): Promise<{ id: string; repoTags: readonly string[] } | undefined>;
  findContainerByName(name: string): Promise<{ id: string; name: string; running: boolean } | undefined>;
  findVolumeByName(name: string): Promise<DockerVolumeInspection | undefined>;
  inspectContainerById(containerId: string): Promise<DockerContainerInspection | undefined>;
}

export interface PortAvailabilityProbe {
  isPortAvailable(port: number, host: string): Promise<boolean>;
}

export interface WindowsAclValidator {
  inspectDirectoryAcl(directoryPath: string): Promise<WindowsAclInspectionResult>;
  inspectFileAcl(filePath: string): Promise<WindowsAclInspectionResult>;
}

export interface LifecycleDiagnosticsObserver {
  onTransition(fromState: ControllerLifecycleState, toState: ControllerLifecycleState, runId: string): void;
  onError(stage: string, error: Error, runId: string): void;
}

export interface ControllerDependencies {
  readonly docker: DockerMetadataReader;
  readonly portProbe: PortAvailabilityProbe;
  readonly aclValidator: WindowsAclValidator;
  readonly diagnostics?: LifecycleDiagnosticsObserver | undefined;
}

export interface ControllerInitializationOptions {
  readonly runId: string;
  readonly immutableImageId: string;
  readonly secretDirectoryPath: string;
  readonly secretFileName?: string | undefined;
}

/**
 * Validates that secretFileName is a simple, safe file name without directory traversal,
 * absolute paths, alternate data streams, or reserved Windows device names.
 */
export function validateSecretFileName(fileName: string): string {
  if (typeof fileName !== "string" || fileName.trim().length === 0) {
    throw new DisposableDockerControllerError(
      "secretFileName must be a non-empty string",
      "SECRET_FILE_NAME_EMPTY"
    );
  }

  if (fileName !== fileName.trim()) {
    throw new DisposableDockerControllerError(
      "secretFileName cannot contain leading or trailing whitespace",
      "SECRET_FILE_NAME_INVALID"
    );
  }

  if (fileName.includes("/") || fileName.includes("\\")) {
    throw new DisposableDockerControllerError(
      `secretFileName cannot contain path separators ('/' or '\\'): '${fileName}'`,
      "SECRET_FILE_NAME_PATH_SEPARATOR"
    );
  }

  if (fileName.includes(":")) {
    throw new DisposableDockerControllerError(
      `secretFileName cannot contain colons or alternate data stream specifiers (':'): '${fileName}'`,
      "SECRET_FILE_NAME_COLON_REJECTED"
    );
  }

  if (fileName === "." || fileName === ".." || fileName.includes("..")) {
    throw new DisposableDockerControllerError(
      `secretFileName cannot be '.' or '..' or contain relative traversal: '${fileName}'`,
      "SECRET_FILE_NAME_TRAVERSAL"
    );
  }

  if (/[*?"<>|]/.test(fileName)) {
    throw new DisposableDockerControllerError(
      `secretFileName contains invalid filesystem characters: '${fileName}'`,
      "SECRET_FILE_NAME_INVALID_CHARS"
    );
  }

  if (fileName.endsWith(".") || fileName.endsWith(" ")) {
    throw new DisposableDockerControllerError(
      `secretFileName cannot end with a dot or space: '${fileName}'`,
      "SECRET_FILE_NAME_TRAILING_DOT_OR_SPACE"
    );
  }

  const baseName = fileName.split(".")[0]!.toUpperCase();
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(baseName)) {
    throw new DisposableDockerControllerError(
      `secretFileName cannot use Windows reserved device name '${baseName}': '${fileName}'`,
      "SECRET_FILE_NAME_RESERVED"
    );
  }

  if (!/^[a-zA-Z0-9_\-\.]+$/.test(fileName)) {
    throw new DisposableDockerControllerError(
      `secretFileName contains forbidden characters: '${fileName}' (allowed: alphanumeric, dot, underscore, hyphen)`,
      "SECRET_FILE_NAME_INVALID"
    );
  }

  return fileName;
}

/**
 * Safely counts discrete SQL statements in bootstrap SQL without splitting inside
 * dollar-quoted blocks ($$ ... $$), double-quoted identifiers ("..."), single-quoted
 * strings ('...'), or comments (-- and /* ... *\/).
 */
export function countBootstrapSqlStatements(bootstrapSql: string): number {
  if (!bootstrapSql || typeof bootstrapSql !== "string" || bootstrapSql.trim().length === 0) {
    return 0;
  }
  let count = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inDollarQuote = false;
  let dollarTag = "";
  let inSingleLineComment = false;
  let inMultiLineComment = false;
  let hasCharsInStatement = false;

  let i = 0;
  const n = bootstrapSql.length;
  while (i < n) {
    const char = bootstrapSql[i]!;
    const nextChar = i + 1 < n ? bootstrapSql[i + 1]! : "";

    if (inSingleLineComment) {
      if (char === "\n") inSingleLineComment = false;
      i++;
      continue;
    }
    if (inMultiLineComment) {
      if (char === "*" && nextChar === "/") {
        inMultiLineComment = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (inSingleQuote) {
      if (char === "'") {
        if (nextChar === "'") {
          i += 2;
          continue;
        }
        inSingleQuote = false;
      }
      i++;
      continue;
    }
    if (inDoubleQuote) {
      if (char === '"') {
        if (nextChar === '"') {
          i += 2;
          continue;
        }
        inDoubleQuote = false;
      }
      i++;
      continue;
    }
    if (inDollarQuote) {
      if (char === "$" && bootstrapSql.startsWith(dollarTag, i)) {
        i += dollarTag.length;
        inDollarQuote = false;
        dollarTag = "";
        continue;
      }
      i++;
      continue;
    }

    if (char === "-" && nextChar === "-") {
      inSingleLineComment = true;
      i += 2;
      continue;
    }
    if (char === "/" && nextChar === "*") {
      inMultiLineComment = true;
      i += 2;
      continue;
    }
    if (char === "'") {
      inSingleQuote = true;
      hasCharsInStatement = true;
      i++;
      continue;
    }
    if (char === '"') {
      inDoubleQuote = true;
      hasCharsInStatement = true;
      i++;
      continue;
    }
    if (char === "$") {
      const match = bootstrapSql.slice(i).match(/^\$[a-zA-Z0-9_]*\$/);
      if (match) {
        dollarTag = match[0]!;
        inDollarQuote = true;
        hasCharsInStatement = true;
        i += dollarTag.length;
        continue;
      }
    }
    if (char === ";") {
      if (hasCharsInStatement) {
        count++;
        hasCharsInStatement = false;
      }
      i++;
      continue;
    }
    if (char.trim().length > 0) {
      hasCharsInStatement = true;
    }
    i++;
  }
  if (hasCharsInStatement) {
    count++;
  }
  return count;
}

// =========================================================================
// SECTION II: DISPOSABLE DOCKER CONTROLLER (PURE / NON-EXECUTABLE)
// =========================================================================

export class DisposableDockerController {
  private _state: ControllerLifecycleState = "initialized";
  private readonly _identity: Readonly<ImmutableClusterOwnershipIdentity>;
  private readonly _preflight: ControllerPreflightChecklist = {
    endpointVerified: false,
    imageVerified: false,
    noCollisionsVerified: false,
    portAvailableVerified: false,
    secretStorageVerified: false,
  };
  private _simulatedReceipt?: Readonly<SimulatedContainerReceipt> | undefined;
  private _inspectionEvidence?: Readonly<DockerContainerInspection> | undefined;
  private _lastInspectionTimestamp?: number | undefined;

  constructor(
    options: ControllerInitializationOptions,
    private readonly _deps: ControllerDependencies
  ) {
    const validatedRunId = validateRunId(options.runId);

    if (
      typeof options.immutableImageId !== "string" ||
      !/^sha256:[a-fA-F0-9]{64}$/.test(options.immutableImageId)
    ) {
      throw new DisposableDockerControllerError(
        `Invalid immutableImageId '${options.immutableImageId}': must be 'sha256:' followed by 64 hex characters`,
        "IMAGE_ID_INVALID"
      );
    }

    if (!options.secretDirectoryPath || options.secretDirectoryPath.trim().length === 0) {
      throw new DisposableDockerControllerError(
        "secretDirectoryPath must be a non-empty string",
        "SECRET_PATH_EMPTY"
      );
    }

    const rawFileName = options.secretFileName ?? "pg_admin_password.txt";
    const validatedFileName = validateSecretFileName(rawFileName);
    const normalizedSecretDir = options.secretDirectoryPath.replace(/\\/g, "/").replace(/\/+$/, "");
    const secretFilePath = `${normalizedSecretDir}/${validatedFileName}`;

    this._identity = Object.freeze({
      runId: validatedRunId,
      containerName: `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${validatedRunId}`,
      volumeName: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${validatedRunId}`,
      immutableImageId: options.immutableImageId,
      dockerContext: EXPECTED_DOCKER_CONTEXT,
      dockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
      hostIp: EVIDENCE_TEST_ALLOWED_HOST,
      hostPort: EVIDENCE_TEST_ALLOWED_PORT_NUM,
      targetDatabase: EVIDENCE_TEST_ALLOWED_DATABASE,
      secretDirectoryPath: options.secretDirectoryPath,
      secretFilePath,
      createdAt: new Date().toISOString(),
    });
  }

  get state(): ControllerLifecycleState {
    return this._state;
  }

  get identity(): Readonly<ImmutableClusterOwnershipIdentity> {
    return this._identity;
  }

  get preflightChecklist(): Readonly<ControllerPreflightChecklist> {
    return Object.freeze({ ...this._preflight });
  }

  get simulatedContainerReceipt(): Readonly<SimulatedContainerReceipt> | undefined {
    return this._simulatedReceipt;
  }

  private _transition(toState: ControllerLifecycleState): void {
    if (!canTransitionLifecycle(this._state, toState)) {
      const err = new DisposableDockerControllerError(
        `Illegal lifecycle transition from '${this._state}' to '${toState}' for run '${this._identity.runId}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
      try {
        this._deps.diagnostics?.onError("lifecycle_transition", err, this._identity.runId);
      } catch {
        // Diagnostic observer exceptions must not mask or impede primary error
      }
      throw err;
    }
    const from = this._state;
    this._state = toState;
    try {
      this._deps.diagnostics?.onTransition(from, toState, this._identity.runId);
    } catch {
      // Diagnostic observer exceptions must not revert safe state or impede transition
    }
  }

  assertPreflightComplete(): void {
    const missing: string[] = [];
    if (!this._preflight.endpointVerified) missing.push("endpointVerified");
    if (!this._preflight.imageVerified) missing.push("imageVerified");
    if (!this._preflight.noCollisionsVerified) missing.push("noCollisionsVerified");
    if (!this._preflight.portAvailableVerified) missing.push("portAvailableVerified");
    if (!this._preflight.secretStorageVerified) missing.push("secretStorageVerified");

    if (missing.length > 0) {
      throw new DisposableDockerControllerError(
        `Preflight checklist incomplete: [${missing.join(", ")}] must be verified prior to startup progression`,
        "PREFLIGHT_INCOMPLETE"
      );
    }
  }

  // -----------------------------------------------------------------------
  // STEP 1: VERIFY DOCKER ENDPOINT TRUST
  // -----------------------------------------------------------------------
  async verifyApprovedEndpoint(): Promise<void> {
    this._preflight.endpointVerified = false;
    try {
      const contextInfo = await this._deps.docker.getCurrentContext();

      if (!contextInfo.isCurrent) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Docker context '${contextInfo.name}' is not marked as the current active context`,
          "CONTEXT_NOT_CURRENT"
        );
      }

      if (contextInfo.name !== EXPECTED_DOCKER_CONTEXT) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Docker context '${contextInfo.name}' is unauthorized. Strictly required: '${EXPECTED_DOCKER_CONTEXT}'`,
          "CONTEXT_NOT_APPROVED"
        );
      }

      if (contextInfo.endpoint !== EXPECTED_DOCKER_ENDPOINT) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Docker endpoint '${contextInfo.endpoint}' is unauthorized. Expected local named pipe '${EXPECTED_DOCKER_ENDPOINT}'`,
          "ENDPOINT_REMOTE_REJECTED"
        );
      }

      this._preflight.endpointVerified = true;
    } catch (err) {
      this._preflight.endpointVerified = false;
      if (canTransitionLifecycle(this._state, "startup_failed")) {
        this._transition("startup_failed");
      }
      throw err;
    }
  }

  // -----------------------------------------------------------------------
  // STEP 2: VERIFY LOCAL IMAGE IDENTITY
  // -----------------------------------------------------------------------
  async verifyImageIdentity(): Promise<void> {
    this._preflight.imageVerified = false;
    try {
      const imageInfo = await this._deps.docker.inspectImage(EXPECTED_DOCKER_IMAGE_TAG);

      if (!imageInfo) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Required Docker image '${EXPECTED_DOCKER_IMAGE_TAG}' is not available locally`,
          "IMAGE_NOT_FOUND"
        );
      }

      if (imageInfo.id.toLowerCase() !== this._identity.immutableImageId.toLowerCase()) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Image ID mismatch: expected '${this._identity.immutableImageId}', got '${imageInfo.id}'`,
          "IMAGE_ID_MISMATCH"
        );
      }

      this._preflight.imageVerified = true;
    } catch (err) {
      this._preflight.imageVerified = false;
      if (canTransitionLifecycle(this._state, "startup_failed")) {
        this._transition("startup_failed");
      }
      throw err;
    }
  }

  // -----------------------------------------------------------------------
  // STEP 3: CHECK RESOURCE COLLISIONS & PORT AVAILABILITY
  // -----------------------------------------------------------------------
  async checkResourceCollisions(): Promise<void> {
    this._preflight.noCollisionsVerified = false;
    try {
      const existingContainer = await this._deps.docker.findContainerByName(this._identity.containerName);
      if (existingContainer) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Resource collision: container '${this._identity.containerName}' already exists`,
          "CONTAINER_NAME_COLLISION"
        );
      }

      const existingVolume = await this._deps.docker.findVolumeByName(this._identity.volumeName);
      if (existingVolume) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Resource collision: volume '${this._identity.volumeName}' already exists`,
          "VOLUME_NAME_COLLISION"
        );
      }

      this._preflight.noCollisionsVerified = true;
    } catch (err) {
      this._preflight.noCollisionsVerified = false;
      if (canTransitionLifecycle(this._state, "startup_failed")) {
        this._transition("startup_failed");
      }
      throw err;
    }
  }

  async verifyPortAvailability(): Promise<void> {
    this._preflight.portAvailableVerified = false;
    try {
      const available = await this._deps.portProbe.isPortAvailable(
        this._identity.hostPort,
        this._identity.hostIp
      );
      if (!available) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Dedicated test port ${this._identity.hostPort} on ${this._identity.hostIp} is already occupied`,
          "PORT_OCCUPIED"
        );
      }

      this._preflight.portAvailableVerified = true;
    } catch (err) {
      this._preflight.portAvailableVerified = false;
      if (canTransitionLifecycle(this._state, "startup_failed")) {
        this._transition("startup_failed");
      }
      throw err;
    }
  }

  // -----------------------------------------------------------------------
  // STEP 4: VERIFY SECRET STORAGE SECURITY & WINDOWS ACLS
  // -----------------------------------------------------------------------
  async verifySecretStorageSecurity(expectedOwnerSid: string): Promise<void> {
    this._preflight.secretStorageVerified = false;
    try {
      if (
        typeof expectedOwnerSid !== "string" ||
        !/^S-1-[0-59]-\d+(-\d+)+$/.test(expectedOwnerSid.trim())
      ) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Invalid or missing expectedOwnerSid: '${expectedOwnerSid}' (must be a valid Windows SID format like 'S-1-5-21-...')`,
          "SECRET_ACL_OWNER_SID_INVALID"
        );
      }

      const aclResult = await this._deps.aclValidator.inspectDirectoryAcl(
        this._identity.secretDirectoryPath
      );

      if (!aclResult.exists || !aclResult.isDirectory) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret storage directory does not exist or is not a directory: '${aclResult.path}'`,
          "SECRET_DIR_INVALID"
        );
      }

      if (aclResult.path !== this._identity.secretDirectoryPath) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret directory path mismatch: expected '${this._identity.secretDirectoryPath}', got '${aclResult.path}'`,
          "SECRET_PATH_MISMATCH"
        );
      }

      if (typeof aclResult.isReparsePoint !== "boolean" || typeof aclResult.isSymbolicLink !== "boolean") {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret storage directory ACL result is incomplete: isReparsePoint and isSymbolicLink must be explicit booleans`,
          "SECRET_DIR_INCOMPLETE_RESULT"
        );
      }

      if (aclResult.isReparsePoint || aclResult.isSymbolicLink) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret storage directory cannot be a symbolic link, junction or reparse point: '${aclResult.path}'`,
          "SECRET_DIR_REPARSE_POINT_REJECTED"
        );
      }

      if (
        aclResult.targetPath !== undefined &&
        aclResult.targetPath !== this._identity.secretDirectoryPath
      ) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret directory target redirection detected: '${aclResult.targetPath}'`,
          "SECRET_DIR_REDIRECTION_REJECTED"
        );
      }

      if (aclResult.ownerSid !== expectedOwnerSid) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret directory owner SID mismatch: expected '${expectedOwnerSid}', got '${aclResult.ownerSid}'`,
          "SECRET_ACL_OWNER_MISMATCH"
        );
      }

      if (aclResult.unauthorizedGroupAccessDetected) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          "Unauthorized group access (e.g. Everyone, BUILTIN\\Users) detected on secret directory",
          "SECRET_ACL_UNAUTHORIZED_GROUP"
        );
      }

      if (!aclResult.isInheritanceDisabled) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          "Secret directory inheritance must be disabled",
          "SECRET_ACL_INHERITANCE_NOT_DISABLED"
        );
      }

      if (!aclResult.dockerServiceAccountAccessible) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          "Docker service account accessibility is explicitly false for secret directory",
          "SECRET_ACL_DOCKER_INACCESSIBLE"
        );
      }

      if (!aclResult.compliant) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret storage directory ACL is non-compliant: ${aclResult.diagnosticCode ?? "UNKNOWN_ACL_DEFECT"}`,
          aclResult.diagnosticCode ?? "SECRET_ACL_VERIFICATION_FAILED"
        );
      }

      // Individual secret file inspection (strictly mandatory, fail-closed if missing)
      if (typeof this._deps.aclValidator.inspectFileAcl !== "function") {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          "WindowsAclValidator must implement inspectFileAcl for individual secret file validation",
          "SECRET_FILE_VALIDATOR_MISSING"
        );
      }

      const fileAcl = await this._deps.aclValidator.inspectFileAcl(
        this._identity.secretFilePath
      );

      if (!fileAcl.exists) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret file does not exist: '${fileAcl.path}'`,
          "SECRET_FILE_NOT_FOUND"
        );
      }

      if (fileAcl.isDirectory) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret file path '${fileAcl.path}' is a directory, not a file`,
          "SECRET_FILE_IS_DIRECTORY"
        );
      }

      if (fileAcl.path !== this._identity.secretFilePath) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret file path mismatch: expected '${this._identity.secretFilePath}', got '${fileAcl.path}'`,
          "SECRET_FILE_PATH_MISMATCH"
        );
      }

      if (typeof fileAcl.isReparsePoint !== "boolean" || typeof fileAcl.isSymbolicLink !== "boolean") {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret file ACL result is incomplete: isReparsePoint and isSymbolicLink must be explicit booleans`,
          "SECRET_FILE_INCOMPLETE_RESULT"
        );
      }

      if (fileAcl.isReparsePoint || fileAcl.isSymbolicLink) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret file '${fileAcl.path}' cannot be a symbolic link or reparse point`,
          "SECRET_FILE_REPARSE_POINT_REJECTED"
        );
      }

      if (
        fileAcl.targetPath !== undefined &&
        fileAcl.targetPath !== this._identity.secretFilePath
      ) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret file target redirection detected: '${fileAcl.targetPath}'`,
          "SECRET_FILE_REDIRECTION_REJECTED"
        );
      }

      if (fileAcl.ownerSid !== expectedOwnerSid) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret file owner SID mismatch: expected '${expectedOwnerSid}', got '${fileAcl.ownerSid}'`,
          "SECRET_FILE_OWNER_MISMATCH"
        );
      }

      if (fileAcl.unauthorizedGroupAccessDetected) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          "Unauthorized group access detected on secret file",
          "SECRET_FILE_UNAUTHORIZED_GROUP"
        );
      }

      if (!fileAcl.isInheritanceDisabled) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          "Secret file inheritance must be disabled",
          "SECRET_FILE_INHERITANCE_NOT_DISABLED"
        );
      }

      if (!fileAcl.dockerServiceAccountAccessible) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          "Docker service account accessibility is explicitly false for secret file",
          "SECRET_FILE_DOCKER_INACCESSIBLE"
        );
      }

      if (!fileAcl.compliant) {
        this._transition("startup_failed");
        throw new DisposableDockerControllerError(
          `Secret file ACL is non-compliant: ${fileAcl.diagnosticCode ?? "UNKNOWN_ACL_DEFECT"}`,
          fileAcl.diagnosticCode ?? "SECRET_FILE_ACL_NON_COMPLIANT"
        );
      }

      this._preflight.secretStorageVerified = true;
      this._transition("secret_prepared");
    } catch (err) {
      this._preflight.secretStorageVerified = false;
      if (canTransitionLifecycle(this._state, "startup_failed")) {
        this._transition("startup_failed");
      }
      throw err;
    }
  }

  // -----------------------------------------------------------------------
  // STEP 5: PLAN DEDICATED DOCKER VOLUME (PURE PLAN)
  // -----------------------------------------------------------------------
  planVolumeCreation(): PureVolumePlan {
    this.assertPreflightComplete();

    if (this._state !== "secret_prepared") {
      this._transition("startup_failed");
      throw new DisposableDockerControllerError(
        `planVolumeCreation cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }

    this._transition("volume_created");
    return Object.freeze({
      kind: "simulation_plan_only",
      volumeName: this._identity.volumeName,
    });
  }

  // -----------------------------------------------------------------------
  // STEP 6: PLAN CONTAINER LAUNCH (SIMULATION-SCOPED RECEIPT)
  // -----------------------------------------------------------------------
  planContainerLaunch(receipt: SimulatedContainerReceipt): PureContainerPlan {
    this.assertPreflightComplete();

    if (this._state !== "volume_created") {
      this._transition("startup_failed");
      throw new DisposableDockerControllerError(
        `planContainerLaunch cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }

    if (
      receipt.kind !== "simulation_receipt" ||
      !receipt.containerId ||
      !/^[a-fA-F0-9]{64}$/.test(receipt.containerId)
    ) {
      this._transition("startup_failed");
      throw new DisposableDockerControllerError(
        `Invalid simulated containerId format: '${receipt.containerId ?? "none"}' (must be 64 hex characters)`,
        "CONTAINER_ID_FORMAT_INVALID"
      );
    }

    this._simulatedReceipt = Object.freeze({ ...receipt });
    this._transition("container_created");

    return Object.freeze({
      kind: "simulation_plan_only",
      containerId: receipt.containerId,
      containerName: this._identity.containerName,
      volumeName: this._identity.volumeName,
      secretFilePath: this._identity.secretFilePath,
    });
  }

  // -----------------------------------------------------------------------
  // STEP 7: EVALUATE CONTAINER INSPECTION EVIDENCE (PURE EVALUATION)
  // -----------------------------------------------------------------------
  evaluateContainerInspection(inspection: DockerContainerInspection): PureInspectionEvaluation {
    if (this._state !== "container_created" || !this._simulatedReceipt) {
      this._transition("startup_failed");
      throw new DisposableDockerControllerError(
        `evaluateContainerInspection cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }

    // Run pure validator
    const validationResult = validateDockerContainerInspection(inspection, {
      expectedRunId: this._identity.runId,
      expectedContainerId: this._simulatedReceipt.containerId,
      expectedImageId: this._identity.immutableImageId,
      expectedSecretSourcePath: this._identity.secretFilePath,
      validationMode: "connection",
    });

    if (!validationResult.valid) {
      this._transition("startup_failed");
      throw new DisposableDockerControllerError(
        `Container inspection validation failed: ${validationResult.reason}`,
        validationResult.diagnosticCode
      );
    }

    this._inspectionEvidence = Object.freeze(inspection);
    this._lastInspectionTimestamp = Date.now();
    this._transition("inspection_validated");

    return Object.freeze({
      kind: "simulation_evaluation_only",
      valid: true,
      containerId: inspection.id,
      containerName: this._identity.containerName,
      evaluatedAt: new Date().toISOString(),
    });
  }

  // -----------------------------------------------------------------------
  // STEP 8: PLAN DATABASE READINESS & BOOTSTRAP (PURE PLAN)
  // -----------------------------------------------------------------------
  planDatabaseReadinessAndBootstrap(adminUrl: string, bootstrapSql: string): PureBootstrapPlan {
    if (this._state !== "inspection_validated") {
      this._transition("startup_failed");
      throw new DisposableDockerControllerError(
        `planDatabaseReadinessAndBootstrap cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }

    const parsed = validateEvidenceTestDatabaseDestination(adminUrl, EVIDENCE_TEST_ADMIN_USER);

    if (!bootstrapSql || bootstrapSql.trim().length === 0) {
      this._transition("startup_failed");
      throw new DisposableDockerControllerError(
        "bootstrapSql must be non-empty",
        "BOOTSTRAP_SQL_EMPTY"
      );
    }

    // Safely count discrete statements without delimiter confusion inside $$ blocks
    const statementCount = countBootstrapSqlStatements(bootstrapSql);

    this._transition("database_ready");
    this._transition("schema_bootstrapped");
    this._transition("ready_for_tests");

    return Object.freeze({
      kind: "simulation_plan_only",
      adminUrlRedacted: `${parsed.protocol}//${EVIDENCE_TEST_ADMIN_USER}:***@${parsed.hostname}:${parsed.port}${parsed.pathname}`,
      ddlStatementCount: statementCount,
      targetDatabase: EVIDENCE_TEST_ALLOWED_DATABASE,
    });
  }

  markDatabaseReady(): void {
    if (this._state !== "inspection_validated") {
      this._transition("startup_failed");
      throw new DisposableDockerControllerError(
        `markDatabaseReady cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }
    this._transition("database_ready");
  }

  markSchemaBootstrapped(): void {
    if (this._state !== "database_ready") {
      this._transition("startup_failed");
      throw new DisposableDockerControllerError(
        `markSchemaBootstrapped cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }
    this._transition("schema_bootstrapped");
  }

  markReadyForTests(): void {
    if (this._state !== "schema_bootstrapped") {
      this._transition("startup_failed");
      throw new DisposableDockerControllerError(
        `markReadyForTests cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }
    this._transition("ready_for_tests");
  }

  recordBootstrapFailure(error: Error, stage: string = "bootstrap_execution"): void {
    if (this._state === "startup_failed" || this._state === "teardown_started") {
      try {
        this._deps.diagnostics?.onError(stage, error, this._identity.runId);
      } catch {
        // Diagnostic observer exceptions must not escape
      }
      return;
    }
    if (canTransitionLifecycle(this._state, "startup_failed")) {
      this._transition("startup_failed");
    }
    try {
      this._deps.diagnostics?.onError(stage, error, this._identity.runId);
    } catch {
      // Diagnostic observer exceptions must not escape
    }
  }

  // -----------------------------------------------------------------------
  // STEP 9: TEST READINESS ASSESSMENT (NON-AUTHORIZING / SIMULATION ONLY)
  // -----------------------------------------------------------------------
  assessTestReadiness(runnerUrl: string): TestReadinessAssessment {
    validateEvidenceTestDatabaseDestination(runnerUrl, EVIDENCE_TEST_RUNNER_USER);

    if (
      this._state === "teardown_started" ||
      this._state.startsWith("container_") ||
      this._state.startsWith("volume_") ||
      this._state === "secrets_purged" ||
      this._state === "absence_verified"
    ) {
      throw new DisposableDockerControllerError(
        "Test authorization denied: cluster teardown has already commenced",
        "TEARDOWN_ALREADY_STARTED"
      );
    }

    if (this._state !== "ready_for_tests" || !this._simulatedReceipt) {
      throw new DisposableDockerControllerError(
        `Test readiness assessment failed: controller is in state '${this._state}', required: 'ready_for_tests'`,
        "CONTROLLER_NOT_READY"
      );
    }

    return Object.freeze({
      kind: "simulation_only",
      readyForTests: true,
      runId: this._identity.runId,
      targetUrl: runnerUrl,
      physicalExecutionAuthorized: false, // In P1B-P1, physical execution is strictly false
    });
  }

  // -----------------------------------------------------------------------
  // STEP 10: GOVERNED TEARDOWN PLANNING (PURE / NO PHYSICAL EXECUTION)
  // -----------------------------------------------------------------------
  async initiateTeardown(): Promise<void> {
    this._transition("teardown_started");
  }

  async planContainerStop(): Promise<PureTeardownStepPlan> {
    if (this._state !== "teardown_started") {
      throw new DisposableDockerControllerError(
        `planContainerStop cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }

    if (!this._simulatedReceipt) {
      this._transition("partial_cleanup");
      throw new DisposableDockerControllerError(
        "Missing container ownership receipt; cannot plan stop for unrecorded container",
        "MISSING_OWNERSHIP_EVIDENCE"
      );
    }

    // Fresh reinspection immediately prior to stop planning
    const freshInspection = await this._deps.docker.inspectContainerById(
      this._simulatedReceipt.containerId
    );

    if (!freshInspection) {
      this._transition("partial_cleanup");
      throw new DisposableDockerControllerError(
        `Reinspection failed: container ID '${this._simulatedReceipt.containerId}' not found`,
        "WRONG_CLEANUP_TARGET"
      );
    }

    const validationResult = validateDockerContainerInspection(freshInspection, {
      expectedRunId: this._identity.runId,
      expectedContainerId: this._simulatedReceipt.containerId,
      expectedImageId: this._identity.immutableImageId,
      expectedSecretSourcePath: this._identity.secretFilePath,
      validationMode: "teardown",
    });

    if (!validationResult.valid) {
      this._transition("teardown_failed");
      throw new DisposableDockerControllerError(
        `Teardown stop inspection validation failed: ${validationResult.reason}`,
        validationResult.diagnosticCode
      );
    }

    this._transition("container_stopped");

    return Object.freeze({
      kind: "simulation_plan_only",
      step: "stop",
      targetId: this._simulatedReceipt.containerId,
      executionAuthority: "none",
    });
  }

  async planContainerRemoval(): Promise<PureTeardownStepPlan> {
    if (this._state !== "container_stopped") {
      throw new DisposableDockerControllerError(
        `planContainerRemoval cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }

    if (!this._simulatedReceipt) {
      this._transition("partial_cleanup");
      throw new DisposableDockerControllerError(
        "Missing container receipt for removal planning",
        "MISSING_OWNERSHIP_EVIDENCE"
      );
    }

    // Fresh inspection check before removal planning
    const freshCheck = await this._deps.docker.inspectContainerById(
      this._simulatedReceipt.containerId
    );

    if (!freshCheck) {
      this._transition("partial_cleanup");
      throw new DisposableDockerControllerError(
        `Reinspection failed: container ID '${this._simulatedReceipt.containerId}' not found for removal planning`,
        "MISSING_REMOVAL_INSPECTION"
      );
    }

    const validationResult = validateDockerContainerInspection(freshCheck, {
      expectedRunId: this._identity.runId,
      expectedContainerId: this._simulatedReceipt.containerId,
      expectedImageId: this._identity.immutableImageId,
      expectedSecretSourcePath: this._identity.secretFilePath,
      validationMode: "teardown",
    });

    if (!validationResult.valid) {
      this._transition("teardown_failed");
      throw new DisposableDockerControllerError(
        `Teardown removal inspection validation failed: ${validationResult.reason}`,
        validationResult.diagnosticCode
      );
    }

    this._transition("container_removed");

    return Object.freeze({
      kind: "simulation_plan_only",
      step: "remove_container",
      targetId: this._simulatedReceipt.containerId,
      executionAuthority: "none",
    });
  }

  async planVolumeRemoval(): Promise<PureTeardownStepPlan> {
    if (this._state !== "container_removed") {
      throw new DisposableDockerControllerError(
        `planVolumeRemoval cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }

    const existingVolume = await this._deps.docker.findVolumeByName(this._identity.volumeName);
    if (!existingVolume) {
      // Volume absent already
      this._transition("volume_removed");
      return Object.freeze({
        kind: "simulation_plan_only",
        step: "remove_volume",
        targetId: this._identity.volumeName,
        executionAuthority: "none",
      });
    }

    // Must verify independent volume metadata, not just resource name
    if (existingVolume.name !== this._identity.volumeName) {
      this._transition("teardown_failed");
      throw new DisposableDockerControllerError(
        `Volume lookup mismatch: expected '${this._identity.volumeName}', got '${existingVolume.name}'`,
        "FOREIGN_VOLUME_REJECTED"
      );
    }

    const labels = existingVolume.labels;
    if (!labels || typeof labels !== "object") {
      this._transition("teardown_failed");
      throw new DisposableDockerControllerError(
        `Volume '${existingVolume.name}' lacks labels object; ownership cannot be verified`,
        "FOREIGN_VOLUME_REJECTED"
      );
    }

    const volumeRunId = labels[EVIDENCE_TEST_DOCKER_LABEL_RUN_ID];
    const volumeManagedBy = labels[EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY];
    const volumeTargetDb = labels[EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB];

    if (!volumeRunId || volumeRunId !== this._identity.runId) {
      this._transition("teardown_failed");
      throw new DisposableDockerControllerError(
        `Volume '${existingVolume.name}' run_id label mismatch: expected '${this._identity.runId}', got '${volumeRunId ?? "none"}'`,
        "FOREIGN_VOLUME_REJECTED"
      );
    }

    if (!volumeManagedBy || volumeManagedBy !== "buholex-test-harness") {
      this._transition("teardown_failed");
      throw new DisposableDockerControllerError(
        `Volume '${existingVolume.name}' managed_by label mismatch: expected 'buholex-test-harness', got '${volumeManagedBy ?? "none"}'`,
        "FOREIGN_VOLUME_REJECTED"
      );
    }

    if (!volumeTargetDb || volumeTargetDb !== this._identity.targetDatabase) {
      this._transition("teardown_failed");
      throw new DisposableDockerControllerError(
        `Volume '${existingVolume.name}' target_database label mismatch: expected '${this._identity.targetDatabase}', got '${volumeTargetDb ?? "none"}'`,
        "FOREIGN_VOLUME_REJECTED"
      );
    }

    if (!existingVolume.driver || existingVolume.driver !== "local") {
      this._transition("teardown_failed");
      throw new DisposableDockerControllerError(
        `Volume '${existingVolume.name}' has unexpected driver '${existingVolume.driver ?? "none"}' (expected 'local')`,
        "FOREIGN_VOLUME_REJECTED"
      );
    }

    this._transition("volume_removed");

    return Object.freeze({
      kind: "simulation_plan_only",
      step: "remove_volume",
      targetId: this._identity.volumeName,
      executionAuthority: "none",
    });
  }

  planSecretPurge(): PureTeardownStepPlan {
    if (this._state !== "volume_removed") {
      throw new DisposableDockerControllerError(
        `planSecretPurge cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }

    this._transition("secrets_purged");

    return Object.freeze({
      kind: "simulation_plan_only",
      step: "purge_secrets",
      targetId: this._identity.secretDirectoryPath,
      executionAuthority: "none",
    });
  }

  async verifyAbsenceOfResources(): Promise<PureAbsenceVerificationResult> {
    if (this._state !== "secrets_purged") {
      throw new DisposableDockerControllerError(
        `verifyAbsenceOfResources cannot execute in state '${this._state}'`,
        "ILLEGAL_LIFECYCLE_TRANSITION"
      );
    }

    // Verify container absence
    const lingeringContainer = await this._deps.docker.findContainerByName(this._identity.containerName);
    if (lingeringContainer) {
      this._transition("partial_cleanup");
      throw new DisposableDockerControllerError(
        `Post-cleanup failure: container '${this._identity.containerName}' still exists`,
        "CONTAINER_LINGERING_AFTER_TEARDOWN"
      );
    }

    // Verify volume absence
    const lingeringVolume = await this._deps.docker.findVolumeByName(this._identity.volumeName);
    if (lingeringVolume) {
      this._transition("partial_cleanup");
      throw new DisposableDockerControllerError(
        `Post-cleanup failure: volume '${this._identity.volumeName}' still exists`,
        "VOLUME_LINGERING_AFTER_TEARDOWN"
      );
    }

    // Verify port availability
    const portAvailable = await this._deps.portProbe.isPortAvailable(
      this._identity.hostPort,
      this._identity.hostIp
    );
    if (!portAvailable) {
      this._transition("partial_cleanup");
      throw new DisposableDockerControllerError(
        `Post-cleanup failure: port ${this._identity.hostPort} is still occupied`,
        "PORT_OCCUPIED_AFTER_TEARDOWN"
      );
    }

    this._transition("absence_verified");

    return Object.freeze({
      kind: "simulation_absence_only",
      verified: true,
      containerAbsent: true,
      volumeAbsent: true,
      portAvailable: true,
      physicalSecretsPurgeVerified: false,
      physicalExecutionAuthorized: false,
      note: "Physical secret file deletion verification is strictly deferred to P1B-P2 concrete execution.",
    });
  }

  isInspectionEvidenceFresh(maxAgeMs: number = 30000): boolean {
    if (!this._lastInspectionTimestamp || !this._inspectionEvidence) {
      return false;
    }
    return Date.now() - this._lastInspectionTimestamp <= maxAgeMs;
  }
}
