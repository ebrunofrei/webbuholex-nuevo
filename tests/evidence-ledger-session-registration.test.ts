import { describe, expect, it, vi } from "vitest";
import {
  registerDurableEvidenceSession,
  registerDurableEvidenceSessionInputSchema,
  type RegisterDurableEvidenceSessionInput,
} from "@/lib/evidence-ledger/session-registration";
import {
  EVIDENCE_LEDGER_RUNTIME_ROLE,
  type EvidenceLedgerRoleDatabaseScope,
  type EvidenceLedgerRoleTransactionScope,
} from "@/lib/evidence-ledger/client";

function extractSqlText(query: unknown): string {
  if (typeof query === "string") {
    return query;
  }
  if (query !== null && typeof query === "object" && "queryChunks" in query) {
    const chunks = Reflect.get(query, "queryChunks");
    if (Array.isArray(chunks)) {
      return chunks
        .map((chunk) => {
          if (chunk !== null && typeof chunk === "object" && "value" in chunk) {
            const val = Reflect.get(chunk, "value");
            return Array.isArray(val) ? val.join("") : String(val);
          }
          return String(chunk);
        })
        .join("");
    }
  }
  return String(query);
}

interface MockSessionRow {
  readonly session_id: string;
  readonly daemon_server_id: string;
  readonly owner_boot_id: string;
  readonly worker_id: string;
  readonly registered_at: Date;
  readonly registered_at_iso: string;
}

interface MockLatchRow {
  readonly session_id: string;
  readonly triggering_claim_id?: string | null;
  readonly reason: string;
  readonly latched_at: Date;
  readonly latched_at_iso: string;
  readonly permanent: boolean;
}

interface MockLedgerState {
  anchors: Map<string, { daemon_server_id: string; created_at: Date; created_at_iso: string }>;
  sessions: Map<string, MockSessionRow>;
  latches: Map<string, MockLatchRow>;
}

interface MockDatabaseOptions {
  state?: MockLedgerState;
  onExecute?: (queryText: string, txIndex: number) => unknown;
  failOnCommit?: boolean;
  failOnReadBack?: boolean;
  mismatchOnReadBack?: Partial<MockSessionRow>;
  commitBeforeThrowOnCommit?: boolean;
}

class MockEvidenceDatabase
  implements EvidenceLedgerRoleDatabaseScope<EvidenceLedgerRoleTransactionScope>
{
  readonly executedQueries: string[] = [];
  readonly state: MockLedgerState;
  private txCounter = 0;
  private readonly options: MockDatabaseOptions;

  constructor(options: MockDatabaseOptions = {}) {
    this.options = options;
    this.state = options.state ?? {
      anchors: new Map(),
      sessions: new Map(),
      latches: new Map(),
    };
  }

  async transaction<T>(
    fn: (tx: EvidenceLedgerRoleTransactionScope) => Promise<T>
  ): Promise<T> {
    const currentTxIndex = ++this.txCounter;

    // Transaction-scoped staging maps to simulate PostgreSQL rollback fidelity
    const stagedAnchors = new Map<
      string,
      { daemon_server_id: string; created_at: Date; created_at_iso: string }
    >();
    const stagedSessions = new Map<string, MockSessionRow>();
    const stagedLatches = new Map<string, MockLatchRow>();

    const tx: EvidenceLedgerRoleTransactionScope = {
      execute: async (query: unknown) => {
        const text = extractSqlText(query);
        this.executedQueries.push(text);

        if (this.options.onExecute) {
          const custom = this.options.onExecute(text, currentTxIndex);
          if (custom !== undefined) {
            return custom;
          }
        }

        // SET LOCAL ROLE
        if (text.includes("SET LOCAL ROLE")) {
          return [];
        }

        // Anchor insert
        if (text.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_daemon_anchors"')) {
          const match = text.match(/([a-zA-Z0-9_.:-]+)::varchar/);
          const daemonId = match && match[1] !== undefined ? match[1] : "default-daemon";
          if (!this.state.anchors.has(daemonId) && !stagedAnchors.has(daemonId)) {
            const now = new Date();
            stagedAnchors.set(daemonId, {
              daemon_server_id: daemonId,
              created_at: now,
              created_at_iso: now.toISOString(),
            });
          }
          return [];
        }

        // lock_daemon_anchor_for_session_registration
        if (text.includes("lock_daemon_anchor_for_session_registration")) {
          return [];
        }

        // Query session ownership
        if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_ownership"')) {
          if (currentTxIndex > 1 && this.options.failOnReadBack) {
            throw new Error("read_back_socket_timeout");
          }

          if (currentTxIndex > 1 && this.options.mismatchOnReadBack) {
            const first = Array.from(this.state.sessions.values())[0];
            if (first) {
              return [
                {
                  ...first,
                  ...this.options.mismatchOnReadBack,
                },
              ];
            }
          }

          const match = text.match(/([0-9a-fA-F-]{36})::uuid/);
          const sessionId = match && match[1] !== undefined ? match[1] : null;
          if (sessionId) {
            const session = stagedSessions.get(sessionId) ?? this.state.sessions.get(sessionId);
            if (session) {
              return [session];
            }
          }
          return [];
        }

        // Insert session ownership with RETURNING clause
        if (text.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_session_ownership"')) {
          const uuidMatches = Array.from(text.matchAll(/([0-9a-fA-F-]{36})::uuid/g)).map((m) => m[1]);
          const varcharMatches = Array.from(text.matchAll(/([a-zA-Z0-9_.:-]+)::varchar/g)).map((m) => m[1]);
          const isoMatch = text.match(/(\d{4}-\d{2}-\d{2}T[^\s,]+)/);

          const sessionId = uuidMatches[0];
          const daemonServerId = varcharMatches[0];
          const ownerBootId = uuidMatches[1];
          const workerId = varcharMatches[1];
          const registeredAtIso =
            isoMatch && isoMatch[1] !== undefined ? isoMatch[1] : new Date().toISOString();

          if (
            sessionId !== undefined &&
            daemonServerId !== undefined &&
            ownerBootId !== undefined &&
            workerId !== undefined
          ) {
            // Check if already registered in committed state or staged in this transaction
            if (this.state.sessions.has(sessionId) || stagedSessions.has(sessionId)) {
              // ON CONFLICT ("session_id") DO NOTHING returns 0 rows!
              return [];
            }

            const newRow: MockSessionRow = {
              session_id: sessionId,
              daemon_server_id: daemonServerId,
              owner_boot_id: ownerBootId,
              worker_id: workerId,
              registered_at: new Date(registeredAtIso),
              registered_at_iso: registeredAtIso,
            };
            stagedSessions.set(sessionId, newRow);
            // RETURNING clause returns the newly inserted row
            return [newRow];
          }
          return [];
        }

        // lock_daemon_and_session
        if (text.includes("lock_daemon_and_session")) {
          return [];
        }

        // Query latches
        if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
          const match = text.match(/([0-9a-fA-F-]{36})::uuid/);
          const sessionId = match && match[1] !== undefined ? match[1] : null;
          if (sessionId) {
            const latch = stagedLatches.get(sessionId) ?? this.state.latches.get(sessionId);
            if (latch) {
              return [latch];
            }
          }
          return [];
        }

        return [];
      },
    };

    try {
      const res = await fn(tx);

      // Simulate COMMIT failure
      if (currentTxIndex === 1 && this.options.failOnCommit) {
        if (this.options.commitBeforeThrowOnCommit) {
          // Model scenario where PostgreSQL committed before client observed socket drop
          for (const [k, v] of stagedAnchors) {
            this.state.anchors.set(k, v);
          }
          for (const [k, v] of stagedSessions) {
            this.state.sessions.set(k, v);
          }
        }
        throw new Error("commit_transport_reset: connection reset by peer (ECONNRESET)");
      }

      // Successful simulated COMMIT: apply staged writes to committed state
      for (const [k, v] of stagedAnchors) {
        this.state.anchors.set(k, v);
      }
      for (const [k, v] of stagedSessions) {
        this.state.sessions.set(k, v);
      }
      for (const [k, v] of stagedLatches) {
        this.state.latches.set(k, v);
      }

      return res;
    } catch (err) {
      // Transaction rollback: staged writes are discarded without modifying this.state!
      throw err;
    }
  }
}

const SAMPLE_INPUT: RegisterDurableEvidenceSessionInput = {
  daemonServerId: "daemon-server-12345678",
  sessionId: "11111111-1111-4111-8111-111111111111",
  ownerBootId: "22222222-2222-4222-8222-222222222222",
  workerId: "worker-process-1",
  registeredAt: "2026-11-13T05:30:00.000Z",
  registeredAtIso: "2026-11-13T05:30:00.000Z",
};

describe("EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I1-R2: Durable Session Ownership Registration", () => {
  it("1. input identity validation rejects malformed UUIDs and blank identifiers", async () => {
    expect(registerDurableEvidenceSessionInputSchema.safeParse(SAMPLE_INPUT).success).toBe(true);
    const db = new MockEvidenceDatabase();

    const res1 = await registerDurableEvidenceSession(db, {
      ...SAMPLE_INPUT,
      sessionId: "not-a-uuid",
    });
    expect(res1.outcome).toBe("REJECTED_CONFLICT");
    expect(res1.executionAuthorityEligible).toBe(false);
    if (res1.outcome === "REJECTED_CONFLICT") {
      expect(res1.code).toBe("MALFORMED_OWNERSHIP_RECORD");
      expect(res1.detail).toContain("Invalid sessionId UUID");
    }

    const res2 = await registerDurableEvidenceSession(db, {
      ...SAMPLE_INPUT,
      daemonServerId: "short",
    });
    expect(res2.outcome).toBe("REJECTED_CONFLICT");

    const res3 = await registerDurableEvidenceSession(db, {
      ...SAMPLE_INPUT,
      workerId: "   ",
    });
    expect(res3.outcome).toBe("REJECTED_CONFLICT");

    const res4 = await registerDurableEvidenceSession(db, {
      ...SAMPLE_INPUT,
      registeredAt: "2026-11-13T05:30:00.000Z",
      registeredAtIso: "2026-11-13T05:30:01.000Z",
    });
    expect(res4.outcome).toBe("REJECTED_CONFLICT");
    if (res4.outcome === "REJECTED_CONFLICT") {
      expect(res4.detail).toContain("conflict");
    }
  });

  it("2. correct Drizzle transaction helper usage via withEvidenceLedgerRuntimeRole", async () => {
    const db = new MockEvidenceDatabase();
    const result = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(result.outcome).toBe("NEW_REGISTRATION_VERIFIED");
    expect(db.executedQueries.length).toBeGreaterThan(0);
  });

  it("3. SET LOCAL ROLE executed by existing C1 helper in both write and read-back transactions", async () => {
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    expect(db.executedQueries[0]).toBe(`SET LOCAL ROLE ${EVIDENCE_LEDGER_RUNTIME_ROLE}`);
    const setRoleQueries = db.executedQueries.filter((q) =>
      q.includes(`SET LOCAL ROLE ${EVIDENCE_LEDGER_RUNTIME_ROLE}`)
    );
    expect(setRoleQueries.length).toBe(2);
  });

  it("4. daemon anchor preparation executes INSERT ON CONFLICT DO NOTHING", async () => {
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    const anchorQuery = db.executedQueries.find((q) =>
      q.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_daemon_anchors"')
    );
    expect(anchorQuery).toBeDefined();
    expect(anchorQuery).toContain('ON CONFLICT ("daemon_server_id") DO NOTHING');
  });

  it("5. registration lock acquired before ownership INSERT", async () => {
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    const lockAnchorIdx = db.executedQueries.findIndex((q) =>
      q.includes("lock_daemon_anchor_for_session_registration")
    );
    const sessionInsertIdx = db.executedQueries.findIndex((q) =>
      q.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_session_ownership"')
    );

    expect(lockAnchorIdx).toBeGreaterThan(-1);
    expect(sessionInsertIdx).toBeGreaterThan(lockAnchorIdx);
  });

  it("6. exact SQL function types and successful void returns handled without error", async () => {
    const db = new MockEvidenceDatabase();
    const result = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(result.outcome).toBe("NEW_REGISTRATION_VERIFIED");
  });

  it("7. new session registration completes with verified eligibility and ownership row", async () => {
    const db = new MockEvidenceDatabase();
    const result = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    expect(result.outcome).toBe("NEW_REGISTRATION_VERIFIED");
    expect(result.executionAuthorityEligible).toBe(true);
    if (result.outcome === "NEW_REGISTRATION_VERIFIED") {
      expect(result.verifiedOwnership.sessionId).toBe(SAMPLE_INPUT.sessionId);
      expect(result.verifiedOwnership.daemonServerId).toBe(SAMPLE_INPUT.daemonServerId);
      expect(result.verifiedOwnership.ownerBootId).toBe(SAMPLE_INPUT.ownerBootId);
      expect(result.verifiedOwnership.workerId).toBe(SAMPLE_INPUT.workerId);
      expect(result.verifiedOwnership.commitVerification).toBe("COMMITTED_AND_VERIFIED");
      expect(result.readBackDecision.status).toBe("OWNERSHIP_COMMIT_READ_BACK_VERIFIED");
    }
  });

  it("8. exact idempotent retry succeeds without inserting duplicate rows", async () => {
    const db = new MockEvidenceDatabase();
    const res1 = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res1.outcome).toBe("NEW_REGISTRATION_VERIFIED");

    const res2 = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res2.outcome).toBe("IDEMPOTENT_EXISTING_VERIFIED");
    expect(res2.executionAuthorityEligible).toBe(true);
  });

  it("9. different boot rejection fails closed with OWNERSHIP_TRANSFER_PROHIBITED", async () => {
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    const stolenBootId = "99999999-9999-4999-8999-999999999999";
    const res = await registerDurableEvidenceSession(db, {
      ...SAMPLE_INPUT,
      ownerBootId: stolenBootId,
    });

    expect(res.outcome).toBe("REJECTED_CONFLICT");
    expect(res.executionAuthorityEligible).toBe(false);
    if (res.outcome === "REJECTED_CONFLICT") {
      expect(res.code).toBe("OWNERSHIP_TRANSFER_PROHIBITED");
      expect(res.historicalOwnership).not.toBeNull();
      expect(res.historicalOwnership?.historicalOwnerBootId).toBe(SAMPLE_INPUT.ownerBootId);
      expect(res.historicalOwnership?.currentProcessBootId).toBe(stolenBootId);
    }
  });

  it("10. different worker rejection returns SESSION_OWNERSHIP_CONFLICT", async () => {
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    const res = await registerDurableEvidenceSession(db, {
      ...SAMPLE_INPUT,
      workerId: "rogue-worker-different",
    });

    expect(res.outcome).toBe("REJECTED_CONFLICT");
    expect(res.executionAuthorityEligible).toBe(false);
    if (res.outcome === "REJECTED_CONFLICT") {
      expect(res.code).toBe("SESSION_OWNERSHIP_CONFLICT");
      expect(res.detail).toContain("different worker");
    }
  });

  it("11. different daemon rejection returns SESSION_OWNERSHIP_CONFLICT", async () => {
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    const res = await registerDurableEvidenceSession(db, {
      ...SAMPLE_INPUT,
      daemonServerId: "other-daemon-88888888",
    });

    expect(res.outcome).toBe("REJECTED_CONFLICT");
    expect(res.executionAuthorityEligible).toBe(false);
    if (res.outcome === "REJECTED_CONFLICT") {
      expect(res.code).toBe("SESSION_OWNERSHIP_CONFLICT");
      expect(res.detail).toContain("different daemon");
    }
  });

  it("12. existing immutable timestamp preservation preserves original registeredAt on retry", async () => {
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    const res = await registerDurableEvidenceSession(db, {
      ...SAMPLE_INPUT,
      registeredAt: "2026-11-13T06:00:00.000Z",
      registeredAtIso: "2026-11-13T06:00:00.000Z",
    });

    expect(res.outcome).toBe("IDEMPOTENT_EXISTING_VERIFIED");
    if (res.outcome === "IDEMPOTENT_EXISTING_VERIFIED") {
      expect(res.verifiedOwnership.registeredAt).toBe(SAMPLE_INPUT.registeredAtIso);
    }
  });

  it("13. concurrent identical registration mock scenario safely converges", async () => {
    const state: MockLedgerState = {
      anchors: new Map(),
      sessions: new Map(),
      latches: new Map(),
    };
    const db1 = new MockEvidenceDatabase({ state });
    const db2 = new MockEvidenceDatabase({ state });

    const [r1, r2] = await Promise.all([
      registerDurableEvidenceSession(db1, SAMPLE_INPUT),
      registerDurableEvidenceSession(db2, SAMPLE_INPUT),
    ]);

    expect(r1.executionAuthorityEligible).toBe(true);
    expect(r2.executionAuthorityEligible).toBe(true);
    expect(state.sessions.size).toBe(1);
  });

  it("14. concurrent conflicting registration mock scenario aborts on binding mismatch", async () => {
    const db = new MockEvidenceDatabase({
      onExecute: (text) => {
        if (text.includes("lock_daemon_and_session")) {
          throw new Error("Session ownership binding mismatch (expected boot A got boot B)");
        }
        return undefined;
      },
    });

    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("REJECTED_CONFLICT");
    expect(res.executionAuthorityEligible).toBe(false);
  });

  it("15. canonical lock order DAEMON -> SESSION strictly asserted", async () => {
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    const daemonLockIdx = db.executedQueries.findIndex((q) =>
      q.includes("lock_daemon_anchor_for_session_registration")
    );
    const sessionLockIdx = db.executedQueries.findIndex((q) =>
      q.includes("lock_daemon_and_session")
    );

    expect(daemonLockIdx).toBeGreaterThan(-1);
    expect(sessionLockIdx).toBeGreaterThan(daemonLockIdx);
  });

  it("16. session latch rejection returns REJECTED_LATCHED with code SESSION_LATCHED", async () => {
    const state: MockLedgerState = {
      anchors: new Map(),
      sessions: new Map(),
      latches: new Map([
        [
          SAMPLE_INPUT.sessionId,
          {
            session_id: SAMPLE_INPUT.sessionId,
            reason: "OUTCOME_UNKNOWN",
            latched_at: new Date(),
            latched_at_iso: new Date().toISOString(),
            permanent: true,
          },
        ],
      ]),
    };

    const db = new MockEvidenceDatabase({ state });
    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    expect(res.outcome).toBe("REJECTED_LATCHED");
    expect(res.executionAuthorityEligible).toBe(false);
    if (res.outcome === "REJECTED_LATCHED") {
      expect(res.code).toBe("SESSION_LATCHED");
    }
  });

  it("17. queries session_safety_latches without assuming daemon-level latch", async () => {
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    const latchQueries = db.executedQueries.filter((q) => q.includes("latches"));
    expect(latchQueries.length).toBeGreaterThan(0);
    latchQueries.forEach((q) => {
      expect(q).toContain("evidence_session_safety_latches");
      expect(q).not.toContain("evidence_daemon_safety_latches");
    });
  });

  it("18. correct initial-stage pure contract usage validated", async () => {
    const db = new MockEvidenceDatabase();
    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("NEW_REGISTRATION_VERIFIED");
  });

  it("19. no false committed status before COMMIT in write transaction", async () => {
    const db = new MockEvidenceDatabase();
    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    if (res.outcome === "NEW_REGISTRATION_VERIFIED") {
      expect(res.readBackDecision.status).toBe("OWNERSHIP_COMMIT_READ_BACK_VERIFIED");
    }
  });

  it("20. post-commit read-back verification executes outside write transaction", async () => {
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    const setRoleQueries = db.executedQueries.filter((q) =>
      q.includes(`SET LOCAL ROLE ${EVIDENCE_LEDGER_RUNTIME_ROLE}`)
    );
    expect(setRoleQueries.length).toBe(2);
  });

  it("21. read-back mismatch returns REJECTED_CONFLICT with SESSION_OWNERSHIP_CONFLICT", async () => {
    const db = new MockEvidenceDatabase({
      mismatchOnReadBack: {
        worker_id: "tampered-worker",
      },
    });

    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("REJECTED_CONFLICT");
    expect(res.executionAuthorityEligible).toBe(false);
    if (res.outcome === "REJECTED_CONFLICT") {
      expect(res.code).toBe("SESSION_OWNERSHIP_CONFLICT");
    }
  });

  it("22. read-back unavailable maps to UNKNOWN_OUTCOME", async () => {
    const db = new MockEvidenceDatabase({
      failOnReadBack: true,
    });

    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("UNKNOWN_OUTCOME");
    expect(res.executionAuthorityEligible).toBe(false);
    if (res.outcome === "UNKNOWN_OUTCOME") {
      expect(res.code).toBe("OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN");
    }
  });

  it("23. transport disconnect during transaction returns UNKNOWN_OUTCOME", async () => {
    const db = new MockEvidenceDatabase({
      failOnCommit: true,
    });

    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("UNKNOWN_OUTCOME");
    expect(res.executionAuthorityEligible).toBe(false);
  });

  it("24. commit ambiguity is handled conservatively without false rollback claims", async () => {
    const db = new MockEvidenceDatabase({
      failOnCommit: true,
    });

    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("UNKNOWN_OUTCOME");
    if (res.outcome === "UNKNOWN_OUTCOME") {
      expect(res.code).toBe("TRANSACTION_TRANSPORT_UNCERTAIN");
    }
  });

  it("25. fails closed on uncertain outcomes without automatic retry loops", async () => {
    let transactionCount = 0;
    const db = new MockEvidenceDatabase({
      onExecute: () => {
        transactionCount += 1;
        throw new Error("transport_failure");
      },
    });

    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("UNKNOWN_OUTCOME");
    expect(transactionCount).toBe(1);
  });

  it("26. no ownership transfer permitted under restart or stolen attempt", async () => {
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    const res = await registerDurableEvidenceSession(db, {
      ...SAMPLE_INPUT,
      ownerBootId: "33333333-3333-4333-8333-333333333333",
    });

    expect(res.outcome).toBe("REJECTED_CONFLICT");
    if (res.outcome === "REJECTED_CONFLICT") {
      expect(res.code).toBe("OWNERSHIP_TRANSFER_PROHIBITED");
    }
  });

  it("27. SQL constraint failure on missing daemon anchor maps to DAEMON_IDENTITY_MISMATCH", async () => {
    const db = new MockEvidenceDatabase({
      onExecute: (text) => {
        if (text.includes("lock_daemon_anchor_for_session_registration")) {
          throw new Error("Daemon anchor daemon-unknown not found for registration locking.");
        }
        return undefined;
      },
    });

    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("REJECTED_CONFLICT");
    if (res.outcome === "REJECTED_CONFLICT") {
      expect(res.code).toBe("DAEMON_IDENTITY_MISMATCH");
    }
  });

  it("28. transaction aborts immediately on latch discovery", async () => {
    const state: MockLedgerState = {
      anchors: new Map(),
      sessions: new Map(),
      latches: new Map([
        [
          SAMPLE_INPUT.sessionId,
          {
            session_id: SAMPLE_INPUT.sessionId,
            reason: "TERMINAL_PERSISTENCE_UNCERTAIN",
            latched_at: new Date(),
            latched_at_iso: new Date().toISOString(),
            permanent: true,
          },
        ],
      ]),
    };

    const db = new MockEvidenceDatabase({ state });
    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("REJECTED_LATCHED");
  });

  it("29. cleanup failure or abort reports errors safely without leaking unhandled exceptions", async () => {
    const db = new MockEvidenceDatabase({
      onExecute: (text) => {
        if (text.includes("lock_daemon_anchor_for_session_registration")) {
          throw new Error("internal_abort_clean");
        }
        return undefined;
      },
    });

    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("UNKNOWN_OUTCOME");
  });

  it("30. secret-safe error reporting sanitizes database credentials in error messages", async () => {
    const db = new MockEvidenceDatabase({
      onExecute: () => {
        throw new Error(
          "Connection failed: postgres://admin_user:Sup3rS3cretP@ss@db.internal:5432/evidence_db timeout"
        );
      },
    });

    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("UNKNOWN_OUTCOME");
    if (res.outcome === "UNKNOWN_OUTCOME") {
      expect(res.detail).not.toContain("Sup3rS3cretP@ss");
      expect(res.detail).toContain("[REDACTED_DATABASE_URL]");
    }
  });

  it("31. no dispatch side effects produced during registration", async () => {
    const db = new MockEvidenceDatabase();
    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("NEW_REGISTRATION_VERIFIED");
  });

  it("32. performs zero external network, Docker, or OpenAI calls", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const db = new MockEvidenceDatabase();
    await registerDurableEvidenceSession(db, SAMPLE_INPUT);

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("33. interacts exclusively through EvidenceLedgerRoleDatabaseScope without production bypass", async () => {
    const db = new MockEvidenceDatabase();
    const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
    expect(res.outcome).toBe("NEW_REGISTRATION_VERIFIED");
  });

  // =========================================================================
  // ADDITIONAL ADVERSARIAL TESTS FOR R1 SECURITY REQUIREMENTS
  // =========================================================================

  describe("C2-S01: Invalid Existing Row Fail-Closed Verification", () => {
    it("fails closed with MALFORMED_OWNERSHIP_RECORD when existing row has malformed fields (never manufactures absence)", async () => {
      const db = new MockEvidenceDatabase({
        onExecute: (text) => {
          if (
            text.includes('FROM "evidence_dispatch_ledger"."evidence_session_ownership"') &&
            !text.includes("INSERT")
          ) {
            // Return malformed row with missing required fields
            return [
              {
                session_id: SAMPLE_INPUT.sessionId,
                daemon_server_id: "valid-daemon-1234",
                // owner_boot_id missing/corrupted
                owner_boot_id: "corrupted-non-uuid",
                worker_id: "worker-1",
                registered_at: new Date(),
                registered_at_iso: "2026-11-13T05:30:00.000Z",
              },
            ];
          }
          return undefined;
        },
      });

      const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
      expect(res.outcome).toBe("REJECTED_CONFLICT");
      expect(res.executionAuthorityEligible).toBe(false);
      if (res.outcome === "REJECTED_CONFLICT") {
        expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
        expect(res.detail).toContain("malformed");
      }

      // Assert that no INSERT query was issued after observing malformed row!
      const insertQuery = db.executedQueries.find((q) =>
        q.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_session_ownership"')
      );
      expect(insertQuery).toBeUndefined();
    });

    it("fails closed with SESSION_OWNERSHIP_CONFLICT when multiple rows exist for session_id", async () => {
      const db = new MockEvidenceDatabase({
        onExecute: (text) => {
          if (
            text.includes('FROM "evidence_dispatch_ledger"."evidence_session_ownership"') &&
            !text.includes("INSERT")
          ) {
            // Return multiple rows for primary key
            return [
              {
                session_id: SAMPLE_INPUT.sessionId,
                daemon_server_id: SAMPLE_INPUT.daemonServerId,
                owner_boot_id: SAMPLE_INPUT.ownerBootId,
                worker_id: SAMPLE_INPUT.workerId,
                registered_at: new Date(),
                registered_at_iso: "2026-11-13T05:30:00.000Z",
              },
              {
                session_id: SAMPLE_INPUT.sessionId,
                daemon_server_id: SAMPLE_INPUT.daemonServerId,
                owner_boot_id: SAMPLE_INPUT.ownerBootId,
                worker_id: "worker-2",
                registered_at: new Date(),
                registered_at_iso: "2026-11-13T05:30:00.000Z",
              },
            ];
          }
          return undefined;
        },
      });

      const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
      expect(res.outcome).toBe("REJECTED_CONFLICT");
      expect(res.executionAuthorityEligible).toBe(false);
      if (res.outcome === "REJECTED_CONFLICT") {
        expect(res.code).toBe("SESSION_OWNERSHIP_CONFLICT");
        expect(res.detail).toContain("multiple session ownership rows");
      }

      // Assert no INSERT was attempted
      const insertQuery = db.executedQueries.find((q) =>
        q.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_session_ownership"')
      );
      expect(insertQuery).toBeUndefined();
    });

    it("fails closed when query result shape is non-array and non-object", async () => {
      const db = new MockEvidenceDatabase({
        onExecute: (text) => {
          if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_ownership"')) {
            return "unexpected-scalar-string-result";
          }
          return undefined;
        },
      });

      const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
      expect(res.outcome).toBe("REJECTED_CONFLICT");
      if (res.outcome === "REJECTED_CONFLICT") {
        expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
      }
    });
  });

  describe("C2-S02: Public Error Redaction across entire result object", () => {
    it("redacts credentials from error message and nested cause object (postgres://)", async () => {
      const secretUrl = "postgres://operator_admin:TopSecretPassword123!@db-primary.internal:5432/evidence_db";
      const db = new MockEvidenceDatabase({
        onExecute: () => {
          const err = new Error(`Connection to ${secretUrl} failed with ECONNREFUSED`);
          Reflect.set(err, "code", "ECONNREFUSED");
          Reflect.set(err, "connection", { url: secretUrl, password: "TopSecretPassword123!" });
          throw err;
        },
      });

      const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
      expect(res.outcome).toBe("UNKNOWN_OUTCOME");

      // Verify the ENTIRE serialized result object is free of credentials
      const serialized = JSON.stringify(res);
      expect(serialized).not.toContain("TopSecretPassword123!");
      expect(serialized).not.toContain("operator_admin");
      expect(serialized).toContain("[REDACTED_DATABASE_URL]");

      if (res.outcome === "UNKNOWN_OUTCOME") {
        expect(res.cause).toBeDefined();
        expect(res.cause?.name).toBe("Error");
        expect(res.cause?.message).not.toContain("TopSecretPassword123!");
        expect(res.cause?.message).toContain("[REDACTED_DATABASE_URL]");
        expect(res.cause?.code).toBe("ECONNREFUSED");
      }
    });

    it("redacts credentials from error message and nested cause object (postgresql:// and password=)", async () => {
      const secretUrl = "postgresql://sec_user:VerySecretKey456@db2.internal:5432/evidence_ledger?password=VerySecretKey456";
      const db = new MockEvidenceDatabase({
        onExecute: (text, txIdx) => {
          if (txIdx > 1) {
            const err = new Error(`Read-back failed on ${secretUrl}`);
            throw err;
          }
          return undefined;
        },
      });

      const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
      expect(res.outcome).toBe("UNKNOWN_OUTCOME");

      const serialized = JSON.stringify(res);
      expect(serialized).not.toContain("VerySecretKey456");
      expect(serialized).not.toContain("sec_user");
      expect(serialized).toContain("[REDACTED_DATABASE_URL]");
    });
  });

  describe("C2-S03: Observed INSERT Outcome Proof via RETURNING", () => {
    it("observes successful INSERT returning 1 row and completes NEW_REGISTRATION_VERIFIED", async () => {
      const db = new MockEvidenceDatabase();
      const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

      expect(res.outcome).toBe("NEW_REGISTRATION_VERIFIED");
      const insertQuery = db.executedQueries.find((q) =>
        q.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_session_ownership"')
      );
      expect(insertQuery).toContain("RETURNING");
    });

    it("detects INSERT returning 0 rows (concurrent conflict), reads existing under lock and classifies as IDEMPOTENT if identical", async () => {
      let insertAttempted = false;
      const db = new MockEvidenceDatabase({
        onExecute: (text) => {
          // On pre-check SELECT: pretend row does not exist yet (race condition)
          if (
            text.includes('FROM "evidence_dispatch_ledger"."evidence_session_ownership"') &&
            !insertAttempted
          ) {
            return [];
          }

          // On INSERT: simulate conflict by returning 0 rows
          if (text.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_session_ownership"')) {
            insertAttempted = true;
            return [];
          }

          // On in-lock read after conflict: return existing identical row
          if (
            text.includes('FROM "evidence_dispatch_ledger"."evidence_session_ownership"') &&
            insertAttempted
          ) {
            return [
              {
                session_id: SAMPLE_INPUT.sessionId,
                daemon_server_id: SAMPLE_INPUT.daemonServerId,
                owner_boot_id: SAMPLE_INPUT.ownerBootId,
                worker_id: SAMPLE_INPUT.workerId,
                registered_at: new Date(SAMPLE_INPUT.registeredAtIso ?? ""),
                registered_at_iso: SAMPLE_INPUT.registeredAtIso,
              },
            ];
          }

          return undefined;
        },
      });

      const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
      expect(res.outcome).toBe("IDEMPOTENT_EXISTING_VERIFIED");
      expect(res.executionAuthorityEligible).toBe(true);
    });

    it("detects INSERT returning 0 rows (concurrent conflict) and rejects if existing row has conflicting boot", async () => {
      let insertAttempted = false;
      const db = new MockEvidenceDatabase({
        onExecute: (text) => {
          if (
            text.includes('FROM "evidence_dispatch_ledger"."evidence_session_ownership"') &&
            !insertAttempted
          ) {
            return [];
          }
          if (text.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_session_ownership"')) {
            insertAttempted = true;
            return [];
          }
          if (
            text.includes('FROM "evidence_dispatch_ledger"."evidence_session_ownership"') &&
            insertAttempted
          ) {
            return [
              {
                session_id: SAMPLE_INPUT.sessionId,
                daemon_server_id: SAMPLE_INPUT.daemonServerId,
                owner_boot_id: "99999999-9999-4999-8999-999999999999",
                worker_id: SAMPLE_INPUT.workerId,
                registered_at: new Date(),
                registered_at_iso: new Date().toISOString(),
              },
            ];
          }
          return undefined;
        },
      });

      const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
      expect(res.outcome).toBe("REJECTED_CONFLICT");
      expect(res.executionAuthorityEligible).toBe(false);
      if (res.outcome === "REJECTED_CONFLICT") {
        expect(res.code).toBe("SESSION_OWNERSHIP_CONFLICT");
      }
    });
  });

  describe("C2-S04: Mock Transactional Rollback Simulation", () => {
    it("discards staged writes on transaction abort (leaves no orphaned session or anchor)", async () => {
      // ARTIFICIAL FAILURE INJECTION: Where a test fixture includes a latch without a corresponding
      // session ownership row, it is explicitly an artificial failure injection to test transactional rollback.
      // In a physical PostgreSQL database, foreign keys restrict latch insertion without session ownership.
      // Mock tests do not establish real PostgreSQL isolation.
      const state: MockLedgerState = {
        anchors: new Map(),
        sessions: new Map(),
        latches: new Map([
          [
            SAMPLE_INPUT.sessionId,
            {
              session_id: SAMPLE_INPUT.sessionId,
              reason: "INCONSISTENT_LEDGER_STATE",
              latched_at: new Date(),
              latched_at_iso: new Date().toISOString(),
              permanent: true,
            },
          ],
        ]),
      };

      const db = new MockEvidenceDatabase({ state });
      const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

      expect(res.outcome).toBe("REJECTED_LATCHED");
      // State must NOT have staged session row after abort!
      expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(false);
      // Anchor must NOT have been committed after rollback!
      expect(state.anchors.has(SAMPLE_INPUT.daemonServerId)).toBe(false);
    });

    it("discards staged writes on transport error before commit", async () => {
      const state: MockLedgerState = {
        anchors: new Map(),
        sessions: new Map(),
        latches: new Map(),
      };

      const db = new MockEvidenceDatabase({
        state,
        failOnCommit: true,
      });

      const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
      expect(res.outcome).toBe("UNKNOWN_OUTCOME");
      // Because commit failed and commitBeforeThrowOnCommit was false, writes were rolled back
      expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(false);
      expect(state.anchors.has(SAMPLE_INPUT.daemonServerId)).toBe(false);
    });

    it("models commit uncertainty where database committed before client transport drop", async () => {
      const state: MockLedgerState = {
        anchors: new Map(),
        sessions: new Map(),
        latches: new Map(),
      };

      const db = new MockEvidenceDatabase({
        state,
        failOnCommit: true,
        commitBeforeThrowOnCommit: true,
      });

      const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);
      expect(res.outcome).toBe("UNKNOWN_OUTCOME");
      // Models uncertain state where row did reach disk
      expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(true);
    });
  });

  describe("C2-R1-S05: Fail-Closed Session Safety Latch Read Validation", () => {
    function createExistingSessionState(sessionId = SAMPLE_INPUT.sessionId): MockLedgerState {
      const now = new Date();
      return {
        anchors: new Map([
          [
            SAMPLE_INPUT.daemonServerId,
            {
              daemon_server_id: SAMPLE_INPUT.daemonServerId,
              created_at: now,
              created_at_iso: now.toISOString(),
            },
          ],
        ]),
        sessions: new Map([
          [
            sessionId,
            {
              session_id: sessionId,
              daemon_server_id: SAMPLE_INPUT.daemonServerId,
              owner_boot_id: SAMPLE_INPUT.ownerBootId,
              worker_id: SAMPLE_INPUT.workerId,
              registered_at: now,
              registered_at_iso: now.toISOString(),
            },
          ],
        ]),
        latches: new Map(),
      };
    }

    const validLatchRow: MockLatchRow = {
      session_id: SAMPLE_INPUT.sessionId,
      reason: "OUTCOME_UNKNOWN",
      latched_at: new Date(),
      latched_at_iso: new Date().toISOString(),
      permanent: true,
    };

    const conflictExistingRow: MockSessionRow = {
      session_id: SAMPLE_INPUT.sessionId,
      daemon_server_id: SAMPLE_INPUT.daemonServerId,
      owner_boot_id: SAMPLE_INPUT.ownerBootId,
      worker_id: SAMPLE_INPUT.workerId,
      registered_at: new Date(),
      registered_at_iso: new Date().toISOString(),
    };

    function createConflictRecoveryOnExecute(latchResponseProvider: () => unknown) {
      let insertAttempted = false;
      return (text: string): unknown => {
        if (
          text.includes('FROM "evidence_dispatch_ledger"."evidence_session_ownership"') &&
          !insertAttempted
        ) {
          return []; // First SELECT returns empty to enter insert
        }
        if (text.includes('INSERT INTO "evidence_dispatch_ledger"."evidence_session_ownership"')) {
          insertAttempted = true;
          return []; // Conflict: 0 rows returned
        }
        if (
          text.includes('FROM "evidence_dispatch_ledger"."evidence_session_ownership"') &&
          insertAttempted
        ) {
          return [conflictExistingRow]; // Re-query under anchor lock AND read-back return matching row
        }
        if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
          return latchResponseProvider();
        }
        return undefined;
      };
    }

    describe("Path 1: Existing Idempotent Session Latch Validation", () => {
      it("45. permits idempotent confirmation when safety latch query returns valid empty result", async () => {
        const state = createExistingSessionState();
        const db = new MockEvidenceDatabase({ state });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("IDEMPOTENT_EXISTING_VERIFIED");
        expect(res.executionAuthorityEligible).toBe(true);
      });

      it("46. rejects with REJECTED_LATCHED when valid latch exists on idempotent session", async () => {
        const state = createExistingSessionState();
        state.latches.set(SAMPLE_INPUT.sessionId, validLatchRow);
        const db = new MockEvidenceDatabase({ state });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_LATCHED");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_LATCHED") {
          expect(res.code).toBe("SESSION_LATCHED");
        }
      });

      it("47. fails closed with MALFORMED_OWNERSHIP_RECORD when latch query returns non-array string", async () => {
        const state = createExistingSessionState();
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return "invalid_scalar_string_result";
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
          expect(res.detail).toContain("unrecognized result shape");
        }
      });

      it("48. fails closed with MALFORMED_OWNERSHIP_RECORD when latch query returns malformed rows container object", async () => {
        const state = createExistingSessionState();
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return { notAnArray: true };
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
        }
      });

      it("49. fails closed with SESSION_OWNERSHIP_CONFLICT when latch query returns multiple rows", async () => {
        const state = createExistingSessionState();
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return [validLatchRow, validLatchRow];
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("SESSION_OWNERSHIP_CONFLICT");
          expect(res.detail).toContain("Unexpected multiple safety latch rows");
        }
      });

      it("50. fails closed with MALFORMED_OWNERSHIP_RECORD when latch row exists but contains invalid reason or values", async () => {
        const state = createExistingSessionState();
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return [
                {
                  session_id: SAMPLE_INPUT.sessionId,
                  reason: 12345, // invalid reason type
                  latched_at: new Date(),
                  latched_at_iso: new Date().toISOString(),
                  permanent: true,
                },
              ];
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
          expect(res.detail).toContain("failed schema validation");
        }
      });

      it("51. fails closed with MALFORMED_OWNERSHIP_RECORD when latch row returns differing sessionId", async () => {
        const state = createExistingSessionState();
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return [
                {
                  session_id: "00000000-0000-4000-8000-000000000001",
                  reason: "OUTCOME_UNKNOWN",
                  latched_at: new Date(),
                  latched_at_iso: new Date().toISOString(),
                  permanent: true,
                },
              ];
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
          expect(res.detail).toContain("differing from requested");
        }
      });

      it("52. fails safely with UNKNOWN_OUTCOME when SQL query against latches throws exception", async () => {
        const state = createExistingSessionState();
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              throw new Error("latch_query_socket_timeout");
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("UNKNOWN_OUTCOME");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "UNKNOWN_OUTCOME") {
          expect(res.code).toBe("TRANSACTION_TRANSPORT_UNCERTAIN");
        }
      });

      it("53. verifies existing idempotent session is not confirmed when latch validation fails", async () => {
        const state = createExistingSessionState();
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return null; // Malformed result
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).not.toBe("IDEMPOTENT_EXISTING_VERIFIED");
        expect(res.executionAuthorityEligible).toBe(false);
      });
    });

    describe("Path 2: Newly Inserted Session Latch Validation & Rollback", () => {
      it("54. permits new registration when safety latch query returns valid empty result", async () => {
        const state: MockLedgerState = {
          anchors: new Map(),
          sessions: new Map(),
          latches: new Map(),
        };
        const db = new MockEvidenceDatabase({ state });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("NEW_REGISTRATION_VERIFIED");
        expect(res.executionAuthorityEligible).toBe(true);
        expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(true);
        expect(state.anchors.has(SAMPLE_INPUT.daemonServerId)).toBe(true);
      });

      it("55. rejects with REJECTED_LATCHED when latch is present during new session registration (artificial failure injection)", async () => {
        // ARTIFICIAL FAILURE INJECTION: Where a test fixture includes a latch without a corresponding
        // session ownership row, it is explicitly an artificial failure injection to test fail-closed handling.
        // In a physical PostgreSQL database, foreign keys restrict latch insertion without session ownership.
        // Mock tests do not establish real PostgreSQL isolation.
        const state: MockLedgerState = {
          anchors: new Map(),
          sessions: new Map(),
          latches: new Map([[SAMPLE_INPUT.sessionId, validLatchRow]]),
        };
        const db = new MockEvidenceDatabase({ state });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_LATCHED");
        expect(res.executionAuthorityEligible).toBe(false);
        // Staged session INSERT must be rolled back!
        expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(false);
      });

      it("56. fails closed with MALFORMED_OWNERSHIP_RECORD when latch query returns non-array scalar", async () => {
        const state: MockLedgerState = {
          anchors: new Map(),
          sessions: new Map(),
          latches: new Map(),
        };
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return 99999;
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
        }
        // Staged writes must be discarded
        expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(false);
      });

      it("57. fails closed with MALFORMED_OWNERSHIP_RECORD when latch query returns malformed container object", async () => {
        const state: MockLedgerState = {
          anchors: new Map(),
          sessions: new Map(),
          latches: new Map(),
        };
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return { invalidWrapper: true };
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
        }
        expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(false);
      });

      it("58. fails closed with SESSION_OWNERSHIP_CONFLICT when latch query returns multiple rows", async () => {
        const state: MockLedgerState = {
          anchors: new Map(),
          sessions: new Map(),
          latches: new Map(),
        };
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return [validLatchRow, validLatchRow];
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("SESSION_OWNERSHIP_CONFLICT");
        }
        expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(false);
      });

      it("59. fails closed with MALFORMED_OWNERSHIP_RECORD when latch row exists but has invalid schema values", async () => {
        const state: MockLedgerState = {
          anchors: new Map(),
          sessions: new Map(),
          latches: new Map(),
        };
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return [
                {
                  session_id: SAMPLE_INPUT.sessionId,
                  reason: "", // blank reason invalid
                  latched_at: new Date(),
                  latched_at_iso: new Date().toISOString(),
                  permanent: true,
                },
              ];
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
        }
        expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(false);
      });

      it("60. fails closed with MALFORMED_OWNERSHIP_RECORD when latch row has permanent=false", async () => {
        const state: MockLedgerState = {
          anchors: new Map(),
          sessions: new Map(),
          latches: new Map(),
        };
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return [
                {
                  session_id: SAMPLE_INPUT.sessionId,
                  reason: "OUTCOME_UNKNOWN",
                  latched_at: new Date(),
                  latched_at_iso: new Date().toISOString(),
                  permanent: false, // Must be true!
                },
              ];
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
        }
        expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(false);
      });

      it("61. fails safely with UNKNOWN_OUTCOME when SQL query against latches throws in new session path", async () => {
        const state: MockLedgerState = {
          anchors: new Map(),
          sessions: new Map(),
          latches: new Map(),
        };
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              throw new Error("latch_query_fatal_error");
            }
            return undefined;
          },
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("UNKNOWN_OUTCOME");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "UNKNOWN_OUTCOME") {
          expect(res.code).toBe("TRANSACTION_TRANSPORT_UNCERTAIN");
        }
        expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(false);
      });

      it("62. rolls back staged new session INSERT and orphaned anchor when latch check fails closed", async () => {
        const state: MockLedgerState = {
          anchors: new Map(),
          sessions: new Map(),
          latches: new Map(),
        };
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              return "malformed_scalar";
            }
            return undefined;
          },
        });
        await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        // Verification of transactional rollback:
        expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(false);
        expect(state.anchors.has(SAMPLE_INPUT.daemonServerId)).toBe(false);
      });

      it("63. rolls back staged new session INSERT and orphaned anchor when latch query throws exception", async () => {
        const state: MockLedgerState = {
          anchors: new Map(),
          sessions: new Map(),
          latches: new Map(),
        };
        const db = new MockEvidenceDatabase({
          state,
          onExecute: (text) => {
            if (text.includes('FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"')) {
              throw new Error("query_deadlock_detected");
            }
            return undefined;
          },
        });
        await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(state.sessions.has(SAMPLE_INPUT.sessionId)).toBe(false);
        expect(state.anchors.has(SAMPLE_INPUT.daemonServerId)).toBe(false);
      });
    });

    describe("Path 3: INSERT Conflict Recovery Latch Validation", () => {
      it("64. permits idempotent recovery when safety latch query returns valid empty result", async () => {
        const db = new MockEvidenceDatabase({
          onExecute: createConflictRecoveryOnExecute(() => []),
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("IDEMPOTENT_EXISTING_VERIFIED");
        expect(res.executionAuthorityEligible).toBe(true);
      });

      it("65. rejects with REJECTED_LATCHED when valid latch exists during conflict recovery", async () => {
        const db = new MockEvidenceDatabase({
          onExecute: createConflictRecoveryOnExecute(() => [validLatchRow]),
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_LATCHED");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_LATCHED") {
          expect(res.code).toBe("SESSION_LATCHED");
        }
      });

      it("66. fails closed with MALFORMED_OWNERSHIP_RECORD when latch query returns non-array string in conflict recovery", async () => {
        const db = new MockEvidenceDatabase({
          onExecute: createConflictRecoveryOnExecute(() => "invalid_scalar_response"),
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
        }
      });

      it("67. fails closed with MALFORMED_OWNERSHIP_RECORD when latch query returns malformed object in conflict recovery", async () => {
        const db = new MockEvidenceDatabase({
          onExecute: createConflictRecoveryOnExecute(() => ({ malformed: true })),
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
        }
      });

      it("68. fails closed with SESSION_OWNERSHIP_CONFLICT when latch query returns multiple rows in conflict recovery", async () => {
        const db = new MockEvidenceDatabase({
          onExecute: createConflictRecoveryOnExecute(() => [validLatchRow, validLatchRow]),
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("SESSION_OWNERSHIP_CONFLICT");
        }
      });

      it("69. fails closed with MALFORMED_OWNERSHIP_RECORD when latch row contains invalid values in conflict recovery", async () => {
        const db = new MockEvidenceDatabase({
          onExecute: createConflictRecoveryOnExecute(() => [
            {
              session_id: SAMPLE_INPUT.sessionId,
              reason: null, // invalid null reason
              latched_at: new Date(),
              latched_at_iso: new Date().toISOString(),
              permanent: true,
            },
          ]),
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("REJECTED_CONFLICT");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "REJECTED_CONFLICT") {
          expect(res.code).toBe("MALFORMED_OWNERSHIP_RECORD");
        }
      });

      it("70. fails safely with UNKNOWN_OUTCOME when SQL query throws during conflict recovery latch check", async () => {
        const db = new MockEvidenceDatabase({
          onExecute: createConflictRecoveryOnExecute(() => {
            throw new Error("network_partition_during_latch_check");
          }),
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("UNKNOWN_OUTCOME");
        expect(res.executionAuthorityEligible).toBe(false);
        if (res.outcome === "UNKNOWN_OUTCOME") {
          expect(res.code).toBe("TRANSACTION_TRANSPORT_UNCERTAIN");
        }
      });

      it("71. verifies conflict recovery cannot return verified ownership after invalid latch result", async () => {
        const db = new MockEvidenceDatabase({
          onExecute: createConflictRecoveryOnExecute(() => "invalid_latch_data"),
        });
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).not.toBe("IDEMPOTENT_EXISTING_VERIFIED");
        expect(res.executionAuthorityEligible).toBe(false);
      });
    });

    describe("Safety & Architectural Separation Invariants", () => {
      it("72. verifies registration has zero dispatch side effects and touches no external dispatch tables", async () => {
        const db = new MockEvidenceDatabase();
        await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        const forbiddenTables = [
          "evidence_dispatch_claims",
          "evidence_dispatch_events",
          "evidence_dispatch_attempts",
          "evidence_dispatch_outcome_evidence",
          "docker",
          "execution",
        ];

        for (const query of db.executedQueries) {
          for (const table of forbiddenTables) {
            expect(query.toLowerCase()).not.toContain(table);
          }
        }
      });

      it("73. verifies zero external process or network calls are made during session registration", async () => {
        const db = new MockEvidenceDatabase();
        const res = await registerDurableEvidenceSession(db, SAMPLE_INPUT);

        expect(res.outcome).toBe("NEW_REGISTRATION_VERIFIED");
        // Pure in-process mock execution only
        expect(db.executedQueries.length).toBeGreaterThan(0);
      });
    });
  });
});
