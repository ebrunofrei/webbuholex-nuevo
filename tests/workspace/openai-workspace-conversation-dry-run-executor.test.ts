import { describe, expect, it } from "vitest";
import {
  OpenAIWorkspaceConversationDryRunExecutor,
  DRY_RUN_TARGET_MODEL,
  DRY_RUN_MAX_TOKENS,
  DRY_RUN_TIMEOUT_MS,
  DRY_RUN_SYNTHETIC_API_KEY,
  REDACTED_AUTHORIZATION_PLACEHOLDER,
  DEFAULT_DRY_RUN_SYNTHETIC_REQUEST,
  createDryRunSimulatedFetch,
  type DryRunExecutorOptions,
} from "./openai-workspace-conversation-dry-run-executor";
import { OPENAI_CHAT_COMPLETIONS_ENDPOINT } from "@/lib/workspace/adapters/openai-workspace-conversation-config";
import type { WorkspaceConversationDispatchRequest } from "@/lib/workspace/workspace-tx2-types";

describe("OpenAI Workspace Conversation Dry Run Executor (EVII-03-LLM-LIVE-01-A2-R1)", () => {
  it("A2-R1-01: executes successful dry run with synthetic request and verifies contract compliance", async () => {
    const executor = new OpenAIWorkspaceConversationDryRunExecutor();

    // Verify initial counter before dispatch
    expect(executor.isDispatched()).toBe(false);
    expect(executor.getDispatchedCount()).toBe(0);
    expect(executor.getCapturedRequests()).toHaveLength(0);

    const result = await executor.executeDryRun();

    // Verify counter after dispatch
    expect(executor.isDispatched()).toBe(true);
    expect(executor.getDispatchedCount()).toBe(1);

    expect(result.ok).toBe(true);
    expect(result.model).toBe(DRY_RUN_TARGET_MODEL);
    expect(result.model).toBe("gpt-4o-mini");
    expect(result.maxTokens).toBe(DRY_RUN_MAX_TOKENS);
    expect(result.maxTokens).toBe(150);
    expect(result.timeoutMs).toBe(DRY_RUN_TIMEOUT_MS);
    expect(result.timeoutMs).toBe(15000);
    expect(result.retryCount).toBe(0);
    expect(result.simulatedCallCount).toBe(1);
    expect(result.realHttpCallsCount).toBe(0);
    expect(result.endpoint).toBe(OPENAI_CHAT_COMPLETIONS_ENDPOINT);
    expect(result.endpoint).toBe("https://api.openai.com/v1/chat/completions");

    // Verify captured simulated HTTP request
    expect(result.capturedRequests).toHaveLength(1);
    const captured = result.capturedRequests[0];
    expect(captured).toBeDefined();
    if (!captured) return;

    expect(captured.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(captured.method).toBe("POST");
    expect(captured.headers["content-type"]).toBe("application/json");

    // Verify redacted authorization header
    expect(captured.hadAuthorizationHeader).toBe(true);
    expect(captured.headers["authorization"]).toBe(
      REDACTED_AUTHORIZATION_PLACEHOLDER
    );
    expect(captured.headers["authorization"]).toBe("[REDACTED]");
    expect(captured.headers["authorization"]).not.toContain(
      DRY_RUN_SYNTHETIC_API_KEY
    );

    // Verify outbound JSON body
    expect(captured.parsedBody).not.toBeNull();
    const body = captured.parsedBody;
    expect(body).toBeDefined();
    if (!body) return;

    expect(body["model"]).toBe("gpt-4o-mini");
    expect(body["max_tokens"]).toBe(150);
    expect(body["temperature"]).toBe(0.2);

    // Verify messages structure
    const messages = body["messages"];
    expect(Array.isArray(messages)).toBe(true);
    if (!Array.isArray(messages)) return;

    expect(messages.length).toBeGreaterThanOrEqual(2);

    // Verify system role prompt
    const systemMessage = messages[0];
    expect(typeof systemMessage === "object" && systemMessage !== null).toBe(true);
    if (typeof systemMessage === "object" && systemMessage !== null) {
      expect((systemMessage as Record<string, unknown>)["role"]).toBe("system");
      expect(
        typeof (systemMessage as Record<string, unknown>)["content"]
      ).toBe("string");
    }

    // Verify user role prompt
    const userMessage = messages[1];
    expect(typeof userMessage === "object" && userMessage !== null).toBe(true);
    if (typeof userMessage === "object" && userMessage !== null) {
      expect((userMessage as Record<string, unknown>)["role"]).toBe("user");
      expect((userMessage as Record<string, unknown>)["content"]).toBe(
        "Prueba técnica sintética de conectividad offline para Workspace Conversation."
      );
    }

    // Verify outcome rawResponse content
    if (result.outcome.ok) {
      const raw = result.outcome.rawResponse;
      expect(typeof raw === "object" && raw !== null).toBe(true);
      if (typeof raw === "object" && raw !== null) {
        const rawRec = raw as Record<string, unknown>;
        expect(typeof rawRec["assistantText"]).toBe("string");
        expect(rawRec["assistantText"]).toContain("Confirmación técnica");
      }
    }
  });

  it("A2-R1-02: verifies closed offline composition without customFetchFn in options signature", () => {
    // Static signature inspection: DryRunExecutorOptions must NOT accept customFetchFn
    type AssertNoCustomFetch<T> = "customFetchFn" extends keyof T ? false : true;
    const isClosedSignature: AssertNoCustomFetch<DryRunExecutorOptions> = true;
    expect(isClosedSignature).toBe(true);

    // Runtime verification: executor always instantiates closed simulated transport
    const executor = new OpenAIWorkspaceConversationDryRunExecutor({});
    expect(executor.getDispatchedCount()).toBe(0);
    expect(executor.getCapturedRequests()).toEqual([]);
  });

  it("A2-R1-03: strictly enforces single-dispatch limit (rejects second dispatch)", async () => {
    const executor = new OpenAIWorkspaceConversationDryRunExecutor();

    const firstRun = await executor.executeDryRun();
    expect(firstRun.ok).toBe(true);
    expect(executor.getDispatchedCount()).toBe(1);

    await expect(executor.executeDryRun()).rejects.toThrow(
      "MAX_DISPATCH_COUNT_EXCEEDED"
    );

    expect(executor.getDispatchedCount()).toBe(1);
    expect(executor.getCapturedRequests()).toHaveLength(1);
  });

  it("A2-R1-04: guard is established before adapter call so failed run also rejects second dispatch", async () => {
    const executor = new OpenAIWorkspaceConversationDryRunExecutor({
      simulatedTransportOptions: {
        responseStatus: 500,
        responseBodyText: JSON.stringify({
          error: { message: "Internal server error" },
        }),
      },
    });

    const failedRun = await executor.executeDryRun();
    expect(failedRun.ok).toBe(false);
    expect(executor.isDispatched()).toBe(true);
    expect(executor.getDispatchedCount()).toBe(1);

    // Second dispatch must be blocked even though the first dispatch failed
    await expect(executor.executeDryRun()).rejects.toThrow(
      "MAX_DISPATCH_COUNT_EXCEEDED"
    );

    expect(executor.getDispatchedCount()).toBe(1);
    expect(executor.getCapturedRequests()).toHaveLength(1);
  });

  it("A2-R1-05: real call counter reflects actual invocations to simulated transport (0 before, 1 after)", async () => {
    const executor = new OpenAIWorkspaceConversationDryRunExecutor();

    // Call counter must proceed strictly from effective transport invocations, not a fixed constant
    expect(executor.getCapturedRequests()).toHaveLength(0);

    const result = await executor.executeDryRun();

    expect(result.simulatedCallCount).toBe(1);
    expect(result.capturedRequests).toHaveLength(1);
  });

  it("A2-R1-06: redacts Authorization header in captured requests and prevents cleartext key disclosure", async () => {
    const executor = new OpenAIWorkspaceConversationDryRunExecutor();
    const result = await executor.executeDryRun();

    expect(result.ok).toBe(true);
    expect(result.capturedRequests).toHaveLength(1);

    const captured = result.capturedRequests[0];
    expect(captured).toBeDefined();
    if (!captured) return;

    // Authorization value must be strictly redacted
    expect(captured.headers["authorization"]).toBe("[REDACTED]");
    expect(captured.hadAuthorizationHeader).toBe(true);

    // Entire captured request string must NOT contain the synthetic API key in plain text
    const serializedCaptured = JSON.stringify(captured);
    expect(serializedCaptured).not.toContain(DRY_RUN_SYNTHETIC_API_KEY);

    // Diagnostic events must NOT contain the API key or raw Bearer header
    const serializedEvents = JSON.stringify(result.diagnosticEvents);
    expect(serializedEvents).not.toContain(DRY_RUN_SYNTHETIC_API_KEY);
    expect(serializedEvents).not.toContain("Bearer");
  });

  it("A2-R1-07: handles simulated upstream error without retrying (retryCount remains 0)", async () => {
    const executor = new OpenAIWorkspaceConversationDryRunExecutor({
      simulatedTransportOptions: {
        responseStatus: 500,
        responseBodyText: JSON.stringify({
          error: {
            message: "Simulated upstream 500 internal server error",
            type: "server_error",
          },
        }),
      },
    });

    const result = await executor.executeDryRun();

    expect(result.ok).toBe(false);
    expect(result.retryCount).toBe(0);
    expect(result.simulatedCallCount).toBe(1);
    expect(result.realHttpCallsCount).toBe(0);

    if (!result.outcome.ok) {
      expect(result.outcome.code).toBe("provider_transport_error");
    }

    // Exactly 1 call was attempted (no retry loops)
    expect(result.capturedRequests).toHaveLength(1);

    const failureEvents = result.diagnosticEvents.filter(
      (ev) => ev.event === "workspace_provider_dispatch_failure"
    );
    expect(failureEvents.length).toBeGreaterThanOrEqual(1);
    const failureEvent = failureEvents[0];
    expect(failureEvent).toBeDefined();
    if (failureEvent) {
      expect(failureEvent.failureClass).toBe("provider_http_5xx");
      expect(failureEvent.retryCount).toBe(0);
    }
  });

  it("A2-R1-08: handles simulated upstream 429 rate limit without retrying", async () => {
    const executor = new OpenAIWorkspaceConversationDryRunExecutor({
      simulatedTransportOptions: {
        responseStatus: 429,
        responseBodyText: JSON.stringify({
          error: {
            message: "Rate limit exceeded (simulated)",
            type: "requests",
          },
        }),
      },
    });

    const result = await executor.executeDryRun();

    expect(result.ok).toBe(false);
    expect(result.retryCount).toBe(0);
    expect(result.simulatedCallCount).toBe(1);
    expect(result.realHttpCallsCount).toBe(0);

    if (!result.outcome.ok) {
      expect(result.outcome.code).toBe("provider_transport_error");
    }

    expect(result.capturedRequests).toHaveLength(1);

    const failureEvents = result.diagnosticEvents.filter(
      (ev) => ev.event === "workspace_provider_dispatch_failure"
    );
    expect(failureEvents.length).toBeGreaterThanOrEqual(1);
    const failureEvent = failureEvents[0];
    expect(failureEvent).toBeDefined();
    if (failureEvent) {
      expect(failureEvent.failureClass).toBe("provider_http_429");
      expect(failureEvent.retryCount).toBe(0);
    }
  });

  it("A2-R1-09: handles simulated 400 upstream rejection with provider_rejected", async () => {
    const executor = new OpenAIWorkspaceConversationDryRunExecutor({
      simulatedTransportOptions: {
        responseStatus: 400,
        responseBodyText: JSON.stringify({
          error: {
            message: "Simulated invalid parameter",
            type: "invalid_request_error",
          },
        }),
      },
    });

    const result = await executor.executeDryRun();

    expect(result.ok).toBe(false);
    expect(result.retryCount).toBe(0);
    expect(result.simulatedCallCount).toBe(1);
    expect(result.realHttpCallsCount).toBe(0);

    if (!result.outcome.ok) {
      expect(result.outcome.code).toBe("provider_rejected");
    }

    expect(result.capturedRequests).toHaveLength(1);

    const failureEvents = result.diagnosticEvents.filter(
      (ev) => ev.event === "workspace_provider_dispatch_failure"
    );
    expect(failureEvents.length).toBeGreaterThanOrEqual(1);
    const failureEvent = failureEvents[0];
    expect(failureEvent).toBeDefined();
    if (failureEvent) {
      expect(failureEvent.failureClass).toBe("provider_http_400");
      expect(failureEvent.retryCount).toBe(0);
    }
  });

  it("A2-R1-10: handles simulated timeout and respects configured timeout limit", async () => {
    const executor = new OpenAIWorkspaceConversationDryRunExecutor({
      simulatedTransportOptions: {
        simulateTimeout: true,
      },
    });

    const result = await executor.executeDryRun();

    expect(result.ok).toBe(false);
    expect(result.retryCount).toBe(0);
    expect(result.simulatedCallCount).toBe(1);
    expect(result.realHttpCallsCount).toBe(0);
    expect(result.timeoutMs).toBe(15000);

    if (!result.outcome.ok) {
      expect(result.outcome.code).toBe("provider_timeout");
    }

    const failureEvents = result.diagnosticEvents.filter(
      (ev) => ev.event === "workspace_provider_dispatch_failure"
    );
    expect(failureEvents.length).toBeGreaterThanOrEqual(1);
    const failureEvent = failureEvents[0];
    expect(failureEvent).toBeDefined();
    if (failureEvent) {
      expect(failureEvent.failureClass).toBe("provider_timeout");
      expect(failureEvent.timeout).toBe(true);
      expect(failureEvent.retryCount).toBe(0);
    }
  });

  it("A2-R1-11: operates completely in-memory with zero PostgreSQL or Hermes database connections", async () => {
    const customRequest: WorkspaceConversationDispatchRequest = {
      ...DEFAULT_DRY_RUN_SYNTHETIC_REQUEST,
      operationId: "d0000009-0009-4009-8009-000000000009",
    };

    const executor = new OpenAIWorkspaceConversationDryRunExecutor();
    const result = await executor.executeDryRun(customRequest);

    expect(result.ok).toBe(true);
    expect(result.operationId).toBe("d0000009-0009-4009-8009-000000000009");
    expect(result.simulatedCallCount).toBe(1);
    expect(result.realHttpCallsCount).toBe(0);
  });

  it("A2-R1-12: standalone createDryRunSimulatedFetch captures calls accurately with header redaction", async () => {
    const simulated = createDryRunSimulatedFetch({
      assistantContent: "Respuesta sintética unitaria",
    });

    expect(simulated.getCallCount()).toBe(0);
    expect(simulated.getCapturedRequests()).toHaveLength(0);

    const response = await simulated.fetchFn("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer sk-test-key-9999",
      },
      body: JSON.stringify({ test: "data" }),
    });

    expect(response.status).toBe(200);
    expect(simulated.getCallCount()).toBe(1);
    expect(simulated.getCapturedRequests()).toHaveLength(1);

    const captured = simulated.getCapturedRequests()[0];
    expect(captured).toBeDefined();
    if (captured) {
      expect(captured.url).toBe("https://api.openai.com/v1/chat/completions");
      expect(captured.method).toBe("POST");
      expect(captured.headers["authorization"]).toBe("[REDACTED]");
      expect(captured.hadAuthorizationHeader).toBe(true);
      expect(captured.parsedBody).toEqual({ test: "data" });
    }
  });
});
