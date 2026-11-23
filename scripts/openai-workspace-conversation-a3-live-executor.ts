import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  OpenAIWorkspaceConversationAdapter,
  type WorkspaceConversationFetchFn,
  type WorkspaceConversationDiagnosticEvent,
  type WorkspaceConversationDiagnosticLogger,
  type SanitizedTransportErrorCode,
} from "../lib/workspace/adapters/openai-workspace-conversation-adapter";
import {
  OPENAI_CHAT_COMPLETIONS_ENDPOINT,
  DEFAULT_MISHARUDEEP_SYSTEM_PROMPT,
  type OpenAIWorkspaceConversationConfig,
} from "../lib/workspace/adapters/openai-workspace-conversation-config";
import { parseWorkspaceConversationKillSwitch } from "../lib/workspace/workspace-conversation-config";
import type {
  WorkspaceConversationDispatchRequest,
  WorkspaceConversationProviderOutcome,
} from "../lib/workspace/workspace-tx2-types";
import type { WorkspaceConversationProviderPayload } from "../lib/workspace/workspace-conversation-orchestrator-types";

// =========================================================================
// SECTION I: IMMUTABLE TRIAL CONSTANTS & SCHEMAS
// =========================================================================

export const A3_TARGET_MODEL = "gpt-4o-mini" as const;
export const A3_MAX_OUTPUT_TOKENS = 150 as const;
export const A3_TIMEOUT_MS = 15000 as const;
export const A3_TEMPERATURE = 0.2 as const;
export const A3_TICKET_ID = "EVII-03-LLM-LIVE-01-A3-LIVE" as const;

export const A3_CANONICAL_SYNTHETIC_MESSAGE =
  "Prueba técnica controlada de conectividad y formato para ensayo A3 Workspace Conversation." as const;

export const A3_REDACTED_PLACEHOLDER = "[REDACTED]" as const;

/**
 * Canonical physical attempt reservation marker path outside the Git repository.
 * Located in the human operator private profile directory.
 */
export const CANONICAL_A3_LIVE_MARKER_DIR = path.join(
  os.homedir(),
  ".buholex"
);
export const CANONICAL_A3_LIVE_MARKER_FILENAME =
  "evii-03-a3-live-trial.attempt.marker";
export const CANONICAL_A3_LIVE_MARKER_PATH = path.join(
  CANONICAL_A3_LIVE_MARKER_DIR,
  CANONICAL_A3_LIVE_MARKER_FILENAME
);

export const DEFAULT_A3_SYNTHETIC_PAYLOAD: WorkspaceConversationProviderPayload = {
  operation: {
    operationId: "a3000001-0001-4001-8001-000000000001",
    subjectId: "a3000002-0002-4002-8002-000000000002",
    conversationId: "a3000003-0003-4003-8003-000000000003",
    turnSequence: 1,
  },
  history: [],
  currentMessage: {
    role: "user",
    content: A3_CANONICAL_SYNTHETIC_MESSAGE,
    turnSequence: 1,
  },
  config: {
    temperature: A3_TEMPERATURE,
  },
  metadata: {
    feature: "workspace_conversation",
    totalHistoryTurns: 0,
    contextCharacters: A3_CANONICAL_SYNTHETIC_MESSAGE.length,
    truncated: false,
  },
};

export const DEFAULT_A3_SYNTHETIC_REQUEST: WorkspaceConversationDispatchRequest = {
  operationId: "a3000001-0001-4001-8001-000000000001",
  subjectId: "a3000002-0002-4002-8002-000000000002",
  payload: DEFAULT_A3_SYNTHETIC_PAYLOAD,
};

// =========================================================================
// SECTION II: DOUBLE-CONTROL GATES EVALUATION
// =========================================================================

export type A3GateStatus =
  | "LIVE_DISABLED"
  | "MISSING_TICKET_AUTHORIZATION"
  | "MISSING_EXPECTED_AUTHORIZATION"
  | "INVALID_TICKET_AUTHORIZATION"
  | "MISSING_API_KEY"
  | "KILL_SWITCH_ACTIVE"
  | "KILL_SWITCH_INVALID"
  | "GATES_SATISFIED";

export interface A3GateEvaluationResult {
  readonly satisfied: boolean;
  readonly status: A3GateStatus;
  readonly reasonCode: string;
}

export interface A3HarnessGateConfig {
  readonly liveIndicator?: string | undefined;
  readonly ticketAuthorization?: string | undefined;
  readonly expectedAuthorizationToken?: string | undefined;
  readonly apiKey?: string | undefined;
}

export function evaluateA3Gates(
  config: A3HarnessGateConfig,
  env: Partial<NodeJS.ProcessEnv> = process.env
): A3GateEvaluationResult {
  // 1. Canonical kill switch validation
  try {
    const isKillSwitchActive = parseWorkspaceConversationKillSwitch(
      env.WORKSPACE_CONVERSATION_KILL_SWITCH
    );
    if (isKillSwitchActive) {
      return {
        satisfied: false,
        status: "KILL_SWITCH_ACTIVE",
        reasonCode: "WORKSPACE_CONVERSATION_KILL_SWITCH_ACTIVE",
      };
    }
  } catch {
    return {
      satisfied: false,
      status: "KILL_SWITCH_INVALID",
      reasonCode: "WORKSPACE_CONVERSATION_KILL_SWITCH_INVALID",
    };
  }

  // 2. Condition A: Live execution indicator exclusive to harness A3
  const liveIndicator =
    config.liveIndicator ?? env.A3_LIVE_EXECUTION_ENABLED?.trim();
  if (liveIndicator !== "ENABLED" && liveIndicator !== "true") {
    return {
      satisfied: false,
      status: "LIVE_DISABLED",
      reasonCode: "A3_LIVE_EXECUTION_DISABLED_BY_DEFAULT",
    };
  }

  // 3. Condition B: Exact human authorization check
  const ticketAuth =
    config.ticketAuthorization ?? env.A3_LIVE_TICKET_AUTHORIZATION?.trim();
  if (!ticketAuth || ticketAuth.length === 0) {
    return {
      satisfied: false,
      status: "MISSING_TICKET_AUTHORIZATION",
      reasonCode: "A3_LIVE_TICKET_AUTHORIZATION_MISSING",
    };
  }

  const expectedAuth =
    config.expectedAuthorizationToken ??
    env.A3_LIVE_EXPECTED_AUTHORIZATION?.trim();
  if (!expectedAuth || expectedAuth.length === 0) {
    return {
      satisfied: false,
      status: "MISSING_EXPECTED_AUTHORIZATION",
      reasonCode: "A3_LIVE_EXPECTED_AUTHORIZATION_MISSING",
    };
  }

  // Strict character-by-character equality (no prefix or ticket-id heuristics)
  if (ticketAuth !== expectedAuth) {
    return {
      satisfied: false,
      status: "INVALID_TICKET_AUTHORIZATION",
      reasonCode: "A3_LIVE_TICKET_AUTHORIZATION_MISMATCH",
    };
  }

  // 4. Credential check: strictly OPENAI_CONVERSATION_API_KEY (no fallback to OPENAI_API_KEY)
  const apiKey = config.apiKey ?? env.OPENAI_CONVERSATION_API_KEY?.trim();
  if (!apiKey || apiKey.length === 0) {
    return {
      satisfied: false,
      status: "MISSING_API_KEY",
      reasonCode: "OPENAI_CONVERSATION_API_KEY_MISSING",
    };
  }

  return {
    satisfied: true,
    status: "GATES_SATISFIED",
    reasonCode: "GATES_SATISFIED",
  };
}

// =========================================================================
// SECTION III: PHYSICAL ATTEMPT RESERVATION ENGINE
// =========================================================================

export type PhysicalReservationStatus =
  | "RESERVATION_ACQUIRED"
  | "MARKER_ALREADY_EXISTS"
  | "INSECURE_PATH_REJECTED"
  | "PARENT_DIRECTORY_UNAVAILABLE"
  | "MARKER_WRITE_FAILED"
  | "MARKER_CLOSE_FAILED"
  | "IO_ERROR";

export interface PhysicalReservationResult {
  /**
   * True ONLY if the marker was atomically created on disk AND writeSync AND closeSync succeeded.
   * If false, dispatch MUST be blocked.
   */
  readonly acquired: boolean;
  /**
   * True if the physical file was created on disk via O_CREAT | O_EXCL.
   * If writeSync or closeSync fails, markerPhysicallyCreated is still true,
   * signifying that the marker file exists on disk and must NEVER be deleted.
   */
  readonly markerPhysicallyCreated: boolean;
  readonly markerPath: string;
  readonly status: PhysicalReservationStatus;
  readonly technicalCode: string;
}

export interface PhysicalReservationIoHooks {
  readonly writeSync?: (fd: number, buffer: Uint8Array) => number;
  readonly closeSync?: (fd: number) => void;
}

export interface PhysicalReservationOptions {
  readonly ticketId?: string | undefined;
  readonly model?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly ioHooks?: PhysicalReservationIoHooks | undefined;
}

/**
 * Validates path security against directory traversal, symlinks, and git repo containment.
 */
function validateMarkerPathSecurity(resolvedPath: string): boolean {
  if (!path.isAbsolute(resolvedPath)) {
    return false;
  }
  if (resolvedPath.includes("..")) {
    return false;
  }

  // Ensure target marker does NOT resolve inside the Git repository
  const repoRoot = path.resolve(process.cwd());
  const relativeToRepo = path.relative(repoRoot, resolvedPath);
  if (!relativeToRepo.startsWith("..") && !path.isAbsolute(relativeToRepo)) {
    // Path resolves inside repository: strictly rejected
    return false;
  }

  // Check parent and ancestor directories for symlinks
  try {
    let currentDir = path.dirname(resolvedPath);
    while (currentDir && currentDir !== path.dirname(currentDir)) {
      if (fs.existsSync(currentDir)) {
        const stat = fs.lstatSync(currentDir);
        if (stat.isSymbolicLink()) {
          return false;
        }
      }
      currentDir = path.dirname(currentDir);
    }

    if (fs.existsSync(resolvedPath)) {
      const targetStat = fs.lstatSync(resolvedPath);
      if (targetStat.isSymbolicLink()) {
        return false;
      }
    }
    return true;
  } catch {
    // Fail-closed on any stat inspection error
    return false;
  }
}

/**
 * Atomically acquires a physical one-shot attempt reservation using O_CREAT | O_EXCL.
 * Never deletes or resets the marker on error, timeout, or success.
 * If writeSync or closeSync fails, the marker is preserved on disk but acquired is set to false.
 */
export function acquirePhysicalAttemptReservation(
  markerPath: string,
  options?: PhysicalReservationOptions
): PhysicalReservationResult {
  const resolved = path.resolve(markerPath);

  if (!validateMarkerPathSecurity(resolved)) {
    return {
      acquired: false,
      markerPhysicallyCreated: false,
      markerPath: resolved,
      status: "INSECURE_PATH_REJECTED",
      technicalCode: "INSECURE_PATH_REJECTED",
    };
  }

  const parentDir = path.dirname(resolved);
  if (!fs.existsSync(parentDir)) {
    try {
      fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    } catch {
      return {
        acquired: false,
        markerPhysicallyCreated: false,
        markerPath: resolved,
        status: "PARENT_DIRECTORY_UNAVAILABLE",
        technicalCode: "PARENT_DIRECTORY_CREATION_FAILED",
      };
    }
  }

  // Atomic exclusive creation: fails with EEXIST if file already exists
  let fd: number;
  try {
    fd = fs.openSync(
      resolved,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
      0o600
    );
  } catch (err: unknown) {
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code: unknown }).code === "EEXIST"
    ) {
      return {
        acquired: false,
        markerPhysicallyCreated: false,
        markerPath: resolved,
        status: "MARKER_ALREADY_EXISTS",
        technicalCode: "MARKER_ALREADY_EXISTS",
      };
    }
    return {
      acquired: false,
      markerPhysicallyCreated: false,
      markerPath: resolved,
      status: "IO_ERROR",
      technicalCode: "MARKER_EXCLUSIVE_OPEN_FAILED",
    };
  }

  // The marker was physically created on disk. Marker file must NEVER be unlinked.
  // Write non-sensitive audit header into marker (NEVER write secrets)
  const writeFn = options?.ioHooks?.writeSync ?? fs.writeSync;
  try {
    const markerContent = JSON.stringify(
      {
        attemptStatus: "ATTEMPT_RESERVED",
        ticketId: options?.ticketId ?? A3_TICKET_ID,
        model: options?.model ?? A3_TARGET_MODEL,
        endpoint: options?.endpoint ?? OPENAI_CHAT_COMPLETIONS_ENDPOINT,
        reservedAt: new Date().toISOString(),
        pid: process.pid,
      },
      null,
      2
    );
    const buffer = Buffer.from(markerContent, "utf8");
    const expectedBytes = buffer.byteLength;
    const bytesWritten = writeFn(fd, buffer);

    // CRITICAL SAFETY REQUIREMENT (A3-LIVE-02-P1):
    // Strict byte-length verification: partial, zero, negative, NaN or non-number writes are treated as failures.
    if (
      typeof bytesWritten !== "number" ||
      Number.isNaN(bytesWritten) ||
      bytesWritten !== expectedBytes ||
      bytesWritten <= 0
    ) {
      try {
        const closeFn = options?.ioHooks?.closeSync ?? fs.closeSync;
        closeFn(fd);
      } catch {
        // Ignore secondary close error
      }
      return {
        acquired: false,
        markerPhysicallyCreated: true,
        markerPath: resolved,
        status: "MARKER_WRITE_FAILED",
        technicalCode: "PHYSICAL_MARKER_WRITE_FAILED",
      };
    }
  } catch {
    // CRITICAL SAFETY REQUIREMENT (R2 / A3-LIVE-02-P1):
    // 1. DO NOT delete the marker file. It remains physically on disk.
    // 2. Safe cleanup of the file descriptor.
    try {
      const closeFn = options?.ioHooks?.closeSync ?? fs.closeSync;
      closeFn(fd);
    } catch {
      // Ignore secondary close error
    }
    // 3. Acquired is FALSE: blocks dispatch, reporting write failure.
    return {
      acquired: false,
      markerPhysicallyCreated: true,
      markerPath: resolved,
      status: "MARKER_WRITE_FAILED",
      technicalCode: "PHYSICAL_MARKER_WRITE_FAILED",
    };
  }

  const closeFn = options?.ioHooks?.closeSync ?? fs.closeSync;
  try {
    closeFn(fd);
  } catch {
    // CRITICAL SAFETY REQUIREMENT (R2):
    // If close fails, do NOT consider the process automatically apt.
    // Preserve marker on disk, acquired is FALSE.
    return {
      acquired: false,
      markerPhysicallyCreated: true,
      markerPath: resolved,
      status: "MARKER_CLOSE_FAILED",
      technicalCode: "PHYSICAL_MARKER_CLOSE_FAILED",
    };
  }

  return {
    acquired: true,
    markerPhysicallyCreated: true,
    markerPath: resolved,
    status: "RESERVATION_ACQUIRED",
    technicalCode: "RESERVATION_ACQUIRED_CLEAN",
  };
}

// =========================================================================
// SECTION IV: RESULTS & DIAGNOSTICS TELEMETRY
// =========================================================================

export type A3ExecutionStage =
  | "EXECUTION_BLOCKED"
  | "ATTEMPT_RESERVED"
  | "REQUEST_DISPATCHED"
  | "RESPONSE_RECEIVED"
  | "UPSTREAM_ERROR"
  | "TIMEOUT"
  | "OUTCOME_INDETERMINATE";

export interface A3ExecutionTelemetry {
  readonly stage: A3ExecutionStage;
  readonly ok: boolean;
  readonly gateStatus: A3GateStatus;
  readonly reservationStatus?: PhysicalReservationStatus | undefined;
  readonly markerPath?: string | undefined;
  readonly model: typeof A3_TARGET_MODEL;
  readonly endpoint: string;
  readonly maxTokens: typeof A3_MAX_OUTPUT_TOKENS;
  readonly timeoutMs: typeof A3_TIMEOUT_MS;
  readonly attemptCount: 1;
  readonly retryCount: 0;
  readonly elapsedMs: number;
  readonly httpStatus?: number | undefined;
  readonly usage?:
    | {
        readonly promptTokens?: number | undefined;
        readonly completionTokens?: number | undefined;
        readonly totalTokens?: number | undefined;
      }
    | undefined;
  readonly failureClass?: string | undefined;
  readonly responseContractValid: boolean;
  readonly technicalCode?: string | undefined;
  readonly transportTechnicalCode?: SanitizedTransportErrorCode | undefined;
}

// =========================================================================
// SECTION V: SEPARATED EXECUTOR ARCHITECTURE
// =========================================================================

export abstract class OpenAIA3ExecutorCore {
  readonly #gateConfig: A3HarnessGateConfig;
  readonly #markerPath: string;
  readonly #diagnosticEvents: WorkspaceConversationDiagnosticEvent[] = [];
  #dispatched = false;

  constructor(gateConfig: A3HarnessGateConfig, markerPath: string) {
    this.#gateConfig = gateConfig;
    this.#markerPath = markerPath;
  }

  protected abstract getTransport(): WorkspaceConversationFetchFn;

  protected getReservationIoHooks(): PhysicalReservationIoHooks | undefined {
    return undefined;
  }

  isDispatched(): boolean {
    return this.#dispatched;
  }

  getDiagnosticEvents(): readonly WorkspaceConversationDiagnosticEvent[] {
    return this.#diagnosticEvents;
  }

  async execute(): Promise<A3ExecutionTelemetry> {
    const startTime = performance.now();

    if (this.#dispatched) {
      throw new Error("A3_EXECUTOR_ALREADY_DISPATCHED");
    }

    // 1. Evaluate gates before touching filesystem or network
    const gateResult = evaluateA3Gates(this.#gateConfig);
    if (!gateResult.satisfied) {
      const elapsedMs = Math.max(0, Math.round(performance.now() - startTime));
      return {
        stage: "EXECUTION_BLOCKED",
        ok: false,
        gateStatus: gateResult.status,
        model: A3_TARGET_MODEL,
        endpoint: OPENAI_CHAT_COMPLETIONS_ENDPOINT,
        maxTokens: A3_MAX_OUTPUT_TOKENS,
        timeoutMs: A3_TIMEOUT_MS,
        attemptCount: 1,
        retryCount: 0,
        elapsedMs,
        responseContractValid: false,
        technicalCode: gateResult.reasonCode,
      };
    }

    // 2. Acquire physical attempt reservation BEFORE any network call
    const reservation = acquirePhysicalAttemptReservation(this.#markerPath, {
      ticketId: A3_TICKET_ID,
      model: A3_TARGET_MODEL,
      endpoint: OPENAI_CHAT_COMPLETIONS_ENDPOINT,
      ioHooks: this.getReservationIoHooks(),
    });

    if (!reservation.acquired) {
      const elapsedMs = Math.max(0, Math.round(performance.now() - startTime));
      return {
        stage: "EXECUTION_BLOCKED",
        ok: false,
        gateStatus: "GATES_SATISFIED",
        reservationStatus: reservation.status,
        markerPath: reservation.markerPath,
        model: A3_TARGET_MODEL,
        endpoint: OPENAI_CHAT_COMPLETIONS_ENDPOINT,
        maxTokens: A3_MAX_OUTPUT_TOKENS,
        timeoutMs: A3_TIMEOUT_MS,
        attemptCount: 1,
        retryCount: 0,
        elapsedMs,
        responseContractValid: false,
        technicalCode: reservation.technicalCode,
      };
    }

    this.#dispatched = true;

    // 3. Configure production adapter
    const apiKey =
      this.#gateConfig.apiKey ?? process.env.OPENAI_CONVERSATION_API_KEY ?? "";

    const diagnosticLogger: WorkspaceConversationDiagnosticLogger = {
      log: (event: WorkspaceConversationDiagnosticEvent): void => {
        this.#diagnosticEvents.push(event);
      },
    };

    const config: OpenAIWorkspaceConversationConfig = {
      apiKey,
      model: A3_TARGET_MODEL,
      maxTokens: A3_MAX_OUTPUT_TOKENS,
      timeoutMs: A3_TIMEOUT_MS,
      temperature: A3_TEMPERATURE,
      systemPrompt: DEFAULT_MISHARUDEEP_SYSTEM_PROMPT,
    };

    const adapter = new OpenAIWorkspaceConversationAdapter({
      config,
      logger: diagnosticLogger,
      fetchFn: this.getTransport(),
    });

    const request = DEFAULT_A3_SYNTHETIC_REQUEST;

    let outcome: WorkspaceConversationProviderOutcome;
    try {
      outcome = await adapter.dispatchWorkspaceConversation(request);
    } catch {
      const elapsedMs = Math.max(0, Math.round(performance.now() - startTime));
      return {
        stage: "OUTCOME_INDETERMINATE",
        ok: false,
        gateStatus: "GATES_SATISFIED",
        reservationStatus: "RESERVATION_ACQUIRED",
        markerPath: this.#markerPath,
        model: A3_TARGET_MODEL,
        endpoint: OPENAI_CHAT_COMPLETIONS_ENDPOINT,
        maxTokens: A3_MAX_OUTPUT_TOKENS,
        timeoutMs: A3_TIMEOUT_MS,
        attemptCount: 1,
        retryCount: 0,
        elapsedMs,
        responseContractValid: false,
        failureClass: "unexpected_adapter_exception",
        technicalCode: "OUTCOME_INDETERMINATE_UNEXPECTED_ERROR",
      };
    }

    const elapsedMs = Math.max(0, Math.round(performance.now() - startTime));
    const lastDiagnostic =
      this.#diagnosticEvents[this.#diagnosticEvents.length - 1];
    const upstreamStatus = lastDiagnostic?.upstreamStatus;
    const failureClass = lastDiagnostic?.failureClass;

    if (!outcome.ok) {
      const stage: A3ExecutionStage =
        outcome.code === "provider_timeout" ? "TIMEOUT" : "UPSTREAM_ERROR";

      const transportTechnicalCode =
        outcome.code === "provider_transport_error" && lastDiagnostic?.technicalCode
          ? lastDiagnostic.technicalCode
          : undefined;

      return {
        stage,
        ok: false,
        gateStatus: "GATES_SATISFIED",
        reservationStatus: "RESERVATION_ACQUIRED",
        markerPath: this.#markerPath,
        model: A3_TARGET_MODEL,
        endpoint: OPENAI_CHAT_COMPLETIONS_ENDPOINT,
        maxTokens: A3_MAX_OUTPUT_TOKENS,
        timeoutMs: A3_TIMEOUT_MS,
        attemptCount: 1,
        retryCount: 0,
        elapsedMs,
        httpStatus: upstreamStatus,
        failureClass: failureClass ?? outcome.code,
        responseContractValid: false,
        technicalCode: outcome.code,
        ...(transportTechnicalCode !== undefined ? { transportTechnicalCode } : {}),
      };
    }

    // 4. Validate response contract strictly
    const raw = outcome.rawResponse;
    let contractValid = false;
    let usage: A3ExecutionTelemetry["usage"];

    if (typeof raw === "object" && raw !== null) {
      const rec = raw as Record<string, unknown>;
      const assistantText = rec["assistantText"];
      const providerModel = rec["providerModel"];

      if (
        typeof assistantText === "string" &&
        assistantText.length > 0 &&
        typeof providerModel === "object" &&
        providerModel !== null &&
        (providerModel as Record<string, unknown>)["model"] === A3_TARGET_MODEL
      ) {
        contractValid = true;
      }

      if (typeof rec["usage"] === "object" && rec["usage"] !== null) {
        const u = rec["usage"] as Record<string, unknown>;
        usage = {
          promptTokens:
            typeof u["promptTokens"] === "number" ? u["promptTokens"] : undefined,
          completionTokens:
            typeof u["completionTokens"] === "number"
              ? u["completionTokens"]
              : undefined,
          totalTokens:
            typeof u["totalTokens"] === "number" ? u["totalTokens"] : undefined,
        };
      }
    }

    return {
      stage: contractValid ? "RESPONSE_RECEIVED" : "OUTCOME_INDETERMINATE",
      ok: contractValid,
      gateStatus: "GATES_SATISFIED",
      reservationStatus: "RESERVATION_ACQUIRED",
      markerPath: this.#markerPath,
      model: A3_TARGET_MODEL,
      endpoint: OPENAI_CHAT_COMPLETIONS_ENDPOINT,
      maxTokens: A3_MAX_OUTPUT_TOKENS,
      timeoutMs: A3_TIMEOUT_MS,
      attemptCount: 1,
      retryCount: 0,
      elapsedMs,
      httpStatus: upstreamStatus ?? 200,
      usage,
      responseContractValid: contractValid,
      technicalCode: contractValid
        ? "RESPONSE_CONTRACT_VALID"
        : "RESPONSE_CONTRACT_INVALID",
    };
  }
}

/**
 * Operational Live CLI Runner.
 * Invariably binds to CANONICAL_A3_LIVE_MARKER_PATH and globalThis.fetch.
 * Strictly does not accept custom transport or arbitrary marker paths.
 */
export class OpenAIA3LiveCliRunner extends OpenAIA3ExecutorCore {
  constructor(gateConfig: A3HarnessGateConfig) {
    super(gateConfig, CANONICAL_A3_LIVE_MARKER_PATH);
  }

  protected override getTransport(): WorkspaceConversationFetchFn {
    return globalThis.fetch;
  }
}

/**
 * Offline Test Runner.
 * Dedicated strictly to automated offline testing; requires a simulated transport function.
 */
export class OpenAIA3OfflineTestRunner extends OpenAIA3ExecutorCore {
  readonly #simulatedFetch: WorkspaceConversationFetchFn;
  readonly #ioHooks?: PhysicalReservationIoHooks | undefined;

  constructor(
    gateConfig: A3HarnessGateConfig,
    testMarkerPath: string,
    simulatedFetch: WorkspaceConversationFetchFn,
    options: { readonly ioHooks?: PhysicalReservationIoHooks | undefined } = {}
  ) {
    super(gateConfig, testMarkerPath);
    this.#simulatedFetch = simulatedFetch;
    this.#ioHooks = options.ioHooks;
  }

  protected override getTransport(): WorkspaceConversationFetchFn {
    return this.#simulatedFetch;
  }

  protected override getReservationIoHooks(): PhysicalReservationIoHooks | undefined {
    return this.#ioHooks;
  }
}

// =========================================================================
// SECTION VI: CLI ENTRY POINT & INERT MODULE GUARD
// =========================================================================

/**
 * Determines whether the script was invoked directly as the process entrypoint.
 * Performs strict normalized path resolution and canonical realpath comparison.
 * Never relies on basename or suffix matching.
 */
export function isDirectCliInvocation(
  argv1: string | undefined,
  currentModuleUrl: string = import.meta.url
): boolean {
  if (!argv1 || typeof argv1 !== "string" || argv1.trim().length === 0) {
    return false;
  }

  try {
    const currentScriptPath = path.resolve(fileURLToPath(currentModuleUrl));
    const invokedScriptPath = path.resolve(argv1);

    // 1. Normalized path comparison (case-insensitive on Windows)
    const normalizedCurrent = path.normalize(currentScriptPath).toLowerCase();
    const normalizedInvoked = path.normalize(invokedScriptPath).toLowerCase();

    if (normalizedCurrent === normalizedInvoked) {
      return true;
    }

    // 2. Realpath comparison if files exist on disk (resolves symlinks, 8.3 short names, etc.)
    if (fs.existsSync(currentScriptPath) && fs.existsSync(invokedScriptPath)) {
      const realCurrent = fs.realpathSync(currentScriptPath).toLowerCase();
      const realInvoked = fs.realpathSync(invokedScriptPath).toLowerCase();
      if (realCurrent === realInvoked) {
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
}

export async function runA3LiveCli(
  env: Partial<NodeJS.ProcessEnv> = process.env,
  options?: {
    readonly stdout?: (text: string) => void;
    readonly stderr?: (text: string) => void;
  }
): Promise<number> {
  const runner = new OpenAIA3LiveCliRunner({
    liveIndicator: env.A3_LIVE_EXECUTION_ENABLED,
    ticketAuthorization: env.A3_LIVE_TICKET_AUTHORIZATION,
    expectedAuthorizationToken: env.A3_LIVE_EXPECTED_AUTHORIZATION,
    apiKey: env.OPENAI_CONVERSATION_API_KEY,
  });

  const result = await runner.execute();
  const serialized = JSON.stringify(result, null, 2);

  const out = options?.stdout ?? ((t: string) => process.stdout.write(t));
  const err = options?.stderr ?? ((t: string) => process.stderr.write(t));

  if (!result.ok) {
    err(`[A3_LIVE_EXECUTOR_FAILURE]\n${serialized}\n`);
    return 1;
  }

  out(`[A3_LIVE_EXECUTOR_SUCCESS]\n${serialized}\n`);
  return 0;
}

// ESM Entrypoint Auto-execution guard
if (typeof process !== "undefined" && isDirectCliInvocation(process.argv?.[1])) {
  void runA3LiveCli()
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      process.exitCode = 1;
    });
}
