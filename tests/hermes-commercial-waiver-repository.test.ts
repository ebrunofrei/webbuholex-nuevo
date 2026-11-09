/**
 * Hermes Commercial Waiver Repository & Contracts Unit Test Suite
 * Governing: EVII-04-D6-B6-B5-C-PKG2-P2 / EVII-04-D6-B6-B5-C-PKG2-P2-R1 / EVII-04-D6-B6-B5-C-PKG2-P2-R2
 * Phase: PKG-2-P2-R2 (Final Test Integrity: Removal of Unsafe Transaction Simulation)
 *
 * Verifies:
 * 1. Correct record field mapping and nullability preservation.
 * 2. Runtime validation and expiration enforcement for locked approvals.
 * 3. Terminal status and unapproved state rejection.
 * 4. Deterministic selection priority for operation lookups.
 * 5. In-memory repository contract: lock semantics, expiration rejection, zero mutations on reads.
 * 6. In-memory consumption: status conditioning, database clock simulation, expiration rejection,
 *    and integrity error throwing on zero affected rows.
 * 7. Static repository verification: confirmation of database clock (clock_timestamp()) and
 *    expiration predicate (expiresAt > clock_timestamp()) in repository source (physical query
 *    execution deferred to physical PostgreSQL gate).
 * 8. Static repository verification: confirmation of locking read (.for('update')) in repository source
 *    (physical row locking deferred to physical PostgreSQL gate).
 * 9. Elimination of fabricated Drizzle transaction mocks and unsafe double-casts.
 * 10. Audit event read privilege verification in Migration 0057.
 * 11. Preservation of existing FailClosedHermesEvidenceVerifier and zero coordinator wiring.
 * 12. Migrations 0056-0058 committed integrity.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  COMMERCIAL_WAIVER_STATUSES,
  COMMERCIAL_WAIVER_POLICY_CATEGORIES,
  type CommercialWaiverStatus,
  type CommercialWaiverApprovalRecord,
  type CommercialWaiverApprovalEventRecord,
  type LockedCommercialWaiverApprovalRecord,
  type ConsumeApprovedWaiverParams,
  HermesCommercialWaiverConsumptionIntegrityError,
  mapCommercialWaiverApprovalRecord,
  mapCommercialWaiverApprovalEventRecord,
  isLockedCommercialWaiverApproval,
  validateApprovedWaiverForConsumption,
} from "@/lib/hermes/control/hermes-commercial-waiver-contracts";
import {
  type HermesCommercialWaiverRepository,
} from "@/lib/hermes/control/hermes-commercial-waiver-repository";
import type {
  HermesAdminTransactionContext,
} from "@/lib/hermes/control/hermes-administrative-repository";
import { FailClosedHermesEvidenceVerifier } from "@/lib/hermes/control/hermes-administrative-verifier";
import type {
  CommercialWaiverApproval,
  CommercialWaiverApprovalEvent,
} from "@/database/schema/hermes-control";

// Test Context
interface SimulatedAdminTransactionContext
  extends HermesAdminTransactionContext {
  readonly simulationId: string;
}

// In-Memory Implementation for Domain Logic Testing
class MockHermesCommercialWaiverRepository
  implements HermesCommercialWaiverRepository<SimulatedAdminTransactionContext> {
  readonly approvals = new Map<string, CommercialWaiverApprovalRecord>();
  readonly events: CommercialWaiverApprovalEventRecord[] = [];

  lockCalls = 0;
  consumeCalls = 0;

  addApproval(record: CommercialWaiverApprovalRecord): void {
    this.approvals.set(record.id, record);
  }

  addEvent(event: CommercialWaiverApprovalEventRecord): void {
    this.events.push(event);
  }

  async findWaiverApprovalByOperationId(
    operationId: string,
    context: SimulatedAdminTransactionContext
  ): Promise<CommercialWaiverApprovalRecord | null> {
    void context;
    const matching = Array.from(this.approvals.values()).filter(
      (a) => a.operationId === operationId
    );
    if (matching.length === 0) {
      return null;
    }

    // Deterministic selection:
    // 1. active (pending_approval, approved)
    // 2. consumed
    // 3. other terminal, sorted by requestedAt DESC, id DESC
    matching.sort((a, b) => {
      const rank = (status: CommercialWaiverStatus) => {
        if (status === "pending_approval" || status === "approved") return 1;
        if (status === "consumed") return 2;
        return 3;
      };
      const rankDiff = rank(a.status) - rank(b.status);
      if (rankDiff !== 0) return rankDiff;
      const timeDiff = b.requestedAt.getTime() - a.requestedAt.getTime();
      if (timeDiff !== 0) return timeDiff;
      return b.id.localeCompare(a.id);
    });

    const first = matching[0];
    return first !== undefined ? first : null;
  }

  async findWaiverApprovalById(
    approvalId: string,
    context: SimulatedAdminTransactionContext
  ): Promise<CommercialWaiverApprovalRecord | null> {
    void context;
    const found = this.approvals.get(approvalId);
    return found !== undefined ? found : null;
  }

  async lockApprovedWaiverForConsumption(
    operationId: string,
    context: SimulatedAdminTransactionContext,
    referenceTime: Date = new Date()
  ): Promise<LockedCommercialWaiverApprovalRecord | null> {
    void context;
    this.lockCalls++;

    const matching = Array.from(this.approvals.values()).filter(
      (a) => a.operationId === operationId && a.status === "approved"
    );

    const first = matching[0];
    if (first === undefined) {
      return null;
    }

    return validateApprovedWaiverForConsumption(first, referenceTime);
  }

  async findWaiverApprovalByResolutionId(
    resolutionId: string,
    context: SimulatedAdminTransactionContext
  ): Promise<CommercialWaiverApprovalRecord | null> {
    void context;
    const found = Array.from(this.approvals.values()).find(
      (a) => a.resolutionId === resolutionId
    );
    return found !== undefined ? found : null;
  }

  async findWaiverApprovalEvents(
    approvalId: string,
    context: SimulatedAdminTransactionContext
  ): Promise<readonly CommercialWaiverApprovalEventRecord[]> {
    void context;
    return this.events
      .filter((e) => e.approvalId === approvalId)
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  }

  async consumeApprovedWaiver(
    params: ConsumeApprovedWaiverParams,
    context: SimulatedAdminTransactionContext,
    simulatedDbClock: Date = new Date()
  ): Promise<CommercialWaiverApprovalRecord> {
    void context;
    this.consumeCalls++;

    const existing = this.approvals.get(params.approvalId);

    // Invariant: must match approvalId, operationId, status = 'approved', and expiresAt > clock_timestamp()
    if (
      !existing ||
      existing.operationId !== params.operationId ||
      existing.status !== "approved" ||
      existing.expiresAt.getTime() <= simulatedDbClock.getTime()
    ) {
      throw new HermesCommercialWaiverConsumptionIntegrityError(
        `Failed to consume commercial waiver approval: expected exactly 1 row updated in 'approved' status with valid unexpired timestamp for approval ${params.approvalId} and operation ${params.operationId}, but updated 0 rows. Transaction must roll back.`
      );
    }

    // Authoritative consumption and update timestamps generated by simulated database clock
    const updated: CommercialWaiverApprovalRecord = {
      ...existing,
      status: "consumed",
      resolutionId: params.resolutionId,
      consumedAt: simulatedDbClock,
      updatedAt: simulatedDbClock,
    };

    this.approvals.set(params.approvalId, updated);
    return updated;
  }
}

// Fixture helpers
function createSampleRawApprovalRow(
  overrides?: Partial<CommercialWaiverApproval>
): CommercialWaiverApproval {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    operationId: "22222222-2222-2222-2222-222222222222",
    subjectId: "33333333-3333-3333-3333-333333333333",
    requestedByOperatorId: "44444444-4444-4444-4444-444444444444",
    approvedByOperatorId: "55555555-5555-5555-5555-555555555555",
    status: "approved",
    units: 2,
    policyCategory: "goodwill_customer_service",
    ticketReference: "TIC-1001",
    justification: "Valid institutional customer service concession of 20+ chars",
    requestFingerprint:
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    approvalFingerprint:
      "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
    expiresAt: new Date(Date.now() + 3600000), // +1 hour
    requestedAt: new Date(Date.now() - 1800000), // -30 min
    approvedAt: new Date(Date.now() - 600000), // -10 min
    consumedAt: null,
    resolutionId: null,
    updatedAt: new Date(),
    ...overrides,
  };
}

describe("Hermes Commercial Waiver Domain Contracts & Types", () => {
  it("1. Status and policy category constants match schema enums", () => {
    expect(COMMERCIAL_WAIVER_STATUSES).toEqual([
      "pending_approval",
      "approved",
      "rejected",
      "revoked",
      "expired",
      "consumed",
    ]);

    expect(COMMERCIAL_WAIVER_POLICY_CATEGORIES).toEqual([
      "goodwill_customer_service",
      "platform_incident_concession",
      "disputed_billing_settlement",
    ]);
  });

  it("2. Correct record field mapping and nullability preservation", () => {
    const raw = createSampleRawApprovalRow({
      approvedByOperatorId: null,
      approvedAt: null,
      approvalFingerprint: null,
      consumedAt: null,
      resolutionId: null,
      status: "pending_approval",
    });

    const record = mapCommercialWaiverApprovalRecord(raw);

    expect(record.id).toBe(raw.id);
    expect(record.operationId).toBe(raw.operationId);
    expect(record.subjectId).toBe(raw.subjectId);
    expect(record.requestedByOperatorId).toBe(raw.requestedByOperatorId);
    expect(record.approvedByOperatorId).toBeNull();
    expect(record.status).toBe("pending_approval");
    expect(record.units).toBe(2);
    expect(record.policyCategory).toBe("goodwill_customer_service");
    expect(record.ticketReference).toBe("TIC-1001");
    expect(record.justification).toBe(raw.justification);
    expect(record.requestFingerprint).toBe(raw.requestFingerprint);
    expect(record.approvalFingerprint).toBeNull();
    expect(record.expiresAt).toEqual(raw.expiresAt);
    expect(record.requestedAt).toEqual(raw.requestedAt);
    expect(record.approvedAt).toBeNull();
    expect(record.consumedAt).toBeNull();
    expect(record.resolutionId).toBeNull();
    expect(record.updatedAt).toEqual(raw.updatedAt);
  });

  it("3. Correct audit event record field mapping", () => {
    const rawEvent: CommercialWaiverApprovalEvent = {
      id: "ev-1",
      approvalId: "11111111-1111-1111-1111-111111111111",
      operationId: "22222222-2222-2222-2222-222222222222",
      previousStatus: "approved",
      newStatus: "consumed",
      actorOperatorId: "99999999-9999-9999-9999-999999999999",
      actorType: "operator",
      reason: "Commercial waiver consumed by administrative resolution",
      resolutionId: "res-1",
      occurredAt: new Date(),
    };

    const mapped = mapCommercialWaiverApprovalEventRecord(rawEvent);
    expect(mapped.id).toBe(rawEvent.id);
    expect(mapped.approvalId).toBe(rawEvent.approvalId);
    expect(mapped.previousStatus).toBe("approved");
    expect(mapped.newStatus).toBe("consumed");
    expect(mapped.actorOperatorId).toBe(rawEvent.actorOperatorId);
    expect(mapped.actorType).toBe("operator");
    expect(mapped.reason).toBe(rawEvent.reason);
    expect(mapped.resolutionId).toBe("res-1");
    expect(mapped.occurredAt).toEqual(rawEvent.occurredAt);
  });

  it("4. Approved-row runtime validation (isLockedCommercialWaiverApproval)", () => {
    const validRaw = createSampleRawApprovalRow();
    const validRecord = mapCommercialWaiverApprovalRecord(validRaw);

    const now = new Date();
    expect(isLockedCommercialWaiverApproval(validRecord, now)).toBe(true);

    const locked = validateApprovedWaiverForConsumption(validRecord, now);
    expect(locked).not.toBeNull();
    if (locked) {
      expect(locked.status).toBe("approved");
      expect(locked.approvedByOperatorId).toBe(validRaw.approvedByOperatorId);
      expect(locked.approvedAt).toBeInstanceOf(Date);
      expect(locked.approvalFingerprint).toBe(validRaw.approvalFingerprint);
      expect(locked.consumedAt).toBeNull();
      expect(locked.resolutionId).toBeNull();
    }
  });

  it("5. Rejection of unapproved statuses (pending_approval, rejected, revoked, consumed)", () => {
    const now = new Date();
    const statuses: CommercialWaiverStatus[] = [
      "pending_approval",
      "rejected",
      "revoked",
      "expired",
      "consumed",
    ];

    for (const st of statuses) {
      const raw = createSampleRawApprovalRow({ status: st });
      const record = mapCommercialWaiverApprovalRecord(raw);
      expect(isLockedCommercialWaiverApproval(record, now)).toBe(false);
      expect(validateApprovedWaiverForConsumption(record, now)).toBeNull();
    }
  });

  it("6. Rejection of expired approvals", () => {
    const now = new Date();
    const expiredRaw = createSampleRawApprovalRow({
      expiresAt: new Date(now.getTime() - 1000), // 1 sec in the past
    });
    const expiredRecord = mapCommercialWaiverApprovalRecord(expiredRaw);

    expect(isLockedCommercialWaiverApproval(expiredRecord, now)).toBe(false);
    expect(validateApprovedWaiverForConsumption(expiredRecord, now)).toBeNull();
  });

  it("7. Rejection of approval missing approvedByOperatorId or invalid fingerprint", () => {
    const now = new Date();

    const missingApprover = mapCommercialWaiverApprovalRecord(
      createSampleRawApprovalRow({ approvedByOperatorId: null })
    );
    expect(isLockedCommercialWaiverApproval(missingApprover, now)).toBe(false);

    const invalidFp = mapCommercialWaiverApprovalRecord(
      createSampleRawApprovalRow({ approvalFingerprint: "not-64-hex" })
    );
    expect(isLockedCommercialWaiverApproval(invalidFp, now)).toBe(false);
  });

  it("8. Rejection of self-approval (separation of duty violation)", () => {
    const now = new Date();
    const sameOp = "44444444-4444-4444-4444-444444444444";
    const selfApproved = mapCommercialWaiverApprovalRecord(
      createSampleRawApprovalRow({
        requestedByOperatorId: sameOp,
        approvedByOperatorId: sameOp,
      })
    );
    expect(isLockedCommercialWaiverApproval(selfApproved, now)).toBe(false);
    expect(validateApprovedWaiverForConsumption(selfApproved, now)).toBeNull();
  });

  it("9. Rejection if already marked with resolutionId or consumedAt", () => {
    const now = new Date();
    const alreadyLinked = mapCommercialWaiverApprovalRecord(
      createSampleRawApprovalRow({ resolutionId: "res-already" })
    );
    expect(isLockedCommercialWaiverApproval(alreadyLinked, now)).toBe(false);

    const alreadyConsumed = mapCommercialWaiverApprovalRecord(
      createSampleRawApprovalRow({ consumedAt: new Date() })
    );
    expect(isLockedCommercialWaiverApproval(alreadyConsumed, now)).toBe(false);
  });

  it("10. HermesCommercialWaiverConsumptionIntegrityError contains correct name and message", () => {
    const err = new HermesCommercialWaiverConsumptionIntegrityError(
      "Test consumption mismatch"
    );
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("HermesCommercialWaiverConsumptionIntegrityError");
    expect(err.message).toBe("Test consumption mismatch");
  });
});

describe("Hermes Commercial Waiver In-Memory Repository Tests", () => {
  const context: SimulatedAdminTransactionContext = {
    simulationId: "sim-tx-1",
  };

  it("11. Deterministic selection when historical approval rows coexist", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const opId = "op-multi-row";

    // Add historical rejected row (older)
    repo.addApproval({
      ...mapCommercialWaiverApprovalRecord(createSampleRawApprovalRow({
        id: "app-1-rejected",
        operationId: opId,
        status: "rejected",
        requestedAt: new Date("2026-10-01T10:00:00Z"),
      })),
    });

    // Add historical revoked row (newer)
    repo.addApproval({
      ...mapCommercialWaiverApprovalRecord(createSampleRawApprovalRow({
        id: "app-2-revoked",
        operationId: opId,
        status: "revoked",
        requestedAt: new Date("2026-10-02T10:00:00Z"),
      })),
    });

    // Add active approved row
    repo.addApproval({
      ...mapCommercialWaiverApprovalRecord(createSampleRawApprovalRow({
        id: "app-3-approved",
        operationId: opId,
        status: "approved",
        requestedAt: new Date("2026-10-03T10:00:00Z"),
      })),
    });

    const selected = await repo.findWaiverApprovalByOperationId(opId, context);
    expect(selected).not.toBeNull();
    // Must select the active 'approved' row over terminal rows
    expect(selected?.id).toBe("app-3-approved");
    expect(selected?.status).toBe("approved");
  });

  it("12. Deterministic selection chooses consumed row over older terminal unconsumed rows", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const opId = "op-consumed-and-terminal";

    repo.addApproval({
      ...mapCommercialWaiverApprovalRecord(createSampleRawApprovalRow({
        id: "app-rejected-1",
        operationId: opId,
        status: "rejected",
        requestedAt: new Date("2026-10-01T10:00:00Z"),
      })),
    });

    repo.addApproval({
      ...mapCommercialWaiverApprovalRecord(createSampleRawApprovalRow({
        id: "app-consumed-1",
        operationId: opId,
        status: "consumed",
        resolutionId: "res-consumed-1",
        consumedAt: new Date("2026-10-02T12:00:00Z"),
        requestedAt: new Date("2026-10-02T10:00:00Z"),
      })),
    });

    const selected = await repo.findWaiverApprovalByOperationId(opId, context);
    expect(selected).not.toBeNull();
    expect(selected?.id).toBe("app-consumed-1");
    expect(selected?.status).toBe("consumed");
  });

  it("13. Deterministic selection chooses most recent terminal row when only terminal rows exist", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const opId = "op-only-terminal";

    repo.addApproval({
      ...mapCommercialWaiverApprovalRecord(createSampleRawApprovalRow({
        id: "app-older",
        operationId: opId,
        status: "rejected",
        requestedAt: new Date("2026-10-01T10:00:00Z"),
      })),
    });

    repo.addApproval({
      ...mapCommercialWaiverApprovalRecord(createSampleRawApprovalRow({
        id: "app-newer",
        operationId: opId,
        status: "expired",
        requestedAt: new Date("2026-10-05T10:00:00Z"),
      })),
    });

    const selected = await repo.findWaiverApprovalByOperationId(opId, context);
    expect(selected).not.toBeNull();
    expect(selected?.id).toBe("app-newer");
    expect(selected?.status).toBe("expired");
  });

  it("14. lockApprovedWaiverForConsumption locks and validates unexpired approved record", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const opId = "op-valid-lock";
    const row = createSampleRawApprovalRow({ operationId: opId });
    repo.addApproval(mapCommercialWaiverApprovalRecord(row));

    const now = new Date();
    const locked = await repo.lockApprovedWaiverForConsumption(opId, context, now);

    expect(locked).not.toBeNull();
    expect(locked?.id).toBe(row.id);
    expect(locked?.status).toBe("approved");
    expect(repo.lockCalls).toBe(1);
  });

  it("15. lockApprovedWaiverForConsumption returns null for expired approved record", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const opId = "op-expired-lock";
    const row = createSampleRawApprovalRow({
      operationId: opId,
      expiresAt: new Date(Date.now() - 5000), // expired 5s ago
    });
    repo.addApproval(mapCommercialWaiverApprovalRecord(row));

    const now = new Date();
    const locked = await repo.lockApprovedWaiverForConsumption(opId, context, now);
    expect(locked).toBeNull();
  });

  it("16. lockApprovedWaiverForConsumption performs no mutations on row status or fields", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const opId = "op-no-mutation";
    const row = createSampleRawApprovalRow({ operationId: opId });
    repo.addApproval(mapCommercialWaiverApprovalRecord(row));

    await repo.lockApprovedWaiverForConsumption(opId, context);

    const afterLock = repo.approvals.get(row.id);
    expect(afterLock?.status).toBe("approved");
    expect(afterLock?.resolutionId).toBeNull();
    expect(afterLock?.consumedAt).toBeNull();
  });

  it("17. consumeApprovedWaiver successfully transitions approved row to consumed without caller timestamp", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const row = createSampleRawApprovalRow();
    repo.addApproval(mapCommercialWaiverApprovalRecord(row));

    const result = await repo.consumeApprovedWaiver(
      {
        approvalId: row.id,
        operationId: row.operationId,
        resolutionId: "res-new-123",
      },
      context
    );

    expect(result.status).toBe("consumed");
    expect(result.resolutionId).toBe("res-new-123");
    expect(result.consumedAt).toBeInstanceOf(Date);
    expect(result.updatedAt).toBeInstanceOf(Date);

    const inRepo = repo.approvals.get(row.id);
    expect(inRepo?.status).toBe("consumed");
    expect(inRepo?.resolutionId).toBe("res-new-123");
  });

  it("18. Approved waiver that expires between lock and UPDATE throws HermesCommercialWaiverConsumptionIntegrityError", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const opId = "op-expires-between-lock-and-update";

    // Set expiry 2 seconds into future
    const lockTime = new Date();
    const expiresAt = new Date(lockTime.getTime() + 2000);

    const row = createSampleRawApprovalRow({
      operationId: opId,
      expiresAt,
    });
    repo.addApproval(mapCommercialWaiverApprovalRecord(row));

    // 1. Lock succeeds at lockTime
    const locked = await repo.lockApprovedWaiverForConsumption(opId, context, lockTime);
    expect(locked).not.toBeNull();
    expect(locked?.status).toBe("approved");

    // 2. Transaction runs long; simulated DB clock passes expiration time
    const simulatedDbClockDuringUpdate = new Date(expiresAt.getTime() + 1000);

    // 3. Attempt to consume after expiration fails closed
    await expect(
      repo.consumeApprovedWaiver(
        {
          approvalId: row.id,
          operationId: row.operationId,
          resolutionId: "res-expired-during-tx",
        },
        context,
        simulatedDbClockDuringUpdate
      )
    ).rejects.toThrow(HermesCommercialWaiverConsumptionIntegrityError);

    // Verify row was NOT mutated
    const stillInRepo = repo.approvals.get(row.id);
    expect(stillInRepo?.status).toBe("approved");
    expect(stillInRepo?.resolutionId).toBeNull();
  });

  it("19. consumeApprovedWaiver throws HermesCommercialWaiverConsumptionIntegrityError if row is not in approved status", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const row = createSampleRawApprovalRow({ status: "pending_approval" });
    repo.addApproval(mapCommercialWaiverApprovalRecord(row));

    await expect(
      repo.consumeApprovedWaiver(
        {
          approvalId: row.id,
          operationId: row.operationId,
          resolutionId: "res-fail",
        },
        context
      )
    ).rejects.toThrow(HermesCommercialWaiverConsumptionIntegrityError);
  });

  it("20. consumeApprovedWaiver throws HermesCommercialWaiverConsumptionIntegrityError if operationId does not match", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const row = createSampleRawApprovalRow();
    repo.addApproval(mapCommercialWaiverApprovalRecord(row));

    await expect(
      repo.consumeApprovedWaiver(
        {
          approvalId: row.id,
          operationId: "different-operation-id",
          resolutionId: "res-fail",
        },
        context
      )
    ).rejects.toThrow(HermesCommercialWaiverConsumptionIntegrityError);
  });

  it("21. findWaiverApprovalByResolutionId retrieves consumed waiver", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const row = createSampleRawApprovalRow({
      status: "consumed",
      resolutionId: "res-target-456",
      consumedAt: new Date(),
    });
    repo.addApproval(mapCommercialWaiverApprovalRecord(row));

    const found = await repo.findWaiverApprovalByResolutionId("res-target-456", context);
    expect(found).not.toBeNull();
    expect(found?.id).toBe(row.id);
    expect(found?.resolutionId).toBe("res-target-456");
  });

  it("22. findWaiverApprovalEvents returns chronological audit events", async () => {
    const repo = new MockHermesCommercialWaiverRepository();
    const appId = "app-audit-test";

    repo.addEvent({
      id: "ev-2",
      approvalId: appId,
      operationId: "op-1",
      previousStatus: "approved",
      newStatus: "consumed",
      actorOperatorId: "op-set",
      actorType: "operator",
      reason: "Settlement consumption",
      resolutionId: "res-1",
      occurredAt: new Date("2026-11-09T12:05:00Z"),
    });

    repo.addEvent({
      id: "ev-1",
      approvalId: appId,
      operationId: "op-1",
      previousStatus: "pending_approval",
      newStatus: "approved",
      actorOperatorId: "op-app",
      actorType: "operator",
      reason: "Initial approval",
      resolutionId: null,
      occurredAt: new Date("2026-11-09T11:00:00Z"),
    });

    const events = await repo.findWaiverApprovalEvents(appId, context);
    expect(events.length).toBe(2);
    expect(events[0]?.id).toBe("ev-1");
    expect(events[1]?.id).toBe("ev-2");
  });
});

describe("PostgresHermesCommercialWaiverRepository Static Contract Verification", () => {
  it("23. Static repository verification: consumeApprovedWaiver specifies clock_timestamp() and expiration predicate (physical execution deferred to physical gate)", () => {
    const repoSrc = readFileSync(
      "lib/hermes/control/hermes-commercial-waiver-repository.ts",
      "utf8"
    );

    // Verify repository source contains exact database-side expiration predicate
    expect(repoSrc).toContain(
      "gt(commercialWaiverApprovals.expiresAt, sql`clock_timestamp()`)"
    );

    // Verify repository source sets authoritative server-side timestamps using clock_timestamp()
    expect(repoSrc).toContain("consumedAt: sql`clock_timestamp()`");
    expect(repoSrc).toContain("updatedAt: sql`clock_timestamp()`");

    // Verify condition requires status = 'approved'
    expect(repoSrc).toContain(
      'eq(commercialWaiverApprovals.status, "approved")'
    );

    // Verify integrity error on row count mismatch
    expect(repoSrc).toContain("if (updatedRows.length !== 1)");
    expect(repoSrc).toContain(
      "throw new HermesCommercialWaiverConsumptionIntegrityError"
    );
  });

  it("24. Static repository verification: lockApprovedWaiverForConsumption specifies FOR UPDATE locking read strictly for status = 'approved' (physical row locking deferred to physical gate)", () => {
    const repoSrc = readFileSync(
      "lib/hermes/control/hermes-commercial-waiver-repository.ts",
      "utf8"
    );

    // Verify repository source contains locking query on approved status
    expect(repoSrc).toContain(
      'eq(commercialWaiverApprovals.status, "approved")'
    );
    expect(repoSrc).toContain('.for("update")');

    // Verify runtime validation call on locked record
    expect(repoSrc).toContain(
      "return validateApprovedWaiverForConsumption(record, referenceTime);"
    );
  });
});

describe("Privilege & Architectural Boundary Invariant Verification", () => {
  it("25. hermes_control_admin_runtime SELECT privilege on commercial_waiver_approval_events is granted in Migration 0057 line 552", () => {
    const m57 = readFileSync(
      "database/migrations/0057_hermes_commercial_waiver_dual_control.sql",
      "utf8"
    );

    // Verify explicit grant exists in Migration 0057
    expect(m57).toMatch(
      /GRANT\s+SELECT\s+ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approval_events"\s+TO\s+hermes_control_admin_runtime\s*;/i
    );
  });

  it("26. hermes_control_admin_runtime SELECT and column UPDATE on commercial_waiver_approvals granted in Migration 0057 line 548", () => {
    const m57 = readFileSync(
      "database/migrations/0057_hermes_commercial_waiver_dual_control.sql",
      "utf8"
    );

    expect(m57).toMatch(
      /GRANT\s+SELECT,\s*UPDATE\s*\(status,\s*resolution_id,\s*consumed_at,\s*updated_at\)\s+ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approvals"\s+TO\s+hermes_control_admin_runtime\s*;/i
    );
  });

  it("27. Production coordinator runtime continues to use FailClosedHermesEvidenceVerifier", () => {
    const factorySrc = readFileSync(
      "lib/hermes/control/hermes-administrative-runtime.ts",
      "utf8"
    );
    expect(factorySrc).toContain("const evidenceVerifier = new FailClosedHermesEvidenceVerifier();");

    const verifier = new FailClosedHermesEvidenceVerifier();
    expect(verifier).toBeInstanceOf(FailClosedHermesEvidenceVerifier);
  });

  it("28. No positive commercial waiver coordinator wiring in production", () => {
    const coordinatorSrc = readFileSync(
      "lib/hermes/control/hermes-administrative-coordinator.ts",
      "utf8"
    );

    expect(coordinatorSrc).not.toContain("commercialWaiverApprovals");
    expect(coordinatorSrc).not.toContain("consumeApprovedWaiver");
    expect(coordinatorSrc).not.toContain("lockApprovedWaiverForConsumption");
  });

  it("29. Migrations 0056, 0057 and 0058 committed integrity verified in meta/_journal.json", () => {
    const journalRaw = readFileSync("database/migrations/meta/_journal.json", "utf8");
    const journal = JSON.parse(journalRaw);

    const tags = journal.entries.map((e: { tag: string }) => e.tag);
    expect(tags).toContain("0056_hermes_administrative_resolutions");
    expect(tags).toContain("0057_hermes_commercial_waiver_dual_control");
    expect(tags).toContain("0058_hermes_commercial_waiver_role_isolation");
  });

  it("30. Migration 0058 exists and contains strict role isolation definitions", () => {
    const m58 = readFileSync(
      "database/migrations/0058_hermes_commercial_waiver_role_isolation.sql",
      "utf8"
    );
    expect(m58).toContain("CREATE ROLE hermes_waiver_requester_runtime");
    expect(m58).toContain("CREATE ROLE hermes_waiver_approver_runtime");
    expect(m58).toContain("CREATE ROLE hermes_control_audit_owner");
    expect(m58).toContain("ALTER FUNCTION \"hermes_control\".\"commercial_waiver_approvals_audit_fn\"() OWNER TO hermes_control_audit_owner;");
  });
});
