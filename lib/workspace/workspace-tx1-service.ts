/**
 * Workspace TX1 Orchestration Service
 * Governing: EVII-01B.3B / EVII-01B.3B-FIX-01
 *
 * Implements atomic, server-side owner-scoped persistent TX1 transactions:
 * 1. Serializes concurrent requests with the same idempotency key globally via transactional advisory locks.
 * 2. Enforces idempotency state machine (first attempt vs identical replay vs payload conflict).
 * 3. Enforces consistent replay: rejects orphaned operations without linked messages (no fake IDs).
 * 4. Verifies commercial entitlement eligibility and active monthly period against subject_entitlements.
 * 5. Atomically reserves technical quota units on subject_quota_usage in the same PostgreSQL transaction.
 * 6. Serializes turn_sequence through PostgreSQL row-level locks (FOR UPDATE) on conversation.
 * 7. Persists AES-256-GCM encrypted message and analysis_operation in a single atomic SQL transaction
 *    under workspace_coordinator_runtime via PostgresWorkspaceCrossSchemaCoordinator.
 */

import { randomUUID } from "node:crypto";
import { eq, and, sql } from "drizzle-orm";
import {
  analysisOperations,
  subjectEntitlements,
} from "@/database/schema/hermes-control";
import {
  workspaceConversations,
  workspaceMessages,
  workspaceProjects,
} from "@/database/schema/workspace-private";
import {
  encryptWorkspaceMessagePayload,
  WORKSPACE_MESSAGE_KEY_BYTES,
  WorkspaceEncryptionError,
} from "@/lib/security/workspace-message-encryption";
import {
  type WorkspaceCrossSchemaTransactionCoordinator,
  WorkspaceCrossSchemaCoordinatorError,
} from "./workspace-cross-schema-coordinator";
import {
  computeWorkspaceRequestFingerprint,
  MIN_FINGERPRINT_SECRET_LENGTH,
} from "./workspace-request-fingerprint";
import {
  type WorkspaceConversationInput,
  type WorkspaceTx1ExecutionResult,
  WORKSPACE_CONVERSATION_FEATURE,
  workspaceConversationInputSchema,
  WorkspaceConversationValidationError,
  WorkspaceConversationOwnershipError,
  WorkspaceConversationIdempotencyConflictError,
  WorkspaceConversationConsistencyError,
  WorkspaceConversationQuotaExhaustedError,
  WorkspaceConversationEntitlementError,
  WorkspaceTx1ExecutionError,
  isHermesOperationStatus,
  isHermesUserQuotaStatus,
} from "./workspace-conversation-types";

export interface WorkspaceTx1ServiceDependencies {
  readonly coordinator: WorkspaceCrossSchemaTransactionCoordinator;
  readonly encryptionKey: Buffer;
  readonly encryptionKeyVersion: string;
  readonly fingerprintSecret: string;
  readonly now?: () => Date;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

interface PostgresStructuredError {
  readonly code: string;
  readonly constraint_name?: string;
  readonly constraint?: string;
}

function isPostgresError(err: unknown): err is PostgresStructuredError {
  if (!isRecord(err)) {
    return false;
  }
  const code = err["code"];
  if (typeof code !== "string") {
    return false;
  }
  const constraintName = err["constraint_name"];
  if (constraintName !== undefined && typeof constraintName !== "string") {
    return false;
  }
  const constraint = err["constraint"];
  if (constraint !== undefined && typeof constraint !== "string") {
    return false;
  }
  return true;
}

function getPostgresConstraintName(err: PostgresStructuredError): string | undefined {
  return err.constraint_name ?? err.constraint;
}

/**
 * Production-ready TX1 service with real single-transaction cross-schema atomicity,
 * concurrent advisory locking for idempotency, real monthly quota reservation, and safe replay.
 */
export class PostgresWorkspaceTx1Service {
  readonly #coordinator: WorkspaceCrossSchemaTransactionCoordinator;
  readonly #encryptionKey: Buffer;
  readonly #encryptionKeyVersion: string;
  readonly #fingerprintSecret: string;
  readonly #now: () => Date;

  constructor(deps: WorkspaceTx1ServiceDependencies) {
    if (!deps.coordinator) {
      throw new WorkspaceConversationValidationError("coordinator_required");
    }
    if (
      !deps.encryptionKey ||
      !Buffer.isBuffer(deps.encryptionKey) ||
      deps.encryptionKey.length !== WORKSPACE_MESSAGE_KEY_BYTES
    ) {
      throw new WorkspaceEncryptionError("KEY_INVALID", "encryption_key_invalid");
    }
    if (
      !deps.encryptionKeyVersion ||
      typeof deps.encryptionKeyVersion !== "string" ||
      deps.encryptionKeyVersion.trim().length === 0
    ) {
      throw new WorkspaceEncryptionError("KEY_INVALID", "encryption_key_version_invalid");
    }
    if (
      !deps.fingerprintSecret ||
      typeof deps.fingerprintSecret !== "string" ||
      deps.fingerprintSecret.length < MIN_FINGERPRINT_SECRET_LENGTH
    ) {
      throw new WorkspaceConversationValidationError(
        `fingerprint_secret_must_have_at_least_${MIN_FINGERPRINT_SECRET_LENGTH}_characters`
      );
    }

    this.#coordinator = deps.coordinator;
    this.#encryptionKey = deps.encryptionKey;
    this.#encryptionKeyVersion = deps.encryptionKeyVersion;
    this.#fingerprintSecret = deps.fingerprintSecret;
    this.#now = deps.now ?? (() => new Date());
  }

  async executeTx1(
    subjectId: string,
    rawInput: unknown
  ): Promise<WorkspaceTx1ExecutionResult> {
    if (!subjectId || typeof subjectId !== "string" || subjectId.trim().length === 0) {
      throw new WorkspaceConversationValidationError("subject_id_invalid");
    }

    const parseResult = workspaceConversationInputSchema.safeParse(rawInput);
    if (!parseResult.success) {
      const firstIssue = parseResult.error.issues[0];
      throw new WorkspaceConversationValidationError(
        firstIssue?.message ?? "invalid_conversation_input"
      );
    }
    const input: WorkspaceConversationInput = parseResult.data;

    const fingerprint = computeWorkspaceRequestFingerprint({
      subjectId,
      conversationId: input.conversationId,
      messageText: input.messageText,
      secret: this.#fingerprintSecret,
    });

    try {
      return await this.#coordinator.withTransaction(async (tx) => {
        // Step 0: Global Transactional Advisory Lock for Concurrent Idempotency
        // Serializes concurrent attempts on the exact same (subject_id, idempotency_key).
        // Released automatically on COMMIT or ROLLBACK.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(
            hashtext('buholex_tx1_idempotency'),
            hashtext(${subjectId} || ':' || ${input.idempotencyKey})
          )`
        );

        // Step 1: Idempotency Pre-Check
        const existingOps = await tx
          .select({
            id: analysisOperations.id,
            status: analysisOperations.status,
            userQuotaStatus: analysisOperations.userQuotaStatus,
            requestFingerprint: analysisOperations.requestFingerprint,
          })
          .from(analysisOperations)
          .where(
            and(
              eq(analysisOperations.subjectId, subjectId),
              eq(analysisOperations.idempotencyKey, input.idempotencyKey)
            )
          )
          .limit(1);

        const existingOp = existingOps[0];
        if (existingOp) {
          // Verify Fingerprint Match
          if (existingOp.requestFingerprint !== fingerprint) {
            throw new WorkspaceConversationIdempotencyConflictError(existingOp.id);
          }

          // Idempotent Replay: recover existing user message
          const existingMsgs = await tx
            .select({
              id: workspaceMessages.id,
              conversationId: workspaceMessages.conversationId,
              turnSequence: workspaceMessages.turnSequence,
              lifecycleStatus: workspaceMessages.lifecycleStatus,
            })
            .from(workspaceMessages)
            .where(
              and(
                eq(workspaceMessages.subjectId, subjectId),
                eq(workspaceMessages.operationId, existingOp.id),
                eq(workspaceMessages.messageRole, "user")
              )
            )
            .limit(1);

          const existingMsg = existingMsgs[0];
          if (!existingMsg) {
            // Elimination of artificial fallbacks: fail closed with typed consistency error
            throw new WorkspaceConversationConsistencyError(
              existingOp.id,
              "operation_message_unlinked"
            );
          }

          if (existingMsg.conversationId !== input.conversationId) {
            throw new WorkspaceConversationIdempotencyConflictError(existingOp.id);
          }

          if (
            !isHermesOperationStatus(existingOp.status) ||
            !isHermesUserQuotaStatus(existingOp.userQuotaStatus)
          ) {
            throw new WorkspaceConversationConsistencyError(
              existingOp.id,
              "operation_status_invalid"
            );
          }

          // Verify conversation and parent project (when scope_kind = 'project') are owned and active
          // before returning any replay that exposes content or enables operational continuation.
          const replayConvs = await tx
            .select({
              id: workspaceConversations.id,
              scopeKind: workspaceConversations.scopeKind,
              projectId: workspaceConversations.projectId,
              lifecycleStatus: workspaceConversations.lifecycleStatus,
            })
            .from(workspaceConversations)
            .where(
              and(
                eq(workspaceConversations.id, input.conversationId),
                eq(workspaceConversations.subjectId, subjectId)
              )
            )
            .for("update");

          const replayConv = replayConvs[0];
          if (!replayConv) {
            throw new WorkspaceConversationOwnershipError(
              "conversation_not_found_or_unauthorized"
            );
          }

          if (replayConv.scopeKind === "general") {
            if (replayConv.projectId !== null) {
              throw new WorkspaceConversationConsistencyError(
                existingOp.id,
                "invalid_general_conversation_scope"
              );
            }
          } else if (replayConv.scopeKind === "project") {
            if (!replayConv.projectId) {
              throw new WorkspaceConversationConsistencyError(
                existingOp.id,
                "invalid_project_conversation_scope"
              );
            }
            const replayProjects = await tx
              .select({
                id: workspaceProjects.id,
                lifecycleStatus: workspaceProjects.lifecycleStatus,
              })
              .from(workspaceProjects)
              .where(
                and(
                  eq(workspaceProjects.id, replayConv.projectId),
                  eq(workspaceProjects.subjectId, subjectId)
                )
              )
              .limit(1);

            const replayProject = replayProjects[0];
            if (!replayProject) {
              throw new WorkspaceConversationOwnershipError(
                "conversation_not_found_or_unauthorized"
              );
            }
            if (replayProject.lifecycleStatus !== "active") {
              throw new WorkspaceConversationOwnershipError("conversation_inactive");
            }
          } else {
            throw new WorkspaceConversationConsistencyError(
              existingOp.id,
              "invalid_conversation_scope_kind"
            );
          }

          if (
            replayConv.lifecycleStatus !== "active" ||
            existingMsg.lifecycleStatus !== "active"
          ) {
            throw new WorkspaceConversationOwnershipError("conversation_inactive");
          }

          const isCompleted =
            existingOp.status === "completed_success" ||
            existingOp.status === "completed_validation_failure" ||
            existingOp.status === "completed_grounding_failure";

          return {
            kind: isCompleted ? "replay_completed" : "replay_in_flight",
            operationId: existingOp.id,
            messageId: existingMsg.id,
            turnSequence: existingMsg.turnSequence,
            status: existingOp.status,
            userQuotaStatus: existingOp.userQuotaStatus,
            platformCostStatus: "none",
          };
        }

        // Step 2: Conversation Ownership, Parent Project Guard & Serialization Lock (FOR UPDATE)
        const lockedConvs = await tx
          .select({
            id: workspaceConversations.id,
            scopeKind: workspaceConversations.scopeKind,
            projectId: workspaceConversations.projectId,
            lastTurnSequence: workspaceConversations.lastTurnSequence,
            lifecycleStatus: workspaceConversations.lifecycleStatus,
          })
          .from(workspaceConversations)
          .where(
            and(
              eq(workspaceConversations.id, input.conversationId),
              eq(workspaceConversations.subjectId, subjectId)
            )
          )
          .for("update");

        const conversation = lockedConvs[0];
        if (!conversation) {
          throw new WorkspaceConversationOwnershipError(
            "conversation_not_found_or_unauthorized"
          );
        }

        if (conversation.scopeKind === "general") {
          if (conversation.projectId !== null) {
            throw new WorkspaceConversationOwnershipError(
              "conversation_not_found_or_unauthorized"
            );
          }
        } else if (conversation.scopeKind === "project") {
          if (!conversation.projectId) {
            throw new WorkspaceConversationOwnershipError(
              "conversation_not_found_or_unauthorized"
            );
          }
          const parentProjects = await tx
            .select({
              id: workspaceProjects.id,
              lifecycleStatus: workspaceProjects.lifecycleStatus,
            })
            .from(workspaceProjects)
            .where(
              and(
                eq(workspaceProjects.id, conversation.projectId),
                eq(workspaceProjects.subjectId, subjectId)
              )
            )
            .limit(1);

          const parentProject = parentProjects[0];
          if (!parentProject) {
            throw new WorkspaceConversationOwnershipError(
              "conversation_not_found_or_unauthorized"
            );
          }
          if (parentProject.lifecycleStatus !== "active") {
            throw new WorkspaceConversationOwnershipError("conversation_inactive");
          }
        } else {
          throw new WorkspaceConversationOwnershipError(
            "conversation_not_found_or_unauthorized"
          );
        }

        if (conversation.lifecycleStatus !== "active") {
          throw new WorkspaceConversationOwnershipError("conversation_inactive");
        }

        const nextTurnSequence = conversation.lastTurnSequence + 1;

        // Step 3: Entitlement Verification & Quota Period Determination
        const entitlements = await tx
          .select({
            planTier: subjectEntitlements.planTier,
            status: subjectEntitlements.status,
            monthlyQuota: subjectEntitlements.monthlyQuota,
            periodStart: subjectEntitlements.periodStart,
            periodEnd: subjectEntitlements.periodEnd,
          })
          .from(subjectEntitlements)
          .where(eq(subjectEntitlements.subjectId, subjectId))
          .limit(1);

        const entitlement = entitlements[0];
        if (!entitlement) {
          throw new WorkspaceConversationEntitlementError(
            "feature_not_entitled",
            "subject_not_entitled"
          );
        }

        if (entitlement.status !== "active") {
          throw new WorkspaceConversationEntitlementError(
            "account_inactive",
            "subject_account_inactive"
          );
        }

        const referenceNow = this.#now();
        if (
          referenceNow.getTime() < entitlement.periodStart.getTime() ||
          referenceNow.getTime() >= entitlement.periodEnd.getTime()
        ) {
          throw new WorkspaceConversationEntitlementError(
            "entitlement_not_current",
            "subject_entitlement_not_current"
          );
        }

        if (
          !Number.isInteger(entitlement.monthlyQuota) ||
          entitlement.monthlyQuota < 0
        ) {
          throw new WorkspaceConversationEntitlementError(
            "quota_configuration_invalid",
            "subject_quota_configuration_invalid"
          );
        }

        const periodStartIso = entitlement.periodStart.toISOString();
        const periodEndIso = entitlement.periodEnd.toISOString();

        // Step 4: Atomic Technical Quota Reservation on subject_quota_usage
        // Reserves 1 unit atomically inside this single transaction.
        // If quota limit would be exceeded, 0 rows are returned and quota exhaustion is triggered.
        const quotaResult = await tx.execute<{ subject_id: string }>(
          sql`
          INSERT INTO "hermes_control"."subject_quota_usage" (
            "subject_id",
            "period_start",
            "period_end",
            "reserved_units",
            "committed_units",
            "pending_units",
            "updated_at"
          )
          SELECT
            ${subjectId}::uuid,
            ${periodStartIso}::timestamptz,
            ${periodEndIso}::timestamptz,
            1::integer,
            0,
            0,
            now()
          WHERE ${entitlement.monthlyQuota}::integer >= 1::integer
          ON CONFLICT ("subject_id", "period_start", "period_end")
          DO UPDATE SET
            "reserved_units" = "hermes_control"."subject_quota_usage"."reserved_units" + 1::integer,
            "updated_at" = now()
          WHERE
            "hermes_control"."subject_quota_usage"."reserved_units"
            + "hermes_control"."subject_quota_usage"."committed_units"
            + "hermes_control"."subject_quota_usage"."pending_units"
            + 1::integer
            <= ${entitlement.monthlyQuota}::integer
          RETURNING "subject_id";
          `
        );

        if (!Array.isArray(quotaResult) || quotaResult.length === 0) {
          throw new WorkspaceConversationQuotaExhaustedError(
            1,
            entitlement.monthlyQuota,
            "monthly_quota_exhausted"
          );
        }

        // Step 5: Server-side ID Generation
        const operationId = randomUUID();
        const messageId = randomUUID();

        // Step 6: AES-256-GCM Envelope Encryption with Contextual AAD
        const envelope = encryptWorkspaceMessagePayload({
          plaintext: input.messageText,
          key: this.#encryptionKey,
          keyVersion: this.#encryptionKeyVersion,
          aad: {
            subjectId,
            conversationId: input.conversationId,
            turnSequence: nextTurnSequence,
            messageRole: "user",
          },
        });

        const reservedExpiresAt = new Date(referenceNow.getTime() + 105000);

        // Step 7: Insert Hermes Control Operation
        await tx.insert(analysisOperations).values({
          id: operationId,
          subjectId,
          idempotencyKey: input.idempotencyKey,
          feature: WORKSPACE_CONVERSATION_FEATURE,
          requestFingerprint: fingerprint,
          recordId: null,
          recordVersion: null,
          status: "reserved",
          platformCostStatus: "none",
          userQuotaStatus: "reserved",
          units: 1,
          quotaPeriodStart: entitlement.periodStart,
          quotaPeriodEnd: entitlement.periodEnd,
          reservedExpiresAt,
        });

        // Step 8: Insert Workspace Encrypted Message
        await tx.insert(workspaceMessages).values({
          id: messageId,
          subjectId,
          conversationId: input.conversationId,
          turnSequence: nextTurnSequence,
          messageRole: "user",
          lifecycleStatus: "active",
          keyVersion: envelope.keyVersion,
          algorithm: envelope.algorithm,
          nonce: envelope.nonce,
          ciphertext: envelope.ciphertext,
          authTag: envelope.authTag,
          operationId,
        });

        // Step 9: Update Conversation Turn Sequence
        await tx
          .update(workspaceConversations)
          .set({
            lastTurnSequence: nextTurnSequence,
            updatedAt: referenceNow,
          })
          .where(
            and(
              eq(workspaceConversations.id, input.conversationId),
              eq(workspaceConversations.subjectId, subjectId)
            )
          );

        return {
          kind: "persisted",
          operationId,
          messageId,
          turnSequence: nextTurnSequence,
          status: "reserved",
          userQuotaStatus: "reserved",
          platformCostStatus: "none",
          quotaPeriodStart: entitlement.periodStart,
          quotaPeriodEnd: entitlement.periodEnd,
          createdAt: referenceNow,
        };
      });
    } catch (error) {
      const unwrapped =
        error instanceof WorkspaceCrossSchemaCoordinatorError
          ? error.causeError
          : error;

      if (
        unwrapped instanceof WorkspaceConversationValidationError ||
        unwrapped instanceof WorkspaceConversationOwnershipError ||
        unwrapped instanceof WorkspaceConversationIdempotencyConflictError ||
        unwrapped instanceof WorkspaceConversationConsistencyError ||
        unwrapped instanceof WorkspaceConversationQuotaExhaustedError ||
        unwrapped instanceof WorkspaceConversationEntitlementError
      ) {
        throw unwrapped;
      }

      if (isPostgresError(unwrapped) && unwrapped.code === "23505") {
        const constraintName = getPostgresConstraintName(unwrapped);
        if (constraintName === "analysis_operations_subject_idempotency_key_uniq") {
          throw new WorkspaceConversationIdempotencyConflictError(
            "unknown",
            "concurrent_idempotency_key_violation"
          );
        }
      }

      throw new WorkspaceTx1ExecutionError("tx1_execution_failed", error);
    }
  }
}
