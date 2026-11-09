/**
 * Hermes Commercial Waiver Repository Interface & PostgreSQL Implementation
 * Governing: EVII-04-D6-B6-B5-C-PKG2-P2
 * Phase: PKG-2-P2 (Typed Commercial Waiver Repository & Transaction Foundation)
 *
 * Implements transactional data access for commercial waiver approvals under
 * the existing Hermes administrative transaction architecture.
 *
 * Strict invariants:
 * 1. Operates strictly within the provided caller transaction (context.drizzleTx).
 * 2. Zero independent database connection acquisition.
 * 3. Read methods perform zero mutations and append zero audit events.
 * 4. lockApprovedWaiverForConsumption executes a PostgreSQL locking read (SELECT ... FOR UPDATE)
 *    and validates eligibility and expiration without modifying rows or quota.
 * 5. consumeApprovedWaiver executes a column-scoped atomic UPDATE strictly conditioned on
 *    status = 'approved', throwing HermesCommercialWaiverConsumptionIntegrityError if row count <> 1.
 * 6. Preserves existing FailClosedHermesEvidenceVerifier and zero positive coordinator wiring.
 * 7. Zero unsafe type assertions (as any, as unknown as, @ts-ignore).
 */

import { eq, and, gt, sql, desc, asc } from "drizzle-orm";
import {
  commercialWaiverApprovals,
  commercialWaiverApprovalEvents,
} from "@/database/schema/hermes-control";
import type {
  HermesAdminTransactionContext,
  PostgresAdminTransactionContext,
} from "./hermes-administrative-repository";
import {
  type CommercialWaiverApprovalRecord,
  type CommercialWaiverApprovalEventRecord,
  type LockedCommercialWaiverApprovalRecord,
  type ConsumeApprovedWaiverParams,
  HermesCommercialWaiverConsumptionIntegrityError,
  mapCommercialWaiverApprovalRecord,
  mapCommercialWaiverApprovalEventRecord,
  validateApprovedWaiverForConsumption,
} from "./hermes-commercial-waiver-contracts";

/**
 * Domain repository contract for Hermes commercial waiver approvals.
 * Parameterized over TContext to decouple domain testing from concrete Drizzle drivers.
 */
export interface HermesCommercialWaiverRepository<
  TContext extends HermesAdminTransactionContext = HermesAdminTransactionContext,
> {
  /**
   * Deterministically retrieves the most relevant waiver approval for an operation.
   * Priority:
   * 1. Active states (pending_approval, approved)
   * 2. Consumed state
   * 3. Terminal unconsumed states (rejected, revoked, expired) sorted by requestedAt DESC, id DESC.
   */
  findWaiverApprovalByOperationId(
    operationId: string,
    context: TContext
  ): Promise<CommercialWaiverApprovalRecord | null>;

  /**
   * Retrieves an approval by its primary key UUID.
   */
  findWaiverApprovalById(
    approvalId: string,
    context: TContext
  ): Promise<CommercialWaiverApprovalRecord | null>;

  /**
   * Acquires a row-level lock (SELECT ... FOR UPDATE) on an approved waiver record
   * within the caller's transaction and validates its fields and expiration.
   * Returns the narrowed LockedCommercialWaiverApprovalRecord if eligible, or null if
   * absent, non-approved, or expired.
   */
  lockApprovedWaiverForConsumption(
    operationId: string,
    context: TContext,
    referenceTime?: Date
  ): Promise<LockedCommercialWaiverApprovalRecord | null>;

  /**
   * Retrieves an approval by its linked administrative resolution UUID.
   */
  findWaiverApprovalByResolutionId(
    resolutionId: string,
    context: TContext
  ): Promise<CommercialWaiverApprovalRecord | null>;

  /**
   * Retrieves all immutable audit events for an approval, ordered chronologically.
   */
  findWaiverApprovalEvents(
    approvalId: string,
    context: TContext
  ): Promise<readonly CommercialWaiverApprovalEventRecord[]>;

  /**
   * Executes atomic consumption of an approved waiver within the caller's transaction.
   * Respects column-scoped permissions of hermes_control_admin_runtime (status, resolution_id, consumed_at, updated_at).
   * Throws HermesCommercialWaiverConsumptionIntegrityError if the update does not affect exactly 1 row.
   */
  consumeApprovedWaiver(
    params: ConsumeApprovedWaiverParams,
    context: TContext
  ): Promise<CommercialWaiverApprovalRecord>;
}

/**
 * Production PostgreSQL implementation of HermesCommercialWaiverRepository.
 * Bound to PostgresAdminTransactionContext and hermes_control_admin_runtime.
 */
export class PostgresHermesCommercialWaiverRepository
  implements HermesCommercialWaiverRepository<PostgresAdminTransactionContext>
{
  async findWaiverApprovalByOperationId(
    operationId: string,
    context: PostgresAdminTransactionContext
  ): Promise<CommercialWaiverApprovalRecord | null> {
    const tx = context.drizzleTx;

    // Deterministic selection criteria:
    // Active approvals first, then consumed, then terminal unconsumed by requestedAt DESC, id DESC.
    const rows = await tx
      .select()
      .from(commercialWaiverApprovals)
      .where(eq(commercialWaiverApprovals.operationId, operationId))
      .orderBy(
        sql`CASE
          WHEN ${commercialWaiverApprovals.status} IN ('pending_approval', 'approved') THEN 1
          WHEN ${commercialWaiverApprovals.status} = 'consumed' THEN 2
          ELSE 3
        END ASC`,
        desc(commercialWaiverApprovals.requestedAt),
        desc(commercialWaiverApprovals.id)
      )
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }

    return mapCommercialWaiverApprovalRecord(row);
  }

  async findWaiverApprovalById(
    approvalId: string,
    context: PostgresAdminTransactionContext
  ): Promise<CommercialWaiverApprovalRecord | null> {
    const tx = context.drizzleTx;

    const rows = await tx
      .select()
      .from(commercialWaiverApprovals)
      .where(eq(commercialWaiverApprovals.id, approvalId))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }

    return mapCommercialWaiverApprovalRecord(row);
  }

  async lockApprovedWaiverForConsumption(
    operationId: string,
    context: PostgresAdminTransactionContext,
    referenceTime: Date = new Date()
  ): Promise<LockedCommercialWaiverApprovalRecord | null> {
    const tx = context.drizzleTx;

    // Acquire exclusive row lock (FOR UPDATE) strictly for status = 'approved'
    const rows = await tx
      .select()
      .from(commercialWaiverApprovals)
      .where(
        and(
          eq(commercialWaiverApprovals.operationId, operationId),
          eq(commercialWaiverApprovals.status, "approved")
        )
      )
      .for("update")
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }

    const record = mapCommercialWaiverApprovalRecord(row);
    return validateApprovedWaiverForConsumption(record, referenceTime);
  }

  async findWaiverApprovalByResolutionId(
    resolutionId: string,
    context: PostgresAdminTransactionContext
  ): Promise<CommercialWaiverApprovalRecord | null> {
    const tx = context.drizzleTx;

    const rows = await tx
      .select()
      .from(commercialWaiverApprovals)
      .where(eq(commercialWaiverApprovals.resolutionId, resolutionId))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }

    return mapCommercialWaiverApprovalRecord(row);
  }

  async findWaiverApprovalEvents(
    approvalId: string,
    context: PostgresAdminTransactionContext
  ): Promise<readonly CommercialWaiverApprovalEventRecord[]> {
    const tx = context.drizzleTx;

    const rows = await tx
      .select()
      .from(commercialWaiverApprovalEvents)
      .where(eq(commercialWaiverApprovalEvents.approvalId, approvalId))
      .orderBy(
        asc(commercialWaiverApprovalEvents.occurredAt),
        asc(commercialWaiverApprovalEvents.id)
      );

    return rows.map(mapCommercialWaiverApprovalEventRecord);
  }

  async consumeApprovedWaiver(
    params: ConsumeApprovedWaiverParams,
    context: PostgresAdminTransactionContext
  ): Promise<CommercialWaiverApprovalRecord> {
    const tx = context.drizzleTx;

    // The conditional UPDATE must require:
    // 1. Matching approval ID
    // 2. Matching operation ID
    // 3. Status exactly approved
    // 4. Expiration still valid at execution: expires_at > clock_timestamp()
    //
    // Uses clock_timestamp() rather than transaction_timestamp() / now() so that
    // long-running or delayed transactions cannot consume an approval that expired
    // during transaction execution.
    //
    // Column-scoped update authorized for hermes_control_admin_runtime:
    // status, resolution_id, consumed_at, updated_at
    const updatedRows = await tx
      .update(commercialWaiverApprovals)
      .set({
        status: "consumed",
        resolutionId: params.resolutionId,
        consumedAt: sql`clock_timestamp()`,
        updatedAt: sql`clock_timestamp()`,
      })
      .where(
        and(
          eq(commercialWaiverApprovals.id, params.approvalId),
          eq(commercialWaiverApprovals.operationId, params.operationId),
          eq(commercialWaiverApprovals.status, "approved"),
          gt(commercialWaiverApprovals.expiresAt, sql`clock_timestamp()`)
        )
      )
      .returning();

    if (updatedRows.length !== 1) {
      throw new HermesCommercialWaiverConsumptionIntegrityError(
        `Failed to consume commercial waiver approval: expected exactly 1 row updated in 'approved' status with valid unexpired timestamp for approval ${params.approvalId} and operation ${params.operationId}, but updated ${updatedRows.length} rows. Transaction must roll back.`
      );
    }

    const updated = updatedRows[0];
    if (!updated) {
      throw new HermesCommercialWaiverConsumptionIntegrityError(
        `Failed to consume commercial waiver approval: updated row returned empty for approval ${params.approvalId}.`
      );
    }

    return mapCommercialWaiverApprovalRecord(updated);
  }
}
