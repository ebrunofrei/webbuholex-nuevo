/**
 * Simulated Workspace Conversation Provider
 * Governing: EVII-01B.3E
 *
 * Implements an in-memory, typed, and injectable simulated provider adapter
 * implementing WorkspaceConversationProviderPort.
 * Strictly avoids any external network calls, API keys, or commercial tokens.
 */

import type {
  WorkspaceConversationDispatchRequest,
  WorkspaceConversationProviderOutcome,
  WorkspaceConversationProviderPort,
} from "./workspace-tx2-types";
import {
  type WorkspaceAssistantCitation,
  type WorkspaceAssistantUsage,
} from "./workspace-tx3-types";
import {
  isWorkspaceConversationProviderPayload,
} from "./workspace-conversation-orchestrator-types";

export const SIMULATED_WORKSPACE_RESPONSE_MARKER =
  "[SIMULADOR LOCAL BÚHOLEX — SIN ANÁLISIS JURÍDICO REAL]" as const;

export type SimulatedProviderMode =
  | "success"
  | "timeout"
  | "transport_error"
  | "rejected"
  | "throw";

export interface SimulatedWorkspaceConversationProviderOptions {
  readonly mode?: SimulatedProviderMode | undefined;
  readonly responseText?: string | undefined;
  readonly model?: string | undefined;
  readonly provider?: string | undefined;
  readonly citations?: readonly WorkspaceAssistantCitation[] | undefined;
  readonly usage?: WorkspaceAssistantUsage | undefined;
  readonly onDispatch?:
    | ((request: WorkspaceConversationDispatchRequest) => void)
    | undefined;
}

export class SimulatedWorkspaceConversationProvider
  implements WorkspaceConversationProviderPort
{
  readonly #mode: SimulatedProviderMode;
  readonly #responseText: string | undefined;
  readonly #model: string;
  readonly #provider: string;
  readonly #citations: readonly WorkspaceAssistantCitation[];
  readonly #usage: WorkspaceAssistantUsage | undefined;
  readonly #onDispatch:
    | ((request: WorkspaceConversationDispatchRequest) => void)
    | undefined;
  #dispatchCount: number;

  constructor(options: SimulatedWorkspaceConversationProviderOptions = {}) {
    this.#mode = options.mode ?? "success";
    this.#responseText = options.responseText;
    this.#model = options.model ?? "hermes-simulated-v1";
    this.#provider = options.provider ?? "hermes-simulated";
    this.#citations = options.citations ?? [];
    this.#usage = options.usage ?? {
      promptTokens: 120,
      completionTokens: 85,
      totalTokens: 205,
    };
    this.#onDispatch = options.onDispatch;
    this.#dispatchCount = 0;
  }

  get dispatchCount(): number {
    return this.#dispatchCount;
  }

  async dispatchWorkspaceConversation(
    request: WorkspaceConversationDispatchRequest
  ): Promise<WorkspaceConversationProviderOutcome> {
    this.#dispatchCount += 1;

    if (this.#onDispatch) {
      this.#onDispatch(request);
    }

    if (this.#mode === "timeout") {
      return {
        ok: false,
        code: "provider_timeout",
        message: "simulated_provider_timeout_reached",
      };
    }

    if (this.#mode === "transport_error") {
      return {
        ok: false,
        code: "provider_transport_error",
        message: "simulated_provider_transport_connection_reset",
      };
    }

    if (this.#mode === "rejected") {
      return {
        ok: false,
        code: "provider_rejected",
        message: "simulated_provider_content_policy_rejected",
      };
    }

    if (this.#mode === "throw") {
      throw new Error("simulated_provider_unhandled_crash");
    }

    let defaultText = `${SIMULATED_WORKSPACE_RESPONSE_MARKER}\nRespuesta simulada legal para la consulta.`;
    if (isWorkspaceConversationProviderPayload(request.payload)) {
      defaultText = `${SIMULATED_WORKSPACE_RESPONSE_MARKER}\nRespuesta simulada para: ${request.payload.currentMessage.content}`;
    }

    const resolvedText = this.#responseText ?? defaultText;

    return {
      ok: true,
      rawResponse: {
        assistantText: resolvedText,
        providerModel: {
          provider: this.#provider,
          model: this.#model,
        },
        usage: this.#usage,
        citations: [...this.#citations],
        technicalMetadata: {
          simulated: true,
          dispatchIndex: this.#dispatchCount,
        },
      },
    };
  }
}
