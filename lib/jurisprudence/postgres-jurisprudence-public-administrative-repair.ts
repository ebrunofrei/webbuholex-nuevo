import { eq, and, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
  jurisprudencePublicProjectionBarriers,
  jurisprudencePublishedRecords,
  jurisprudenceReconciliationRuns,
} from "@/database/schema/jurisprudence";
import type * as schema from "@/database/schema";
import { withJurisprudenceInternalWriteRole } from "@/database/roles";
import type { JurisprudenceTransaction } from "@/database/roles";
import { getJurisprudenceInternalWriteDatabase } from "@/database/client";
import {
  JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID,
  type ApprovedReconciliationTarget,
  type PublicRepairResult,
  type PublicRepairScope,
  type PublicRepairExclusionContext,
  type ReconciliationInternalOwnershipAuthorizer,
  ReconciliationLeaseExpiredError,
} from "@/types/jurisprudence-historical-reconciliation";
import { assertNotProtectedPilot } from "./jurisprudence-historical-reconciliation-manifest";

export class AdministrativeRepairPreconditionError extends Error {
  readonly recordId: string;
  readonly reason: string;
  constructor(recordId: string, reason: string) {
    super(`ADMINISTRATIVE_REPAIR_ABORT: Precondition failed for record '${recordId}': ${reason}`);
    this.name = "AdministrativeRepairPreconditionError";
    this.recordId = recordId;
    this.reason = reason;
  }
}

export interface AdministrativeRepairExecutionOptions {
  readonly dryRun?: boolean;
}

function isPublicRepairScope(value: unknown): value is PublicRepairScope {
  return typeof value === "object" && value !== null && "findBarrier" in value;
}

function createDrizzlePublicRepairScope(tx: JurisprudenceTransaction): PublicRepairScope {
  return {
    async findBarrier(recordId: string) {
      const rows = await tx
        .select({
          recordId: jurisprudencePublicProjectionBarriers.recordId,
          recordVersion: jurisprudencePublicProjectionBarriers.recordVersion,
          executionVersion: jurisprudencePublicProjectionBarriers.executionVersion,
          projectionState: jurisprudencePublicProjectionBarriers.projectionState,
        })
        .from(jurisprudencePublicProjectionBarriers)
        .where(eq(jurisprudencePublicProjectionBarriers.recordId, recordId))
        .for("update");
      return rows[0] ?? null;
    },
    async findPhysicalRecord(recordId: string) {
      const rows = await tx
        .select({
          id: jurisprudencePublishedRecords.id,
          recordVersion: jurisprudencePublishedRecords.recordVersion,
        })
        .from(jurisprudencePublishedRecords)
        .where(eq(jurisprudencePublishedRecords.id, recordId))
        .for("update");
      return rows[0] ?? null;
    },
    async withdrawBarrier(recordId: string) {
      await tx
        .update(jurisprudencePublicProjectionBarriers)
        .set({
          projectionState: "withdrawn",
          updatedAt: sql`NOW()`,
        })
        .where(eq(jurisprudencePublicProjectionBarriers.recordId, recordId));
    },
    async insertDefensiveBarrier(barrier) {
      await tx
        .insert(jurisprudencePublicProjectionBarriers)
        .values({
          recordId: barrier.recordId,
          recordVersion: barrier.recordVersion,
          executionVersion: barrier.executionVersion,
          projectionState: barrier.projectionState,
          updatedAt: sql`NOW()`,
        });
    },
    async deletePhysicalRecord(recordId: string) {
      const result = await tx
        .delete(jurisprudencePublishedRecords)
        .where(eq(jurisprudencePublishedRecords.id, recordId))
        .returning({ id: jurisprudencePublishedRecords.id });
      return result.length;
    },
  };
}

export class PostgresInternalOwnershipAuthorizer implements ReconciliationInternalOwnershipAuthorizer {
  readonly #getInternalDb: () => PostgresJsDatabase<typeof schema>;

  constructor(getInternalDb: () => PostgresJsDatabase<typeof schema>) {
    if (typeof getInternalDb !== "function") {
      throw new Error("PostgresInternalOwnershipAuthorizer requires internal database connection factory.");
    }
    this.#getInternalDb = getInternalDb;
    Object.freeze(this);
  }

  async assertLeaseOwnership(runId: string, ownerToken: string, fencingToken: number): Promise<void> {
    const db = this.#getInternalDb();
    await withJurisprudenceInternalWriteRole(
      db,
      async (tx: JurisprudenceTransaction) => {
        const rows = await tx
          .select({
            status: jurisprudenceReconciliationRuns.status,
            ownerToken: jurisprudenceReconciliationRuns.ownerToken,
            fencingToken: jurisprudenceReconciliationRuns.fencingToken,
            leaseExpiresAt: jurisprudenceReconciliationRuns.leaseExpiresAt,
          })
          .from(jurisprudenceReconciliationRuns)
          .where(eq(jurisprudenceReconciliationRuns.runId, runId))
          .for("update");

        if (rows.length === 0) {
          throw new ReconciliationLeaseExpiredError(runId, `Run '${runId}' not found in internal governance store.`);
        }
        const run = rows[0]!;
        if (run.status !== "in_progress") {
          throw new ReconciliationLeaseExpiredError(
            runId,
            `Run '${runId}' is not active (status is '${run.status}'). Mutation aborted.`
          );
        }
        if (run.ownerToken !== ownerToken) {
          throw new ReconciliationLeaseExpiredError(
            runId,
            `Executor displaced: ownerToken mismatch. Active run is owned by another executor.`
          );
        }
        if (run.fencingToken !== fencingToken) {
          throw new ReconciliationLeaseExpiredError(
            runId,
            `Executor displaced: fencingToken mismatch (expected ${fencingToken}, active is ${run.fencingToken}). Mutation aborted.`
          );
        }
        if (!run.leaseExpiresAt || new Date(run.leaseExpiresAt) <= new Date()) {
          throw new ReconciliationLeaseExpiredError(
            runId,
            `Lease expired for run '${runId}'. Mutation aborted.`
          );
        }

        // Controlled lease renewal under row lock (5 minutes / 300 seconds)
        await tx
          .update(jurisprudenceReconciliationRuns)
          .set({
            leaseExpiresAt: sql`NOW() + interval '300 seconds'`,
          })
          .where(
            and(
              eq(jurisprudenceReconciliationRuns.runId, runId),
              eq(jurisprudenceReconciliationRuns.ownerToken, ownerToken),
              eq(jurisprudenceReconciliationRuns.fencingToken, fencingToken),
              eq(jurisprudenceReconciliationRuns.status, "in_progress")
            )
          );
      },
      { lockTimeoutMs: 5000, statementTimeoutMs: 5000 }
    );
  }
}
Object.freeze(PostgresInternalOwnershipAuthorizer.prototype);

async function executeRepairStateTransition(
  scope: PublicRepairScope,
  target: ApprovedReconciliationTarget,
  options?: AdministrativeRepairExecutionOptions,
  exclusionContext?: PublicRepairExclusionContext
): Promise<PublicRepairResult> {
  assertNotProtectedPilot(target.recordId);

  if (!options?.dryRun) {
    if (
      !exclusionContext ||
      !exclusionContext.runId ||
      !exclusionContext.expectedOwnerToken ||
      typeof exclusionContext.expectedFencingToken !== "number" ||
      exclusionContext.expectedFencingToken <= 0
    ) {
      throw new AdministrativeRepairPreconditionError(
        target.recordId,
        "MANDATORY_EXCLUSION_REQUIRED: Real physical public repair requires valid exclusionContext with runId, expectedOwnerToken, and expectedFencingToken."
      );
    }
  }

  // 1. Lock existing barrier FOR UPDATE (pessimistic lock)
  const barrier = await scope.findBarrier(target.recordId);

  // Case 1 & 2: Barrier exists
  if (barrier) {
    // Guard: Validate BOTH recordVersion AND executionVersion under barrier lock to prevent TOCTOU regressions
    if (barrier.recordVersion !== target.expectedRecordVersion) {
      throw new AdministrativeRepairPreconditionError(
        target.recordId,
        `Barrier record_version mismatch: stored=${barrier.recordVersion}, expected=${target.expectedRecordVersion}`
      );
    }
    if (barrier.executionVersion !== target.expectedExecutionVersion) {
      throw new AdministrativeRepairPreconditionError(
        target.recordId,
        `Barrier execution_version mismatch: stored=${barrier.executionVersion}, expected=${target.expectedExecutionVersion}`
      );
    }

    // Check current physical presence in published_records under lock
    const physicalRow = await scope.findPhysicalRecord(target.recordId);
    const hasPhysicalRow = physicalRow !== null;

    // Subcase 1A: Barrier is published
    if (barrier.projectionState === "published") {
      if (!options?.dryRun) {
        // Monotonically transition barrier to withdrawn preserving original versions
        await scope.withdrawBarrier(target.recordId);

        let deletedCount = 0;
        if (hasPhysicalRow) {
          deletedCount = await scope.deletePhysicalRecord(target.recordId);
        }

        return {
          recordId: target.recordId,
          status: hasPhysicalRow ? "WITHDRAWN_AND_PURGED" : "BARRIER_ALIGNED_WITHDRAWN",
          deletedRowsCount: deletedCount,
          barrierUpdated: true,
          barrierRecordVersion: barrier.recordVersion,
          barrierExecutionVersion: barrier.executionVersion,
        };
      }

      return {
        recordId: target.recordId,
        status: hasPhysicalRow ? "WITHDRAWN_AND_PURGED" : "BARRIER_ALIGNED_WITHDRAWN",
        deletedRowsCount: hasPhysicalRow ? 1 : 0,
        barrierUpdated: true,
        barrierRecordVersion: barrier.recordVersion,
        barrierExecutionVersion: barrier.executionVersion,
      };
    }

    // Subcase 1B: Barrier is already withdrawn
    if (barrier.projectionState === "withdrawn") {
      if (hasPhysicalRow) {
        // Residual projection anomaly (Group B or desynchronized state)
        if (!options?.dryRun) {
          const deletedCount = await scope.deletePhysicalRecord(target.recordId);

          return {
            recordId: target.recordId,
            status: "RESIDUAL_PURGED",
            deletedRowsCount: deletedCount,
            barrierUpdated: false,
            barrierRecordVersion: barrier.recordVersion,
            barrierExecutionVersion: barrier.executionVersion,
          };
        }

        return {
          recordId: target.recordId,
          status: "RESIDUAL_PURGED",
          deletedRowsCount: 1,
          barrierUpdated: false,
          barrierRecordVersion: barrier.recordVersion,
          barrierExecutionVersion: barrier.executionVersion,
        };
      }

      // Already withdrawn and 0 physical rows
      return {
        recordId: target.recordId,
        status: "IDEMPOTENT_ALREADY_CLEAN",
        deletedRowsCount: 0,
        barrierUpdated: false,
        barrierRecordVersion: barrier.recordVersion,
        barrierExecutionVersion: barrier.executionVersion,
      };
    }

    throw new AdministrativeRepairPreconditionError(
      target.recordId,
      `Unknown barrier state: ${barrier.projectionState}`
    );
  }

  // Case 3: Barrier absent (Defensive conditional branch for unbarriered orphans)
  const orphan = await scope.findPhysicalRecord(target.recordId);

  if (!orphan) {
    // Neither barrier nor physical projection exists
    return {
      recordId: target.recordId,
      status: "IDEMPOTENT_ALREADY_CLEAN",
      deletedRowsCount: 0,
      barrierUpdated: false,
      barrierRecordVersion: target.expectedRecordVersion,
      barrierExecutionVersion: target.expectedExecutionVersion,
    };
  }

  // Physical orphan row exists without barrier: require sufficient physical version evidence
  if (
    typeof orphan.recordVersion !== "number" ||
    !Number.isInteger(orphan.recordVersion) ||
    orphan.recordVersion <= 0
  ) {
    throw new AdministrativeRepairPreconditionError(
      target.recordId,
      `INSUFFICIENT_ORPHAN_VERSION_EVIDENCE: Physical orphan record lacks valid positive recordVersion (found ${orphan.recordVersion}).`
    );
  }

  if (orphan.recordVersion !== target.expectedRecordVersion) {
    throw new AdministrativeRepairPreconditionError(
      target.recordId,
      `Orphan physical record_version mismatch: stored=${orphan.recordVersion}, expected=${target.expectedRecordVersion}`
    );
  }

  if (
    typeof target.expectedExecutionVersion !== "number" ||
    !Number.isInteger(target.expectedExecutionVersion) ||
    target.expectedExecutionVersion <= 0
  ) {
    throw new AdministrativeRepairPreconditionError(
      target.recordId,
      `INSUFFICIENT_TARGET_EXECUTION_VERSION: Target expectedExecutionVersion must be a positive integer, found ${target.expectedExecutionVersion}.`
    );
  }

  if (
    typeof target.expectedRecordVersion !== "number" ||
    !Number.isInteger(target.expectedRecordVersion) ||
    target.expectedRecordVersion <= 0
  ) {
    throw new AdministrativeRepairPreconditionError(
      target.recordId,
      `INSUFFICIENT_TARGET_RECORD_VERSION: Target expectedRecordVersion must be a positive integer, found ${target.expectedRecordVersion}.`
    );
  }

  if (!options?.dryRun) {
    // Initialize defensive barrier in withdrawn state to seal future replays
    await scope.insertDefensiveBarrier({
      recordId: target.recordId,
      recordVersion: target.expectedRecordVersion,
      executionVersion: target.expectedExecutionVersion,
      projectionState: "withdrawn",
    });

    const deletedCount = await scope.deletePhysicalRecord(target.recordId);

    return {
      recordId: target.recordId,
      status: "DEFENSIVE_ORPHAN_PURGED",
      deletedRowsCount: deletedCount,
      barrierUpdated: true,
      barrierRecordVersion: target.expectedRecordVersion,
      barrierExecutionVersion: target.expectedExecutionVersion,
    };
  }

  return {
    recordId: target.recordId,
    status: "DEFENSIVE_ORPHAN_PURGED",
    deletedRowsCount: 1,
    barrierUpdated: true,
    barrierRecordVersion: target.expectedRecordVersion,
    barrierExecutionVersion: target.expectedExecutionVersion,
  };
}

export class SimulatedJurisprudencePublicAdministrativeRepair {
  readonly #authorizer?: ReconciliationInternalOwnershipAuthorizer | undefined;

  constructor(authorizer?: ReconciliationInternalOwnershipAuthorizer) {
    this.#authorizer = authorizer;
  }

  async repairPublicProjection(
    scope: PublicRepairScope,
    target: ApprovedReconciliationTarget,
    options?: AdministrativeRepairExecutionOptions,
    exclusionContext?: PublicRepairExclusionContext
  ): Promise<PublicRepairResult> {
    assertNotProtectedPilot(target.recordId);

    if (!options?.dryRun && exclusionContext && this.#authorizer) {
      await this.#authorizer.assertLeaseOwnership(
        exclusionContext.runId,
        exclusionContext.expectedOwnerToken,
        exclusionContext.expectedFencingToken
      );
    }

    const result = await executeRepairStateTransition(scope, target, options, exclusionContext);

    if (!options?.dryRun && exclusionContext && this.#authorizer) {
      await this.#authorizer.assertLeaseOwnership(
        exclusionContext.runId,
        exclusionContext.expectedOwnerToken,
        exclusionContext.expectedFencingToken
      );
    }

    return result;
  }
}

/**
 * PostgresJurisprudencePublicAdministrativeRepair
 *
 * Provides atomic, transactional administrative repair of public jurisprudence projections.
 *
 * ARCHITECTURAL SECURITY & COMPOSITION BOUNDARIES:
 * 1. Authority to mutate physical public projection MUST proceed from direct PostgreSQL database factory.
 *    External authorizers, user-supplied callbacks, or mock assertion interfaces are strictly rejected.
 * 2. In production (`process.env.NODE_ENV === "production"`), custom database factories are strictly
 *    forbidden. The class binds indefectibly and immutably to `getJurisprudenceInternalWriteDatabase`.
 * 3. In non-production testing environments (e.g. ephemeral PostgreSQL test harness), a database factory
 *    may be provided solely to connect to the ephemeral test database.
 * 4. Internal methods and state (`#getInternalDb`, `#internalAuthorizer`) are private and unmodifiable
 *    via `Object.freeze`. The only public operational interface is `repairPublicProjection`.
 */
export class PostgresJurisprudencePublicAdministrativeRepair {
  readonly #getInternalDb: () => PostgresJsDatabase<typeof schema>;
  readonly #internalAuthorizer: PostgresInternalOwnershipAuthorizer;

  constructor(
    internalAuthorizerOrDb?: ReconciliationInternalOwnershipAuthorizer | (() => PostgresJsDatabase<typeof schema>)
  ) {
    if (internalAuthorizerOrDb !== undefined) {
      if (process.env.NODE_ENV === "production") {
        throw new Error(
          "SECURITY_VIOLATION: PostgresJurisprudencePublicAdministrativeRepair cannot be instantiated with a custom database factory in production environment. Authority must bind strictly to getJurisprudenceInternalWriteDatabase."
        );
      }
      if (typeof internalAuthorizerOrDb !== "function") {
        throw new Error(
          "SECURITY_VIOLATION: PostgresJurisprudencePublicAdministrativeRepair does not accept external authorizers or callbacks. Authority to mutate physical public projection must proceed from direct PostgreSQL database factory."
        );
      }
    }
    this.#getInternalDb =
      (internalAuthorizerOrDb as (() => PostgresJsDatabase<typeof schema>) | undefined) ??
      getJurisprudenceInternalWriteDatabase;
    this.#internalAuthorizer = new PostgresInternalOwnershipAuthorizer(this.#getInternalDb);
    Object.freeze(this);
  }

  /**
   * Executes physical administrative repair of public projections and barriers
   * within an active transaction under withJurisprudencePublicWriteRole.
   */
  async repairPublicProjection(
    txOrScope: JurisprudenceTransaction | PublicRepairScope,
    target: ApprovedReconciliationTarget,
    options?: AdministrativeRepairExecutionOptions,
    exclusionContext?: PublicRepairExclusionContext
  ): Promise<PublicRepairResult> {
    assertNotProtectedPilot(target.recordId);

    if (!options?.dryRun) {
      if (
        !exclusionContext ||
        !exclusionContext.runId ||
        !exclusionContext.expectedOwnerToken ||
        typeof exclusionContext.expectedFencingToken !== "number" ||
        exclusionContext.expectedFencingToken <= 0
      ) {
        throw new AdministrativeRepairPreconditionError(
          target.recordId,
          "MANDATORY_EXCLUSION_REQUIRED: Real physical public repair requires valid exclusionContext with runId, expectedOwnerToken, and expectedFencingToken."
        );
      }

      // Reject caller-supplied assertion callbacks or fabricated proof objects
      if (
        "assertOwnershipPostLock" in exclusionContext ||
        "verifyLeasePreCommit" in exclusionContext ||
        "verified" in exclusionContext
      ) {
        throw new AdministrativeRepairPreconditionError(
          target.recordId,
          "CALLER_CALLBACK_AUTHORIZATION_REJECTED: Authority to mutate public projection cannot proceed from caller-supplied callbacks or functions (assertOwnershipPostLock/verifyLeasePreCommit/verified). Real coordinator execution with trusted internal dependencies required."
        );
      }

      // Physical repairer strictly rejects synthetic in-memory scopes for non-dry-run repair
      if (isPublicRepairScope(txOrScope)) {
        throw new AdministrativeRepairPreconditionError(
          target.recordId,
          "PHYSICAL_TRANSACTION_REQUIRED: PostgresJurisprudencePublicAdministrativeRepair strictly rejects synthetic in-memory scopes for non-dry-run repair. A real PostgreSQL transaction (JurisprudenceTransaction) is required."
        );
      }

      // In production/physical mutation, trusted internal authorizer dependency must be configured and authentic
      if (!this.#internalAuthorizer || !(this.#internalAuthorizer instanceof PostgresInternalOwnershipAuthorizer)) {
        throw new AdministrativeRepairPreconditionError(
          target.recordId,
          "MANDATORY_INTERNAL_AUTHORIZER_REQUIRED: Public repair cannot execute without authentic PostgresInternalOwnershipAuthorizer dependency in runtime composition."
        );
      }

      // Verify physical advisory lock on this exact backend connection PID
      const lockRows = await txOrScope.execute(
        sql`SELECT pid FROM pg_locks
            WHERE locktype = 'advisory'
              AND classid = ${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}
              AND objid = hashtext(${exclusionContext.runId})
              AND pid = pg_backend_pid()
              AND granted = true`
      );
      if (lockRows.length === 0) {
        throw new AdministrativeRepairPreconditionError(
          target.recordId,
          `MANDATORY_EXCLUSION_REQUIRED: Current database connection does not hold active physical advisory lock for run '${exclusionContext.runId}'. Direct uncoordinated repair is prohibited.`
        );
      }

      // Assert post-lock lease ownership via authentic internal authorizer
      await this.#internalAuthorizer.assertLeaseOwnership(
        exclusionContext.runId,
        exclusionContext.expectedOwnerToken,
        exclusionContext.expectedFencingToken
      );
    }

    const scope = createDrizzlePublicRepairScope(txOrScope as JurisprudenceTransaction);
    const result = await executeRepairStateTransition(scope, target, options, exclusionContext);

    if (!options?.dryRun && exclusionContext && this.#internalAuthorizer) {
      // Verify pre-commit lease ownership via authentic internal authorizer
      await this.#internalAuthorizer.assertLeaseOwnership(
        exclusionContext.runId,
        exclusionContext.expectedOwnerToken,
        exclusionContext.expectedFencingToken
      );
    }

    return result;
  }
}
Object.freeze(PostgresJurisprudencePublicAdministrativeRepair.prototype);
