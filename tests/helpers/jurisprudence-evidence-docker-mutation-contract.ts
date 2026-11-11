/**
 * PURE MOCK DOCKER MUTATION COMMAND CONTRACT AND SAFETY VALIDATION
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I2-P2-I1-R1
 *
 * Implements the pure, non-executable Docker CLI mutation command contract,
 * claim-to-command identity reconciliation, and post-dispatch mock outcome
 * classification for future disposable PostgreSQL 17 evidence execution.
 *
 * SAFETY INVARIANTS:
 * 1. STRICTLY PURE AND NON-EXECUTABLE: Contains zero subprocess execution,
 *    zero process-spawning imports, zero SQL connections, zero filesystem mutations,
 *    zero transport dependencies, and zero ledger state mutations.
 * 2. EXACT FIVE SUPPORTED MUTATION OPERATIONS: Supports CREATE_VOLUME,
 *    RUN_CONTAINER, STOP_CONTAINER, REMOVE_CONTAINER, and REMOVE_VOLUME.
 *    PURGE_SECRETS fails closed with SECRET_PATH_OWNERSHIP_UNVERIFIED.
 * 3. PINNED CONTEXT & APPROVED EXECUTABLE: Every command argv begins with
 *    `["--context", "desktop-linux", ...]` and binds exclusively to approved
 *    Windows Docker executable paths and the local named pipe endpoint.
 * 4. DESTRUCTIVE TARGET SAFETY: STOP_CONTAINER and REMOVE_CONTAINER require
 *    a full validated 64-hex container ID and never fall back to container names.
 * 5. VOLUME PROVENANCE LABELS: CREATE_VOLUME attaches nonsecret run_id and
 *    managed_by ownership labels so teardown volume inspection can verify
 *    provenance before removal.
 * 6. IMAGE TAG / DIGEST RECONCILIATION: RUN_CONTAINER uses the canonical
 *    `postgres:17` image tag in argv to preserve compatibility with
 *    `validateDockerContainerInspection` (`inspection.image === "postgres:17"`),
 *    while binding the expected `sha256:<64-hex>` immutable image digest in
 *    the specification for mandatory pre-launch and post-launch inspection
 *    reconciliation.
 * 7. CLAIM-TO-COMMAND RECONCILIATION: Purely verifies AuthorizedOperationScope,
 *    operationType, canonical target identity, signed session runId, and
 *    immutable image digest before any future mock transport could be invoked.
 * 8. CONSERVATIVE OUTCOME CLASSIFICATION: Exit code 0 alone never proves
 *    ownership when postcondition inspection is required; any non-zero exit
 *    code after dispatch boundary entry, timeout, abort, lost response, or
 *    malformed output fails closed as DISPATCH_OUTCOME_UNKNOWN regardless
 *    of stderr wording.
 * 9. STRICT TYPE DISCIPLINE: Zero unsafe type assertions or lint suppressions.
 */

import { z } from "zod";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
} from "./jurisprudence-evidence-docker-controller";
import {
  EVIDENCE_TEST_ALLOWED_HOST,
  EVIDENCE_TEST_ALLOWED_PORT_NUM,
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_ADMIN_USER,
  EVIDENCE_TEST_DOCKER_IMAGE,
  EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX,
  EVIDENCE_TEST_DOCKER_VOLUME_PREFIX,
  EVIDENCE_TEST_DOCKER_LABEL_RUN_ID,
  EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB,
  EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT,
  EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION,
  validateRunId,
} from "./jurisprudence-evidence-test-harness";
import {
  DEFAULT_DOCKER_EXECUTABLE_WINDOWS,
  APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS,
  validateDockerExecutablePath,
  validateContainerId,
  validateResourceName,
  sanitizeErrorMessage,
  sanitizeStderr,
  type SubprocessResult,
} from "./jurisprudence-evidence-docker-cli-reader";
import {
  AUTHORIZED_OPERATION_TYPES,
  authorizedOperationScopeSchema,
  deriveCanonicalTargetIdentity,
  extractRunSuffix,
  type AuthorizedOperationType,
  type AuthorizedOperationScope,
} from "./jurisprudence-evidence-operator-authorizer";

// =========================================================================
// SECTION I: CONSTANTS & ERROR CONTRACT
// =========================================================================

export const SUPPORTED_DOCKER_MUTATION_OPERATIONS = [
  "CREATE_VOLUME",
  "RUN_CONTAINER",
  "STOP_CONTAINER",
  "REMOVE_CONTAINER",
  "REMOVE_VOLUME",
] as const;

export type SupportedDockerMutationOperation =
  (typeof SUPPORTED_DOCKER_MUTATION_OPERATIONS)[number];

export const EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE = "buholex-test-harness" as const;
export const EVIDENCE_DOCKER_HARNESS_VERSION_VALUE = "E3-I2-P2-I2-P2-I1" as const;
export const EVIDENCE_DOCKER_CONTAINER_STOP_TIMEOUT_SECONDS = "10" as const;
export const EVIDENCE_DOCKER_POSTGRES_DATA_MOUNT_DEST = "/var/lib/postgresql/data" as const;
export const EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST =
  "/run/secrets/pg_admin_password" as const;
export const EVIDENCE_DOCKER_POSTGRES_INITDB_ARGS_VALUE =
  "--auth=scram-sha-256 --auth-host=scram-sha-256 --auth-local=scram-sha-256" as const;

/**
 * Explicit disclosure of the Docker CLI image tag vs. digest convention:
 * `validateDockerContainerInspection` in `jurisprudence-evidence-test-harness.ts`
 * strictly requires `inspection.image === "postgres:17"` (`Config.Image` in Docker inspect)
 * AND `inspection.imageId === expectedImageId` (`sha256:<64-hex>`).
 * Passing `postgres:17@sha256:...` in `docker run` argv would cause Docker to record
 * the digest reference in `Config.Image`, breaking `validateDockerContainerInspection`.
 * Therefore, `RUN_CONTAINER` argv uses `postgres:17` while binding the mandatory
 * `immutableImageDigest` in the specification and requiring pre-launch image inspection
 * and post-launch container inspection reconciliation (`OWNERSHIP_VERIFICATION_REQUIRED`).
 */
export const IMAGE_REFERENCE_CONVENTION_NOTE =
  "RUN_CONTAINER argv uses canonical tag 'postgres:17' to preserve Config.Image compatibility with validateDockerContainerInspection; immutable sha256 digest is bound in metadata and enforced via pre-launch inspectImage and mandatory post-launch inspectContainerById reconciliation." as const;

export const FORBIDDEN_MUTATION_ARGV_FLAGS = [
  "--privileged",
  "--network=host",
  "--net=host",
  "--pid=host",
  "--ipc=host",
  "--uts=host",
  "--userns=host",
  "--cap-add",
  "--security-opt",
  "--device",
  "--volumes-from",
  "--add-host",
  "--entrypoint",
  "-P",
  "--publish-all",
  "--rm",
] as const;

const IMMUTABLE_IMAGE_DIGEST_REGEX = /^sha256:[a-fA-F0-9]{64}$/;
const SHELL_OR_CONTROL_CHAR_REGEX = /[\x00-\x1F\x7F&|;><`$\n\r]/;
const WINDOWS_ABSOLUTE_SECRET_FILE_REGEX =
  /^[a-zA-Z]:\/(?:[a-zA-Z0-9_.-]+\/)+[a-zA-Z0-9_.-]+\.txt$/;
const POSIX_ABSOLUTE_SECRET_FILE_REGEX =
  /^\/(?:[a-zA-Z0-9_.-]+\/)+[a-zA-Z0-9_.-]+\.txt$/;

export class DockerMutationContractError extends Error {
  readonly diagnosticCode: string;

  constructor(message: string, diagnosticCode: string) {
    super(`[${diagnosticCode}] ${message}`);
    this.name = "DockerMutationContractError";
    this.diagnosticCode = diagnosticCode;
    Object.setPrototypeOf(this, DockerMutationContractError.prototype);
  }
}

// =========================================================================
// SECTION II: DISCRIMINATED UNION FOR PURE MUTATION COMMAND SPECIFICATIONS
// =========================================================================

export interface NonSecretVolumeMutationMetadata {
  readonly runId: string;
  readonly volumeName: string;
  readonly driver: "local";
  readonly labels: Readonly<{
    readonly [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: string;
    readonly [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: typeof EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE;
    readonly [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: typeof EVIDENCE_TEST_ALLOWED_DATABASE;
    readonly [EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT]: string;
  }>;
}

export interface NonSecretRunContainerMutationMetadata {
  readonly runId: string;
  readonly containerName: string;
  readonly volumeName: string;
  readonly imageTagReference: typeof EVIDENCE_TEST_DOCKER_IMAGE;
  readonly expectedImmutableImageDigest: string;
  readonly imageReferenceLimitationNote: typeof IMAGE_REFERENCE_CONVENTION_NOTE;
  readonly hostIp: typeof EVIDENCE_TEST_ALLOWED_HOST;
  readonly hostPort: typeof EVIDENCE_TEST_ALLOWED_PORT_NUM;
  readonly containerPort: 5432;
  readonly targetDatabase: typeof EVIDENCE_TEST_ALLOWED_DATABASE;
  readonly adminUser: typeof EVIDENCE_TEST_ADMIN_USER;
  readonly normalizedSecretFilePath: string;
  readonly secretMountDestination: typeof EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST;
  readonly secretMountReadOnly: true;
  readonly dataVolumeMountDestination: typeof EVIDENCE_DOCKER_POSTGRES_DATA_MOUNT_DEST;
  readonly labels: Readonly<{
    readonly [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: string;
    readonly [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: typeof EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE;
    readonly [EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT]: string;
    readonly [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: typeof EVIDENCE_TEST_ALLOWED_DATABASE;
    readonly [EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT]: string;
    readonly [EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION]: typeof EVIDENCE_DOCKER_HARNESS_VERSION_VALUE;
  }>;
}

export interface NonSecretContainerTeardownMutationMetadata {
  readonly runId: string;
  readonly containerId: string;
  readonly containerName: string;
  readonly stopTimeoutSeconds?: typeof EVIDENCE_DOCKER_CONTAINER_STOP_TIMEOUT_SECONDS | undefined;
  readonly removeAnonymousVolumes?: true | undefined;
}

export interface NonSecretVolumeRemovalMutationMetadata {
  readonly runId: string;
  readonly volumeName: string;
}

interface BaseDockerMutationCommandSpec<
  TOp extends SupportedDockerMutationOperation,
  TMeta,
> {
  readonly kind: "pure_docker_mutation_command_spec";
  readonly operationType: TOp;
  readonly targetResourceIdentity: string;
  readonly executablePath: (typeof APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS)[number];
  readonly argv: readonly string[];
  readonly expectedDockerContext: typeof EXPECTED_DOCKER_CONTEXT;
  readonly expectedDockerEndpoint: typeof EXPECTED_DOCKER_ENDPOINT;
  readonly signedRunId: string;
  readonly metadata: Readonly<TMeta>;
  readonly shellInvocationAllowed: false;
  readonly physicalExecutionAuthorized: false;
}

export type CreateVolumeMutationCommandSpec = BaseDockerMutationCommandSpec<
  "CREATE_VOLUME",
  NonSecretVolumeMutationMetadata
>;

export type RunContainerMutationCommandSpec = BaseDockerMutationCommandSpec<
  "RUN_CONTAINER",
  NonSecretRunContainerMutationMetadata
>;

export type StopContainerMutationCommandSpec = BaseDockerMutationCommandSpec<
  "STOP_CONTAINER",
  NonSecretContainerTeardownMutationMetadata
>;

export type RemoveContainerMutationCommandSpec = BaseDockerMutationCommandSpec<
  "REMOVE_CONTAINER",
  NonSecretContainerTeardownMutationMetadata
>;

export type RemoveVolumeMutationCommandSpec = BaseDockerMutationCommandSpec<
  "REMOVE_VOLUME",
  NonSecretVolumeRemovalMutationMetadata
>;

export type DockerMutationCommandSpec =
  | CreateVolumeMutationCommandSpec
  | RunContainerMutationCommandSpec
  | StopContainerMutationCommandSpec
  | RemoveContainerMutationCommandSpec
  | RemoveVolumeMutationCommandSpec;

// =========================================================================
// SECTION III: INPUT BUILDER TYPES & VALIDATION HELPERS
// =========================================================================

export interface BaseMutationCommandBuildInput {
  readonly signedRunId: string;
  readonly executablePath?: string | undefined;
  readonly expectedDockerContext?: string | undefined;
  readonly expectedDockerEndpoint?: string | undefined;
}

export interface BuildCreateVolumeCommandInput extends BaseMutationCommandBuildInput {
  readonly operationType: "CREATE_VOLUME";
  readonly volumeName: string;
  readonly createdAt: string;
}

export interface BuildRunContainerCommandInput extends BaseMutationCommandBuildInput {
  readonly operationType: "RUN_CONTAINER";
  readonly containerName: string;
  readonly volumeName: string;
  readonly immutableImageDigest: string;
  readonly secretFilePath: string;
  readonly createdAt: string;
}

export interface BuildStopContainerCommandInput extends BaseMutationCommandBuildInput {
  readonly operationType: "STOP_CONTAINER";
  readonly containerId: string;
  readonly containerName: string;
}

export interface BuildRemoveContainerCommandInput extends BaseMutationCommandBuildInput {
  readonly operationType: "REMOVE_CONTAINER";
  readonly containerId: string;
  readonly containerName: string;
}

export interface BuildRemoveVolumeCommandInput extends BaseMutationCommandBuildInput {
  readonly operationType: "REMOVE_VOLUME";
  readonly volumeName: string;
}

export interface BuildPurgeSecretsCommandInput extends BaseMutationCommandBuildInput {
  readonly operationType: "PURGE_SECRETS";
  readonly secretDirectoryPath: string;
}

export type BuildDockerMutationCommandInput =
  | BuildCreateVolumeCommandInput
  | BuildRunContainerCommandInput
  | BuildStopContainerCommandInput
  | BuildRemoveContainerCommandInput
  | BuildRemoveVolumeCommandInput
  | BuildPurgeSecretsCommandInput;

function resolveApprovedDockerExecutable(
  executablePath?: string
): (typeof APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS)[number] {
  const candidate = executablePath ?? DEFAULT_DOCKER_EXECUTABLE_WINDOWS;
  let validated: string;
  try {
    validated = validateDockerExecutablePath(candidate);
  } catch {
    throw new DockerMutationContractError(
      "Docker executable path is unapproved or invalid",
      "EXECUTABLE_NOT_APPROVED"
    );
  }

  const normalized = validated.replace(/\//g, "\\");
  for (const approved of APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS) {
    if (approved.toLowerCase() === normalized.toLowerCase()) {
      return approved;
    }
  }

  throw new DockerMutationContractError(
    "Docker executable path is not in the approved Windows Docker locations",
    "EXECUTABLE_NOT_APPROVED"
  );
}

function validateContextAndEndpointPinning(
  contextInput?: string,
  endpointInput?: string
): {
  readonly expectedDockerContext: typeof EXPECTED_DOCKER_CONTEXT;
  readonly expectedDockerEndpoint: typeof EXPECTED_DOCKER_ENDPOINT;
} {
  const context = contextInput ?? EXPECTED_DOCKER_CONTEXT;
  const endpoint = endpointInput ?? EXPECTED_DOCKER_ENDPOINT;

  if (context !== EXPECTED_DOCKER_CONTEXT) {
    throw new DockerMutationContractError(
      `Unauthorized Docker context: strictly required '${EXPECTED_DOCKER_CONTEXT}'`,
      "CONTEXT_NOT_APPROVED"
    );
  }

  if (
    endpoint.startsWith("tcp://") ||
    endpoint.startsWith("http://") ||
    endpoint.startsWith("https://") ||
    endpoint.startsWith("ssh://") ||
    endpoint.startsWith("unix://")
  ) {
    throw new DockerMutationContractError(
      "Remote or non-npipe Docker endpoint is strictly prohibited",
      "ENDPOINT_REMOTE_REJECTED"
    );
  }

  if (endpoint !== EXPECTED_DOCKER_ENDPOINT) {
    throw new DockerMutationContractError(
      "Docker endpoint does not match approved local named pipe",
      "ENDPOINT_PATH_MISMATCH"
    );
  }

  return {
    expectedDockerContext: EXPECTED_DOCKER_CONTEXT,
    expectedDockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
  };
}

function validateCanonicalRunId(rawRunId: string): string {
  try {
    return validateRunId(rawRunId);
  } catch {
    throw new DockerMutationContractError(
      "Invalid signedRunId format",
      "INVALID_RUN_ID"
    );
  }
}

function validateIsoTimestamp(rawTimestamp: string): string {
  if (
    typeof rawTimestamp !== "string" ||
    !z.string().datetime({ offset: true }).safeParse(rawTimestamp).success
  ) {
    throw new DockerMutationContractError(
      "createdAt must be a valid ISO-8601 datetime string with offset",
      "INVALID_CREATED_AT_TIMESTAMP"
    );
  }
  return rawTimestamp;
}

function validateImmutableImageDigest(digest: string): string {
  if (typeof digest !== "string" || !IMMUTABLE_IMAGE_DIGEST_REGEX.test(digest)) {
    throw new DockerMutationContractError(
      "immutableImageDigest must be 'sha256:' followed by 64 hexadecimal characters",
      "IMAGE_DIGEST_INVALID"
    );
  }
  return digest;
}

function validateAndNormalizeSecretFilePath(rawSecretFilePath: string): string {
  if (typeof rawSecretFilePath !== "string" || rawSecretFilePath.trim().length === 0) {
    throw new DockerMutationContractError(
      "secretFilePath must be a non-empty string",
      "SECRET_FILE_PATH_INVALID"
    );
  }

  if (
    SHELL_OR_CONTROL_CHAR_REGEX.test(rawSecretFilePath) ||
    rawSecretFilePath.includes("..") ||
    rawSecretFilePath.includes(":") && !/^[a-zA-Z]:[\\/]/.test(rawSecretFilePath)
  ) {
    throw new DockerMutationContractError(
      "secretFilePath contains forbidden characters, colons, or path traversal segments",
      "SECRET_FILE_PATH_INVALID"
    );
  }

  const normalized = rawSecretFilePath.replace(/\\/g, "/");
  if (
    !WINDOWS_ABSOLUTE_SECRET_FILE_REGEX.test(normalized) &&
    !POSIX_ABSOLUTE_SECRET_FILE_REGEX.test(normalized)
  ) {
    throw new DockerMutationContractError(
      "secretFilePath must be a canonical absolute path ending in a safe .txt filename",
      "SECRET_FILE_PATH_INVALID"
    );
  }

  return normalized;
}

function validateExpectedVolumeNameForRun(volumeName: string, signedRunId: string): string {
  let cleanVolumeName: string;
  try {
    cleanVolumeName = validateResourceName(volumeName);
  } catch {
    throw new DockerMutationContractError(
      "Invalid volume name format",
      "INVALID_VOLUME_NAME"
    );
  }

  const expectedVolumeName = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${signedRunId}`;
  if (cleanVolumeName !== volumeName || cleanVolumeName !== expectedVolumeName) {
    throw new DockerMutationContractError(
      "Volume name does not match expected disposable prefix and signed runId",
      "FOREIGN_VOLUME_NAME_REJECTED"
    );
  }

  return cleanVolumeName;
}

function validateExpectedContainerNameForRun(
  containerName: string,
  signedRunId: string
): string {
  let cleanContainerName: string;
  try {
    cleanContainerName = validateResourceName(containerName);
  } catch {
    throw new DockerMutationContractError(
      "Invalid container name format",
      "INVALID_CONTAINER_NAME"
    );
  }

  const expectedContainerName = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${signedRunId}`;
  if (cleanContainerName !== containerName || cleanContainerName !== expectedContainerName) {
    throw new DockerMutationContractError(
      "Container name does not match expected disposable prefix and signed runId",
      "FOREIGN_CONTAINER_NAME_REJECTED"
    );
  }

  return cleanContainerName;
}

function validateExactContainerId64(containerId: string): string {
  try {
    return validateContainerId(containerId);
  } catch {
    throw new DockerMutationContractError(
      "Destructive container operation requires a complete 64-character hexadecimal container ID; container names and short IDs are rejected",
      "INVALID_CONTAINER_ID"
    );
  }
}

/**
 * Validates that an argv array adheres to all structural and security invariants:
 * - Non-empty array of strings
 * - Pinned `--context desktop-linux` at indices 0 and 1
 * - Zero shell metacharacters, newlines, or control characters
 * - Zero forbidden flags (`--privileged`, `--network=host`, etc.)
 * - Zero cleartext password environment variables (`POSTGRES_PASSWORD=`)
 */
export function assertMutationArgvSafety(argv: readonly string[]): void {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new DockerMutationContractError(
      "Mutation argv must be a non-empty argument array starting with --context desktop-linux",
      "INVALID_MUTATION_ARGV"
    );
  }

  if (argv[0] !== "--context" || argv[1] !== EXPECTED_DOCKER_CONTEXT) {
    throw new DockerMutationContractError(
      `Mutation argv must start with ['--context', '${EXPECTED_DOCKER_CONTEXT}']`,
      "CONTEXT_PINNING_REQUIRED"
    );
  }

  if (argv.length < 4) {
    throw new DockerMutationContractError(
      "Mutation argv must contain at least ['--context', 'desktop-linux', <verb>, <target>]",
      "INVALID_MUTATION_ARGV"
    );
  }

  for (const token of argv) {
    if (typeof token !== "string" || token.length === 0) {
      throw new DockerMutationContractError(
        "Mutation argv tokens must be non-empty strings",
        "INVALID_MUTATION_ARGV"
      );
    }

    if (SHELL_OR_CONTROL_CHAR_REGEX.test(token)) {
      throw new DockerMutationContractError(
        "Mutation argv token contains prohibited shell or control characters",
        "ARGV_INJECTION_REJECTED"
      );
    }

    const lower = token.toLowerCase();
    if (
      lower.startsWith("postgres_password=") ||
      lower.includes("password=") ||
      lower.includes("pgpassword=")
    ) {
      throw new DockerMutationContractError(
        "Plaintext password or credential token is strictly prohibited in Docker CLI argv",
        "PLAINTEXT_PASSWORD_PROHIBITED"
      );
    }

    for (const forbidden of FORBIDDEN_MUTATION_ARGV_FLAGS) {
      const isShortFlag = forbidden.startsWith("-") && !forbidden.startsWith("--");
      const matchesForbidden = isShortFlag
        ? token === forbidden || token.startsWith(`${forbidden}=`)
        : lower === forbidden.toLowerCase() || lower.startsWith(`${forbidden.toLowerCase()}=`);

      if (matchesForbidden) {
        throw new DockerMutationContractError(
          `Forbidden Docker CLI flag '${forbidden}' is prohibited`,
          "FORBIDDEN_DOCKER_FLAG_REJECTED"
        );
      }
    }
  }
}

// =========================================================================
// SECTION IV: PURE COMMAND BUILDERS
// =========================================================================

export function buildDockerMutationCommandSpec(
  input: BuildDockerMutationCommandInput
): DockerMutationCommandSpec {
  if (
    !input ||
    typeof input !== "object" ||
    typeof input.operationType !== "string" ||
    !(AUTHORIZED_OPERATION_TYPES as readonly string[]).includes(input.operationType)
  ) {
    throw new DockerMutationContractError(
      "Unsupported or missing Docker mutation operationType",
      "UNSUPPORTED_MUTATION_OPERATION"
    );
  }

  if (input.operationType === "PURGE_SECRETS") {
    throw new DockerMutationContractError(
      "PURGE_SECRETS command construction is disabled fail-closed until a canonical secret path ownership contract is approved",
      "SECRET_PATH_OWNERSHIP_UNVERIFIED"
    );
  }

  const signedRunId = validateCanonicalRunId(input.signedRunId);
  const executablePath = resolveApprovedDockerExecutable(input.executablePath);
  const { expectedDockerContext, expectedDockerEndpoint } =
    validateContextAndEndpointPinning(
      input.expectedDockerContext,
      input.expectedDockerEndpoint
    );

  switch (input.operationType) {
    case "CREATE_VOLUME": {
      const volumeName = validateExpectedVolumeNameForRun(input.volumeName, signedRunId);
      const createdAt = validateIsoTimestamp(input.createdAt);

      const labels = Object.freeze({
        [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: signedRunId,
        [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE,
        [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
        [EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT]: createdAt,
      });

      const argv = Object.freeze([
        "--context",
        EXPECTED_DOCKER_CONTEXT,
        "volume",
        "create",
        "--driver",
        "local",
        "--label",
        `${EVIDENCE_TEST_DOCKER_LABEL_RUN_ID}=${signedRunId}`,
        "--label",
        `${EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY}=${EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE}`,
        "--label",
        `${EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB}=${EVIDENCE_TEST_ALLOWED_DATABASE}`,
        "--label",
        `${EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT}=${createdAt}`,
        volumeName,
      ]);

      assertMutationArgvSafety(argv);

      const metadata: NonSecretVolumeMutationMetadata = Object.freeze({
        runId: signedRunId,
        volumeName,
        driver: "local",
        labels,
      });

      return Object.freeze({
        kind: "pure_docker_mutation_command_spec",
        operationType: "CREATE_VOLUME",
        targetResourceIdentity: deriveCanonicalTargetIdentity({
          operationType: "CREATE_VOLUME",
          volumeName,
        }),
        executablePath,
        argv,
        expectedDockerContext,
        expectedDockerEndpoint,
        signedRunId,
        metadata,
        shellInvocationAllowed: false,
        physicalExecutionAuthorized: false,
      });
    }

    case "RUN_CONTAINER": {
      const containerName = validateExpectedContainerNameForRun(
        input.containerName,
        signedRunId
      );
      const volumeName = validateExpectedVolumeNameForRun(input.volumeName, signedRunId);
      const immutableImageDigest = validateImmutableImageDigest(
        input.immutableImageDigest
      );
      const normalizedSecretFilePath = validateAndNormalizeSecretFilePath(
        input.secretFilePath
      );
      const createdAt = validateIsoTimestamp(input.createdAt);

      const labels = Object.freeze({
        [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: signedRunId,
        [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE,
        [EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT]: String(EVIDENCE_TEST_ALLOWED_PORT_NUM),
        [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
        [EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT]: createdAt,
        [EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION]: EVIDENCE_DOCKER_HARNESS_VERSION_VALUE,
      });

      const argv = Object.freeze([
        "--context",
        EXPECTED_DOCKER_CONTEXT,
        "run",
        "-d",
        "--name",
        containerName,
        "--label",
        `${EVIDENCE_TEST_DOCKER_LABEL_RUN_ID}=${signedRunId}`,
        "--label",
        `${EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY}=${EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE}`,
        "--label",
        `${EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT}=${EVIDENCE_TEST_ALLOWED_PORT_NUM}`,
        "--label",
        `${EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB}=${EVIDENCE_TEST_ALLOWED_DATABASE}`,
        "--label",
        `${EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT}=${createdAt}`,
        "--label",
        `${EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION}=${EVIDENCE_DOCKER_HARNESS_VERSION_VALUE}`,
        "-p",
        `${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT_NUM}:5432`,
        "-v",
        `${volumeName}:${EVIDENCE_DOCKER_POSTGRES_DATA_MOUNT_DEST}`,
        "-v",
        `${normalizedSecretFilePath}:${EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST}:ro`,
        "-e",
        `POSTGRES_DB=${EVIDENCE_TEST_ALLOWED_DATABASE}`,
        "-e",
        `POSTGRES_USER=${EVIDENCE_TEST_ADMIN_USER}`,
        "-e",
        `POSTGRES_PASSWORD_FILE=${EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST}`,
        "-e",
        `POSTGRES_INITDB_ARGS=${EVIDENCE_DOCKER_POSTGRES_INITDB_ARGS_VALUE}`,
        EVIDENCE_TEST_DOCKER_IMAGE,
        "-c",
        "password_encryption=scram-sha-256",
        "-c",
        "fsync=off",
        "-c",
        "synchronous_commit=off",
      ]);

      assertMutationArgvSafety(argv);

      const metadata: NonSecretRunContainerMutationMetadata = Object.freeze({
        runId: signedRunId,
        containerName,
        volumeName,
        imageTagReference: EVIDENCE_TEST_DOCKER_IMAGE,
        expectedImmutableImageDigest: immutableImageDigest,
        imageReferenceLimitationNote: IMAGE_REFERENCE_CONVENTION_NOTE,
        hostIp: EVIDENCE_TEST_ALLOWED_HOST,
        hostPort: EVIDENCE_TEST_ALLOWED_PORT_NUM,
        containerPort: 5432,
        targetDatabase: EVIDENCE_TEST_ALLOWED_DATABASE,
        adminUser: EVIDENCE_TEST_ADMIN_USER,
        normalizedSecretFilePath,
        secretMountDestination: EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST,
        secretMountReadOnly: true,
        dataVolumeMountDestination: EVIDENCE_DOCKER_POSTGRES_DATA_MOUNT_DEST,
        labels,
      });

      return Object.freeze({
        kind: "pure_docker_mutation_command_spec",
        operationType: "RUN_CONTAINER",
        targetResourceIdentity: deriveCanonicalTargetIdentity({
          operationType: "RUN_CONTAINER",
          containerName,
          volumeName,
          immutableImageDigest,
        }),
        executablePath,
        argv,
        expectedDockerContext,
        expectedDockerEndpoint,
        signedRunId,
        metadata,
        shellInvocationAllowed: false,
        physicalExecutionAuthorized: false,
      });
    }

    case "STOP_CONTAINER": {
      const containerId = validateExactContainerId64(input.containerId);
      const containerName = validateExpectedContainerNameForRun(
        input.containerName,
        signedRunId
      );

      const argv = Object.freeze([
        "--context",
        EXPECTED_DOCKER_CONTEXT,
        "stop",
        "-t",
        EVIDENCE_DOCKER_CONTAINER_STOP_TIMEOUT_SECONDS,
        containerId,
      ]);

      assertMutationArgvSafety(argv);

      const metadata: NonSecretContainerTeardownMutationMetadata = Object.freeze({
        runId: signedRunId,
        containerId,
        containerName,
        stopTimeoutSeconds: EVIDENCE_DOCKER_CONTAINER_STOP_TIMEOUT_SECONDS,
      });

      return Object.freeze({
        kind: "pure_docker_mutation_command_spec",
        operationType: "STOP_CONTAINER",
        targetResourceIdentity: deriveCanonicalTargetIdentity({
          operationType: "STOP_CONTAINER",
          containerId,
          containerName,
        }),
        executablePath,
        argv,
        expectedDockerContext,
        expectedDockerEndpoint,
        signedRunId,
        metadata,
        shellInvocationAllowed: false,
        physicalExecutionAuthorized: false,
      });
    }

    case "REMOVE_CONTAINER": {
      const containerId = validateExactContainerId64(input.containerId);
      const containerName = validateExpectedContainerNameForRun(
        input.containerName,
        signedRunId
      );

      const argv = Object.freeze([
        "--context",
        EXPECTED_DOCKER_CONTEXT,
        "rm",
        "-v",
        containerId,
      ]);

      assertMutationArgvSafety(argv);

      const metadata: NonSecretContainerTeardownMutationMetadata = Object.freeze({
        runId: signedRunId,
        containerId,
        containerName,
        removeAnonymousVolumes: true,
      });

      return Object.freeze({
        kind: "pure_docker_mutation_command_spec",
        operationType: "REMOVE_CONTAINER",
        targetResourceIdentity: deriveCanonicalTargetIdentity({
          operationType: "REMOVE_CONTAINER",
          containerId,
          containerName,
        }),
        executablePath,
        argv,
        expectedDockerContext,
        expectedDockerEndpoint,
        signedRunId,
        metadata,
        shellInvocationAllowed: false,
        physicalExecutionAuthorized: false,
      });
    }

    case "REMOVE_VOLUME": {
      const volumeName = validateExpectedVolumeNameForRun(input.volumeName, signedRunId);

      const argv = Object.freeze([
        "--context",
        EXPECTED_DOCKER_CONTEXT,
        "volume",
        "rm",
        volumeName,
      ]);

      assertMutationArgvSafety(argv);

      const metadata: NonSecretVolumeRemovalMutationMetadata = Object.freeze({
        runId: signedRunId,
        volumeName,
      });

      return Object.freeze({
        kind: "pure_docker_mutation_command_spec",
        operationType: "REMOVE_VOLUME",
        targetResourceIdentity: deriveCanonicalTargetIdentity({
          operationType: "REMOVE_VOLUME",
          volumeName,
        }),
        executablePath,
        argv,
        expectedDockerContext,
        expectedDockerEndpoint,
        signedRunId,
        metadata,
        shellInvocationAllowed: false,
        physicalExecutionAuthorized: false,
      });
    }
  }
}

const CANONICAL_COMMAND_SPEC_TOP_LEVEL_KEYS = [
  "kind",
  "operationType",
  "targetResourceIdentity",
  "executablePath",
  "argv",
  "expectedDockerContext",
  "expectedDockerEndpoint",
  "signedRunId",
  "metadata",
  "shellInvocationAllowed",
  "physicalExecutionAuthorized",
] as const;

const createVolumeMetadataSchema = z.strictObject({
  runId: z.string(),
  volumeName: z.string(),
  driver: z.literal("local"),
  labels: z.strictObject({
    [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: z.string(),
    [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: z.literal(
      EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE
    ),
    [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: z.literal(EVIDENCE_TEST_ALLOWED_DATABASE),
    [EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT]: z.string(),
  }),
});

const runContainerMetadataSchema = z.strictObject({
  runId: z.string(),
  containerName: z.string(),
  volumeName: z.string(),
  imageTagReference: z.literal(EVIDENCE_TEST_DOCKER_IMAGE),
  expectedImmutableImageDigest: z.string(),
  imageReferenceLimitationNote: z.literal(IMAGE_REFERENCE_CONVENTION_NOTE),
  hostIp: z.literal(EVIDENCE_TEST_ALLOWED_HOST),
  hostPort: z.literal(EVIDENCE_TEST_ALLOWED_PORT_NUM),
  containerPort: z.literal(5432),
  targetDatabase: z.literal(EVIDENCE_TEST_ALLOWED_DATABASE),
  adminUser: z.literal(EVIDENCE_TEST_ADMIN_USER),
  normalizedSecretFilePath: z.string(),
  secretMountDestination: z.literal(EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST),
  secretMountReadOnly: z.literal(true),
  dataVolumeMountDestination: z.literal(EVIDENCE_DOCKER_POSTGRES_DATA_MOUNT_DEST),
  labels: z.strictObject({
    [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: z.string(),
    [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: z.literal(
      EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE
    ),
    [EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT]: z.string(),
    [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: z.literal(EVIDENCE_TEST_ALLOWED_DATABASE),
    [EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT]: z.string(),
    [EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION]: z.literal(
      EVIDENCE_DOCKER_HARNESS_VERSION_VALUE
    ),
  }),
});

const stopContainerMetadataSchema = z.strictObject({
  runId: z.string(),
  containerId: z.string(),
  containerName: z.string(),
  stopTimeoutSeconds: z.literal(EVIDENCE_DOCKER_CONTAINER_STOP_TIMEOUT_SECONDS),
});

const removeContainerMetadataSchema = z.strictObject({
  runId: z.string(),
  containerId: z.string(),
  containerName: z.string(),
  removeAnonymousVolumes: z.literal(true),
});

const removeVolumeMetadataSchema = z.strictObject({
  runId: z.string(),
  volumeName: z.string(),
});

function assertExactPlainObjectKeys(
  obj: unknown,
  expectedKeys: readonly string[],
  diagnosticCode: string,
  contextLabel: string
): asserts obj is Record<string, unknown> {
  if (
    typeof obj !== "object" ||
    obj === null ||
    Array.isArray(obj) ||
    Object.getPrototypeOf(obj) !== Object.prototype
  ) {
    throw new DockerMutationContractError(
      `${contextLabel} must be a plain object`,
      diagnosticCode
    );
  }

  if (Object.getOwnPropertySymbols(obj).length > 0) {
    throw new DockerMutationContractError(
      `${contextLabel} must not contain symbol properties`,
      diagnosticCode
    );
  }

  const actualKeys = Object.keys(obj);
  if (actualKeys.length !== expectedKeys.length) {
    throw new DockerMutationContractError(
      `${contextLabel} contains missing or additional properties`,
      diagnosticCode
    );
  }

  for (const expectedKey of expectedKeys) {
    if (
      !Object.prototype.hasOwnProperty.call(obj, expectedKey) ||
      Reflect.get(obj, expectedKey) === undefined
    ) {
      throw new DockerMutationContractError(
        `${contextLabel} is missing required property '${expectedKey}'`,
        diagnosticCode
      );
    }
  }
}

function assertCanonicalMetadataEqual(
  actualMetadata: unknown,
  expectedMetadata: unknown
): void {
  if (
    typeof expectedMetadata !== "object" ||
    expectedMetadata === null ||
    Array.isArray(expectedMetadata)
  ) {
    throw new DockerMutationContractError(
      "Expected canonical metadata must be a plain object",
      "COMMAND_METADATA_INTEGRITY_MISMATCH"
    );
  }

  const expectedKeys = Object.keys(expectedMetadata);
  assertExactPlainObjectKeys(
    actualMetadata,
    expectedKeys,
    "COMMAND_METADATA_INTEGRITY_MISMATCH",
    "Command specification metadata"
  );

  for (const key of expectedKeys) {
    const actualVal = Reflect.get(actualMetadata, key);
    const expectedVal = Reflect.get(expectedMetadata, key);

    if (typeof expectedVal === "object" && expectedVal !== null) {
      const expectedNestedKeys = Object.keys(expectedVal);
      assertExactPlainObjectKeys(
        actualVal,
        expectedNestedKeys,
        "COMMAND_METADATA_INTEGRITY_MISMATCH",
        `Command specification metadata.${key}`
      );
      for (const nestedKey of expectedNestedKeys) {
        if (Reflect.get(actualVal, nestedKey) !== Reflect.get(expectedVal, nestedKey)) {
          throw new DockerMutationContractError(
            `Command specification metadata.${key}['${nestedKey}'] does not match canonical value`,
            "COMMAND_METADATA_INTEGRITY_MISMATCH"
          );
        }
      }
    } else if (actualVal !== expectedVal) {
      throw new DockerMutationContractError(
        `Command specification metadata.${key} does not match canonical value`,
        "COMMAND_METADATA_INTEGRITY_MISMATCH"
      );
    }
  }
}

/**
 * Validates that an arbitrary `DockerMutationCommandSpec` matches the exact
 * deterministic top-level fields, argv, and metadata structure produced by
 * `buildDockerMutationCommandSpec`.
 *
 * Compares:
 * - kind, operationType, executablePath, expectedDockerContext,
 *   expectedDockerEndpoint, signedRunId, targetResourceIdentity, argv,
 *   metadata (including all operation-specific fields and labels),
 *   shellInvocationAllowed, physicalExecutionAuthorized.
 *
 * Rejects missing, additional, or altered fields in untrusted specification inputs.
 */
export function verifyMutationCommandSpecIntegrity(
  spec: DockerMutationCommandSpec
): void {
  if (!spec || typeof spec !== "object" || spec.kind !== "pure_docker_mutation_command_spec") {
    throw new DockerMutationContractError(
      "Invalid command specification kind",
      "INVALID_COMMAND_SPEC"
    );
  }

  if (spec.physicalExecutionAuthorized !== false || spec.shellInvocationAllowed !== false) {
    throw new DockerMutationContractError(
      "Physical execution or shell invocation is strictly prohibited",
      "PHYSICAL_EXECUTION_FORBIDDEN"
    );
  }

  assertExactPlainObjectKeys(
    spec,
    CANONICAL_COMMAND_SPEC_TOP_LEVEL_KEYS,
    "COMMAND_SPEC_INTEGRITY_MISMATCH",
    "Command specification"
  );

  assertMutationArgvSafety(spec.argv);

  let expectedSpec: DockerMutationCommandSpec;
  switch (spec.operationType) {
    case "CREATE_VOLUME": {
      const parsedMeta = createVolumeMetadataSchema.safeParse(spec.metadata);
      if (!parsedMeta.success) {
        throw new DockerMutationContractError(
          "Command specification metadata failed strict CREATE_VOLUME schema validation",
          "COMMAND_METADATA_INTEGRITY_MISMATCH"
        );
      }
      expectedSpec = buildDockerMutationCommandSpec({
        operationType: "CREATE_VOLUME",
        signedRunId: spec.signedRunId,
        executablePath: spec.executablePath,
        expectedDockerContext: spec.expectedDockerContext,
        expectedDockerEndpoint: spec.expectedDockerEndpoint,
        volumeName: parsedMeta.data.volumeName,
        createdAt: parsedMeta.data.labels[EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT],
      });
      break;
    }
    case "RUN_CONTAINER": {
      const parsedMeta = runContainerMetadataSchema.safeParse(spec.metadata);
      if (!parsedMeta.success) {
        throw new DockerMutationContractError(
          "Command specification metadata failed strict RUN_CONTAINER schema validation",
          "COMMAND_METADATA_INTEGRITY_MISMATCH"
        );
      }
      expectedSpec = buildDockerMutationCommandSpec({
        operationType: "RUN_CONTAINER",
        signedRunId: spec.signedRunId,
        executablePath: spec.executablePath,
        expectedDockerContext: spec.expectedDockerContext,
        expectedDockerEndpoint: spec.expectedDockerEndpoint,
        containerName: parsedMeta.data.containerName,
        volumeName: parsedMeta.data.volumeName,
        immutableImageDigest: parsedMeta.data.expectedImmutableImageDigest,
        secretFilePath: parsedMeta.data.normalizedSecretFilePath,
        createdAt: parsedMeta.data.labels[EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT],
      });
      break;
    }
    case "STOP_CONTAINER": {
      const parsedMeta = stopContainerMetadataSchema.safeParse(spec.metadata);
      if (!parsedMeta.success) {
        throw new DockerMutationContractError(
          "Command specification metadata failed strict STOP_CONTAINER schema validation",
          "COMMAND_METADATA_INTEGRITY_MISMATCH"
        );
      }
      expectedSpec = buildDockerMutationCommandSpec({
        operationType: "STOP_CONTAINER",
        signedRunId: spec.signedRunId,
        executablePath: spec.executablePath,
        expectedDockerContext: spec.expectedDockerContext,
        expectedDockerEndpoint: spec.expectedDockerEndpoint,
        containerId: parsedMeta.data.containerId,
        containerName: parsedMeta.data.containerName,
      });
      break;
    }
    case "REMOVE_CONTAINER": {
      const parsedMeta = removeContainerMetadataSchema.safeParse(spec.metadata);
      if (!parsedMeta.success) {
        throw new DockerMutationContractError(
          "Command specification metadata failed strict REMOVE_CONTAINER schema validation",
          "COMMAND_METADATA_INTEGRITY_MISMATCH"
        );
      }
      expectedSpec = buildDockerMutationCommandSpec({
        operationType: "REMOVE_CONTAINER",
        signedRunId: spec.signedRunId,
        executablePath: spec.executablePath,
        expectedDockerContext: spec.expectedDockerContext,
        expectedDockerEndpoint: spec.expectedDockerEndpoint,
        containerId: parsedMeta.data.containerId,
        containerName: parsedMeta.data.containerName,
      });
      break;
    }
    case "REMOVE_VOLUME": {
      const parsedMeta = removeVolumeMetadataSchema.safeParse(spec.metadata);
      if (!parsedMeta.success) {
        throw new DockerMutationContractError(
          "Command specification metadata failed strict REMOVE_VOLUME schema validation",
          "COMMAND_METADATA_INTEGRITY_MISMATCH"
        );
      }
      expectedSpec = buildDockerMutationCommandSpec({
        operationType: "REMOVE_VOLUME",
        signedRunId: spec.signedRunId,
        executablePath: spec.executablePath,
        expectedDockerContext: spec.expectedDockerContext,
        expectedDockerEndpoint: spec.expectedDockerEndpoint,
        volumeName: parsedMeta.data.volumeName,
      });
      break;
    }
    default: {
      throw new DockerMutationContractError(
        "Unsupported or invalid command specification operationType",
        "UNSUPPORTED_MUTATION_OPERATION"
      );
    }
  }

  if (
    spec.kind !== expectedSpec.kind ||
    spec.operationType !== expectedSpec.operationType ||
    spec.executablePath !== expectedSpec.executablePath ||
    spec.expectedDockerContext !== expectedSpec.expectedDockerContext ||
    spec.expectedDockerEndpoint !== expectedSpec.expectedDockerEndpoint ||
    spec.signedRunId !== expectedSpec.signedRunId ||
    spec.shellInvocationAllowed !== expectedSpec.shellInvocationAllowed ||
    spec.physicalExecutionAuthorized !== expectedSpec.physicalExecutionAuthorized
  ) {
    throw new DockerMutationContractError(
      "Command specification top-level fields do not match canonical rebuild",
      "COMMAND_SPEC_INTEGRITY_MISMATCH"
    );
  }

  if (spec.targetResourceIdentity !== expectedSpec.targetResourceIdentity) {
    throw new DockerMutationContractError(
      "Command specification targetResourceIdentity does not match canonical target identity",
      "COMMAND_TARGET_IDENTITY_MISMATCH"
    );
  }

  if (
    spec.argv.length !== expectedSpec.argv.length ||
    spec.argv.some((token, idx) => token !== expectedSpec.argv[idx])
  ) {
    throw new DockerMutationContractError(
      "Command specification argv does not match canonical deterministic argv for operation",
      "UNAPPROVED_ARGV_STRUCTURE"
    );
  }

  assertCanonicalMetadataEqual(spec.metadata, expectedSpec.metadata);
}

// =========================================================================
// SECTION V: PURE CLAIM-TO-COMMAND IDENTITY RECONCILIATION
// =========================================================================

export interface ValidateClaimToCommandIdentityParams {
  readonly scopeInput: unknown;
  readonly commandSpec: DockerMutationCommandSpec;
  readonly signedSessionRunId: string;
  readonly expectedImmutableImageDigest: string;
  readonly claimedOperationType?: AuthorizedOperationType | undefined;
  readonly claimedTargetResourceIdentity?: string | undefined;
}

export interface VerifiedClaimToCommandBinding {
  readonly kind: "verified_claim_to_command_binding";
  readonly operationType: SupportedDockerMutationOperation;
  readonly canonicalTargetIdentity: string;
  readonly signedRunId: string;
  readonly expectedImmutableImageDigest: string;
  readonly verifiedScope: AuthorizedOperationScope;
}

/**
 * Pure validation function comparing:
 * 1. `AuthorizedOperationScope` (validated via strict runtime schema)
 * 2. Command `operationType` (and optional `claimedOperationType`)
 * 3. Canonical target identity (`deriveCanonicalTargetIdentity(scope)`)
 * 4. Signed session `runId`
 * 5. Expected immutable image digest (`sha256:<64-hex>`)
 *
 * Rejects any mismatch before a future dispatcher could invoke a mock transport.
 * Does NOT mint or consume `DispatchTransitionAuthority`, does NOT call `claimDispatch`,
 * and does NOT transition claim status.
 */
export function validateClaimToCommandIdentity(
  params: ValidateClaimToCommandIdentityParams
): VerifiedClaimToCommandBinding {
  const {
    scopeInput,
    commandSpec,
    signedSessionRunId,
    expectedImmutableImageDigest,
    claimedOperationType,
    claimedTargetResourceIdentity,
  } = params;

  const validatedSessionRunId = validateCanonicalRunId(signedSessionRunId);
  const validatedSessionDigest = validateImmutableImageDigest(
    expectedImmutableImageDigest
  );

  // 1. Validate scope runtime schema
  const scopeParsed = authorizedOperationScopeSchema.safeParse(scopeInput);
  if (!scopeParsed.success) {
    throw new DockerMutationContractError(
      "Operation scope failed strict runtime schema validation",
      "SCOPE_SCHEMA_INVALID"
    );
  }
  const scope = scopeParsed.data;

  // 2. Reject PURGE_SECRETS fail-closed
  if (scope.operationType === "PURGE_SECRETS") {
    throw new DockerMutationContractError(
      "PURGE_SECRETS is blocked fail-closed; secret path ownership contract is unverified",
      "SECRET_PATH_OWNERSHIP_UNVERIFIED"
    );
  }

  // 3. Verify command specification integrity
  verifyMutationCommandSpecIntegrity(commandSpec);

  // 4. Reconcile operationType across scope, commandSpec, and optional claim identity
  if (scope.operationType !== commandSpec.operationType) {
    throw new DockerMutationContractError(
      `Operation type mismatch between scope ('${scope.operationType}') and command ('${commandSpec.operationType}')`,
      "CLAIM_COMMAND_OPERATION_MISMATCH"
    );
  }

  if (
    claimedOperationType !== undefined &&
    claimedOperationType !== commandSpec.operationType
  ) {
    throw new DockerMutationContractError(
      `Operation type mismatch between claim ('${claimedOperationType}') and command ('${commandSpec.operationType}')`,
      "CLAIM_COMMAND_OPERATION_MISMATCH"
    );
  }

  // 5. Reconcile signed session runId against commandSpec and scope run suffix
  if (commandSpec.signedRunId !== validatedSessionRunId) {
    throw new DockerMutationContractError(
      "Command signedRunId does not match signed session runId",
      "CLAIM_COMMAND_RUN_ID_MISMATCH"
    );
  }

  const scopeRunSuffix = extractRunSuffix(scope);
  if (scopeRunSuffix !== validatedSessionRunId) {
    throw new DockerMutationContractError(
      "Scope resource name suffix does not match signed session runId",
      "CLAIM_COMMAND_RUN_ID_MISMATCH"
    );
  }

  // 6. Reconcile canonical target identity
  const canonicalTargetIdentity = deriveCanonicalTargetIdentity(scope);
  if (commandSpec.targetResourceIdentity !== canonicalTargetIdentity) {
    throw new DockerMutationContractError(
      "Command targetResourceIdentity does not match canonical scope target identity",
      "CLAIM_COMMAND_TARGET_MISMATCH"
    );
  }

  if (
    claimedTargetResourceIdentity !== undefined &&
    claimedTargetResourceIdentity !== canonicalTargetIdentity
  ) {
    throw new DockerMutationContractError(
      "Claimed targetResourceIdentity does not match canonical command target identity",
      "CLAIM_COMMAND_TARGET_MISMATCH"
    );
  }

  // 7. Reconcile immutable image digest for RUN_CONTAINER (case-sensitive / normalized check)
  if (scope.operationType === "RUN_CONTAINER") {
    if (scope.immutableImageDigest !== validatedSessionDigest) {
      throw new DockerMutationContractError(
        "Scope immutableImageDigest does not match signed session expectedImmutableImageDigest",
        "CLAIM_COMMAND_IMAGE_DIGEST_MISMATCH"
      );
    }

    if (
      commandSpec.operationType !== "RUN_CONTAINER" ||
      commandSpec.metadata.expectedImmutableImageDigest !== validatedSessionDigest
    ) {
      throw new DockerMutationContractError(
        "Command metadata expectedImmutableImageDigest does not match signed session digest",
        "CLAIM_COMMAND_IMAGE_DIGEST_MISMATCH"
      );
    }
  }

  return Object.freeze({
    kind: "verified_claim_to_command_binding",
    operationType: commandSpec.operationType,
    canonicalTargetIdentity,
    signedRunId: validatedSessionRunId,
    expectedImmutableImageDigest: validatedSessionDigest,
    verifiedScope: scope,
  });
}

// =========================================================================
// SECTION VI: MOCK-ONLY OUTCOME CLASSIFICATION CONTRACT
// =========================================================================

export const MOCK_MUTATION_RESULT_CATEGORIES = [
  "CONFIRMED_SUCCESS_CANDIDATE",
  "CONFIRMED_PRE_DISPATCH_FAILURE",
  "CONFIRMED_EXECUTION_FAILURE",
  "DISPATCH_OUTCOME_UNKNOWN",
  "OWNERSHIP_VERIFICATION_REQUIRED",
] as const;

export type MockMutationResultCategory =
  (typeof MOCK_MUTATION_RESULT_CATEGORIES)[number];

export type RequiredPostVerificationKind =
  | "VOLUME_INSPECTION_OWNERSHIP_REQUIRED"
  | "CONTAINER_INSPECTION_OWNERSHIP_REQUIRED"
  | "CONTAINER_STOP_STATE_RECONCILIATION"
  | "CONTAINER_ABSENCE_RECONCILIATION"
  | "VOLUME_ABSENCE_RECONCILIATION";

export type MockMutationRawInvocationState =
  | {
      readonly stage: "pre_dispatch_rejected";
      readonly diagnosticCode: string;
      readonly reason: string;
    }
  | {
      readonly stage: "post_dispatch_completed";
      readonly subprocessResult: SubprocessResult;
      readonly postVerificationPassed?: boolean | undefined;
    }
  | {
      readonly stage: "post_dispatch_transport_error";
      readonly error: unknown;
    }
  | {
      readonly stage: "post_dispatch_lost_response";
      readonly reason?: string | undefined;
    };

export type ClassifiedMockMutationOutcome =
  | {
      readonly category: "CONFIRMED_PRE_DISPATCH_FAILURE";
      readonly operationType: SupportedDockerMutationOperation;
      readonly dispatchMayHaveBegun: false;
      readonly outcomeConfirmed: true;
      readonly ownershipProven: false;
      readonly diagnosticCode: string;
      readonly sanitizedReason: string;
    }
  | {
      readonly category: "OWNERSHIP_VERIFICATION_REQUIRED";
      readonly operationType: "CREATE_VOLUME" | "RUN_CONTAINER";
      readonly dispatchMayHaveBegun: true;
      readonly outcomeConfirmed: false;
      readonly ownershipProven: false;
      readonly requiredVerification:
        | "VOLUME_INSPECTION_OWNERSHIP_REQUIRED"
        | "CONTAINER_INSPECTION_OWNERSHIP_REQUIRED";
      readonly candidateIdentifier: string;
    }
  | {
      readonly category: "CONFIRMED_SUCCESS_CANDIDATE";
      readonly operationType: SupportedDockerMutationOperation;
      readonly dispatchMayHaveBegun: true;
      readonly outcomeConfirmed: true;
      readonly ownershipProven: boolean;
      readonly verifiedIdentifier: string;
      readonly requiredFollowUpReconciliation?: RequiredPostVerificationKind | undefined;
    }
  | {
      readonly category: "CONFIRMED_EXECUTION_FAILURE";
      readonly operationType: SupportedDockerMutationOperation;
      readonly dispatchMayHaveBegun: true;
      readonly outcomeConfirmed: true;
      readonly ownershipProven: false;
      readonly diagnosticCode: string;
      readonly sanitizedStderr: string;
    }
  | {
      readonly category: "DISPATCH_OUTCOME_UNKNOWN";
      readonly operationType: SupportedDockerMutationOperation;
      readonly dispatchMayHaveBegun: true;
      readonly outcomeConfirmed: false;
      readonly ownershipProven: false;
      readonly diagnosticCode: string;
      readonly sanitizedReason: string;
    };

/**
 * Pure classifier evaluating raw mock mutation invocation results into
 * `ClassifiedMockMutationOutcome`.
 *
 * Enforces:
 * 1. Pre-dispatch rejection -> `CONFIRMED_PRE_DISPATCH_FAILURE` (`dispatchMayHaveBegun: false`).
 * 2. Lost response, timeout (`ETIMEDOUT`), abort (`AbortError`), buffer overflow
 *    (`ERR_CHILD_PROCESS_STDIO_MAXBUFFER`), or unclassified transport exception
 *    after dispatch boundary -> `DISPATCH_OUTCOME_UNKNOWN`.
 * 3. Any non-zero exit code after crossing the dispatch boundary -> `DISPATCH_OUTCOME_UNKNOWN`
 *    regardless of stderr wording. Stderr substring matching alone never proves absence
 *    of mutation side effects (`CONFIRMED_EXECUTION_FAILURE` is retained in the union
 *    strictly for future contract compatibility and is never emitted without an
 *    independently verified structured non-dispatch proof contract).
 * 4. Malformed stdout on exit code 0 (e.g. `RUN_CONTAINER` not returning a 64-hex
 *    container ID, or `CREATE_VOLUME`/`STOP_CONTAINER`/`REMOVE_CONTAINER`/`REMOVE_VOLUME`
 *    not echoing the exact target identifier) -> `DISPATCH_OUTCOME_UNKNOWN`.
 * 5. `CREATE_VOLUME` and `RUN_CONTAINER` with exit code 0 and valid stdout return
 *    `OWNERSHIP_VERIFICATION_REQUIRED` until independent post-creation inspection
 *    (`postVerificationPassed === true`) confirms resource ownership.
 */
export function classifyMockMutationOutcome(
  commandSpec: DockerMutationCommandSpec,
  invocationState: MockMutationRawInvocationState
): ClassifiedMockMutationOutcome {
  verifyMutationCommandSpecIntegrity(commandSpec);

  if (invocationState.stage === "pre_dispatch_rejected") {
    return Object.freeze({
      category: "CONFIRMED_PRE_DISPATCH_FAILURE",
      operationType: commandSpec.operationType,
      dispatchMayHaveBegun: false,
      outcomeConfirmed: true,
      ownershipProven: false,
      diagnosticCode: invocationState.diagnosticCode || "PRE_DISPATCH_VALIDATION_FAILED",
      sanitizedReason:
        sanitizeErrorMessage(invocationState.reason) ||
        "Rejected prior to dispatch boundary entry",
    });
  }

  if (invocationState.stage === "post_dispatch_lost_response") {
    return Object.freeze({
      category: "DISPATCH_OUTCOME_UNKNOWN",
      operationType: commandSpec.operationType,
      dispatchMayHaveBegun: true,
      outcomeConfirmed: false,
      ownershipProven: false,
      diagnosticCode: "DOCKER_RESPONSE_LOST",
      sanitizedReason:
        sanitizeErrorMessage(invocationState.reason ?? "") ||
        "Subprocess response was lost after crossing dispatch boundary",
    });
  }

  if (invocationState.stage === "post_dispatch_transport_error") {
    const err = invocationState.error;
    let diagnosticCode = "DOCKER_SUBPROCESS_UNCERTAIN_ERROR";
    let rawReason = "Uncertain subprocess failure after crossing dispatch boundary";

    if (err instanceof Error) {
      rawReason = err.message;
      const code = Reflect.get(err, "code");
      if (err.name === "AbortError") {
        diagnosticCode = "DOCKER_ABORTED";
      } else if (code === "ETIMEDOUT") {
        diagnosticCode = "DOCKER_TIMEOUT";
      } else if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        diagnosticCode = "DOCKER_BUFFER_OVERFLOW";
      } else if (typeof code === "string" && code.length > 0) {
        diagnosticCode = `DOCKER_TRANSPORT_${code}`;
      }
    }

    return Object.freeze({
      category: "DISPATCH_OUTCOME_UNKNOWN",
      operationType: commandSpec.operationType,
      dispatchMayHaveBegun: true,
      outcomeConfirmed: false,
      ownershipProven: false,
      diagnosticCode,
      sanitizedReason:
        sanitizeErrorMessage(rawReason) ||
        "Uncertain subprocess failure after crossing dispatch boundary",
    });
  }

  // Stage: post_dispatch_completed
  const { subprocessResult, postVerificationPassed } = invocationState;
  if (
    !subprocessResult ||
    typeof subprocessResult.exitCode !== "number" ||
    !Number.isInteger(subprocessResult.exitCode)
  ) {
    return Object.freeze({
      category: "DISPATCH_OUTCOME_UNKNOWN",
      operationType: commandSpec.operationType,
      dispatchMayHaveBegun: true,
      outcomeConfirmed: false,
      ownershipProven: false,
      diagnosticCode: "DOCKER_EXIT_CODE_UNKNOWN",
      sanitizedReason: "Subprocess exited without a valid integer exit code",
    });
  }

  if (subprocessResult.exitCode !== 0) {
    const sanitized = sanitizeStderr(subprocessResult.stderr);

    return Object.freeze({
      category: "DISPATCH_OUTCOME_UNKNOWN",
      operationType: commandSpec.operationType,
      dispatchMayHaveBegun: true,
      outcomeConfirmed: false,
      ownershipProven: false,
      diagnosticCode: "DOCKER_MUTATION_OUTCOME_UNCERTAIN",
      sanitizedReason:
        sanitized ||
        `Non-zero exit code ${subprocessResult.exitCode} does not prove absence of side effects`,
    });
  }

  // Exit code === 0: Validate exact single-line stdout identity per operation
  const rawStdout = typeof subprocessResult.stdout === "string" ? subprocessResult.stdout : "";
  const trimmedStdout = rawStdout.trim();

  if (
    trimmedStdout.length === 0 ||
    trimmedStdout.includes("\n") ||
    trimmedStdout.includes("\r") ||
    SHELL_OR_CONTROL_CHAR_REGEX.test(trimmedStdout)
  ) {
    return Object.freeze({
      category: "DISPATCH_OUTCOME_UNKNOWN",
      operationType: commandSpec.operationType,
      dispatchMayHaveBegun: true,
      outcomeConfirmed: false,
      ownershipProven: false,
      diagnosticCode: "DOCKER_STDOUT_MALFORMED",
      sanitizedReason:
        "Docker CLI exited with code 0 but returned empty, multiline, or malformed stdout",
    });
  }

  switch (commandSpec.operationType) {
    case "CREATE_VOLUME": {
      if (trimmedStdout !== commandSpec.metadata.volumeName) {
        return Object.freeze({
          category: "DISPATCH_OUTCOME_UNKNOWN",
          operationType: "CREATE_VOLUME",
          dispatchMayHaveBegun: true,
          outcomeConfirmed: false,
          ownershipProven: false,
          diagnosticCode: "VOLUME_STDOUT_IDENTITY_MISMATCH",
          sanitizedReason:
            "Docker volume create exited 0 but returned unexpected volume identifier on stdout",
        });
      }

      if (postVerificationPassed === false) {
        return Object.freeze({
          category: "DISPATCH_OUTCOME_UNKNOWN",
          operationType: "CREATE_VOLUME",
          dispatchMayHaveBegun: true,
          outcomeConfirmed: false,
          ownershipProven: false,
          diagnosticCode: "VOLUME_OWNERSHIP_VERIFICATION_FAILED",
          sanitizedReason:
            "Post-creation volume inspection failed ownership or label verification",
        });
      }

      if (postVerificationPassed !== true) {
        return Object.freeze({
          category: "OWNERSHIP_VERIFICATION_REQUIRED",
          operationType: "CREATE_VOLUME",
          dispatchMayHaveBegun: true,
          outcomeConfirmed: false,
          ownershipProven: false,
          requiredVerification: "VOLUME_INSPECTION_OWNERSHIP_REQUIRED",
          candidateIdentifier: trimmedStdout,
        });
      }

      return Object.freeze({
        category: "CONFIRMED_SUCCESS_CANDIDATE",
        operationType: "CREATE_VOLUME",
        dispatchMayHaveBegun: true,
        outcomeConfirmed: true,
        ownershipProven: true,
        verifiedIdentifier: trimmedStdout,
      });
    }

    case "RUN_CONTAINER": {
      if (!/^[a-fA-F0-9]{64}$/.test(trimmedStdout)) {
        return Object.freeze({
          category: "DISPATCH_OUTCOME_UNKNOWN",
          operationType: "RUN_CONTAINER",
          dispatchMayHaveBegun: true,
          outcomeConfirmed: false,
          ownershipProven: false,
          diagnosticCode: "CONTAINER_ID_STDOUT_MALFORMED",
          sanitizedReason:
            "Docker run exited 0 but stdout did not contain a valid 64-character hex container ID",
        });
      }

      if (postVerificationPassed === false) {
        return Object.freeze({
          category: "DISPATCH_OUTCOME_UNKNOWN",
          operationType: "RUN_CONTAINER",
          dispatchMayHaveBegun: true,
          outcomeConfirmed: false,
          ownershipProven: false,
          diagnosticCode: "CONTAINER_OWNERSHIP_VERIFICATION_FAILED",
          sanitizedReason:
            "Post-launch container inspection failed ownership, digest, mount, or port verification",
        });
      }

      if (postVerificationPassed !== true) {
        return Object.freeze({
          category: "OWNERSHIP_VERIFICATION_REQUIRED",
          operationType: "RUN_CONTAINER",
          dispatchMayHaveBegun: true,
          outcomeConfirmed: false,
          ownershipProven: false,
          requiredVerification: "CONTAINER_INSPECTION_OWNERSHIP_REQUIRED",
          candidateIdentifier: trimmedStdout.toLowerCase(),
        });
      }

      return Object.freeze({
        category: "CONFIRMED_SUCCESS_CANDIDATE",
        operationType: "RUN_CONTAINER",
        dispatchMayHaveBegun: true,
        outcomeConfirmed: true,
        ownershipProven: true,
        verifiedIdentifier: trimmedStdout.toLowerCase(),
      });
    }

    case "STOP_CONTAINER": {
      if (trimmedStdout.toLowerCase() !== commandSpec.metadata.containerId.toLowerCase()) {
        return Object.freeze({
          category: "DISPATCH_OUTCOME_UNKNOWN",
          operationType: "STOP_CONTAINER",
          dispatchMayHaveBegun: true,
          outcomeConfirmed: false,
          ownershipProven: false,
          diagnosticCode: "CONTAINER_STOP_STDOUT_MISMATCH",
          sanitizedReason:
            "Docker stop exited 0 but echoed container ID did not match target 64-hex container ID",
        });
      }

      return Object.freeze({
        category: "CONFIRMED_SUCCESS_CANDIDATE",
        operationType: "STOP_CONTAINER",
        dispatchMayHaveBegun: true,
        outcomeConfirmed: true,
        ownershipProven: false,
        verifiedIdentifier: commandSpec.metadata.containerId,
        requiredFollowUpReconciliation: "CONTAINER_STOP_STATE_RECONCILIATION",
      });
    }

    case "REMOVE_CONTAINER": {
      if (trimmedStdout.toLowerCase() !== commandSpec.metadata.containerId.toLowerCase()) {
        return Object.freeze({
          category: "DISPATCH_OUTCOME_UNKNOWN",
          operationType: "REMOVE_CONTAINER",
          dispatchMayHaveBegun: true,
          outcomeConfirmed: false,
          ownershipProven: false,
          diagnosticCode: "CONTAINER_REMOVE_STDOUT_MISMATCH",
          sanitizedReason:
            "Docker rm exited 0 but echoed container ID did not match target 64-hex container ID",
        });
      }

      return Object.freeze({
        category: "CONFIRMED_SUCCESS_CANDIDATE",
        operationType: "REMOVE_CONTAINER",
        dispatchMayHaveBegun: true,
        outcomeConfirmed: true,
        ownershipProven: false,
        verifiedIdentifier: commandSpec.metadata.containerId,
        requiredFollowUpReconciliation: "CONTAINER_ABSENCE_RECONCILIATION",
      });
    }

    case "REMOVE_VOLUME": {
      if (trimmedStdout !== commandSpec.metadata.volumeName) {
        return Object.freeze({
          category: "DISPATCH_OUTCOME_UNKNOWN",
          operationType: "REMOVE_VOLUME",
          dispatchMayHaveBegun: true,
          outcomeConfirmed: false,
          ownershipProven: false,
          diagnosticCode: "VOLUME_REMOVE_STDOUT_MISMATCH",
          sanitizedReason:
            "Docker volume rm exited 0 but echoed volume name did not match target volume",
        });
      }

      return Object.freeze({
        category: "CONFIRMED_SUCCESS_CANDIDATE",
        operationType: "REMOVE_VOLUME",
        dispatchMayHaveBegun: true,
        outcomeConfirmed: true,
        ownershipProven: false,
        verifiedIdentifier: commandSpec.metadata.volumeName,
        requiredFollowUpReconciliation: "VOLUME_ABSENCE_RECONCILIATION",
      });
    }
  }
}
