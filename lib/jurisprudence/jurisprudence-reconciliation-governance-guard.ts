import { eq, and } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import {
  jurisprudenceEditorialCases,
  jurisprudencePublicationAuthorizationCases,
  jurisprudencePublicationDossiers,
  jurisprudencePublicationExecutions,
  jurisprudenceRecords,
  jurisprudenceSourceBindings,
} from "@/database/schema/jurisprudence";
import type { JurisprudenceTransaction } from "@/database/roles";
import { isPublicationAuthorizationActive } from "@/lib/jurisprudence-publication-authorization-repository";
import { jurisprudencePublicationAuthorizationCaseSchema } from "@/lib/schemas/jurisprudence-publication-authorization";
import type {
  ApprovedReconciliationTarget,
  GovernanceGuardScope,
  PreconditionsSnapshot,
  ReconciliationItemStatus,
} from "@/types/jurisprudence-historical-reconciliation";
import { assertNotProtectedPilot } from "./jurisprudence-historical-reconciliation-manifest";

export class GovernanceGuardSecurityAbortError extends Error {
  readonly recordId: string;
  readonly code: string;
  constructor(recordId: string, code: string, message: string) {
    super(`GOVERNANCE_GUARD_ABORT: Record '${recordId}' failed governance check [${code}]: ${message}`);
    this.name = "GovernanceGuardSecurityAbortError";
    this.recordId = recordId;
    this.code = code;
  }
}

function isGovernanceGuardScope(value: unknown): value is GovernanceGuardScope {
  return typeof value === "object" && value !== null && "findInternalRecord" in value;
}

function createDrizzleGovernanceGuardScope(
  tx: PostgresJsDatabase<Record<string, never>> | PostgresJsDatabase<typeof schema> | JurisprudenceTransaction
): GovernanceGuardScope {
  return {
    async findInternalRecord(recordId: string) {
      const rows = await tx
        .select({
          id: jurisprudenceRecords.id,
          publicationStatus: jurisprudenceRecords.publicationStatus,
          recordVersion: jurisprudenceRecords.recordVersion,
        })
        .from(jurisprudenceRecords)
        .where(eq(jurisprudenceRecords.id, recordId));
      return rows[0] ?? null;
    },
    async findActiveAuthorizations(recordId: string) {
      return await tx
        .select({
          authorizationCaseId: jurisprudencePublicationAuthorizationCases.authorizationCaseId,
          recordId: jurisprudencePublicationAuthorizationCases.recordId,
          status: jurisprudencePublicationAuthorizationCases.status,
          payloadJson: jurisprudencePublicationAuthorizationCases.payloadJson,
        })
        .from(jurisprudencePublicationAuthorizationCases)
        .where(eq(jurisprudencePublicationAuthorizationCases.recordId, recordId));
    },
    async findActiveExecutions(recordId: string) {
      return await tx
        .select({
          executionId: jurisprudencePublicationExecutions.executionId,
          recordId: jurisprudencePublicationExecutions.recordId,
          status: jurisprudencePublicationExecutions.status,
        })
        .from(jurisprudencePublicationExecutions)
        .where(eq(jurisprudencePublicationExecutions.recordId, recordId));
    },
    async hasActiveEditorialCase(recordId: string) {
      const rows = await tx
        .select({ caseId: jurisprudenceEditorialCases.caseId })
        .from(jurisprudenceEditorialCases)
        .where(
          and(
            eq(jurisprudenceEditorialCases.recordId, recordId),
            eq(jurisprudenceEditorialCases.active, true)
          )
        );
      return rows.length > 0;
    },
    async hasActiveDossier(recordId: string) {
      const rows = await tx
        .select({ dossierId: jurisprudencePublicationDossiers.dossierId })
        .from(jurisprudencePublicationDossiers)
        .where(
          and(
            eq(jurisprudencePublicationDossiers.recordId, recordId),
            eq(jurisprudencePublicationDossiers.active, true)
          )
        );
      return rows.length > 0;
    },
    async hasActiveSourceBinding(recordId: string) {
      const rows = await tx
        .select({ bindingId: jurisprudenceSourceBindings.bindingId })
        .from(jurisprudenceSourceBindings)
        .where(
          and(
            eq(jurisprudenceSourceBindings.recordId, recordId),
            eq(jurisprudenceSourceBindings.bindingStatus, "active")
          )
        );
      return rows.length > 0;
    },
  };
}

export class JurisprudenceReconciliationGovernanceGuard {
  /**
   * Evaluates fail-closed internal governance preconditions before any public or internal mutation.
   * Runs under withJurisprudenceInternalWriteRole (or withJurisprudenceReconciliationRole) or via GovernanceGuardScope.
   */
  async evaluatePreconditions(
    txOrScope:
      | PostgresJsDatabase<Record<string, never>>
      | PostgresJsDatabase<typeof schema>
      | JurisprudenceTransaction
      | GovernanceGuardScope,
    target: ApprovedReconciliationTarget,
    currentBarrierState: {
      hasPhysicalProjection: boolean;
      barrierState: "published" | "withdrawn" | "absent";
      recordVersion: number | null;
      executionVersion: number | null;
    },
    options?: {
      isRecovery?: boolean;
      previousItemStatus?: ReconciliationItemStatus | null;
    }
  ): Promise<PreconditionsSnapshot> {
    const scope = isGovernanceGuardScope(txOrScope)
      ? txOrScope
      : createDrizzleGovernanceGuardScope(txOrScope);
    return await this.evaluateWithScope(scope, target, currentBarrierState, options);
  }

  async evaluateWithScope(
    scope: GovernanceGuardScope,
    target: ApprovedReconciliationTarget,
    currentBarrierState: {
      hasPhysicalProjection: boolean;
      barrierState: "published" | "withdrawn" | "absent";
      recordVersion: number | null;
      executionVersion: number | null;
    },
    options?: {
      isRecovery?: boolean;
      previousItemStatus?: ReconciliationItemStatus | null;
    }
  ): Promise<PreconditionsSnapshot> {
    assertNotProtectedPilot(target.recordId);
    const nowIso = new Date().toISOString();

    try {
      // 1. Check internal jurisprudence_records status
      const internalRecord = await scope.findInternalRecord(target.recordId);
      const internalRecordExists = internalRecord !== null;
      const internalPublicationStatus = internalRecordExists ? internalRecord.publicationStatus : null;

      // Group-specific internal record preconditioning
      if (target.group === "A" && internalRecordExists) {
        throw new GovernanceGuardSecurityAbortError(
          target.recordId,
          "UNEXPECTED_INTERNAL_RECORD",
          "Group A target was audited without internal record, but an internal record now exists."
        );
      }

      if (target.group === "B" && internalPublicationStatus !== "withdrawn") {
        throw new GovernanceGuardSecurityAbortError(
          target.recordId,
          "INTERNAL_STATUS_MISMATCH",
          `Group B target expected internal status 'withdrawn', found '${internalPublicationStatus}'.`
        );
      }

      if (target.group === "C") {
        const isLegitimatePriorTransition =
          internalPublicationStatus === "withdrawn" &&
          options?.isRecovery === true &&
          (options.previousItemStatus === "internal_synced_confirmed" ||
            options.previousItemStatus === "verified_clean" ||
            options.previousItemStatus === "public_purged_confirmed");

        if (internalPublicationStatus !== "published" && !isLegitimatePriorTransition) {
          throw new GovernanceGuardSecurityAbortError(
            target.recordId,
            "INTERNAL_STATUS_MISMATCH",
            `Group C target expected internal status 'published' (or verified run checkpoint recovery), found '${internalPublicationStatus}'.`
          );
        }
      }

      if (target.group === "D1") {
        const isLegitimatePriorTransition =
          internalPublicationStatus === "withdrawn" &&
          options?.isRecovery === true &&
          (options.previousItemStatus === "internal_synced_confirmed" ||
            options.previousItemStatus === "verified_clean" ||
            options.previousItemStatus === "public_purged_confirmed");

        if (internalPublicationStatus !== "published" && !isLegitimatePriorTransition) {
          throw new GovernanceGuardSecurityAbortError(
            target.recordId,
            "INTERNAL_STATUS_MISMATCH",
            `Group D1 target expected internal status 'published' (or verified run checkpoint recovery), found '${internalPublicationStatus}'.`
          );
        }
      }

      if (target.group === "D2" && internalPublicationStatus !== "private") {
        throw new GovernanceGuardSecurityAbortError(
          target.recordId,
          "INTERNAL_STATUS_MISMATCH",
          `Group D2 target expected internal status 'private', found '${internalPublicationStatus}'.`
        );
      }

      // 2. Check publication authorizations
      const authCases = await scope.findActiveAuthorizations(target.recordId);

      let hasActiveAuthorization = false;
      for (const authCase of authCases) {
        if (authCase.status === "authorized") {
          hasActiveAuthorization = true;
          break;
        }

        const parsed = jurisprudencePublicationAuthorizationCaseSchema.safeParse(authCase.payloadJson);
        if (parsed.success && isPublicationAuthorizationActive(parsed.data, nowIso)) {
          hasActiveAuthorization = true;
          break;
        }
      }

      if (hasActiveAuthorization) {
        throw new GovernanceGuardSecurityAbortError(
          target.recordId,
          "ACTIVE_AUTHORIZATION_DETECTED",
          "An active or potentially effective publication authorization was found."
        );
      }

      // 3. Check publication executions
      const executions = await scope.findActiveExecutions(target.recordId);

      const hasActiveExecution = executions.some((e) => e.status === "executed" || e.status === "pending");
      if (hasActiveExecution) {
        throw new GovernanceGuardSecurityAbortError(
          target.recordId,
          "ACTIVE_OR_PENDING_EXECUTION_DETECTED",
          "An active or pending publication execution exists for this record."
        );
      }

      if (target.group === "D2") {
        const hasSupersededExecution = executions.some((e) => e.status === "superseded");
        if (!hasSupersededExecution) {
          throw new GovernanceGuardSecurityAbortError(
            target.recordId,
            "EXPECTED_SUPERSEDED_EXECUTION_MISSING",
            "Group D2 target requires an execution with status 'superseded'."
          );
        }
      }

      // 4. Check active editorial cases
      const hasActiveEditorialCase = await scope.hasActiveEditorialCase(target.recordId);
      if (hasActiveEditorialCase) {
        throw new GovernanceGuardSecurityAbortError(
          target.recordId,
          "ACTIVE_EDITORIAL_CASE_DETECTED",
          "An active editorial case exists for this record."
        );
      }

      // 5. Check active publication dossiers
      const hasActiveDossier = await scope.hasActiveDossier(target.recordId);
      if (hasActiveDossier) {
        throw new GovernanceGuardSecurityAbortError(
          target.recordId,
          "ACTIVE_DOSSIER_DETECTED",
          "An active publication dossier exists for this record."
        );
      }

      // 6. Check active source bindings
      const hasActiveSourceBinding = await scope.hasActiveSourceBinding(target.recordId);
      if (hasActiveSourceBinding) {
        throw new GovernanceGuardSecurityAbortError(
          target.recordId,
          "ACTIVE_SOURCE_BINDING_DETECTED",
          "An active source binding exists for this record."
        );
      }

      return {
        recordId: target.recordId,
        hasPhysicalProjection: currentBarrierState.hasPhysicalProjection,
        barrierState: currentBarrierState.barrierState,
        barrierRecordVersion: currentBarrierState.recordVersion,
        barrierExecutionVersion: currentBarrierState.executionVersion,
        internalRecordExists,
        internalPublicationStatus,
        hasActiveAuthorization,
        hasActiveExecution,
        hasActiveEditorialCase,
        hasActiveDossier,
        hasActiveSourceBinding,
        evaluatedAt: nowIso,
      };
    } catch (error) {
      if (error instanceof GovernanceGuardSecurityAbortError) {
        throw error;
      }
      // CRITICAL: A query failure MUST NEVER be interpreted as absence of authorization
      throw new GovernanceGuardSecurityAbortError(
        target.recordId,
        "FAIL_CLOSED_READ_ERROR",
        `Database or parsing error during governance inspection: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}
