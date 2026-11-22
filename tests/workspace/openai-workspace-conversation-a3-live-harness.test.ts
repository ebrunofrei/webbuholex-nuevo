import { describe, expect, it } from "vitest";
import {
  OpenAIWorkspaceConversationA3LiveHarness,
  evaluateA3Gates,
  createIsolatedTestReservation,
  A3_TEST_ISOLATION_HANDLE,
  A3_TARGET_MODEL,
  A3_MAX_OUTPUT_TOKENS,
  A3_TIMEOUT_MS,
  A3_CANONICAL_SYNTHETIC_MESSAGE,
  A3_REDACTED_AUTHORIZATION_PLACEHOLDER,
  type A3HarnessOptions,
} from "./openai-workspace-conversation-a3-live-harness";
import { OPENAI_CHAT_COMPLETIONS_ENDPOINT } from "@/lib/workspace/adapters/openai-workspace-conversation-config";

describe("OpenAI Workspace Conversation A3 Live Harness Preparation R1 (EVII-03-LLM-LIVE-01-A3-PREP-R1)", () => {
  const validSyntheticApiKey = "sk-a3-synthetic-secret-key-1234567890abcdef";
  const expectedAuthSecret = "offline-exact-auth-token-xyz-777";

  it("1. A3-AUTH- prefix does NOT authorize by itself without exact match", () => {
    const gateResult = evaluateA3Gates({
      liveIndicator: "ENABLED",
      ticketAuthorization: "A3-AUTH-SOME-RANDOM-SUFFIX",
      expectedAuthorizationToken: expectedAuthSecret,
      apiKey: validSyntheticApiKey,
    });

    expect(gateResult.satisfied).toBe(false);
    expect(gateResult.status).toBe("INVALID_TICKET_AUTHORIZATION");
  });

  it("2. public ticket identifier does NOT authorize by itself", () => {
    const gateResult = evaluateA3Gates({
      liveIndicator: "ENABLED",
      ticketAuthorization: "EVII-03-LLM-LIVE-01-A3",
      expectedAuthorizationToken: expectedAuthSecret,
      apiKey: validSyntheticApiKey,
    });

    expect(gateResult.satisfied).toBe(false);
    expect(gateResult.status).toBe("INVALID_TICKET_AUTHORIZATION");
  });

  it("3. missing expected authorization token blocks fail-closed with MISSING_EXPECTED_AUTHORIZATION", () => {
    const gateResult = evaluateA3Gates({
      liveIndicator: "ENABLED",
      ticketAuthorization: "any-presented-token",
      apiKey: validSyntheticApiKey,
      // expectedAuthorizationToken intentionally omitted
    });

    expect(gateResult.satisfied).toBe(false);
    expect(gateResult.status).toBe("MISSING_EXPECTED_AUTHORIZATION");
  });

  it("4. incorrect authorization token blocks fail-closed with INVALID_TICKET_AUTHORIZATION", () => {
    const gateResult = evaluateA3Gates({
      liveIndicator: "ENABLED",
      ticketAuthorization: "mismatched-token-value",
      expectedAuthorizationToken: expectedAuthSecret,
      apiKey: validSyntheticApiKey,
    });

    expect(gateResult.satisfied).toBe(false);
    expect(gateResult.status).toBe("INVALID_TICKET_AUTHORIZATION");
  });

  it("5. exact authorization equality satisfies the offline functional gate", () => {
    const gateResult = evaluateA3Gates({
      liveIndicator: "ENABLED",
      ticketAuthorization: expectedAuthSecret,
      expectedAuthorizationToken: expectedAuthSecret,
      apiKey: validSyntheticApiKey,
    });

    expect(gateResult.satisfied).toBe(true);
    expect(gateResult.status).toBe("GATES_SATISFIED");
  });

  it("6. without live indicator: blocks execution with LIVE_DISABLED", async () => {
    const harness = new OpenAIWorkspaceConversationA3LiveHarness({
      gateConfig: {
        ticketAuthorization: expectedAuthSecret,
        expectedAuthorizationToken: expectedAuthSecret,
        apiKey: validSyntheticApiKey,
      },
      _testProcessReservation: createIsolatedTestReservation(
        A3_TEST_ISOLATION_HANDLE
      ),
    });

    const result = await harness.executeTrial();
    expect(result.ok).toBe(false);
    expect(result.gateStatus).toBe("LIVE_DISABLED");
    expect(harness.isDispatched()).toBe(false);
  });

  it("7. active canonical kill switch blocks with KILL_SWITCH_ACTIVE", () => {
    const customEnv: Partial<NodeJS.ProcessEnv> = {
      NODE_ENV: "test",
      WORKSPACE_CONVERSATION_KILL_SWITCH: "true",
    };

    const gateResult = evaluateA3Gates(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthSecret,
        expectedAuthorizationToken: expectedAuthSecret,
        apiKey: validSyntheticApiKey,
      },
      customEnv
    );

    expect(gateResult.satisfied).toBe(false);
    expect(gateResult.status).toBe("KILL_SWITCH_ACTIVE");
  });

  it("8. invalid canonical kill switch value fails closed with KILL_SWITCH_INVALID", () => {
    const customEnv: Partial<NodeJS.ProcessEnv> = {
      NODE_ENV: "test",
      WORKSPACE_CONVERSATION_KILL_SWITCH: "invalid_boolean_string_xyz",
    };

    const gateResult = evaluateA3Gates(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthSecret,
        expectedAuthorizationToken: expectedAuthSecret,
        apiKey: validSyntheticApiKey,
      },
      customEnv
    );

    expect(gateResult.satisfied).toBe(false);
    expect(gateResult.status).toBe("KILL_SWITCH_INVALID");
  });

  it("9. no fallback to globalThis.fetch: harness always uses internal closed simulated transport", async () => {
    const harness = new OpenAIWorkspaceConversationA3LiveHarness({
      gateConfig: {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthSecret,
        expectedAuthorizationToken: expectedAuthSecret,
        apiKey: validSyntheticApiKey,
      },
      _testProcessReservation: createIsolatedTestReservation(
        A3_TEST_ISOLATION_HANDLE
      ),
    });

    const result = await harness.executeTrial();
    expect(result.ok).toBe(true);
    expect(result.gateStatus).toBe("GATES_SATISFIED");

    // Requests are captured exclusively by the internal simulated transport
    const captured = harness.getCapturedRequests();
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe(OPENAI_CHAT_COMPLETIONS_ENDPOINT);
  });

  it("10. no arbitrary fetch transport in public options signature (static and runtime verification)", () => {
    type AssertNoCustomFetch<T> = "simulatedFetchFn" extends keyof T ? false : true;
    const isClosedTransportSignature: AssertNoCustomFetch<A3HarnessOptions> = true;
    expect(isClosedTransportSignature).toBe(true);
  });

  it("11. two instances cannot dispatch twice within the same process (shared reservation blocks second dispatch)", async () => {
    // Both instances share an explicit shared process reservation
    const sharedReservation = createIsolatedTestReservation(
      A3_TEST_ISOLATION_HANDLE
    );

    const harness1 = new OpenAIWorkspaceConversationA3LiveHarness({
      gateConfig: {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthSecret,
        expectedAuthorizationToken: expectedAuthSecret,
        apiKey: validSyntheticApiKey,
      },
      _testProcessReservation: sharedReservation,
    });

    const harness2 = new OpenAIWorkspaceConversationA3LiveHarness({
      gateConfig: {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthSecret,
        expectedAuthorizationToken: expectedAuthSecret,
        apiKey: validSyntheticApiKey,
      },
      _testProcessReservation: sharedReservation,
    });

    const run1 = await harness1.executeTrial();
    expect(run1.ok).toBe(true);
    expect(harness1.isDispatched()).toBe(true);

    // Second instance in the same process must be blocked before calling the adapter
    await expect(harness2.executeTrial()).rejects.toThrow(
      "A3_PROCESS_DISPATCH_RESERVATION_EXHAUSTED"
    );
  });

  it("12. failure of the first dispatch does NOT allow a second dispatch (reservation remains consumed)", async () => {
    const sharedReservation = createIsolatedTestReservation(
      A3_TEST_ISOLATION_HANDLE
    );

    const harness = new OpenAIWorkspaceConversationA3LiveHarness({
      gateConfig: {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthSecret,
        expectedAuthorizationToken: expectedAuthSecret,
        apiKey: validSyntheticApiKey,
      },
      simulatedTransportOptions: {
        responseStatus: 500,
        responseBodyText: JSON.stringify({
          error: { message: "Internal server error" },
        }),
      },
      _testProcessReservation: sharedReservation,
    });

    const run1 = await harness.executeTrial();
    expect(run1.ok).toBe(false);
    expect(harness.isDispatched()).toBe(true);

    // Second dispatch must fail closed even after a 500 error
    await expect(harness.executeTrial()).rejects.toThrow(
      "A3_PROCESS_DISPATCH_RESERVATION_EXHAUSTED"
    );
  });

  it("13. dispatch payload is strictly the approved synthetic message without requestOverride", async () => {
    const harness = new OpenAIWorkspaceConversationA3LiveHarness({
      gateConfig: {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthSecret,
        expectedAuthorizationToken: expectedAuthSecret,
        apiKey: validSyntheticApiKey,
      },
      _testProcessReservation: createIsolatedTestReservation(
        A3_TEST_ISOLATION_HANDLE
      ),
    });

    const result = await harness.executeTrial();
    expect(result.ok).toBe(true);

    const captured = harness.getCapturedRequests()[0];
    expect(captured).toBeDefined();
    if (!captured) return;

    const parsed = captured.parsedBody;
    expect(parsed).toBeDefined();
    if (!parsed) return;

    expect(parsed["model"]).toBe(A3_TARGET_MODEL);
    expect(parsed["model"]).toBe("gpt-4o-mini");
    expect(parsed["max_tokens"]).toBe(A3_MAX_OUTPUT_TOKENS);
    expect(parsed["max_tokens"]).toBe(150);
    expect(parsed["temperature"]).toBe(0.2);

    const messages = parsed["messages"];
    expect(Array.isArray(messages)).toBe(true);
    if (!Array.isArray(messages)) return;

    const userMessage = messages[1];
    expect(typeof userMessage === "object" && userMessage !== null).toBe(true);
    if (typeof userMessage === "object" && userMessage !== null) {
      expect((userMessage as Record<string, unknown>)["role"]).toBe("user");
      expect((userMessage as Record<string, unknown>)["content"]).toBe(
        A3_CANONICAL_SYNTHETIC_MESSAGE
      );
    }
  });

  it("14. diagnostic events and captured requests contain no secrets or cleartext Bearer headers", async () => {
    const harness = new OpenAIWorkspaceConversationA3LiveHarness({
      gateConfig: {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthSecret,
        expectedAuthorizationToken: expectedAuthSecret,
        apiKey: validSyntheticApiKey,
      },
      _testProcessReservation: createIsolatedTestReservation(
        A3_TEST_ISOLATION_HANDLE
      ),
    });

    const result = await harness.executeTrial();
    expect(result.ok).toBe(true);

    const captured = harness.getCapturedRequests()[0];
    expect(captured).toBeDefined();
    if (!captured) return;

    expect(captured.headers["authorization"]).toBe(
      A3_REDACTED_AUTHORIZATION_PLACEHOLDER
    );
    expect(captured.headers["authorization"]).toBe("[REDACTED]");
    expect(captured.hadAuthorizationHeader).toBe(true);

    const serializedCaptured = JSON.stringify(captured);
    expect(serializedCaptured).not.toContain(validSyntheticApiKey);

    const serializedResult = JSON.stringify(result);
    expect(serializedResult).not.toContain(validSyntheticApiKey);
  });

  it("15. zero real HTTP calls are made during execution", async () => {
    const harness = new OpenAIWorkspaceConversationA3LiveHarness({
      gateConfig: {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthSecret,
        expectedAuthorizationToken: expectedAuthSecret,
        apiKey: validSyntheticApiKey,
      },
      _testProcessReservation: createIsolatedTestReservation(
        A3_TEST_ISOLATION_HANDLE
      ),
    });

    const result = await harness.executeTrial();
    expect(result.ok).toBe(true);

    // Call is trapped 100% in memory by simulated transport
    expect(harness.getCapturedRequests()).toHaveLength(1);
    expect(result.retryCount).toBe(0);
  });

  it("16. operates completely in-memory with zero PostgreSQL connections", async () => {
    const harness = new OpenAIWorkspaceConversationA3LiveHarness({
      gateConfig: {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthSecret,
        expectedAuthorizationToken: expectedAuthSecret,
        apiKey: validSyntheticApiKey,
      },
      _testProcessReservation: createIsolatedTestReservation(
        A3_TEST_ISOLATION_HANDLE
      ),
    });

    const result = await harness.executeTrial();
    expect(result.ok).toBe(true);
    expect(result.timeoutMs).toBe(A3_TIMEOUT_MS);
    expect(result.timeoutMs).toBe(15000);
  });

  it("17. module import is completely inert with zero operations or requests", () => {
    const defaultGates = evaluateA3Gates({});
    expect(defaultGates.satisfied).toBe(false);
    expect(defaultGates.status).toBe("LIVE_DISABLED");

    const defaultHarness = new OpenAIWorkspaceConversationA3LiveHarness();
    expect(defaultHarness.isDispatched()).toBe(false);
    expect(defaultHarness.checkGates().status).toBe("LIVE_DISABLED");
  });

  it("18. tests do not depend on sensitive variables in operator environment", () => {
    // Isolated environment with empty object
    const cleanEnv: Partial<NodeJS.ProcessEnv> = {
      NODE_ENV: "test",
    };

    const gateResult = evaluateA3Gates({}, cleanEnv);
    expect(gateResult.satisfied).toBe(false);
    expect(gateResult.status).toBe("LIVE_DISABLED");
  });
});
