import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import {
  OpenAIA303OfflineTestRunner,
  OpenAIA303LiveCliRunner,
  OpenAIA303ExecutorCore,
  runA303LiveCli,
  evaluateA303Gates,
  acquirePhysicalAttemptReservation,
  isDirectCliInvocation,
  A3_03_TARGET_MODEL,
  A3_03_TICKET_ID,
  CANONICAL_A3_03_LIVE_MARKER_PATH,
  CANONICAL_A3_03_LIVE_MARKER_FILENAME,
  CANONICAL_A3_03_LIVE_MARKER_DIR,
} from "../../scripts/openai-workspace-conversation-a3-live-03-executor";
import {
  CANONICAL_A3_LIVE_MARKER_PATH,
} from "../../scripts/openai-workspace-conversation-a3-live-executor";
import { OPENAI_CHAT_COMPLETIONS_ENDPOINT } from "../../lib/workspace/adapters/openai-workspace-conversation-config";
import type { WorkspaceConversationFetchFn } from "../../lib/workspace/adapters/openai-workspace-conversation-adapter";

interface StrictMockCall {
  readonly url: string;
  readonly init: RequestInit;
}

function createStrictTestFetch(
  handler: (url: string, init: RequestInit) => Promise<Response>
): {
  readonly fetchFn: WorkspaceConversationFetchFn;
  readonly getCalls: () => readonly StrictMockCall[];
} {
  const calls: StrictMockCall[] = [];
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
    const resolvedInit = init ?? {};
    calls.push({ url: urlString, init: resolvedInit });
    return handler(urlString, resolvedInit);
  };
  return {
    fetchFn,
    getCalls: () => calls,
  };
}

describe("OpenAI Workspace Conversation A3-03 Live Executor (EVII-03-LLM-LIVE-01-A3-LIVE-03-P1-R1)", () => {
  let tempTestDir: string;
  let testMarkerPath: string;

  const validSyntheticApiKey = "sk-a303-synthetic-secret-key-0987654321abcdef";
  const expectedAuthToken = "offline-exact-auth-token-a3-live-03-p1";

  beforeEach(() => {
    tempTestDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "buholex-a3-03-executor-p1-")
    );
    testMarkerPath = path.join(tempTestDir, "test-attempt-03.marker");
  });

  afterEach(() => {
    try {
      if (fs.existsSync(tempTestDir)) {
        fs.rmSync(tempTestDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore test cleanup error
    }
  });

  // -------------------------------------------------------------------------
  // SCENARIOS 1-3: Module Inertia & Direct/Indirect CLI Entrypoint
  // -------------------------------------------------------------------------

  it("1. module import is completely inert and does not invoke CLI nor create files", () => {
    const defaultGates = evaluateA303Gates({});
    expect(defaultGates.satisfied).toBe(false);
    expect(defaultGates.status).toBe("LIVE_DISABLED");

    // Vitest runner is not the direct script entrypoint
    expect(isDirectCliInvocation(process.argv?.[1])).toBe(false);
    expect(fs.existsSync(testMarkerPath)).toBe(false);
  });

  it("2. direct CLI invocation is correctly identified when invokedScriptPath matches exactly", () => {
    const scriptPath = path.resolve(
      "scripts/openai-workspace-conversation-a3-live-03-executor.ts"
    );
    const fakeModuleUrl = `file:///${scriptPath.replace(/\\/g, "/")}`;

    expect(isDirectCliInvocation(scriptPath, fakeModuleUrl)).toBe(true);
  });

  it("3. indirect invocation or suffix/prefix collision is blocked by isDirectCliInvocation", () => {
    const scriptPath = path.resolve(
      "scripts/openai-workspace-conversation-a3-live-03-executor.ts"
    );
    const fakeModuleUrl = `file:///${scriptPath.replace(/\\/g, "/")}`;

    // Substring or prefix mismatch must return false
    expect(isDirectCliInvocation(undefined, fakeModuleUrl)).toBe(false);
    expect(isDirectCliInvocation("", fakeModuleUrl)).toBe(false);
    expect(
      isDirectCliInvocation(
        "C:\\Projects\\fake\\scripts\\openai-workspace-conversation-a3-live-03-executor.ts",
        fakeModuleUrl
      )
    ).toBe(false);
    expect(
      isDirectCliInvocation(
        "scripts/other-script.ts",
        fakeModuleUrl
      )
    ).toBe(false);
  });

  // -------------------------------------------------------------------------
  // SCENARIO 4: Own Dedicated Marker Distinct from Historical A3
  // -------------------------------------------------------------------------

  it("4. proposed marker has unique path and filename distinct from historical A3 marker", () => {
    expect(A3_03_TICKET_ID).toBe("EVII-03-LLM-LIVE-01-A3-LIVE-03");
    expect(CANONICAL_A3_03_LIVE_MARKER_FILENAME).toBe(
      "evii-03-a3-live-03-trial.attempt.marker"
    );
    expect(CANONICAL_A3_03_LIVE_MARKER_PATH).not.toBe(
      CANONICAL_A3_LIVE_MARKER_PATH
    );
    expect(CANONICAL_A3_03_LIVE_MARKER_PATH).toContain("evii-03-a3-live-03-trial");
    expect(CANONICAL_A3_03_LIVE_MARKER_DIR).toBe(path.join(os.homedir(), ".buholex"));
  });

  // -------------------------------------------------------------------------
  // SCENARIOS 5-11: Gate Evaluation (Historical Vars, Missing, Mismatch, Kill Switch)
  // -------------------------------------------------------------------------

  it("5. historical A3 variables are completely ignored and cannot authorize A3-03 ticket", () => {
    const envWithOldVars: Record<string, string> = {
      A3_LIVE_EXECUTION_ENABLED: "ENABLED",
      A3_LIVE_TICKET_AUTHORIZATION: "old-token-xyz",
      A3_LIVE_EXPECTED_AUTHORIZATION: "old-token-xyz",
      OPENAI_CONVERSATION_API_KEY: validSyntheticApiKey,
    };

    const result = evaluateA303Gates({}, envWithOldVars);
    expect(result.satisfied).toBe(false);
    expect(result.status).toBe("LIVE_DISABLED");
    expect(result.reasonCode).toBe("A3_LIVE_03_EXECUTION_DISABLED_BY_DEFAULT");
  });

  it("6. live indicator missing causes execution to be blocked by default", () => {
    const result = evaluateA303Gates({
      ticketAuthorization: expectedAuthToken,
      expectedAuthorizationToken: expectedAuthToken,
      apiKey: validSyntheticApiKey,
    });
    expect(result.satisfied).toBe(false);
    expect(result.status).toBe("LIVE_DISABLED");
    expect(result.reasonCode).toBe("A3_LIVE_03_EXECUTION_DISABLED_BY_DEFAULT");
  });

  it("7. ticket authorization token missing causes execution to be blocked", () => {
    const result = evaluateA303Gates({
      liveIndicator: "ENABLED",
      expectedAuthorizationToken: expectedAuthToken,
      apiKey: validSyntheticApiKey,
    });
    expect(result.satisfied).toBe(false);
    expect(result.status).toBe("MISSING_TICKET_AUTHORIZATION");
    expect(result.reasonCode).toBe("A3_LIVE_03_TICKET_AUTHORIZATION_MISSING");
  });

  it("8. ticket authorization token mismatch causes execution to be blocked", () => {
    const result = evaluateA303Gates({
      liveIndicator: "ENABLED",
      ticketAuthorization: "wrong-token-abc",
      expectedAuthorizationToken: expectedAuthToken,
      apiKey: validSyntheticApiKey,
    });
    expect(result.satisfied).toBe(false);
    expect(result.status).toBe("INVALID_TICKET_AUTHORIZATION");
    expect(result.reasonCode).toBe("A3_LIVE_03_TICKET_AUTHORIZATION_MISMATCH");
  });

  it("9. credential missing causes execution to be blocked (and OPENAI_API_KEY is not used)", () => {
    const envWithGenericKey: Record<string, string> = {
      A3_LIVE_03_EXECUTION_ENABLED: "ENABLED",
      A3_LIVE_03_TICKET_AUTHORIZATION: expectedAuthToken,
      A3_LIVE_03_EXPECTED_AUTHORIZATION: expectedAuthToken,
      OPENAI_API_KEY: "sk-generic-fallback-key-should-be-ignored",
    };

    const result = evaluateA303Gates({}, envWithGenericKey);
    expect(result.satisfied).toBe(false);
    expect(result.status).toBe("MISSING_API_KEY");
    expect(result.reasonCode).toBe("OPENAI_CONVERSATION_API_KEY_MISSING");
  });

  it("10. kill switch active blocks execution immediately before inspecting other gates", () => {
    const result = evaluateA303Gates(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      { WORKSPACE_CONVERSATION_KILL_SWITCH: "true" }
    );
    expect(result.satisfied).toBe(false);
    expect(result.status).toBe("KILL_SWITCH_ACTIVE");
    expect(result.reasonCode).toBe("WORKSPACE_CONVERSATION_KILL_SWITCH_ACTIVE");
  });

  it("11. kill switch invalid value blocks execution fail-closed", () => {
    const result = evaluateA303Gates(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      { WORKSPACE_CONVERSATION_KILL_SWITCH: "not-a-boolean-yes" }
    );
    expect(result.satisfied).toBe(false);
    expect(result.status).toBe("KILL_SWITCH_INVALID");
    expect(result.reasonCode).toBe("WORKSPACE_CONVERSATION_KILL_SWITCH_INVALID");
  });

  // -------------------------------------------------------------------------
  // SCENARIOS 12-18: Physical Attempt Reservation & IO Integrity
  // -------------------------------------------------------------------------

  it("12. pre-existing marker file blocks reservation with MARKER_ALREADY_EXISTS", () => {
    fs.writeFileSync(testMarkerPath, "EXISTING_MARKER_CONTENT", { flag: "wx" });

    const reservation = acquirePhysicalAttemptReservation(testMarkerPath);
    expect(reservation.acquired).toBe(false);
    expect(reservation.markerPhysicallyCreated).toBe(false);
    expect(reservation.status).toBe("MARKER_ALREADY_EXISTS");
    expect(reservation.technicalCode).toBe("MARKER_ALREADY_EXISTS");
  });

  it("13. sequential attempt reservation enforces strict single-winner exclusion via O_CREAT | O_EXCL (second call fails with MARKER_ALREADY_EXISTS)", () => {
    const res1 = acquirePhysicalAttemptReservation(testMarkerPath);
    const res2 = acquirePhysicalAttemptReservation(testMarkerPath);

    expect(res1.acquired).toBe(true);
    expect(res1.status).toBe("RESERVATION_ACQUIRED");
    expect(res2.acquired).toBe(false);
    expect(res2.status).toBe("MARKER_ALREADY_EXISTS");
  });

  it("14. write integrity verification succeeds when all bytes are written cleanly", () => {
    const reservation = acquirePhysicalAttemptReservation(testMarkerPath, {
      ticketId: A3_03_TICKET_ID,
      model: A3_03_TARGET_MODEL,
    });

    expect(reservation.acquired).toBe(true);
    expect(reservation.status).toBe("RESERVATION_ACQUIRED");
    expect(fs.existsSync(testMarkerPath)).toBe(true);

    const stats = fs.statSync(testMarkerPath);
    expect(stats.size).toBeGreaterThan(0);
  });

  it("15. write of zero bytes triggers MARKER_WRITE_FAILED and preserves marker on disk", () => {
    const reservation = acquirePhysicalAttemptReservation(testMarkerPath, {
      ioHooks: {
        writeSync: () => 0,
      },
    });

    expect(reservation.acquired).toBe(false);
    expect(reservation.markerPhysicallyCreated).toBe(true);
    expect(reservation.status).toBe("MARKER_WRITE_FAILED");
    expect(reservation.technicalCode).toBe("PHYSICAL_MARKER_WRITE_FAILED");
    expect(fs.existsSync(testMarkerPath)).toBe(true);
  });

  it("16. partial write triggers MARKER_WRITE_FAILED and preserves marker on disk", () => {
    const reservation = acquirePhysicalAttemptReservation(testMarkerPath, {
      ioHooks: {
        writeSync: (_fd, buf) => Math.max(1, buf.byteLength - 5),
      },
    });

    expect(reservation.acquired).toBe(false);
    expect(reservation.markerPhysicallyCreated).toBe(true);
    expect(reservation.status).toBe("MARKER_WRITE_FAILED");
    expect(reservation.technicalCode).toBe("PHYSICAL_MARKER_WRITE_FAILED");
    expect(fs.existsSync(testMarkerPath)).toBe(true);
  });

  it("17. write exception triggers MARKER_WRITE_FAILED and preserves marker on disk", () => {
    const reservation = acquirePhysicalAttemptReservation(testMarkerPath, {
      ioHooks: {
        writeSync: () => {
          throw new Error("DISK_IO_WRITE_ERROR");
        },
      },
    });

    expect(reservation.acquired).toBe(false);
    expect(reservation.markerPhysicallyCreated).toBe(true);
    expect(reservation.status).toBe("MARKER_WRITE_FAILED");
    expect(reservation.technicalCode).toBe("PHYSICAL_MARKER_WRITE_FAILED");
    expect(fs.existsSync(testMarkerPath)).toBe(true);
  });

  it("18. close descriptor exception triggers MARKER_CLOSE_FAILED and preserves marker on disk", () => {
    const reservation = acquirePhysicalAttemptReservation(testMarkerPath, {
      ioHooks: {
        closeSync: () => {
          throw new Error("DESCRIPTOR_CLOSE_ERROR");
        },
      },
    });

    expect(reservation.acquired).toBe(false);
    expect(reservation.markerPhysicallyCreated).toBe(true);
    expect(reservation.status).toBe("MARKER_CLOSE_FAILED");
    expect(reservation.technicalCode).toBe("PHYSICAL_MARKER_CLOSE_FAILED");
    expect(fs.existsSync(testMarkerPath)).toBe(true);
  });

  // -------------------------------------------------------------------------
  // SCENARIOS 19-21: Marker Persists Permanently on Disk Post-Trial
  // -------------------------------------------------------------------------

  it("19. marker remains permanently on disk after upstream error (HTTP 500)", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(JSON.stringify({ error: "Internal Server Error" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("UPSTREAM_ERROR");
    expect(fs.existsSync(testMarkerPath)).toBe(true);

    // Subsequent runner must find marker already existing
    const runner2 = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );
    const result2 = await runner2.execute();
    expect(result2.ok).toBe(false);
    expect(result2.reservationStatus).toBe("MARKER_ALREADY_EXISTS");
  });

  it("20. marker remains permanently on disk after timeout (attempt not released)", async () => {
    const mock = createStrictTestFetch(async () => {
      const abortErr = new Error("The operation was aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("TIMEOUT");
    expect(fs.existsSync(testMarkerPath)).toBe(true);
  });

  it("21. marker remains permanently on disk after successful response", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "Respuesta sintética válida." },
              finish_reason: "stop",
            },
          ],
          model: A3_03_TARGET_MODEL,
          usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.ok).toBe(true);
    expect(result.stage).toBe("RESPONSE_RECEIVED");
    expect(fs.existsSync(testMarkerPath)).toBe(true);
  });

  // -------------------------------------------------------------------------
  // SCENARIOS 22-23: Zero Dispatch on Reservation Failure & Zero Retries
  // -------------------------------------------------------------------------

  it("22. zero dispatch when reservation fails (no HTTP fetch attempted)", async () => {
    fs.writeFileSync(testMarkerPath, "PRE-OCCUPIED", { flag: "wx" });

    const mock = createStrictTestFetch(async () => {
      throw new Error("HTTP_MUST_NEVER_BE_INVOKED");
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("EXECUTION_BLOCKED");
    expect(result.reservationStatus).toBe("MARKER_ALREADY_EXISTS");
    expect(mock.getCalls()).toHaveLength(0);
    expect(runner.isDispatched()).toBe(false);
  });

  it("23. telemetry strictly confirms 1 attempt and 0 retries", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "Ok" },
              finish_reason: "stop",
            },
          ],
          model: A3_03_TARGET_MODEL,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.attemptCount).toBe(1);
    expect(result.retryCount).toBe(0);
    expect(mock.getCalls()).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  // SCENARIOS 24-27: Transport Classification Codes
  // -------------------------------------------------------------------------

  it("24. ENOTFOUND DNS error is propagated to transportTechnicalCode", async () => {
    const mock = createStrictTestFetch(async () => {
      const err = new TypeError("fetch failed");
      Object.assign(err, { cause: { code: "ENOTFOUND" } });
      throw err;
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.stage).toBe("UPSTREAM_ERROR");
    expect(result.failureClass).toBe("provider_transport_error");
    expect(result.transportTechnicalCode).toBe("ENOTFOUND");
  });

  it("25. ECONNRESET socket error is propagated to transportTechnicalCode", async () => {
    const mock = createStrictTestFetch(async () => {
      const err = new TypeError("fetch failed");
      Object.assign(err, { cause: { code: "ECONNRESET" } });
      throw err;
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.stage).toBe("UPSTREAM_ERROR");
    expect(result.transportTechnicalCode).toBe("ECONNRESET");
  });

  it("26. UND_ERR_CONNECT_TIMEOUT is propagated to transportTechnicalCode", async () => {
    const mock = createStrictTestFetch(async () => {
      const err = new TypeError("fetch failed");
      Object.assign(err, { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
      throw err;
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.stage).toBe("UPSTREAM_ERROR");
    expect(result.transportTechnicalCode).toBe("UND_ERR_CONNECT_TIMEOUT");
  });

  it("27. unclassified transport error defaults safely to UNKNOWN_TRANSPORT_ERROR", async () => {
    const mock = createStrictTestFetch(async () => {
      const err = new TypeError("fetch failed");
      Object.assign(err, { cause: { code: "SOME_UNRECOGNIZED_CODE" } });
      throw err;
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.stage).toBe("UPSTREAM_ERROR");
    expect(result.transportTechnicalCode).toBe("UNKNOWN_TRANSPORT_ERROR");
  });

  // -------------------------------------------------------------------------
  // SCENARIOS 28-30: HTTP Layer 7 Status Codes (No False Transport Error)
  // -------------------------------------------------------------------------

  it("28. HTTP 401 is reported with exact httpStatus without false transport error", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(JSON.stringify({ error: { message: "Invalid API key" } }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.stage).toBe("UPSTREAM_ERROR");
    expect(result.httpStatus).toBe(401);
    expect(result.failureClass).toBe("provider_http_401");
    expect(result.transportTechnicalCode).toBeUndefined();
  });

  it("29. HTTP 429 is reported with exact httpStatus without false transport error", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(JSON.stringify({ error: { message: "Rate limit exceeded" } }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      });
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.stage).toBe("UPSTREAM_ERROR");
    expect(result.httpStatus).toBe(429);
    expect(result.failureClass).toBe("provider_http_429");
    expect(result.transportTechnicalCode).toBeUndefined();
  });

  it("30. HTTP 500 is reported with exact httpStatus without false transport error", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(JSON.stringify({ error: { message: "Internal server error" } }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.stage).toBe("UPSTREAM_ERROR");
    expect(result.httpStatus).toBe(500);
    expect(result.failureClass).toBe("provider_http_5xx");
    expect(result.transportTechnicalCode).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // SCENARIOS 31-34: Valid Response & Secret Redaction (No assistant text, no keys, no bearer tokens)
  // -------------------------------------------------------------------------

  it("31. valid response contract validates target model and token usage", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "Respuesta jurídica controlada." },
              finish_reason: "stop",
            },
          ],
          model: A3_03_TARGET_MODEL,
          usage: { prompt_tokens: 15, completion_tokens: 8, total_tokens: 23 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.ok).toBe(true);
    expect(result.stage).toBe("RESPONSE_RECEIVED");
    expect(result.responseContractValid).toBe(true);
    expect(result.model).toBe("gpt-4o-mini");
    expect(result.usage?.totalTokens).toBe(23);
  });

  it("32. assistant text content is strictly omitted from telemetry result DTO", async () => {
    const secretAssistantContent = "TOP_SECRET_ASSISTANT_GENERATED_TEXT_12345";
    const mock = createStrictTestFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: secretAssistantContent },
              finish_reason: "stop",
            },
          ],
          model: A3_03_TARGET_MODEL,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretAssistantContent);
    expect(Object.prototype.hasOwnProperty.call(result, "assistantText")).toBe(false);
  });

  it("33. api keys and tokens are strictly absent from telemetry output", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Ok" }, finish_reason: "stop" }],
          model: A3_03_TARGET_MODEL,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(validSyntheticApiKey);
    expect(serialized).not.toContain(expectedAuthToken);
  });

  it("34. bearer tokens or authorization headers are strictly absent from serialized output", async () => {
    let capturedAuthHeader: string | undefined;
    const mock = createStrictTestFetch(async (_url, init) => {
      const headers = init.headers as Record<string, string>;
      capturedAuthHeader = headers["Authorization"] ?? headers["authorization"];
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Ok" }, finish_reason: "stop" }],
          model: A3_03_TARGET_MODEL,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(capturedAuthHeader).toBe(`Bearer ${validSyntheticApiKey}`);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("Bearer");
    expect(serialized).not.toContain("Authorization");
  });

  // -------------------------------------------------------------------------
  // SCENARIOS 35-38: Historical Marker Untouched, No Real Marker, No Postgres, No Real OpenAI
  // -------------------------------------------------------------------------

  it("35. historical A3 marker is unreferenced in executor source code and its metadata is untouched before and after offline execution", async () => {
    // 1. Static inspection: source code does NOT import or reference the historical marker filename or path
    const executorSource = fs.readFileSync(
      path.resolve("scripts/openai-workspace-conversation-a3-live-03-executor.ts"),
      "utf8"
    );
    expect(executorSource).not.toContain("evii-03-a3-live-trial.attempt.marker");
    expect(executorSource).not.toContain("CANONICAL_A3_LIVE_MARKER_PATH");
    expect(CANONICAL_A3_03_LIVE_MARKER_PATH).not.toBe(
      CANONICAL_A3_LIVE_MARKER_PATH
    );

    // 2. Metadata preservation: capture stats before and after runner execution without silencing assertions
    let historicalStatsBefore: fs.Stats | undefined;
    try {
      if (fs.existsSync(CANONICAL_A3_LIVE_MARKER_PATH)) {
        historicalStatsBefore = fs.statSync(CANONICAL_A3_LIVE_MARKER_PATH);
      }
    } catch {
      // Sandbox permission boundary check
    }

    // Run offline test runner
    const mock = createStrictTestFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Ok" }, finish_reason: "stop" }],
          model: A3_03_TARGET_MODEL,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.ok).toBe(true);

    // Assertions run strictly OUTSIDE any try/catch block
    if (historicalStatsBefore) {
      const historicalStatsAfter = fs.statSync(CANONICAL_A3_LIVE_MARKER_PATH);
      expect(historicalStatsAfter.size).toBe(historicalStatsBefore.size);
      expect(historicalStatsAfter.mtimeMs).toBe(historicalStatsBefore.mtimeMs);
    }
  });

  it("36. real operational marker file is NOT created during offline test runs", () => {
    expect(fs.existsSync(CANONICAL_A3_03_LIVE_MARKER_PATH)).toBe(false);
  });

  it("37. executor enforces architectural isolation with zero database imports and zero active connection pools", () => {
    // 1. Static verification of direct dependencies in executor source code
    const executorSource = fs.readFileSync(
      path.resolve("scripts/openai-workspace-conversation-a3-live-03-executor.ts"),
      "utf8"
    );
    // Verifies no direct imports of relational/PostgreSQL database modules or drivers
    expect(executorSource).not.toMatch(
      /from\s+["'](pg|pg-pool|postgres|@vercel\/postgres|kysely|prisma|typeorm|sequelize)["']/
    );
    expect(executorSource).not.toContain("createPool");
    expect(executorSource).not.toContain("pg.Client");

    // 2. Runtime verification: confirms absence of database pool instances on globalThis
    expect(Object.prototype.hasOwnProperty.call(globalThis, "__pg_pool__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(globalThis, "__db_connection__")).toBe(false);
  });

  it("38. offline tests never issue real external network requests to OpenAI", async () => {
    let mockFetchCalled = false;
    const mock = createStrictTestFetch(async () => {
      mockFetchCalled = true;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "Isolated offline response" },
              finish_reason: "stop",
            },
          ],
          model: A3_03_TARGET_MODEL,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.ok).toBe(true);
    expect(mockFetchCalled).toBe(true);
    expect(mock.getCalls()[0]?.url).toBe(OPENAI_CHAT_COMPLETIONS_ENDPOINT);
  });

  // -------------------------------------------------------------------------
  // SCENARIOS 39-40: Operational CLI Isolation & Exit Code Verification
  // -------------------------------------------------------------------------

  it("39. CLI operational runner enforces globalThis.fetch, canonical marker path, and zero override parameters", () => {
    // 1. Structure check: OpenAIA303LiveCliRunner accepts only gateConfig and env
    expect(OpenAIA303LiveCliRunner.length).toBe(1);

    // 2. Functional check: Live runner binds strictly to globalThis.fetch
    class TestableLiveRunner extends OpenAIA303LiveCliRunner {
      public exposeTransport(): WorkspaceConversationFetchFn {
        return this.getTransport();
      }
    }
    const liveInstance = new TestableLiveRunner({ liveIndicator: "DISABLED" });
    expect(liveInstance.exposeTransport()).toBe(globalThis.fetch);

    // 3. Live runner executed with disabled gates aborts before touching canonical path
    return liveInstance.execute().then((result) => {
      expect(result.ok).toBe(false);
      expect(result.stage).toBe("EXECUTION_BLOCKED");
      expect(result.gateStatus).toBe("LIVE_DISABLED");
      expect(fs.existsSync(CANONICAL_A3_03_LIVE_MARKER_PATH)).toBe(false);
    });
  });

  it("40. runA303LiveCli direct invocation returns 1 when unconfigured", async () => {
    let capturedStderr = "";
    const exitCode = await runA303LiveCli(
      { NODE_ENV: "test" },
      {
        stdout: () => {},
        stderr: (t) => {
          capturedStderr += t;
        },
      }
    );

    expect(exitCode).toBe(1);
    expect(capturedStderr).toContain("[A3_03_LIVE_EXECUTOR_FAILURE]");
    expect(capturedStderr).toContain("A3_LIVE_03_EXECUTION_DISABLED_BY_DEFAULT");
  });

  // -------------------------------------------------------------------------
  // NEW SCENARIOS 41-46: Remediation R1 Specific Validations
  // -------------------------------------------------------------------------

  it("41. explicit environment injection enforces fail-closed behavior for active kill switch", async () => {
    let capturedStderr = "";
    const exitCode = await runA303LiveCli(
      {
        A3_LIVE_03_EXECUTION_ENABLED: "ENABLED",
        A3_LIVE_03_TICKET_AUTHORIZATION: expectedAuthToken,
        A3_LIVE_03_EXPECTED_AUTHORIZATION: expectedAuthToken,
        OPENAI_CONVERSATION_API_KEY: validSyntheticApiKey,
        WORKSPACE_CONVERSATION_KILL_SWITCH: "true",
      },
      {
        stdout: () => {},
        stderr: (t) => {
          capturedStderr += t;
        },
      }
    );

    expect(exitCode).toBe(1);
    expect(capturedStderr).toContain("[A3_03_LIVE_EXECUTOR_FAILURE]");
    expect(capturedStderr).toContain("WORKSPACE_CONVERSATION_KILL_SWITCH_ACTIVE");
    expect(fs.existsSync(CANONICAL_A3_03_LIVE_MARKER_PATH)).toBe(false);
  });

  it("42. explicit environment injection enforces fail-closed behavior for invalid kill switch", async () => {
    let capturedStderr = "";
    const exitCode = await runA303LiveCli(
      {
        A3_LIVE_03_EXECUTION_ENABLED: "ENABLED",
        A3_LIVE_03_TICKET_AUTHORIZATION: expectedAuthToken,
        A3_LIVE_03_EXPECTED_AUTHORIZATION: expectedAuthToken,
        OPENAI_CONVERSATION_API_KEY: validSyntheticApiKey,
        WORKSPACE_CONVERSATION_KILL_SWITCH: "non-boolean-malformed-flag",
      },
      {
        stdout: () => {},
        stderr: (t) => {
          capturedStderr += t;
        },
      }
    );

    expect(exitCode).toBe(1);
    expect(capturedStderr).toContain("[A3_03_LIVE_EXECUTOR_FAILURE]");
    expect(capturedStderr).toContain("WORKSPACE_CONVERSATION_KILL_SWITCH_INVALID");
    expect(fs.existsSync(CANONICAL_A3_03_LIVE_MARKER_PATH)).toBe(false);
  });

  it("43. post-reservation transport retrieval exception is caught, returns OUTCOME_INDETERMINATE and preserves marker", async () => {
    class FailingTransportRunner extends OpenAIA303ExecutorCore {
      protected override getTransport(): WorkspaceConversationFetchFn {
        throw new Error("TRANSPORT_INITIALIZATION_CATASTROPHIC_FAILURE");
      }
    }

    const runner = new FailingTransportRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath
    );

    const result = await runner.execute();
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("OUTCOME_INDETERMINATE");
    expect(result.technicalCode).toBe("OUTCOME_INDETERMINATE_UNEXPECTED_ERROR");
    expect(result.failureClass).toBe("unexpected_adapter_exception");
    expect(result.attemptCount).toBe(1);
    expect(result.retryCount).toBe(0);

    // Marker MUST be preserved on disk
    expect(fs.existsSync(testMarkerPath)).toBe(true);

    // Verify zero leakage of internal error message or stack
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("TRANSPORT_INITIALIZATION_CATASTROPHIC_FAILURE");
    expect(serialized).not.toContain("stack");
  });

  it("44. network fetch exception during dispatch is handled by adapter as UPSTREAM_ERROR, preserves marker on disk and leaks zero secrets", async () => {
    const mock = createStrictTestFetch(async () => {
      throw new Error("UNEXPECTED_CORE_SOCKET_EXPLOSION_TOP_SECRET");
    });

    const runner = new OpenAIA303OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("UPSTREAM_ERROR");
    expect(fs.existsSync(testMarkerPath)).toBe(true);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("TOP_SECRET");
    expect(serialized).not.toContain("stack");
  });

  it("45. symlink / reparse point in directory hierarchy is detected and rejected fail-closed", (ctx) => {
    const linkDir = path.join(tempTestDir, "symlink-subfolder");
    const targetDir = path.join(tempTestDir, "target-real-folder");
    fs.mkdirSync(targetDir, { recursive: true });

    let junctionCreated = false;
    try {
      fs.symlinkSync(targetDir, linkDir, "junction");
      junctionCreated = true;
    } catch {
      // Explicit, justified skip when the OS or sandbox policy blocks NTFS junction creation
      ctx.skip();
      return;
    }

    if (!junctionCreated) {
      ctx.skip();
      return;
    }

    // Assertions run strictly OUTSIDE any try/catch block
    const linkMarkerPath = path.join(linkDir, "attempt.marker");
    const reservation = acquirePhysicalAttemptReservation(linkMarkerPath);

    expect(reservation.acquired).toBe(false);
    expect(reservation.status).toBe("INSECURE_PATH_REJECTED");
    expect(reservation.technicalCode).toBe("INSECURE_PATH_REJECTED");

    // Verify absence of marker inside the redirected destination
    const targetMarkerPath = path.join(targetDir, "attempt.marker");
    expect(fs.existsSync(targetMarkerPath)).toBe(false);
    expect(fs.existsSync(linkMarkerPath)).toBe(false);
  });

  it("46. nested directory creation succeeds for secure path and static structure confirms re-validation occurs after mkdirSync and before openSync", () => {
    // 1. Functional positive test: nested directory creation and acquisition on secure path
    const deepMarkerPath = path.join(
      tempTestDir,
      "nested",
      "deeper",
      "valid-attempt.marker"
    );
    const reservation = acquirePhysicalAttemptReservation(deepMarkerPath);

    expect(reservation.acquired).toBe(true);
    expect(reservation.status).toBe("RESERVATION_ACQUIRED");
    expect(fs.existsSync(deepMarkerPath)).toBe(true);

    // 2. Deterministic static structural evidence: verify that in acquirePhysicalAttemptReservation,
    // validateMarkerPathSecurity is explicitly called AGAIN after fs.mkdirSync and before fs.openSync
    const executorSource = fs.readFileSync(
      path.resolve("scripts/openai-workspace-conversation-a3-live-03-executor.ts"),
      "utf8"
    );
    const fnStart = executorSource.indexOf("export function acquirePhysicalAttemptReservation(");
    expect(fnStart).toBeGreaterThan(0);
    const fnBody = executorSource.slice(fnStart, fnStart + 1500);

    const mkdirIdx = fnBody.indexOf("fs.mkdirSync(parentDir");
    expect(mkdirIdx).toBeGreaterThan(0);

    const openSyncIdx = fnBody.indexOf("fs.openSync(");
    expect(openSyncIdx).toBeGreaterThan(mkdirIdx);

    // Verify second invocation of validateMarkerPathSecurity strictly between mkdirSync and openSync
    const revalidationIdx = fnBody.indexOf("validateMarkerPathSecurity(resolved)", mkdirIdx);
    expect(revalidationIdx).toBeGreaterThan(mkdirIdx);
    expect(revalidationIdx).toBeLessThan(openSyncIdx);
  });
});
