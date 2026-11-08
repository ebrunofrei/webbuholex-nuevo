/**
 * Hermes Administrative Repository Interface & PostgreSQL Implementation
 * Governing: EVII-04-D6-B6-A.1 / EVII-04-D6-B6-B2 / EVII-04-D6-B6-B2-FIX
 * Phase: D6-B6-B2-FIX
 *
 * Implements transactional data access under hermes_control_admin_runtime:
 * - Read-only queries on analysis_operations (immutability strictly guaranteed)
 * - Row-level locking on subject_quota_usage (SELECT ... FOR UPDATE)
 * - Append-only insertion on administrative_resolutions
 * - Atomic aggregate update enforcing pending_units >= operation.units with RETURNING validation
 * - Operator identity & capability validation against authorization schema
 * - Pure typed interfaces decoupling domain transactions from Drizzle internals
 *
 * Zero unsafe type casts, zero mutations to technical operation execution state.
 */

import { eq, and, gte, sql } from "drizzle-orm";
import {
  administrativeResolutions,
  analysisOperations,
  subjectQuotaUsage,
} from "@/database/schema/hermes-control";
import {
  operators,
  operatorCapabilities,
} from "@/database/schema/authorization";
import type { HermesControlAdminTransaction } from "@/database/roles";
import type {
  HermesAdminDecision,
  HermesEvidenceType,
  HermesResultingCostAssessment,
} from "./hermes-administrative-contracts";
import type {
  HermesOperationStatus,
  HermesUserQuotaStatus,
  HermesPlatformCostStatus,
} from "./hermes-control-contracts";

/**
 * Domain Transaction Context token decoupling domain operations from Drizzle specifics.
 */
export interface HermesAdminTransactionContext {
  readonly contextId?: string;
}

/**
 * Concrete PostgreSQL Transaction Context holding the verified Drizzle transaction.
 */
export interface PostgresAdminTransactionContext
  extends HermesAdminTransactionContext {
  readonly drizzleTx: HermesControlAdminTransaction;
}

/**
 * Raised when the atomic accounting aggregate update fails to affect exactly one row,
 * triggering complete transaction rollback of any preceding ledger insertion.
 */
export class HermesAdministrativeAccountingIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HermesAdministrativeAccountingIntegrityError";
  }
}

/**
 * Result of checking operator identity and capabilities against authorization tables.
 */
export type OperatorAuthorizationStatus =
  | { readonly kind: "authorized"; readonly operatorId: string }
  | { readonly kind: "not_found" }
  | { readonly kind: "inactive" }
  | {
      readonly kind: "missing_capabilities";
      readonly missing: readonly string[];
    };

/**
 * Read-only projection of technical operation state for resolution qualification.
 */
export interface AnalysisOperationForResolution {
  readonly id: string;
  readonly subjectId: string;
  readonly status: HermesOperationStatus;
  readonly userQuotaStatus: HermesUserQuotaStatus;
  readonly platformCostStatus: HermesPlatformCostStatus;
  readonly units: number;
  readonly quotaPeriodStart: Date;
  readonly quotaPeriodEnd: Date;
}

/**
 * Persisted administrative resolution record.
 */
export interface AdministrativeResolutionRecord {
  readonly id: string;
  readonly operationId: string;
  readonly subjectId: string;
  readonly quotaPeriodStart: Date;
  readonly quotaPeriodEnd: Date;
  readonly operatorId: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly decision: HermesAdminDecision;
  readonly evidenceType: HermesEvidenceType;
  readonly evidenceReference: string;
  readonly evidencePayload: unknown;
  readonly reason: string;
  readonly units: number;
  readonly deltaPendingUnits: number;
  readonly deltaCommittedUnits: number;
  readonly resultingCostAssessment: HermesResultingCostAssessment;
  readonly resolvedAt: Date;
}

/**
 * Aggregate quota usage record.
 */
export interface SubjectQuotaUsageRecord {
  readonly subjectId: string;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly reservedUnits: number;
  readonly committedUnits: number;
  readonly pendingUnits: number;
}

/**
 * Parameters for recording a resolution and updating aggregate usage.
 */
export interface RecordResolutionParams {
  readonly resolution: {
    readonly operationId: string;
    readonly subjectId: string;
    readonly quotaPeriodStart: Date;
    readonly quotaPeriodEnd: Date;
    readonly operatorId: string;
    readonly idempotencyKey: string;
    readonly requestFingerprint: string;
    readonly decision: HermesAdminDecision;
    readonly evidenceType: HermesEvidenceType;
    readonly evidenceReference: string;
    readonly evidencePayload: unknown;
    readonly reason: string;
    readonly units: number;
    readonly deltaPendingUnits: number;
    readonly deltaCommittedUnits: number;
    readonly resultingCostAssessment: HermesResultingCostAssessment;
  };
  readonly deltaPendingUnits: number;
  readonly deltaCommittedUnits: number;
}

/**
 * Domain repository contract for Hermes administrative liquidation.
 * Parameterized over TContext to decouple domain testing from concrete PostgreSQL drivers.
 */
export interface HermesAdministrativeRepository<
  TContext extends HermesAdminTransactionContext = HermesAdminTransactionContext,
> {
  resolveOperatorAuthorization(
    operatorId: string,
    requiredCapabilities: readonly string[],
    context: TContext
  ): Promise<OperatorAuthorizationStatus>;

  findResolutionByOperationId(
    operationId: string,
    context: TContext
  ): Promise<AdministrativeResolutionRecord | null>;

  findResolutionByIdempotencyKey(
    idempotencyKey: string,
    context: TContext
  ): Promise<AdministrativeResolutionRecord | null>;

  findOperationForResolution(
    operationId: string,
    context: TContext
  ): Promise<AnalysisOperationForResolution | null>;

  lockAndGetSubjectQuotaUsage(
    params: { subjectId: string; periodStart: Date; periodEnd: Date },
    context: TContext
  ): Promise<SubjectQuotaUsageRecord | null>;

  recordResolutionAndUpdateUsage(
    params: RecordResolutionParams,
    context: TContext
  ): Promise<AdministrativeResolutionRecord>;
}

/**
 * PostgreSQL Implementation of HermesAdministrativeRepository.
 */
export class PostgresHermesAdministrativeRepository
  implements HermesAdministrativeRepository<PostgresAdminTransactionContext>
{
  async resolveOperatorAuthorization(
    operatorId: string,
    requiredCapabilities: readonly string[],
    context: PostgresAdminTransactionContext
  ): Promise<OperatorAuthorizationStatus> {
    const tx = context.drizzleTx;
    const operatorRows = await tx
      .select({
        id: operators.id,
        status: operators.status,
      })
      .from(operators)
      .where(eq(operators.id, operatorId))
      .limit(1);

    if (operatorRows.length === 0) {
      return { kind: "not_found" };
    }

    const op = operatorRows[0];
    if (!op || op.status !== "active") {
      return { kind: "inactive" };
    }

    const capabilityRows = await tx
      .select({
        capability: operatorCapabilities.capability,
      })
      .from(operatorCapabilities)
      .where(eq(operatorCapabilities.operatorId, operatorId));

    const granted = new Set<string>(capabilityRows.map((r) => r.capability));
    const missing = requiredCapabilities.filter((c) => !granted.has(c));

    if (missing.length > 0) {
      return { kind: "missing_capabilities", missing };
    }

    return { kind: "authorized", operatorId: op.id };
  }

  async findResolutionByOperationId(
    operationId: string,
    context: PostgresAdminTransactionContext
  ): Promise<AdministrativeResolutionRecord | null> {
    const tx = context.drizzleTx;
    const rows = await tx
      .select()
      .from(administrativeResolutions)
      .where(eq(administrativeResolutions.operationId, operationId))
      .limit(1);

    const record = rows[0];
    if (!record) {
      return null;
    }

    return {
      id: record.id,
      operationId: record.operationId,
      subjectId: record.subjectId,
      quotaPeriodStart: record.quotaPeriodStart,
      quotaPeriodEnd: record.quotaPeriodEnd,
      operatorId: record.operatorId,
      idempotencyKey: record.idempotencyKey,
      requestFingerprint: record.requestFingerprint,
      decision: record.decision,
      evidenceType: record.evidenceType,
      evidenceReference: record.evidenceReference,
      evidencePayload: record.evidencePayload,
      reason: record.reason,
      units: record.units,
      deltaPendingUnits: record.deltaPendingUnits,
      deltaCommittedUnits: record.deltaCommittedUnits,
      resultingCostAssessment: record.resultingCostAssessment,
      resolvedAt: record.resolvedAt,
    };
  }

  async findResolutionByIdempotencyKey(
    idempotencyKey: string,
    context: PostgresAdminTransactionContext
  ): Promise<AdministrativeResolutionRecord | null> {
    const tx = context.drizzleTx;
    const rows = await tx
      .select()
      .from(administrativeResolutions)
      .where(eq(administrativeResolutions.idempotencyKey, idempotencyKey))
      .limit(1);

    const record = rows[0];
    if (!record) {
      return null;
    }

    return {
      id: record.id,
      operationId: record.operationId,
      subjectId: record.subjectId,
      quotaPeriodStart: record.quotaPeriodStart,
      quotaPeriodEnd: record.quotaPeriodEnd,
      operatorId: record.operatorId,
      idempotencyKey: record.idempotencyKey,
      requestFingerprint: record.requestFingerprint,
      decision: record.decision,
      evidenceType: record.evidenceType,
      evidenceReference: record.evidenceReference,
      evidencePayload: record.evidencePayload,
      reason: record.reason,
      units: record.units,
      deltaPendingUnits: record.deltaPendingUnits,
      deltaCommittedUnits: record.deltaCommittedUnits,
      resultingCostAssessment: record.resultingCostAssessment,
      resolvedAt: record.resolvedAt,
    };
  }

  async findOperationForResolution(
    operationId: string,
    context: PostgresAdminTransactionContext
  ): Promise<AnalysisOperationForResolution | null> {
    const tx = context.drizzleTx;
    // Strictly SELECT. Zero UPDATE or FOR UPDATE on analysis_operations.
    const rows = await tx
      .select({
        id: analysisOperations.id,
        subjectId: analysisOperations.subjectId,
        status: analysisOperations.status,
        userQuotaStatus: analysisOperations.userQuotaStatus,
        platformCostStatus: analysisOperations.platformCostStatus,
        units: analysisOperations.units,
        quotaPeriodStart: analysisOperations.quotaPeriodStart,
        quotaPeriodEnd: analysisOperations.quotaPeriodEnd,
      })
      .from(analysisOperations)
      .where(eq(analysisOperations.id, operationId))
      .limit(1);

    const op = rows[0];
    if (!op) {
      return null;
    }

    return {
      id: op.id,
      subjectId: op.subjectId,
      status: op.status,
      userQuotaStatus: op.userQuotaStatus,
      platformCostStatus: op.platformCostStatus,
      units: op.units,
      quotaPeriodStart: op.quotaPeriodStart,
      quotaPeriodEnd: op.quotaPeriodEnd,
    };
  }

  async lockAndGetSubjectQuotaUsage(
    params: { subjectId: string; periodStart: Date; periodEnd: Date },
    context: PostgresAdminTransactionContext
  ): Promise<SubjectQuotaUsageRecord | null> {
    const tx = context.drizzleTx;
    // Row lock on subject_quota_usage using FOR UPDATE
    const rows = await tx
      .select({
        subjectId: subjectQuotaUsage.subjectId,
        periodStart: subjectQuotaUsage.periodStart,
        periodEnd: subjectQuotaUsage.periodEnd,
        reservedUnits: subjectQuotaUsage.reservedUnits,
        committedUnits: subjectQuotaUsage.committedUnits,
        pendingUnits: subjectQuotaUsage.pendingUnits,
      })
      .from(subjectQuotaUsage)
      .where(
        and(
          eq(subjectQuotaUsage.subjectId, params.subjectId),
          eq(subjectQuotaUsage.periodStart, params.periodStart),
          eq(subjectQuotaUsage.periodEnd, params.periodEnd)
        )
      )
      .for("update")
      .limit(1);

    const usage = rows[0];
    if (!usage) {
      return null;
    }

    return {
      subjectId: usage.subjectId,
      periodStart: usage.periodStart,
      periodEnd: usage.periodEnd,
      reservedUnits: usage.reservedUnits,
      committedUnits: usage.committedUnits,
      pendingUnits: usage.pendingUnits,
    };
  }

  async recordResolutionAndUpdateUsage(
    params: RecordResolutionParams,
    context: PostgresAdminTransactionContext
  ): Promise<AdministrativeResolutionRecord> {
    const tx = context.drizzleTx;

    // 1. Insert into append-only ledger
    const insertedRows = await tx
      .insert(administrativeResolutions)
      .values({
        operationId: params.resolution.operationId,
        subjectId: params.resolution.subjectId,
        quotaPeriodStart: params.resolution.quotaPeriodStart,
        quotaPeriodEnd: params.resolution.quotaPeriodEnd,
        operatorId: params.resolution.operatorId,
        idempotencyKey: params.resolution.idempotencyKey,
        requestFingerprint: params.resolution.requestFingerprint,
        decision: params.resolution.decision,
        evidenceType: params.resolution.evidenceType,
        evidenceReference: params.resolution.evidenceReference,
        evidencePayload: params.resolution.evidencePayload,
        reason: params.resolution.reason,
        units: params.resolution.units,
        deltaPendingUnits: params.resolution.deltaPendingUnits,
        deltaCommittedUnits: params.resolution.deltaCommittedUnits,
        resultingCostAssessment: params.resolution.resultingCostAssessment,
      })
      .returning();

    const inserted = insertedRows[0];
    if (!inserted) {
      throw new Error("Failed to insert administrative resolution record.");
    }

    // 2. Atomic update of subject_quota_usage with strict conditions:
    // - subject_id, period_start, period_end match original operation
    // - pending_units >= operation.units enforced in the UPDATE itself
    // - exactly 1 row must be updated, verified via returning()
    // - reserved_units remains untouched
    const updatedUsageRows = await tx
      .update(subjectQuotaUsage)
      .set({
        pendingUnits: sql`${subjectQuotaUsage.pendingUnits} + ${params.deltaPendingUnits}`,
        committedUnits: sql`${subjectQuotaUsage.committedUnits} + ${params.deltaCommittedUnits}`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(subjectQuotaUsage.subjectId, params.resolution.subjectId),
          eq(subjectQuotaUsage.periodStart, params.resolution.quotaPeriodStart),
          eq(subjectQuotaUsage.periodEnd, params.resolution.quotaPeriodEnd),
          gte(subjectQuotaUsage.pendingUnits, params.resolution.units)
        )
      )
      .returning({
        subjectId: subjectQuotaUsage.subjectId,
      });

    if (updatedUsageRows.length !== 1) {
      throw new HermesAdministrativeAccountingIntegrityError(
        `Failed to update subject_quota_usage aggregate row: expected exactly 1 row updated with pending_units >= ${params.resolution.units}, but got ${updatedUsageRows.length}. Transaction rolled back.`
      );
    }

    return {
      id: inserted.id,
      operationId: inserted.operationId,
      subjectId: inserted.subjectId,
      quotaPeriodStart: inserted.quotaPeriodStart,
      quotaPeriodEnd: inserted.quotaPeriodEnd,
      operatorId: inserted.operatorId,
      idempotencyKey: inserted.idempotencyKey,
      requestFingerprint: inserted.requestFingerprint,
      decision: inserted.decision,
      evidenceType: inserted.evidenceType,
      evidenceReference: inserted.evidenceReference,
      evidencePayload: inserted.evidencePayload,
      reason: inserted.reason,
      units: inserted.units,
      deltaPendingUnits: inserted.deltaPendingUnits,
      deltaCommittedUnits: inserted.deltaCommittedUnits,
      resultingCostAssessment: inserted.resultingCostAssessment,
      resolvedAt: inserted.resolvedAt,
    };
  }
}
