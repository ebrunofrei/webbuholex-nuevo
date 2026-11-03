/**
 * Workspace TX2 Types & Contracts
 * Governing: EVII-01B.3C
 *
 * Defines strongly-typed discriminated unions, domain contracts, and boundaries
 * for TX2 conversational operations:
 * - Claim/CAS and authorization
 * - Concurrency lease lifecycle
 * - Single-use execution token
 * - Outside-transaction provider boundary dispatch
 * - Fail-closed handling and outcome_unknown classification
 */

import { createHash } from "node:crypto";
import { z } from "zod";
import type {
  HermesOperationStatus,
} from "@/lib/hermes/control/hermes-control-contracts";

export const WORKSPACE_CONVERSATION_FEATURE = "workspace_conversation" as const;

export const WORKSPACE_TX2_STATUS_FLAGS = {
  TX1_PERSISTENCE_PHYSICALLY_VERIFIED: "PHYSICALLY_VERIFIED",
  TX2_CAS_LEASE_BOUNDARY_PHYSICALLY_VERIFIED: "PHYSICALLY_VERIFIED",
  TX3_RESULT_FINALIZATION_NOT_IMPLEMENTED: "NOT_IMPLEMENTED",
} as const;

export const workspaceTx2AuthorizeInputSchema = z.object({
  subjectId: z
    .string()
    .uuid("subject_id_must_be_valid_uuid"),
  operationId: z
    .string()
    .uuid("operation_id_must_be_valid_uuid"),
});

export type WorkspaceTx2AuthorizeInput = z.infer<
  typeof workspaceTx2AuthorizeInputSchema
>;

export class WorkspaceTx2ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceTx2ValidationError";
  }
}

export class WorkspaceTx2SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceTx2SecurityError";
  }
}

export class WorkspaceTx2ExecutionError extends Error {
  readonly causeError?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "WorkspaceTx2ExecutionError";
    this.causeError = cause;
  }
}

/**
 * Discriminated result of TX2.A (Atomic PostgreSQL Claim/CAS & Authorization).
 */
export type WorkspaceTx2AuthorizeResult =
  | {
      readonly kind: "authorized";
      readonly operationId: string;
      readonly subjectId: string;
      readonly leaseId: string;
      readonly executionToken: string;
      readonly status: "provider_dispatch_started";
      readonly platformCostStatus: "indeterminate";
      readonly userQuotaStatus: "reserved";
      readonly dispatchStartedAt: Date;
    }
  | {
      readonly kind: "already_started";
      readonly operationId: string;
    }
  | {
      readonly kind: "already_finalized";
      readonly operationId: string;
      readonly existingStatus: HermesOperationStatus;
    }
  | {
      readonly kind: "not_found";
      readonly operationId: string;
    }
  | {
      readonly kind: "owner_mismatch";
      readonly operationId: string;
    }
  | {
      readonly kind: "feature_mismatch";
      readonly operationId: string;
    }
  | {
      readonly kind: "reservation_expired";
      readonly operationId: string;
      readonly reservedExpiresAt: Date;
    }
  | {
      readonly kind: "subject_concurrency_conflict";
    }
  | {
      readonly kind: "concurrency_capacity_exceeded";
    }
  | {
      readonly kind: "daily_limit_exhausted";
    }
  | {
      readonly kind: "control_unavailable";
      readonly reason: string;
    };

/**
 * Provider Port Boundary Input Contract.
 */
export interface WorkspaceConversationDispatchRequest {
  readonly operationId: string;
  readonly subjectId: string;
  readonly payload?: unknown;
}

/**
 * Provider Port Boundary Outcome Contract.
 */
export type WorkspaceConversationProviderOutcome =
  | {
      readonly ok: true;
      readonly rawResponse: unknown;
    }
  | {
      readonly ok: false;
      readonly code: "provider_timeout" | "provider_transport_error" | "provider_rejected";
      readonly message: string;
    };

/**
 * Port representing the external LLM provider for conversational workspace operations.
 * Strictly invoked outside of PostgreSQL transactions.
 */
export interface WorkspaceConversationProviderPort {
  dispatchWorkspaceConversation(
    request: WorkspaceConversationDispatchRequest
  ): Promise<WorkspaceConversationProviderOutcome>;
}

/**
 * Discriminated outcome of durable authorization consumption.
 */
export interface WorkspaceTx2ConsumptionResult {
  readonly kind: "consumed" | "rejected";
  readonly code?:
    | "token_already_consumed"
    | "token_mismatch"
    | "lease_expired"
    | "lease_authority_lost"
    | "not_found"
    | "owner_mismatch"
    | "feature_mismatch"
    | "authorization_not_granted"
    | "already_finalized"
    | "conversation_not_found"
    | "conversation_inactive"
    | "message_unlinked"
    | undefined;
}

export type WorkspaceTx2ConsumptionHandler = (
  payload: WorkspaceExecutionTokenPayload
) => Promise<WorkspaceTx2ConsumptionResult>;

export function computeResponseFingerprint(rawResponse: unknown): string {
  try {
    const serialized = JSON.stringify(rawResponse);
    return createHash("sha256").update(serialized ?? "").digest("hex");
  } catch {
    return createHash("sha256").update(String(rawResponse)).digest("hex");
  }
}

/**
 * Discriminated result of TX2 End-to-End Execution (TX2.A + TX2.B).
 */
export type WorkspaceTx2DispatchResult =
  | {
      readonly kind: "dispatch_completed";
      readonly operationId: string;
      readonly subjectId: string;
      readonly leaseId: string;
      readonly providerResponse: unknown;
      readonly responseAuthorityToken: string;
    }
  | {
      readonly kind: "dispatch_uncertain_outcome";
      readonly operationId: string;
      readonly leaseId: string;
      readonly status: "outcome_unknown";
      readonly userQuotaStatus: "policy_pending";
      readonly platformCostStatus: "indeterminate";
      readonly reason: string;
    }
  | {
      readonly kind: "dispatch_rejected";
      readonly code:
        | "token_invalid"
        | "token_already_consumed"
        | "token_mismatch"
        | "lease_expired"
        | "lease_authority_lost"
        | "authorization_not_granted"
        | "already_started"
        | "already_finalized"
        | "not_found"
        | "owner_mismatch"
        | "feature_mismatch"
        | "conversation_not_found"
        | "conversation_inactive"
        | "message_unlinked"
        | "reservation_expired"
        | "subject_concurrency_conflict"
        | "concurrency_capacity_exceeded"
        | "daily_limit_exhausted"
        | "control_unavailable";
      readonly operationId?: string | undefined;
      readonly reason?: string | undefined;
    };

/**
 * Parsed payload of an execution token.
 */
export interface WorkspaceExecutionTokenPayload {
  readonly operationId: string;
  readonly subjectId: string;
  readonly leaseId: string;
  readonly issuedAt: number;
}
