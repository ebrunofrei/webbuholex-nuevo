import {
  OpenAIWorkspaceConversationAdapter,
  type WorkspaceConversationFetchFn,
  type WorkspaceConversationDiagnosticEvent,
  type WorkspaceConversationDiagnosticLogger,
} from "@/lib/workspace/adapters/openai-workspace-conversation-adapter";
import {
  OPENAI_CHAT_COMPLETIONS_ENDPOINT,
  DEFAULT_MISHARUDEEP_SYSTEM_PROMPT,
  type OpenAIWorkspaceConversationConfig,
} from "@/lib/workspace/adapters/openai-workspace-conversation-config";
import { parseWorkspaceConversationKillSwitch } from "@/lib/workspace/workspace-conversation-config";
import type {
  WorkspaceConversationDispatchRequest,
  WorkspaceConversationProviderOutcome,
} from "@/lib/workspace/workspace-tx2-types";
import type { WorkspaceConversationProviderPayload } from "@/lib/workspace/workspace-conversation-orchestrator-types";

export const A3_TARGET_MODEL = "gpt-4o-mini" as const;
export const A3_MAX_OUTPUT_TOKENS = 150 as const;
export const A3_TIMEOUT_MS = 15000 as const;
export const A3_TICKET_ID = "EVII-03-LLM-LIVE-01-A3" as const;

export const A3_CANONICAL_SYNTHETIC_MESSAGE =
  "Prueba técnica controlada de conectividad y formato para ensayo A3 Workspace Conversation." as const;

export const A3_REDACTED_AUTHORIZATION_PLACEHOLDER = "[REDACTED]" as const;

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
    temperature: 0.2,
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
  readonly reason: string;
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
  // 1. Canonical kill switch validation (reusing parseWorkspaceConversationKillSwitch)
  try {
    const isKillSwitchActive = parseWorkspaceConversationKillSwitch(
      env.WORKSPACE_CONVERSATION_KILL_SWITCH
    );
    if (isKillSwitchActive) {
      return {
        satisfied: false,
        status: "KILL_SWITCH_ACTIVE",
        reason:
          "WORKSPACE_CONVERSATION_KILL_SWITCH is active; all external dispatches are blocked.",
      };
    }
  } catch {
    // Unrecognized or invalid kill switch values fail closed (EVII-03-LLM-LIVE-01-A3-PREP-R1)
    return {
      satisfied: false,
      status: "KILL_SWITCH_INVALID",
      reason:
        "WORKSPACE_CONVERSATION_KILL_SWITCH value is invalid; fails closed.",
    };
  }

  // 2. Condition A: Live execution indicator exclusive to harness A3
  const liveIndicator =
    config.liveIndicator ?? env.A3_LIVE_EXECUTION_ENABLED?.trim();
  if (liveIndicator !== "ENABLED" && liveIndicator !== "true") {
    return {
      satisfied: false,
      status: "LIVE_DISABLED",
      reason:
        "Live execution indicator is disabled (A3_LIVE_EXECUTION_ENABLED is not 'ENABLED' or 'true').",
    };
  }

  // 3. Condition B: Exact authorization check
  const ticketAuth =
    config.ticketAuthorization ?? env.A3_LIVE_TICKET_AUTHORIZATION?.trim();
  if (!ticketAuth || ticketAuth.length === 0) {
    return {
      satisfied: false,
      status: "MISSING_TICKET_AUTHORIZATION",
      reason:
        "Specific A3 ticket authorization is missing (A3_LIVE_TICKET_AUTHORIZATION is not set).",
    };
  }

  const expectedAuth =
    config.expectedAuthorizationToken ??
    env.A3_LIVE_EXPECTED_AUTHORIZATION?.trim();
  if (!expectedAuth || expectedAuth.length === 0) {
    return {
      satisfied: false,
      status: "MISSING_EXPECTED_AUTHORIZATION",
      reason:
        "Expected authorization token is not configured or is empty; fails closed.",
    };
  }

  // Exact equality validation ONLY (no prefix or ticket-id heuristics per A3-PREP-R1)
  if (ticketAuth !== expectedAuth) {
    return {
      satisfied: false,
      status: "INVALID_TICKET_AUTHORIZATION",
      reason:
        "Provided ticket authorization token does not match the exact expected authorization.",
    };
  }

  // 4. Credential check: strictly OPENAI_CONVERSATION_API_KEY (no fallback to OPENAI_API_KEY)
  const apiKey = config.apiKey ?? env.OPENAI_CONVERSATION_API_KEY?.trim();
  if (!apiKey || apiKey.length === 0) {
    return {
      satisfied: false,
      status: "MISSING_API_KEY",
      reason:
        "OPENAI_CONVERSATION_API_KEY is missing or empty. Fallback to other keys is strictly prohibited.",
    };
  }

  return {
    satisfied: true,
    status: "GATES_SATISFIED",
    reason:
      "All independent gates (live indicator, exact ticket authorization, and API key) are satisfied.",
  };
}

export interface A3CapturedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly rawBody: string;
  readonly parsedBody: Readonly<Record<string, unknown>> | null;
  readonly hadAuthorizationHeader: boolean;
}

export interface A3SimulatedFetchOptions {
  readonly responseStatus?: number | undefined;
  readonly responseBodyText?: string | undefined;
  readonly assistantContent?: string | undefined;
  readonly promptTokens?: number | undefined;
  readonly completionTokens?: number | undefined;
  readonly totalTokens?: number | undefined;
  readonly simulateNetworkError?: boolean | undefined;
  readonly simulateTimeout?: boolean | undefined;
}

function extractSanitizedHeaders(
  headers: HeadersInit | undefined
): {
  readonly sanitizedHeaders: Record<string, string>;
  readonly hadAuthorizationHeader: boolean;
} {
  const rawHeaders: Record<string, string> = {};
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      rawHeaders[key.toLowerCase()] = value;
    });
  } else if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      if (typeof key === "string" && typeof value === "string") {
        rawHeaders[key.toLowerCase()] = value;
      }
    }
  } else if (typeof headers === "object" && headers !== null) {
    for (const [key, value] of Object.entries(headers)) {
      if (typeof value === "string") {
        rawHeaders[key.toLowerCase()] = value;
      }
    }
  }

  let hadAuthorizationHeader = false;
  const sanitizedHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (key.toLowerCase() === "authorization") {
      hadAuthorizationHeader = true;
      sanitizedHeaders[key] = A3_REDACTED_AUTHORIZATION_PLACEHOLDER;
    } else {
      sanitizedHeaders[key] = value;
    }
  }

  return { sanitizedHeaders, hadAuthorizationHeader };
}

function parseJsonSafely(jsonString: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(jsonString);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export function createA3SimulatedFetch(
  options?: A3SimulatedFetchOptions | undefined
): {
  readonly fetchFn: WorkspaceConversationFetchFn;
  readonly getCapturedRequests: () => readonly A3CapturedRequest[];
  readonly getCallCount: () => number;
} {
  const capturedRequests: A3CapturedRequest[] = [];

  const fetchFn: WorkspaceConversationFetchFn = async (
    input: string | URL | Request,
    init?: RequestInit
  ): Promise<Response> => {
    const urlString =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const method = init?.method ?? "POST";
    const rawBody = typeof init?.body === "string" ? init.body : "";
    const parsedBody = rawBody ? parseJsonSafely(rawBody) : null;
    const { sanitizedHeaders, hadAuthorizationHeader } = extractSanitizedHeaders(
      init?.headers
    );

    capturedRequests.push({
      url: urlString,
      method,
      headers: sanitizedHeaders,
      rawBody,
      parsedBody,
      hadAuthorizationHeader,
    });

    if (options?.simulateNetworkError) {
      throw new Error("Simulated network transport error (offline trial mode)");
    }

    if (options?.simulateTimeout) {
      const timeoutAbort = new Error("The operation was aborted due to timeout");
      timeoutAbort.name = "AbortError";
      throw timeoutAbort;
    }

    const status = options?.responseStatus ?? 200;

    if (options?.responseBodyText !== undefined) {
      return new Response(options.responseBodyText, {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }

    const defaultResponseBody = JSON.stringify({
      id: "chatcmpl-a3-synthetictest-001",
      object: "chat.completion",
      created: 1732290000,
      model: A3_TARGET_MODEL,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              options?.assistantContent ??
              "Confirmación técnica A3: Ensayo ejecutado en modo preparatorio controlado.",
          },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: options?.promptTokens ?? 24,
        completion_tokens: options?.completionTokens ?? 12,
        total_tokens: options?.totalTokens ?? 36,
      },
    });

    return new Response(defaultResponseBody, {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };

  return {
    fetchFn,
    getCapturedRequests: () => capturedRequests,
    getCallCount: () => capturedRequests.length,
  };
}

export interface A3ProcessReservation {
  isClaimed(): boolean;
  claim(): void;
}

class DefaultProcessReservation implements A3ProcessReservation {
  #claimed = false;

  isClaimed(): boolean {
    return this.#claimed;
  }

  claim(): void {
    if (this.#claimed) {
      throw new Error(
        "A3_PROCESS_DISPATCH_RESERVATION_EXHAUSTED: A trial dispatch has already been claimed or executed within this process. Only one dispatch per process is permitted."
      );
    }
    this.#claimed = true;
  }
}

// Module-level shared reservation across all harness instances in the same process
const sharedProcessReservation = new DefaultProcessReservation();

export const A3_TEST_ISOLATION_HANDLE = Symbol("A3_TEST_ISOLATION_HANDLE");

export function createIsolatedTestReservation(
  securityToken: typeof A3_TEST_ISOLATION_HANDLE
): A3ProcessReservation {
  if (process.env.NODE_ENV !== "test") {
    throw new Error(
      "createIsolatedTestReservation is strictly prohibited outside of automated testing (NODE_ENV !== 'test')."
    );
  }
  if (securityToken !== A3_TEST_ISOLATION_HANDLE) {
    throw new Error("Invalid security token for test reservation.");
  }
  return new DefaultProcessReservation();
}

export interface A3TrialExecutionResult {
  readonly ok: boolean;
  readonly gateStatus: A3GateStatus;
  readonly operationId?: string | undefined;
  readonly model?: typeof A3_TARGET_MODEL | undefined;
  readonly maxTokens?: typeof A3_MAX_OUTPUT_TOKENS | undefined;
  readonly timeoutMs?: typeof A3_TIMEOUT_MS | undefined;
  readonly elapsedMs?: number | undefined;
  readonly retryCount?: 0 | undefined;
  readonly endpoint?: string | undefined;
  readonly outcome?: WorkspaceConversationProviderOutcome | undefined;
  readonly diagnosticEvents?: readonly WorkspaceConversationDiagnosticEvent[] | undefined;
  readonly capturedRequests?: readonly A3CapturedRequest[] | undefined;
  readonly reason?: string | undefined;
}

export interface A3HarnessOptions {
  readonly gateConfig?: A3HarnessGateConfig | undefined;
  readonly simulatedTransportOptions?: A3SimulatedFetchOptions | undefined;
  readonly _testProcessReservation?: A3ProcessReservation | undefined;
}

export class OpenAIWorkspaceConversationA3LiveHarness {
  readonly #gateConfig: A3HarnessGateConfig;
  readonly #simulatedTransport: ReturnType<typeof createA3SimulatedFetch>;
  readonly #reservation: A3ProcessReservation;
  readonly #diagnosticEvents: WorkspaceConversationDiagnosticEvent[] = [];
  #adapter?: OpenAIWorkspaceConversationAdapter | undefined;

  constructor(options?: A3HarnessOptions | undefined) {
    this.#gateConfig = options?.gateConfig ?? {};

    // A3-PREP-R1: Closed offline simulated transport exclusively (no fallback to globalThis.fetch)
    this.#simulatedTransport = createA3SimulatedFetch(
      options?.simulatedTransportOptions
    );

    // Process-level dispatch reservation binding
    if (options?._testProcessReservation) {
      if (process.env.NODE_ENV !== "test") {
        throw new Error(
          "Test reservation injection is strictly prohibited outside of NODE_ENV=test."
        );
      }
      this.#reservation = options._testProcessReservation;
    } else {
      this.#reservation = sharedProcessReservation;
    }
  }

  checkGates(): A3GateEvaluationResult {
    return evaluateA3Gates(this.#gateConfig);
  }

  isDispatched(): boolean {
    return this.#reservation.isClaimed();
  }

  getDiagnosticEvents(): readonly WorkspaceConversationDiagnosticEvent[] {
    return this.#diagnosticEvents;
  }

  getCapturedRequests(): readonly A3CapturedRequest[] {
    return this.#simulatedTransport.getCapturedRequests();
  }

  async executeTrial(): Promise<A3TrialExecutionResult> {
    // 1. Evaluate double-control gates
    const gateResult = evaluateA3Gates(this.#gateConfig);
    if (!gateResult.satisfied) {
      return {
        ok: false,
        gateStatus: gateResult.status,
        reason: gateResult.reason,
      };
    }

    // 2. ATOMICALLY claim process-level dispatch reservation BEFORE calling the adapter
    // Synchronous execution before any await guarantees atomic reservation within the event loop
    this.#reservation.claim();

    // 3. Configure production adapter ONLY when gates are satisfied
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
      temperature: 0.2,
      systemPrompt: DEFAULT_MISHARUDEEP_SYSTEM_PROMPT,
    };

    // A3-PREP-R1: Always uses internal simulated transport
    this.#adapter = new OpenAIWorkspaceConversationAdapter({
      config,
      logger: diagnosticLogger,
      fetchFn: this.#simulatedTransport.fetchFn,
    });

    // Enforce fixed approved canonical synthetic message (no arbitrary request override)
    const request = DEFAULT_A3_SYNTHETIC_REQUEST;
    const startTime = performance.now();

    let outcome: WorkspaceConversationProviderOutcome;
    try {
      outcome = await this.#adapter.dispatchWorkspaceConversation(request);
    } catch (err: unknown) {
      // Reservation remains consumed even on unexpected error
      throw err;
    }

    const elapsedMs = Math.max(0, Math.round(performance.now() - startTime));

    return {
      ok: outcome.ok,
      gateStatus: "GATES_SATISFIED",
      operationId: request.operationId,
      model: A3_TARGET_MODEL,
      maxTokens: A3_MAX_OUTPUT_TOKENS,
      timeoutMs: A3_TIMEOUT_MS,
      elapsedMs,
      retryCount: 0,
      endpoint: OPENAI_CHAT_COMPLETIONS_ENDPOINT,
      outcome,
      diagnosticEvents: this.#diagnosticEvents,
      capturedRequests: this.#simulatedTransport.getCapturedRequests(),
    };
  }
}
