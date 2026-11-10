/**
 * JURISPRUDENCE EVIDENCE TEST HARNESS & PURE DOCKER VALIDATION FOUNDATION
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P1A-R3
 *
 * Primary Architecture: Disposable Docker PostgreSQL 17 Container (P1A INACTIVE FOUNDATION).
 * Secondary Documented Fallback: Native Windows PostgreSQL 17 Binaries.
 *
 * TRUST BOUNDARY & NON-EXECUTABLE FOUNDATION SPECIFICATION:
 * - Pure Docker Validation: Pure, non-authorizing inspection validator. Returns typed
 *   validation results. Does NOT mint trusted capabilities, register objects in a WeakSet,
 *   authorize connections, or authorize teardown.
 * - Fictional Accreditation Removed: WeakSet membership proving object presence is eliminated.
 * - Hard-Closed Physical Connections: P1A has ZERO executable routes to postgres(...).
 *   Client construction boundary explicitly fails closed with EVIDENCE_PHYSICAL_CONTROLLER_REQUIRED.
 * - Immutable Future Session: Object.freeze contract retained for future P1B specification only.
 * - Strict Docker Identity: Exact 64-hex container ID, exact container name, strict run ID,
 *   exact fixed port mapping 127.0.0.1:5433 -> 5432/tcp, mandatory sha256 image ID,
 *   exact data volume, exact read-only secret bind, zero extra/duplicate mounts.
 * - Secret Isolation: POSTGRES_PASSWORD_FILE with exclusive creation flag 'wx'. Clarified
 *   that POSIX 0o600 mode does not guarantee Windows NTFS owner-only ACLs without Win32 ACLs.
 * - Teardown Planning Only: Neutral structural plan with executionAuthority: 'none'. Never
 *   claims execution or completion.
 * - Daemon Environment: Rejects DOCKER_HOST and DOCKER_CONTEXT. Documents that persistent
 *   default context remains unverified until P1B.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import {
  setJurisprudenceEvidenceClientFactoryForTesting,
  closeJurisprudenceEvidenceClientForTesting,
  type DatabaseClientBundle,
  type JurisprudenceEvidenceDatabaseClientFactory,
} from "@/database/client";
import type { JurisprudenceEvidenceDatabaseRuntimeConfig } from "@/database/config";

// Destination Invariants
export const EVIDENCE_TEST_ALLOWED_HOST = "127.0.0.1" as const;
export const EVIDENCE_TEST_ALLOWED_PORT = "5433" as const;
export const EVIDENCE_TEST_ALLOWED_PORT_NUM = 5433 as const;
export const EVIDENCE_TEST_ALLOWED_DATABASE = "buholex_evidence_disposable_test" as const;
export const EVIDENCE_TEST_RUNNER_USER = "jurisprudence_public_read_login" as const;
export const EVIDENCE_TEST_ADMIN_USER = "evidence_harness_admin" as const;
export const EVIDENCE_TEST_RUNTIME_ROLE = "jurisprudence_public_read_runtime" as const;

// Docker Primary Architecture Constants
export const EVIDENCE_TEST_DOCKER_IMAGE = "postgres:17" as const;
export const EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX = "buholex_evidence_disposable_" as const;
export const EVIDENCE_TEST_DOCKER_VOLUME_PREFIX = "buholex_evidence_disposable_vol_" as const;

// Nonsecret Docker Audit Labels (Strictly No Passwords, No Secret Nonces)
export const EVIDENCE_TEST_DOCKER_LABEL_RUN_ID = "buholex.evidence.harness.run_id" as const;
export const EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY = "buholex.evidence.harness.managed_by" as const;
export const EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT = "buholex.evidence.harness.target_port" as const;
export const EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB = "buholex.evidence.harness.target_database" as const;
export const EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT = "buholex.evidence.harness.created_at" as const;
export const EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION = "buholex.evidence.harness.harness_version" as const;

// Secondary Fallback Constants (Documented Only)
export const DEFAULT_WINDOWS_POSTGRES_17_BIN_DIR = "C:\\Program Files\\PostgreSQL\\17\\bin" as const;

export class JurisprudenceEvidenceTestHarnessError extends Error {
  readonly diagnosticCode?: string | undefined;

  constructor(message: string, diagnosticCode?: string) {
    const formattedMessage = diagnosticCode ? `[${diagnosticCode}] ${message}` : message;
    super(formattedMessage);
    this.name = "JurisprudenceEvidenceTestHarnessError";
    this.diagnosticCode = diagnosticCode;
  }
}

/**
 * Validates that a run ID conforms to a strict, safe format (8-64 alphanumeric, hyphen, underscore).
 * Rejects path traversal, spaces, and shell metacharacters.
 */
export function validateRunId(runId: string): string {
  if (typeof runId !== "string" || !/^[a-z0-9][a-z0-9_-]{7,63}$/i.test(runId)) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Invalid runId '${runId}': must be 8-64 alphanumeric characters (hyphens and underscores allowed)`,
      "INVALID_RUN_ID"
    );
  }
  return runId;
}

/**
 * Sanitizes and redacts a database URL so error messages NEVER leak credentials,
 * passwords, or query tokens.
 */
export function redactDatabaseUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const user = parsed.username ? parsed.username : "anonymous";
    const port = parsed.port ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${user}:***@${parsed.hostname}${port}${parsed.pathname}`;
  } catch {
    return "[unparsable connection url]";
  }
}

/**
 * Strict fail-closed destination validator.
 *
 * Verifies that the connection URL points exclusively to the dedicated
 * disposable test database on 127.0.0.1:5433/buholex_evidence_disposable_test.
 */
export function validateEvidenceTestDatabaseDestination(
  rawUrl: string,
  expectedRole?: string
): URL {
  if (!rawUrl || typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new JurisprudenceEvidenceTestHarnessError(
      "Test database destination URL must be a non-empty string",
      "URL_EMPTY"
    );
  }

  // Reject query parameters, hash fragments, and encoded query delimiters
  if (rawUrl.includes("?") || rawUrl.includes("#")) {
    throw new JurisprudenceEvidenceTestHarnessError(
      "Database URL must not contain query parameters or hash fragments",
      "URL_QUERY_PARAM_REJECTED"
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new JurisprudenceEvidenceTestHarnessError(
      "Invalid database destination URL format",
      "URL_UNPARSABLE"
    );
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Protocol '${parsed.protocol}' is forbidden. Strictly required: 'postgres:' or 'postgresql:'`,
      "PROTOCOL_FORBIDDEN"
    );
  }

  if (parsed.search || parsed.searchParams.size > 0 || parsed.hash) {
    throw new JurisprudenceEvidenceTestHarnessError(
      "Database URL search parameters or hash fragments detected. Connection parameter substitution rejected.",
      "URL_SEARCH_REJECTED"
    );
  }

  // Reject URL-encoded characters in pathname
  if (parsed.pathname.includes("%")) {
    throw new JurisprudenceEvidenceTestHarnessError(
      "Database URL contains encoded delimiters in pathname. Aborting.",
      "URL_PATH_ENCODED"
    );
  }

  // Strict host validation: 127.0.0.1 ONLY (reject localhost, 0.0.0.0, foreign IPs, cloud URLs)
  if (parsed.hostname === "localhost") {
    throw new JurisprudenceEvidenceTestHarnessError(
      "Destination host 'localhost' is rejected. Use exact IPv4 loopback '127.0.0.1' to prevent unintended external resolution.",
      "HOST_LOCALHOST_FORBIDDEN"
    );
  }

  if (parsed.hostname !== EVIDENCE_TEST_ALLOWED_HOST) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Non-loopback or forbidden destination host '${parsed.hostname}'. Disposable test harness strictly requires ${EVIDENCE_TEST_ALLOWED_HOST}.`,
      "HOST_FORBIDDEN"
    );
  }

  // Strict port validation: 5433 ONLY
  const portString = parsed.port ? parsed.port : "5432";
  if (portString !== EVIDENCE_TEST_ALLOWED_PORT) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Port '${portString}' is rejected. Disposable test cluster requires dedicated test port ${EVIDENCE_TEST_ALLOWED_PORT}.`,
      "PORT_FORBIDDEN"
    );
  }

  // Strict database name: buholex_evidence_disposable_test ONLY
  const dbName = parsed.pathname.replace(/^\//, "");
  if (dbName !== EVIDENCE_TEST_ALLOWED_DATABASE) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Database '${dbName}' is rejected. Strictly required: '${EVIDENCE_TEST_ALLOWED_DATABASE}'.`,
      "DATABASE_NAME_FORBIDDEN"
    );
  }

  // Role validation if specified
  if (expectedRole !== undefined && parsed.username !== expectedRole) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Unexpected database user '${parsed.username}'. Expected role: '${expectedRole}'.`,
      "USERNAME_FORBIDDEN"
    );
  }

  return parsed;
}

/**
 * Checks whether a specific TCP port is available on the specified host.
 */
export async function isPortAvailable(
  port: number,
  host: string = EVIDENCE_TEST_ALLOWED_HOST
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.unref();

    server.once("error", () => {
      resolve(false);
    });

    server.once("listening", () => {
      server.close(() => {
        resolve(true);
      });
    });

    server.listen(port, host);
  });
}

/**
 * Asserts that the dedicated test port 5433 on 127.0.0.1 is unoccupied.
 * Fails closed if occupied.
 */
export async function assertTestPortAvailable(
  port: number = EVIDENCE_TEST_ALLOWED_PORT_NUM,
  host: string = EVIDENCE_TEST_ALLOWED_HOST
): Promise<void> {
  const available = await isPortAvailable(port, host);
  if (!available) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Dedicated test port ${port} on ${host} is already occupied or unavailable. Aborting startup.`,
      "PORT_OCCUPIED"
    );
  }
}

export interface EvidenceHarnessCredentials {
  readonly adminUser: string;
  readonly adminPassword: string;
  readonly readUser: string;
  readonly readPassword: string;
  readonly runnerUrl: string;
  readonly adminUrl: string;
}

/**
 * Generates cryptographic, test-only credentials for the disposable cluster.
 * Passwords reside strictly in host memory and protected temporary files.
 */
export function generateTestCredentials(): EvidenceHarnessCredentials {
  const adminPassword = crypto.randomBytes(24).toString("hex");
  const readPassword = crypto.randomBytes(24).toString("hex");

  const runnerUrl = `postgres://${EVIDENCE_TEST_RUNNER_USER}:${readPassword}@${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;
  const adminUrl = `postgres://${EVIDENCE_TEST_ADMIN_USER}:${adminPassword}@${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;

  return {
    adminUser: EVIDENCE_TEST_ADMIN_USER,
    adminPassword,
    readUser: EVIDENCE_TEST_RUNNER_USER,
    readPassword,
    runnerUrl,
    adminUrl,
  };
}

// =========================================================================
// SECTION V: HARDENED SECRET FILE SAFETY (EXCLUSIVE CREATION & TRAVERSAL DEFENSE)
// =========================================================================

/**
 * Hardened secret file creation for POSTGRES_PASSWORD_FILE.
 *
 * SAFETY INVARIANTS:
 * 1. Base directory must be absolute and canonical (no symlinks or reparse points).
 * 2. Filename must be a single safe base filename (no slashes, no '..', not absolute).
 * 3. File must not already exist (fails closed, never overwrites).
 * 4. Created exclusively with mode 0o600 using exclusive creation flag 'wx'.
 *
 * PLATFORM LIMITATION DISCLOSURE:
 * Node.js mode 0o600 on Windows sets read-only attributes on NTFS files but does NOT
 * guarantee POSIX-style discretionary access control (owner-only ACL confidentiality).
 * In Windows environments, true single-user confidentiality requires explicit Win32
 * security descriptors (SDDL / icacls), which remains a mandatory P1B live controller
 * prerequisite. For P1A, this helper provides memory-to-disk staging without claiming
 * verified OS-level ACL enforcement.
 */
export function createTemporarySecretFile(
  baseDir: string,
  secretContent: string,
  fileName: string = "pg_admin_password.txt"
): string {
  if (!path.isAbsolute(baseDir)) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Base directory for secret file must be an absolute path: '${baseDir}'`,
      "SECRET_FILE_PATH_NOT_ABSOLUTE"
    );
  }

  // Reject path traversal, directory separators, and absolute filenames
  if (
    fileName.includes("/") ||
    fileName.includes("\\") ||
    fileName.includes("..") ||
    path.isAbsolute(fileName)
  ) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Unsafe secret filename '${fileName}': directory components and path traversal are rejected`,
      "SECRET_FILENAME_UNSAFE"
    );
  }

  if (!fs.existsSync(baseDir)) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Base directory for secret file does not exist: '${baseDir}'`,
      "SECRET_DIR_NOT_FOUND"
    );
  }

  const lstat = fs.lstatSync(baseDir);
  if (!lstat.isDirectory()) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Base path for secret file is not a directory: '${baseDir}'`,
      "SECRET_DIR_INVALID"
    );
  }

  if (lstat.isSymbolicLink()) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Base directory for secret file is a symbolic link or reparse point: '${baseDir}'. Refusing to create secret in non-canonical location.`,
      "SECRET_DIR_SYMLINK_REJECTED"
    );
  }

  const realBaseDir = fs.realpathSync(baseDir);
  const targetSecretPath = path.join(realBaseDir, fileName);

  if (fs.existsSync(targetSecretPath)) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Secret file already exists at '${targetSecretPath}'. Refusing to overwrite.`,
      "SECRET_FILE_ALREADY_EXISTS"
    );
  }

  // Use exclusive creation flag "wx" (O_CREAT | O_EXCL | O_WRONLY) with mode 0o600
  try {
    fs.writeFileSync(targetSecretPath, secretContent, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
  } catch (err) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `Failed to create secret file with exclusive permissions: ${err instanceof Error ? err.message : String(err)}`,
      "SECRET_FILE_CREATION_FAILED"
    );
  }

  const createdStat = fs.statSync(targetSecretPath);
  if (!createdStat.isFile()) {
    throw new JurisprudenceEvidenceTestHarnessError(
      "Created secret path is not a regular file",
      "SECRET_FILE_NOT_REGULAR"
    );
  }

  return targetSecretPath;
}

// =========================================================================
// SECTION VI: CHILD-PROCESS ENVIRONMENT ISOLATION (FAIL-CLOSED ALLOWLIST)
// =========================================================================

export const ALLOWED_CHILD_ENV_OVERRIDES = new Set([
  "PGDATA",
  "PGHOST",
  "PGPORT",
  "PGDATABASE",
  "PGUSER",
]);

/**
 * Sanitizes child process environment using an explicit fail-closed allowlist.
 * Rejects DOCKER_HOST/DOCKER_CONTEXT (prevents remote daemon redirection),
 * rejects arbitrary DATABASE_*, inherited staging/production credentials,
 * and unexpected connection overrides.
 *
 * DOCKER DAEMON NOTE:
 * Rejecting DOCKER_HOST and DOCKER_CONTEXT prevents environment redirection,
 * but the persistent default Docker context on the host remains unverified
 * until P1B live controller inspection.
 */
export function sanitizeChildProcessEnvironment(
  overrides?: Readonly<Record<string, string | undefined>>
): NodeJS.ProcessEnv {
  const cleanEnv: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    DOTENV_CONFIG_PATH: "",
  };

  const safeSystemKeys = [
    "SystemRoot",
    "WINDIR",
    "PATH",
    "TEMP",
    "TMP",
    "COMSPEC",
    "PATHEXT",
    "HOMEDRIVE",
    "HOMEPATH",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
  ];

  for (const key of safeSystemKeys) {
    if (process.env[key] !== undefined) {
      cleanEnv[key] = process.env[key];
    }
  }

  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) {
        continue;
      }

      if (key.startsWith("DATABASE_")) {
        throw new JurisprudenceEvidenceTestHarnessError(
          `Environment contamination rejected: arbitrary '${key}' variable is forbidden in child processes`,
          "ENV_CONTAMINATION_DATABASE"
        );
      }

      if (key === "DOCKER_HOST" || key === "DOCKER_CONTEXT") {
        throw new JurisprudenceEvidenceTestHarnessError(
          `Remote Docker redirection rejected: '${key}' override is forbidden to prevent targeting non-local daemons`,
          "ENV_REDIRECTION_DOCKER"
        );
      }

      if (!ALLOWED_CHILD_ENV_OVERRIDES.has(key)) {
        throw new JurisprudenceEvidenceTestHarnessError(
          `Environment contamination rejected: child-process override '${key}' is not in the approved allowlist`,
          "ENV_CONTAMINATION_UNAPPROVED"
        );
      }

      // Strict value validation for connection overrides
      if (key === "PGHOST" && value !== EVIDENCE_TEST_ALLOWED_HOST) {
        throw new JurisprudenceEvidenceTestHarnessError(
          `Invalid PGHOST override: must be strictly ${EVIDENCE_TEST_ALLOWED_HOST}`,
          "ENV_INVALID_PGHOST"
        );
      }
      if (key === "PGPORT" && value !== EVIDENCE_TEST_ALLOWED_PORT) {
        throw new JurisprudenceEvidenceTestHarnessError(
          `Invalid PGPORT override: must be strictly ${EVIDENCE_TEST_ALLOWED_PORT}`,
          "ENV_INVALID_PGPORT"
        );
      }
      if (key === "PGDATABASE" && value !== EVIDENCE_TEST_ALLOWED_DATABASE) {
        throw new JurisprudenceEvidenceTestHarnessError(
          `Invalid PGDATABASE override: must be strictly ${EVIDENCE_TEST_ALLOWED_DATABASE}`,
          "ENV_INVALID_PGDATABASE"
        );
      }

      cleanEnv[key] = value;
    }
  }

  return cleanEnv;
}

export interface ChildProcessExecutionPlan {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly description: string;
}

// =========================================================================
// SECTION II & III: DOCKER DISPOSABLE HARNESS RUN PLANNING
// =========================================================================

export interface DockerRunPlanOptions {
  readonly runId: string;
  readonly passwordFilePath: string;
  readonly createdAt?: string;
}

/**
 * Constructs the execution plan for launching a dedicated disposable Docker
 * container using POSTGRES_PASSWORD_FILE and official postgres:17.
 *
 * SECRET ISOLATION GUARANTEES:
 * 1. ZERO database passwords in CLI arguments (POSTGRES_PASSWORD is NOT passed).
 * 2. ZERO secrets in Docker labels (labels store strictly nonsecret audit metadata).
 * 3. Binds strictly to 127.0.0.1:5433 (no 0.0.0.0 or external network interfaces).
 * 4. Dedicated ephemeral volume for complete resource cleanup.
 */
export function planDockerRun(options: DockerRunPlanOptions): ChildProcessExecutionPlan {
  const runId = validateRunId(options.runId);
  const containerName = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${runId}`;
  const volumeName = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`;
  const port = EVIDENCE_TEST_ALLOWED_PORT_NUM;
  const createdAt = options.createdAt ?? new Date().toISOString();

  // Normalize path for Docker volume mounting: e.g. C:\... -> C:/...
  const normalizedSecretPath = options.passwordFilePath.replace(/\\/g, "/");

  return {
    command: "docker",
    args: [
      "run",
      "-d",
      "--name",
      containerName,
      // Strictly nonsecret audit labels (no credentials, no secret nonces)
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_RUN_ID}=${runId}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY}=buholex-test-harness`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT}=${port}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB}=${EVIDENCE_TEST_ALLOWED_DATABASE}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT}=${createdAt}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION}=E3-I2-P1A-R3`,
      // Strict IPv4 loopback binding only
      "-p",
      `127.0.0.1:${port}:5432`,
      // Dedicated ephemeral volume
      "-v",
      `${volumeName}:/var/lib/postgresql/data`,
      // Secure secret file mount (read-only)
      "-v",
      `${normalizedSecretPath}:/run/secrets/pg_admin_password:ro`,
      "-e",
      `POSTGRES_DB=${EVIDENCE_TEST_ALLOWED_DATABASE}`,
      "-e",
      `POSTGRES_USER=${EVIDENCE_TEST_ADMIN_USER}`,
      "-e",
      "POSTGRES_PASSWORD_FILE=/run/secrets/pg_admin_password",
      "-e",
      "POSTGRES_INITDB_ARGS=--auth=scram-sha-256 --auth-host=scram-sha-256 --auth-local=scram-sha-256",
      EVIDENCE_TEST_DOCKER_IMAGE,
      "-c",
      "password_encryption=scram-sha-256",
      "-c",
      "fsync=off",
      "-c",
      "synchronous_commit=off",
    ],
    env: sanitizeChildProcessEnvironment(),
    cwd: process.cwd(),
    description: `Disposable PostgreSQL 17 Docker container run (${containerName}) with POSTGRES_PASSWORD_FILE`,
  };
}

// =========================================================================
// SECTION V: STRICT PURE DOCKER INSPECTION VALIDATION (NON-AUTHORIZING)
// =========================================================================

export interface DockerContainerInspection {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly imageId: string;
  readonly running: boolean;
  readonly labels: Readonly<Record<string, string>>;
  readonly portBindings: readonly {
    readonly hostIp: string;
    readonly hostPort: string;
    readonly containerPort: string;
  }[];
  readonly mounts: readonly {
    readonly type: string;
    readonly name?: string | undefined;
    readonly source?: string | undefined;
    readonly destination: string;
    readonly rw?: boolean | undefined;
  }[];
}

export interface DockerInspectionValidationOptions {
  readonly expectedRunId: string;
  readonly expectedContainerId: string;
  readonly expectedImageId: string; // Mandatory sha256:64hex
  readonly expectedSecretSourcePath: string;
  readonly validationMode: "connection" | "teardown";
}

export interface DockerInspectionValidationSuccess {
  readonly valid: true;
  readonly validationMode: "connection" | "teardown";
  readonly runId: string;
  readonly containerId: string;
  readonly containerName: string;
  readonly volumeName: string;
  readonly imageId: string;
  readonly hostIp: typeof EVIDENCE_TEST_ALLOWED_HOST;
  readonly hostPort: typeof EVIDENCE_TEST_ALLOWED_PORT_NUM;
  readonly containerPort: 5432;
  readonly targetDatabase: typeof EVIDENCE_TEST_ALLOWED_DATABASE;
  readonly secretMountSource: string;
}

export interface DockerInspectionValidationFailure {
  readonly valid: false;
  readonly reason: string;
  readonly diagnosticCode: string;
}

export type DockerInspectionValidationResult =
  | DockerInspectionValidationSuccess
  | DockerInspectionValidationFailure;

/**
 * Pure, non-authorizing Docker container inspection validator.
 *
 * STRICT REQUISITES:
 * 1. Exact image tag: 'postgres:17'.
 * 2. Exact full image ID: 'sha256:' followed by 64 hex characters (mandatory).
 * 3. Exact full 64-hex container ID.
 * 4. Exact container name: 'buholex_evidence_disposable_<runId>'.
 * 5. Strict run ID validation.
 * 6. Exact fixed port mapping: 127.0.0.1:5433 -> 5432/tcp.
 * 7. Exactly one data volume mount: type='volume', name='buholex_evidence_disposable_vol_<runId>', dest='/var/lib/postgresql/data'.
 * 8. Exactly one expected secret bind: type='bind', dest='/run/secrets/pg_admin_password', rw===false, source matches expectedSecretSourcePath.
 * 9. No additional or duplicate mounts (mounts.length === 2).
 * 10. No unexpected port bindings (portBindings.length === 1).
 * 11. Validation modes:
 *     - 'connection': container must be running (running === true).
 *     - 'teardown': container may be stopped; NEVER confers connection authority.
 *
 * NON-AUTHORIZING NATURE:
 * This validator inspects plain data structures and returns a typed validation result.
 * It does NOT verify that the data came from Docker, does NOT mint executable sessions,
 * does NOT register tokens, and does NOT authorize database connections or destructive operations.
 */
export function validateDockerContainerInspection(
  inspection: DockerContainerInspection,
  options: DockerInspectionValidationOptions
): DockerInspectionValidationResult {
  // 1. Validate runId
  let runId: string;
  try {
    runId = validateRunId(options.expectedRunId);
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : "Invalid runId",
      diagnosticCode: "INVALID_RUN_ID",
    };
  }

  // 2. Validate mandatory expected image ID format
  if (
    typeof options.expectedImageId !== "string" ||
    !/^sha256:[a-fA-F0-9]{64}$/.test(options.expectedImageId)
  ) {
    return {
      valid: false,
      reason: `Mandatory expectedImageId '${options.expectedImageId}' must be 'sha256:' followed by 64 hex characters`,
      diagnosticCode: "IMAGE_ID_INVALID",
    };
  }

  // 3. Verify container ID format and exact match
  if (!inspection.id || !/^[a-fA-F0-9]{64}$/.test(inspection.id)) {
    return {
      valid: false,
      reason: `Container ID '${inspection.id ?? "none"}' must be a full 64-character hexadecimal hash`,
      diagnosticCode: "CONTAINER_ID_FORMAT_INVALID",
    };
  }

  if (inspection.id.toLowerCase() !== options.expectedContainerId.toLowerCase()) {
    return {
      valid: false,
      reason: `Container ID mismatch: expected '${options.expectedContainerId}', got '${inspection.id}'`,
      diagnosticCode: "CONTAINER_ID_MISMATCH",
    };
  }

  // 4. Verify exact container name
  const expectedContainerName = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${runId}`;
  const cleanName = inspection.name ? inspection.name.replace(/^\//, "") : "";
  if (cleanName !== expectedContainerName) {
    return {
      valid: false,
      reason: `Container name mismatch: expected '${expectedContainerName}', got '${cleanName}'`,
      diagnosticCode: "CONTAINER_NAME_MISMATCH",
    };
  }

  // 5. Verify validation mode and running state
  if (options.validationMode === "connection") {
    if (!inspection.running) {
      return {
        valid: false,
        reason: "Container is not running. Connection validation requires active running state.",
        diagnosticCode: "CONTAINER_NOT_RUNNING",
      };
    }
  } else if (options.validationMode !== "teardown") {
    return {
      valid: false,
      reason: `Invalid validationMode '${String(options.validationMode)}': must be 'connection' or 'teardown'`,
      diagnosticCode: "VALIDATION_MODE_INVALID",
    };
  }

  // 6. Verify image tag and immutable image ID
  if (inspection.image !== EVIDENCE_TEST_DOCKER_IMAGE) {
    return {
      valid: false,
      reason: `Unauthorized image tag '${inspection.image}'. Strictly required: '${EVIDENCE_TEST_DOCKER_IMAGE}'`,
      diagnosticCode: "IMAGE_TAG_UNAUTHORIZED",
    };
  }

  if (
    !inspection.imageId ||
    !/^sha256:[a-fA-F0-9]{64}$/.test(inspection.imageId)
  ) {
    return {
      valid: false,
      reason: `Invalid imageId '${inspection.imageId ?? "none"}': must be 'sha256:' followed by 64 hex characters`,
      diagnosticCode: "IMAGE_ID_INVALID",
    };
  }

  if (inspection.imageId.toLowerCase() !== options.expectedImageId.toLowerCase()) {
    return {
      valid: false,
      reason: `Image ID mismatch: expected '${options.expectedImageId}', got '${inspection.imageId}'`,
      diagnosticCode: "IMAGE_ID_MISMATCH",
    };
  }

  // 7. Verify nonsecret ownership labels
  if (!inspection.labels || typeof inspection.labels !== "object") {
    return {
      valid: false,
      reason: "Missing container labels",
      diagnosticCode: "LABELS_MISSING",
    };
  }

  const runIdLabel = inspection.labels[EVIDENCE_TEST_DOCKER_LABEL_RUN_ID];
  const managedByLabel = inspection.labels[EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY];
  const targetDbLabel = inspection.labels[EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB];

  if (runIdLabel !== runId) {
    return {
      valid: false,
      reason: `Container run_id label mismatch: expected '${runId}', got '${runIdLabel ?? "none"}'`,
      diagnosticCode: "LABEL_RUN_ID_MISMATCH",
    };
  }

  if (managedByLabel !== "buholex-test-harness") {
    return {
      valid: false,
      reason: `Container managed_by label mismatch: expected 'buholex-test-harness', got '${managedByLabel ?? "none"}'`,
      diagnosticCode: "LABEL_MANAGED_BY_MISMATCH",
    };
  }

  if (targetDbLabel !== EVIDENCE_TEST_ALLOWED_DATABASE) {
    return {
      valid: false,
      reason: `Container target_database label mismatch: expected '${EVIDENCE_TEST_ALLOWED_DATABASE}', got '${targetDbLabel ?? "none"}'`,
      diagnosticCode: "LABEL_TARGET_DB_MISMATCH",
    };
  }

  // 8. Verify port bindings: exactly 1 binding, fixed 127.0.0.1:5433 -> 5432/tcp
  if (!Array.isArray(inspection.portBindings) || inspection.portBindings.length !== 1) {
    return {
      valid: false,
      reason: `Unexpected port bindings count: expected exactly 1 binding, found ${inspection.portBindings?.length ?? 0}`,
      diagnosticCode: "PORT_BINDINGS_COUNT_INVALID",
    };
  }

  const primaryBinding = inspection.portBindings[0];
  if (
    !primaryBinding ||
    primaryBinding.hostIp !== EVIDENCE_TEST_ALLOWED_HOST ||
    primaryBinding.hostPort !== EVIDENCE_TEST_ALLOWED_PORT ||
    (primaryBinding.containerPort !== "5432/tcp" && primaryBinding.containerPort !== "5432")
  ) {
    return {
      valid: false,
      reason: `Port binding mismatch: expected ${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}->5432/tcp, got ${primaryBinding?.hostIp ?? "null"}:${primaryBinding?.hostPort ?? "null"}->${primaryBinding?.containerPort ?? "null"}`,
      diagnosticCode: "PORT_BINDING_MISMATCH",
    };
  }

  // 9. Verify mounts: exactly 2 mounts (data volume + secret bind)
  if (!Array.isArray(inspection.mounts) || inspection.mounts.length !== 2) {
    return {
      valid: false,
      reason: `Mounts count mismatch: expected exactly 2 mounts (1 data volume + 1 secret bind), found ${inspection.mounts?.length ?? 0}. Additional or missing mounts rejected.`,
      diagnosticCode: "MOUNTS_COUNT_INVALID",
    };
  }

  const expectedVolumeName = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`;
  const normalizedExpectedSecret = options.expectedSecretSourcePath.replace(/\\/g, "/");

  let dataVolumeFound = false;
  let secretBindFound = false;

  for (const mount of inspection.mounts) {
    if (mount.destination === "/var/lib/postgresql/data") {
      if (dataVolumeFound) {
        return {
          valid: false,
          reason: "Duplicate data volume mount detected",
          diagnosticCode: "DUPLICATE_DATA_MOUNT",
        };
      }
      if (mount.type !== "volume") {
        return {
          valid: false,
          reason: `Data mount type mismatch: expected 'volume', got '${mount.type}'`,
          diagnosticCode: "DATA_MOUNT_TYPE_INVALID",
        };
      }
      if (mount.name !== expectedVolumeName) {
        return {
          valid: false,
          reason: `Volume identity mismatch: expected '${expectedVolumeName}', got '${mount.name ?? "unnamed"}'`,
          diagnosticCode: "VOLUME_IDENTITY_MISMATCH",
        };
      }
      dataVolumeFound = true;
    } else if (mount.destination === "/run/secrets/pg_admin_password") {
      if (secretBindFound) {
        return {
          valid: false,
          reason: "Duplicate secret bind mount detected",
          diagnosticCode: "DUPLICATE_SECRET_MOUNT",
        };
      }
      if (mount.type !== "bind") {
        return {
          valid: false,
          reason: `Secret mount type mismatch: expected 'bind', got '${mount.type}'`,
          diagnosticCode: "SECRET_MOUNT_TYPE_INVALID",
        };
      }
      // rw must be explicitly false (reject undefined, null, true)
      if (mount.rw !== false) {
        return {
          valid: false,
          reason: `Secret file mount rw property must be explicitly false, got '${String(mount.rw)}'`,
          diagnosticCode: "SECRET_MOUNT_NOT_READONLY",
        };
      }
      const normalizedSource = mount.source ? mount.source.replace(/\\/g, "/") : "";
      if (normalizedSource !== normalizedExpectedSecret) {
        return {
          valid: false,
          reason: `Secret mount source mismatch: expected '${normalizedExpectedSecret}', got '${normalizedSource}'`,
          diagnosticCode: "SECRET_MOUNT_SOURCE_MISMATCH",
        };
      }
      secretBindFound = true;
    } else {
      return {
        valid: false,
        reason: `Unexpected mount detected at destination '${mount.destination}'. Compromised filesystem boundary rejected.`,
        diagnosticCode: "UNEXPECTED_MOUNT_REJECTED",
      };
    }
  }

  if (!dataVolumeFound) {
    return {
      valid: false,
      reason: "Dedicated data volume mount at '/var/lib/postgresql/data' was not found",
      diagnosticCode: "DATA_VOLUME_NOT_FOUND",
    };
  }

  if (!secretBindFound) {
    return {
      valid: false,
      reason: "Secret file mount at '/run/secrets/pg_admin_password' was not found",
      diagnosticCode: "SECRET_MOUNT_NOT_FOUND",
    };
  }

  return {
    valid: true,
    validationMode: options.validationMode,
    runId,
    containerId: inspection.id,
    containerName: expectedContainerName,
    volumeName: expectedVolumeName,
    imageId: inspection.imageId,
    hostIp: EVIDENCE_TEST_ALLOWED_HOST,
    hostPort: EVIDENCE_TEST_ALLOWED_PORT_NUM,
    containerPort: 5432,
    targetDatabase: EVIDENCE_TEST_ALLOWED_DATABASE,
    secretMountSource: normalizedExpectedSecret,
  };
}

/**
 * Asserts that Docker container inspection passes pure validation.
 * Throws JurisprudenceEvidenceTestHarnessError on failure.
 */
export function assertValidDockerContainerInspection(
  inspection: DockerContainerInspection,
  options: DockerInspectionValidationOptions
): DockerInspectionValidationSuccess {
  const result = validateDockerContainerInspection(inspection, options);
  if (!result.valid) {
    throw new JurisprudenceEvidenceTestHarnessError(
      result.reason,
      result.diagnosticCode
    );
  }
  return result;
}

// =========================================================================
// SECTION IV: IMMUTABLE FUTURE SESSION CONTRACT (P1B SPECIFICATION ONLY)
// =========================================================================

export interface FutureAccreditedDockerSession {
  readonly runId: string;
  readonly containerId: string;
  readonly containerName: string;
  readonly volumeName: string;
  readonly imageId: string;
  readonly targetHost: typeof EVIDENCE_TEST_ALLOWED_HOST;
  readonly targetPort: typeof EVIDENCE_TEST_ALLOWED_PORT_NUM;
  readonly targetDatabase: typeof EVIDENCE_TEST_ALLOWED_DATABASE;
  readonly accreditedAt: string;
}

/**
 * Creates an immutable record for future P1B session specification.
 * In P1A, this is a data structure contract only and confers zero execution authority.
 */
export function freezeFutureSessionRecord(
  session: FutureAccreditedDockerSession
): Readonly<FutureAccreditedDockerSession> {
  return Object.freeze({ ...session });
}

// =========================================================================
// SECTION VI: TEARDOWN PLANNING ONLY (NON-EXECUTABLE STRUCTURAL PLAN)
// =========================================================================

export interface DockerTeardownStructuralPlan {
  readonly kind: "plan_only";
  readonly executionAuthority: "none";
  readonly containerName: string;
  readonly volumeName: string;
  readonly plannedCommands: readonly ChildProcessExecutionPlan[];
  readonly notes: readonly string[];
}

/**
 * Generates a neutral, non-executable structural teardown plan for a given run ID.
 *
 * SAFETY INVARIANTS:
 * 1. Returns executionAuthority: 'none'. Confers ZERO authority to stop or remove resources.
 * 2. Never claims teardown completed or succeeded (kind: 'plan_only').
 * 3. Actual stop and removal commands must be planned and executed solely by the
 *    future P1B controller following live resource reinspection.
 */
export function planDockerTeardown(
  runId: string,
  containerId?: string
): DockerTeardownStructuralPlan {
  const validatedRunId = validateRunId(runId);
  const containerName = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${validatedRunId}`;
  const volumeName = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${validatedRunId}`;
  const targetId = containerId ? containerId : containerName;

  return {
    kind: "plan_only",
    executionAuthority: "none",
    containerName,
    volumeName,
    plannedCommands: [
      {
        command: "docker",
        args: ["stop", "-t", "10", targetId],
        env: sanitizeChildProcessEnvironment(),
        cwd: process.cwd(),
        description: `Graceful container stop (${targetId})`,
      },
      {
        command: "docker",
        args: ["rm", "-v", targetId],
        env: sanitizeChildProcessEnvironment(),
        cwd: process.cwd(),
        description: `Remove stopped container (${targetId})`,
      },
      {
        command: "docker",
        args: ["volume", "rm", volumeName],
        env: sanitizeChildProcessEnvironment(),
        cwd: process.cwd(),
        description: `Remove dedicated test volume (${volumeName})`,
      },
    ],
    notes: [
      "This is a non-executable structural plan only (executionAuthority: 'none').",
      "Actual teardown execution requires live P1B controller reinspection immediately prior to invocation.",
    ],
  };
}

// =========================================================================
// SECTION III: HARD-CLOSED PHYSICAL CLIENT FACTORY (FAIL-CLOSED IN P1A)
// =========================================================================

/**
 * Creates the test client factory seam.
 *
 * HARD-CLOSED BOUNDARY (P1A):
 * P1A contains NO executable route that reaches postgres(...) for physical connections.
 * This factory validates destination format, but client construction is strictly disabled
 * and throws EVIDENCE_PHYSICAL_CONTROLLER_REQUIRED.
 * Production ssl: 'require' in database/client.ts is untouched.
 */
export function createDisposableEvidenceDatabaseClientFactory(
  expectedDestinationUrl: string
): JurisprudenceEvidenceDatabaseClientFactory {
  // Validate destination format before registration
  validateEvidenceTestDatabaseDestination(expectedDestinationUrl);

  return (config: JurisprudenceEvidenceDatabaseRuntimeConfig): DatabaseClientBundle => {
    // Validate target URL format
    validateEvidenceTestDatabaseDestination(config.url);

    // Hard-close physical client construction in P1A
    throw new JurisprudenceEvidenceTestHarnessError(
      "Physical PostgreSQL client construction is strictly disabled in P1A. A genuine P1B controller is required to establish physical connections.",
      "EVIDENCE_PHYSICAL_CONTROLLER_REQUIRED"
    );
  };
}

/**
 * Installs the test client factory seam for testing.
 * Even if registered, actual client construction fails closed with EVIDENCE_PHYSICAL_CONTROLLER_REQUIRED.
 */
export function applyDisposableEvidenceClientFactory(
  targetUrl: string
): () => Promise<void> {
  validateEvidenceTestDatabaseDestination(targetUrl, EVIDENCE_TEST_RUNNER_USER);

  const factory = createDisposableEvidenceDatabaseClientFactory(targetUrl);
  setJurisprudenceEvidenceClientFactoryForTesting(factory);

  return async () => {
    setJurisprudenceEvidenceClientFactoryForTesting(undefined);
    await closeJurisprudenceEvidenceClientForTesting();
  };
}

// =========================================================================
// SECTION X: DRIVER ERROR OBSERVABILITY INSPECTOR (NO UNSAFE CASTS)
// =========================================================================

export interface DriverErrorInspectionReport {
  readonly outerErrorClass: string;
  readonly outerErrorMessage: string;
  readonly outerErrorCode?: string | undefined;
  readonly hasCause: boolean;
  readonly causeClass?: string | undefined;
  readonly causeMessage?: string | undefined;
  readonly causeCode?: string | undefined;
  readonly sqlStateLocation: "outer" | "cause" | "none";
}

export function inspectDriverErrorStructure(error: unknown): DriverErrorInspectionReport {
  if (!(error instanceof Error)) {
    return {
      outerErrorClass: typeof error,
      outerErrorMessage: String(error),
      hasCause: false,
      sqlStateLocation: "none",
    };
  }

  const outerErrorClass = error.constructor.name;
  const outerErrorMessage = error.message;
  const outerErrorCode = "code" in error && typeof error.code === "string" ? error.code : undefined;

  let hasCause = false;
  let causeClass: string | undefined;
  let causeMessage: string | undefined;
  let causeCode: string | undefined;

  if ("cause" in error && error.cause instanceof Error) {
    hasCause = true;
    causeClass = error.cause.constructor.name;
    causeMessage = error.cause.message;
    causeCode = "code" in error.cause && typeof error.cause.code === "string" ? error.cause.code : undefined;
  }

  let sqlStateLocation: "outer" | "cause" | "none" = "none";
  if (outerErrorCode) {
    sqlStateLocation = "outer";
  } else if (causeCode) {
    sqlStateLocation = "cause";
  }

  return {
    outerErrorClass,
    outerErrorMessage,
    outerErrorCode,
    hasCause,
    causeClass,
    causeMessage,
    causeCode,
    sqlStateLocation,
  };
}

// =========================================================================
// FUTURE SECONDARY FALLBACK: NATIVE WINDOWS POSTGRESQL 17
// (Documented alternative only; NOT the implemented primary test runner)
// =========================================================================

export interface Postgres17Binaries {
  readonly binDir: string;
  readonly initdbPath: string;
  readonly pgCtlPath: string;
  readonly postgresPath: string;
}

export function findPostgres17Binaries(customDir?: string): Postgres17Binaries {
  const binDir =
    customDir ??
    process.env.POSTGRES_17_BIN_DIR ??
    DEFAULT_WINDOWS_POSTGRES_17_BIN_DIR;

  const initdbPath = path.join(binDir, "initdb.exe");
  const pgCtlPath = path.join(binDir, "pg_ctl.exe");
  const postgresPath = path.join(binDir, "postgres.exe");

  const missing: string[] = [];
  if (!fs.existsSync(initdbPath)) missing.push("initdb.exe");
  if (!fs.existsSync(pgCtlPath)) missing.push("pg_ctl.exe");
  if (!fs.existsSync(postgresPath)) missing.push("postgres.exe");

  if (missing.length > 0) {
    throw new JurisprudenceEvidenceTestHarnessError(
      `PostgreSQL 17 binaries missing in '${binDir}': ${missing.join(", ")}`,
      "POSTGRES_BINARIES_MISSING"
    );
  }

  return { binDir, initdbPath, pgCtlPath, postgresPath };
}
