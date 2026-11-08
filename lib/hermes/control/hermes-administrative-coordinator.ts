/**
 * Hermes Administrative Transactional Coordinator
 * Governing: EVII-04-D6-B6-A.1 / EVII-04-D6-B6-B2 / EVII-04-D6-B6-B2-FIX
 * Phase: D6-B6-B2-FIX
 *
 * Implements the atomic domain coordinator for manually resolving ambiguous
 * policy_pending operations (status = outcome_unknown, user_quota_status = policy_pending,
 * platform_cost_status = indeterminate) without mutating technical execution history.
 *
 * Strict invariants:
 * 1. Zero mutations to analysis_operations.
 * 2. Strict least-privilege via hermes_control_admin_runtime.
 * 3. Atomic transaction: ledger insert + subject_quota_usage aggregate update in single TX.
 * 4. Positive evidence verification with fail-closed default, bound to operation, units, and decision.
 * 5. Full authorization enforcement directly against authorization schema before disclosing state.
 * 6. Cryptographic fingerprint validation on idempotent retries.
 * 7. Precise classification of PostgreSQL unique violations (23505) avoiding indiscriminate masking.
 * 8. Accounting integrity verification with complete transaction rollback.
 * 9. Zero unsafe type assertions (as any, as unknown as, @ts-ignore).
 */

import {
  withHermesControlAdminRole,
  type HermesControlAdminDatabaseScope,
} from "@/database/roles";
import {
  resolvePolicyPendingRequestSchema,
  computeResolutionRequestFingerprint,
  computeAccountingDelta,
  getResultingCostAssessment,
  extractEvidenceReference,
  type TrustedHermesAdminPrincipal,
  type ResolvePolicyPendingResult,
} from "./hermes-administrative-contracts";
import {
  type HermesAdminTransactionContext,
  type PostgresAdminTransactionContext,
  type HermesAdministrativeRepository,
  PostgresHermesAdministrativeRepository,
  HermesAdministrativeAccountingIntegrityError,
} from "./hermes-administrative-repository";
import {
  type HermesEvidenceVerifier,
  FailClosedHermesEvidenceVerifier,
} from "./hermes-administrative-verifier";

/**
 * Runner function signature for executing transactions under hermes_control_admin_runtime.
 */
export type HermesControlAdminRoleRunner<
  TContext extends HermesAdminTransactionContext = PostgresAdminTransactionContext,
> = <T>(callback: (context: TContext) => Promise<T>) => Promise<T>;

/**
 * Dependency injection options for HermesAdministrativeCoordinator.
 */
export interface HermesAdministrativeCoordinatorDependencies<
  TContext extends HermesAdminTransactionContext = PostgresAdminTransactionContext,
> {
  readonly repository: HermesAdministrativeRepository<TContext>;
  readonly roleRunner: HermesControlAdminRoleRunner<TContext>;
  readonly evidenceVerifier?: HermesEvidenceVerifier | undefined;
}

/**
 * Creates the production PostgreSQL role runner wrapping transactions in withHermesControlAdminRole.
 */
export function createPostgresAdminRoleRunner(
  db: HermesControlAdminDatabaseScope
): HermesControlAdminRoleRunner<PostgresAdminTransactionContext> {
  return async <T>(
    callback: (context: PostgresAdminTransactionContext) => Promise<T>
  ) => {
    return await withHermesControlAdminRole(db, async (tx) => {
      return await callback({ drizzleTx: tx });
    });
  };
}

interface PostgresUniqueViolation {
  readonly code: "23505";
  readonly constraint?: string | undefined;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

/**
 * Safe, bounded recursion inspection for PostgreSQL 23505 unique violations.
 */
function findPostgresUniqueViolation(
  err: unknown,
  depth = 0
): PostgresUniqueViolation | null {
  if (depth > 5 || !isRecord(err)) {
    return null;
  }
  if (err.code === "23505") {
    const constraint =
      typeof err.constraint === "string"
        ? err.constraint
        : typeof err.constraint_name === "string"
          ? err.constraint_name
          : undefined;
    return { code: "23505", constraint };
  }
  if ("cause" in err && err.cause !== undefined) {
    return findPostgresUniqueViolation(err.cause, depth + 1);
  }
  return null;
}

/**
 * Transactional Coordinator for Hermes Administrative Settlements.
 */
export class HermesAdministrativeCoordinator<
  TContext extends HermesAdminTransactionContext = PostgresAdminTransactionContext,
> {
  readonly #repository: HermesAdministrativeRepository<TContext>;
  readonly #roleRunner: HermesControlAdminRoleRunner<TContext>;
  readonly #evidenceVerifier: HermesEvidenceVerifier;

  constructor(deps: HermesAdministrativeCoordinatorDependencies<TContext>) {
    this.#repository = deps.repository;
    this.#roleRunner = deps.roleRunner;
    this.#evidenceVerifier =
      deps.evidenceVerifier ?? new FailClosedHermesEvidenceVerifier();
  }

  /**
   * Static factory method to instantiate a production coordinator with concrete PostgreSQL dependencies.
   */
  static create(
    db: HermesControlAdminDatabaseScope,
    evidenceVerifier?: HermesEvidenceVerifier
  ): HermesAdministrativeCoordinator<PostgresAdminTransactionContext> {
    return new HermesAdministrativeCoordinator({
      repository: new PostgresHermesAdministrativeRepository(),
      roleRunner: createPostgresAdminRoleRunner(db),
      ...(evidenceVerifier !== undefined ? { evidenceVerifier } : {}),
    });
  }

  /**
   * Resolves an ambiguous policy_pending Hermes operation administratively.
   *
   * @param rawRequest Unvalidated request payload.
   * @param trustedPrincipal Verified operator session from security boundary.
   */
  async resolvePolicyPending(
    rawRequest: unknown,
    trustedPrincipal: TrustedHermesAdminPrincipal
  ): Promise<ResolvePolicyPendingResult> {
    // 1. Structural validation and canonicalization via strict Zod schema
    const parseResult = resolvePolicyPendingRequestSchema.safeParse(rawRequest);
    if (!parseResult.success) {
      return {
        kind: "conflict",
        message: `Validation failed: ${parseResult.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      };
    }

    const request = parseResult.data;
    const computedFingerprint = computeResolutionRequestFingerprint(request);

    // Required capabilities based on decision
    const requiredCapabilities: string[] = ["hermes:resolve_policy_pending"];
    if (request.decision === "waive_commercial") {
      requiredCapabilities.push("hermes:commercial_waiver");
    }

    try {
      return await this.#roleRunner(async (context) => {
        // 2. Validate institutional operator identity and capabilities
        // Checked BEFORE checking existing records to prevent data disclosure to unauthorized callers
        const authStatus = await this.#repository.resolveOperatorAuthorization(
          trustedPrincipal.operatorId,
          requiredCapabilities,
          context
        );

        if (authStatus.kind !== "authorized") {
          switch (authStatus.kind) {
            case "not_found":
              return {
                kind: "unauthorized",
                reason: "Operator identity not found in institutional records.",
              };
            case "inactive":
              return {
                kind: "unauthorized",
                reason: "Operator account is suspended or inactive.",
              };
            case "missing_capabilities":
              return {
                kind: "unauthorized",
                reason: `Operator lacks required capability: ${authStatus.missing.join(", ")}.`,
              };
          }
        }

        // 3. Check for previous resolution under the same idempotency key
        const existingByIdempotency =
          await this.#repository.findResolutionByIdempotencyKey(
            request.idempotencyKey,
            context
          );

        if (existingByIdempotency) {
          if (existingByIdempotency.operationId === request.operationId) {
            if (
              existingByIdempotency.requestFingerprint === computedFingerprint
            ) {
              return {
                kind: "already_resolved",
                resolutionId: existingByIdempotency.id,
                decision: existingByIdempotency.decision,
                resolvedAt: existingByIdempotency.resolvedAt.toISOString(),
              };
            }
            return {
              kind: "conflict",
              message:
                "Idempotency key reused with different request payload (fingerprint mismatch).",
            };
          }
          return {
            kind: "conflict",
            message:
              "Idempotency key already used for a different operation ID.",
          };
        }

        // 4. Check if operation was already resolved under a different idempotency key
        const existingByOpId =
          await this.#repository.findResolutionByOperationId(
            request.operationId,
            context
          );

        if (existingByOpId) {
          return {
            kind: "conflict",
            message:
              "Operation has already been administratively resolved under a different idempotency key.",
          };
        }

        // 5. Query technical operation state (strictly read-only)
        const operation = await this.#repository.findOperationForResolution(
          request.operationId,
          context
        );

        if (!operation) {
          return { kind: "operation_not_found" };
        }

        // Invariant: only outcome_unknown / policy_pending / indeterminate is administratively liquidatable
        if (
          operation.status !== "outcome_unknown" ||
          operation.userQuotaStatus !== "policy_pending" ||
          operation.platformCostStatus !== "indeterminate"
        ) {
          return {
            kind: "invalid_state",
            currentStatus: operation.status,
            currentQuotaStatus: operation.userQuotaStatus,
          };
        }

        // 6. Material verification of evidence via configured verifier (fail-closed in prod)
        // Bound strictly to operation, units, and decision
        const verification = await this.#evidenceVerifier.verifyEvidence(
          request.evidence,
          request.operationId,
          operation.units,
          request.decision
        );

        if (!verification.verified) {
          return {
            kind: "conflict",
            message: `Evidence verification failed: ${verification.failureReason ?? "Unverified evidence."}`,
          };
        }

        // 7. Lock and verify aggregate quota usage row for the original operation's period
        const quotaUsage =
          await this.#repository.lockAndGetSubjectQuotaUsage(
            {
              subjectId: operation.subjectId,
              periodStart: operation.quotaPeriodStart,
              periodEnd: operation.quotaPeriodEnd,
            },
            context
          );

        if (!quotaUsage) {
          return {
            kind: "accounting_mismatch",
            message:
              "Quota usage aggregate row not found for the operation's period.",
          };
        }

        if (quotaUsage.pendingUnits < operation.units) {
          return {
            kind: "accounting_mismatch",
            message: `Insufficient pending units in aggregate (${quotaUsage.pendingUnits} < ${operation.units}).`,
          };
        }

        // 8. Compute accounting deltas and resulting cost assessment
        const { deltaPendingUnits, deltaCommittedUnits } =
          computeAccountingDelta(request.decision, operation.units);
        const resultingCostAssessment = getResultingCostAssessment(
          request.decision
        );
        const evidenceReference = extractEvidenceReference(request.evidence);

        // 9. Atomic insertion into ledger + aggregate quota update
        // If aggregate update fails (0 rows updated), repository throws HermesAdministrativeAccountingIntegrityError
        // triggering transaction rollback before bubbling out
        const record = await this.#repository.recordResolutionAndUpdateUsage(
          {
            resolution: {
              operationId: request.operationId,
              subjectId: operation.subjectId,
              quotaPeriodStart: operation.quotaPeriodStart,
              quotaPeriodEnd: operation.quotaPeriodEnd,
              operatorId: trustedPrincipal.operatorId,
              idempotencyKey: request.idempotencyKey,
              requestFingerprint: computedFingerprint,
              decision: request.decision,
              evidenceType: request.evidence.kind,
              evidenceReference,
              evidencePayload: request.evidence,
              reason: request.reason,
              units: operation.units,
              deltaPendingUnits,
              deltaCommittedUnits,
              resultingCostAssessment,
            },
            deltaPendingUnits,
            deltaCommittedUnits,
          },
          context
        );

        return {
          kind: "resolved",
          resolutionId: record.id,
          operationId: record.operationId,
          decision: record.decision,
          units: record.units,
          deltaPendingUnits: record.deltaPendingUnits,
          deltaCommittedUnits: record.deltaCommittedUnits,
          resultingCostAssessment: record.resultingCostAssessment,
          resolvedAt: record.resolvedAt.toISOString(),
        };
      });
    } catch (err) {
      if (err instanceof HermesAdministrativeAccountingIntegrityError) {
        return {
          kind: "accounting_mismatch",
          message: err.message,
        };
      }

      const violation = findPostgresUniqueViolation(err);
      if (violation) {
        if (
          violation.constraint ===
          "administrative_resolutions_operation_id_uniq"
        ) {
          return {
            kind: "conflict",
            message:
              "Concurrent administrative resolution conflict: operation has already been resolved by another transaction.",
          };
        }
        if (
          violation.constraint ===
          "administrative_resolutions_idempotency_key_uniq"
        ) {
          return {
            kind: "conflict",
            message:
              "Concurrent administrative resolution conflict: idempotency key has already been used by another transaction.",
          };
        }
      }

      // Propagate any unexpected or unrecognized errors without suppressing them
      throw err;
    }
  }
}
