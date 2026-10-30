/**
 * Workspace TX3 Orchestration Service
 * Governing: EVII-01B.3D / EVII-01B.3D-FIX-01
 *
 * Implements atomic, server-side persistent TX3 response finalization:
 * 1. Cryptographically verifies response authority token from TX2 dispatch.
 * 2. Validates and normalizes provider response through strict typed contracts (Zod).
 * 3. Serializes concurrent finalization attempts on the same operation via transactional advisory locks.
 * 4. Enforces 10 durable PostgreSQL preconditions fail-closed.
 * 5. Uses strictly validated PostgreSQL clock_timestamp() with zero fallback (fail-closed rollback).
 * 6. Persists AES-256-GCM encrypted assistant message with contextual AAD (subject, conversation, turn, role).
 * 7. Advances conversation turn sequence and prevents message collisions under row-level locks (FOR UPDATE).
 * 8. Executes single-transaction cross-schema coordination under workspace_coordinator_runtime:
 *    A. INSERT encrypted assistant message in workspace_private.messages.
 *    B. UPDATE workspace_private.conversations.last_turn_sequence.
 *    C. CAS transition of hermes_control.analysis_operations to completed_success.
 *    D. Captures technical quota: reserved -> committed in hermes_control.subject_quota_usage.
 *    E. Deletes the active concurrency lease from hermes_control.concurrency_leases.
 * 9. Single atomic COMMIT or complete joint ROLLBACK on any failure.
 * 10. Enforces idempotent replay and protects against replay on reconciled outcome_unknown operations.
 */

import { randomUUID } from "node:crypto";
import { eq, and, sql, gte } from "drizzle-orm";
import {
  analysisOperations,
  concurrencyLeases,
  subjectQuotaUsage,
} from "@/database/schema/hermes-control";
import {
  workspaceConversations,
  workspaceMessages,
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
  type WorkspaceTx3FinalizeInput,
  type WorkspaceTx3FinalizeResult,
  workspaceTx3FinalizeInputSchema,
  WorkspaceTx3ValidationError,
  WorkspaceTx3SecurityError,
  WorkspaceTx3ExecutionError,
  WorkspaceTx3ClockError,
  normalizeWorkspaceProviderResponse,
  verifyResponseAuthorityToken,
  parseAuthoritativeClockTimestamp,
  MIN_TX3_TOKEN_SECRET_LENGTH,
  serializeWorkspaceAssistantEnvelope,
} from "./workspace-tx3-types";
import { WORKSPACE_CONVERSATION_FEATURE } from "./workspace-tx2-types";
import type { WorkspaceTx2DispatchResult } from "./workspace-tx2-types";

export interface WorkspaceTx3ServiceDependencies {
  readonly coordinator: WorkspaceCrossSchemaTransactionCoordinator;
  readonly encryptionKey: Buffer;
  readonly encryptionKeyVersion: string;
  readonly tokenSecret: string;
  readonly now?: (() => Date) | undefined;
}

/**
 * Production-ready TX3 service with physical single-transaction cross-schema atomicity,
 * contextual AES-256-GCM encryption, technical quota capture, authoritative lease release,
 * and fail-closed PostgreSQL wall-clock verification.
 */
export class PostgresWorkspaceTx3Service {
  readonly #coordinator: WorkspaceCrossSchemaTransactionCoordinator;
  readonly #encryptionKey: Buffer;
  readonly #encryptionKeyVersion: string;
  readonly #tokenSecret: string;
  readonly #now: () => Date;

  constructor(deps: WorkspaceTx3ServiceDependencies) {
    if (!deps.coordinator) {
      throw new WorkspaceTx3ValidationError("coordinator_required");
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
      throw new WorkspaceEncryptionError(
        "KEY_INVALID",
        "encryption_key_version_invalid"
      );
    }
    if (
      !deps.tokenSecret ||
      typeof deps.tokenSecret !== "string" ||
      deps.tokenSecret.length < MIN_TX3_TOKEN_SECRET_LENGTH
    ) {
      throw new WorkspaceTx3SecurityError(
        `token_secret_must_have_at_least_${MIN_TX3_TOKEN_SECRET_LENGTH}_characters`
      );
    }

    this.#coordinator = deps.coordinator;
    this.#encryptionKey = deps.encryptionKey;
    this.#encryptionKeyVersion = deps.encryptionKeyVersion;
    this.#tokenSecret = deps.tokenSecret;
    this.#now = deps.now ?? (() => new Date());
  }

  /**
   * Finalizes an authorized, consumed conversational dispatch in a single atomic SQL transaction.
   */
  async finalizeResponse(
    rawInput: unknown
  ): Promise<WorkspaceTx3FinalizeResult> {
    const parseResult = workspaceTx3FinalizeInputSchema.safeParse(rawInput);
    if (!parseResult.success) {
      const firstIssue = parseResult.error.issues[0];
      throw new WorkspaceTx3ValidationError(
        firstIssue?.message ?? "invalid_finalize_input"
      );
    }
    const input: WorkspaceTx3FinalizeInput = parseResult.data;

    // I. Cryptographically verify response authority token from TX2 dispatch
    const isAuthorityValid = verifyResponseAuthorityToken({
      operationId: input.operationId,
      subjectId: input.subjectId,
      leaseId: input.leaseId,
      providerResponse: input.providerResponse,
      responseAuthorityToken: input.responseAuthorityToken,
      tokenSecret: this.#tokenSecret,
    });

    if (!isAuthorityValid) {
      return {
        kind: "response_invalid",
        operationId: input.operationId,
        reason: "response_authority_unauthorized",
      };
    }

    // IV. Validate and normalize provider response
    const normalized = normalizeWorkspaceProviderResponse(input.providerResponse);
    if (!normalized) {
      return {
        kind: "response_invalid",
        operationId: input.operationId,
        reason: "provider_response_validation_failed",
      };
    }

    try {
      return await this.#coordinator.withTransaction(async (tx) => {
        // Step 0: Transactional Advisory Lock on the operation to serialize concurrent calls
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(
            hashtext('buholex_tx3_finalization'),
            hashtext(${input.subjectId} || ':' || ${input.operationId})
          )`
        );

        // Step 1: Query and lock analysis_operations FOR UPDATE
        const opRows = await tx
          .select({
            id: analysisOperations.id,
            subjectId: analysisOperations.subjectId,
            feature: analysisOperations.feature,
            status: analysisOperations.status,
            platformCostStatus: analysisOperations.platformCostStatus,
            userQuotaStatus: analysisOperations.userQuotaStatus,
            units: analysisOperations.units,
            quotaPeriodStart: analysisOperations.quotaPeriodStart,
            quotaPeriodEnd: analysisOperations.quotaPeriodEnd,
            dispatchStartedAt: analysisOperations.dispatchStartedAt,
            dispatchConsumedAt: analysisOperations.dispatchConsumedAt,
          })
          .from(analysisOperations)
          .where(eq(analysisOperations.id, input.operationId))
          .for("update");

        if (opRows.length === 0) {
          return { kind: "not_found", operationId: input.operationId };
        }

        const op = opRows[0]!;

        // Precondition 2: Subject ownership
        if (op.subjectId !== input.subjectId) {
          return { kind: "owner_mismatch", operationId: input.operationId };
        }

        // Precondition 3: Feature match
        if (op.feature !== WORKSPACE_CONVERSATION_FEATURE) {
          return { kind: "feature_mismatch", operationId: input.operationId };
        }

        // Precondition 10 & IX: Idempotency Check
        if (op.status === "completed_success") {
          const existingMsgs = await tx
            .select({
              id: workspaceMessages.id,
              turnSequence: workspaceMessages.turnSequence,
            })
            .from(workspaceMessages)
            .where(
              and(
                eq(workspaceMessages.operationId, input.operationId),
                eq(workspaceMessages.subjectId, input.subjectId),
                eq(workspaceMessages.conversationId, input.conversationId),
                eq(workspaceMessages.messageRole, "assistant")
              )
            )
            .limit(1);

          if (existingMsgs.length > 0) {
            return {
              kind: "already_finalized",
              operationId: input.operationId,
              messageId: existingMsgs[0]!.id,
              turnSequence: existingMsgs[0]!.turnSequence,
              status: "completed_success",
              userQuotaStatus: "committed",
            };
          }

          return {
            kind: "consistency_failure",
            operationId: input.operationId,
            reason: "operation_completed_without_assistant_message",
          };
        }

        // Precondition 4 & X: Status check
        if (op.status !== "provider_dispatch_started") {
          return {
            kind: "consistency_failure",
            operationId: input.operationId,
            reason: "operation_not_in_dispatch_started",
          };
        }

        // Precondition 5: Dispatch must have been durably consumed
        if (op.dispatchConsumedAt === null) {
          return {
            kind: "consistency_failure",
            operationId: input.operationId,
            reason: "dispatch_not_consumed",
          };
        }

        // Precondition 6: User message linked to operation
        const userMsgs = await tx
          .select({
            id: workspaceMessages.id,
            turnSequence: workspaceMessages.turnSequence,
            conversationId: workspaceMessages.conversationId,
          })
          .from(workspaceMessages)
          .where(
            and(
              eq(workspaceMessages.operationId, input.operationId),
              eq(workspaceMessages.subjectId, input.subjectId),
              eq(workspaceMessages.messageRole, "user")
            )
          )
          .limit(1);

        if (userMsgs.length === 0) {
          return {
            kind: "consistency_failure",
            operationId: input.operationId,
            reason: "user_message_unlinked",
          };
        }

        const userMsg = userMsgs[0]!;
        if (userMsg.conversationId !== input.conversationId) {
          return {
            kind: "consistency_failure",
            operationId: input.operationId,
            reason: "conversation_mismatch",
          };
        }

        // Precondition 7 & VI: Conversation ownership & row lock FOR UPDATE
        const convRows = await tx
          .select({
            id: workspaceConversations.id,
            lastTurnSequence: workspaceConversations.lastTurnSequence,
            lifecycleStatus: workspaceConversations.lifecycleStatus,
          })
          .from(workspaceConversations)
          .where(
            and(
              eq(workspaceConversations.id, input.conversationId),
              eq(workspaceConversations.subjectId, input.subjectId)
            )
          )
          .for("update");

        if (convRows.length === 0) {
          return {
            kind: "consistency_failure",
            operationId: input.operationId,
            reason: "conversation_not_found_or_unauthorized",
          };
        }

        const conv = convRows[0]!;
        if (conv.lifecycleStatus !== "active") {
          return {
            kind: "consistency_failure",
            operationId: input.operationId,
            reason: "conversation_not_found_or_inactive",
          };
        }

        // Precondition 9 & XII: Concurrency lease verification and row lock FOR UPDATE
        const leaseRows = await tx
          .select({
            leaseId: concurrencyLeases.leaseId,
            expiresAt: concurrencyLeases.expiresAt,
          })
          .from(concurrencyLeases)
          .where(
            and(
              eq(concurrencyLeases.leaseId, input.leaseId),
              eq(concurrencyLeases.operationId, input.operationId),
              eq(concurrencyLeases.subjectId, input.subjectId)
            )
          )
          .for("update");

        if (leaseRows.length === 0) {
          return {
            kind: "lease_authority_lost",
            operationId: input.operationId,
            reason: "lease_not_found_or_mismatched",
          };
        }

        const lease = leaseRows[0]!;

        // Authoritative PostgreSQL real clock timestamp (strict fail-closed, zero node fallbacks)
        const clockRows = await tx.execute(sql`SELECT clock_timestamp() AS now`);
        const authorityNow = parseAuthoritativeClockTimestamp(clockRows);

        if (lease.expiresAt.getTime() <= authorityNow.getTime()) {
          return {
            kind: "lease_authority_lost",
            operationId: input.operationId,
            reason: "lease_expired",
          };
        }

        // Step VI: Conversational Turn Sequence ordering
        const assistantTurnSequence = conv.lastTurnSequence + 1;
        if (assistantTurnSequence <= userMsg.turnSequence) {
          return {
            kind: "consistency_failure",
            operationId: input.operationId,
            reason: "turn_sequence_inconsistency",
          };
        }

        // Step V: Contextual AES-256-GCM Envelope Encryption (Versioned Structured Response)
        const serializedPayload = serializeWorkspaceAssistantEnvelope(normalized);
        const envelope = encryptWorkspaceMessagePayload({
          plaintext: serializedPayload,
          key: this.#encryptionKey,
          keyVersion: this.#encryptionKeyVersion,
          aad: {
            subjectId: input.subjectId,
            conversationId: input.conversationId,
            turnSequence: assistantTurnSequence,
            messageRole: "assistant",
          },
        });

        // VII. ATOMIC MUTATIONS WITHIN SINGLE TRANSACTION

        // VII.A: Insert encrypted assistant message
        const assistantMessageId = randomUUID();
        await tx.insert(workspaceMessages).values({
          id: assistantMessageId,
          subjectId: input.subjectId,
          conversationId: input.conversationId,
          turnSequence: assistantTurnSequence,
          messageRole: "assistant",
          lifecycleStatus: "active",
          keyVersion: envelope.keyVersion,
          algorithm: envelope.algorithm,
          nonce: envelope.nonce,
          ciphertext: envelope.ciphertext,
          authTag: envelope.authTag,
          operationId: input.operationId,
          createdAt: authorityNow,
          updatedAt: authorityNow,
        });

        // VII.B: Update conversation turn sequence
        await tx
          .update(workspaceConversations)
          .set({
            lastTurnSequence: assistantTurnSequence,
            updatedAt: authorityNow,
          })
          .where(
            and(
              eq(workspaceConversations.id, input.conversationId),
              eq(workspaceConversations.subjectId, input.subjectId)
            )
          );

        // VII.C: CAS transition of analysis_operations to completed_success
        const opUpdateRes = await tx
          .update(analysisOperations)
          .set({
            status: "completed_success",
            userQuotaStatus: "committed",
            platformCostStatus: "assumed_incurred",
            completedAt: authorityNow,
            updatedAt: authorityNow,
          })
          .where(
            and(
              eq(analysisOperations.id, input.operationId),
              eq(analysisOperations.subjectId, input.subjectId),
              eq(analysisOperations.feature, WORKSPACE_CONVERSATION_FEATURE),
              eq(analysisOperations.status, "provider_dispatch_started"),
              eq(analysisOperations.userQuotaStatus, "reserved"),
              eq(analysisOperations.platformCostStatus, "indeterminate"),
              sql`${analysisOperations.dispatchConsumedAt} IS NOT NULL`
            )
          )
          .returning({ id: analysisOperations.id });

        if (opUpdateRes.length !== 1) {
          throw new WorkspaceTx3ExecutionError("operation_cas_transition_failed");
        }

        // VII.D & VII.E: Capture technical quota units (reserved -> committed)
        const quotaUpdateRes = await tx
          .update(subjectQuotaUsage)
          .set({
            reservedUnits: sql`${subjectQuotaUsage.reservedUnits} - ${op.units}`,
            committedUnits: sql`${subjectQuotaUsage.committedUnits} + ${op.units}`,
            updatedAt: authorityNow,
          })
          .where(
            and(
              eq(subjectQuotaUsage.subjectId, input.subjectId),
              eq(subjectQuotaUsage.periodStart, op.quotaPeriodStart),
              eq(subjectQuotaUsage.periodEnd, op.quotaPeriodEnd),
              gte(subjectQuotaUsage.reservedUnits, op.units)
            )
          )
          .returning({ subjectId: subjectQuotaUsage.subjectId });

        if (quotaUpdateRes.length !== 1) {
          throw new WorkspaceTx3ExecutionError("quota_aggregate_mutation_failed");
        }

        // VII.F & XII: Controlled concurrency lease release
        const leaseDeleteRes = await tx
          .delete(concurrencyLeases)
          .where(
            and(
              eq(concurrencyLeases.leaseId, input.leaseId),
              eq(concurrencyLeases.operationId, input.operationId),
              eq(concurrencyLeases.subjectId, input.subjectId)
            )
          )
          .returning({ leaseId: concurrencyLeases.leaseId });

        if (leaseDeleteRes.length !== 1) {
          throw new WorkspaceTx3ExecutionError("lease_release_failed");
        }

        return {
          kind: "finalized",
          operationId: input.operationId,
          subjectId: input.subjectId,
          conversationId: input.conversationId,
          messageId: assistantMessageId,
          turnSequence: assistantTurnSequence,
          status: "completed_success",
          userQuotaStatus: "committed",
          platformCostStatus: "assumed_incurred",
          leaseId: input.leaseId,
          leaseReleased: true,
          normalizedResponse: normalized,
          completedAt: authorityNow,
        };
      });
    } catch (error) {
      const unwrapped =
        error instanceof WorkspaceCrossSchemaCoordinatorError
          ? error.causeError
          : error;

      if (
        unwrapped instanceof WorkspaceTx3ValidationError ||
        unwrapped instanceof WorkspaceTx3SecurityError ||
        unwrapped instanceof WorkspaceTx3ClockError ||
        unwrapped instanceof WorkspaceTx3ExecutionError
      ) {
        throw unwrapped;
      }

      throw new WorkspaceTx3ExecutionError("tx3_execution_failed", error);
    }
  }
}

/**
 * Authoritative internal bridge connecting TX2 successful dispatch to TX3 atomic finalization (EVII-01B.3D-FIX-01).
 * Preserves at-most-once provider dispatch: if TX3 finalization fails, no redispatch is made.
 */
export async function executeTx3FromTx2Result(
  tx3Service: PostgresWorkspaceTx3Service,
  tx2Result: WorkspaceTx2DispatchResult,
  context: {
    subjectId: string;
    conversationId: string;
  }
): Promise<WorkspaceTx3FinalizeResult> {
  if (tx2Result.kind !== "dispatch_completed") {
    return {
      kind: "consistency_failure",
      operationId:
        "operationId" in tx2Result && tx2Result.operationId
          ? tx2Result.operationId
          : "unknown",
      reason: `tx2_not_completed:${tx2Result.kind}`,
    };
  }

  if (tx2Result.subjectId !== context.subjectId) {
    return {
      kind: "owner_mismatch",
      operationId: tx2Result.operationId,
    };
  }

  return await tx3Service.finalizeResponse({
    operationId: tx2Result.operationId,
    subjectId: context.subjectId,
    leaseId: tx2Result.leaseId,
    conversationId: context.conversationId,
    responseAuthorityToken: tx2Result.responseAuthorityToken,
    providerResponse: tx2Result.providerResponse,
  });
}
