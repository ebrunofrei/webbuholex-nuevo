/**
 * READ-ONLY DOCKER DAEMON IDENTITY DISCOVERY FOUNDATION
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P2-R2
 *
 * Scoped, read-only Docker daemon identity discovery foundation for the future
 * Evidence Bridge coordinator. Derives, reconciles, and validates Docker daemon
 * identity metadata through a controlled, typed transport boundary.
 *
 * ARCHITECTURAL INVARIANTS:
 * 1. STRICTLY READ-ONLY & ZERO MUTATION: Contains zero container/volume/network
 *    mutating methods. Grants zero execution or dispatch authority.
 * 2. CLOSED READ-ONLY TRANSPORT BOUNDARY: Accepts queries exclusively through
 *    a closed operation discriminated union. Prohibits arbitrary shell commands,
 *    unrestricted argument vectors, or generic execution runners.
 * 3. IMMUTABLE CANONICAL ENDPOINT & CONTEXT POLICY: Applies exactly the canonical
 *    local Docker Desktop named pipe endpoint ("npipe:////./pipe/dockerDesktopLinuxEngine")
 *    and approved context ("desktop-linux"). Zero runtime policy substitution or
 *    options overrides permitted. Rejects unexpected remote TCP targets.
 * 4. CANONICAL DAEMON ID INTEGRITY: Validates raw daemonServerId against canonical
 *    evidence ledger constraints (varchar(128), [a-zA-Z0-9][a-zA-Z0-9._:-]{7,127},
 *    no control characters, no whitespace, no placeholders). Zero silent trim()
 *    normalization; rejects leading/trailing whitespace, newlines, and conflicts.
 *    Never falls back to random/dummy IDs.
 * 5. STRICT FAIL-CLOSED DISCOVERY & SAFE DIAGNOSTICS: All validation, transport,
 *    options, and boundary failures result in fail-closed results (daemonServerId: null,
 *    executionAuthorityGranted: false). Zero untrusted source content is interpolated
 *    into public diagnostics.
 * 6. TRUST BOUNDARY DIFFERENTIATION: Distinguishes syntactic metadata parsing and
 *    policy matching from physical transport authentication, local provenance, or
 *    operator authorization. No isTrusted claim; returns explicit, bounded guarantee.
 * 7. ZERO PROCESS MUTATION & ENVIRONMENT BOUNDARY SAFETY: Zero process.env mutations.
 *    Validates environmentSnapshot safely without assumption of string-only types.
 *    Snapshot inspection only checks the supplied dictionary; physical environment
 *    isolation must be enforced by the future physical adapter boundary.
 * 8. SEPARATION FROM PROCESS/WORKER IDENTITY: Docker daemon identity is derived
 *    strictly from verified daemon metadata, never from ownerBootId or workerId.
 * 9. STRICT TYPE DISCIPLINE: Zero type assertions (as any, as unknown as, as never),
 *    compiler directives (@ts-ignore, @ts-expect-error), or linter suppressions.
 */

import { z } from "zod";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
} from "./contracts/evidence-ledger-primitives";

export const DOCKER_IDENTITY_CONTRACT_VERSION = "P3-I2-C2-I2-P2" as const;

export { EXPECTED_DOCKER_CONTEXT, EXPECTED_DOCKER_ENDPOINT };

export const DAEMON_SERVER_ID_MIN_LENGTH = 8 as const;
export const DAEMON_SERVER_ID_MAX_LENGTH = 128 as const;

export const APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS = [
  "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
  "C:\\Program Files\\Docker\\Docker\\resources\\docker.exe",
] as const;

export const PROHIBITED_DOCKER_ENV_VARS = [
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "DOCKER_TLS_VERIFY",
  "DOCKER_CERT_PATH",
] as const;

const DOCKER_ENGINE_ID_CONTROL_OR_WHITESPACE_REGEX = /[\x00-\x1F\x7F\s]/;
const DOCKER_ENGINE_ID_PLACEHOLDER_REGEX =
  /^(?:unknown|none|null|undefined|default|error|invalid|nil|n\/a)\b|\b(?:unknown-server-id|not-a-valid-engine-id|invalid-engine-id|placeholder)\b/i;

export const SYNTACTIC_METADATA_TRUST_GUARANTEE =
  "SYNTACTIC_METADATA_PARSED_AND_ENDPOINT_POLICY_MATCHED" as const;

/**
 * Custom error class for Docker identity validation and discovery failures.
 */
export class DockerIdentityError extends Error {
  readonly code: string;
  readonly sanitizedDetail?: string | undefined;

  constructor(code: string, message: string, sanitizedDetail?: string) {
    super(`[${code}] ${message}`);
    this.name = "DockerIdentityError";
    this.code = code;
    this.sanitizedDetail = sanitizedDetail;
  }
}

/**
 * Sanitizes and redacts sensitive tokens, paths, and credentials from diagnostics.
 * Retained as defense-in-depth boundary.
 */
export function sanitizeErrorMessage(message: string): string {
  if (!message || typeof message !== "string") return "";
  return message
    .replace(
      /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s:@]+:)[^@\s/]+(@)/g,
      "$1[REDACTED_SECRET]$2"
    )
    .replace(/[a-zA-Z]:[\\/][^\s:"'<>|]+/g, "[REDACTED_HOST_PATH]")
    .replace(
      /\\\\(?![.?]\\pipe\\)[a-zA-Z0-9_.-]+\\[^\s:"'<>|]+/g,
      "[REDACTED_HOST_PATH]"
    )
    .replace(
      /\/(?:home|Users|tmp|var|etc|usr|opt|root|private)\/[^\s:"'<>|]+/g,
      "[REDACTED_HOST_PATH]"
    )
    .replace(
      /\b(?:password|passwd|pwd|token|secret|api[_-]?key|key|auth|authorization|credential|credentials|bearer)\b\s*(?:[=:]|\s+)\s*[^\s,;'"]+/gi,
      "[REDACTED_SECRET]"
    )
    .slice(0, 250)
    .trim();
}

/**
 * Validates a proposed Windows Docker executable path against approved pinned locations.
 */
export function validateDockerExecutablePath(filePath: string): string {
  if (!filePath || typeof filePath !== "string" || filePath.trim().length === 0) {
    throw new DockerIdentityError(
      "EXECUTABLE_PATH_INVALID",
      "Docker executable path cannot be empty"
    );
  }
  const trimmed = filePath.trim();
  if (/[&|;><`$\n\r]/.test(trimmed)) {
    throw new DockerIdentityError(
      "EXECUTABLE_PATH_INVALID",
      "Docker executable path contains prohibited shell metacharacters"
    );
  }
  if (!/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    throw new DockerIdentityError(
      "EXECUTABLE_PATH_INVALID",
      "Docker executable path must be an absolute Windows path"
    );
  }
  const normalized = trimmed.replace(/\//g, "\\");
  const isApproved = APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS.some(
    (p) => p.toLowerCase() === normalized.toLowerCase()
  );
  if (!isApproved) {
    throw new DockerIdentityError(
      "EXECUTABLE_NOT_APPROVED",
      "Docker executable path is not in the approved Windows Docker locations"
    );
  }
  return normalized;
}

/**
 * Checks an environment map for prohibited Docker redirect variables.
 * Returns an array of detected prohibited variable names.
 *
 * NOTE: This function checks only the supplied dictionary; it does not inspect
 * or assert the cleanliness of the ambient host process environment.
 * Safely handles non-string values without throwing TypeErrors.
 */
export function checkProhibitedEnvironmentVariables(
  env: Readonly<Record<string, unknown>>
): readonly string[] {
  if (env === null || typeof env !== "object" || Array.isArray(env)) {
    return Object.freeze([]);
  }
  const detected: string[] = [];
  for (const v of PROHIBITED_DOCKER_ENV_VARS) {
    if (v in env) {
      const val = env[v];
      if (val !== undefined) {
        if (typeof val === "string") {
          if (val.trim().length > 0) {
            detected.push(v);
          }
        } else {
          // Defined non-string value (number, boolean, object, array, null)
          detected.push(v);
        }
      }
    }
  }
  return Object.freeze(detected);
}

/**
 * Strict canonical schema for daemonServerId.
 * Enforces 8-128 alphanumeric characters with safe symbols (._:-), starting
 * with an alphanumeric character, no control characters, no whitespace, and no placeholders.
 */
export const daemonServerIdSchema = z
  .string()
  .min(
    DAEMON_SERVER_ID_MIN_LENGTH,
    `daemonServerId must be at least ${DAEMON_SERVER_ID_MIN_LENGTH} characters`
  )
  .max(
    DAEMON_SERVER_ID_MAX_LENGTH,
    `daemonServerId must not exceed ${DAEMON_SERVER_ID_MAX_LENGTH} characters`
  )
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._:-]{7,127}$/,
    "daemonServerId contains invalid characters or does not start with alphanumeric"
  )
  .refine((val) => !DOCKER_ENGINE_ID_CONTROL_OR_WHITESPACE_REGEX.test(val), {
    message: "daemonServerId must not contain control characters or whitespace",
  })
  .refine((val) => !DOCKER_ENGINE_ID_PLACEHOLDER_REGEX.test(val), {
    message: "daemonServerId must not use placeholder or unknown values",
  });

/**
 * Validates a candidate daemonServerId string. Throws DockerIdentityError if invalid.
 * Does not silently trim or transform the candidate.
 */
export function validateDaemonServerId(candidate: unknown): string {
  const result = daemonServerIdSchema.safeParse(candidate);
  if (!result.success) {
    const detail = result.error.issues.map((i) => i.message).join("; ");
    throw new DockerIdentityError(
      "MALFORMED_DAEMON_IDENTITY",
      `Daemon server ID validation failed: ${detail}`
    );
  }
  return result.data;
}

/**
 * Closed discriminated union of approved read-only Docker discovery operations.
 * Callers cannot pass arbitrary command strings or argument vectors.
 */
export type ReadonlyDockerDiscoveryOperation =
  | {
      readonly kind: "DOCKER_INFO";
      readonly contextName: typeof EXPECTED_DOCKER_CONTEXT;
    }
  | {
      readonly kind: "DOCKER_CONTEXT_INSPECT";
      readonly contextName: typeof EXPECTED_DOCKER_CONTEXT;
    };

/**
 * Result returned by a read-only transport query.
 */
export interface ReadonlyDockerTransportResult {
  readonly rawJson: string;
  readonly exitCode: number;
  readonly stderr?: string | undefined;
}

/**
 * Narrow typed transport interface for read-only Docker discovery queries.
 */
export interface ReadonlyDockerDiscoveryTransport {
  query(
    operation: ReadonlyDockerDiscoveryOperation
  ): Promise<ReadonlyDockerTransportResult>;
}

/**
 * Failure diagnostic codes for Docker daemon discovery.
 */
export type DockerDaemonIdentityFailureCode =
  | "MISSING_DAEMON_IDENTITY"
  | "MALFORMED_DAEMON_IDENTITY"
  | "OVERSIZED_DAEMON_IDENTITY"
  | "CONFLICTING_DAEMON_IDENTITY"
  | "MALFORMED_METADATA"
  | "INVALID_OUTPUT_SHAPE"
  | "UNEXPECTED_OUTPUT"
  | "ENDPOINT_POLICY_REJECTION"
  | "UNEXPECTED_REMOTE_TARGET"
  | "CONTEXT_MISMATCH"
  | "AMBIGUOUS_CONTEXT"
  | "TRANSPORT_FAILURE"
  | "PROHIBITED_ENVIRONMENT_DETECTED"
  | "UNAVAILABLE_IDENTITY";

/**
 * Explicit discriminated union representing the outcome of daemon identity discovery.
 */
export type DockerDaemonIdentityDiscoveryResult =
  | {
      readonly status: "DISCOVERED_AND_VALIDATED";
      readonly daemonServerId: string;
      readonly dockerContext: typeof EXPECTED_DOCKER_CONTEXT;
      readonly dockerEndpoint: typeof EXPECTED_DOCKER_ENDPOINT;
      readonly metadata: Readonly<{
        readonly serverVersion?: string | undefined;
        readonly operatingSystem?: string | undefined;
        readonly architecture?: string | undefined;
      }>;
      readonly trustGuarantee: typeof SYNTACTIC_METADATA_TRUST_GUARANTEE;
      readonly executionAuthorityGranted: false;
    }
  | {
      readonly status: "DISCOVERY_FAILED";
      readonly code: DockerDaemonIdentityFailureCode;
      readonly detail: string;
      readonly daemonServerId: null;
      readonly executionAuthorityGranted: false;
    };

/**
 * Options for discovering and validating Docker daemon identity.
 *
 * NOTE: Policy targets (context and endpoint) are immutable and canonical.
 * Runtime overrides (such as expectedContext or expectedEndpoint) are strictly prohibited.
 */
export interface DiscoverDockerDaemonIdentityOptions {
  readonly transport: ReadonlyDockerDiscoveryTransport;
  readonly environmentSnapshot?: Readonly<Record<string, unknown>> | undefined;
}

// Schemas for parsing Docker CLI JSON outputs
const dockerContextInspectEndpointSchema = z
  .object({
    Host: z.string().min(1),
    SkipTLSVerify: z.boolean().optional(),
  })
  .passthrough();

const dockerContextInspectItemSchema = z
  .object({
    Name: z.string().min(1),
    Endpoints: z
      .object({
        docker: dockerContextInspectEndpointSchema,
      })
      .passthrough(),
  })
  .passthrough();

const dockerInfoSchema = z
  .object({
    ID: z.string().optional(),
    ServerVersion: z.string().optional(),
    OperatingSystem: z.string().optional(),
    Architecture: z.string().optional(),
    Server: z
      .object({
        ID: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

/**
 * Type guard for validating transport result shape at runtime without type assertions.
 */
function isValidTransportResult(
  val: unknown
): val is ReadonlyDockerTransportResult {
  if (val === null || typeof val !== "object") {
    return false;
  }
  if (!("rawJson" in val) || typeof val.rawJson !== "string") {
    return false;
  }
  if (
    !("exitCode" in val) ||
    typeof val.exitCode !== "number" ||
    !Number.isFinite(val.exitCode)
  ) {
    return false;
  }
  if (
    "stderr" in val &&
    val.stderr !== undefined &&
    typeof val.stderr !== "string"
  ) {
    return false;
  }
  return true;
}

/**
 * Type guard for validating discovery options at runtime without type assertions.
 * Enforces strict shape: ONLY "transport" and "environmentSnapshot" are permitted.
 * Unknown properties and runtime policy overrides are rejected fail-closed.
 */
function isValidDiscoveryOptions(
  val: unknown
): val is DiscoverDockerDaemonIdentityOptions {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    return false;
  }
  for (const key of Object.keys(val)) {
    if (key !== "transport" && key !== "environmentSnapshot") {
      return false;
    }
  }
  if (!("transport" in val)) {
    return false;
  }
  const transport = val.transport;
  if (transport === null || typeof transport !== "object" || Array.isArray(transport)) {
    return false;
  }
  if (!("query" in transport) || typeof transport.query !== "function") {
    return false;
  }
  if ("environmentSnapshot" in val && val.environmentSnapshot !== undefined) {
    if (
      val.environmentSnapshot === null ||
      typeof val.environmentSnapshot !== "object" ||
      Array.isArray(val.environmentSnapshot)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Discovers and validates Docker daemon identity through a strictly read-only
 * typed transport boundary.
 *
 * Sequence:
 * 1. Validates options and checks environment snapshot for prohibited redirection variables.
 * 2. Queries context inspection strictly for the canonical context ("desktop-linux").
 * 3. Enforces immutable local channel endpoint policy ("npipe:////./pipe/dockerDesktopLinuxEngine")
 *    and rejects remote TCP targets.
 * 4. Queries engine information (`docker info`) under the canonical context.
 * 5. Extracts, reconciles, and validates daemonServerId against canonical constraints.
 * 6. Returns fail-closed failure or validated identity without granting execution authority.
 *
 * IMMUTABLE POLICY & TRUST BOUNDARY INVARIANTS:
 * - Docker context and endpoint policy are immutable and canonical.
 * - Options overrides for expectedContext or expectedEndpoint are rejected fail-closed.
 * - Metadata validation proves syntactic conformance and policy string matching only.
 * - It does NOT authenticate transport provenance or prove local channel binding.
 * - Public diagnostics never interpolate untrusted IDs, endpoints, context names, or stderr.
 */
export async function discoverDockerDaemonIdentity(
  options: DiscoverDockerDaemonIdentityOptions
): Promise<DockerDaemonIdentityDiscoveryResult> {
  if (!isValidDiscoveryOptions(options)) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "TRANSPORT_FAILURE",
      detail:
        "Invalid discovery options: unknown options, policy overrides, or malformed inputs are strictly prohibited",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  // 1. Prohibited environment redirection check
  if (options.environmentSnapshot !== undefined) {
    const prohibited = checkProhibitedEnvironmentVariables(
      options.environmentSnapshot
    );
    if (prohibited.length > 0) {
      return Object.freeze({
        status: "DISCOVERY_FAILED",
        code: "PROHIBITED_ENVIRONMENT_DETECTED",
        detail: `Prohibited Docker environment variables detected: ${prohibited.join(", ")}`,
        daemonServerId: null,
        executionAuthorityGranted: false,
      });
    }
  }

  // 2. Query Docker Context Inspection strictly using immutable EXPECTED_DOCKER_CONTEXT
  let contextRaw: ReadonlyDockerTransportResult;
  try {
    const rawResult: unknown = await options.transport.query({
      kind: "DOCKER_CONTEXT_INSPECT",
      contextName: EXPECTED_DOCKER_CONTEXT,
    });
    if (!isValidTransportResult(rawResult)) {
      return Object.freeze({
        status: "DISCOVERY_FAILED",
        code: "INVALID_OUTPUT_SHAPE",
        detail: "Context inspection transport result has invalid shape or missing fields",
        daemonServerId: null,
        executionAuthorityGranted: false,
      });
    }
    contextRaw = rawResult;
  } catch {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "TRANSPORT_FAILURE",
      detail: "Transport query for context inspection failed",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  if (contextRaw.exitCode !== 0) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "TRANSPORT_FAILURE",
      detail: "Context inspection command exited with non-zero status",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  // Parse context inspect JSON
  let contextParsedJson: unknown;
  try {
    contextParsedJson = JSON.parse(contextRaw.rawJson);
  } catch {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "MALFORMED_METADATA",
      detail: "Context inspection output is not valid JSON",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  let contextItem: z.infer<typeof dockerContextInspectItemSchema>;
  if (Array.isArray(contextParsedJson)) {
    if (contextParsedJson.length === 0) {
      return Object.freeze({
        status: "DISCOVERY_FAILED",
        code: "INVALID_OUTPUT_SHAPE",
        detail: "Context inspection returned empty array",
        daemonServerId: null,
        executionAuthorityGranted: false,
      });
    }
    if (contextParsedJson.length > 1) {
      return Object.freeze({
        status: "DISCOVERY_FAILED",
        code: "AMBIGUOUS_CONTEXT",
        detail: "Context inspection returned ambiguous multiple entries",
        daemonServerId: null,
        executionAuthorityGranted: false,
      });
    }
    const itemParse = dockerContextInspectItemSchema.safeParse(contextParsedJson[0]);
    if (!itemParse.success) {
      return Object.freeze({
        status: "DISCOVERY_FAILED",
        code: "INVALID_OUTPUT_SHAPE",
        detail: "Context inspection item failed schema validation",
        daemonServerId: null,
        executionAuthorityGranted: false,
      });
    }
    contextItem = itemParse.data;
  } else if (
    contextParsedJson !== null &&
    typeof contextParsedJson === "object"
  ) {
    const itemParse = dockerContextInspectItemSchema.safeParse(contextParsedJson);
    if (!itemParse.success) {
      return Object.freeze({
        status: "DISCOVERY_FAILED",
        code: "INVALID_OUTPUT_SHAPE",
        detail: "Context inspection object failed schema validation",
        daemonServerId: null,
        executionAuthorityGranted: false,
      });
    }
    contextItem = itemParse.data;
  } else {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "INVALID_OUTPUT_SHAPE",
      detail: "Context inspection output shape is neither object nor array",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  // Validate context name without interpolating untrusted input against canonical policy
  if (contextItem.Name !== EXPECTED_DOCKER_CONTEXT) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "CONTEXT_MISMATCH",
      detail: `Inspected context name does not match expected policy '${EXPECTED_DOCKER_CONTEXT}'`,
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  // Validate endpoint against immutable canonical local policy without interpolating untrusted host
  const inspectedHost = contextItem.Endpoints.docker.Host;
  if (/^tcp:\/\//i.test(inspectedHost) || /^https?:\/\//i.test(inspectedHost)) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "UNEXPECTED_REMOTE_TARGET",
      detail: "Context endpoint is a remote network target. Only local channels are permitted.",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  if (inspectedHost !== EXPECTED_DOCKER_ENDPOINT) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "ENDPOINT_POLICY_REJECTION",
      detail: "Context endpoint does not match authorized local policy endpoint",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  // 3. Query Docker Info strictly using immutable EXPECTED_DOCKER_CONTEXT
  let infoRaw: ReadonlyDockerTransportResult;
  try {
    const rawResult: unknown = await options.transport.query({
      kind: "DOCKER_INFO",
      contextName: EXPECTED_DOCKER_CONTEXT,
    });
    if (!isValidTransportResult(rawResult)) {
      return Object.freeze({
        status: "DISCOVERY_FAILED",
        code: "INVALID_OUTPUT_SHAPE",
        detail: "Docker info transport result has invalid shape or missing fields",
        daemonServerId: null,
        executionAuthorityGranted: false,
      });
    }
    infoRaw = rawResult;
  } catch {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "TRANSPORT_FAILURE",
      detail: "Transport query for engine info failed",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  if (infoRaw.exitCode !== 0) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "TRANSPORT_FAILURE",
      detail: "Docker info command exited with non-zero status",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  let infoParsedJson: unknown;
  try {
    infoParsedJson = JSON.parse(infoRaw.rawJson);
  } catch {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "MALFORMED_METADATA",
      detail: "Docker info output is not valid JSON",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  if (
    infoParsedJson === null ||
    typeof infoParsedJson !== "object" ||
    Array.isArray(infoParsedJson)
  ) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "INVALID_OUTPUT_SHAPE",
      detail: "Docker info output must be a JSON object",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  const parsedInfo = dockerInfoSchema.safeParse(infoParsedJson);
  if (!parsedInfo.success) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "UNEXPECTED_OUTPUT",
      detail: "Docker info output failed schema validation",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  // 4. Extract and reconcile daemonServerId without trim() normalization
  const candidateTopId = parsedInfo.data.ID;
  const candidateNestedId = parsedInfo.data.Server?.ID;

  if (candidateTopId === undefined && candidateNestedId === undefined) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "MISSING_DAEMON_IDENTITY",
      detail:
        "Docker info output does not contain Server ID in top-level or nested Server structure",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  // Reconcile conflicting IDs without interpolating untrusted candidate IDs
  if (
    candidateTopId !== undefined &&
    candidateNestedId !== undefined &&
    candidateTopId !== candidateNestedId
  ) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "CONFLICTING_DAEMON_IDENTITY",
      detail:
        "Docker info contains conflicting top-level ID and nested Server.ID",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  const rawServerId = candidateTopId !== undefined ? candidateTopId : candidateNestedId;

  if (rawServerId === undefined || rawServerId.length === 0) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "MISSING_DAEMON_IDENTITY",
      detail: "Discovered daemonServerId is empty",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  if (rawServerId.length > DAEMON_SERVER_ID_MAX_LENGTH) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "OVERSIZED_DAEMON_IDENTITY",
      detail: `Discovered daemonServerId length exceeds maximum limit of ${DAEMON_SERVER_ID_MAX_LENGTH} characters`,
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  const validatedId = daemonServerIdSchema.safeParse(rawServerId);
  if (!validatedId.success) {
    return Object.freeze({
      status: "DISCOVERY_FAILED",
      code: "MALFORMED_DAEMON_IDENTITY",
      detail: "Discovered daemonServerId failed canonical validation",
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  // 5. Successful validation without execution authority
  const metadata = Object.freeze({
    serverVersion: parsedInfo.data.ServerVersion,
    operatingSystem: parsedInfo.data.OperatingSystem,
    architecture: parsedInfo.data.Architecture,
  });

  return Object.freeze({
    status: "DISCOVERED_AND_VALIDATED",
    daemonServerId: validatedId.data,
    dockerContext: EXPECTED_DOCKER_CONTEXT,
    dockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
    metadata,
    trustGuarantee: SYNTACTIC_METADATA_TRUST_GUARANTEE,
    executionAuthorityGranted: false,
  });
}
