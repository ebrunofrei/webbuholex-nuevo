import { eq, and, or, sql, not } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import {
  jurisprudencePublicProjectionBarriers,
  jurisprudencePublishedRecords,
  jurisprudenceReconciliationItems,
  jurisprudenceReconciliationRuns,
  jurisprudenceRecords,
} from "@/database/schema/jurisprudence";
import {
  withJurisprudenceInternalWriteRole,
  withJurisprudencePublicWriteRole,
  type JurisprudenceTransaction,
  type JurisprudenceTransactionTimeoutOptions,
} from "@/database/roles";
import {
  getJurisprudencePublicWriteDatabase,
  getJurisprudenceInternalWriteDatabase,
} from "@/database/client";
import {
  ReconciliationRunNotFoundError,
  ReconciliationRunTerminalStateError,
  ReconciliationCorruptRunError,
  ReconciliationAuditPersistenceError,
  ReconciliationRunFinalizationError,
  ReconciliationTargetManifestMismatchError,
  ReconciliationLeaseExpiredError,
  ReconciliationUncertainCommitError,
  JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID,
  type ApprovedReconciliationTarget,
  type BarrierState,
  type HistoricalReconciliationOptions,
  type InternalSyncResult,
  type PhysicalVerificationEvidence,
  type PreconditionsSnapshot,
  type PublicRepairExclusionContext,
  type PublicRepairResult,
  type ReconciliationItemReport,
  type ReconciliationItemStatus,
  type ReconciliationPublicScope,
  type ReconciliationInternalScope,
  type ReconciliationRunReport,
  type ReconciliationRunStatus,
  type TakeoverExclusionContext,
} from "@/types/jurisprudence-historical-reconciliation";
import {
  APPROVED_HISTORICAL_TARGETS,
  assertNotProtectedPilot,
  assertTargetApproved,
  HISTORICAL_RECONCILIATION_MANIFEST_STATUS,
  isTargetModifiable,
  getModifiableTargets,
  ManifestEvidenceMissingError,
} from "./jurisprudence-historical-reconciliation-manifest";
import {
  PostgresJurisprudencePublicAdministrativeRepair,
  AdministrativeRepairPreconditionError,
} from "./postgres-jurisprudence-public-administrative-repair";
import {
  GovernanceGuardSecurityAbortError,
  JurisprudenceReconciliationGovernanceGuard,
} from "./jurisprudence-reconciliation-governance-guard";

export {
  ReconciliationRunNotFoundError,
  ReconciliationRunTerminalStateError,
  ReconciliationCorruptRunError,
  ReconciliationAuditPersistenceError,
  ReconciliationRunFinalizationError,
  ReconciliationTargetManifestMismatchError,
  ReconciliationLeaseExpiredError,
};

export function validateObservedSnapshot(
  snapshot: unknown,
  expectedRecordId: string
): PreconditionsSnapshot {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new Error("INVALID_OBSERVED_SNAPSHOT: Snapshot must be a valid JSONB object.");
  }

  const s = snapshot as Record<string, unknown>;
  if (Object.keys(s).length === 0) {
    throw new Error("INVALID_OBSERVED_SNAPSHOT: Snapshot cannot be empty object {}.");
  }

  if (typeof s.recordId !== "string" || s.recordId !== expectedRecordId) {
    throw new Error(
      `INVALID_OBSERVED_SNAPSHOT: Identity mismatch: expected recordId '${expectedRecordId}', found '${s.recordId}'.`
    );
  }

  const validBarrierStates: BarrierState[] = ["published", "withdrawn", "absent"];
  if (typeof s.barrierState !== "string" || !validBarrierStates.includes(s.barrierState as BarrierState)) {
    throw new Error(
      `INVALID_OBSERVED_SNAPSHOT: barrierState '${s.barrierState}' is invalid.`
    );
  }

  if (typeof s.hasPhysicalProjection !== "boolean") {
    throw new Error(
      `INVALID_OBSERVED_SNAPSHOT: hasPhysicalProjection must be a boolean, found ${typeof s.hasPhysicalProjection}.`
    );
  }

  if (s.barrierState === "absent") {
    if (s.barrierRecordVersion !== null || s.barrierExecutionVersion !== null) {
      throw new Error(
        `INVALID_OBSERVED_SNAPSHOT: Contradictory snapshot: barrierState is 'absent' but barrierRecordVersion (${s.barrierRecordVersion}) or barrierExecutionVersion (${s.barrierExecutionVersion}) is not null.`
      );
    }
  } else {
    if (
      typeof s.barrierRecordVersion !== "number" ||
      !Number.isInteger(s.barrierRecordVersion) ||
      s.barrierRecordVersion <= 0
    ) {
      throw new Error(
        `INVALID_OBSERVED_SNAPSHOT: barrierRecordVersion must be a positive integer, found ${s.barrierRecordVersion}.`
      );
    }

    if (
      typeof s.barrierExecutionVersion !== "number" ||
      !Number.isInteger(s.barrierExecutionVersion) ||
      s.barrierExecutionVersion <= 0
    ) {
      throw new Error(
        `INVALID_OBSERVED_SNAPSHOT: barrierExecutionVersion must be a positive integer, found ${s.barrierExecutionVersion}.`
      );
    }
  }

  return s as unknown as PreconditionsSnapshot;
}

export function createProductionHistoricalReconciliationService(): JurisprudenceHistoricalReconciliationService {
  return new JurisprudenceHistoricalReconciliationService();
}

/**
 * PENDING OPERATIONAL PREREQUISITES (TOCTOU & MAINTENANCE WINDOW):
 * The following conditions MUST be enforced operationally by system administrators
 * during any historical reconciliation run. Code-level checks alone cannot eliminate
 * out-of-band writes if background workers remain active.
 */
export const OPERATIONAL_RECONCILIATION_LOCK_PREREQUISITES = {
  maintenanceWindowRequired: true,
  backgroundPublicationCronFrozen: true,
  editorialWorkflowFrozen: true,
  outboxWorkersFrozen: true,
  minimumLeaseTtlSeconds: 300,
  status: "PENDING_OPERATIONAL_MAINTENANCE_FREEZE",
  description:
    "Residual TOCTOU risk between governance evaluation and public mutation requires complete pipeline freeze: outbox cron, publication executions, and editorial commands must be inactive during reconciliation.",
} as const;

export class ConcurrentReconciliationConflictError extends Error {
  readonly activeRunId: string;
  constructor(activeRunId: string) {
    super(
      `CONCURRENT_RECONCILIATION_CONFLICT: Run '${activeRunId}' is already in progress or actively leased. Double execution is prohibited.`
    );
    this.name = "ConcurrentReconciliationConflictError";
    this.activeRunId = activeRunId;
  }
}

export interface EphemeralConnectionProof {
  readonly isEphemeral: boolean;
  readonly loopbackVerified: boolean;
  readonly host: string;
}

export interface JurisprudenceHistoricalReconciliationServiceDependencies {
  readonly allowTestTargetsBypass?: boolean;
  readonly isEphemeralTestEnvironment?: boolean;
  readonly ephemeralConnectionProof?: EphemeralConnectionProof;
  readonly targets?: readonly ApprovedReconciliationTarget[];
  readonly getPublicWriteDatabase?: () => PostgresJsDatabase<typeof schema>;
  readonly getPublicReadDatabase?: () => PostgresJsDatabase<typeof schema>;
  readonly getInternalWriteDatabase?: () => PostgresJsDatabase<typeof schema>;
  readonly publicRepair?: PostgresJurisprudencePublicAdministrativeRepair;
  readonly governanceGuard?: JurisprudenceReconciliationGovernanceGuard;
  readonly publicScope?: ReconciliationPublicScope;
  readonly internalScope?: ReconciliationInternalScope;
}

const DEFAULT_LEASE_DURATION_MS = 5 * 60 * 1000; // 5 minutes

export function isLoopbackAddress(host: string): boolean {
  return (
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "::1" ||
    host === "[::1]"
  );
}

export function createDefaultPublicScope(
  getPublicWriteDb: () => PostgresJsDatabase<typeof schema>,
  publicRepair: PostgresJurisprudencePublicAdministrativeRepair
): ReconciliationPublicScope {
  return {
    async getPublicState(recordId: string) {
      const db = getPublicWriteDb();
      return await withJurisprudencePublicWriteRole(db, async (tx) => {
        const barrierRows = await tx
          .select({
            recordVersion: jurisprudencePublicProjectionBarriers.recordVersion,
            executionVersion: jurisprudencePublicProjectionBarriers.executionVersion,
            projectionState: jurisprudencePublicProjectionBarriers.projectionState,
          })
          .from(jurisprudencePublicProjectionBarriers)
          .where(eq(jurisprudencePublicProjectionBarriers.recordId, recordId));

        const physicalRows = await tx
          .select({ id: jurisprudencePublishedRecords.id })
          .from(jurisprudencePublishedRecords)
          .where(eq(jurisprudencePublishedRecords.id, recordId));

        return {
          hasPhysicalProjection: physicalRows.length > 0,
          barrierState: (barrierRows.length > 0 ? barrierRows[0]!.projectionState : "absent") as BarrierState,
          recordVersion: barrierRows.length > 0 ? barrierRows[0]!.recordVersion : null,
          executionVersion: barrierRows.length > 0 ? barrierRows[0]!.executionVersion : null,
        };
      });
    },

    async repairPublicProjection(
      target: ApprovedReconciliationTarget,
      options?: { dryRun?: boolean },
      exclusionContext?: PublicRepairExclusionContext
    ) {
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
      const db = getPublicWriteDb();
      return await withJurisprudencePublicWriteRole(
        db,
        async (tx: JurisprudenceTransaction) => {
          if (!options?.dryRun && exclusionContext) {
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext(${exclusionContext.runId}))`
            );
          }
          const result = await publicRepair.repairPublicProjection(tx, target, options, exclusionContext);
          return result;
        },
        { lockTimeoutMs: 10000, statementTimeoutMs: 15000, transactionTimeoutMs: 30000 }
      );
    },

    async executeTakeoverExclusion<T>(
      runId: string,
      action: (context: TakeoverExclusionContext) => Promise<T>,
      timeoutOptions?: JurisprudenceTransactionTimeoutOptions
    ): Promise<T> {
      const db = getPublicWriteDb();
      return await withJurisprudencePublicWriteRole(
        db,
        async (tx: JurisprudenceTransaction) => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}, hashtext(${runId}))`
          );
          const pidRows = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
          const publicBackendPid = Number(pidRows[0]?.pid);
          if (!publicBackendPid || publicBackendPid <= 0) {
            throw new Error("SECURITY_VIOLATION: Unable to determine public backend PID for advisory lock.");
          }
          const takeoverContext: TakeoverExclusionContext = {
            runId,
            publicBackendPid,
            acquiredAt: new Date().toISOString(),
            verifyPublicLockActive: async () => {
              const checkRows = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
              const currentPid = Number(checkRows[0]?.pid);
              if (currentPid !== publicBackendPid) {
                throw new Error("SECURITY_VIOLATION: Public transaction connection changed or lost.");
              }
              return currentPid;
            },
          };
          const result = await action(takeoverContext);
          // Ensure public connection is still healthy and holding the lock before returning
          await tx.execute(sql`SELECT 1`);
          return result;
        },
        timeoutOptions ?? { lockTimeoutMs: 10000, statementTimeoutMs: 15000, transactionTimeoutMs: 30000 }
      );
    },
  };
}

export function createDefaultInternalScope(
  getInternalWriteDb: () => PostgresJsDatabase<typeof schema>,
  getPublicWriteDb: () => PostgresJsDatabase<typeof schema>,
  governanceGuard: JurisprudenceReconciliationGovernanceGuard
): ReconciliationInternalScope {
  return {
    async hasActiveRun() {
      const db = getInternalWriteDb();
      return await withJurisprudenceInternalWriteRole(db, async (tx: JurisprudenceTransaction) => {
        const activeRuns = await tx
          .select({
            runId: jurisprudenceReconciliationRuns.runId,
            ownerToken: jurisprudenceReconciliationRuns.ownerToken,
            leaseExpiresAt: jurisprudenceReconciliationRuns.leaseExpiresAt,
          })
          .from(jurisprudenceReconciliationRuns)
          .where(
            or(
              eq(jurisprudenceReconciliationRuns.status, "in_progress"),
              eq(jurisprudenceReconciliationRuns.status, "resumption_required")
            )
          )
          .limit(1);

        if (activeRuns.length > 0) {
          const run = activeRuns[0]!;
          return {
            hasActive: true,
            activeRunId: run.runId,
            ownerToken: run.ownerToken,
            leaseExpiresAt: run.leaseExpiresAt,
          };
        }
        return { hasActive: false };
      });
    },

    async initializeRunWithTargets(
      runId: string,
      targets: readonly ApprovedReconciliationTarget[],
      executedByReference: string,
      leaseOptions?: {
        ownerToken?: string;
        fencingToken?: number;
        leaseDurationMs?: number;
      }
    ) {
      const db = getInternalWriteDb();
      await withJurisprudenceInternalWriteRole(db, async (tx: JurisprudenceTransaction) => {
        const durationSeconds = Math.floor((leaseOptions?.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS) / 1000);
        const modifiableTargets = getModifiableTargets(targets);

        await tx
          .insert(jurisprudenceReconciliationRuns)
          .values({
            runId,
            status: "in_progress",
            totalTargets: modifiableTargets.length,
            processedTargets: 0,
            executedByReference,
            ownerToken: leaseOptions?.ownerToken ?? null,
            fencingToken: leaseOptions?.fencingToken ?? 1,
            leaseExpiresAt: sql`NOW() + (${durationSeconds} || ' seconds')::interval`,
          });

        for (const target of modifiableTargets) {
          const itemId = `item-${runId}-${target.recordId}`;
          const expectedSnapshot = {
            recordId: target.recordId,
            hasPhysicalProjection: target.expectedPhysicalProjection,
            barrierState: target.expectedInitialBarrierState,
            barrierRecordVersion: target.expectedRecordVersion,
            barrierExecutionVersion: target.expectedExecutionVersion,
            internalRecordExists: target.expectedInternalStatus !== "absent",
            internalPublicationStatus: target.expectedInternalStatus,
            hasActiveAuthorization: false,
            hasActiveExecution: false,
            hasActiveEditorialCase: false,
            hasActiveDossier: false,
            hasActiveSourceBinding: false,
          };

          const group = target.group === "PILOT" || target.group === "E" ? "A" : target.group;

          await tx
            .insert(jurisprudenceReconciliationItems)
            .values({
              itemId,
              runId,
              recordId: target.recordId,
              reconciliationGroup: group,
              status: "pending",
              expectedSnapshot,
              observedSnapshotBefore: null,
              snapshotBefore: null,
              updatedAt: sql`NOW()`,
            });
        }
      });
    },

    async claimRunForResume(
      runId: string,
      executedByReference: string,
      ownerToken?: string,
      leaseDurationMs?: number,
      exclusionContext?: TakeoverExclusionContext
    ) {
      if (
        !exclusionContext ||
        exclusionContext.runId !== runId ||
        typeof exclusionContext.publicBackendPid !== "number" ||
        exclusionContext.publicBackendPid <= 0
      ) {
        throw new Error(
          "SECURITY_VIOLATION: claimRunForResume cannot be invoked without verified TakeoverExclusionContext (publicBackendPid). Direct unexcluded ownership takeover is prohibited."
        );
      }

      if (typeof exclusionContext.verifyPublicLockActive === "function") {
        await exclusionContext.verifyPublicLockActive();
      }
      const db = getInternalWriteDb();
      return await withJurisprudenceInternalWriteRole(
        db,
        async (tx: JurisprudenceTransaction) => {
          // Physical PostgreSQL verification: ensure the advisory lock is held by the specific public backend PID:
          const lockRows = await tx.execute(
            sql`SELECT pid FROM pg_locks
                WHERE locktype = 'advisory'
                  AND classid = ${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}
                  AND objid = hashtext(${runId})
                  AND pid = ${exclusionContext.publicBackendPid}
                  AND granted = true`
          );

          if (lockRows.length === 0) {
            throw new Error(
              `SECURITY_VIOLATION: Verified physical advisory lock is not held by active public connection (PID ${exclusionContext.publicBackendPid}) for run '${runId}'. Direct unexcluded takeover is rejected.`
            );
          }

        const runs = await tx
          .select({
            runId: jurisprudenceReconciliationRuns.runId,
            status: jurisprudenceReconciliationRuns.status,
            totalTargets: jurisprudenceReconciliationRuns.totalTargets,
            processedTargets: jurisprudenceReconciliationRuns.processedTargets,
            ownerToken: jurisprudenceReconciliationRuns.ownerToken,
            fencingToken: jurisprudenceReconciliationRuns.fencingToken,
            leaseExpiresAt: jurisprudenceReconciliationRuns.leaseExpiresAt,
            isLeaseActive: sql<boolean>`CASE WHEN ${jurisprudenceReconciliationRuns.leaseExpiresAt} IS NOT NULL AND ${jurisprudenceReconciliationRuns.leaseExpiresAt} > NOW() THEN true ELSE false END`,
          })
          .from(jurisprudenceReconciliationRuns)
          .where(eq(jurisprudenceReconciliationRuns.runId, runId))
          .for("update");

        if (runs.length === 0) {
          throw new ReconciliationRunNotFoundError(runId);
        }

        const run = runs[0]!;
        if (run.status !== "in_progress" && run.status !== "resumption_required") {
          throw new ReconciliationRunTerminalStateError(runId, run.status);
        }

        if (run.status === "in_progress" && run.isLeaseActive && run.ownerToken && ownerToken && run.ownerToken !== ownerToken) {
          throw new ConcurrentReconciliationConflictError(
            `Run '${runId}' is currently actively leased by owner '${run.ownerToken}' until ${run.leaseExpiresAt?.toISOString()}.`
          );
        }

        const items = await tx
          .select({
            itemId: jurisprudenceReconciliationItems.itemId,
            recordId: jurisprudenceReconciliationItems.recordId,
            group: jurisprudenceReconciliationItems.reconciliationGroup,
            status: jurisprudenceReconciliationItems.status,
          })
          .from(jurisprudenceReconciliationItems)
          .where(eq(jurisprudenceReconciliationItems.runId, runId));

        if (items.length === 0 || items.length !== run.totalTargets) {
          throw new ReconciliationCorruptRunError(
            runId,
            `Run target items inventory is missing or does not match totalTargets: expected ${run.totalTargets}, found ${items.length}.`
          );
        }

        // Re-verify public advisory lock is still held immediately before committing takeover
        const lockCheckRows = await tx.execute(
          sql`SELECT pid FROM pg_locks
              WHERE locktype = 'advisory'
                AND classid = ${JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID}
                AND objid = hashtext(${runId})
                AND pid = ${exclusionContext.publicBackendPid}
                AND granted = true`
        );
        if (lockCheckRows.length === 0) {
          throw new Error(
            `SECURITY_VIOLATION: Public advisory lock was lost by connection (PID ${exclusionContext.publicBackendPid}) before takeover row lock completion. Takeover aborted.`
          );
        }

        if (typeof exclusionContext.verifyPublicLockActive === "function") {
          await exclusionContext.verifyPublicLockActive();
        }

        const newFencingToken = (run.fencingToken ?? 0) + 1;
        const durationSeconds = Math.floor((leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS) / 1000);

        await tx
          .update(jurisprudenceReconciliationRuns)
          .set({
            status: "in_progress",
            executedByReference,
            ownerToken: ownerToken ?? null,
            fencingToken: newFencingToken,
            leaseExpiresAt: sql`NOW() + (${durationSeconds} || ' seconds')::interval`,
          })
          .where(eq(jurisprudenceReconciliationRuns.runId, runId));

        const processedCount = items.filter((i) => i.status === "verified_clean").length;

        return {
          runId: run.runId,
          status: run.status as ReconciliationRunStatus,
          ownerToken: ownerToken ?? null,
          fencingToken: newFencingToken,
          totalTargets: run.totalTargets,
          processedTargets: processedCount,
        };
      },
      { lockTimeoutMs: 10000, statementTimeoutMs: 15000, transactionTimeoutMs: 30000 }
      );
    },

    async assertLeaseOwnership(runId: string, ownerToken: string, fencingToken: number): Promise<void> {
      const db = getInternalWriteDb();
      await withJurisprudenceInternalWriteRole(
        db,
        async (tx: JurisprudenceTransaction) => {
          const runs = await tx
            .select({
              ownerToken: jurisprudenceReconciliationRuns.ownerToken,
              fencingToken: jurisprudenceReconciliationRuns.fencingToken,
              status: jurisprudenceReconciliationRuns.status,
              isValid: sql<boolean>`CASE WHEN ${jurisprudenceReconciliationRuns.status} = 'in_progress' AND ${jurisprudenceReconciliationRuns.ownerToken} = ${ownerToken} AND ${jurisprudenceReconciliationRuns.fencingToken} = ${fencingToken} AND (${jurisprudenceReconciliationRuns.leaseExpiresAt} IS NULL OR ${jurisprudenceReconciliationRuns.leaseExpiresAt} > NOW()) THEN true ELSE false END`,
              isExpired: sql<boolean>`CASE WHEN ${jurisprudenceReconciliationRuns.leaseExpiresAt} IS NOT NULL AND ${jurisprudenceReconciliationRuns.leaseExpiresAt} <= NOW() THEN true ELSE false END`,
            })
            .from(jurisprudenceReconciliationRuns)
            .where(eq(jurisprudenceReconciliationRuns.runId, runId))
            .for("update");

          if (runs.length === 0) {
            throw new ReconciliationRunNotFoundError(runId);
          }

          const run = runs[0]!;
          if (!run.isValid) {
            throw new ReconciliationLeaseExpiredError(
              runId,
              `Lease for run '${runId}' has expired or was superseded (expected token=${fencingToken}, stored=${run.fencingToken}, expired=${Boolean(run.isExpired)}).`
            );
          }

          // Defensive lease extension during active post-lock execution
          const durationSeconds = Math.floor(DEFAULT_LEASE_DURATION_MS / 1000);
          await tx
            .update(jurisprudenceReconciliationRuns)
            .set({
              leaseExpiresAt: sql`NOW() + (${durationSeconds} || ' seconds')::interval`,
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
        { lockTimeoutMs: 5000, statementTimeoutMs: 10000 }
      );
    },

    async renewLease(runId: string, ownerToken: string, fencingToken: number, leaseDurationMs?: number) {
      const db = getInternalWriteDb();
      await withJurisprudenceInternalWriteRole(db, async (tx: JurisprudenceTransaction) => {
        const durationSeconds = Math.floor((leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS) / 1000);

        const updated = await tx
          .update(jurisprudenceReconciliationRuns)
          .set({
            leaseExpiresAt: sql`NOW() + (${durationSeconds} || ' seconds')::interval`,
          })
          .where(
            and(
              eq(jurisprudenceReconciliationRuns.runId, runId),
              eq(jurisprudenceReconciliationRuns.ownerToken, ownerToken),
              eq(jurisprudenceReconciliationRuns.fencingToken, fencingToken),
              eq(jurisprudenceReconciliationRuns.status, "in_progress"),
              sql`(${jurisprudenceReconciliationRuns.leaseExpiresAt} IS NULL OR ${jurisprudenceReconciliationRuns.leaseExpiresAt} > NOW())`
            )
          )
          .returning({ runId: jurisprudenceReconciliationRuns.runId });

        if (updated.length === 0) {
          throw new ReconciliationLeaseExpiredError(
            runId,
            `Cannot renew lease for run '${runId}': 0 rows affected. Executor is displaced or lease expired.`
          );
        }
      });
    },

    async finalizeRun(
      runId: string,
      status: "completed" | "aborted" | "failed" | "resumption_required",
      completedAt: string | null,
      processedTargets: number,
      ownerToken?: string,
      fencingToken?: number
    ) {
      const db = getInternalWriteDb();
      await withJurisprudenceInternalWriteRole(db, async (tx: JurisprudenceTransaction) => {
        const itemCounts = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(jurisprudenceReconciliationItems)
          .where(
            and(
              eq(jurisprudenceReconciliationItems.runId, runId),
              eq(jurisprudenceReconciliationItems.status, "verified_clean")
            )
          );

        const cumulativeClean = itemCounts[0]?.count ?? processedTargets;

        const whereConditions = [
          eq(jurisprudenceReconciliationRuns.runId, runId),
          eq(jurisprudenceReconciliationRuns.status, "in_progress"),
        ];

        if (ownerToken) {
          whereConditions.push(eq(jurisprudenceReconciliationRuns.ownerToken, ownerToken));
        }
        if (fencingToken !== undefined) {
          whereConditions.push(eq(jurisprudenceReconciliationRuns.fencingToken, fencingToken));
        }

        const finalizeRes = await tx
          .update(jurisprudenceReconciliationRuns)
          .set({
            status,
            completedAt: status === "resumption_required" ? null : (completedAt ? sql`${completedAt}::timestamptz` : null),
            processedTargets: cumulativeClean,
            ownerToken: null,
            leaseExpiresAt: status === "resumption_required" ? sql`NOW()` : null,
          })
          .where(and(...whereConditions))
          .returning({ runId: jurisprudenceReconciliationRuns.runId });

        if (finalizeRes.length === 0) {
          throw new ReconciliationLeaseExpiredError(
            runId,
            `Cannot finalize run '${runId}': 0 rows affected. Executor is displaced or lease expired.`
          );
        }
      });
    },

    async fetchPendingItems(runId: string) {
      const db = getInternalWriteDb();
      return await withJurisprudenceInternalWriteRole(db, async (tx: JurisprudenceTransaction) => {
        return await tx
          .select({
            itemId: jurisprudenceReconciliationItems.itemId,
            recordId: jurisprudenceReconciliationItems.recordId,
            group: jurisprudenceReconciliationItems.reconciliationGroup,
            status: jurisprudenceReconciliationItems.status,
            observedSnapshotBefore: jurisprudenceReconciliationItems.observedSnapshotBefore,
            expectedSnapshot: jurisprudenceReconciliationItems.expectedSnapshot,
          })
          .from(jurisprudenceReconciliationItems)
          .where(
            and(
              eq(jurisprudenceReconciliationItems.runId, runId),
              not(eq(jurisprudenceReconciliationItems.status, "verified_clean"))
            )
          );
      });
    },

    async fetchAllItems(runId: string) {
      const db = getInternalWriteDb();
      return await withJurisprudenceInternalWriteRole(db, async (tx: JurisprudenceTransaction) => {
        const rows = await tx
          .select({
            itemId: jurisprudenceReconciliationItems.itemId,
            recordId: jurisprudenceReconciliationItems.recordId,
            group: jurisprudenceReconciliationItems.reconciliationGroup,
            status: jurisprudenceReconciliationItems.status,
            snapshotBefore: jurisprudenceReconciliationItems.snapshotBefore,
            observedSnapshotBefore: jurisprudenceReconciliationItems.observedSnapshotBefore,
            expectedSnapshot: jurisprudenceReconciliationItems.expectedSnapshot,
            evidenceAfter: jurisprudenceReconciliationItems.evidenceAfter,
            errorMessage: jurisprudenceReconciliationItems.errorMessage,
            updatedAt: jurisprudenceReconciliationItems.updatedAt,
          })
          .from(jurisprudenceReconciliationItems)
          .where(eq(jurisprudenceReconciliationItems.runId, runId));

        return rows.map((r) => ({
          itemId: r.itemId,
          recordId: r.recordId,
          group: r.group,
          status: r.status,
          snapshotBefore: (r.snapshotBefore as PreconditionsSnapshot | null) ?? null,
          observedSnapshotBefore: r.observedSnapshotBefore,
          expectedSnapshot: r.expectedSnapshot,
          evidenceAfter: (r.evidenceAfter as PhysicalVerificationEvidence | null) ?? null,
          errorMessage: r.errorMessage,
          updatedAt: r.updatedAt,
        }));
      });
    },

    async recordItemAudit(
      runId: string,
      target: ApprovedReconciliationTarget,
      status: ReconciliationItemStatus,
      snapshotBefore: PreconditionsSnapshot,
      errorMessage?: string,
      evidenceAfter?: PhysicalVerificationEvidence,
      auditMetadata?: {
        expectedSnapshot?: unknown;
        observedSnapshotBefore?: unknown;
        ownerToken?: string;
        fencingToken?: number;
      }
    ) {
      const itemId = `item-${runId}-${target.recordId}`;
      const db = getInternalWriteDb();
      await withJurisprudenceInternalWriteRole(db, async (tx: JurisprudenceTransaction) => {
        if (auditMetadata?.ownerToken && auditMetadata?.fencingToken !== undefined) {
          const durationSeconds = Math.floor(DEFAULT_LEASE_DURATION_MS / 1000);
          const renewRes = await tx
            .update(jurisprudenceReconciliationRuns)
            .set({
              leaseExpiresAt: sql`NOW() + (${durationSeconds} || ' seconds')::interval`,
            })
            .where(
              and(
                eq(jurisprudenceReconciliationRuns.runId, runId),
                eq(jurisprudenceReconciliationRuns.ownerToken, auditMetadata.ownerToken),
                eq(jurisprudenceReconciliationRuns.fencingToken, auditMetadata.fencingToken),
                eq(jurisprudenceReconciliationRuns.status, "in_progress"),
                sql`(${jurisprudenceReconciliationRuns.leaseExpiresAt} IS NULL OR ${jurisprudenceReconciliationRuns.leaseExpiresAt} > NOW())`
              )
            )
            .returning({ runId: jurisprudenceReconciliationRuns.runId });

          if (renewRes.length === 0) {
            throw new ReconciliationLeaseExpiredError(
              runId,
              `Cannot record item audit: lease ownership verification failed (0 rows affected). Stale executor.`
            );
          }
        }

        const expectedSnapshot = auditMetadata?.expectedSnapshot ?? {
          recordId: target.recordId,
          hasPhysicalProjection: target.expectedPhysicalProjection,
          barrierState: target.expectedInitialBarrierState,
          barrierRecordVersion: target.expectedRecordVersion,
          barrierExecutionVersion: target.expectedExecutionVersion,
          internalRecordExists: target.expectedInternalStatus !== "absent",
          internalPublicationStatus: target.expectedInternalStatus,
        };

        const observed = auditMetadata?.observedSnapshotBefore ?? snapshotBefore;

        await tx
          .insert(jurisprudenceReconciliationItems)
          .values({
            itemId,
            runId,
            recordId: target.recordId,
            reconciliationGroup: target.group === "PILOT" || target.group === "E" ? "A" : target.group,
            status,
            expectedSnapshot,
            observedSnapshotBefore: observed,
            snapshotBefore,
            evidenceAfter: evidenceAfter ?? null,
            errorMessage: errorMessage ?? null,
            updatedAt: sql`NOW()`,
          })
          .onConflictDoUpdate({
            target: [jurisprudenceReconciliationItems.runId, jurisprudenceReconciliationItems.recordId],
            set: {
              status,
              // INMUTABLE: preserve original observed_snapshot_before once recorded; do not overwrite!
              observedSnapshotBefore: observed
                ? sql`COALESCE(${jurisprudenceReconciliationItems.observedSnapshotBefore}, ${JSON.stringify(observed)}::jsonb)`
                : jurisprudenceReconciliationItems.observedSnapshotBefore,
              snapshotBefore: snapshotBefore
                ? sql`COALESCE(${jurisprudenceReconciliationItems.snapshotBefore}, ${JSON.stringify(snapshotBefore)}::jsonb)`
                : jurisprudenceReconciliationItems.snapshotBefore,
              evidenceAfter: evidenceAfter
                ? sql`${JSON.stringify(evidenceAfter)}::jsonb`
                : jurisprudenceReconciliationItems.evidenceAfter,
              errorMessage: errorMessage ?? null,
              updatedAt: sql`NOW()`,
            },
          });
      });
    },

    async evaluateGovernance(target: ApprovedReconciliationTarget, currentPublicState, options) {
      const db = getInternalWriteDb();
      return await withJurisprudenceInternalWriteRole(db, async (tx: JurisprudenceTransaction) => {
        return await governanceGuard.evaluatePreconditions(tx, target, currentPublicState, options);
      });
    },

    async synchronizeInternalRecord(target: ApprovedReconciliationTarget): Promise<InternalSyncResult> {
      if (target.group === "A") {
        return {
          recordId: target.recordId,
          status: "NOOP_NO_INTERNAL_RECORD",
          previousStatus: null,
          currentStatus: null,
        };
      }

      if (target.group === "B") {
        return {
          recordId: target.recordId,
          status: "ALREADY_WITHDRAWN",
          previousStatus: "withdrawn",
          currentStatus: "withdrawn",
        };
      }

      if (target.group === "D2") {
        return {
          recordId: target.recordId,
          status: "PRESERVED_PRIVATE",
          previousStatus: "private",
          currentStatus: "private",
        };
      }

      const db = getInternalWriteDb();
      return await withJurisprudenceInternalWriteRole(db, async (tx: JurisprudenceTransaction) => {
        const existing = await tx
          .select({ publicationStatus: jurisprudenceRecords.publicationStatus })
          .from(jurisprudenceRecords)
          .where(eq(jurisprudenceRecords.id, target.recordId));

        const prev = existing[0]?.publicationStatus ?? null;

        await tx
          .update(jurisprudenceRecords)
          .set({
            publicationStatus: "withdrawn",
            updatedAt: sql`NOW()`,
          })
          .where(eq(jurisprudenceRecords.id, target.recordId));

        return {
          recordId: target.recordId,
          status: "SYNCHRONIZED_WITHDRAWN",
          previousStatus: prev,
          currentStatus: "withdrawn",
        };
      });
    },

    async verifyPhysicalState(recordId: string): Promise<PhysicalVerificationEvidence> {
      const publicWriteDb = getPublicWriteDb();
      const publicState = await withJurisprudencePublicWriteRole(publicWriteDb, async (tx: JurisprudenceTransaction) => {
        const projectionRows = await tx
          .select({ id: jurisprudencePublishedRecords.id })
          .from(jurisprudencePublishedRecords)
          .where(eq(jurisprudencePublishedRecords.id, recordId));

        const barrierRows = await tx
          .select({
            projectionState: jurisprudencePublicProjectionBarriers.projectionState,
            recordVersion: jurisprudencePublicProjectionBarriers.recordVersion,
            executionVersion: jurisprudencePublicProjectionBarriers.executionVersion,
          })
          .from(jurisprudencePublicProjectionBarriers)
          .where(eq(jurisprudencePublicProjectionBarriers.recordId, recordId));

        return {
          physicalProjectionCount: projectionRows.length,
          barrierState: (barrierRows.length > 0 ? barrierRows[0]!.projectionState : "absent") as BarrierState,
          recordVersion: barrierRows.length > 0 ? barrierRows[0]!.recordVersion : null,
          executionVersion: barrierRows.length > 0 ? barrierRows[0]!.executionVersion : null,
        };
      });

      const internalWriteDb = getInternalWriteDb();
      const internalStatus = await withJurisprudenceInternalWriteRole(internalWriteDb, async (tx: JurisprudenceTransaction) => {
        const rows = await tx
          .select({ publicationStatus: jurisprudenceRecords.publicationStatus })
          .from(jurisprudenceRecords)
          .where(eq(jurisprudenceRecords.id, recordId));
        return rows.length > 0 ? rows[0]!.publicationStatus : null;
      });

      return {
        physicalProjectionCount: publicState.physicalProjectionCount,
        barrierState: publicState.barrierState,
        barrierRecordVersion: publicState.recordVersion,
        barrierExecutionVersion: publicState.executionVersion,
        internalStatus,
        verifiedAt: new Date().toISOString(),
      };
    },
  };
}

export class JurisprudenceHistoricalReconciliationService {
  readonly #targets: readonly ApprovedReconciliationTarget[];
  readonly #isTestBypass: boolean;
  readonly #publicScope: ReconciliationPublicScope;
  readonly #internalScope: ReconciliationInternalScope;
  #ownerToken: string = "";
  #fencingToken: number = 1;

  constructor(deps?: JurisprudenceHistoricalReconciliationServiceDependencies) {
    const hasPublicScope = Boolean(deps?.publicScope);
    const hasInternalScope = Boolean(deps?.internalScope);
    if ((hasPublicScope && !hasInternalScope) || (!hasPublicScope && hasInternalScope)) {
      throw new Error(
        "SECURITY_VIOLATION: Reconciliation requires both publicScope and internalScope to be provided when using custom scopes."
      );
    }

    const hasPublicDb = Boolean(deps?.getPublicWriteDatabase);
    const hasInternalDb = Boolean(deps?.getInternalWriteDatabase);
    if ((hasPublicDb && !hasInternalDb) || (!hasPublicDb && hasInternalDb)) {
      throw new Error(
        "SECURITY_VIOLATION: Reconciliation requires both getPublicWriteDatabase and getInternalWriteDatabase to be provided when using custom database factories."
      );
    }

    const isAuthorizedTestMode =
      process.env.NODE_ENV !== "production" &&
      deps?.allowTestTargetsBypass === true &&
      deps?.isEphemeralTestEnvironment === true;

    const hasCustomPublicDb = deps?.getPublicWriteDatabase !== undefined;
    const hasCustomPublicReadDb = deps?.getPublicReadDatabase !== undefined;
    const hasCustomInternalDb = deps?.getInternalWriteDatabase !== undefined;
    const hasCustomScopes = deps?.publicScope !== undefined || deps?.internalScope !== undefined;
    const hasCustomPublicRepair = deps?.publicRepair !== undefined;
    const hasCustomGovernanceGuard = deps?.governanceGuard !== undefined;
    const hasCustomTargets = deps?.targets !== undefined;

    const hasAnyCustomDependency =
      hasCustomPublicDb ||
      hasCustomPublicReadDb ||
      hasCustomInternalDb ||
      hasCustomScopes ||
      hasCustomPublicRepair ||
      hasCustomGovernanceGuard ||
      hasCustomTargets;

    if (deps?.targets !== undefined) {
      if (
        deps.allowTestTargetsBypass !== true ||
        deps.isEphemeralTestEnvironment !== true ||
        process.env.NODE_ENV === "production"
      ) {
        throw new Error(
          "SECURITY_VIOLATION: Custom reconciliation targets are forbidden without explicit test bypass authorization and verified ephemeral test environment."
        );
      }

      if (!hasPublicScope && !hasInternalScope && !hasPublicDb && !hasInternalDb) {
        throw new Error(
          "SECURITY_VIOLATION: Custom reconciliation targets cannot be used with default runtime database connection factories."
        );
      }

      if (hasPublicDb || hasInternalDb) {
        if (
          !deps?.ephemeralConnectionProof ||
          !deps.ephemeralConnectionProof.isEphemeral ||
          !deps.ephemeralConnectionProof.loopbackVerified ||
          !isLoopbackAddress(deps.ephemeralConnectionProof.host)
        ) {
          throw new Error(
            "SECURITY_VIOLATION: Custom database connection factories require valid loopback-verified ephemeral connection proof."
          );
        }
      }

      this.#targets = deps.targets;
      this.#isTestBypass = true;
    } else {
      this.#targets = APPROVED_HISTORICAL_TARGETS;
      this.#isTestBypass = false;
    }

    if (hasAnyCustomDependency && !isAuthorizedTestMode) {
      throw new Error(
        "SECURITY_VIOLATION: Custom dependencies, targets, scopes, or connection factories are strictly forbidden outside authorized ephemeral test environments."
      );
    }

    const governanceGuard = deps?.governanceGuard ?? new JurisprudenceReconciliationGovernanceGuard();
    const getPublicWriteDb = deps?.getPublicWriteDatabase ?? getJurisprudencePublicWriteDatabase;
    const getInternalWriteDb = deps?.getInternalWriteDatabase ?? getJurisprudenceInternalWriteDatabase;

    this.#internalScope = deps?.internalScope ?? createDefaultInternalScope(getInternalWriteDb, getPublicWriteDb, governanceGuard);
    const publicRepair = deps?.publicRepair ?? new PostgresJurisprudencePublicAdministrativeRepair(getInternalWriteDb);
    this.#publicScope = deps?.publicScope ?? createDefaultPublicScope(getPublicWriteDb, publicRepair);

    if (typeof this.#publicScope.executeTakeoverExclusion !== "function") {
      throw new Error(
        "SECURITY_VIOLATION: Missing required physical takeover exclusion capability on ReconciliationPublicScope."
      );
    }

    if (
      typeof this.#internalScope.assertLeaseOwnership !== "function" ||
      typeof this.#internalScope.renewLease !== "function" ||
      typeof this.#internalScope.fetchAllItems !== "function"
    ) {
      throw new Error(
        "SECURITY_VIOLATION: Missing required lease ownership or inventory capabilities on ReconciliationInternalScope."
      );
    }
    Object.freeze(this);
  }

  async executeDryRun(options: HistoricalReconciliationOptions): Promise<ReconciliationRunReport> {
    return this.executeReconciliation({ ...options, dryRun: true });
  }

  async executeReconciliation(options: HistoricalReconciliationOptions): Promise<ReconciliationRunReport> {
    if (!options.dryRun && !this.#isTestBypass && HISTORICAL_RECONCILIATION_MANIFEST_STATUS === "BLOCKED_MANIFEST_EVIDENCE_MISSING") {
      throw new ManifestEvidenceMissingError();
    }

    const runId = options.runId ?? `rec-run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const startedAt = new Date().toISOString();
    const targets = this.#targets;
    const modifiableTargets = getModifiableTargets(targets);

    if (!options.dryRun) {
      this.#ownerToken = `owner-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      this.#fencingToken = 1;

      const activeCheck = await this.#internalScope.hasActiveRun();
      if (activeCheck.hasActive && activeCheck.activeRunId) {
        throw new ConcurrentReconciliationConflictError(activeCheck.activeRunId);
      }
      try {
        await this.#publicScope.executeTakeoverExclusion(runId, async () => {
          await this.#internalScope.initializeRunWithTargets(runId, targets, options.executedByReference, {
            ownerToken: this.#ownerToken,
            fencingToken: this.#fencingToken,
          });
        });
      } catch (err: unknown) {
        if (
          (typeof err === "object" && err !== null && "code" in err && err.code === "23505") ||
          (err instanceof Error && (err.message.includes("unique") || err.message.includes("23505")))
        ) {
          throw new ConcurrentReconciliationConflictError(runId);
        }
        throw err;
      }
    }

    const reports: ReconciliationItemReport[] = [];

    for (const target of targets) {
      if (!isTargetModifiable(target.group)) {
        reports.push({
          recordId: target.recordId,
          group: target.group,
          status: "verified_clean",
          snapshotBefore: {
            recordId: target.recordId,
            hasPhysicalProjection: target.expectedPhysicalProjection,
            barrierState: target.expectedInitialBarrierState,
            barrierRecordVersion: target.expectedRecordVersion,
            barrierExecutionVersion: target.expectedExecutionVersion,
            internalRecordExists: target.expectedInternalStatus !== "absent",
            internalPublicationStatus: target.expectedInternalStatus,
            hasActiveAuthorization: false,
            hasActiveExecution: false,
            hasActiveEditorialCase: false,
            hasActiveDossier: false,
            hasActiveSourceBinding: false,
            evaluatedAt: new Date().toISOString(),
          },
          executedAt: new Date().toISOString(),
        });
        continue;
      }

      assertNotProtectedPilot(target.recordId);
      assertTargetApproved(target, targets);

      const itemReport = await this.#processTarget(runId, target, options);
      reports.push(itemReport);
    }

    const verifiedCleanCount = reports.filter((r) => r.status === "verified_clean").length;
    const abortedCount = reports.filter((r) => r.status === "aborted_precondition_failed").length;
    const unknownCommitCount = reports.filter((r) => r.status === "public_commit_unknown").length;
    const recoverableErrorCount = reports.filter((r) => r.status === "recoverable_error").length;
    const needsHumanCount = reports.filter((r) => r.status === "needs_human_intervention").length;
    const errorCount = unknownCommitCount + recoverableErrorCount + needsHumanCount;

    const completedAt = new Date().toISOString();
    // No declarar completed si existen objetivos modificables sin verified_clean!
    const modifiableCleanCount = reports.filter(
      (r) => isTargetModifiable(r.group) && r.status === "verified_clean"
    ).length;

    const finalRunStatus: ReconciliationRunStatus =
      unknownCommitCount > 0 || recoverableErrorCount > 0
        ? "resumption_required"
        : needsHumanCount > 0
          ? "failed"
          : abortedCount > 0
            ? "aborted"
            : modifiableCleanCount === modifiableTargets.length
              ? "completed"
              : "resumption_required";

    if (!options.dryRun) {
      try {
        await this.#internalScope.finalizeRun(
          runId,
          finalRunStatus,
          finalRunStatus === "resumption_required" ? null : completedAt,
          reports.length,
          this.#ownerToken,
          this.#fencingToken
        );
      } catch (finalizeErr) {
        const fatalMsg = `FATAL_FINALIZE_FAILURE: Run '${runId}' could not be durably finalized: ${finalizeErr instanceof Error ? finalizeErr.message : String(finalizeErr)}`;
        console.error(fatalMsg);
        throw new ReconciliationRunFinalizationError(runId, fatalMsg, finalizeErr);
      }
    }

    return {
      runId,
      status: finalRunStatus,
      startedAt,
      completedAt,
      totalTargets: targets.length,
      processedTargets: reports.length,
      items: reports,
      summary: {
        verifiedCleanCount,
        abortedCount,
        errorCount,
      },
    };
  }

  async resumeRun(runId: string, options: HistoricalReconciliationOptions): Promise<ReconciliationRunReport> {
    if (!this.#isTestBypass && HISTORICAL_RECONCILIATION_MANIFEST_STATUS === "BLOCKED_MANIFEST_EVIDENCE_MISSING") {
      throw new ManifestEvidenceMissingError();
    }

    const startedAt = new Date().toISOString();

    let totalTargetsFromRun = 0;
    if (!options.dryRun) {
      this.#ownerToken = `owner-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const claimAction = async (takeoverCtx: TakeoverExclusionContext) => {
        return await this.#internalScope.claimRunForResume(
          runId,
          options.executedByReference,
          this.#ownerToken,
          DEFAULT_LEASE_DURATION_MS,
          takeoverCtx
        );
      };
      const claimResult = await this.#publicScope.executeTakeoverExclusion(runId, claimAction);
      this.#fencingToken = claimResult.fencingToken;
      totalTargetsFromRun = claimResult.totalTargets;
    }

    // Comprehensive inventory validation across ALL stored items against canonical modifiable targets
    const allStoredItems = await this.#internalScope.fetchAllItems(runId);
    const modifiableTargets = getModifiableTargets(this.#targets);

    if (totalTargetsFromRun > 0 && allStoredItems.length !== totalTargetsFromRun) {
      throw new ReconciliationCorruptRunError(
        runId,
        `Inventory cardinality mismatch: run specifies totalTargets=${totalTargetsFromRun}, but stored inventory contains ${allStoredItems.length} items.`
      );
    }

    if (allStoredItems.length !== modifiableTargets.length) {
      throw new ReconciliationCorruptRunError(
        runId,
        `Inventory cardinality mismatch: active manifest contains ${modifiableTargets.length} modifiable targets, but stored inventory contains ${allStoredItems.length} items.`
      );
    }

    if (allStoredItems.length === 0) {
      throw new ReconciliationCorruptRunError(runId, "Stored inventory is empty.");
    }

    const storedRecordIds = new Set(allStoredItems.map((i) => i.recordId));
    if (storedRecordIds.size !== allStoredItems.length) {
      throw new ReconciliationCorruptRunError(
        runId,
        `Stored inventory contains duplicate recordId entries (total=${allStoredItems.length}, unique=${storedRecordIds.size}).`
      );
    }

    for (const item of allStoredItems) {
      const target = modifiableTargets.find((t) => t.recordId === item.recordId);
      if (!target) {
        throw new ReconciliationTargetManifestMismatchError(
          runId,
          item.recordId,
          `Item '${item.recordId}' in run '${runId}' is not found in the active modifiable target manifest.`
        );
      }

      if (target.group !== item.group) {
        throw new ReconciliationCorruptRunError(
          runId,
          `Item '${item.recordId}' group mismatch: stored '${item.group}', active manifest has '${target.group}'.`
        );
      }

      if (
        !item.expectedSnapshot ||
        typeof item.expectedSnapshot !== "object" ||
        Object.keys(item.expectedSnapshot).length === 0
      ) {
        throw new ReconciliationCorruptRunError(
          runId,
          `Item '${item.recordId}' expectedSnapshot is empty or missing in stored inventory.`
        );
      }

      const snap = item.expectedSnapshot as {
        recordId?: unknown;
        barrierRecordVersion?: unknown;
        barrierExecutionVersion?: unknown;
      };

      if (snap.recordId !== undefined && snap.recordId !== target.recordId) {
        throw new ReconciliationCorruptRunError(
          runId,
          `Item '${item.recordId}' recordId inside expectedSnapshot mismatch: stored='${snap.recordId}', expected='${target.recordId}'.`
        );
      }

      if (typeof snap.barrierRecordVersion !== "number" || typeof snap.barrierExecutionVersion !== "number") {
        throw new ReconciliationCorruptRunError(
          runId,
          `Item '${item.recordId}' missing or non-numeric barrierRecordVersion/barrierExecutionVersion in stored expectedSnapshot.`
        );
      }

      if (
        snap.barrierRecordVersion !== target.expectedRecordVersion ||
        snap.barrierExecutionVersion !== target.expectedExecutionVersion
      ) {
        throw new ReconciliationCorruptRunError(
          runId,
          `Item '${item.recordId}' barrier version mismatch between stored inventory (${snap.barrierRecordVersion}/${snap.barrierExecutionVersion}) and manifest (${target.expectedRecordVersion}/${target.expectedExecutionVersion}).`
        );
      }

      // Contextual snapshot validation:
      // 1. pending can have O = NULL. If O is present, it must be valid JSONB, non-empty, and have sufficient identity matching item.recordId.
      // 2. Any advanced checkpoint (preconditions_verified, public_purged_confirmed, internal_synced_confirmed,
      //    public_commit_unknown, recoverable_error, verified_clean) requires valid durable observedSnapshotBefore with full identity.
      if (item.status === "pending") {
        const obsPending = item.observedSnapshotBefore ?? item.snapshotBefore;
        if (obsPending !== null && obsPending !== undefined) {
          try {
            validateObservedSnapshot(obsPending, item.recordId);
          } catch (valErr) {
            throw new ReconciliationCorruptRunError(
              runId,
              `Item '${item.recordId}' in pending status has invalid snapshot: ${valErr instanceof Error ? valErr.message : String(valErr)}`
            );
          }
        }
      } else {
        const obsAdvanced = item.observedSnapshotBefore ?? item.snapshotBefore;
        if (!obsAdvanced) {
          throw new ReconciliationCorruptRunError(
            runId,
            `Item '${item.recordId}' has advanced checkpoint '${item.status}' but lacks durable observedSnapshotBefore.`
          );
        }
        try {
          validateObservedSnapshot(obsAdvanced, item.recordId);
        } catch (valErr) {
          throw new ReconciliationCorruptRunError(
            runId,
            `Item '${item.recordId}' has advanced checkpoint '${item.status}' with invalid snapshot: ${valErr instanceof Error ? valErr.message : String(valErr)}`
          );
        }
      }

      if (item.status === "verified_clean") {
        if (!item.snapshotBefore && !item.observedSnapshotBefore) {
          throw new ReconciliationCorruptRunError(
            runId,
            `Item '${item.recordId}' has status 'verified_clean' but lacks stored snapshot audit.`
          );
        }
      }
    }

    for (const target of modifiableTargets) {
      if (!storedRecordIds.has(target.recordId)) {
        throw new ReconciliationCorruptRunError(
          runId,
          `Modifiable target '${target.recordId}' from active manifest is missing from stored inventory.`
        );
      }
    }

    const pendingItems = allStoredItems.filter((i) => i.status !== "verified_clean");

    const reports: ReconciliationItemReport[] = [];

    for (const item of pendingItems) {
      const target = modifiableTargets.find((t) => t.recordId === item.recordId)!;
      assertNotProtectedPilot(target.recordId);

      const resumedReport = await this.#processTarget(runId, target, {
        ...options,
        runId,
      }, {
        isRecovery: true,
        previousItemStatus: item.status,
        previousObservedSnapshot: item.observedSnapshotBefore ?? item.snapshotBefore,
      });
      reports.push(resumedReport);
    }

    // Cumulative reporting across all items of this run
    let allRunItems: readonly ReconciliationItemReport[] = reports;
    if (!options.dryRun) {
      const dbAllItems = await this.#internalScope.fetchAllItems(runId);
      allRunItems = dbAllItems.map((dbItem) => {
        const freshReport = reports.find((r) => r.recordId === dbItem.recordId);
        if (freshReport) {
          return freshReport;
        }
        const itemReport: ReconciliationItemReport = {
          recordId: dbItem.recordId,
          group: dbItem.group,
          status: dbItem.status,
          snapshotBefore: dbItem.snapshotBefore,
          executedAt: dbItem.updatedAt.toISOString(),
          ...(dbItem.evidenceAfter ? { evidenceAfter: dbItem.evidenceAfter } : {}),
          ...(dbItem.errorMessage ? { errorMessage: dbItem.errorMessage } : {}),
        };
        return itemReport;
      });
    }

    const verifiedCleanCount = allRunItems.filter((r) => r.status === "verified_clean").length;
    const abortedCount = allRunItems.filter((r) => r.status === "aborted_precondition_failed").length;
    const unknownCommitCount = allRunItems.filter((r) => r.status === "public_commit_unknown").length;
    const recoverableErrorCount = allRunItems.filter((r) => r.status === "recoverable_error").length;
    const needsHumanCount = allRunItems.filter((r) => r.status === "needs_human_intervention").length;
    const errorCount = unknownCommitCount + recoverableErrorCount + needsHumanCount;

    const completedAt = new Date().toISOString();
    // No declarar completed si existen objetivos modificables sin verified_clean!
    const modifiableCleanCount = allRunItems.filter(
      (r) => isTargetModifiable(r.group) && r.status === "verified_clean"
    ).length;

    const finalRunStatus: ReconciliationRunStatus =
      unknownCommitCount > 0 || recoverableErrorCount > 0
        ? "resumption_required"
        : needsHumanCount > 0
          ? "failed"
          : abortedCount > 0
            ? "aborted"
            : modifiableCleanCount === modifiableTargets.length
              ? "completed"
              : "resumption_required";

    if (!options.dryRun) {
      try {
        await this.#internalScope.finalizeRun(
          runId,
          finalRunStatus,
          finalRunStatus === "resumption_required" ? null : completedAt,
          verifiedCleanCount,
          this.#ownerToken,
          this.#fencingToken
        );
      } catch (finalizeErr) {
        const fatalMsg = `FATAL_FINALIZE_FAILURE: Run '${runId}' could not be durably finalized on resume: ${finalizeErr instanceof Error ? finalizeErr.message : String(finalizeErr)}`;
        console.error(fatalMsg);
        throw new ReconciliationRunFinalizationError(runId, fatalMsg, finalizeErr);
      }
    }

    return {
      runId,
      status: finalRunStatus,
      startedAt,
      completedAt,
      totalTargets: totalTargetsFromRun > 0 ? totalTargetsFromRun : modifiableTargets.length,
      processedTargets: verifiedCleanCount,
      items: allRunItems,
      summary: {
        verifiedCleanCount,
        abortedCount,
        errorCount,
      },
    };
  }

  async #processTarget(
    runId: string,
    target: ApprovedReconciliationTarget,
    options: HistoricalReconciliationOptions,
    recoveryContext?: {
      isRecovery?: boolean;
      previousItemStatus?: ReconciliationItemStatus | null;
      previousObservedSnapshot?: unknown;
    }
  ): Promise<ReconciliationItemReport> {
    const executedAt = new Date().toISOString();

    if (!options.dryRun) {
      if (typeof this.#internalScope.assertLeaseOwnership !== "function") {
        throw new Error("MANDATORY_CAPABILITY_MISSING: assertLeaseOwnership is required on internalScope before mutation.");
      }
      await this.#internalScope.assertLeaseOwnership(runId, this.#ownerToken, this.#fencingToken);
    }

    const currentPublicState = await this.#publicScope.getPublicState(target.recordId);

    let snapshotBefore: PreconditionsSnapshot;
    try {
      const evalOpts: { isRecovery?: boolean; previousItemStatus?: ReconciliationItemStatus | null } = {};
      if (recoveryContext?.isRecovery !== undefined) {
        evalOpts.isRecovery = recoveryContext.isRecovery;
      }
      if (recoveryContext?.previousItemStatus !== undefined) {
        evalOpts.previousItemStatus = recoveryContext.previousItemStatus;
      }

      snapshotBefore = await this.#internalScope.evaluateGovernance(
        target,
        currentPublicState,
        Object.keys(evalOpts).length > 0 ? evalOpts : undefined
      );
    } catch (error) {
      const abortReason = error instanceof GovernanceGuardSecurityAbortError ? error.message : String(error);
      const abortedSnapshot: PreconditionsSnapshot = {
        recordId: target.recordId,
        hasPhysicalProjection: currentPublicState.hasPhysicalProjection,
        barrierState: currentPublicState.barrierState,
        barrierRecordVersion: currentPublicState.recordVersion,
        barrierExecutionVersion: currentPublicState.executionVersion,
        internalRecordExists: false,
        internalPublicationStatus: null,
        hasActiveAuthorization: true,
        hasActiveExecution: true,
        hasActiveEditorialCase: true,
        hasActiveDossier: true,
        hasActiveSourceBinding: true,
        evaluatedAt: executedAt,
      };

      if (!options.dryRun) {
        try {
          await this.#internalScope.recordItemAudit(
            runId,
            target,
            "aborted_precondition_failed",
            abortedSnapshot,
            abortReason,
            undefined,
            {
              expectedSnapshot: {
                recordId: target.recordId,
                hasPhysicalProjection: target.expectedPhysicalProjection,
                barrierState: target.expectedInitialBarrierState,
                barrierRecordVersion: target.expectedRecordVersion,
                barrierExecutionVersion: target.expectedExecutionVersion,
                internalRecordExists: target.expectedInternalStatus !== "absent",
                internalPublicationStatus: target.expectedInternalStatus,
              },
              observedSnapshotBefore: abortedSnapshot,
              ownerToken: this.#ownerToken,
              fencingToken: this.#fencingToken,
            }
          );
        } catch (auditErr) {
          console.error("Secondary audit failed during precondition abort:", auditErr);
        }
      }

      return {
        recordId: target.recordId,
        group: target.group,
        status: "aborted_precondition_failed",
        snapshotBefore: abortedSnapshot,
        errorMessage: abortReason,
        executedAt,
      };
    }

    if (options.dryRun) {
      return {
        recordId: target.recordId,
        group: target.group,
        status: "preconditions_verified",
        snapshotBefore,
        executedAt,
      };
    }

    const expectedSnapshot = {
      recordId: target.recordId,
      hasPhysicalProjection: target.expectedPhysicalProjection,
      barrierState: target.expectedInitialBarrierState,
      barrierRecordVersion: target.expectedRecordVersion,
      barrierExecutionVersion: target.expectedExecutionVersion,
      internalRecordExists: target.expectedInternalStatus !== "absent",
      internalPublicationStatus: target.expectedInternalStatus,
    };

    // INMUTABILIDAD DEL PRIMER SNAPSHOT OBSERVADO:
    // Si ya existía un snapshot observado previo (de un intento anterior), se conserva el original
    // y se valida contra discrepancias inesperadas. No reemplazar con nueva observación O2.
    let snapshotToPersist = snapshotBefore;
    if (recoveryContext?.previousObservedSnapshot) {
      const prev = validateObservedSnapshot(recoveryContext.previousObservedSnapshot, target.recordId);
      snapshotToPersist = prev;
    }

    try {
      await this.#internalScope.recordItemAudit(
        runId,
        target,
        "preconditions_verified",
        snapshotToPersist,
        undefined,
        undefined,
        {
          expectedSnapshot,
          observedSnapshotBefore: snapshotToPersist,
          ownerToken: this.#ownerToken,
          fencingToken: this.#fencingToken,
        }
      );
    } catch (auditErr) {
      const fatalMsg = `FATAL_AUDIT_FAILURE: Precondition audit recording failed for record '${target.recordId}'. Physical deletion aborted: ${auditErr instanceof Error ? auditErr.message : String(auditErr)}`;
      console.error(fatalMsg);
      throw new ReconciliationAuditPersistenceError(target.recordId, fatalMsg, auditErr);
    }

    // Step 1: Physical Public Repair
    let isAlreadyPurged = false;
    let publicRepairResult: PublicRepairResult = {
      recordId: target.recordId,
      status: "IDEMPOTENT_ALREADY_CLEAN",
      deletedRowsCount: 0,
      barrierUpdated: false,
      barrierRecordVersion: target.expectedRecordVersion,
      barrierExecutionVersion: target.expectedExecutionVersion,
    };

    if (recoveryContext?.isRecovery) {
      if (
        recoveryContext.previousItemStatus === "public_purged_confirmed" ||
        recoveryContext.previousItemStatus === "internal_synced_confirmed"
      ) {
        const physicalState = await this.#publicScope.getPublicState(target.recordId);
        if (
          physicalState.recordVersion !== target.expectedRecordVersion ||
          physicalState.executionVersion !== target.expectedExecutionVersion
        ) {
          const errorMsg = `Physical barrier version mismatch during recovery from '${recoveryContext.previousItemStatus}': expected record_version=${target.expectedRecordVersion}, execution_version=${target.expectedExecutionVersion}, found record_version=${physicalState.recordVersion}, execution_version=${physicalState.executionVersion}. Human intervention required.`;
          try {
            await this.#internalScope.recordItemAudit(
              runId,
              target,
              "needs_human_intervention",
              snapshotToPersist,
              errorMsg,
              undefined,
              {
                expectedSnapshot,
                observedSnapshotBefore: snapshotToPersist,
                ownerToken: this.#ownerToken,
                fencingToken: this.#fencingToken,
              }
            );
          } catch (auditErr) {
            console.error("Secondary audit failed:", auditErr);
          }
          return {
            recordId: target.recordId,
            group: target.group,
            status: "needs_human_intervention",
            snapshotBefore: snapshotToPersist,
            errorMessage: errorMsg,
            executedAt,
          };
        }
        isAlreadyPurged = true;
      } else if (
        recoveryContext.previousItemStatus === "public_commit_unknown" ||
        recoveryContext.previousItemStatus === "recoverable_error"
      ) {
        const physicalState = await this.#publicScope.getPublicState(target.recordId);
        if (physicalState.barrierState === "withdrawn" && !physicalState.hasPhysicalProjection) {
          if (
            physicalState.recordVersion !== target.expectedRecordVersion ||
            physicalState.executionVersion !== target.expectedExecutionVersion
          ) {
            const errorMsg = `Physical barrier version mismatch during recovery from '${recoveryContext.previousItemStatus}': expected record_version=${target.expectedRecordVersion}, execution_version=${target.expectedExecutionVersion}, found record_version=${physicalState.recordVersion}, execution_version=${physicalState.executionVersion}. Human intervention required.`;
            try {
              await this.#internalScope.recordItemAudit(
                runId,
                target,
                "needs_human_intervention",
                snapshotToPersist,
                errorMsg,
                undefined,
                {
                  expectedSnapshot,
                  observedSnapshotBefore: snapshotToPersist,
                  ownerToken: this.#ownerToken,
                  fencingToken: this.#fencingToken,
                }
              );
            } catch (auditErr) {
              console.error("Secondary audit failed:", auditErr);
            }
            return {
              recordId: target.recordId,
              group: target.group,
              status: "needs_human_intervention",
              snapshotBefore: snapshotToPersist,
              errorMessage: errorMsg,
              executedAt,
            };
          }
          isAlreadyPurged = true;
          publicRepairResult = {
            recordId: target.recordId,
            status: "IDEMPOTENT_ALREADY_CLEAN",
            deletedRowsCount: 0,
            barrierUpdated: false,
            barrierRecordVersion: physicalState.recordVersion ?? target.expectedRecordVersion,
            barrierExecutionVersion: physicalState.executionVersion ?? target.expectedExecutionVersion,
          };
        } else if (physicalState.barrierState === "published" && physicalState.hasPhysicalProjection) {
          isAlreadyPurged = false;
        } else {
          const errorMsg = `Ambiguous physical state during recovery from '${recoveryContext.previousItemStatus}': barrier=${physicalState.barrierState}, projection=${physicalState.hasPhysicalProjection}. Human intervention required.`;
          try {
            await this.#internalScope.recordItemAudit(
              runId,
              target,
              "needs_human_intervention",
              snapshotToPersist,
              errorMsg,
              undefined,
              {
                expectedSnapshot,
                observedSnapshotBefore: snapshotToPersist,
                ownerToken: this.#ownerToken,
                fencingToken: this.#fencingToken,
              }
            );
          } catch (auditErr) {
            console.error("Secondary audit failed:", auditErr);
          }
          return {
            recordId: target.recordId,
            group: target.group,
            status: "needs_human_intervention",
            snapshotBefore: snapshotToPersist,
            errorMessage: errorMsg,
            executedAt,
          };
        }
      }
    }

    if (!isAlreadyPurged) {
      try {
        publicRepairResult = await this.#publicScope.repairPublicProjection(target, options, {
          runId,
          expectedOwnerToken: this.#ownerToken,
          expectedFencingToken: this.#fencingToken,
        });
      } catch (error) {
        if (error instanceof ReconciliationLeaseExpiredError) {
          throw error;
        }
        const errStr = (error instanceof Error ? error.message : String(error)).toLowerCase();
        const isUnknownCommit =
          error instanceof ReconciliationUncertainCommitError ||
          errStr.includes("57014") ||
          errStr.includes("55p03") ||
          errStr.includes("timeout") ||
          errStr.includes("connection closed") ||
          errStr.includes("connection reset") ||
          errStr.includes("econnreset") ||
          errStr.includes("unsafe_transaction") ||
          errStr.includes("commit") ||
          errStr.includes("terminat");

        const failedStatus: ReconciliationItemStatus = isUnknownCommit
          ? "public_commit_unknown"
          : "recoverable_error";

        const errorMsg = `Physical public repair failed (${failedStatus}): ${error instanceof Error ? error.message : String(error)}`;
        try {
          await this.#internalScope.recordItemAudit(
            runId,
            target,
            failedStatus,
            snapshotToPersist,
            errorMsg,
            undefined,
            {
              expectedSnapshot,
              observedSnapshotBefore: snapshotToPersist,
              ownerToken: this.#ownerToken,
              fencingToken: this.#fencingToken,
            }
          );
        } catch (auditErr) {
          console.error("Secondary audit recording failed after public repair error:", auditErr);
        }
        return {
          recordId: target.recordId,
          group: target.group,
          status: failedStatus,
          snapshotBefore: snapshotToPersist,
          errorMessage: errorMsg,
          executedAt,
        };
      }
    }

    try {
      await this.#internalScope.recordItemAudit(
        runId,
        target,
        "public_purged_confirmed",
        snapshotToPersist,
        undefined,
        undefined,
        {
          expectedSnapshot,
          observedSnapshotBefore: snapshotToPersist,
          ownerToken: this.#ownerToken,
          fencingToken: this.#fencingToken,
        }
      );
    } catch (auditErr) {
      const errorMsg = `Public projection was repaired/purged successfully (${publicRepairResult.status}), but internal audit recording failed: ${auditErr instanceof Error ? auditErr.message : String(auditErr)}`;
      console.error(errorMsg);
      return {
        recordId: target.recordId,
        group: target.group,
        status: "needs_human_intervention",
        snapshotBefore: snapshotToPersist,
        publicRepairResult,
        errorMessage: errorMsg,
        executedAt,
      };
    }

    // Step 2: Internal Status Synchronization
    let internalSyncResult: InternalSyncResult;
    try {
      internalSyncResult = await this.#internalScope.synchronizeInternalRecord(target);
    } catch (error) {
      const errorMsg = `Internal synchronization failed: ${error instanceof Error ? error.message : String(error)}`;
      try {
        await this.#internalScope.recordItemAudit(
          runId,
          target,
          "needs_human_intervention",
          snapshotToPersist,
          errorMsg,
          undefined,
          {
            expectedSnapshot,
            observedSnapshotBefore: snapshotToPersist,
            ownerToken: this.#ownerToken,
            fencingToken: this.#fencingToken,
          }
        );
      } catch (auditErr) {
        console.error("Secondary audit recording failed after internal sync error:", auditErr);
      }
      return {
        recordId: target.recordId,
        group: target.group,
        status: "needs_human_intervention",
        snapshotBefore: snapshotToPersist,
        publicRepairResult,
        errorMessage: errorMsg,
        executedAt,
      };
    }

    try {
      await this.#internalScope.recordItemAudit(
        runId,
        target,
        "internal_synced_confirmed",
        snapshotToPersist,
        undefined,
        undefined,
        {
          expectedSnapshot,
          observedSnapshotBefore: snapshotToPersist,
          ownerToken: this.#ownerToken,
          fencingToken: this.#fencingToken,
        }
      );
    } catch (auditErr) {
      const errorMsg = `Internal record synchronization succeeded (${internalSyncResult.status}), but internal audit recording failed: ${auditErr instanceof Error ? auditErr.message : String(auditErr)}`;
      console.error(errorMsg);
      return {
        recordId: target.recordId,
        group: target.group,
        status: "needs_human_intervention",
        snapshotBefore: snapshotToPersist,
        publicRepairResult,
        internalSyncResult,
        errorMessage: errorMsg,
        executedAt,
      };
    }

    // Step 3: Physical Verification
    const evidenceAfter = await this.#internalScope.verifyPhysicalState(target.recordId);
    if (
      evidenceAfter.physicalProjectionCount !== 0 ||
      evidenceAfter.barrierState !== "withdrawn" ||
      evidenceAfter.barrierRecordVersion !== target.expectedRecordVersion ||
      evidenceAfter.barrierExecutionVersion !== target.expectedExecutionVersion
    ) {
      const errorMsg = `Physical verification failed: residual rows (${evidenceAfter.physicalProjectionCount}), barrier state (${evidenceAfter.barrierState}), or version mismatch (expected ${target.expectedRecordVersion}/${target.expectedExecutionVersion}, found ${evidenceAfter.barrierRecordVersion}/${evidenceAfter.barrierExecutionVersion}).`;
      try {
        await this.#internalScope.recordItemAudit(
          runId,
          target,
          "needs_human_intervention",
          snapshotToPersist,
          errorMsg,
          evidenceAfter,
          {
            expectedSnapshot,
            observedSnapshotBefore: snapshotToPersist,
            ownerToken: this.#ownerToken,
            fencingToken: this.#fencingToken,
          }
        );
      } catch (auditErr) {
        console.error("Secondary audit recording failed after physical verification mismatch:", auditErr);
      }
      return {
        recordId: target.recordId,
        group: target.group,
        status: "needs_human_intervention",
        snapshotBefore: snapshotToPersist,
        publicRepairResult,
        internalSyncResult,
        evidenceAfter,
        errorMessage: errorMsg,
        executedAt,
      };
    }

    try {
      await this.#internalScope.recordItemAudit(
        runId,
        target,
        "verified_clean",
        snapshotToPersist,
        undefined,
        evidenceAfter,
        {
          expectedSnapshot,
          observedSnapshotBefore: snapshotToPersist,
          ownerToken: this.#ownerToken,
          fencingToken: this.#fencingToken,
        }
      );
    } catch (auditErr) {
      const errorMsg = `Physical verification clean, but final audit recording failed: ${auditErr instanceof Error ? auditErr.message : String(auditErr)}`;
      console.error(errorMsg);
      return {
        recordId: target.recordId,
        group: target.group,
        status: "needs_human_intervention",
        snapshotBefore: snapshotToPersist,
        publicRepairResult,
        internalSyncResult,
        evidenceAfter,
        errorMessage: errorMsg,
        executedAt,
      };
    }

    return {
      recordId: target.recordId,
      group: target.group,
      status: "verified_clean",
      snapshotBefore: snapshotToPersist,
      publicRepairResult,
      internalSyncResult,
      evidenceAfter,
      executedAt,
    };
  }
}
