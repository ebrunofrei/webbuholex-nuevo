import type { JurisprudenceTransactionTimeoutOptions } from "../database/roles";

export type ReconciliationGroupType = "A" | "B" | "C" | "D1" | "D2" | "E" | "PILOT";

export type ReconciliationRunStatus =
  | "in_progress"
  | "resumption_required"
  | "completed"
  | "aborted"
  | "failed";

export type ReconciliationItemStatus =
  | "pending"
  | "preconditions_verified"
  | "public_purged_confirmed"
  | "internal_synced_confirmed"
  | "verified_clean"
  | "aborted_precondition_failed"
  | "recoverable_error"
  | "public_commit_unknown"
  | "needs_human_intervention";

export type BarrierState = "published" | "withdrawn" | "absent";

export type InternalPublicationStatus = "private" | "editorial_preview" | "published" | "unpublished" | "withdrawn" | "absent";

export interface ApprovedReconciliationTarget {
  readonly recordId: string;
  readonly group: ReconciliationGroupType;
  readonly expectedRecordVersion: number;
  readonly expectedExecutionVersion: number;
  readonly expectedInitialBarrierState: BarrierState;
  readonly expectedPhysicalProjection: boolean;
  readonly expectedInternalStatus: InternalPublicationStatus;
}

export interface PreconditionsSnapshot {
  readonly recordId: string;
  readonly hasPhysicalProjection: boolean;
  readonly barrierState: BarrierState;
  readonly barrierRecordVersion: number | null;
  readonly barrierExecutionVersion: number | null;
  readonly internalRecordExists: boolean;
  readonly internalPublicationStatus: string | null;
  readonly hasActiveAuthorization: boolean;
  readonly hasActiveExecution: boolean;
  readonly hasActiveEditorialCase: boolean;
  readonly hasActiveDossier: boolean;
  readonly hasActiveSourceBinding: boolean;
  readonly evaluatedAt: string;
}

export type PublicRepairStatus =
  | "WITHDRAWN_AND_PURGED"
  | "RESIDUAL_PURGED"
  | "BARRIER_ALIGNED_WITHDRAWN"
  | "DEFENSIVE_ORPHAN_PURGED"
  | "IDEMPOTENT_ALREADY_CLEAN";

export interface PublicRepairResult {
  readonly recordId: string;
  readonly status: PublicRepairStatus;
  readonly deletedRowsCount: number;
  readonly barrierUpdated: boolean;
  readonly barrierRecordVersion: number;
  readonly barrierExecutionVersion: number;
}

export type InternalSyncStatus =
  | "SYNCHRONIZED_WITHDRAWN"
  | "ALREADY_WITHDRAWN"
  | "PRESERVED_PRIVATE"
  | "NOOP_NO_INTERNAL_RECORD";

export interface InternalSyncResult {
  readonly recordId: string;
  readonly status: InternalSyncStatus;
  readonly previousStatus: string | null;
  readonly currentStatus: string | null;
}

export interface PhysicalVerificationEvidence {
  readonly physicalProjectionCount: number;
  readonly barrierState: BarrierState;
  readonly barrierRecordVersion: number | null;
  readonly barrierExecutionVersion: number | null;
  readonly internalStatus: string | null;
  readonly verifiedAt: string;
}

export interface ReconciliationItemReport {
  readonly recordId: string;
  readonly group: ReconciliationGroupType;
  readonly status: ReconciliationItemStatus;
  readonly snapshotBefore: PreconditionsSnapshot | null;
  readonly publicRepairResult?: PublicRepairResult;
  readonly internalSyncResult?: InternalSyncResult;
  readonly evidenceAfter?: PhysicalVerificationEvidence;
  readonly errorMessage?: string;
  readonly executedAt: string;
}

export interface ReconciliationRunReport {
  readonly runId: string;
  readonly status: ReconciliationRunStatus;
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly totalTargets: number;
  readonly processedTargets: number;
  readonly items: readonly ReconciliationItemReport[];
  readonly summary: {
    readonly verifiedCleanCount: number;
    readonly abortedCount: number;
    readonly errorCount: number;
  };
}

export interface HistoricalReconciliationOptions {
  readonly runId?: string;
  readonly executedByReference: string;
  readonly dryRun?: boolean;
}

/**
 * Decoupled operation scopes separating service logic from concrete Drizzle driver instances.
 * Enables 100% strictly-typed testing without type casts.
 */
export interface PublicRepairScope {
  findBarrier(recordId: string): Promise<{
    recordId: string;
    recordVersion: number;
    executionVersion: number;
    projectionState: string;
  } | null>;
  findPhysicalRecord(recordId: string): Promise<{
    id: string;
    recordVersion?: number;
  } | null>;
  withdrawBarrier(recordId: string): Promise<void>;
  insertDefensiveBarrier(barrier: {
    recordId: string;
    recordVersion: number;
    executionVersion: number;
    projectionState: "withdrawn";
  }): Promise<void>;
  deletePhysicalRecord(recordId: string): Promise<number>;
}

export interface GovernanceGuardScope {
  findInternalRecord(recordId: string): Promise<{
    id: string;
    publicationStatus: string;
    recordVersion: number;
  } | null>;
  findActiveAuthorizations(recordId: string): Promise<Array<{
    authorizationCaseId: string;
    recordId: string;
    status: string;
    payloadJson: unknown;
  }>>;
  findActiveExecutions(recordId: string): Promise<Array<{
    executionId: string;
    recordId: string;
    status: string;
  }>>;
  hasActiveEditorialCase(recordId: string): Promise<boolean>;
  hasActiveDossier(recordId: string): Promise<boolean>;
  hasActiveSourceBinding(recordId: string): Promise<boolean>;
}

export const JURISPRUDENCE_RECONCILIATION_LOCK_CLASSID = 1112885327; // 0x4255484F (ASCII 'BUHO')

export interface TakeoverExclusionContext {
  readonly runId: string;
  readonly publicBackendPid: number;
  readonly acquiredAt: string;
  readonly verifyPublicLockActive?: () => Promise<number>;
}

export interface PublicRepairExclusionContext {
  readonly runId: string;
  readonly expectedOwnerToken: string;
  readonly expectedFencingToken: number;
  readonly assertOwnershipPostLock?: unknown;
  readonly verifyLeasePreCommit?: unknown;
}

export interface ReconciliationInternalOwnershipAuthorizer {
  assertLeaseOwnership(runId: string, ownerToken: string, fencingToken: number): Promise<void>;
}

export interface ReconciliationTransactionTimeouts {
  readonly lockTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
  readonly idleInTxTimeoutMs?: number;
  readonly transactionTimeoutMs?: number;
}

export interface ReconciliationPublicScope {
  getPublicState(recordId: string): Promise<{
    hasPhysicalProjection: boolean;
    barrierState: BarrierState;
    recordVersion: number | null;
    executionVersion: number | null;
  }>;
  repairPublicProjection(
    target: ApprovedReconciliationTarget,
    options?: { dryRun?: boolean },
    exclusionContext?: PublicRepairExclusionContext
  ): Promise<PublicRepairResult>;
  executeTakeoverExclusion<T>(
    runId: string,
    action: (context: TakeoverExclusionContext) => Promise<T>,
    timeoutOptions?: JurisprudenceTransactionTimeoutOptions
  ): Promise<T>;
}

export class ReconciliationUncertainCommitError extends Error {
  readonly runId: string;
  readonly recordId: string;
  constructor(runId: string, recordId: string, message: string, readonly cause?: unknown) {
    super(`RECONCILIATION_UNCERTAIN_COMMIT: Outcome of public commit for record '${recordId}' in run '${runId}' is unknown: ${message}`);
    this.name = "ReconciliationUncertainCommitError";
    this.runId = runId;
    this.recordId = recordId;
  }
}

export class ReconciliationRunNotFoundError extends Error {
  readonly runId: string;
  constructor(runId: string) {
    super(`RECONCILIATION_RUN_NOT_FOUND: Run '${runId}' does not exist.`);
    this.name = "ReconciliationRunNotFoundError";
    this.runId = runId;
  }
}

export class ReconciliationRunTerminalStateError extends Error {
  readonly runId: string;
  readonly state: string;
  constructor(runId: string, state: string) {
    super(`RECONCILIATION_RUN_TERMINAL: Cannot resume run '${runId}' because it is in terminal state '${state}'.`);
    this.name = "ReconciliationRunTerminalStateError";
    this.runId = runId;
    this.state = state;
  }
}

export class ReconciliationCorruptRunError extends Error {
  readonly runId: string;
  constructor(runId: string, details: string) {
    super(`RECONCILIATION_CORRUPT_RUN: Run '${runId}' cannot be resumed: ${details}`);
    this.name = "ReconciliationCorruptRunError";
    this.runId = runId;
  }
}

export class ReconciliationAuditPersistenceError extends Error {
  readonly recordId: string;
  readonly causeError?: unknown;
  constructor(recordId: string, message: string, causeError?: unknown) {
    super(message);
    this.name = "ReconciliationAuditPersistenceError";
    this.recordId = recordId;
    this.causeError = causeError;
  }
}

export class ReconciliationRunFinalizationError extends Error {
  readonly runId: string;
  readonly causeError?: unknown;
  constructor(runId: string, message: string, causeError?: unknown) {
    super(message);
    this.name = "ReconciliationRunFinalizationError";
    this.runId = runId;
    this.causeError = causeError;
  }
}

export class ReconciliationTargetManifestMismatchError extends Error {
  readonly runId: string;
  readonly recordId: string;
  constructor(runId: string, recordId: string, message: string) {
    super(message);
    this.name = "ReconciliationTargetManifestMismatchError";
    this.runId = runId;
    this.recordId = recordId;
  }
}

export class ReconciliationLeaseExpiredError extends Error {
  readonly runId: string;
  constructor(runId: string, message?: string) {
    super(
      message ??
        `RECONCILIATION_LEASE_EXPIRED: Lease for run '${runId}' has expired or was acquired by another executor.`
    );
    this.name = "ReconciliationLeaseExpiredError";
    this.runId = runId;
  }
}

export interface ReconciliationInternalScope {
  hasActiveRun(): Promise<{
    hasActive: boolean;
    activeRunId?: string;
    leaseExpiresAt?: Date | null;
    ownerToken?: string | null;
  }>;
  initializeRunWithTargets(
    runId: string,
    targets: readonly ApprovedReconciliationTarget[],
    executedByReference: string,
    leaseOptions?: {
      ownerToken?: string;
      fencingToken?: number;
      leaseDurationMs?: number;
    }
  ): Promise<void>;
  claimRunForResume(
    runId: string,
    executedByReference: string,
    ownerToken?: string,
    leaseDurationMs?: number,
    exclusionContext?: TakeoverExclusionContext
  ): Promise<{
    runId: string;
    status: ReconciliationRunStatus;
    ownerToken?: string | null;
    fencingToken: number;
    totalTargets: number;
    processedTargets: number;
  }>;
  assertLeaseOwnership(
    runId: string,
    ownerToken: string,
    fencingToken: number
  ): Promise<void>;
  renewLease(
    runId: string,
    ownerToken: string,
    fencingToken: number,
    leaseDurationMs?: number
  ): Promise<void>;
  finalizeRun(
    runId: string,
    status: ReconciliationRunStatus,
    completedAt: string | null,
    processedTargets: number,
    ownerToken?: string,
    fencingToken?: number
  ): Promise<void>;
  fetchPendingItems(runId: string): Promise<readonly {
    itemId: string;
    recordId: string;
    group: ReconciliationGroupType;
    status: ReconciliationItemStatus;
    observedSnapshotBefore?: unknown;
    expectedSnapshot?: unknown;
  }[]>;
  fetchAllItems(runId: string): Promise<readonly {
    itemId: string;
    recordId: string;
    group: ReconciliationGroupType;
    status: ReconciliationItemStatus;
    snapshotBefore: PreconditionsSnapshot | null;
    observedSnapshotBefore?: unknown;
    expectedSnapshot?: unknown;
    evidenceAfter?: PhysicalVerificationEvidence | null;
    errorMessage?: string | null;
    updatedAt: Date;
  }[]>;
  recordItemAudit(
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
  ): Promise<void>;
  evaluateGovernance(
    target: ApprovedReconciliationTarget,
    currentPublicState: {
      hasPhysicalProjection: boolean;
      barrierState: BarrierState;
      recordVersion: number | null;
      executionVersion: number | null;
    },
    options?: {
      isRecovery?: boolean;
      previousItemStatus?: ReconciliationItemStatus | null;
    }
  ): Promise<PreconditionsSnapshot>;
  synchronizeInternalRecord(target: ApprovedReconciliationTarget): Promise<InternalSyncResult>;
  verifyPhysicalState(recordId: string): Promise<PhysicalVerificationEvidence>;
}
