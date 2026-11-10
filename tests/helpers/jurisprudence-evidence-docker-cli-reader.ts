/**
 * READ-ONLY DOCKER CLI METADATA ADAPTER
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I1-R3
 *
 * Implements a strictly read-only Docker CLI metadata adapter using a typed
 * subprocess transport boundary. Enforces context pinning, independent
 * ambient context provenance, fail-closed engine ID validation, exact target
 * resource reconciliation, strict command allowlists, timeout bounding, buffer
 * limits, diagnostic sanitization, and fail-closed JSON schema validation.
 *
 * SAFETY INVARIANTS:
 * 1. STRICTLY READ-ONLY: Contains zero mutating methods. Cannot create,
 *    start, stop, remove, or modify Docker containers, volumes, or networks.
 * 2. SUBPROCESS BOUNDARY: Dispatches commands exclusively through an injected
 *    SubprocessTransport. No default transport is implicitly created.
 * 3. NO SHELL EXECUTION: Invokes executable with argument arrays only. No
 *    shell interpolation, no `shell: true`, no string concatenation.
 * 4. CONTEXT PROVENANCE: Distinguishes explicitly inspected context metadata
 *    (`--context desktop-linux context inspect desktop-linux`) from ambient
 *    active-context evidence (`context ls --format {{json .}}`). Never treats
 *    a mocked `Current` field on `context inspect` as active-context proof.
 * 5. ENGINE IDENTITY FAIL-CLOSED: Verifies `docker info` exit status and
 *    validates `Server.ID` as a bounded, single-line, non-placeholder string
 *    without control characters. Never fabricates `unknown-server-id`.
 * 6. EXACT TARGET RECONCILIATION: Verifies returned container ID, image
 *    digest/tag, and volume name match the requested target before returning.
 * 7. DIAGNOSTIC SANITIZATION: Never interpolates raw Zod `error.message` or
 *    unsanitized caller/external values into error messages.
 * 8. ZERO UNSAFE TYPE CASTS: No unsafe type assertions, compiler suppressions,
 *    or linter disable comments.
 */

import { z } from "zod";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  type DockerContextInfo,
  type DockerMetadataReader,
  type DockerVolumeInspection,
} from "./jurisprudence-evidence-docker-controller";
import {
  type DockerContainerInspection,
} from "./jurisprudence-evidence-test-harness";

// =========================================================================
// CONSTANTS AND ERROR CODES
// =========================================================================

export const DEFAULT_DOCKER_TIMEOUT_MS = 5000 as const;
export const DEFAULT_DOCKER_MAX_BUFFER_BYTES = 2097152; // 2 MB (2 * 1024 * 1024)
export const DEFAULT_DOCKER_EXECUTABLE_WINDOWS =
  "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe" as const;

export const APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS = [
  "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
  "C:\\Program Files\\Docker\\Docker\\resources\\docker.exe",
] as const;

export const PROHIBITED_ENV_VARS = [
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "DOCKER_TLS_VERIFY",
  "DOCKER_CERT_PATH",
] as const;

export class DockerCliReaderError extends Error {
  readonly diagnosticCode: string;
  readonly sanitizedStderr?: string | undefined;

  constructor(message: string, diagnosticCode: string, sanitizedStderr?: string) {
    super(`[${diagnosticCode}] ${message}`);
    this.name = "DockerCliReaderError";
    this.diagnosticCode = diagnosticCode;
    this.sanitizedStderr = sanitizedStderr;
  }
}

// =========================================================================
// SUBPROCESS TRANSPORT & METADATA INTERFACES
// =========================================================================

export interface SubprocessExecutionOptions {
  readonly timeoutMs: number;
  readonly maxBufferBytes: number;
  readonly env: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal | undefined;
}

export interface SubprocessResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface SubprocessTransport {
  execFile(
    executable: string,
    args: readonly string[],
    options: SubprocessExecutionOptions
  ): Promise<SubprocessResult>;
}

export type ExecFileCallback = (
  error: (Error & { code?: string | number | null | undefined; killed?: boolean | undefined }) | null,
  stdout: string | Buffer | undefined,
  stderr: string | Buffer | undefined
) => void;

export type ExecFileRunner = (
  file: string,
  args: readonly string[],
  options: {
    timeout: number;
    maxBuffer: number;
    env: NodeJS.ProcessEnv;
    signal?: AbortSignal | undefined;
    shell: boolean;
    windowsHide: boolean;
    encoding: BufferEncoding;
  },
  callback: ExecFileCallback
) => void;

export interface DockerCliMetadataReaderOptions {
  readonly transport: SubprocessTransport;
  readonly dockerExecutablePath?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxBufferBytes?: number | undefined;
  readonly baseEnvironment?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface DockerContextProvenance {
  readonly inspectedContextName: string;
  readonly endpoint: string;
  readonly effectiveSelectedContext: typeof EXPECTED_DOCKER_CONTEXT;
  readonly ambientSelectedContext: string | undefined;
  readonly isAmbientCurrent: boolean;
}

export interface DockerEngineMetadata {
  readonly serverId: string;
  readonly serverVersion: string;
  readonly os: string;
  readonly architecture: string;
  readonly contextName: string;
  readonly endpoint: string;
}

// =========================================================================
// ZOD SCHEMAS FOR DOCKER CLI JSON NORMALIZATION
// =========================================================================

const dockerContextEndpointSchema = z
  .object({
    Host: z.string().min(1),
    SkipTLSVerify: z.boolean().optional(),
  })
  .strict();

/**
 * Schema for `docker --context desktop-linux context inspect desktop-linux --format {{json .}}`.
 * Note: Real Docker CLI `context inspect` output contains Name, Metadata, Endpoints,
 * TLSMaterial, and Storage. It does NOT provide an active-context `Current` field.
 * Any `Current` property injected by callers/mocks on `context inspect` is never
 * used as active-context evidence.
 */
const dockerContextInspectItemSchema = z.object({
  Name: z.string().min(1),
  Metadata: z.record(z.string(), z.unknown()).optional(),
  Endpoints: z
    .object({
      docker: dockerContextEndpointSchema,
    })
    .strict(),
  TLSMaterial: z.record(z.string(), z.unknown()).optional(),
  Storage: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Schema for `docker context ls --format {{json .}}` (ambient context list query).
 * In Docker CLI (`cli/command/context/list.go`) and Docker Desktop, `context ls --format {{json .}}`
 * provides security-relevant `Name`, `Current`, `DockerEndpoint`, and `Error` fields alongside
 * informational fields such as `Description` and `ContextType`.
 */
const dockerContextListItemSchema = z.object({
  Name: z.string().min(1),
  Current: z.boolean(),
  DockerEndpoint: z.string().min(1),
  Description: z.string().optional(),
  Error: z.string().optional(),
  ContextType: z.string().optional(),
  KubernetesEndpoint: z.string().optional(),
  StackOrchestrator: z.string().optional(),
});

const dockerVersionSchema = z.object({
  Server: z.object({
    Version: z.string().min(1),
    Os: z.string().min(1),
    Arch: z.string().min(1),
    Platform: z
      .object({
        Name: z.string().optional(),
      })
      .optional(),
  }),
});

const dockerImageInspectSchema = z.object({
  Id: z.string().regex(/^sha256:[a-fA-F0-9]{64}$/),
  RepoTags: z.array(z.string()),
});

const dockerPsItemSchema = z.object({
  ID: z.string().min(1),
  Names: z.string().min(1),
  State: z.string().min(1),
});

const dockerContainerPortBindingSchema = z.object({
  HostIp: z.string().min(1),
  HostPort: z.string().min(1),
});

const dockerContainerMountSchema = z.object({
  Type: z.enum(["volume", "bind"]),
  Name: z.string().optional(),
  Source: z.string().optional(),
  Destination: z.string().min(1),
  RW: z.boolean(),
});

const dockerContainerInspectSchema = z.object({
  Id: z.string().regex(/^[a-fA-F0-9]{64}$/),
  Name: z.string().min(1),
  Image: z.string().min(1),
  Config: z.object({
    Image: z.string().min(1),
    Labels: z.record(z.string(), z.string()),
  }),
  State: z.object({
    Running: z.boolean(),
  }),
  NetworkSettings: z.object({
    Ports: z.record(z.string(), z.array(dockerContainerPortBindingSchema).nullable()),
  }),
  Mounts: z.array(dockerContainerMountSchema),
});

const dockerVolumeInspectSchema = z.object({
  Name: z.string().min(1),
  Driver: z.string().min(1),
  Labels: z.record(z.string(), z.string()).nullable().optional(),
});

// =========================================================================
// HELPER FUNCTIONS FOR VALIDATION AND SANITIZATION
// =========================================================================

const CONTAINER_ID_REGEX = /^[a-fA-F0-9]{64}$/;
const RESOURCE_NAME_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const ALLOWED_ARG_REGEX = /^[a-zA-Z0-9_\-.:=/^${} ]+$/;

/**
 * Docker Engine API defines `Server.ID` as a string and does not guarantee a
 * permanently fixed UUID or libtrust representation across engine versions.
 * We require a single-line, bounded, printable identifier (8 to 128 chars,
 * `[a-zA-Z0-9._:-]`), free of control characters, whitespace, or placeholder tokens.
 */
const DOCKER_ENGINE_ID_SAFE_CHARSET_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{7,127}$/;
const DOCKER_ENGINE_ID_CONTROL_OR_WHITESPACE_REGEX = /[\x00-\x1F\x7F\s]/;
const DOCKER_ENGINE_ID_PLACEHOLDER_REGEX =
  /^(?:unknown|none|null|undefined|default|error|invalid|nil|n\/a)\b|\b(?:unknown-server-id|not-a-valid-engine-id|invalid-engine-id|placeholder)\b/i;

const DISALLOWED_COMMAND_VERBS: readonly string[] = [
  "run",
  "create",
  "start",
  "stop",
  "restart",
  "kill",
  "rm",
  "rmi",
  "prune",
  "build",
  "pull",
  "push",
  "exec",
  "commit",
  "cp",
  "pause",
  "unpause",
];

export function sanitizeErrorMessage(message: string): string {
  if (!message || typeof message !== "string") return "";
  return message
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s:@]+:)[^@\s/]+(@)/g, "$1[REDACTED_SECRET]$2")
    .replace(/[a-zA-Z]:[\\/][^\s:"'<>|]+/g, "[REDACTED_HOST_PATH]")
    .replace(/\\\\(?![.?]\\pipe\\)[a-zA-Z0-9_.-]+\\[^\s:"'<>|]+/g, "[REDACTED_HOST_PATH]")
    .replace(/\/(?:home|Users|tmp|var|etc|usr|opt|root|private)\/[^\s:"'<>|]+/g, "[REDACTED_HOST_PATH]")
    .replace(
      /\b(?:password|passwd|pwd|token|secret|api[_-]?key|key|auth|authorization|credential|credentials|bearer)\b\s*(?:[=:]|\s+)\s*[^\s,;'"]+/gi,
      "[REDACTED_SECRET]"
    )
    .slice(0, 200)
    .trim();
}

export function sanitizeStderr(stderr: string): string {
  return sanitizeErrorMessage(stderr);
}

export function validateContainerId(containerId: string): string {
  if (typeof containerId !== "string" || !CONTAINER_ID_REGEX.test(containerId)) {
    throw new DockerCliReaderError(
      "Invalid container ID: must be exactly 64 hexadecimal characters",
      "INVALID_CONTAINER_ID"
    );
  }
  return containerId;
}

export function validateResourceName(name: string): string {
  if (typeof name !== "string") {
    throw new DockerCliReaderError(
      "Invalid resource name: must be a string matching /^[a-zA-Z0-9_-]{1,128}$/",
      "INVALID_RESOURCE_NAME"
    );
  }
  const clean = name.replace(/^\//, "");
  if (!RESOURCE_NAME_REGEX.test(clean)) {
    throw new DockerCliReaderError(
      "Invalid resource name: must match /^[a-zA-Z0-9_-]{1,128}$/",
      "INVALID_RESOURCE_NAME"
    );
  }
  return clean;
}

export function validateDockerEngineId(rawServerId: string): string {
  if (typeof rawServerId !== "string") {
    throw new DockerCliReaderError(
      "Docker Engine ID output must be a non-empty string",
      "DOCKER_ENGINE_ID_INVALID"
    );
  }
  const trimmed = rawServerId.trim();
  if (trimmed.length === 0) {
    throw new DockerCliReaderError(
      "Docker Engine ID output is empty or whitespace-only",
      "DOCKER_ENGINE_ID_INVALID"
    );
  }
  if (
    trimmed.includes("\n") ||
    trimmed.includes("\r") ||
    DOCKER_ENGINE_ID_CONTROL_OR_WHITESPACE_REGEX.test(trimmed)
  ) {
    throw new DockerCliReaderError(
      "Docker Engine ID contains multiline output, whitespace, or control characters",
      "DOCKER_ENGINE_ID_INVALID"
    );
  }
  if (
    !DOCKER_ENGINE_ID_SAFE_CHARSET_REGEX.test(trimmed) ||
    DOCKER_ENGINE_ID_PLACEHOLDER_REGEX.test(trimmed)
  ) {
    throw new DockerCliReaderError(
      "Docker Engine ID is malformed, out of bounds, or uses a prohibited placeholder value",
      "DOCKER_ENGINE_ID_INVALID"
    );
  }
  return trimmed;
}

export function sanitizeSubprocessEnvironment(
  source: Readonly<Record<string, string | undefined>> = process.env
): Readonly<Record<string, string>> {
  for (const prohibited of PROHIBITED_ENV_VARS) {
    if (source[prohibited] !== undefined && source[prohibited] !== "") {
      throw new DockerCliReaderError(
        `Environment variable '${prohibited}' is set. Environment redirection is strictly prohibited.`,
        "ENVIRONMENT_REDIRECTION_DETECTED"
      );
    }
  }

  const clean: Record<string, string> = {};
  const allowedKeys = [
    "SystemRoot",
    "windir",
    "PATH",
    "PATHEXT",
    "TEMP",
    "TMP",
    "HOMEDRIVE",
    "HOMEPATH",
    "USERPROFILE",
  ];

  for (const key of allowedKeys) {
    const val = source[key];
    if (typeof val === "string" && val.length > 0) {
      clean[key] = val;
    }
  }

  return Object.freeze(clean);
}

export function validateDockerExecutablePath(path: string): string {
  if (!path || typeof path !== "string" || path.trim().length === 0) {
    throw new DockerCliReaderError(
      "Docker executable path cannot be empty",
      "EXECUTABLE_PATH_INVALID"
    );
  }

  const trimmed = path.trim();
  const prohibitedMeta = /[&|;><`$\n\r]/;
  if (prohibitedMeta.test(trimmed)) {
    throw new DockerCliReaderError(
      "Docker executable path contains prohibited shell characters",
      "EXECUTABLE_PATH_INVALID"
    );
  }

  const isWindowsAbsolute = /^[a-zA-Z]:[\\/]/.test(trimmed);
  if (!isWindowsAbsolute) {
    throw new DockerCliReaderError(
      "Docker executable path must be an absolute Windows path",
      "EXECUTABLE_PATH_INVALID"
    );
  }

  const normalized = trimmed.replace(/\//g, "\\");
  const isApproved = APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS.some(
    (p) => p.toLowerCase() === normalized.toLowerCase()
  );

  if (!isApproved) {
    throw new DockerCliReaderError(
      "Docker executable path is not in the approved Windows Docker locations",
      "EXECUTABLE_NOT_APPROVED"
    );
  }

  return trimmed;
}

export function validateTimeoutLimit(timeoutMs?: number): number {
  if (timeoutMs === undefined) {
    return DEFAULT_DOCKER_TIMEOUT_MS;
  }
  if (
    typeof timeoutMs !== "number" ||
    !Number.isInteger(timeoutMs) ||
    Number.isNaN(timeoutMs) ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > DEFAULT_DOCKER_TIMEOUT_MS
  ) {
    throw new DockerCliReaderError(
      `Invalid timeout limit: must be an integer between 1 and ${DEFAULT_DOCKER_TIMEOUT_MS} ms`,
      "INVALID_EXECUTION_LIMITS"
    );
  }
  return timeoutMs;
}

export function validateBufferLimit(maxBufferBytes?: number): number {
  if (maxBufferBytes === undefined) {
    return DEFAULT_DOCKER_MAX_BUFFER_BYTES;
  }
  if (
    typeof maxBufferBytes !== "number" ||
    !Number.isInteger(maxBufferBytes) ||
    Number.isNaN(maxBufferBytes) ||
    !Number.isFinite(maxBufferBytes) ||
    maxBufferBytes <= 0 ||
    maxBufferBytes > DEFAULT_DOCKER_MAX_BUFFER_BYTES
  ) {
    throw new DockerCliReaderError(
      `Invalid buffer limit: must be an integer between 1 and ${DEFAULT_DOCKER_MAX_BUFFER_BYTES} bytes`,
      "INVALID_EXECUTION_LIMITS"
    );
  }
  return maxBufferBytes;
}

// =========================================================================
// READ-ONLY DOCKER CLI METADATA ADAPTER IMPLEMENTATION
// =========================================================================

export class DockerCliMetadataReader implements DockerMetadataReader {
  private readonly _transport: SubprocessTransport;
  private readonly _executable: string;
  private readonly _timeoutMs: number;
  private readonly _maxBufferBytes: number;
  private readonly _cleanEnv: Readonly<Record<string, string>>;

  constructor(options: DockerCliMetadataReaderOptions) {
    if (!options || !options.transport) {
      throw new DockerCliReaderError(
        "A SubprocessTransport instance must be explicitly provided",
        "TRANSPORT_REQUIRED"
      );
    }

    this._transport = options.transport;
    this._executable = validateDockerExecutablePath(
      options.dockerExecutablePath ?? DEFAULT_DOCKER_EXECUTABLE_WINDOWS
    );
    this._timeoutMs = validateTimeoutLimit(options.timeoutMs);
    this._maxBufferBytes = validateBufferLimit(options.maxBufferBytes);
    this._cleanEnv = sanitizeSubprocessEnvironment(options.baseEnvironment ?? process.env);
  }

  get dockerExecutablePath(): string {
    return this._executable;
  }

  private _assertArgumentSafety(args: readonly string[]): void {
    for (const arg of args) {
      if (DISALLOWED_COMMAND_VERBS.includes(arg.toLowerCase())) {
        throw new DockerCliReaderError(
          "Mutating or non-allowlisted Docker command verb is prohibited",
          "COMMAND_NOT_ALLOWLISTED"
        );
      }
      if (!ALLOWED_ARG_REGEX.test(arg)) {
        throw new DockerCliReaderError(
          "Command argument contains disallowed or unsafe characters",
          "INVALID_ARGUMENT_CHARACTER"
        );
      }
    }
  }

  private async _dispatchVerifiedCommand(
    fullArgs: readonly string[],
    signal?: AbortSignal
  ): Promise<SubprocessResult> {
    const frozenArgs = Object.freeze([...fullArgs]);
    this._assertArgumentSafety(frozenArgs);

    try {
      const result = await this._transport.execFile(this._executable, frozenArgs, {
        timeoutMs: this._timeoutMs,
        maxBufferBytes: this._maxBufferBytes,
        env: this._cleanEnv,
        signal,
      });

      return result;
    } catch (err: unknown) {
      if (err instanceof DockerCliReaderError) {
        throw err;
      }
      if (err instanceof Error) {
        if (err.name === "AbortError" || signal?.aborted) {
          throw new DockerCliReaderError("Command was aborted", "DOCKER_ABORTED");
        }
        const errCode = Reflect.get(err, "code");
        if (errCode === "ETIMEDOUT") {
          throw new DockerCliReaderError("Docker command timed out", "DOCKER_TIMEOUT");
        }
        if (errCode === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          throw new DockerCliReaderError(
            "Docker command output exceeded maxBuffer",
            "DOCKER_BUFFER_OVERFLOW"
          );
        }
        if (errCode === "ENOENT") {
          throw new DockerCliReaderError("Docker executable not found", "EXECUTABLE_NOT_FOUND");
        }
        if (errCode === "EACCES") {
          throw new DockerCliReaderError(
            "Docker executable permission denied",
            "DOCKER_ACCESS_DENIED"
          );
        }
        const sanitized = sanitizeErrorMessage(err.message);
        throw new DockerCliReaderError(
          sanitized || "Subprocess execution failed",
          "DOCKER_SUBPROCESS_FAILED"
        );
      }
      throw new DockerCliReaderError(
        "Unknown subprocess execution failure",
        "DOCKER_SUBPROCESS_FAILED"
      );
    }
  }

  private async _executeCommand(
    subcommandArgs: readonly string[],
    signal?: AbortSignal
  ): Promise<SubprocessResult> {
    return this._dispatchVerifiedCommand(
      ["--context", EXPECTED_DOCKER_CONTEXT, ...subcommandArgs],
      signal
    );
  }

  /**
   * Executes the allowlisted read-only ambient context list query WITHOUT
   * `--context desktop-linux`, because passing `--context desktop-linux` to
   * `docker context ls` overrides `Current: true` for that invocation and
   * masks the operator's true ambient selected context.
   */
  private async _executeAmbientContextListCommand(
    signal?: AbortSignal
  ): Promise<SubprocessResult> {
    return this._dispatchVerifiedCommand(
      ["context", "ls", "--format", "{{json .}}"],
      signal
    );
  }

  private _classifyFailure(stderr: string, exitCode: number): never {
    const sanitized = sanitizeStderr(stderr);
    const lower = stderr.toLowerCase();

    if (
      lower.includes("daemon is not running") ||
      lower.includes("cannot connect to the docker daemon")
    ) {
      throw new DockerCliReaderError(
        "Docker Desktop daemon is unavailable or inactive",
        "DOCKER_DAEMON_UNAVAILABLE",
        sanitized
      );
    }

    if (lower.includes("access is denied") || lower.includes("permission denied")) {
      throw new DockerCliReaderError(
        "Access denied when communicating with Docker daemon endpoint",
        "DOCKER_ACCESS_DENIED",
        sanitized
      );
    }

    if (lower.includes("context not found") || lower.includes("no context")) {
      throw new DockerCliReaderError(
        `Docker context '${EXPECTED_DOCKER_CONTEXT}' not found`,
        "CONTEXT_NOT_APPROVED",
        sanitized
      );
    }

    throw new DockerCliReaderError(
      `Docker command failed with exit code ${exitCode}: ${sanitized}`,
      "DOCKER_SUBPROCESS_FAILED",
      sanitized
    );
  }

  private _isNotFoundError(
    stderr: string,
    targetIdentifier: string,
    resourceType: "container" | "image" | "volume"
  ): boolean {
    const lower = stderr.toLowerCase();

    if (
      lower.includes("access is denied") ||
      lower.includes("permission denied") ||
      lower.includes("daemon is not running") ||
      lower.includes("cannot connect to the docker daemon") ||
      lower.includes("context not found") ||
      lower.includes("no context")
    ) {
      return false;
    }

    const escaped = targetIdentifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    if (resourceType === "container") {
      const pattern = new RegExp(
        `(?:no such (?:container|object):?\\s*|not found:?\\s*)${escaped}(?:\\s|$|\\.|:)`,
        "i"
      );
      return pattern.test(stderr);
    }

    if (resourceType === "image") {
      const pattern = new RegExp(
        `(?:no such image:?\\s*)${escaped}(?:\\s|$|\\.|:)`,
        "i"
      );
      return pattern.test(stderr);
    }

    if (resourceType === "volume") {
      const pattern = new RegExp(
        `(?:no such volume:?\\s*)${escaped}(?:\\s|$|\\.|:)`,
        "i"
      );
      return pattern.test(stderr);
    }

    return false;
  }

  // -------------------------------------------------------------------------
  // 1. CONTEXT PROVENANCE & CURRENT CONTEXT
  // -------------------------------------------------------------------------
  async inspectContextProvenance(): Promise<DockerContextProvenance> {
    const inspectResult = await this._executeCommand([
      "context",
      "inspect",
      EXPECTED_DOCKER_CONTEXT,
      "--format",
      "{{json .}}",
    ]);

    if (inspectResult.exitCode !== 0) {
      this._classifyFailure(inspectResult.stderr, inspectResult.exitCode);
    }

    let parsedInspect: unknown;
    try {
      parsedInspect = JSON.parse(inspectResult.stdout);
    } catch {
      throw new DockerCliReaderError(
        "Failed to parse Docker context inspect JSON output",
        "DOCKER_JSON_PARSE_ERROR"
      );
    }

    if (Array.isArray(parsedInspect) && parsedInspect.length !== 1) {
      throw new DockerCliReaderError(
        "Docker context inspect JSON array must contain exactly one context entry",
        "DOCKER_SCHEMA_VALIDATION_ERROR"
      );
    }

    const candidate = Array.isArray(parsedInspect) ? parsedInspect[0] : parsedInspect;
    const validation = dockerContextInspectItemSchema.safeParse(candidate);
    if (!validation.success) {
      throw new DockerCliReaderError(
        "Docker context inspect JSON failed schema validation",
        "DOCKER_SCHEMA_VALIDATION_ERROR"
      );
    }

    const item = validation.data;
    if (item.Name !== EXPECTED_DOCKER_CONTEXT) {
      throw new DockerCliReaderError(
        "Docker context name is unauthorized; expected 'desktop-linux'",
        "CONTEXT_NOT_APPROVED"
      );
    }

    if (item.Endpoints.docker.SkipTLSVerify === true) {
      throw new DockerCliReaderError(
        "Docker context endpoint has unsupported SkipTLSVerify=true",
        "CONTEXT_METADATA_UNSUPPORTED"
      );
    }

    if (item.TLSMaterial && Object.keys(item.TLSMaterial).length > 0) {
      throw new DockerCliReaderError(
        "Docker context contains unexpected TLS material for local named pipe",
        "CONTEXT_METADATA_UNSUPPORTED"
      );
    }

    const host = item.Endpoints.docker.Host;
    if (
      host.startsWith("tcp://") ||
      host.startsWith("http://") ||
      host.startsWith("https://") ||
      host.startsWith("ssh://") ||
      host.startsWith("unix://")
    ) {
      throw new DockerCliReaderError(
        "Remote or non-npipe Docker endpoint is prohibited",
        "ENDPOINT_REMOTE_REJECTED"
      );
    }

    if (host !== EXPECTED_DOCKER_ENDPOINT) {
      throw new DockerCliReaderError(
        "Docker endpoint does not match approved local named pipe",
        "ENDPOINT_PATH_MISMATCH"
      );
    }

    // Separate allowlisted query for independent ambient active-context evidence
    const lsResult = await this._executeAmbientContextListCommand();
    if (lsResult.exitCode !== 0) {
      this._classifyFailure(lsResult.stderr, lsResult.exitCode);
    }

    const lsTrimmed = lsResult.stdout.trim();
    if (lsTrimmed.length === 0) {
      return Object.freeze({
        inspectedContextName: item.Name,
        endpoint: host,
        effectiveSelectedContext: EXPECTED_DOCKER_CONTEXT,
        ambientSelectedContext: undefined,
        isAmbientCurrent: false,
      });
    }

    const lsLines = lsTrimmed
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    const parsedItems: z.infer<typeof dockerContextListItemSchema>[] = [];
    for (const line of lsLines) {
      let lineParsed: unknown;
      try {
        lineParsed = JSON.parse(line);
      } catch {
        throw new DockerCliReaderError(
          "Failed to parse Docker context list JSON output",
          "DOCKER_JSON_PARSE_ERROR"
        );
      }

      const rawList = Array.isArray(lineParsed) ? lineParsed : [lineParsed];
      for (const entry of rawList) {
        const entryValidation = dockerContextListItemSchema.safeParse(entry);
        if (!entryValidation.success) {
          throw new DockerCliReaderError(
            "Docker context list JSON failed schema validation",
            "DOCKER_SCHEMA_VALIDATION_ERROR"
          );
        }
        parsedItems.push(entryValidation.data);
      }
    }

    const currentItems = parsedItems.filter((entry) => entry.Current === true);
    if (currentItems.length > 1) {
      throw new DockerCliReaderError(
        "Docker context list reported multiple simultaneously active contexts",
        "CONTEXT_METADATA_UNSUPPORTED"
      );
    }

    const desktopLinuxRow = parsedItems.find((entry) => entry.Name === EXPECTED_DOCKER_CONTEXT);
    if (desktopLinuxRow) {
      if (typeof desktopLinuxRow.Error === "string" && desktopLinuxRow.Error.trim().length > 0) {
        throw new DockerCliReaderError(
          "Docker context list reported an error on the expected context",
          "CONTEXT_METADATA_UNSUPPORTED"
        );
      }
      if (desktopLinuxRow.DockerEndpoint !== EXPECTED_DOCKER_ENDPOINT) {
        throw new DockerCliReaderError(
          "Docker context list endpoint contradicts approved local named pipe",
          "ENDPOINT_PATH_MISMATCH"
        );
      }
    }

    const ambientCurrent = currentItems[0];
    const ambientSelectedContext = ambientCurrent?.Name;
    const isAmbientCurrent =
      ambientCurrent !== undefined &&
      ambientCurrent.Name === EXPECTED_DOCKER_CONTEXT &&
      desktopLinuxRow !== undefined;

    return Object.freeze({
      inspectedContextName: item.Name,
      endpoint: host,
      effectiveSelectedContext: EXPECTED_DOCKER_CONTEXT,
      ambientSelectedContext,
      isAmbientCurrent,
    });
  }

  /**
   * Returns `DockerContextInfo` for the P1B-P1 controller contract.
   *
   * CONTRACT LIMITATION & FAIL-CLOSED SEMANTICS:
   * `DockerContextInfo` contains a single `isCurrent: boolean` field and cannot
   * separately represent effective `--context desktop-linux` selection vs ambient
   * active-context selection. To fail closed and never misrepresent explicit
   * `--context` selection or a mocked `context inspect` field as proof of ambient
   * active status, `isCurrent` is populated strictly from `provenance.isAmbientCurrent`
   * verified via the independent `docker context ls --format {{json .}}` query.
   */
  async getCurrentContext(): Promise<DockerContextInfo> {
    const provenance = await this.inspectContextProvenance();

    return Object.freeze({
      name: provenance.inspectedContextName,
      endpoint: provenance.endpoint,
      isCurrent: provenance.isAmbientCurrent,
    });
  }

  // -------------------------------------------------------------------------
  // 2. INSPECT ENGINE METADATA
  // -------------------------------------------------------------------------
  async inspectEngineMetadata(): Promise<DockerEngineMetadata> {
    const versionResult = await this._executeCommand(["version", "--format", "{{json .}}"]);
    if (versionResult.exitCode !== 0) {
      this._classifyFailure(versionResult.stderr, versionResult.exitCode);
    }

    let versionJson: unknown;
    try {
      versionJson = JSON.parse(versionResult.stdout);
    } catch {
      throw new DockerCliReaderError(
        "Failed to parse Docker version JSON output",
        "DOCKER_JSON_PARSE_ERROR"
      );
    }

    const versionParsed = dockerVersionSchema.safeParse(versionJson);
    if (!versionParsed.success) {
      throw new DockerCliReaderError(
        "Docker version JSON failed schema validation",
        "DOCKER_SCHEMA_VALIDATION_ERROR"
      );
    }

    const server = versionParsed.data.Server;
    if (server.Os.toLowerCase() !== "linux") {
      throw new DockerCliReaderError(
        "Daemon OS platform is unauthorized; Linux container engine strictly required",
        "DAEMON_PLATFORM_UNAUTHORIZED"
      );
    }

    const infoResult = await this._executeCommand(["info", "--format", "{{.ID}}"]);
    if (infoResult.exitCode !== 0) {
      this._classifyFailure(infoResult.stderr, infoResult.exitCode);
    }

    const serverId = validateDockerEngineId(infoResult.stdout);
    const contextInfo = await this.getCurrentContext();

    return Object.freeze({
      serverId,
      serverVersion: server.Version,
      os: server.Os,
      architecture: server.Arch,
      contextName: contextInfo.name,
      endpoint: contextInfo.endpoint,
    });
  }

  // -------------------------------------------------------------------------
  // 3. INSPECT IMAGE
  // -------------------------------------------------------------------------
  async inspectImage(
    tagOrId: string
  ): Promise<{ id: string; repoTags: readonly string[] } | undefined> {
    if (typeof tagOrId !== "string" || tagOrId.trim().length === 0) {
      throw new DockerCliReaderError(
        "Invalid image tag or ID argument",
        "INVALID_ARGUMENT_CHARACTER"
      );
    }

    const cleanTag = tagOrId.trim();
    if (DISALLOWED_COMMAND_VERBS.includes(cleanTag.toLowerCase())) {
      throw new DockerCliReaderError(
        "Mutating or non-allowlisted Docker command verb is prohibited",
        "COMMAND_NOT_ALLOWLISTED"
      );
    }

    if (!ALLOWED_ARG_REGEX.test(cleanTag)) {
      throw new DockerCliReaderError(
        "Invalid image tag or ID argument",
        "INVALID_ARGUMENT_CHARACTER"
      );
    }

    const result = await this._executeCommand([
      "image",
      "inspect",
      cleanTag,
      "--format",
      "{{json .}}",
    ]);

    if (result.exitCode !== 0) {
      if (this._isNotFoundError(result.stderr, cleanTag, "image")) {
        return undefined;
      }
      this._classifyFailure(result.stderr, result.exitCode);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      throw new DockerCliReaderError(
        "Failed to parse Docker image inspect JSON",
        "DOCKER_JSON_PARSE_ERROR"
      );
    }

    if (Array.isArray(parsed) && parsed.length !== 1) {
      throw new DockerCliReaderError(
        "Docker image inspect JSON array must contain exactly one entry",
        "DOCKER_SCHEMA_VALIDATION_ERROR"
      );
    }

    const candidate = Array.isArray(parsed) ? parsed[0] : parsed;
    const validation = dockerImageInspectSchema.safeParse(candidate);
    if (!validation.success) {
      throw new DockerCliReaderError(
        "Docker image inspect JSON failed schema validation",
        "DOCKER_SCHEMA_VALIDATION_ERROR"
      );
    }

    const isDigestRequest = /^sha256:[a-fA-F0-9]{64}$/.test(cleanTag);
    if (isDigestRequest) {
      if (validation.data.Id !== cleanTag) {
        throw new DockerCliReaderError(
          "Image inspection ID does not match requested image digest",
          "IMAGE_IDENTITY_MISMATCH"
        );
      }
    } else if (!validation.data.RepoTags.includes(cleanTag)) {
      throw new DockerCliReaderError(
        "Image inspection RepoTags do not include requested image tag",
        "IMAGE_IDENTITY_MISMATCH"
      );
    }

    return Object.freeze({
      id: validation.data.Id,
      repoTags: Object.freeze([...validation.data.RepoTags]),
    });
  }

  // -------------------------------------------------------------------------
  // 4. FIND CONTAINER BY NAME
  // -------------------------------------------------------------------------
  async findContainerByName(
    name: string
  ): Promise<{ id: string; name: string; running: boolean } | undefined> {
    const cleanName = validateResourceName(name);

    const result = await this._executeCommand([
      "ps",
      "-a",
      "--filter",
      `name=^/${cleanName}$`,
      "--format",
      "{{json .}}",
    ]);

    if (result.exitCode !== 0) {
      this._classifyFailure(result.stderr, result.exitCode);
    }

    const stdoutTrimmed = result.stdout.trim();
    if (stdoutTrimmed.length === 0) {
      return undefined;
    }

    const lines = stdoutTrimmed
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    for (const line of lines) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        throw new DockerCliReaderError(
          "Failed to parse Docker ps line JSON",
          "DOCKER_JSON_PARSE_ERROR"
        );
      }

      const itemParsed = dockerPsItemSchema.safeParse(parsed);
      if (!itemParsed.success) {
        throw new DockerCliReaderError(
          "Docker ps item JSON failed schema validation",
          "DOCKER_SCHEMA_VALIDATION_ERROR"
        );
      }

      const rawNames = itemParsed.data.Names.split(",").map((n) => n.trim().replace(/^\//, ""));
      if (rawNames.includes(cleanName)) {
        const isRunning = itemParsed.data.State.toLowerCase() === "running";
        return Object.freeze({
          id: itemParsed.data.ID,
          name: cleanName,
          running: isRunning,
        });
      }
    }

    return undefined;
  }

  // -------------------------------------------------------------------------
  // 5. INSPECT CONTAINER BY ID
  // -------------------------------------------------------------------------
  async inspectContainerById(containerId: string): Promise<DockerContainerInspection | undefined> {
    const validId = validateContainerId(containerId);

    const result = await this._executeCommand([
      "inspect",
      validId,
      "--format",
      "{{json .}}",
    ]);

    if (result.exitCode !== 0) {
      if (this._isNotFoundError(result.stderr, validId, "container")) {
        return undefined;
      }
      this._classifyFailure(result.stderr, result.exitCode);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      throw new DockerCliReaderError(
        "Failed to parse Docker inspect JSON",
        "DOCKER_JSON_PARSE_ERROR"
      );
    }

    if (Array.isArray(parsed) && parsed.length !== 1) {
      throw new DockerCliReaderError(
        "Docker container inspect JSON array must contain exactly one entry",
        "DOCKER_SCHEMA_VALIDATION_ERROR"
      );
    }

    const candidate = Array.isArray(parsed) ? parsed[0] : parsed;
    const validation = dockerContainerInspectSchema.safeParse(candidate);
    if (!validation.success) {
      throw new DockerCliReaderError(
        "Docker container inspect JSON failed schema validation",
        "DOCKER_SCHEMA_VALIDATION_ERROR"
      );
    }

    const data = validation.data;
    if (data.Id !== validId) {
      throw new DockerCliReaderError(
        "Container inspection ID does not match requested full 64-hex container ID",
        "CONTAINER_ID_MISMATCH"
      );
    }

    const portBindings: {
      readonly hostIp: string;
      readonly hostPort: string;
      readonly containerPort: string;
    }[] = [];
    for (const [containerPort, hostList] of Object.entries(data.NetworkSettings.Ports)) {
      if (Array.isArray(hostList)) {
        for (const binding of hostList) {
          portBindings.push({
            containerPort,
            hostIp: binding.HostIp,
            hostPort: binding.HostPort,
          });
        }
      }
    }

    const mounts: {
      readonly type: string;
      readonly name?: string | undefined;
      readonly source?: string | undefined;
      readonly destination: string;
      readonly rw?: boolean | undefined;
    }[] = [];
    for (const m of data.Mounts) {
      if (m.Type === "volume") {
        mounts.push({
          type: "volume",
          name: m.Name ?? "",
          destination: m.Destination,
          rw: m.RW,
        });
      } else if (m.Type === "bind") {
        mounts.push({
          type: "bind",
          source: m.Source ?? "",
          destination: m.Destination,
          rw: m.RW,
        });
      }
    }

    const cleanContainerName = data.Name.replace(/^\//, "");

    return Object.freeze({
      id: data.Id,
      name: `/${cleanContainerName}`,
      image: data.Config.Image,
      imageId: data.Image,
      running: data.State.Running,
      labels: Object.freeze({ ...data.Config.Labels }),
      portBindings: Object.freeze(portBindings),
      mounts: Object.freeze(mounts),
    });
  }

  // -------------------------------------------------------------------------
  // 6. FIND VOLUME BY NAME
  // -------------------------------------------------------------------------
  async findVolumeByName(name: string): Promise<DockerVolumeInspection | undefined> {
    const cleanName = validateResourceName(name);

    const result = await this._executeCommand([
      "volume",
      "inspect",
      cleanName,
      "--format",
      "{{json .}}",
    ]);

    if (result.exitCode !== 0) {
      if (this._isNotFoundError(result.stderr, cleanName, "volume")) {
        return undefined;
      }
      this._classifyFailure(result.stderr, result.exitCode);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      throw new DockerCliReaderError(
        "Failed to parse Docker volume inspect JSON",
        "DOCKER_JSON_PARSE_ERROR"
      );
    }

    if (Array.isArray(parsed) && parsed.length !== 1) {
      throw new DockerCliReaderError(
        "Docker volume inspect JSON array must contain exactly one entry",
        "DOCKER_SCHEMA_VALIDATION_ERROR"
      );
    }

    const candidate = Array.isArray(parsed) ? parsed[0] : parsed;
    const validation = dockerVolumeInspectSchema.safeParse(candidate);
    if (!validation.success) {
      throw new DockerCliReaderError(
        "Docker volume inspect JSON failed schema validation",
        "DOCKER_SCHEMA_VALIDATION_ERROR"
      );
    }

    if (validation.data.Name !== cleanName) {
      throw new DockerCliReaderError(
        "Volume inspection name does not match requested volume",
        "VOLUME_NAME_MISMATCH"
      );
    }

    const rawLabels = validation.data.Labels;
    const cleanLabels: Readonly<Record<string, string>> | undefined = rawLabels
      ? Object.freeze({ ...rawLabels })
      : undefined;

    return Object.freeze({
      name: validation.data.Name,
      driver: validation.data.Driver,
      labels: cleanLabels,
    });
  }
}

// =========================================================================
// REAL SUBPROCESS TRANSPORT (WITH INJECTABLE RUNNER FOR AUDIT TESTING)
// =========================================================================

function handleExecResult(
  error: (Error & { code?: string | number | null | undefined; killed?: boolean | undefined }) | null,
  stdout: string | Buffer | undefined,
  stderr: string | Buffer | undefined,
  resolve: (res: SubprocessResult) => void,
  reject: (err: Error) => void
): void {
  const stdoutStr =
    typeof stdout === "string" ? stdout : stdout instanceof Buffer ? stdout.toString("utf8") : "";
  const stderrStr =
    typeof stderr === "string" ? stderr : stderr instanceof Buffer ? stderr.toString("utf8") : "";

  if (error) {
    const errCode = error.code;
    const isKilled = error.killed === true;

    if (errCode === "ETIMEDOUT" || (isKilled && !errCode)) {
      const err = new Error("Subprocess execution timed out");
      Object.defineProperty(err, "code", { value: "ETIMEDOUT", configurable: true });
      reject(err);
      return;
    }

    if (errCode === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      const err = new Error("Subprocess stdout maxBuffer exceeded");
      Object.defineProperty(err, "code", {
        value: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
        configurable: true,
      });
      reject(err);
      return;
    }

    if (error.name === "AbortError") {
      const err = new Error("Command execution was aborted");
      err.name = "AbortError";
      reject(err);
      return;
    }

    if (errCode === "ENOENT") {
      const err = new Error("Executable not found");
      Object.defineProperty(err, "code", { value: "ENOENT", configurable: true });
      reject(err);
      return;
    }

    if (errCode === "EACCES") {
      const err = new Error("Executable permission denied");
      Object.defineProperty(err, "code", { value: "EACCES", configurable: true });
      reject(err);
      return;
    }

    if (typeof errCode === "number" && !isKilled) {
      resolve({
        stdout: stdoutStr,
        stderr: stderrStr.length > 0 ? stderrStr : sanitizeErrorMessage(error.message),
        exitCode: errCode,
      });
      return;
    }

    const sanitizedMsg = sanitizeErrorMessage(error.message);
    const genericErr = new Error(sanitizedMsg || "Subprocess execution failed");
    if (errCode !== undefined && errCode !== null) {
      Object.defineProperty(genericErr, "code", { value: errCode, configurable: true });
    }
    reject(genericErr);
    return;
  }

  resolve({
    stdout: stdoutStr,
    stderr: stderrStr,
    exitCode: 0,
  });
}

/**
 * Creates a real child_process.execFile transport for future physical execution phases.
 * Accepts an optional runner function to enable testing failure normalization semantics
 * without physical process execution.
 */
export function createRealExecFileTransport(runner?: ExecFileRunner): SubprocessTransport {
  return {
    async execFile(executable, args, options) {
      if (runner) {
        return new Promise<SubprocessResult>((resolve, reject) => {
          runner(
            executable,
            [...args],
            {
              timeout: options.timeoutMs,
              maxBuffer: options.maxBufferBytes,
              env: {
                NODE_ENV: process.env.NODE_ENV ?? "test",
                ...options.env,
              },
              signal: options.signal,
              shell: false,
              windowsHide: true,
              encoding: "utf8",
            },
            (error, stdout, stderr) => {
              handleExecResult(error, stdout, stderr, resolve, reject);
            }
          );
        });
      }

      const cp = await import("node:child_process");
      return new Promise<SubprocessResult>((resolve, reject) => {
        cp.execFile(
          executable,
          [...args],
          {
            timeout: options.timeoutMs,
            maxBuffer: options.maxBufferBytes,
            env: {
              NODE_ENV: process.env.NODE_ENV ?? "test",
              ...options.env,
            },
            signal: options.signal,
            shell: false,
            windowsHide: true,
            encoding: "utf8",
          },
          (error, stdout, stderr) => {
            handleExecResult(error, stdout, stderr, resolve, reject);
          }
        );
      });
    },
  };
}
