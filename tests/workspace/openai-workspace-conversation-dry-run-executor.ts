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
import type {
  WorkspaceConversationDispatchRequest,
  WorkspaceConversationProviderOutcome,
} from "@/lib/workspace/workspace-tx2-types";
import type { WorkspaceConversationProviderPayload } from "@/lib/workspace/workspace-conversation-orchestrator-types";

export const DRY_RUN_TARGET_MODEL = "gpt-4o-mini" as const;
export const DRY_RUN_MAX_TOKENS = 150 as const;
export const DRY_RUN_TIMEOUT_MS = 15000 as const;
export const DRY_RUN_SYNTHETIC_API_KEY = "sk-dryrun-synthetic-test-key-0123456789abcdef" as const;
export const REDACTED_AUTHORIZATION_PLACEHOLDER = "[REDACTED]" as const;

export const DEFAULT_DRY_RUN_SYNTHETIC_PAYLOAD: WorkspaceConversationProviderPayload = {
  operation: {
    operationId: "d0000001-0001-4001-8001-000000000001",
    subjectId: "d0000002-0002-4002-8002-000000000002",
    conversationId: "d0000003-0003-4003-8003-000000000003",
    turnSequence: 1,
  },
  history: [],
  currentMessage: {
    role: "user",
    content: "Prueba técnica sintética de conectividad offline para Workspace Conversation.",
    turnSequence: 1,
  },
  config: {
    temperature: 0.2,
  },
  metadata: {
    feature: "workspace_conversation",
    totalHistoryTurns: 0,
    contextCharacters: 73,
    truncated: false,
  },
};

export const DEFAULT_DRY_RUN_SYNTHETIC_REQUEST: WorkspaceConversationDispatchRequest = {
  operationId: "d0000001-0001-4001-8001-000000000001",
  subjectId: "d0000002-0002-4002-8002-000000000002",
  payload: DEFAULT_DRY_RUN_SYNTHETIC_PAYLOAD,
};

export interface CapturedSimulatedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly rawBody: string;
  readonly parsedBody: Readonly<Record<string, unknown>> | null;
  readonly hadAuthorizationHeader: boolean;
}

export interface SimulatedTransportOptions {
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
      sanitizedHeaders[key] = REDACTED_AUTHORIZATION_PLACEHOLDER;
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

export function createDryRunSimulatedFetch(
  options?: SimulatedTransportOptions | undefined
): {
  readonly fetchFn: WorkspaceConversationFetchFn;
  readonly getCapturedRequests: () => readonly CapturedSimulatedRequest[];
  readonly getCallCount: () => number;
} {
  const capturedRequests: CapturedSimulatedRequest[] = [];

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
      throw new Error("Simulated network transport error (offline dry run)");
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
      id: "chatcmpl-dryrun-synthetictest-001",
      object: "chat.completion",
      created: 1732288000,
      model: DRY_RUN_TARGET_MODEL,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              options?.assistantContent ??
              "Confirmación técnica: Ensayo sintético ejecutado exitosamente en modo DRY RUN sin efectos secundarios.",
          },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: options?.promptTokens ?? 28,
        completion_tokens: options?.completionTokens ?? 14,
        total_tokens: options?.totalTokens ?? 42,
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

export interface DryRunExecutionResult {
  readonly ok: boolean;
  readonly operationId: string;
  readonly model: typeof DRY_RUN_TARGET_MODEL;
  readonly maxTokens: typeof DRY_RUN_MAX_TOKENS;
  readonly timeoutMs: typeof DRY_RUN_TIMEOUT_MS;
  readonly elapsedMs: number;
  readonly retryCount: 0;
  readonly simulatedCallCount: number;
  readonly realHttpCallsCount: 0;
  readonly endpoint: string;
  readonly outcome: WorkspaceConversationProviderOutcome;
  readonly diagnosticEvents: readonly WorkspaceConversationDiagnosticEvent[];
  readonly capturedRequests: readonly CapturedSimulatedRequest[];
}

export interface DryRunExecutorOptions {
  readonly simulatedTransportOptions?: SimulatedTransportOptions | undefined;
}

export class OpenAIWorkspaceConversationDryRunExecutor {
  readonly #adapter: OpenAIWorkspaceConversationAdapter;
  readonly #diagnosticEvents: WorkspaceConversationDiagnosticEvent[] = [];
  readonly #getCapturedRequests: () => readonly CapturedSimulatedRequest[];
  readonly #getCallCount: () => number;
  #hasDispatched = false;

  constructor(options?: DryRunExecutorOptions | undefined) {
    const diagnosticLogger: WorkspaceConversationDiagnosticLogger = {
      log: (event: WorkspaceConversationDiagnosticEvent): void => {
        this.#diagnosticEvents.push(event);
      },
    };

    // EVII-03-LLM-LIVE-01-A2-R1: Always instantiate closed offline simulated transport
    // No arbitrary or custom fetch functions permitted
    const simulatedTransport = createDryRunSimulatedFetch(
      options?.simulatedTransportOptions
    );
    this.#getCapturedRequests = simulatedTransport.getCapturedRequests;
    this.#getCallCount = simulatedTransport.getCallCount;

    const config: OpenAIWorkspaceConversationConfig = {
      apiKey: DRY_RUN_SYNTHETIC_API_KEY,
      model: DRY_RUN_TARGET_MODEL,
      maxTokens: DRY_RUN_MAX_TOKENS,
      timeoutMs: DRY_RUN_TIMEOUT_MS,
      temperature: 0.2,
      systemPrompt: DEFAULT_MISHARUDEEP_SYSTEM_PROMPT,
    };

    this.#adapter = new OpenAIWorkspaceConversationAdapter({
      config,
      logger: diagnosticLogger,
      fetchFn: simulatedTransport.fetchFn,
    });
  }

  isDispatched(): boolean {
    return this.#hasDispatched;
  }

  getDispatchedCount(): number {
    return this.#hasDispatched ? 1 : 0;
  }

  getDiagnosticEvents(): readonly WorkspaceConversationDiagnosticEvent[] {
    return this.#diagnosticEvents;
  }

  getCapturedRequests(): readonly CapturedSimulatedRequest[] {
    return this.#getCapturedRequests();
  }

  async executeDryRun(
    requestOverride?: WorkspaceConversationDispatchRequest | undefined
  ): Promise<DryRunExecutionResult> {
    if (this.#hasDispatched) {
      throw new Error(
        "MAX_DISPATCH_COUNT_EXCEEDED: At most 1 dispatch is permitted by the isolated dry-run executor."
      );
    }

    // Single-use execution guard established BEFORE invoking provider boundary (A2-R1)
    this.#hasDispatched = true;
    const request = requestOverride ?? DEFAULT_DRY_RUN_SYNTHETIC_REQUEST;
    const startTime = performance.now();

    let outcome: WorkspaceConversationProviderOutcome;
    try {
      outcome = await this.#adapter.dispatchWorkspaceConversation(request);
    } catch (error: unknown) {
      // Guard remains established even on unexpected adapter throw
      throw error;
    }
    const elapsedMs = Math.max(0, Math.round(performance.now() - startTime));

    return {
      ok: outcome.ok,
      operationId: request.operationId,
      model: DRY_RUN_TARGET_MODEL,
      maxTokens: DRY_RUN_MAX_TOKENS,
      timeoutMs: DRY_RUN_TIMEOUT_MS,
      elapsedMs,
      retryCount: 0,
      simulatedCallCount: this.#getCallCount(),
      realHttpCallsCount: 0,
      endpoint: OPENAI_CHAT_COMPLETIONS_ENDPOINT,
      outcome,
      diagnosticEvents: this.#diagnosticEvents,
      capturedRequests: this.#getCapturedRequests(),
    };
  }
}
