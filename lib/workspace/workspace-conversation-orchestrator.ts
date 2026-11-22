/**
 * Workspace Conversation Orchestrator Service
 * Governing: EVII-01B.3E
 *
 * Implements the end-to-end operational pipeline connecting TX1 -> TX2 -> TX3:
 * 1. Authenticated Subject verification (server-derived, non-spoofable).
 * 2. Conversation & Message validation.
 * 3. Idempotent TX1 user message persistence & quota reservation.
 * 4. Owner-scoped authorized context retrieval with AES-256-GCM authenticated decryption.
 * 5. Deterministic context sliding-window truncation preserving current message.
 * 6. Typed provider payload construction without credentials or arbitrary overrides.
 * 7. Durable TX2 CAS lease authorization & outside-transaction provider dispatch.
 * 8. At-most-once provider dispatch preservation across replays and errors.
 * 9. Cryptographically verified TX2 -> TX3 transmission.
 * 10. Atomic TX3 response persistence, quota commitment, and lease release.
 * 11. Controlled fail-closed outcome handling without state leakage or double dispatch.
 */

import { eq, and, lt, asc } from "drizzle-orm";
import {
  workspaceConversations,
  workspaceMessages,
  workspaceProjects,
} from "@/database/schema/workspace-private";
import { analysisOperations } from "@/database/schema/hermes-control";
import {
  decryptWorkspaceMessagePayload,
  WORKSPACE_MESSAGE_KEY_BYTES,
  WorkspaceEncryptionError,
} from "@/lib/security/workspace-message-encryption";
import {
  type WorkspaceCrossSchemaTransactionCoordinator,
  WorkspaceCrossSchemaCoordinatorError,
} from "./workspace-cross-schema-coordinator";
import { PostgresWorkspaceTx1Service } from "./workspace-tx1-service";
import { PostgresWorkspaceTx2Service } from "./workspace-tx2-service";
import {
  PostgresWorkspaceTx3Service,
  executeTx3FromTx2Result,
} from "./workspace-tx3-service";
import {
  type WorkspaceConversationOrchestratorResult,
  type WorkspaceConversationOrchestratorInput,
  type WorkspaceConversationContextLimits,
  type WorkspaceConversationLoadedContext,
  type WorkspaceConversationHistoryMessage,
  type WorkspaceConversationProviderPayload,
  DEFAULT_CONTEXT_LIMITS,
  workspaceConversationOrchestratorInputSchema,
  WorkspaceConversationOrchestratorError,
  WorkspaceConversationContextError,
  parsePersistedAssistantPayload,
  type WorkspaceAssistantResponseContent,
  type WorkspaceOrchestratorResponseContent,
} from "./workspace-conversation-orchestrator-types";
import {
  reconcileCitationsWithEvidence,
} from "./workspace-jurisprudence-reconciliation";
import {
  WorkspaceConversationOwnershipError,
  WorkspaceConversationIdempotencyConflictError,
  WorkspaceConversationQuotaExhaustedError,
  WorkspaceConversationEntitlementError,
  WorkspaceConversationValidationError,
  WORKSPACE_CONVERSATION_FEATURE,
  type WorkspaceTx1ExecutionResult,
} from "./workspace-conversation-types";
import type {
  JurisprudencePublicEvidencePort,
  JurisprudencePublicEvidenceItem,
} from "@/types/jurisprudence-evidence";
import { extractEvidenceSearchQuery } from "./workspace-conversation-query-extractor";

export interface WorkspaceConversationOrchestratorDependencies {
  readonly tx1Service: PostgresWorkspaceTx1Service;
  readonly tx2Service: PostgresWorkspaceTx2Service;
  readonly tx3Service: PostgresWorkspaceTx3Service;
  readonly coordinator: WorkspaceCrossSchemaTransactionCoordinator;
  readonly encryptionKey: Buffer;
  readonly encryptionKeyVersion: string;
  readonly contextLimits?: WorkspaceConversationContextLimits | undefined;
  readonly now?: (() => Date) | undefined;
  readonly onReplayLocked?: (() => Promise<void> | void) | undefined;
  readonly evidencePort?: JurisprudencePublicEvidencePort | undefined;
  readonly isKillSwitchActive?: (() => boolean) | undefined;
  readonly killSwitch?: boolean | (() => boolean) | undefined;
}

interface ResolvedContextLimits {
  readonly maxHistoryMessages: number;
  readonly maxContextCharacters: number;
}

export class PostgresWorkspaceConversationOrchestrator {
  readonly #tx1Service: PostgresWorkspaceTx1Service;
  readonly #tx2Service: PostgresWorkspaceTx2Service;
  readonly #tx3Service: PostgresWorkspaceTx3Service;
  readonly #coordinator: WorkspaceCrossSchemaTransactionCoordinator;
  readonly #encryptionKey: Buffer;
  readonly #encryptionKeyVersion: string;
  readonly #contextLimits: ResolvedContextLimits;
  readonly #now: () => Date;
  readonly #onReplayLocked?: (() => Promise<void> | void) | undefined;
  readonly #evidencePort?: JurisprudencePublicEvidencePort | undefined;
  readonly #isKillSwitchActive: () => boolean;

  constructor(deps: WorkspaceConversationOrchestratorDependencies) {
    if (!deps.tx1Service) {
      throw new WorkspaceConversationOrchestratorError("tx1_service_required");
    }
    if (!deps.tx2Service) {
      throw new WorkspaceConversationOrchestratorError("tx2_service_required");
    }
    if (!deps.tx3Service) {
      throw new WorkspaceConversationOrchestratorError("tx3_service_required");
    }
    if (!deps.coordinator) {
      throw new WorkspaceConversationOrchestratorError("coordinator_required");
    }
    if (
      !deps.encryptionKey ||
      !Buffer.isBuffer(deps.encryptionKey) ||
      deps.encryptionKey.length !== WORKSPACE_MESSAGE_KEY_BYTES
    ) {
      throw new WorkspaceEncryptionError(
        "KEY_INVALID",
        "encryption_key_invalid"
      );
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

    this.#tx1Service = deps.tx1Service;
    this.#tx2Service = deps.tx2Service;
    this.#tx3Service = deps.tx3Service;
    this.#coordinator = deps.coordinator;
    this.#encryptionKey = deps.encryptionKey;
    this.#encryptionKeyVersion = deps.encryptionKeyVersion;
    this.#contextLimits = {
      maxHistoryMessages:
        deps.contextLimits?.maxHistoryMessages ??
        DEFAULT_CONTEXT_LIMITS.maxHistoryMessages,
      maxContextCharacters:
        deps.contextLimits?.maxContextCharacters ??
        DEFAULT_CONTEXT_LIMITS.maxContextCharacters,
    };
    this.#now = deps.now ?? (() => new Date());
    this.#onReplayLocked = deps.onReplayLocked;
    this.#evidencePort = deps.evidencePort;
    if (typeof deps.isKillSwitchActive === "function") {
      this.#isKillSwitchActive = deps.isKillSwitchActive;
    } else if (typeof deps.killSwitch === "function") {
      this.#isKillSwitchActive = deps.killSwitch;
    } else if (typeof deps.killSwitch === "boolean") {
      const fixed = deps.killSwitch;
      this.#isKillSwitchActive = () => fixed;
    } else {
      this.#isKillSwitchActive = () => false;
    }
  }

  /**
   * Recovers authorized past conversation history in chronological order.
   * Authenticates context owner, verifies cryptographic authenticity with AES-256-GCM,
   * and applies deterministic truncation.
   */
  async loadAuthorizedContext(
    subjectId: string,
    conversationId: string,
    currentTurnSequence: number
  ): Promise<WorkspaceConversationLoadedContext> {
    const maxHistoryMessages = this.#contextLimits.maxHistoryMessages;
    const maxContextCharacters = this.#contextLimits.maxContextCharacters;
    const encryptionKey = this.#encryptionKey;
    const encryptionKeyVersion = this.#encryptionKeyVersion;

    try {
      return await this.#coordinator.withTransaction(async (tx) => {
        // 1. Verify conversation ownership, lifecycle status, and parent project active state
        const convRows = await tx
          .select({
            id: workspaceConversations.id,
            scopeKind: workspaceConversations.scopeKind,
            projectId: workspaceConversations.projectId,
            lifecycleStatus: workspaceConversations.lifecycleStatus,
          })
          .from(workspaceConversations)
          .where(
            and(
              eq(workspaceConversations.id, conversationId),
              eq(workspaceConversations.subjectId, subjectId)
            )
          )
          .limit(1);

        const conv = convRows[0];
        if (!conv) {
          throw new WorkspaceConversationContextError(
            "conversation_not_found",
            "conversation_not_found_or_unauthorized"
          );
        }

        if (conv.scopeKind === "general") {
          if (conv.projectId !== null) {
            throw new WorkspaceConversationContextError(
              "conversation_not_found",
              "conversation_not_found_or_unauthorized"
            );
          }
        } else if (conv.scopeKind === "project") {
          if (!conv.projectId) {
            throw new WorkspaceConversationContextError(
              "conversation_not_found",
              "conversation_not_found_or_unauthorized"
            );
          }
          const projRows = await tx
            .select({
              id: workspaceProjects.id,
              lifecycleStatus: workspaceProjects.lifecycleStatus,
            })
            .from(workspaceProjects)
            .where(
              and(
                eq(workspaceProjects.id, conv.projectId),
                eq(workspaceProjects.subjectId, subjectId)
              )
            )
            .limit(1);

          const parentProject = projRows[0];
          if (!parentProject) {
            throw new WorkspaceConversationContextError(
              "conversation_not_found",
              "conversation_not_found_or_unauthorized"
            );
          }
          if (parentProject.lifecycleStatus !== "active") {
            throw new WorkspaceConversationContextError(
              "conversation_inactive",
              "conversation_inactive"
            );
          }
        } else {
          throw new WorkspaceConversationContextError(
            "conversation_not_found",
            "conversation_not_found_or_unauthorized"
          );
        }

        if (conv.lifecycleStatus !== "active") {
          throw new WorkspaceConversationContextError(
            "conversation_inactive",
            "conversation_inactive"
          );
        }

        // 2. Query prior active messages in ascending turn sequence
        const msgRows = await tx
          .select({
            id: workspaceMessages.id,
            turnSequence: workspaceMessages.turnSequence,
            messageRole: workspaceMessages.messageRole,
            keyVersion: workspaceMessages.keyVersion,
            algorithm: workspaceMessages.algorithm,
            nonce: workspaceMessages.nonce,
            ciphertext: workspaceMessages.ciphertext,
            authTag: workspaceMessages.authTag,
          })
          .from(workspaceMessages)
          .where(
            and(
              eq(workspaceMessages.conversationId, conversationId),
              eq(workspaceMessages.subjectId, subjectId),
              eq(workspaceMessages.lifecycleStatus, "active"),
              lt(workspaceMessages.turnSequence, currentTurnSequence)
            )
          )
          .orderBy(asc(workspaceMessages.turnSequence));

        // 3. Authenticated Decryption with AAD
        const allHistoryMessages: WorkspaceConversationHistoryMessage[] = [];
        for (const row of msgRows) {
          if (row.keyVersion !== encryptionKeyVersion) {
            throw new WorkspaceConversationContextError(
              "invalid_key_version",
              `unsupported_key_version:${row.keyVersion}`
            );
          }

          let decryptedText: string;
          try {
            decryptedText = decryptWorkspaceMessagePayload({
              envelope: {
                keyVersion: row.keyVersion,
                algorithm: row.algorithm,
                nonce: row.nonce,
                ciphertext: row.ciphertext,
                authTag: row.authTag,
              },
              key: encryptionKey,
              aad: {
                subjectId,
                conversationId,
                turnSequence: row.turnSequence,
                messageRole: row.messageRole,
              },
            });
          } catch (error) {
            throw new WorkspaceConversationContextError(
              "context_decryption_failed",
              error instanceof Error ? error.message : "decryption_failed"
            );
          }

          let messageContent = decryptedText;
          if (row.messageRole === "assistant") {
            try {
              messageContent =
                parsePersistedAssistantPayload(decryptedText).assistantText;
            } catch (error) {
              throw new WorkspaceConversationContextError(
                "context_decryption_failed",
                error instanceof Error ? error.message : "assistant_payload_parse_failed"
              );
            }
          }

          allHistoryMessages.push({
            turnSequence: row.turnSequence,
            role: row.messageRole,
            content: messageContent,
          });
        }

        const totalHistoryTurns = allHistoryMessages.length;

        // 4. Deterministic Truncation (Sliding Window on History)
        let keptMessages = [...allHistoryMessages];
        let truncated = false;

        // Truncate by message count limit
        if (keptMessages.length > maxHistoryMessages) {
          keptMessages = keptMessages.slice(-maxHistoryMessages);
          truncated = true;
        }

        // Truncate by character limit from oldest end
        let currentChars = keptMessages.reduce(
          (sum, m) => sum + m.content.length,
          0
        );
        while (
          currentChars > maxContextCharacters &&
          keptMessages.length > 0
        ) {
          const removed = keptMessages.shift();
          if (removed) {
            currentChars -= removed.content.length;
            truncated = true;
          }
        }

        return {
          history: keptMessages,
          totalHistoryTurns,
          contextCharacters: currentChars,
          truncated,
        };
      });
    } catch (error) {
      if (
        error instanceof WorkspaceCrossSchemaCoordinatorError &&
        error.causeError
      ) {
        throw error.causeError;
      }
      throw error;
    }
  }

  /**
   * Recovers and authenticates the owner-scoped user message persisted by TX1.
   * Strictly verifies messageId, operationId, subjectId, conversationId, role = user,
   * turnSequence, keyVersion, and AES-256-GCM contextual AAD.
   */
  async loadPersistedUserMessage(params: {
    readonly messageId: string;
    readonly operationId: string;
    readonly subjectId: string;
    readonly conversationId: string;
    readonly turnSequence: number;
  }): Promise<string> {
    const encryptionKey = this.#encryptionKey;
    const encryptionKeyVersion = this.#encryptionKeyVersion;

    try {
      return await this.#coordinator.withTransaction(async (tx) => {
        const convRows = await tx
          .select({
            id: workspaceConversations.id,
            scopeKind: workspaceConversations.scopeKind,
            projectId: workspaceConversations.projectId,
            lifecycleStatus: workspaceConversations.lifecycleStatus,
          })
          .from(workspaceConversations)
          .where(
            and(
              eq(workspaceConversations.id, params.conversationId),
              eq(workspaceConversations.subjectId, params.subjectId)
            )
          )
          .limit(1);

        const conv = convRows[0];
        if (!conv) {
          throw new WorkspaceConversationContextError(
            "conversation_not_found",
            "conversation_not_found_or_unauthorized"
          );
        }

        if (conv.scopeKind === "general") {
          if (conv.projectId !== null) {
            throw new WorkspaceConversationContextError(
              "conversation_not_found",
              "conversation_not_found_or_unauthorized"
            );
          }
        } else if (conv.scopeKind === "project") {
          if (!conv.projectId) {
            throw new WorkspaceConversationContextError(
              "conversation_not_found",
              "conversation_not_found_or_unauthorized"
            );
          }
          const projRows = await tx
            .select({
              id: workspaceProjects.id,
              lifecycleStatus: workspaceProjects.lifecycleStatus,
            })
            .from(workspaceProjects)
            .where(
              and(
                eq(workspaceProjects.id, conv.projectId),
                eq(workspaceProjects.subjectId, params.subjectId)
              )
            )
            .limit(1);

          const parentProject = projRows[0];
          if (!parentProject) {
            throw new WorkspaceConversationContextError(
              "conversation_not_found",
              "conversation_not_found_or_unauthorized"
            );
          }
          if (parentProject.lifecycleStatus !== "active") {
            throw new WorkspaceConversationContextError(
              "conversation_inactive",
              "conversation_inactive"
            );
          }
        } else {
          throw new WorkspaceConversationContextError(
            "conversation_not_found",
            "conversation_not_found_or_unauthorized"
          );
        }

        if (conv.lifecycleStatus !== "active") {
          throw new WorkspaceConversationContextError(
            "conversation_inactive",
            "conversation_inactive"
          );
        }

        const rows = await tx
          .select({
            id: workspaceMessages.id,
            operationId: workspaceMessages.operationId,
            subjectId: workspaceMessages.subjectId,
            conversationId: workspaceMessages.conversationId,
            turnSequence: workspaceMessages.turnSequence,
            messageRole: workspaceMessages.messageRole,
            lifecycleStatus: workspaceMessages.lifecycleStatus,
            keyVersion: workspaceMessages.keyVersion,
            algorithm: workspaceMessages.algorithm,
            nonce: workspaceMessages.nonce,
            ciphertext: workspaceMessages.ciphertext,
            authTag: workspaceMessages.authTag,
          })
          .from(workspaceMessages)
          .where(
            and(
              eq(workspaceMessages.id, params.messageId),
              eq(workspaceMessages.operationId, params.operationId),
              eq(workspaceMessages.subjectId, params.subjectId),
              eq(workspaceMessages.conversationId, params.conversationId),
              eq(workspaceMessages.messageRole, "user"),
              eq(workspaceMessages.turnSequence, params.turnSequence),
              eq(workspaceMessages.lifecycleStatus, "active")
            )
          )
          .limit(1);

        const msg = rows[0];
        if (!msg) {
          throw new WorkspaceConversationContextError(
            "persisted_message_not_found",
            "persisted_user_message_not_found_or_unauthorized"
          );
        }

        if (msg.keyVersion !== encryptionKeyVersion) {
          throw new WorkspaceConversationContextError(
            "invalid_key_version",
            `unsupported_key_version:${msg.keyVersion}`
          );
        }

        try {
          return decryptWorkspaceMessagePayload({
            envelope: {
              keyVersion: msg.keyVersion,
              algorithm: msg.algorithm,
              nonce: msg.nonce,
              ciphertext: msg.ciphertext,
              authTag: msg.authTag,
            },
            key: encryptionKey,
            aad: {
              subjectId: params.subjectId,
              conversationId: params.conversationId,
              turnSequence: params.turnSequence,
              messageRole: "user",
            },
          });
        } catch (error) {
          throw new WorkspaceConversationContextError(
            "context_decryption_failed",
            error instanceof Error
              ? error.message
              : "user_message_decryption_failed"
          );
        }
      });
    } catch (error) {
      if (
        error instanceof WorkspaceCrossSchemaCoordinatorError &&
        error.causeError
      ) {
        throw error.causeError;
      }
      throw error;
    }
  }

  /**
   * Executes the full conversational pipeline (TX1 -> TX2 -> TX3)
   * under distinct transactional boundaries and at-most-once guarantees.
   */
  async processConversationMessage(
    subjectId: string,
    rawInput: unknown
  ): Promise<WorkspaceConversationOrchestratorResult> {
    // I. Authenticated Subject & Input Validation
    if (
      !subjectId ||
      typeof subjectId !== "string" ||
      subjectId.trim().length === 0
    ) {
      return {
        kind: "unauthorized",
        reason: "subject_id_invalid",
      };
    }

    const parseResult =
      workspaceConversationOrchestratorInputSchema.safeParse(rawInput);
    if (!parseResult.success) {
      const firstIssue = parseResult.error.issues[0];
      return {
        kind: "invalid_input",
        reason: firstIssue?.message ?? "invalid_conversation_input",
      };
    }
    const input: WorkspaceConversationOrchestratorInput = parseResult.data;

    // I.5. Architectural Kill Switch Gate: Immediate, non-mutating cut-off prior to TX1 (Fail-Closed)
    let isKillSwitchActive = false;
    try {
      isKillSwitchActive = this.#isKillSwitchActive();
    } catch {
      // Fail-closed: callback error aborts execution safely before TX1
      return {
        kind: "control_unavailable",
        reason: "workspace_conversation_disabled",
      };
    }

    if (isKillSwitchActive) {
      return {
        kind: "control_unavailable",
        reason: "workspace_conversation_disabled",
      };
    }

    // II. TX1: Persist User Message & Quota Reservation
    let tx1Res: WorkspaceTx1ExecutionResult;
    try {
      tx1Res = await this.#tx1Service.executeTx1(subjectId, {
        conversationId: input.conversationId,
        messageText: input.messageText,
        idempotencyKey: input.idempotencyKey,
      });
    } catch (error) {
      if (error instanceof WorkspaceConversationOwnershipError) {
        if (error.message.includes("conversation_inactive")) {
          return {
            kind: "conversation_inactive",
            conversationId: input.conversationId,
          };
        }
        return {
          kind: "conversation_not_found",
          conversationId: input.conversationId,
        };
      }
      if (error instanceof WorkspaceConversationIdempotencyConflictError) {
        return {
          kind: "idempotency_conflict",
          existingOperationId: error.existingOperationId,
          reason: error.message,
        };
      }
      if (error instanceof WorkspaceConversationQuotaExhaustedError) {
        return {
          kind: "quota_exhausted",
          requestedUnits: error.requestedUnits,
          monthlyQuota: error.monthlyQuota,
          reason: error.message,
        };
      }
      if (error instanceof WorkspaceConversationEntitlementError) {
        return {
          kind: "unauthorized",
          reason: error.reason,
        };
      }
      if (error instanceof WorkspaceConversationValidationError) {
        return {
          kind: "invalid_input",
          reason: error.message,
        };
      }
      return {
        kind: "finalization_failed",
        operationId: "unknown",
        reason: error instanceof Error ? error.message : "tx1_execution_failed",
      };
    }

    // III. Idempotency & Replay State Evaluation
    if (tx1Res.kind === "replay_completed") {
      if (tx1Res.status === "completed_success") {
        return await this.#retrieveAndReturnFinalizedResponse({
          operationId: tx1Res.operationId,
          subjectId,
          conversationId: input.conversationId,
          userMessageId: tx1Res.messageId,
          userTurnSequence: tx1Res.turnSequence,
        });
      }
      return {
        kind: "conversation_completed",
        conversationId: input.conversationId,
        operationId: tx1Res.operationId,
        reason: `operation_already_completed:${tx1Res.status}`,
      };
    }

    if (tx1Res.kind === "replay_in_flight") {
      if (tx1Res.status === "completed_success") {
        return await this.#retrieveAndReturnFinalizedResponse({
          operationId: tx1Res.operationId,
          subjectId,
          conversationId: input.conversationId,
          userMessageId: tx1Res.messageId,
          userTurnSequence: tx1Res.turnSequence,
        });
      }
      if (tx1Res.status === "provider_dispatch_started") {
        return {
          kind: "provider_dispatch_already_started",
          operationId: tx1Res.operationId,
        };
      }
      if (tx1Res.status === "outcome_unknown") {
        return {
          kind: "provider_outcome_unknown",
          operationId: tx1Res.operationId,
          reason: "operation_outcome_uncertain",
        };
      }
      if (
        tx1Res.status === "released" ||
        tx1Res.status === "expired_before_dispatch"
      ) {
        return {
          kind: "finalization_failed",
          operationId: tx1Res.operationId,
          reason: `operation_${tx1Res.status}`,
        };
      }
      // tx1Res.status === "reserved": proceed with dispatch
    }

    // IV. Load Authorized Conversation Context
    let contextResult: WorkspaceConversationLoadedContext;
    try {
      contextResult = await this.loadAuthorizedContext(
        subjectId,
        input.conversationId,
        tx1Res.turnSequence
      );
    } catch (error) {
      if (error instanceof WorkspaceConversationContextError) {
        switch (error.code) {
          case "conversation_not_found":
            return {
              kind: "conversation_not_found",
              conversationId: input.conversationId,
            };
          case "conversation_inactive":
            return {
              kind: "conversation_inactive",
              conversationId: input.conversationId,
            };
          case "context_decryption_failed":
          case "invalid_key_version":
            return {
              kind: "response_invalid",
              operationId: tx1Res.operationId,
              reason: error.message,
            };
          case "unauthorized_access":
            return {
              kind: "unauthorized",
              reason: error.message,
            };
        }
      }
      return {
        kind: "finalization_failed",
        operationId: tx1Res.operationId,
        reason:
          error instanceof Error ? error.message : "context_loading_failed",
      };
    }

    // V. Load & Authenticate Persisted User Message from TX1 (Strictly Decrypted)
    let persistedUserText: string;
    try {
      persistedUserText = await this.loadPersistedUserMessage({
        messageId: tx1Res.messageId,
        operationId: tx1Res.operationId,
        subjectId,
        conversationId: input.conversationId,
        turnSequence: tx1Res.turnSequence,
      });
    } catch (error) {
      if (error instanceof WorkspaceConversationContextError) {
        if (
          error.code === "persisted_message_not_found" ||
          error.code === "conversation_not_found"
        ) {
          return {
            kind: "conversation_not_found",
            conversationId: input.conversationId,
          };
        }
        if (error.code === "conversation_inactive") {
          return {
            kind: "conversation_inactive",
            conversationId: input.conversationId,
          };
        }
        if (
          error.code === "context_decryption_failed" ||
          error.code === "invalid_key_version"
        ) {
          return {
            kind: "response_invalid",
            operationId: tx1Res.operationId,
            reason: error.message,
          };
        }
      }
      return {
        kind: "finalization_failed",
        operationId: tx1Res.operationId,
        reason:
          error instanceof Error
            ? error.message
            : "persisted_user_message_load_failed",
      };
    }

    // V.B. Bounded Public Jurisprudence Evidence Retrieval Hook (Pre-TX2, Non-transactional, Graceful Degradation)
    let retrievedEvidence: readonly JurisprudencePublicEvidenceItem[] | undefined = undefined;
    let evidenceStatus:
      | "success"
      | "empty"
      | "invalid_query"
      | "read_unavailable"
      | "error"
      | undefined = undefined;
    let evidenceCount: number | undefined = undefined;

    if (this.#evidencePort) {
      const extractedQuery = extractEvidenceSearchQuery(persistedUserText);
      if (!extractedQuery) {
        evidenceStatus = "invalid_query";
      } else {
        try {
          const outcome = await this.#evidencePort.searchEvidence({
            text: extractedQuery,
            maxResults: 3,
          });

          switch (outcome.status) {
            case "success":
              retrievedEvidence = outcome.items;
              evidenceStatus = "success";
              evidenceCount = outcome.items.length;
              break;
            case "empty":
              retrievedEvidence = [];
              evidenceStatus = "empty";
              evidenceCount = 0;
              break;
            case "invalid_query":
              evidenceStatus = "invalid_query";
              break;
            case "read_unavailable":
              evidenceStatus = "read_unavailable";
              break;
          }
        } catch {
          evidenceStatus = "error";
        }
      }
    }

    // VI. Build Typed Provider Payload
    const providerPayload: WorkspaceConversationProviderPayload = {
      operation: {
        operationId: tx1Res.operationId,
        subjectId,
        conversationId: input.conversationId,
        turnSequence: tx1Res.turnSequence,
      },
      history: contextResult.history,
      currentMessage: {
        role: "user",
        content: persistedUserText,
        turnSequence: tx1Res.turnSequence,
      },
      config: input.config ?? {},
      metadata: {
        feature: "workspace_conversation",
        totalHistoryTurns: contextResult.totalHistoryTurns,
        contextCharacters: contextResult.contextCharacters,
        truncated: contextResult.truncated,
        ...(evidenceStatus !== undefined ? { evidenceStatus } : {}),
        ...(evidenceCount !== undefined ? { evidenceCount } : {}),
      },
      ...(retrievedEvidence !== undefined ? { evidence: retrievedEvidence } : {}),
    };

    // VII. TX2: Atomic Lease Acquisition & Dispatch
    const authRes = await this.#tx2Service.authorizeDispatch({
      subjectId,
      operationId: tx1Res.operationId,
    });

    if (authRes.kind !== "authorized") {
      switch (authRes.kind) {
        case "already_finalized":
          return await this.#retrieveAndReturnFinalizedResponse({
            operationId: tx1Res.operationId,
            subjectId,
            conversationId: input.conversationId,
            userMessageId: tx1Res.messageId,
            userTurnSequence: tx1Res.turnSequence,
          });
        case "already_started":
          return {
            kind: "provider_dispatch_already_started",
            operationId: tx1Res.operationId,
          };
        case "subject_concurrency_conflict":
        case "concurrency_capacity_exceeded":
          return {
            kind: "subject_concurrency_conflict",
            operationId: tx1Res.operationId,
          };
        case "daily_limit_exhausted":
          return {
            kind: "provider_daily_limit_exhausted",
            operationId: tx1Res.operationId,
          };
        case "control_unavailable":
          return {
            kind: "control_unavailable",
            operationId: tx1Res.operationId,
            reason: authRes.reason,
          };
        case "reservation_expired":
        case "not_found":
        case "owner_mismatch":
        case "feature_mismatch":
          return {
            kind: "finalization_failed",
            operationId: tx1Res.operationId,
            reason: `tx2_authorize_rejected:${authRes.kind}`,
          };
      }
    }

    // Outside-transaction provider dispatch
    const dispatchRes = await this.#tx2Service.dispatchWithToken(
      authRes.executionToken,
      {
        operationId: authRes.operationId,
        subjectId: authRes.subjectId,
        payload: providerPayload,
      }
    );

    if (dispatchRes.kind !== "dispatch_completed") {
      if (dispatchRes.kind === "dispatch_uncertain_outcome") {
        return {
          kind: "provider_outcome_unknown",
          operationId: dispatchRes.operationId,
          reason: dispatchRes.reason,
        };
      }

      // dispatchRes.kind === "dispatch_rejected"
      switch (dispatchRes.code) {
        case "subject_concurrency_conflict":
        case "concurrency_capacity_exceeded":
          return {
            kind: "subject_concurrency_conflict",
            operationId: tx1Res.operationId,
          };
        case "daily_limit_exhausted":
          return {
            kind: "provider_daily_limit_exhausted",
            operationId: tx1Res.operationId,
          };
        case "already_started":
          return {
            kind: "provider_dispatch_already_started",
            operationId: tx1Res.operationId,
          };
        case "conversation_inactive":
          return {
            kind: "conversation_inactive",
            conversationId: input.conversationId,
          };
        case "conversation_not_found":
          return {
            kind: "conversation_not_found",
            conversationId: input.conversationId,
          };
        case "control_unavailable":
          return {
            kind: "control_unavailable",
            operationId: tx1Res.operationId,
            reason: dispatchRes.reason ?? "control_unavailable",
          };
        default:
          return {
            kind: "finalization_failed",
            operationId: tx1Res.operationId,
            reason: `tx2_dispatch_rejected:${dispatchRes.code}`,
          };
      }
    }

    // VII. TX3: Atomic Finalization & Response Persistence
    let tx3Res;
    try {
      tx3Res = await executeTx3FromTx2Result(this.#tx3Service, dispatchRes, {
        subjectId,
        conversationId: input.conversationId,
      });
    } catch (error) {
      // Fail closed: TX3 failed after successful provider dispatch.
      // Do NOT redispatch. Retain durable state for Hermes Control reconciler.
      return {
        kind: "finalization_failed",
        operationId: dispatchRes.operationId,
        reason:
          error instanceof Error ? error.message : "tx3_finalization_threw",
      };
    }

    if (tx3Res.kind === "finalized") {
      const rawCitations = tx3Res.normalizedResponse.citations;
      const reconciledCitations = Array.isArray(rawCitations)
        ? reconcileCitationsWithEvidence(
          rawCitations,
          retrievedEvidence ?? []
        )
        : rawCitations;

      const enrichedResponse: WorkspaceOrchestratorResponseContent = {
        ...tx3Res.normalizedResponse,
        citations: reconciledCitations,
      };

      return {
        kind: "completed_success",
        operationId: tx3Res.operationId,
        conversationId: tx3Res.conversationId,
        subjectId: tx3Res.subjectId,
        userMessageId: tx1Res.messageId,
        assistantMessageId: tx3Res.messageId,
        userTurnSequence: tx1Res.turnSequence,
        assistantTurnSequence: tx3Res.turnSequence,
        response: enrichedResponse,
        quotaStatus: "committed",
        isReplay: false,
        completedAt: tx3Res.completedAt,
      };
    }

    if (tx3Res.kind === "discarded_inactive") {
      return {
        kind: "conversation_inactive",
        conversationId: input.conversationId,
      };
    }

    if (tx3Res.kind === "already_finalized") {
      return await this.#retrieveAndReturnFinalizedResponse({
        operationId: tx3Res.operationId,
        subjectId,
        conversationId: input.conversationId,
        userMessageId: tx1Res.messageId,
        userTurnSequence: tx1Res.turnSequence,
      });
    }

    if (tx3Res.kind === "response_invalid") {
      return {
        kind: "response_invalid",
        operationId: tx3Res.operationId,
        reason: tx3Res.reason,
      };
    }

    if (tx3Res.kind === "control_unavailable") {
      return {
        kind: "control_unavailable",
        operationId: tx3Res.operationId,
        reason: tx3Res.reason,
      };
    }

    // Consistency failure or lost lease: fail closed, preserve durable state
    return {
      kind: "finalization_failed",
      operationId: tx3Res.operationId,
      reason: `tx3_rejected:${tx3Res.kind}`,
    };
  }

  /**
   * Safely retrieves and decrypts the assistant response of an already finalized operation.
   * Avoids provider redispatch and blocks recovery when conversation, parent project, or
   * messages are not active, enforcing hierarchical row-level locks (project -> conversation -> messages).
   */
  async #retrieveAndReturnFinalizedResponse(params: {
    readonly operationId: string;
    readonly subjectId: string;
    readonly conversationId: string;
    readonly userMessageId: string;
    readonly userTurnSequence: number;
  }): Promise<WorkspaceConversationOrchestratorResult> {
    const encryptionKey = this.#encryptionKey;
    return await this.#coordinator.withTransaction(async (tx) => {
      // Step 0: Check analysis_operations durable resolution mode
      const opRows = await tx
        .select({
          id: analysisOperations.id,
          resolutionMode: analysisOperations.resolutionMode,
        })
        .from(analysisOperations)
        .where(
          and(
            eq(analysisOperations.id, params.operationId),
            eq(analysisOperations.subjectId, params.subjectId),
            eq(analysisOperations.feature, WORKSPACE_CONVERSATION_FEATURE)
          )
        )
        .limit(1);

      if (opRows.length === 0) {
        return {
          kind: "finalization_failed",
          operationId: params.operationId,
          reason: "operation_not_found_or_unauthorized",
        };
      }

      const op = opRows[0]!;
      if (op.resolutionMode === "discarded_inactive") {
        return {
          kind: "conversation_inactive",
          conversationId: params.conversationId,
        };
      }

      // Step 1: Preliminary read of conversation linkage to resolve parent project
      const convLinkRows = await tx
        .select({
          id: workspaceConversations.id,
          scopeKind: workspaceConversations.scopeKind,
          projectId: workspaceConversations.projectId,
        })
        .from(workspaceConversations)
        .where(
          and(
            eq(workspaceConversations.id, params.conversationId),
            eq(workspaceConversations.subjectId, params.subjectId)
          )
        )
        .limit(1);

      const convLink = convLinkRows[0];
      if (!convLink) {
        return {
          kind: "conversation_not_found",
          conversationId: params.conversationId,
        };
      }

      if (convLink.scopeKind === "general") {
        if (convLink.projectId !== null) {
          return {
            kind: "conversation_not_found",
            conversationId: params.conversationId,
          };
        }
      } else if (convLink.scopeKind === "project") {
        if (!convLink.projectId) {
          return {
            kind: "conversation_not_found",
            conversationId: params.conversationId,
          };
        }
      } else {
        return {
          kind: "conversation_not_found",
          conversationId: params.conversationId,
        };
      }

      let isResourceInactive = false;

      // Hierarchical Top-Down Lock 1: Parent Project (when scope_kind = 'project')
      if (convLink.scopeKind === "project" && convLink.projectId) {
        const projRows = await tx
          .select({
            id: workspaceProjects.id,
            lifecycleStatus: workspaceProjects.lifecycleStatus,
          })
          .from(workspaceProjects)
          .where(
            and(
              eq(workspaceProjects.id, convLink.projectId),
              eq(workspaceProjects.subjectId, params.subjectId)
            )
          )
          .for("update");

        const parentProject = projRows[0];
        if (!parentProject) {
          return {
            kind: "conversation_not_found",
            conversationId: params.conversationId,
          };
        }
        if (parentProject.lifecycleStatus !== "active") {
          isResourceInactive = true;
        }
      }

      // Hierarchical Top-Down Lock 2: Conversation
      const convRows = await tx
        .select({
          id: workspaceConversations.id,
          scopeKind: workspaceConversations.scopeKind,
          projectId: workspaceConversations.projectId,
          lifecycleStatus: workspaceConversations.lifecycleStatus,
        })
        .from(workspaceConversations)
        .where(
          and(
            eq(workspaceConversations.id, params.conversationId),
            eq(workspaceConversations.subjectId, params.subjectId)
          )
        )
        .for("update");

      const conv = convRows[0];
      if (!conv) {
        return {
          kind: "conversation_not_found",
          conversationId: params.conversationId,
        };
      }

      // Revalidate scopeKind and projectId under conversation lock
      if (
        conv.scopeKind !== convLink.scopeKind ||
        conv.projectId !== convLink.projectId
      ) {
        return {
          kind: "conversation_not_found",
          conversationId: params.conversationId,
        };
      }

      if (conv.lifecycleStatus !== "active") {
        isResourceInactive = true;
      }

      // Hierarchical Top-Down Lock 3: Originating User Message
      const userMsgRows = await tx
        .select({
          id: workspaceMessages.id,
          conversationId: workspaceMessages.conversationId,
          turnSequence: workspaceMessages.turnSequence,
          lifecycleStatus: workspaceMessages.lifecycleStatus,
        })
        .from(workspaceMessages)
        .where(
          and(
            eq(workspaceMessages.id, params.userMessageId),
            eq(workspaceMessages.subjectId, params.subjectId),
            eq(workspaceMessages.conversationId, params.conversationId),
            eq(workspaceMessages.messageRole, "user")
          )
        )
        .for("update");

      const userMsg = userMsgRows[0];
      if (!userMsg) {
        return {
          kind: "finalization_failed",
          operationId: params.operationId,
          reason: "user_message_not_found_for_finalized_operation",
        };
      }

      if (userMsg.lifecycleStatus !== "active") {
        isResourceInactive = true;
      }

      // Hierarchical Top-Down Lock 4: Assistant Message
      const msgs = await tx
        .select({
          id: workspaceMessages.id,
          turnSequence: workspaceMessages.turnSequence,
          lifecycleStatus: workspaceMessages.lifecycleStatus,
          keyVersion: workspaceMessages.keyVersion,
          algorithm: workspaceMessages.algorithm,
          nonce: workspaceMessages.nonce,
          ciphertext: workspaceMessages.ciphertext,
          authTag: workspaceMessages.authTag,
          createdAt: workspaceMessages.createdAt,
        })
        .from(workspaceMessages)
        .where(
          and(
            eq(workspaceMessages.operationId, params.operationId),
            eq(workspaceMessages.subjectId, params.subjectId),
            eq(workspaceMessages.conversationId, params.conversationId),
            eq(workspaceMessages.messageRole, "assistant")
          )
        )
        .for("update");

      const assistantMsg = msgs[0];
      if (!assistantMsg) {
        return {
          kind: "finalization_failed",
          operationId: params.operationId,
          reason: "assistant_message_not_found_for_finalized_operation",
        };
      }

      if (assistantMsg.lifecycleStatus !== "active") {
        isResourceInactive = true;
      }

      // Concurrency test hook while holding all row locks
      if (this.#onReplayLocked) {
        await this.#onReplayLocked();
      }

      // Privacy Barrier: verify all mandatory resources are active before decrypting
      if (isResourceInactive) {
        return {
          kind: "conversation_inactive",
          conversationId: params.conversationId,
        };
      }

      let decryptedText: string;
      try {
        decryptedText = decryptWorkspaceMessagePayload({
          envelope: {
            keyVersion: assistantMsg.keyVersion,
            algorithm: assistantMsg.algorithm,
            nonce: assistantMsg.nonce,
            ciphertext: assistantMsg.ciphertext,
            authTag: assistantMsg.authTag,
          },
          key: encryptionKey,
          aad: {
            subjectId: params.subjectId,
            conversationId: params.conversationId,
            turnSequence: assistantMsg.turnSequence,
            messageRole: "assistant",
          },
        });
      } catch {
        return {
          kind: "finalization_failed",
          operationId: params.operationId,
          reason: "assistant_message_decryption_failed",
        };
      }

      let parsedResponse: WorkspaceAssistantResponseContent;
      try {
        parsedResponse = parsePersistedAssistantPayload(decryptedText);
      } catch (error) {
        return {
          kind: "response_invalid",
          operationId: params.operationId,
          reason:
            error instanceof Error
              ? error.message
              : "persisted_assistant_payload_parsing_failed",
        };
      }

      return {
        kind: "completed_success",
        operationId: params.operationId,
        conversationId: params.conversationId,
        subjectId: params.subjectId,
        userMessageId: params.userMessageId,
        assistantMessageId: assistantMsg.id,
        userTurnSequence: params.userTurnSequence,
        assistantTurnSequence: assistantMsg.turnSequence,
        response: parsedResponse,
        quotaStatus: "committed",
        isReplay: true,
        completedAt: assistantMsg.createdAt,
      };
    });
  }
}
