/**
 * Workspace Conversation Types & Contracts
 * Governing: EVII-01B.3B / EVII-01B.3B-FIX-01
 */

import { z } from "zod";
import type {
  HermesOperationStatus,
  HermesUserQuotaStatus,
} from "@/lib/hermes/control/hermes-control-contracts";

export const WORKSPACE_CONVERSATION_FEATURE = "workspace_conversation" as const;

export const workspaceConversationInputSchema = z.object({
  conversationId: z
    .string()
    .uuid("conversation_id_must_be_valid_uuid"),
  messageText: z
    .string()
    .min(1, "message_text_cannot_be_empty")
    .max(20000, "message_text_exceeds_maximum_length"),
  idempotencyKey: z
    .string()
    .min(1, "idempotency_key_cannot_be_empty")
    .max(64, "idempotency_key_exceeds_maximum_length")
    .regex(/^[a-zA-Z0-9_-]+$/, "idempotency_key_invalid_format"),
});

export type WorkspaceConversationInput = z.infer<
  typeof workspaceConversationInputSchema
>;

export class WorkspaceConversationValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceConversationValidationError";
  }
}

export class WorkspaceConversationOwnershipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceConversationOwnershipError";
  }
}

export class WorkspaceConversationIdempotencyConflictError extends Error {
  readonly existingOperationId: string;

  constructor(existingOperationId: string, message = "idempotency_key_payload_mismatch") {
    super(message);
    this.name = "WorkspaceConversationIdempotencyConflictError";
    this.existingOperationId = existingOperationId;
  }
}

export class WorkspaceConversationConsistencyError extends Error {
  readonly operationId: string;

  constructor(operationId: string, message = "operation_message_unlinked") {
    super(message);
    this.name = "WorkspaceConversationConsistencyError";
    this.operationId = operationId;
  }
}

export class WorkspaceConversationQuotaExhaustedError extends Error {
  readonly requestedUnits: number;
  readonly monthlyQuota: number;

  constructor(
    requestedUnits: number,
    monthlyQuota: number,
    message = "monthly_quota_exhausted"
  ) {
    super(message);
    this.name = "WorkspaceConversationQuotaExhaustedError";
    this.requestedUnits = requestedUnits;
    this.monthlyQuota = monthlyQuota;
  }
}

export class WorkspaceConversationEntitlementError extends Error {
  readonly reason: string;

  constructor(reason: string, message = "subject_not_entitled") {
    super(message);
    this.name = "WorkspaceConversationEntitlementError";
    this.reason = reason;
  }
}

export class WorkspaceTx1ExecutionError extends Error {
  readonly causeError?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "WorkspaceTx1ExecutionError";
    this.causeError = cause;
  }
}

export interface WorkspaceTx1PersistedResult {
  readonly kind: "persisted";
  readonly operationId: string;
  readonly messageId: string;
  readonly turnSequence: number;
  readonly status: "reserved";
  readonly userQuotaStatus: "reserved";
  readonly platformCostStatus: "none";
  readonly quotaPeriodStart: Date;
  readonly quotaPeriodEnd: Date;
  readonly createdAt: Date;
}

export interface WorkspaceTx1ReplayResult {
  readonly kind: "replay_in_flight" | "replay_completed";
  readonly operationId: string;
  readonly messageId: string;
  readonly turnSequence: number;
  readonly status: HermesOperationStatus;
  readonly userQuotaStatus: HermesUserQuotaStatus;
  readonly platformCostStatus: "none";
}

export interface WorkspaceTx1ConflictResult {
  readonly kind: "idempotency_conflict";
  readonly existingOperationId: string;
  readonly reason: "idempotency_key_payload_mismatch";
}

export type WorkspaceTx1ExecutionResult =
  | WorkspaceTx1PersistedResult
  | WorkspaceTx1ReplayResult;

export const WORKSPACE_TX1_STATUS_FLAGS = {
  TX1_PERSISTENCE_PHYSICALLY_VERIFIED: "PHYSICALLY_VERIFIED",
  TX2_PROVIDER_DISPATCH_NOT_IMPLEMENTED: "NOT_IMPLEMENTED",
  TX3_RESULT_FINALIZATION_NOT_IMPLEMENTED: "NOT_IMPLEMENTED",
} as const;

export function isHermesOperationStatus(val: string): val is HermesOperationStatus {
  return (
    val === "reserved" ||
    val === "released" ||
    val === "expired_before_dispatch" ||
    val === "provider_dispatch_started" ||
    val === "completed_success" ||
    val === "completed_validation_failure" ||
    val === "completed_grounding_failure" ||
    val === "outcome_unknown"
  );
}

export function isHermesUserQuotaStatus(val: string): val is HermesUserQuotaStatus {
  return (
    val === "unreserved" ||
    val === "reserved" ||
    val === "committed" ||
    val === "policy_pending" ||
    val === "released"
  );
}
