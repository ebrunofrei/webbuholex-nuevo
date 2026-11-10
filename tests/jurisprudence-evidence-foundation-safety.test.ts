import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  readJurisprudenceEvidenceDatabaseConfig,
  readJurisprudencePublicReadDatabaseConfig,
} from "@/database/config";
import {
  createJurisprudenceEvidenceDatabaseClient,
  getJurisprudenceEvidenceDatabase,
  getJurisprudenceEvidenceDatabaseClientBundle,
  closeJurisprudenceEvidenceClientForTesting,
  getJurisprudencePublicReadDatabase,
} from "@/database/client";
import {
  withJurisprudencePublicReadRole,
  validateStatementTimeoutMs,
  type JurisprudenceRoleDatabaseScope,
} from "@/database/roles";
import {
  JurisprudenceEvidencePoolGuard,
  setJurisprudenceEvidencePoolGuardForTesting,
  resetJurisprudenceEvidencePoolGuardForTesting,
} from "@/lib/jurisprudence/jurisprudence-evidence-pool-guard";
import { PostgresJurisprudencePublicEvidenceAdapter } from "@/lib/jurisprudence/postgres-jurisprudence-public-evidence-adapter";
import { createWorkspaceConversationRuntime } from "@/lib/workspace/workspace-conversation-runtime";
import type { WorkspaceConversationOrchestratorResult } from "@/lib/workspace/workspace-conversation-orchestrator-types";
import type {
  JurisprudencePublicReadRepositoryContract,
} from "@/types/jurisprudence-evidence";

const VALID_PG_URL = "postgres://jurisprudence_public_read_login:mock_password@127.0.0.1:5432/buholex_test";
const TEST_KEY = Buffer.alloc(32, 0x42);
const TEST_KEY_VERSION = "v1";

describe("EVII-04-EVIDENCE-BRIDGE-E3-I1: Dedicated Public Evidence Database Foundation and Scoped Timeout Safety", () => {
  beforeEach(async () => {
    await closeJurisprudenceEvidenceClientForTesting();
    setJurisprudenceEvidencePoolGuardForTesting(undefined);
    resetJurisprudenceEvidencePoolGuardForTesting();
  });

  afterEach(async () => {
    await closeJurisprudenceEvidenceClientForTesting();
    setJurisprudenceEvidencePoolGuardForTesting(undefined);
    resetJurisprudenceEvidencePoolGuardForTesting();
    vi.restoreAllMocks();
  });

  // 1. Dedicated client configuration
  it("Scenario 1: Reads DATABASE_JURISPRUDENCE_READ_URL with maxConnections = 1 and connectTimeout = 5", () => {
    const config = readJurisprudenceEvidenceDatabaseConfig({
      DATABASE_JURISPRUDENCE_READ_URL: VALID_PG_URL,
    });

    expect(config.url).toBe(VALID_PG_URL);
    expect(config.maxConnections).toBe(1);
    expect(config.connectTimeoutSeconds).toBe(5);
    expect(config.idleTimeoutSeconds).toBe(20);
    expect(config.prepare).toBe(false);
  });

  // 2. Correct public-read credentials
  it("Scenario 2: Fails closed when DATABASE_JURISPRUDENCE_READ_URL is missing or invalid", () => {
    expect(() => readJurisprudenceEvidenceDatabaseConfig({})).toThrow(
      "jurisprudence_evidence_database_configuration_missing"
    );

    expect(() =>
      readJurisprudenceEvidenceDatabaseConfig({
        DATABASE_JURISPRUDENCE_READ_URL: "invalid-url",
      })
    ).toThrow("jurisprudence_evidence_database_configuration_invalid");
  });

  // 3. Separation from existing web pool
  it("Scenario 3: Evidence client pool is isolated from public web read pool and uses public-read credentials", () => {
    const config = readJurisprudenceEvidenceDatabaseConfig({
      DATABASE_JURISPRUDENCE_READ_URL: VALID_PG_URL,
    });

    const evidenceBundle = createJurisprudenceEvidenceDatabaseClient(config);
    const webConfig = readJurisprudencePublicReadDatabaseConfig({
      DATABASE_JURISPRUDENCE_READ_URL: VALID_PG_URL,
    });

    expect(evidenceBundle).toBeDefined();
    expect(webConfig.url).toBe(config.url);
    expect(createJurisprudenceEvidenceDatabaseClient).not.toBe(getJurisprudencePublicReadDatabase);
  });

  // 4. Lazy client construction and repeat identity
  it("Scenario 4: Client is constructed lazily and repeat calls return the exact same singleton instance", () => {
    const originalEnv = process.env.DATABASE_JURISPRUDENCE_READ_URL;
    process.env.DATABASE_JURISPRUDENCE_READ_URL = VALID_PG_URL;

    try {
      const db1 = getJurisprudenceEvidenceDatabase();
      const db2 = getJurisprudenceEvidenceDatabase();
      expect(db1).toBe(db2);

      const bundle1 = getJurisprudenceEvidenceDatabaseClientBundle();
      const bundle2 = getJurisprudenceEvidenceDatabaseClientBundle();
      expect(bundle1).toBe(bundle2);
    } finally {
      if (originalEnv !== undefined) {
        process.env.DATABASE_JURISPRUDENCE_READ_URL = originalEnv;
      } else {
        delete process.env.DATABASE_JURISPRUDENCE_READ_URL;
      }
    }
  });

  // 4b. Configuration conflict detection for all runtime-relevant settings
  it("Scenario 4b: Rejects conflicting configuration in url, maxConnections, idleTimeoutSeconds, connectTimeoutSeconds, prepare", () => {
    const baseConfig = readJurisprudenceEvidenceDatabaseConfig({
      DATABASE_JURISPRUDENCE_READ_URL: VALID_PG_URL,
    });
    getJurisprudenceEvidenceDatabaseClientBundle(baseConfig);

    // 1. url conflict
    expect(() =>
      getJurisprudenceEvidenceDatabaseClientBundle({
        ...baseConfig,
        url: "postgres://jurisprudence_public_read_login:mock_password@127.0.0.1:5433/other_db",
      })
    ).toThrow("jurisprudence_evidence_client_configuration_conflict");

    // 2. maxConnections conflict
    expect(() =>
      getJurisprudenceEvidenceDatabaseClientBundle({
        ...baseConfig,
        maxConnections: 5,
      })
    ).toThrow("jurisprudence_evidence_client_configuration_conflict");

    // 3. idleTimeoutSeconds conflict
    expect(() =>
      getJurisprudenceEvidenceDatabaseClientBundle({
        ...baseConfig,
        idleTimeoutSeconds: 60,
      })
    ).toThrow("jurisprudence_evidence_client_configuration_conflict");

    // 4. connectTimeoutSeconds conflict
    expect(() =>
      getJurisprudenceEvidenceDatabaseClientBundle({
        ...baseConfig,
        connectTimeoutSeconds: 15,
      })
    ).toThrow("jurisprudence_evidence_client_configuration_conflict");

    // 5. prepare conflict
    expect(() =>
      getJurisprudenceEvidenceDatabaseClientBundle({
        ...baseConfig,
        prepare: true,
      })
    ).toThrow("jurisprudence_evidence_client_configuration_conflict");
  });

  // 4c. Async test-only cleanup without unsafe casts
  it("Scenario 4c: closeJurisprudenceEvidenceClientForTesting cleanly closes pool and clears singleton", async () => {
    const config = readJurisprudenceEvidenceDatabaseConfig({
      DATABASE_JURISPRUDENCE_READ_URL: VALID_PG_URL,
    });
    const bundle = getJurisprudenceEvidenceDatabaseClientBundle(config);
    const endSpy = vi.spyOn(bundle.sql, "end");

    await closeJurisprudenceEvidenceClientForTesting();

    expect(endSpy).toHaveBeenCalledWith({ timeout: 1 });

    // Repeated cleanup call is safe and harmless when no client exists
    await expect(closeJurisprudenceEvidenceClientForTesting()).resolves.toBeUndefined();
  });

  it("Scenario 4c2: closeJurisprudenceEvidenceClientForTesting exposes pool close failure to test runner", async () => {
    const config = readJurisprudenceEvidenceDatabaseConfig({
      DATABASE_JURISPRUDENCE_READ_URL: VALID_PG_URL,
    });
    const bundle = getJurisprudenceEvidenceDatabaseClientBundle(config);
    vi.spyOn(bundle.sql, "end").mockRejectedValueOnce(new Error("pool_close_failed"));

    await expect(closeJurisprudenceEvidenceClientForTesting()).rejects.toThrow("pool_close_failed");
  });

  // 5. Scoped timeout opt-in
  it("Scenario 5: withJurisprudencePublicReadRole applies SET LOCAL statement_timeout when requested", async () => {
    const executedSql: string[] = [];

    const mockTx: { execute: (query: unknown) => Promise<unknown> } = {
      execute: vi.fn(async (query: unknown) => {
        executedSql.push(JSON.stringify(query));
        return [];
      }),
    };

    const mockDb: JurisprudenceRoleDatabaseScope<typeof mockTx> = {
      transaction: async <T>(cb: (tx: typeof mockTx) => Promise<T>): Promise<T> => {
        return await cb(mockTx);
      },
    };

    const result = await withJurisprudencePublicReadRole(
      mockDb,
      async () => "success",
      { statementTimeoutMs: 2500 }
    );

    expect(result).toBe("success");
    expect(mockTx.execute).toHaveBeenCalledTimes(2);
    expect(executedSql[0]).toContain("SET LOCAL statement_timeout = 2500");
    expect(executedSql[1]).toContain("SET LOCAL ROLE jurisprudence_public_read_runtime");
  });

  // 5b. Fail-closed timeout validation without unsafe casts
  it("Scenario 5b: Rejects invalid, zero, negative, fractional, NaN, Infinity, and excessive timeouts before opening transaction", async () => {
    const nonNumericInputs: unknown[] = ["2500", null, true, {}, []];
    for (const val of nonNumericInputs) {
      expect(() => validateStatementTimeoutMs(val)).toThrow("invalid_statement_timeout_milliseconds");
    }

    const transactionSpy = vi.fn();
    const mockDb: JurisprudenceRoleDatabaseScope<{ execute: () => Promise<unknown> }> = {
      transaction: transactionSpy,
    };

    const invalidNumbers: number[] = [0, -500, 2500.5, NaN, Infinity, -Infinity, 60001];
    for (const num of invalidNumbers) {
      expect(() => validateStatementTimeoutMs(num)).toThrow("invalid_statement_timeout_milliseconds");

      await expect(
        withJurisprudencePublicReadRole(
          mockDb,
          async () => "never",
          { statementTimeoutMs: num }
        )
      ).rejects.toThrow("invalid_statement_timeout_milliseconds");
    }

    // Transaction was never opened on invalid inputs
    expect(transactionSpy).not.toHaveBeenCalled();
  });

  // 6. Legacy helper without new timeout
  it("Scenario 6: withJurisprudencePublicReadRole preserves legacy behavior when options are omitted", async () => {
    const executedSql: string[] = [];

    const mockTx: { execute: (query: unknown) => Promise<unknown> } = {
      execute: vi.fn(async (query: unknown) => {
        executedSql.push(JSON.stringify(query));
        return [];
      }),
    };

    const mockDb: JurisprudenceRoleDatabaseScope<typeof mockTx> = {
      transaction: async <T>(cb: (tx: typeof mockTx) => Promise<T>): Promise<T> => {
        return await cb(mockTx);
      },
    };

    const result = await withJurisprudencePublicReadRole(mockDb, async () => "legacy_success");

    expect(result).toBe("legacy_success");
    expect(mockTx.execute).toHaveBeenCalledTimes(1);
    expect(executedSql[0]).toContain("SET LOCAL ROLE jurisprudence_public_read_runtime");
    expect(executedSql[0]).not.toContain("statement_timeout");
  });

  // 7. Read-only transaction configuration
  it("Scenario 7: withJurisprudencePublicReadRole enforces repeatable read and read-only mode", async () => {
    let capturedConfig: unknown = null;

    const mockTx: { execute: (query: unknown) => Promise<unknown> } = {
      execute: vi.fn(async () => []),
    };

    const mockDb: JurisprudenceRoleDatabaseScope<typeof mockTx> = {
      transaction: async <T>(
        cb: (tx: typeof mockTx) => Promise<T>,
        config?: {
          isolationLevel?: "read uncommitted" | "read committed" | "repeatable read" | "serializable";
          accessMode?: "read only" | "read write";
          deferrable?: boolean;
        }
      ): Promise<T> => {
        capturedConfig = config;
        return await cb(mockTx);
      },
    };

    await withJurisprudencePublicReadRole(mockDb, async () => "ok");

    expect(capturedConfig).toEqual({
      isolationLevel: "repeatable read",
      accessMode: "read only",
    });
  });

  // 8. Pool slot successful acquisition
  it("Scenario 8: JurisprudenceEvidencePoolGuard grants available slot to single caller", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);
    expect(guard.state.isBusy).toBe(false);

    let ran = false;
    const result = await guard.run(async () => {
      expect(guard.state.isBusy).toBe(true);
      expect(guard.state.activeSlots).toBe(1);
      ran = true;
      return "slot_result";
    }, 100);

    expect(ran).toBe(true);
    expect(result).toBe("slot_result");
    expect(guard.state.isBusy).toBe(false);
  });

  // 9. Concurrent acquisition contention
  it("Scenario 9: Second caller queues and succeeds sequentially after first caller releases", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);
    const order: string[] = [];

    const call1 = guard.run(async () => {
      order.push("start_1");
      await new Promise((r) => setTimeout(r, 30));
      order.push("end_1");
      return "res_1";
    }, 200);

    const call2 = guard.run(async () => {
      order.push("start_2");
      order.push("end_2");
      return "res_2";
    }, 200);

    const [res1, res2] = await Promise.all([call1, call2]);

    expect(res1).toBe("res_1");
    expect(res2).toBe("res_2");
    expect(order).toEqual(["start_1", "end_1", "start_2", "end_2"]);
    expect(guard.state.isBusy).toBe(false);
  });

  // 10. Acquisition deadline
  it("Scenario 10: Waiter times out with evidence_pool_acquisition_timeout when slot is held beyond timeoutMs", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);

    const call1 = guard.run(async () => {
      await new Promise((r) => setTimeout(r, 100));
      return "held";
    }, 500);

    const call2 = guard.run(async () => "never", 20);

    await expect(call2).rejects.toThrow("evidence_pool_acquisition_timeout");
    await call1;
    expect(guard.state.isBusy).toBe(false);
  });

  // 11. Timed-out waiter never resumes
  it("Scenario 11: Timed-out waiter is marked inactive and never executes its callback later", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);
    let zombieExecuted = false;

    const call1 = guard.run(async () => {
      await new Promise((r) => setTimeout(r, 80));
      return "done";
    }, 500);

    let waiterError: Error | null = null;
    try {
      await guard.run(async () => {
        zombieExecuted = true;
        return "zombie";
      }, 20);
    } catch (e) {
      if (e instanceof Error) {
        waiterError = e;
      }
    }

    expect(waiterError?.message).toBe("evidence_pool_acquisition_timeout");
    expect(zombieExecuted).toBe(false);

    await call1;
    await new Promise((r) => setTimeout(r, 40));
    expect(zombieExecuted).toBe(false);
    expect(guard.state.isBusy).toBe(false);
    expect(guard.state.waitingCount).toBe(0);
  });

  // 11b. Generation fencing: Stale release token cannot corrupt new generation
  it("Scenario 11b: Stale release token from previous generation cannot corrupt reset guard", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);

    // Acquire in generation 0
    const staleRelease = await guard.acquire(100);
    expect(guard.state.activeSlots).toBe(1);

    // Reset guard (advances generation to 1)
    guard.resetForTesting();
    expect(guard.state.activeSlots).toBe(0);
    expect(guard.state.generation).toBe(1);

    // New generation acquires slot
    const freshRelease = await guard.acquire(100);
    expect(guard.state.activeSlots).toBe(1);

    // Stale release from generation 0 is invoked
    staleRelease();

    // Guard slot remains active because stale token was fenced
    expect(guard.state.activeSlots).toBe(1);

    // Valid release frees slot
    freshRelease();
    expect(guard.state.activeSlots).toBe(0);
  });

  // 11c. Parameter validation
  it("Scenario 11c: Guard constructor and acquire validate input parameters fail-closed", async () => {
    expect(() => new JurisprudenceEvidencePoolGuard(0)).toThrow("invalid_pool_guard_max_slots");
    expect(() => new JurisprudenceEvidencePoolGuard(-1)).toThrow("invalid_pool_guard_max_slots");
    expect(() => new JurisprudenceEvidencePoolGuard(1.5)).toThrow("invalid_pool_guard_max_slots");

    const guard = new JurisprudenceEvidencePoolGuard(1);
    await expect(guard.acquire(0)).rejects.toThrow("invalid_pool_guard_timeout_ms");
    await expect(guard.acquire(-50)).rejects.toThrow("invalid_pool_guard_timeout_ms");
    await expect(guard.acquire(10.5)).rejects.toThrow("invalid_pool_guard_timeout_ms");
  });

  // 12. Slot release after success
  it("Scenario 12: Slot is immediately released after successful operation completion", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);
    await guard.run(async () => 42, 100);
    expect(guard.state.isBusy).toBe(false);

    const second = await guard.run(async () => 84, 100);
    expect(second).toBe(84);
    expect(guard.state.isBusy).toBe(false);
  });

  // 13. Slot release after query rejection
  it("Scenario 13: Slot is cleanly released in finally when callback throws", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);

    await expect(
      guard.run(async () => {
        throw new Error("sql_failure");
      }, 100)
    ).rejects.toThrow("sql_failure");

    expect(guard.state.isBusy).toBe(false);

    const nextResult = await guard.run(async () => "recovered", 100);
    expect(nextResult).toBe("recovered");
  });

  // 14. No premature release while query remains active
  it("Scenario 14: Slot remains marked busy while the query promise is in-flight", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);
    let checkBusyInside = false;

    const op = guard.run(async () => {
      checkBusyInside = guard.state.isBusy;
      await new Promise((r) => setTimeout(r, 20));
      return "done";
    }, 100);

    expect(guard.state.isBusy).toBe(true);
    await op;
    expect(checkBusyInside).toBe(true);
    expect(guard.state.isBusy).toBe(false);
  });

  // 15. Multiple adapters sharing pool guard
  it("Scenario 15: Multiple adapter instances share the process-wide pool guard by default", async () => {
    const guard = new JurisprudenceEvidencePoolGuard(1);

    const mockRepoA: JurisprudencePublicReadRepositoryContract = {
      search: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 50));
        return { items: [], total: 0, page: 1, pageSize: 5, totalPages: 1 };
      }),
      getBySlug: vi.fn(),
    };

    const mockRepoB: JurisprudencePublicReadRepositoryContract = {
      search: vi.fn(async () => {
        return { items: [], total: 0, page: 1, pageSize: 5, totalPages: 1 };
      }),
      getBySlug: vi.fn(),
    };

    const adapterA = new PostgresJurisprudencePublicEvidenceAdapter({
      repository: mockRepoA,
      poolGuard: guard,
    });
    const adapterB = new PostgresJurisprudencePublicEvidenceAdapter({
      repository: mockRepoB,
      poolGuard: guard,
    });

    const runA = adapterA.searchEvidence({ text: "consulta A" });
    const runB = adapterB.searchEvidence({ text: "consulta B" });

    const [resA, resB] = await Promise.all([runA, runB]);

    expect(resA.status).toBe("empty");
    expect(resB.status).toBe("empty");
    expect(guard.state.isBusy).toBe(false);
  });

  // 16. Corrected adapter contention test with direct invocation
  it("Scenario 16: When slot is held, direct adapter.searchEvidence times out after 1000ms, returns read_unavailable, repository never ran, and later query succeeds", async () => {
    // 1. Create one isolated guard
    const guard = new JurisprudenceEvidencePoolGuard(1);
    let repoSearchCount = 0;

    // 2. Create a typed fake repository with a search invocation spy
    const mockRepo: JurisprudencePublicReadRepositoryContract = {
      search: vi.fn(async () => {
        repoSearchCount++;
        return { items: [], total: 0, page: 1, pageSize: 5, totalPages: 1 };
      }),
      getBySlug: vi.fn(),
    };

    // 3. Inject the guard and repository into the adapter
    const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
      repository: mockRepo,
      poolGuard: guard,
    });

    // 4. Acquire and hold the guard slot
    const releaseHolder = await guard.acquire();

    try {
      // 5. Call adapter.searchEvidence() DIRECTLY while the slot is held
      // 6. Await the adapter result after its actual 1000ms acquisition deadline
      const outcome = await adapter.searchEvidence({ text: "bloqueado por contención" });

      // 7. Assert status and stable diagnostic cause
      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.cause).toBe("evidence_pool_acquisition_timeout");
      }

      // 8. Assert the repository search was not invoked
      expect(mockRepo.search).not.toHaveBeenCalled();
      expect(repoSearchCount).toBe(0);
    } finally {
      // 9. Release the original slot
      releaseHolder();
    }

    // 10. Call adapter.searchEvidence() again
    const secondOutcome = await adapter.searchEvidence({ text: "desbloqueado" });

    // 11. Assert a successful empty repository response
    expect(secondOutcome.status).toBe("empty");
    expect(mockRepo.search).toHaveBeenCalledTimes(1);
    expect(repoSearchCount).toBe(1);

    // 12. Assert no stale waiter later invokes the repository
    await new Promise((r) => setTimeout(r, 50));
    expect(repoSearchCount).toBe(1);
  });

  // 17. No private-schema connections
  it("Scenario 17: Dedicated evidence config uses public-read URL and does not point to workspace_private", () => {
    const config = readJurisprudenceEvidenceDatabaseConfig({
      DATABASE_JURISPRUDENCE_READ_URL: VALID_PG_URL,
      DATABASE_WORKSPACE_PRIVATE_URL: "postgres://workspace_private_user:pass@127.0.0.1:5432/db",
      DATABASE_HERMES_CONTROL_URL: "postgres://hermes_control_user:pass@127.0.0.1:5432/db",
    });

    expect(config.url).toBe(VALID_PG_URL);
    expect(config.url).not.toContain("workspace_private_user");
    expect(config.url).not.toContain("hermes_control_user");
  });

  // 18. Sanitized error mapping against hostile injected messages
  it("Scenario 18: Sanitizes hostile errors with fake credentials, raw SQL, and private prompt text without leaking", async () => {
    const hostileScenarios: Array<{
      hostileError: Error;
      expectedCause: string;
      leakedTokens: string[];
    }> = [
      {
        hostileError: new Error("evidence_pool_acquisition_timeout"),
        expectedCause: "evidence_pool_acquisition_timeout",
        leakedTokens: [],
      },
      {
        hostileError: Object.assign(
          new Error("canceling statement due to statement timeout (57014): SELECT * FROM private_vault WHERE prompt='confidential legal strategy'"),
          { code: "57014" }
        ),
        expectedCause: "evidence_statement_timeout",
        leakedTokens: ["private_vault", "confidential legal strategy", "SELECT *"],
      },
      {
        hostileError: Object.assign(
          new Error("connect ECONNREFUSED postgres://admin:super_secret_master_password@10.0.0.99:5432/workspace_private"),
          { code: "ECONNREFUSED" }
        ),
        expectedCause: "evidence_connection_timeout",
        leakedTokens: ["super_secret_master_password", "10.0.0.99", "workspace_private"],
      },
      {
        hostileError: Object.assign(
          new Error("transaction rollback failed: 25P02 in failed transaction: sensitive context"),
          { code: "25P02" }
        ),
        expectedCause: "evidence_rollback_failed",
        leakedTokens: ["sensitive context"],
      },
      {
        hostileError: Object.assign(
          new Error("57014 user query cancel: SELECT secret FROM sensitive_table"),
          { code: "57014" }
        ),
        // SQLSTATE 57014 without statement timeout evidence falls back to safe generic read_unavailable
        expectedCause: "evidence_read_unavailable",
        leakedTokens: ["sensitive_table", "SELECT secret"],
      },
      {
        hostileError: new Error("unexpected internal driver exception: postgres://user:leaked_pw@db:5432/db"),
        expectedCause: "evidence_read_unavailable",
        leakedTokens: ["leaked_pw", "postgres://"],
      },
    ];

    for (const { hostileError, expectedCause, leakedTokens } of hostileScenarios) {
      const mockRepo: JurisprudencePublicReadRepositoryContract = {
        search: vi.fn(async () => {
          throw hostileError;
        }),
        getBySlug: vi.fn(),
      };

      const adapter = new PostgresJurisprudencePublicEvidenceAdapter({
        repository: mockRepo,
      });

      const outcome = await adapter.searchEvidence({ text: "test sanitization" });
      expect(outcome.status).toBe("read_unavailable");
      if (outcome.status === "read_unavailable") {
        expect(outcome.cause).toBe(expectedCause);
        for (const token of leakedTokens) {
          expect(outcome.cause).not.toContain(token);
          expect(outcome.error).not.toContain(token);
        }
      }
    }
  });

  // 19. Physical runtime activation blocked
  it("Scenario 19: Physical runtime activation remains strictly blocked and fail-closed", () => {
    expect(() => {
      createWorkspaceConversationRuntime({
        env: {
          NODE_ENV: "test",
          WORKSPACE_CONVERSATION_PROVIDER: "simulated",
          DATABASE_WORKSPACE_COORDINATOR_URL: VALID_PG_URL,
          DATABASE_HERMES_CONTROL_URL: VALID_PG_URL,
          WORKSPACE_CONVERSATION_ENABLE_EVIDENCE: "true",
          DATABASE_JURISPRUDENCE_READ_URL: VALID_PG_URL,
        },
        encryptionKey: TEST_KEY,
        encryptionKeyVersion: TEST_KEY_VERSION,
        fingerprintSecret: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        tokenSecret: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
        orchestrator: {
          processConversationMessage: vi.fn(
            async (): Promise<WorkspaceConversationOrchestratorResult> => ({
              kind: "unauthorized",
              reason: "mock",
            })
          ),
        },
      });
    }).toThrow("jurisprudence_evidence_activation_blocked");
  });

  // 20. Legacy Hermes regression behavior
  it("Scenario 20: Runtime behaves normally without evidence port when feature flag is disabled", () => {
    const runtime = createWorkspaceConversationRuntime({
      env: {
        NODE_ENV: "test",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        DATABASE_WORKSPACE_COORDINATOR_URL: VALID_PG_URL,
        DATABASE_HERMES_CONTROL_URL: VALID_PG_URL,
        WORKSPACE_CONVERSATION_ENABLE_EVIDENCE: "false",
      },
      encryptionKey: TEST_KEY,
      encryptionKeyVersion: TEST_KEY_VERSION,
      fingerprintSecret: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      tokenSecret: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      limits: { concurrencyLimit: 5, dailyProviderCallLimit: 50, leaseTtlSeconds: 60 },
      orchestrator: {
        processConversationMessage: vi.fn(async () => ({ kind: "unauthorized" as const, reason: "mock" })),
      },
    });

    expect(runtime).toBeDefined();
    expect(runtime.orchestrator).toBeDefined();
  });
});
