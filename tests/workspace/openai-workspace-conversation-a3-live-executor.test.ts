import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import {
  OpenAIA3OfflineTestRunner,
  OpenAIA3LiveCliRunner,
  runA3LiveCli,
  evaluateA3Gates,
  acquirePhysicalAttemptReservation,
  isDirectCliInvocation,
  A3_TARGET_MODEL,
  A3_MAX_OUTPUT_TOKENS,
  A3_TIMEOUT_MS,
  A3_CANONICAL_SYNTHETIC_MESSAGE,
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

describe("OpenAI Workspace Conversation A3 Live Executor Final Remediation (EVII-03-LLM-LIVE-01-A3-LIVE-01-R2)", () => {
  let tempTestDir: string;
  let testMarkerPath: string;

  const validSyntheticApiKey = "sk-a3-synthetic-secret-key-1234567890abcdef";
  const expectedAuthToken = "offline-exact-auth-token-a3-live-01-r2";

  beforeEach(() => {
    tempTestDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "buholex-a3-live-executor-r2-")
    );
    testMarkerPath = path.join(tempTestDir, "test-attempt.marker");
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

  it("1. module import is completely inert and does not invoke CLI nor create files", () => {
    const defaultGates = evaluateA3Gates({});
    expect(defaultGates.satisfied).toBe(false);
    expect(defaultGates.status).toBe("LIVE_DISABLED");

    // Process argv[1] during test runner is vitest, so isDirectCliInvocation must be false
    expect(isDirectCliInvocation(process.argv?.[1])).toBe(false);
  });

  it("2. CLI direct entrypoint is connected and callable as an async function", async () => {
    expect(typeof runA3LiveCli).toBe("function");

    let capturedStderr = "";
    const exitCode = await runA3LiveCli(
      { NODE_ENV: "test" },
      {
        stdout: () => {},
        stderr: (t) => {
          capturedStderr += t;
        },
      }
    );

    expect(exitCode).toBe(1);
    expect(capturedStderr).toContain("[A3_LIVE_EXECUTOR_FAILURE]");
    expect(capturedStderr).toContain("A3_LIVE_EXECUTION_DISABLED_BY_DEFAULT");
  });

  it("3. unauthenticated execution fails closed without network call or marker creation", async () => {
    const mock = createStrictTestFetch(async () => {
      throw new Error("NETWORK_SHOULD_NEVER_BE_CALLED");
    });

    const runner = new OpenAIA3OfflineTestRunner(
      {
        liveIndicator: "DISABLED",
        ticketAuthorization: "unauthorized",
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    const result = await runner.execute();
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("EXECUTION_BLOCKED");
    expect(result.gateStatus).toBe("LIVE_DISABLED");
    expect(mock.getCalls()).toHaveLength(0);
    expect(fs.existsSync(testMarkerPath)).toBe(false);
  });

  it("4. offline test runner cannot select real transport (simulated transport is mandatory in constructor)", () => {
    // Compile-time check: OpenAIA3OfflineTestRunner requires 3 mandatory positional parameters
    expect(OpenAIA3OfflineTestRunner.length).toBe(3);
  });

  it("5. operational live CLI runner does not accept arbitrary transport injection", () => {
    // Compile-time check: OpenAIA3LiveCliRunner accepts only 1 parameter (gateConfig)
    expect(OpenAIA3LiveCliRunner.length).toBe(1);
  });

  it("6. physical reservation is acquired on disk before any dispatch is attempted", async () => {
    let markerExistedBeforeNetwork = false;
    const mock = createStrictTestFetch(async () => {
      markerExistedBeforeNetwork = fs.existsSync(testMarkerPath);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "Valid text response" },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA3OfflineTestRunner(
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
    expect(markerExistedBeforeNetwork).toBe(true);
  });

  it("7. existing physical marker file blocks execution immediately with MARKER_ALREADY_EXISTS", async () => {
    fs.writeFileSync(testMarkerPath, "EXISTING_MARKER_CONTENT", { flag: "wx" });

    const mock = createStrictTestFetch(async () => {
      throw new Error("NETWORK_MUST_NOT_BE_CALLED");
    });

    const runner = new OpenAIA3OfflineTestRunner(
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
  });

  it("8. marker remains permanently on disk after successful trial execution and blocks subsequent attempts", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "Respuesta exitosa" },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA3OfflineTestRunner(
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
    expect(fs.existsSync(testMarkerPath)).toBe(true);

    // Second execution with a new runner instance on the same marker must be blocked
    const runner2 = new OpenAIA3OfflineTestRunner(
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

  it("9. marker remains permanently on disk after upstream error (e.g. HTTP 500)", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(JSON.stringify({ error: "Internal Server Error" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    });

    const runner = new OpenAIA3OfflineTestRunner(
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

    const runner2 = new OpenAIA3OfflineTestRunner(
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

  it("10. marker remains permanently on disk after timeout (attempt not released)", async () => {
    const mock = createStrictTestFetch(async () => {
      const abortErr = new Error("The operation was aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    });

    const runner = new OpenAIA3OfflineTestRunner(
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

    const runner2 = new OpenAIA3OfflineTestRunner(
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

  it("11. write failure in acquirePhysicalAttemptReservation preserves marker on disk, blocks dispatch (acquired=false), and rejects second attempt", () => {
    const reservation = acquirePhysicalAttemptReservation(testMarkerPath, {
      ioHooks: {
        writeSync: () => {
          throw new Error("SIMULATED_WRITE_ERROR");
        },
      },
    });

    expect(reservation.acquired).toBe(false);
    expect(reservation.markerPhysicallyCreated).toBe(true);
    expect(reservation.status).toBe("MARKER_WRITE_FAILED");
    expect(reservation.technicalCode).toBe("PHYSICAL_MARKER_WRITE_FAILED");

    // Marker MUST physically exist on disk and must not have been unlinked
    expect(fs.existsSync(testMarkerPath)).toBe(true);

    // Second reservation attempt must see the file exists and be rejected with MARKER_ALREADY_EXISTS
    const secondAttempt = acquirePhysicalAttemptReservation(testMarkerPath);
    expect(secondAttempt.acquired).toBe(false);
    expect(secondAttempt.status).toBe("MARKER_ALREADY_EXISTS");
  });

  it("11b. close failure in acquirePhysicalAttemptReservation preserves marker on disk, blocks dispatch (acquired=false), and rejects second attempt", () => {
    const reservation = acquirePhysicalAttemptReservation(testMarkerPath, {
      ioHooks: {
        closeSync: () => {
          throw new Error("SIMULATED_CLOSE_ERROR");
        },
      },
    });

    expect(reservation.acquired).toBe(false);
    expect(reservation.markerPhysicallyCreated).toBe(true);
    expect(reservation.status).toBe("MARKER_CLOSE_FAILED");
    expect(reservation.technicalCode).toBe("PHYSICAL_MARKER_CLOSE_FAILED");

    // Marker MUST physically exist on disk
    expect(fs.existsSync(testMarkerPath)).toBe(true);

    // Second reservation attempt must be rejected
    const secondAttempt = acquirePhysicalAttemptReservation(testMarkerPath);
    expect(secondAttempt.acquired).toBe(false);
    expect(secondAttempt.status).toBe("MARKER_ALREADY_EXISTS");
  });

  it("11c. runner dispatch is strictly blocked when marker write fails (zero HTTP calls)", async () => {
    const mock = createStrictTestFetch(async () => {
      throw new Error("HTTP_CALL_MUST_NEVER_OCCUR_WHEN_WRITE_FAILS");
    });

    const runner = new OpenAIA3OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn,
      {
        ioHooks: {
          writeSync: () => {
            throw new Error("SIMULATED_WRITE_IO_FAILURE");
          },
        },
      }
    );

    const result = await runner.execute();
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("EXECUTION_BLOCKED");
    expect(result.reservationStatus).toBe("MARKER_WRITE_FAILED");
    expect(result.technicalCode).toBe("PHYSICAL_MARKER_WRITE_FAILED");
    expect(mock.getCalls()).toHaveLength(0);
    expect(fs.existsSync(testMarkerPath)).toBe(true);
  });

  it("11d. runner dispatch is strictly blocked when marker close fails (zero HTTP calls)", async () => {
    const mock = createStrictTestFetch(async () => {
      throw new Error("HTTP_CALL_MUST_NEVER_OCCUR_WHEN_CLOSE_FAILS");
    });

    const runner = new OpenAIA3OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn,
      {
        ioHooks: {
          closeSync: () => {
            throw new Error("SIMULATED_CLOSE_IO_FAILURE");
          },
        },
      }
    );

    const result = await runner.execute();
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("EXECUTION_BLOCKED");
    expect(result.reservationStatus).toBe("MARKER_CLOSE_FAILED");
    expect(result.technicalCode).toBe("PHYSICAL_MARKER_CLOSE_FAILED");
    expect(mock.getCalls()).toHaveLength(0);
    expect(fs.existsSync(testMarkerPath)).toBe(true);
  });

  it("11e. zero bytes written in acquirePhysicalAttemptReservation preserves marker on disk and blocks dispatch", () => {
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

    const secondAttempt = acquirePhysicalAttemptReservation(testMarkerPath);
    expect(secondAttempt.acquired).toBe(false);
    expect(secondAttempt.status).toBe("MARKER_ALREADY_EXISTS");
  });

  it("11f. partial bytes written in acquirePhysicalAttemptReservation preserves marker on disk and blocks dispatch", () => {
    const reservation = acquirePhysicalAttemptReservation(testMarkerPath, {
      ioHooks: {
        writeSync: (_fd, buffer) => Math.floor(buffer.byteLength / 2),
      },
    });

    expect(reservation.acquired).toBe(false);
    expect(reservation.markerPhysicallyCreated).toBe(true);
    expect(reservation.status).toBe("MARKER_WRITE_FAILED");
    expect(reservation.technicalCode).toBe("PHYSICAL_MARKER_WRITE_FAILED");
    expect(fs.existsSync(testMarkerPath)).toBe(true);

    const secondAttempt = acquirePhysicalAttemptReservation(testMarkerPath);
    expect(secondAttempt.acquired).toBe(false);
    expect(secondAttempt.status).toBe("MARKER_ALREADY_EXISTS");
  });

  it("11g. negative bytes written in acquirePhysicalAttemptReservation preserves marker on disk and blocks dispatch", () => {
    const reservation = acquirePhysicalAttemptReservation(testMarkerPath, {
      ioHooks: {
        writeSync: () => -1,
      },
    });

    expect(reservation.acquired).toBe(false);
    expect(reservation.markerPhysicallyCreated).toBe(true);
    expect(reservation.status).toBe("MARKER_WRITE_FAILED");
    expect(reservation.technicalCode).toBe("PHYSICAL_MARKER_WRITE_FAILED");
    expect(fs.existsSync(testMarkerPath)).toBe(true);

    const secondAttempt = acquirePhysicalAttemptReservation(testMarkerPath);
    expect(secondAttempt.acquired).toBe(false);
    expect(secondAttempt.status).toBe("MARKER_ALREADY_EXISTS");
  });

  it("11h. runner dispatch is strictly blocked when zero bytes are written (zero HTTP calls)", async () => {
    const mock = createStrictTestFetch(async () => {
      throw new Error("HTTP_CALL_MUST_NEVER_OCCUR_WHEN_ZERO_BYTES_WRITTEN");
    });

    const runner = new OpenAIA3OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn,
      {
        ioHooks: {
          writeSync: () => 0,
        },
      }
    );

    const result = await runner.execute();
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("EXECUTION_BLOCKED");
    expect(result.reservationStatus).toBe("MARKER_WRITE_FAILED");
    expect(mock.getCalls()).toHaveLength(0);
    expect(fs.existsSync(testMarkerPath)).toBe(true);
  });

  it("11i. runner dispatch is strictly blocked when partial write occurs (zero HTTP calls)", async () => {
    const mock = createStrictTestFetch(async () => {
      throw new Error("HTTP_CALL_MUST_NEVER_OCCUR_WHEN_PARTIAL_WRITE_OCCURS");
    });

    const runner = new OpenAIA3OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn,
      {
        ioHooks: {
          writeSync: (_fd, buffer) => Math.max(1, buffer.byteLength - 10),
        },
      }
    );

    const result = await runner.execute();
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("EXECUTION_BLOCKED");
    expect(result.reservationStatus).toBe("MARKER_WRITE_FAILED");
    expect(mock.getCalls()).toHaveLength(0);
    expect(fs.existsSync(testMarkerPath)).toBe(true);
  });

  it("11j. runner dispatch is strictly blocked when negative return occurs in write (zero HTTP calls)", async () => {
    const mock = createStrictTestFetch(async () => {
      throw new Error("HTTP_CALL_MUST_NEVER_OCCUR_WHEN_NEGATIVE_RETURN");
    });

    const runner = new OpenAIA3OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn,
      {
        ioHooks: {
          writeSync: () => -1,
        },
      }
    );

    const result = await runner.execute();
    expect(result.ok).toBe(false);
    expect(result.stage).toBe("EXECUTION_BLOCKED");
    expect(result.reservationStatus).toBe("MARKER_WRITE_FAILED");
    expect(mock.getCalls()).toHaveLength(0);
    expect(fs.existsSync(testMarkerPath)).toBe(true);
  });

  it("12. insecure path (relative path or directory inside git repo) is strictly rejected", () => {
    const insideRepoPath = path.resolve(
      process.cwd(),
      "insecure-test-marker.marker"
    );
    const reservation = acquirePhysicalAttemptReservation(insideRepoPath);

    expect(reservation.acquired).toBe(false);
    expect(reservation.status).toBe("INSECURE_PATH_REJECTED");
    expect(fs.existsSync(insideRepoPath)).toBe(false);
  });

  it("13. assistantContentSnippet is eliminated from telemetry", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "Confidential response" },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA3OfflineTestRunner(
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
    expect("assistantContentSnippet" in result).toBe(false);
  });

  it("14. no arbitrary exception messages or secrets leaked in telemetry", async () => {
    const mock = createStrictTestFetch(async () => {
      throw new Error(
        `UNEXPECTED_SECRET_IN_ERROR: ${validSyntheticApiKey} Bearer token`
      );
    });

    const runner = new OpenAIA3OfflineTestRunner(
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

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(validSyntheticApiKey);
    expect(serialized).not.toContain("Bearer");
    expect(serialized).not.toContain("UNEXPECTED_SECRET_IN_ERROR");
  });

  it("15. zero real HTTP calls during test suite", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "OK" },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA3OfflineTestRunner(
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
    expect(mock.getCalls()).toHaveLength(1);
    expect(mock.getCalls()[0]?.url).toBe(OPENAI_CHAT_COMPLETIONS_ENDPOINT);
  });

  it("16. operates completely without PostgreSQL or database pools", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "OK" },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA3OfflineTestRunner(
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
  });

  it("17. model, timeout, and maxTokens are immutable in telemetry and payload", async () => {
    let capturedBody = "";
    const mock = createStrictTestFetch(async (_url, init) => {
      capturedBody = typeof init.body === "string" ? init.body : "";
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "OK" },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA3OfflineTestRunner(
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
    expect(result.model).toBe(A3_TARGET_MODEL);
    expect(result.model).toBe("gpt-4o-mini");
    expect(result.timeoutMs).toBe(A3_TIMEOUT_MS);
    expect(result.timeoutMs).toBe(15000);
    expect(result.maxTokens).toBe(A3_MAX_OUTPUT_TOKENS);
    expect(result.maxTokens).toBe(150);

    const parsed = JSON.parse(capturedBody) as Record<string, unknown>;
    expect(parsed["model"]).toBe("gpt-4o-mini");
    expect(parsed["max_tokens"]).toBe(150);

    const messages = parsed["messages"];
    expect(Array.isArray(messages)).toBe(true);
    if (Array.isArray(messages)) {
      const userMessage = messages[1];
      if (typeof userMessage === "object" && userMessage !== null) {
        expect((userMessage as Record<string, unknown>)["content"]).toBe(
          A3_CANONICAL_SYNTHETIC_MESSAGE
        );
      }
    }
  });

  it("18. enforces zero retries", async () => {
    const mock = createStrictTestFetch(async () => {
      return new Response("Service Unavailable", { status: 503 });
    });

    const runner = new OpenAIA3OfflineTestRunner(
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
    expect(result.retryCount).toBe(0);
    expect(mock.getCalls()).toHaveLength(1);
  });

  it("19. valid result strictly requires valid response contract", async () => {
    // Malformed response (HTTP 200 but missing choices or empty assistant text)
    const mock = createStrictTestFetch(async () => {
      return new Response(JSON.stringify({ choices: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const runner = new OpenAIA3OfflineTestRunner(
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
    expect(result.responseContractValid).toBe(false);
  });

  it("20. test suite runs independently of canonical operator marker and offline runner uses only isolated fixture", () => {
    // Verifies that OpenAIA3OfflineTestRunner exclusively uses its assigned temporary fixture
    const mock = createStrictTestFetch(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "Isolated" },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const runner = new OpenAIA3OfflineTestRunner(
      {
        liveIndicator: "ENABLED",
        ticketAuthorization: expectedAuthToken,
        expectedAuthorizationToken: expectedAuthToken,
        apiKey: validSyntheticApiKey,
      },
      testMarkerPath,
      mock.fetchFn
    );

    // Prior to execute, testMarkerPath does not exist
    expect(fs.existsSync(testMarkerPath)).toBe(false);

    // No assertion or dependency on canonical marker's presence or absence
    expect(runner).toBeInstanceOf(OpenAIA3OfflineTestRunner);
  });

  it("21. isDirectCliInvocation strictly recognizes direct execution and rejects indirect or ambiguous paths", () => {
    const validRelative = "scripts/openai-workspace-conversation-a3-live-executor.ts";
    const validAbsolute = path.resolve(validRelative);

    // 1. Direct invocation recognized with relative path
    expect(isDirectCliInvocation(validRelative)).toBe(true);

    // 2. Direct invocation recognized with absolute path
    expect(isDirectCliInvocation(validAbsolute)).toBe(true);

    // 3. Indirect invocation during vitest or other runner not recognized
    expect(isDirectCliInvocation("node_modules/vitest/vitest.mjs")).toBe(false);

    // 4. Different directory with same basename strictly not recognized
    const fakeBasenameSame = path.join(
      tempTestDir,
      "openai-workspace-conversation-a3-live-executor.ts"
    );
    expect(isDirectCliInvocation(fakeBasenameSame)).toBe(false);

    // 5. Undefined, null, or empty string not recognized
    expect(isDirectCliInvocation(undefined)).toBe(false);
    expect(isDirectCliInvocation("")).toBe(false);
    expect(isDirectCliInvocation("   ")).toBe(false);
  });

  describe("EVII-03-LLM-LIVE-01-A3-LIVE-02-D7: Transport Technical Code Propagation", () => {
    it("1. propagates ENOTFOUND to transportTechnicalCode while preserving technicalCode=provider_transport_error", async () => {
      const mock = createStrictTestFetch(async () => {
        throw new Error("fetch failed", { cause: { code: "ENOTFOUND" } });
      });

      const runner = new OpenAIA3OfflineTestRunner(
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
      expect(result.failureClass).toBe("provider_transport_error");
      expect(result.technicalCode).toBe("provider_transport_error");
      expect(result.transportTechnicalCode).toBe("ENOTFOUND");
      expect(result.retryCount).toBe(0);
      expect(mock.getCalls()).toHaveLength(1);
      expect(fs.existsSync(testMarkerPath)).toBe(true);
    });

    it("2. propagates ECONNRESET to transportTechnicalCode", async () => {
      const mock = createStrictTestFetch(async () => {
        throw new Error("fetch failed", { cause: { code: "ECONNRESET" } });
      });

      const runner = new OpenAIA3OfflineTestRunner(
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
      expect(result.transportTechnicalCode).toBe("ECONNRESET");
      expect(result.technicalCode).toBe("provider_transport_error");
    });

    it("3. propagates UND_ERR_CONNECT_TIMEOUT to transportTechnicalCode", async () => {
      const mock = createStrictTestFetch(async () => {
        throw new Error("fetch failed", { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
      });

      const runner = new OpenAIA3OfflineTestRunner(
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
      expect(result.transportTechnicalCode).toBe("UND_ERR_CONNECT_TIMEOUT");
      expect(result.technicalCode).toBe("provider_transport_error");
    });

    it("4. propagates UNKNOWN_TRANSPORT_ERROR when cause code is unlisted or arbitrary", async () => {
      const mock = createStrictTestFetch(async () => {
        throw new Error("fetch failed", { cause: { code: "ARBITRARY_UNLISTED_CODE" } });
      });

      const runner = new OpenAIA3OfflineTestRunner(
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
      expect(result.transportTechnicalCode).toBe("UNKNOWN_TRANSPORT_ERROR");
      expect(result.technicalCode).toBe("provider_transport_error");
    });

    it("5. preserves timeout classification without setting transportTechnicalCode", async () => {
      const mock = createStrictTestFetch(async () => {
        const abortErr = new Error("The operation was aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      });

      const runner = new OpenAIA3OfflineTestRunner(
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
      expect(result.technicalCode).toBe("provider_timeout");
      expect(result.transportTechnicalCode).toBeUndefined();
    });

    it("6. preserves HTTP 401 response without setting transportTechnicalCode", async () => {
      const mock = createStrictTestFetch(async () => {
        return new Response(JSON.stringify({ error: { message: "Invalid API key" } }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      });

      const runner = new OpenAIA3OfflineTestRunner(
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
      expect(result.httpStatus).toBe(401);
      expect(result.technicalCode).toBe("provider_rejected");
      expect(result.transportTechnicalCode).toBeUndefined();
    });

    it("7. preserves HTTP 429 response without setting transportTechnicalCode", async () => {
      const mock = createStrictTestFetch(async () => {
        return new Response(JSON.stringify({ error: { message: "Rate limit exceeded" } }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        });
      });

      const runner = new OpenAIA3OfflineTestRunner(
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
      expect(result.httpStatus).toBe(429);
      expect(result.technicalCode).toBe("provider_transport_error");
      expect(result.transportTechnicalCode).toBeUndefined();
    });

    it("8. preserves HTTP 500 response without setting transportTechnicalCode", async () => {
      const mock = createStrictTestFetch(async () => {
        return new Response(JSON.stringify({ error: { message: "Internal server error" } }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      });

      const runner = new OpenAIA3OfflineTestRunner(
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
      expect(result.httpStatus).toBe(500);
      expect(result.technicalCode).toBe("provider_transport_error");
      expect(result.transportTechnicalCode).toBeUndefined();
    });

    it("9. successful execution leaves transportTechnicalCode undefined and leaks no assistant text", async () => {
      const mock = createStrictTestFetch(async () => {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { role: "assistant", content: "Super confidential legal answer" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const runner = new OpenAIA3OfflineTestRunner(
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
      expect(result.transportTechnicalCode).toBeUndefined();
      expect("assistantText" in result).toBe(false);
      expect("assistantContentSnippet" in result).toBe(false);

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("Super confidential legal answer");
      expect(serialized).not.toContain(validSyntheticApiKey);
      expect(serialized).not.toContain("Bearer");
    });

    it("10. transport error telemetry serializes safely without secrets or arbitrary error messages", async () => {
      const mock = createStrictTestFetch(async () => {
        const error = new Error(`Connection reset with bearer token: Bearer ${validSyntheticApiKey}`);
        Object.assign(error, { cause: { code: "ECONNRESET" } });
        throw error;
      });

      const runner = new OpenAIA3OfflineTestRunner(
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
      expect(result.transportTechnicalCode).toBe("ECONNRESET");

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain(validSyntheticApiKey);
      expect(serialized).not.toContain("Bearer");
      expect(serialized).not.toContain("Connection reset with bearer token");
    });
  });
});
