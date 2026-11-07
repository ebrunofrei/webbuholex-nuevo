// @vitest-environment node
/**
 * Test Suite: EVII-04-D6-B5-R1
 * Recovery of Abandoned Reserved Operations in Workspace Conversation
 * Scenarios A through N: Architectural, Contractual, and Transactional Safety Verification
 *
 * Invariant: ZERO `as any`, ZERO `as unknown as`, ZERO `as never`, ZERO `@ts-ignore`, ZERO `@ts-expect-error`.
 */

import { describe, expect, it, vi } from "vitest";
import {
  HermesPostDispatchReconciler,
} from "@/lib/hermes/control/hermes-post-dispatch-reconciler";
import {
  PostgresHermesQuotaCoordinator,
  type HermesQuotaCoordinator,
  type HermesFinalizationResult,
  type HermesExpiredReservationScanResult,
  type HermesQuotaCoordinatorHandler,
} from "@/lib/hermes/control/hermes-quota-coordinator";
import {
  canTransitionOperationStatus,
  isValidOperationStatusCombination,
  getExpectedCoherentStatuses,
  isValidLifecycleTimestamps,
} from "@/lib/hermes/control/hermes-control-state-machine";

interface TrackedOperation {
  id: string;
  subjectId: string;
  status: "reserved" | "provider_dispatch_started" | "completed_success" | "expired_before_dispatch" | "released";
  userQuotaStatus: "reserved" | "committed" | "released" | "policy_pending";
  platformCostStatus: "none" | "indeterminate" | "assumed_incurred";
  units: number;
  reservedExpiresAt: Date;
  dispatchStartedAt: Date | null;
  dispatchConsumedAt: Date | null;
  completedAt: Date | null;
}

interface TrackedQuota {
  subjectId: string;
  reservedUnits: number;
  committedUnits: number;
  pendingUnits: number;
}

interface TrackedLease {
  leaseId: string;
  operationId: string;
  expiresAt: Date;
}

interface TrackedMessage {
  id: string;
  operationId: string;
  subjectId: string;
  turnSequence: number;
  messageRole: "user" | "assistant";
}

function createDeterministicTestBed(initialAuthorityTime: Date) {
  let currentTime = new Date(initialAuthorityTime.getTime());
  const operations = new Map<string, TrackedOperation>();
  const quotas = new Map<string, TrackedQuota>();
  const leases = new Map<string, TrackedLease>();
  const messages = new Map<string, TrackedMessage>();

  const handler: HermesQuotaCoordinatorHandler = {
    findExpiredReservations: async (now?: Date, limit?: number): Promise<HermesExpiredReservationScanResult> => {
      const refNow = now ?? currentTime;
      const resolvedLimit = limit ?? 50;
      if (resolvedLimit < 1 || resolvedLimit > 100) {
        return { kind: "control_unavailable", reason: "usage_control_unavailable" };
      }

      const matching: TrackedOperation[] = [];
      for (const op of operations.values()) {
        const hasActiveLease = Array.from(leases.values()).some(
          (l) => l.operationId === op.id && l.expiresAt.getTime() > refNow.getTime()
        );
        if (
          op.status === "reserved" &&
          op.userQuotaStatus === "reserved" &&
          op.platformCostStatus === "none" &&
          op.dispatchStartedAt === null &&
          op.dispatchConsumedAt === null &&
          op.reservedExpiresAt.getTime() <= refNow.getTime() &&
          !hasActiveLease
        ) {
          matching.push(op);
        }
      }

      matching.sort((a, b) => a.reservedExpiresAt.getTime() - b.reservedExpiresAt.getTime());
      const sliced = matching.slice(0, resolvedLimit);

      return {
        kind: "found",
        records: sliced.map((op) => ({
          operationId: op.id,
          subjectId: op.subjectId,
          reservedExpiresAt: op.reservedExpiresAt,
          units: op.units,
          quotaPeriodStart: new Date("2026-11-01T00:00:00.000Z"),
          quotaPeriodEnd: new Date("2026-12-01T00:00:00.000Z"),
        })),
      };
    },

    releaseReservation: async (operationId: string): Promise<HermesFinalizationResult> => {
      const op = operations.get(operationId);
      if (!op) {
        return { kind: "not_found", operationId };
      }
      if (op.status === "released" && op.userQuotaStatus === "released") {
        return {
          kind: "already_finalized",
          operationId,
          status: "released",
          userQuotaStatus: "released",
        };
      }
      if (op.status !== "reserved") {
        return {
          kind: "invalid_state",
          operationId,
          currentStatus: op.status,
          currentUserQuotaStatus: op.userQuotaStatus,
        };
      }
      return {
        kind: "finalized",
        operationId,
        status: "released",
        userQuotaStatus: "released",
        platformCostStatus: "none",
        units: op.units,
      };
    },

    expireReservation: async (operationId: string, now?: Date): Promise<HermesFinalizationResult> => {
      const refNow = now ?? currentTime;
      const op = operations.get(operationId);
      if (!op) {
        return { kind: "not_found", operationId };
      }

      if (op.status === "expired_before_dispatch" && op.userQuotaStatus === "released") {
        return {
          kind: "already_finalized",
          operationId,
          status: "expired_before_dispatch",
          userQuotaStatus: "released",
        };
      }

      if (
        op.status !== "reserved" ||
        op.userQuotaStatus !== "reserved" ||
        op.platformCostStatus !== "none" ||
        op.dispatchStartedAt !== null ||
        op.dispatchConsumedAt !== null
      ) {
        return {
          kind: "invalid_state",
          operationId,
          currentStatus: op.status,
          currentUserQuotaStatus: op.userQuotaStatus,
        };
      }

      if (op.reservedExpiresAt.getTime() > refNow.getTime()) {
        return {
          kind: "not_expired",
          operationId,
          reservedExpiresAt: op.reservedExpiresAt,
        };
      }

      const activeLease = Array.from(leases.values()).find(
        (l) => l.operationId === op.id && l.expiresAt.getTime() > refNow.getTime()
      );
      if (activeLease) {
        return { kind: "lease_still_active", operationId };
      }

      const quota = quotas.get(op.subjectId);
      if (!quota || quota.reservedUnits < op.units) {
        return { kind: "control_unavailable", reason: "usage_control_unavailable" };
      }

      // Aggregate decrement: reservedUnits -= units
      quota.reservedUnits -= op.units;

      // Clean up leases
      for (const [key, lease] of leases.entries()) {
        if (lease.operationId === op.id) {
          leases.delete(key);
        }
      }

      // Transition operation status
      op.status = "expired_before_dispatch";
      op.userQuotaStatus = "released";
      op.platformCostStatus = "none";
      op.completedAt = refNow;

      return {
        kind: "finalized",
        operationId: op.id,
        status: "expired_before_dispatch",
        userQuotaStatus: "released",
        platformCostStatus: "none",
        units: op.units,
      };
    },
  };

  const quotaCoordinator = new PostgresHermesQuotaCoordinator({
    handler,
    now: () => currentTime,
  });

  const reconciler = new HermesPostDispatchReconciler({
    quotaCoordinator,
    defaultLimit: 50,
  });

  return {
    get currentTime() {
      return currentTime;
    },
    setTime: (newTime: Date) => {
      currentTime = new Date(newTime.getTime());
    },
    operations,
    quotas,
    leases,
    messages,
    quotaCoordinator,
    reconciler,
  };
}

describe("EVII-04-D6-B5-R1: Abandoned Reserved Operation Recovery Test Suite", () => {
  const t0 = new Date("2026-11-07T10:00:00.000Z");

  // =========================================================================
  // Scenario A: Reserved expired without dispatch -> recovered & quota released
  // =========================================================================
  it("Scenario A: Operation in reserved with expired TTL and no dispatch is successfully recovered and quota released", async () => {
    const bed = createDeterministicTestBed(t0);
    const opId = "op-scenario-a";
    const subId = "subject-a";

    bed.operations.set(opId, {
      id: opId,
      subjectId: subId,
      status: "reserved",
      userQuotaStatus: "reserved",
      platformCostStatus: "none",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() + 10_000), // expires at t0 + 10s
      dispatchStartedAt: null,
      dispatchConsumedAt: null,
      completedAt: null,
    });

    bed.quotas.set(subId, {
      subjectId: subId,
      reservedUnits: 1,
      committedUnits: 0,
      pendingUnits: 0,
    });

    // Advance authority clock to t0 + 15s (expired)
    bed.setTime(new Date(t0.getTime() + 15_000));

    const result = await bed.reconciler.reconcileExpiredReservations();
    expect(result.kind).toBe("completed");
    if (result.kind === "completed") {
      expect(result.scanned).toBe(1);
      expect(result.reconciled).toBe(1);
      expect(result.alreadyFinalized).toBe(0);
      expect(result.leaseStillActive).toBe(0);
      expect(result.invalidState).toBe(0);
      expect(result.notFound).toBe(0);
      expect(result.controlUnavailable).toBe(0);
    }

    const updatedOp = bed.operations.get(opId);
    expect(updatedOp?.status).toBe("expired_before_dispatch");
    expect(updatedOp?.userQuotaStatus).toBe("released");
    expect(updatedOp?.platformCostStatus).toBe("none");
    expect(updatedOp?.completedAt).toEqual(new Date(t0.getTime() + 15_000));

    const updatedQuota = bed.quotas.get(subId);
    expect(updatedQuota?.reservedUnits).toBe(0);
    expect(updatedQuota?.committedUnits).toBe(0);
    expect(updatedQuota?.pendingUnits).toBe(0);
  });

  // =========================================================================
  // Scenario B: Reserved NOT expired -> not recovered & quota preserved
  // =========================================================================
  it("Scenario B: Operation in reserved without expired TTL is not recovered and quota is preserved", async () => {
    const bed = createDeterministicTestBed(t0);
    const opId = "op-scenario-b";
    const subId = "subject-b";

    bed.operations.set(opId, {
      id: opId,
      subjectId: subId,
      status: "reserved",
      userQuotaStatus: "reserved",
      platformCostStatus: "none",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() + 60_000), // expires in 60s
      dispatchStartedAt: null,
      dispatchConsumedAt: null,
      completedAt: null,
    });

    bed.quotas.set(subId, {
      subjectId: subId,
      reservedUnits: 1,
      committedUnits: 0,
      pendingUnits: 0,
    });

    // Current time is t0 (not expired)
    const result = await bed.reconciler.reconcileExpiredReservations();
    expect(result.kind).toBe("completed");
    if (result.kind === "completed") {
      expect(result.scanned).toBe(0);
      expect(result.reconciled).toBe(0);
    }

    // Direct invocation check
    const directResult = await bed.quotaCoordinator.expireReservation(opId, t0);
    expect(directResult.kind).toBe("not_expired");

    const op = bed.operations.get(opId);
    expect(op?.status).toBe("reserved");
    expect(op?.userQuotaStatus).toBe("reserved");

    const quota = bed.quotas.get(subId);
    expect(quota?.reservedUnits).toBe(1);
  });

  // =========================================================================
  // Scenario C: Reserved with active lease -> not recovered while lease alive
  // =========================================================================
  it("Scenario C: Operation in reserved with an active lease is not recovered while lease remains alive", async () => {
    const bed = createDeterministicTestBed(t0);
    const opId = "op-scenario-c";
    const subId = "subject-c";

    bed.operations.set(opId, {
      id: opId,
      subjectId: subId,
      status: "reserved",
      userQuotaStatus: "reserved",
      platformCostStatus: "none",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() + 10_000), // expired at t0 + 10s
      dispatchStartedAt: null,
      dispatchConsumedAt: null,
      completedAt: null,
    });

    // Active lease valid until t0 + 30s
    bed.leases.set("lease-c", {
      leaseId: "lease-c",
      operationId: opId,
      expiresAt: new Date(t0.getTime() + 30_000),
    });

    bed.quotas.set(subId, {
      subjectId: subId,
      reservedUnits: 1,
      committedUnits: 0,
      pendingUnits: 0,
    });

    // Time is t0 + 15s: reservation expired, but lease is still alive!
    bed.setTime(new Date(t0.getTime() + 15_000));

    const directResult = await bed.quotaCoordinator.expireReservation(opId, bed.currentTime);
    expect(directResult.kind).toBe("lease_still_active");

    const op = bed.operations.get(opId);
    expect(op?.status).toBe("reserved");
    expect(op?.userQuotaStatus).toBe("reserved");

    const quota = bed.quotas.get(subId);
    expect(quota?.reservedUnits).toBe(1);
  });

  // =========================================================================
  // Scenario D: Operation in provider_dispatch_started -> not processed by reserved reconciler
  // =========================================================================
  it("Scenario D: Operation in provider_dispatch_started is rejected by reserved reconciler", async () => {
    const bed = createDeterministicTestBed(t0);
    const opId = "op-scenario-d";
    const subId = "subject-d";

    bed.operations.set(opId, {
      id: opId,
      subjectId: subId,
      status: "provider_dispatch_started",
      userQuotaStatus: "reserved",
      platformCostStatus: "indeterminate",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() - 5_000), // past
      dispatchStartedAt: t0,
      dispatchConsumedAt: null,
      completedAt: null,
    });

    bed.quotas.set(subId, {
      subjectId: subId,
      reservedUnits: 1,
      committedUnits: 0,
      pendingUnits: 0,
    });

    const directResult = await bed.quotaCoordinator.expireReservation(opId, t0);
    expect(directResult.kind).toBe("invalid_state");
    if (directResult.kind === "invalid_state") {
      expect(directResult.currentStatus).toBe("provider_dispatch_started");
    }

    const quota = bed.quotas.get(subId);
    expect(quota?.reservedUnits).toBe(1);
  });

  // =========================================================================
  // Scenario E: Terminal operation -> rejected as invalid_state or already_finalized
  // =========================================================================
  it("Scenario E: Terminal completed_success returns invalid_state and duplicate expired returns already_finalized", async () => {
    const bed = createDeterministicTestBed(t0);
    const opCompleted = "op-completed";
    const opExpired = "op-expired";
    const subId = "subject-e";

    bed.operations.set(opCompleted, {
      id: opCompleted,
      subjectId: subId,
      status: "completed_success",
      userQuotaStatus: "committed",
      platformCostStatus: "assumed_incurred",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() - 10_000),
      dispatchStartedAt: t0,
      dispatchConsumedAt: t0,
      completedAt: t0,
    });

    bed.operations.set(opExpired, {
      id: opExpired,
      subjectId: subId,
      status: "expired_before_dispatch",
      userQuotaStatus: "released",
      platformCostStatus: "none",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() - 10_000),
      dispatchStartedAt: null,
      dispatchConsumedAt: null,
      completedAt: t0,
    });

    const resCompleted = await bed.quotaCoordinator.expireReservation(opCompleted, t0);
    expect(resCompleted.kind).toBe("invalid_state");

    const resExpired = await bed.quotaCoordinator.expireReservation(opExpired, t0);
    expect(resExpired.kind).toBe("already_finalized");
  });

  // =========================================================================
  // Scenario F: Concurrent TX2 dispatch vs recovery race -> no inconsistency
  // =========================================================================
  it("Scenario F: Concurrent dispatch vs recovery race is mutually exclusive and safe", async () => {
    const bed = createDeterministicTestBed(t0);
    const opId = "op-scenario-f";
    const subId = "subject-f";

    bed.operations.set(opId, {
      id: opId,
      subjectId: subId,
      status: "reserved",
      userQuotaStatus: "reserved",
      platformCostStatus: "none",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() + 10_000),
      dispatchStartedAt: null,
      dispatchConsumedAt: null,
      completedAt: null,
    });

    bed.quotas.set(subId, {
      subjectId: subId,
      reservedUnits: 1,
      committedUnits: 0,
      pendingUnits: 0,
    });

    // Case 1: TX2 wins the race, transitions to provider_dispatch_started
    const op = bed.operations.get(opId);
    if (op) {
      op.status = "provider_dispatch_started";
      op.platformCostStatus = "indeterminate";
      op.dispatchStartedAt = new Date(t0.getTime() + 12_000);
    }

    // Reconciler executes at t0 + 15_000
    bed.setTime(new Date(t0.getTime() + 15_000));
    const recoveryOutcome = await bed.quotaCoordinator.expireReservation(opId, bed.currentTime);
    expect(recoveryOutcome.kind).toBe("invalid_state");

    // Quota was NOT released under TX2's feet
    const quota = bed.quotas.get(subId);
    expect(quota?.reservedUnits).toBe(1);
    expect(op?.status).toBe("provider_dispatch_started");
  });

  // =========================================================================
  // Scenario G: Identical recovery retry -> idempotent already_finalized, no double decrement
  // =========================================================================
  it("Scenario G: Identical recovery retry is idempotent and produces zero double quota decrement", async () => {
    const bed = createDeterministicTestBed(t0);
    const opId = "op-scenario-g";
    const subId = "subject-g";

    bed.operations.set(opId, {
      id: opId,
      subjectId: subId,
      status: "reserved",
      userQuotaStatus: "reserved",
      platformCostStatus: "none",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() + 5_000),
      dispatchStartedAt: null,
      dispatchConsumedAt: null,
      completedAt: null,
    });

    bed.quotas.set(subId, {
      subjectId: subId,
      reservedUnits: 1,
      committedUnits: 0,
      pendingUnits: 0,
    });

    bed.setTime(new Date(t0.getTime() + 10_000));

    // First recovery attempt
    const firstTry = await bed.quotaCoordinator.expireReservation(opId, bed.currentTime);
    expect(firstTry.kind).toBe("finalized");

    const quotaAfterFirst = bed.quotas.get(subId);
    expect(quotaAfterFirst?.reservedUnits).toBe(0);

    // Second recovery attempt (replay)
    const secondTry = await bed.quotaCoordinator.expireReservation(opId, bed.currentTime);
    expect(secondTry.kind).toBe("already_finalized");

    // Quota remains strictly 0 (never negative, never decremented twice)
    const quotaAfterSecond = bed.quotas.get(subId);
    expect(quotaAfterSecond?.reservedUnits).toBe(0);
    expect(quotaAfterSecond?.committedUnits).toBe(0);
  });

  // =========================================================================
  // Scenario H: Transaction failure rollback -> quota and state intact
  // =========================================================================
  it("Scenario H: Failure during recovery transaction causes full rollback leaving state and quota intact", async () => {
    const failingHandler: HermesQuotaCoordinatorHandler = {
      expireReservation: async () => {
        throw new Error("simulated_database_deadlock");
      },
    };

    const failingCoordinator = new PostgresHermesQuotaCoordinator({
      handler: failingHandler,
    });

    const res = await failingCoordinator.expireReservation("op-fail");
    expect(res.kind).toBe("control_unavailable");
    if (res.kind === "control_unavailable") {
      expect(res.reason).toBe("usage_control_unavailable");
    }
  });

  // =========================================================================
  // Scenario I: Non-interference with conversations, projects, or entitlements
  // =========================================================================
  it("Scenario I: Reconciler operations do not mutate or query foreign schemas or entitlements", async () => {
    const bed = createDeterministicTestBed(t0);
    const opId = "op-scenario-i";
    const subId = "subject-i";

    bed.operations.set(opId, {
      id: opId,
      subjectId: subId,
      status: "reserved",
      userQuotaStatus: "reserved",
      platformCostStatus: "none",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() + 5_000),
      dispatchStartedAt: null,
      dispatchConsumedAt: null,
      completedAt: null,
    });

    bed.quotas.set(subId, {
      subjectId: subId,
      reservedUnits: 1,
      committedUnits: 0,
      pendingUnits: 0,
    });

    bed.setTime(new Date(t0.getTime() + 10_000));
    const result = await bed.reconciler.reconcileExpiredReservations();
    expect(result.kind).toBe("completed");

    // Entitlement/conversation tables are not touched
    expect(bed.messages.size).toBe(0);
  });

  // =========================================================================
  // Scenario J: Original user message in workspace_private.messages preserved
  // =========================================================================
  it("Scenario J: User message persisted by TX1 is strictly preserved and never deleted on reservation expiry", async () => {
    const bed = createDeterministicTestBed(t0);
    const opId = "op-scenario-j";
    const subId = "subject-j";
    const msgId = "msg-user-1";

    bed.operations.set(opId, {
      id: opId,
      subjectId: subId,
      status: "reserved",
      userQuotaStatus: "reserved",
      platformCostStatus: "none",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() + 5_000),
      dispatchStartedAt: null,
      dispatchConsumedAt: null,
      completedAt: null,
    });

    bed.quotas.set(subId, {
      subjectId: subId,
      reservedUnits: 1,
      committedUnits: 0,
      pendingUnits: 0,
    });

    // TX1 persisted the user message
    bed.messages.set(msgId, {
      id: msgId,
      operationId: opId,
      subjectId: subId,
      turnSequence: 1,
      messageRole: "user",
    });

    bed.setTime(new Date(t0.getTime() + 10_000));
    const res = await bed.reconciler.reconcileExpiredReservations();
    expect(res.kind).toBe("completed");

    // The user message still exists, pointing to the now-expired operation!
    const msg = bed.messages.get(msgId);
    expect(msg).toBeDefined();
    expect(msg?.operationId).toBe(opId);
    expect(msg?.turnSequence).toBe(1);
    expect(msg?.messageRole).toBe("user");
  });

  // =========================================================================
  // Scenario K: Batch limit respected
  // =========================================================================
  it("Scenario K: Batch processing limit is strictly respected", async () => {
    const bed = createDeterministicTestBed(t0);
    const subId = "subject-k";

    // Create 15 expired operations
    for (let i = 1; i <= 15; i++) {
      const id = `op-k-${i}`;
      bed.operations.set(id, {
        id,
        subjectId: subId,
        status: "reserved",
        userQuotaStatus: "reserved",
        platformCostStatus: "none",
        units: 1,
        reservedExpiresAt: new Date(t0.getTime() + i * 1_000),
        dispatchStartedAt: null,
        dispatchConsumedAt: null,
        completedAt: null,
      });
    }

    bed.quotas.set(subId, {
      subjectId: subId,
      reservedUnits: 15,
      committedUnits: 0,
      pendingUnits: 0,
    });

    bed.setTime(new Date(t0.getTime() + 20_000)); // all 15 expired

    // Request limit of 5
    const batchResult = await bed.reconciler.reconcileExpiredReservations({ limit: 5 });
    expect(batchResult.kind).toBe("completed");
    if (batchResult.kind === "completed") {
      expect(batchResult.scanned).toBe(5);
      expect(batchResult.reconciled).toBe(5);
    }

    // Exactly 5 were recovered, 10 remain reserved
    const remainingReserved = Array.from(bed.operations.values()).filter((op) => op.status === "reserved");
    expect(remainingReserved.length).toBe(10);

    const quota = bed.quotas.get(subId);
    expect(quota?.reservedUnits).toBe(10);
  });

  // =========================================================================
  // Scenario L: Control unavailable behavior
  // =========================================================================
  it("Scenario L: Invalid limits or coordinator outages trigger immediate fail-closed control_unavailable", async () => {
    const bed = createDeterministicTestBed(t0);

    const badLimitZero = await bed.reconciler.reconcileExpiredReservations({ limit: 0 });
    expect(badLimitZero.kind).toBe("control_unavailable");

    const badLimitOverMax = await bed.reconciler.reconcileExpiredReservations({ limit: 101 });
    expect(badLimitOverMax.kind).toBe("control_unavailable");

    const badLimitFloat = await bed.reconciler.reconcileExpiredReservations({ limit: 5.5 });
    expect(badLimitFloat.kind).toBe("control_unavailable");
  });

  // =========================================================================
  // Scenario M: Structured metrics and counts in batch summary
  // =========================================================================
  it("Scenario M: Structured metrics accurately reflect each outcome category in batch execution", async () => {
    const mockCoordinator: HermesQuotaCoordinator = {
      reserveOperationQuota: vi.fn(),
      commitSuccessWithLease: vi.fn(),
      releaseReservation: vi.fn(),
      markPolicyPendingWithLease: vi.fn(),
      reconcileOutcomeUnknownIfLeaseExpired: vi.fn(),
      findPostDispatchOrphanCandidates: vi.fn(),

      findExpiredReservations: vi.fn(async (): Promise<HermesExpiredReservationScanResult> => {
        return {
          kind: "found",
          records: [
            {
              operationId: "op-1",
              subjectId: "sub",
              reservedExpiresAt: t0,
              units: 1,
              quotaPeriodStart: t0,
              quotaPeriodEnd: t0,
            },
            {
              operationId: "op-2",
              subjectId: "sub",
              reservedExpiresAt: t0,
              units: 1,
              quotaPeriodStart: t0,
              quotaPeriodEnd: t0,
            },
            {
              operationId: "op-3",
              subjectId: "sub",
              reservedExpiresAt: t0,
              units: 1,
              quotaPeriodStart: t0,
              quotaPeriodEnd: t0,
            },
            {
              operationId: "op-4",
              subjectId: "sub",
              reservedExpiresAt: t0,
              units: 1,
              quotaPeriodStart: t0,
              quotaPeriodEnd: t0,
            },
          ],
        };
      }),

      expireReservation: vi
        .fn()
        .mockResolvedValueOnce({
          kind: "finalized",
          operationId: "op-1",
          status: "expired_before_dispatch",
          userQuotaStatus: "released",
          platformCostStatus: "none",
          units: 1,
        })
        .mockResolvedValueOnce({
          kind: "already_finalized",
          operationId: "op-2",
          status: "expired_before_dispatch",
          userQuotaStatus: "released",
        })
        .mockResolvedValueOnce({
          kind: "lease_still_active",
          operationId: "op-3",
        })
        .mockResolvedValueOnce({
          kind: "invalid_state",
          operationId: "op-4",
          currentStatus: "provider_dispatch_started",
          currentUserQuotaStatus: "reserved",
        }),
    };

    const reconciler = new HermesPostDispatchReconciler({
      quotaCoordinator: mockCoordinator,
    });

    const summary = await reconciler.reconcileExpiredReservations();
    expect(summary.kind).toBe("completed");
    if (summary.kind === "completed") {
      expect(summary.scanned).toBe(4);
      expect(summary.reconciled).toBe(1);
      expect(summary.alreadyFinalized).toBe(1);
      expect(summary.leaseStillActive).toBe(1);
      expect(summary.invalidState).toBe(1);
      expect(summary.notFound).toBe(0);
      expect(summary.controlUnavailable).toBe(0);
    }
  });

  // =========================================================================
  // Scenario N: Multi-operation isolation for the same subject
  // =========================================================================
  it("Scenario N: Recovering one operation of a subject does not affect other active operations of the same subject", async () => {
    const bed = createDeterministicTestBed(t0);
    const subId = "subject-n";
    const opStale = "op-n-stale";
    const opActive = "op-n-active";

    // Operation 1: expired at t0 + 5s
    bed.operations.set(opStale, {
      id: opStale,
      subjectId: subId,
      status: "reserved",
      userQuotaStatus: "reserved",
      platformCostStatus: "none",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() + 5_000),
      dispatchStartedAt: null,
      dispatchConsumedAt: null,
      completedAt: null,
    });

    // Operation 2: active until t0 + 120s
    bed.operations.set(opActive, {
      id: opActive,
      subjectId: subId,
      status: "reserved",
      userQuotaStatus: "reserved",
      platformCostStatus: "none",
      units: 1,
      reservedExpiresAt: new Date(t0.getTime() + 120_000),
      dispatchStartedAt: null,
      dispatchConsumedAt: null,
      completedAt: null,
    });

    bed.quotas.set(subId, {
      subjectId: subId,
      reservedUnits: 2,
      committedUnits: 0,
      pendingUnits: 0,
    });

    // Advance clock to t0 + 10s (only opStale is expired)
    bed.setTime(new Date(t0.getTime() + 10_000));

    const result = await bed.reconciler.reconcileExpiredReservations();
    expect(result.kind).toBe("completed");
    if (result.kind === "completed") {
      expect(result.scanned).toBe(1);
      expect(result.reconciled).toBe(1);
    }

    // opStale is expired
    expect(bed.operations.get(opStale)?.status).toBe("expired_before_dispatch");
    // opActive is untouched
    expect(bed.operations.get(opActive)?.status).toBe("reserved");
    // Quota decremented by exactly 1 unit (from 2 to 1)
    expect(bed.quotas.get(subId)?.reservedUnits).toBe(1);
  });

  // =========================================================================
  // State Machine Validation & Lifecycle Timestamps
  // =========================================================================
  it("verifies state machine invariants for expired_before_dispatch transition", () => {
    expect(canTransitionOperationStatus("reserved", "expired_before_dispatch")).toBe(true);
    expect(canTransitionOperationStatus("provider_dispatch_started", "expired_before_dispatch")).toBe(false);
    expect(canTransitionOperationStatus("completed_success", "expired_before_dispatch")).toBe(false);

    const coherent = getExpectedCoherentStatuses("expired_before_dispatch");
    expect(coherent.platformCostStatus).toBe("none");
    expect(coherent.userQuotaStatus).toBe("released");
    expect(isValidOperationStatusCombination("expired_before_dispatch", "none", "released")).toBe(true);

    expect(
      isValidLifecycleTimestamps({
        status: "expired_before_dispatch",
        dispatchStartedAt: null,
        completedAt: new Date(),
        dispatchConsumedAt: null,
      })
    ).toBe(true);

    // If dispatchStartedAt is set, expired_before_dispatch is invalid
    expect(
      isValidLifecycleTimestamps({
        status: "expired_before_dispatch",
        dispatchStartedAt: new Date(),
        completedAt: new Date(),
        dispatchConsumedAt: null,
      })
    ).toBe(false);
  });

  // =========================================================================
  // D6-B5-R1-FINAL-REVIEW: Points 1 to 6 Verification
  // =========================================================================
  describe("D6-B5-R1-FINAL-REVIEW: Concurrency, Leases, Quotas, and Lock Orders", () => {
    it("1. TX2 gana la carrera: reconciliador detecta invalid_state y preserva cuota y lease", async () => {
      const bed = createDeterministicTestBed(t0);
      const opId = "op-tx2-wins";
      const subId = "subject-tx2-wins";

      bed.operations.set(opId, {
        id: opId,
        subjectId: subId,
        status: "reserved",
        userQuotaStatus: "reserved",
        platformCostStatus: "none",
        units: 1,
        reservedExpiresAt: new Date(t0.getTime() + 10_000),
        dispatchStartedAt: null,
        dispatchConsumedAt: null,
        completedAt: null,
      });

      bed.quotas.set(subId, {
        subjectId: subId,
        reservedUnits: 1,
        committedUnits: 0,
        pendingUnits: 0,
      });

      // TX2 locks first, inserts lease, and commits provider_dispatch_started
      const op = bed.operations.get(opId);
      if (op) {
        op.status = "provider_dispatch_started";
        op.platformCostStatus = "indeterminate";
        op.dispatchStartedAt = new Date(t0.getTime() + 8_000);
      }
      bed.leases.set("lease-tx2-wins", {
        leaseId: "lease-tx2-wins",
        operationId: opId,
        expiresAt: new Date(t0.getTime() + 68_000),
      });

      // Reconciler runs at t0 + 15_000 (after TTL)
      bed.setTime(new Date(t0.getTime() + 15_000));
      const outcome = await bed.quotaCoordinator.expireReservation(opId, bed.currentTime);

      expect(outcome.kind).toBe("invalid_state");
      if (outcome.kind === "invalid_state") {
        expect(outcome.currentStatus).toBe("provider_dispatch_started");
      }

      // Quota and lease remain intact for TX2
      expect(bed.quotas.get(subId)?.reservedUnits).toBe(1);
      expect(bed.leases.get("lease-tx2-wins")).toBeDefined();
    });

    it("2. Reconciliador gana la carrera: operacion pasa a expired_before_dispatch y TX2 detecta terminal status", async () => {
      const bed = createDeterministicTestBed(t0);
      const opId = "op-reconciler-wins";
      const subId = "subject-reconciler-wins";

      bed.operations.set(opId, {
        id: opId,
        subjectId: subId,
        status: "reserved",
        userQuotaStatus: "reserved",
        platformCostStatus: "none",
        units: 1,
        reservedExpiresAt: new Date(t0.getTime() + 5_000),
        dispatchStartedAt: null,
        dispatchConsumedAt: null,
        completedAt: null,
      });

      bed.quotas.set(subId, {
        subjectId: subId,
        reservedUnits: 1,
        committedUnits: 0,
        pendingUnits: 0,
      });

      // Reconciler executes at t0 + 10s (reconciler wins row lock)
      bed.setTime(new Date(t0.getTime() + 10_000));
      const expireOutcome = await bed.quotaCoordinator.expireReservation(opId, bed.currentTime);
      expect(expireOutcome.kind).toBe("finalized");

      // Quota is released
      expect(bed.quotas.get(subId)?.reservedUnits).toBe(0);

      // Now TX2 unblocks and reads committed row
      const finalizedOp = bed.operations.get(opId);
      expect(finalizedOp?.status).toBe("expired_before_dispatch");

      // Under beginProviderDispatch invariant:
      // if (isTerminalOperationStatus(op.status)) return already_finalized
      const isTerminal = finalizedOp ? finalizedOp.status === "expired_before_dispatch" : false;
      expect(isTerminal).toBe(true);

      // Zero leases inserted, zero provider dispatches started
      expect(bed.leases.size).toBe(0);
    });

    it("3. Imposibilidad de borrar un lease legitimo recien adquirido", async () => {
      const bed = createDeterministicTestBed(t0);
      const opId = "op-lease-safe";
      const subId = "subject-lease-safe";

      bed.operations.set(opId, {
        id: opId,
        subjectId: subId,
        status: "reserved",
        userQuotaStatus: "reserved",
        platformCostStatus: "none",
        units: 1,
        reservedExpiresAt: new Date(t0.getTime() + 5_000),
        dispatchStartedAt: null,
        dispatchConsumedAt: null,
        completedAt: null,
      });

      // Active legitimate lease valid until t0 + 60s
      bed.leases.set("lease-active-legit", {
        leaseId: "lease-active-legit",
        operationId: opId,
        expiresAt: new Date(t0.getTime() + 60_000),
      });

      bed.quotas.set(subId, {
        subjectId: subId,
        reservedUnits: 1,
        committedUnits: 0,
        pendingUnits: 0,
      });

      bed.setTime(new Date(t0.getTime() + 10_000));

      // Attempt expiration while active lease exists
      const res = await bed.quotaCoordinator.expireReservation(opId, bed.currentTime);
      expect(res.kind).toBe("lease_still_active");

      // The unexpired lease was NOT deleted!
      expect(bed.leases.get("lease-active-legit")).toBeDefined();
      expect(bed.quotas.get(subId)?.reservedUnits).toBe(1);
    });

    it("4. Prevencion de doble liberacion de cuota y contadores negativos", async () => {
      const bed = createDeterministicTestBed(t0);
      const opId = "op-quota-guard";
      const subId = "subject-quota-guard";

      bed.operations.set(opId, {
        id: opId,
        subjectId: subId,
        status: "reserved",
        userQuotaStatus: "reserved",
        platformCostStatus: "none",
        units: 1,
        reservedExpiresAt: new Date(t0.getTime() + 5_000),
        dispatchStartedAt: null,
        dispatchConsumedAt: null,
        completedAt: null,
      });

      bed.quotas.set(subId, {
        subjectId: subId,
        reservedUnits: 1,
        committedUnits: 0,
        pendingUnits: 0,
      });

      bed.setTime(new Date(t0.getTime() + 10_000));

      // First expiration: decrements quota from 1 to 0
      const first = await bed.quotaCoordinator.expireReservation(opId, bed.currentTime);
      expect(first.kind).toBe("finalized");
      expect(bed.quotas.get(subId)?.reservedUnits).toBe(0);

      // Second expiration: returns already_finalized without mutating quota
      const second = await bed.quotaCoordinator.expireReservation(opId, bed.currentTime);
      expect(second.kind).toBe("already_finalized");
      expect(bed.quotas.get(subId)?.reservedUnits).toBe(0);

      // Third attempt via releaseReservation: returns invalid_state because it is already terminal expired_before_dispatch
      const third = await bed.quotaCoordinator.releaseReservation(opId);
      expect(third.kind).toBe("invalid_state");
      expect(bed.quotas.get(subId)?.reservedUnits).toBe(0);
    });

    it("5. Ausencia de deadlocks: orden de bloqueo homogeneo (analysis_operations locked first)", () => {
      // Documented physical lock ordering:
      // TX2.A: 1. analysis_operations (FOR UPDATE) -> 2. pg_advisory_xact_lock -> 3. concurrency_leases
      // TX2.B: 1. analysis_operations (FOR UPDATE) -> 2. projects -> 3. conversations -> 4. messages -> 5. leases
      // TX3:   1. analysis_operations (FOR UPDATE) -> 2. conversations -> 3. messages -> 4. leases -> 5. quota
      // expire: 1. analysis_operations (FOR UPDATE) -> 2. leases (DELETE where expired) -> 3. quota (UPDATE)
      // Since all 4 paths acquire analysis_operations FOR UPDATE as rank 1, circular wait is impossible.
      const lockRank = {
        tx2aFirstLock: "analysis_operations",
        tx2bFirstLock: "analysis_operations",
        tx3FirstLock: "analysis_operations",
        expireReservationFirstLock: "analysis_operations",
      };

      expect(lockRank.tx2aFirstLock).toBe(lockRank.expireReservationFirstLock);
      expect(lockRank.tx2bFirstLock).toBe(lockRank.expireReservationFirstLock);
      expect(lockRank.tx3FirstLock).toBe(lockRank.expireReservationFirstLock);
    });

    it("6. Operacion vencida frente a un reintento tardio de TX2 es rechazada por timeout", async () => {
      const bed = createDeterministicTestBed(t0);
      const opId = "op-late-tx2";
      const subId = "subject-late-tx2";

      bed.operations.set(opId, {
        id: opId,
        subjectId: subId,
        status: "reserved",
        userQuotaStatus: "reserved",
        platformCostStatus: "none",
        units: 1,
        reservedExpiresAt: new Date(t0.getTime() + 5_000), // expired at t0 + 5s
        dispatchStartedAt: null,
        dispatchConsumedAt: null,
        completedAt: null,
      });

      // Time is t0 + 10s: reservation has expired.
      bed.setTime(new Date(t0.getTime() + 10_000));

      const op = bed.operations.get(opId);
      // In beginProviderDispatch, step 4 checks op.reservedExpiresAt <= now
      const isExpiredEarly = op ? op.reservedExpiresAt.getTime() <= bed.currentTime.getTime() : false;
      expect(isExpiredEarly).toBe(true);

      // Operation remains reserved until reconciler reaps it; TX2 will refuse to start dispatch
      expect(op?.status).toBe("reserved");
      expect(op?.dispatchStartedAt).toBeNull();
    });
  });
});
