/**
 * Workspace Conversation Orchestrator Types & Contracts
 * Governing: EVII-01B.3E
 *
 * Defines strongly-typed discriminated unions, contracts, configurations,
 * and error hierarchies for the end-to-end conversational pipeline (TX1 -> TX2 -> TX3).
 */

import { z } from "zod";
import type {
  JurisprudencePublicEvidenceItem,
  JurisprudencePublicEvidenceProvenance,
} from "@/types/jurisprudence-evidence";
import {
  validateCanonicalSlug,
  validateSafeUrl,
} from "@/lib/schemas/jurisprudence-evidence";
import {
  workspaceAssistantResponseContentSchema,
  type WorkspaceAssistantResponseContent,
  type WorkspaceAssistantCitation,
  WORKSPACE_ASSISTANT_ENVELOPE_FORMAT,
  CURRENT_WORKSPACE_ASSISTANT_ENVELOPE_VERSION,
  workspaceAssistantPayloadEnvelopeSchema,
  type WorkspaceAssistantPayloadEnvelope,
  WorkspaceAssistantPayloadParsingError,
  serializeWorkspaceAssistantEnvelope,
} from "./workspace-tx3-types";

export {
  type WorkspaceAssistantResponseContent,
  type WorkspaceAssistantCitation,
  WORKSPACE_ASSISTANT_ENVELOPE_FORMAT,
  CURRENT_WORKSPACE_ASSISTANT_ENVELOPE_VERSION,
  workspaceAssistantPayloadEnvelopeSchema,
  type WorkspaceAssistantPayloadEnvelope,
  WorkspaceAssistantPayloadParsingError,
  serializeWorkspaceAssistantEnvelope,
};
import type {
  ReconciledWorkspaceAssistantCitation,
  JurisprudenceEvidenceMatchStatus,
  WorkspaceAssistantJurisprudenceEvidenceDto,
} from "./workspace-jurisprudence-reconciliation";

export type {
  ReconciledWorkspaceAssistantCitation,
  JurisprudenceEvidenceMatchStatus,
  WorkspaceAssistantJurisprudenceEvidenceDto,
};

/**
 * Extensible, non-mutating orchestrator citation projection.
 * Aditively supports both raw/historical citations and reconciled provenance citations.
 */
export interface WorkspaceOrchestratorAssistantCitation {
  readonly title: string;
  readonly documentNumber?: string | undefined;
  readonly year?: number | undefined;
  readonly source?: string | undefined;
  readonly url?: string | undefined;
  readonly excerpt?: string | undefined;
  readonly evidenceMatchStatus?: JurisprudenceEvidenceMatchStatus | undefined;
  readonly provenance?: WorkspaceAssistantJurisprudenceEvidenceDto | undefined;
}

export type WorkspaceOrchestratorCitation =
  | WorkspaceAssistantCitation
  | ReconciledWorkspaceAssistantCitation;

/**
 * Enriched assistant response content returned at the orchestrator boundary.
 * Aditively compatible with WorkspaceAssistantResponseContent while accommodating
 * reconciled citations with authentic provenance metadata.
 */
export interface WorkspaceOrchestratorResponseContent {
  readonly assistantText: string;
  readonly providerModel?: WorkspaceAssistantResponseContent["providerModel"];
  readonly usage?: WorkspaceAssistantResponseContent["usage"];
  readonly citations: readonly WorkspaceOrchestratorAssistantCitation[];
  readonly technicalMetadata?: WorkspaceAssistantResponseContent["technicalMetadata"];
}

export type WorkspaceEnrichedAssistantResponseContent =
  WorkspaceOrchestratorResponseContent;
import { workspaceConversationInputSchema } from "./workspace-conversation-types";

export const WORKSPACE_ORCHESTRATOR_STATUS_FLAGS = {
  PIPELINE_ORCHESTRATION_PHYSICALLY_VERIFIED: "PHYSICALLY_VERIFIED",
  TX1_PERSISTENCE_PHYSICALLY_VERIFIED: "PHYSICALLY_VERIFIED",
  TX2_DISPATCH_PHYSICALLY_VERIFIED: "PHYSICALLY_VERIFIED",
  TX3_FINALIZATION_PHYSICALLY_VERIFIED: "PHYSICALLY_VERIFIED",
} as const;

export const workspaceConversationExecutionConfigSchema = z.object({
  modelId: z.string().trim().min(1).max(100).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().max(32768).optional(),
});

export type WorkspaceConversationExecutionConfig = z.infer<
  typeof workspaceConversationExecutionConfigSchema
>;

export const workspaceConversationOrchestratorInputSchema =
  workspaceConversationInputSchema.extend({
    config: workspaceConversationExecutionConfigSchema.optional(),
  });

export type WorkspaceConversationOrchestratorInput = z.infer<
  typeof workspaceConversationOrchestratorInputSchema
>;

export interface WorkspaceConversationContextLimits {
  readonly maxHistoryMessages?: number | undefined;
  readonly maxContextCharacters?: number | undefined;
}

export const DEFAULT_CONTEXT_LIMITS = {
  maxHistoryMessages: 20,
  maxContextCharacters: 32000,
} as const;

export interface WorkspaceConversationHistoryMessage {
  readonly turnSequence: number;
  readonly role: "user" | "assistant";
  readonly content: string;
}

export interface WorkspaceConversationTechnicalMetadata {
  readonly feature: "workspace_conversation";
  readonly totalHistoryTurns: number;
  readonly contextCharacters: number;
  readonly truncated: boolean;
  readonly evidenceStatus?:
    | "success"
    | "empty"
    | "invalid_query"
    | "read_unavailable"
    | "error"
    | undefined;
  readonly evidenceCount?: number | undefined;
}

export interface WorkspaceConversationProviderPayload {
  readonly operation: {
    readonly operationId: string;
    readonly subjectId: string;
    readonly conversationId: string;
    readonly turnSequence: number;
  };
  readonly history: readonly WorkspaceConversationHistoryMessage[];
  readonly currentMessage: {
    readonly role: "user";
    readonly content: string;
    readonly turnSequence: number;
  };
  readonly config: WorkspaceConversationExecutionConfig;
  readonly metadata: WorkspaceConversationTechnicalMetadata;
  readonly evidence?: readonly JurisprudencePublicEvidenceItem[] | undefined;
}

export interface WorkspaceConversationLoadedContext {
  readonly history: readonly WorkspaceConversationHistoryMessage[];
  readonly totalHistoryTurns: number;
  readonly contextCharacters: number;
  readonly truncated: boolean;
}

export class WorkspaceConversationOrchestratorError extends Error {
  readonly causeError?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "WorkspaceConversationOrchestratorError";
    this.causeError = cause;
  }
}

export class WorkspaceConversationContextError extends Error {
  readonly code:
    | "conversation_not_found"
    | "conversation_inactive"
    | "persisted_message_not_found"
    | "context_decryption_failed"
    | "invalid_key_version"
    | "unauthorized_access";

  constructor(
    code:
      | "conversation_not_found"
      | "conversation_inactive"
      | "persisted_message_not_found"
      | "context_decryption_failed"
      | "invalid_key_version"
      | "unauthorized_access",
    message: string
  ) {
    super(message);
    this.name = "WorkspaceConversationContextError";
    this.code = code;
  }
}

/**
 * Discriminated result of End-to-End Workspace Conversation Orchestration.
 */
export type WorkspaceConversationOrchestratorResult =
  | {
      readonly kind: "completed_success";
      readonly operationId: string;
      readonly conversationId: string;
      readonly subjectId: string;
      readonly userMessageId: string;
      readonly assistantMessageId: string;
      readonly userTurnSequence: number;
      readonly assistantTurnSequence: number;
      readonly response: WorkspaceOrchestratorResponseContent;
      readonly quotaStatus: "committed";
      readonly isReplay: boolean;
      readonly completedAt: Date;
    }
  | {
      readonly kind: "invalid_input";
      readonly reason: string;
    }
  | {
      readonly kind: "unauthorized";
      readonly reason: string;
    }
  | {
      readonly kind: "conversation_not_found";
      readonly conversationId: string;
    }
  | {
      readonly kind: "conversation_inactive";
      readonly conversationId: string;
    }
  | {
      readonly kind: "conversation_completed";
      readonly conversationId: string;
      readonly operationId?: string | undefined;
      readonly reason?: string | undefined;
    }
  | {
      readonly kind: "idempotency_conflict";
      readonly existingOperationId: string;
      readonly reason: string;
    }
  | {
      readonly kind: "quota_exhausted";
      readonly requestedUnits?: number | undefined;
      readonly monthlyQuota?: number | undefined;
      readonly reason: string;
    }
  | {
      readonly kind: "subject_concurrency_conflict";
      readonly operationId?: string | undefined;
    }
  | {
      readonly kind: "provider_daily_limit_exhausted";
      readonly operationId?: string | undefined;
    }
  | {
      readonly kind: "provider_dispatch_already_started";
      readonly operationId: string;
    }
  | {
      readonly kind: "provider_outcome_unknown";
      readonly operationId: string;
      readonly reason: string;
    }
  | {
      readonly kind: "response_invalid";
      readonly operationId: string;
      readonly reason: string;
    }
  | {
      readonly kind: "finalization_failed";
      readonly operationId: string;
      readonly reason: string;
    }
  | {
      readonly kind: "control_unavailable";
      readonly operationId?: string | undefined;
      readonly reason: string;
    };

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export function isJurisprudencePublicEvidenceProvenance(
  val: unknown
): val is JurisprudencePublicEvidenceProvenance {
  if (!isRecord(val)) {
    return false;
  }
  return (
    val.sourceKind === "jurisprudencia_public_projection" &&
    val.recordFoundInPublicProjection === true &&
    val.passageIndependentlyVerified === false &&
    val.legalClaimSupportedByPassage === false
  );
}

export function isJurisprudencePublicEvidenceItem(
  val: unknown
): val is JurisprudencePublicEvidenceItem {
  if (!isRecord(val)) {
    return false;
  }
  if (
    typeof val.canonicalSlug !== "string" ||
    typeof val.canonicalPath !== "string" ||
    typeof val.title !== "string" ||
    typeof val.caseTitle !== "string" ||
    typeof val.caseNumber !== "string" ||
    (val.resolutionNumber !== null && typeof val.resolutionNumber !== "string") ||
    typeof val.resolutionType !== "string" ||
    typeof val.institutionName !== "string" ||
    typeof val.issuingBody !== "string" ||
    typeof val.matter !== "string" ||
    typeof val.issuedAt !== "string" ||
    (val.summary !== null && typeof val.summary !== "string") ||
    typeof val.sourceName !== "string" ||
    (val.publicSourceUrl !== null && typeof val.publicSourceUrl !== "string") ||
    typeof val.retrievedAt !== "string" ||
    !isJurisprudencePublicEvidenceProvenance(val.provenance)
  ) {
    return false;
  }

  const slugValidation = validateCanonicalSlug(val.canonicalSlug);
  if (!slugValidation.success) {
    return false;
  }
  if (val.canonicalPath !== `/jurisprudencia/${slugValidation.slug}`) {
    return false;
  }
  if (val.publicSourceUrl !== null && validateSafeUrl(val.publicSourceUrl) === null) {
    return false;
  }

  return true;
}

export function isWorkspaceConversationProviderPayload(
  val: unknown
): val is WorkspaceConversationProviderPayload {
  if (!isRecord(val)) {
    return false;
  }
  if (!isRecord(val.operation) || !isRecord(val.currentMessage) || !isRecord(val.metadata)) {
    return false;
  }
  const op = val.operation;
  if (
    typeof op.operationId !== "string" ||
    typeof op.subjectId !== "string" ||
    typeof op.conversationId !== "string" ||
    typeof op.turnSequence !== "number"
  ) {
    return false;
  }
  const curr = val.currentMessage;
  if (
    curr.role !== "user" ||
    typeof curr.content !== "string" ||
    typeof curr.turnSequence !== "number"
  ) {
    return false;
  }
  if (!Array.isArray(val.history)) {
    return false;
  }
  if (val.evidence !== undefined) {
    if (!Array.isArray(val.evidence)) {
      return false;
    }
    if (!val.evidence.every(isJurisprudencePublicEvidenceItem)) {
      return false;
    }
  }
  return true;
}

export function isWorkspaceAssistantResponseContent(
  val: unknown
): val is WorkspaceAssistantResponseContent {
  return workspaceAssistantResponseContentSchema.safeParse(val).success;
}

/**
 * Faithfully recovers structured assistant content from decrypted storage.
 * - Explicitly recognizes versioned envelopes (format === "workspace_assistant_response").
 * - Validates schema, version (version === 1), and response structure with Zod.
 * - Faithfully recovers assistantText, citations, providerModel, usage, and technicalMetadata.
 * - Recognizes historical raw plaintext and ordinary non-envelope JSON as legacy content.
 * - Fails closed (throws WorkspaceAssistantPayloadParsingError) on corrupted envelopes or unknown versions.
 * - Never invents citations, provider models, or token usage metrics.
 */
export function parsePersistedAssistantPayload(
  decryptedText: string
): WorkspaceAssistantResponseContent {
  const trimmed = decryptedText.trim();

  // Fast check: An envelope MUST be a JSON object starting with '{' and containing the format marker
  const declaresEnvelope =
    trimmed.startsWith("{") &&
    trimmed.includes(WORKSPACE_ASSISTANT_ENVELOPE_FORMAT);

  if (declaresEnvelope) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(trimmed);
    } catch (syntaxError) {
      throw new WorkspaceAssistantPayloadParsingError(
        "corrupted_structured_envelope",
        syntaxError instanceof Error
          ? `malformed_envelope_json:${syntaxError.message}`
          : "malformed_envelope_json"
      );
    }

    if (!isRecord(parsedJson)) {
      throw new WorkspaceAssistantPayloadParsingError(
        "corrupted_structured_envelope",
        "envelope_must_be_an_object"
      );
    }

    // Explicit format verification: only format === "workspace_assistant_response" is treated as an envelope
    if (parsedJson.format === WORKSPACE_ASSISTANT_ENVELOPE_FORMAT) {
      if (parsedJson.version !== CURRENT_WORKSPACE_ASSISTANT_ENVELOPE_VERSION) {
        throw new WorkspaceAssistantPayloadParsingError(
          "unsupported_envelope_version",
          `unsupported_envelope_version:${String(parsedJson.version)}`
        );
      }

      const parseResult =
        workspaceAssistantPayloadEnvelopeSchema.safeParse(parsedJson);
      if (!parseResult.success) {
        const firstIssue = parseResult.error.issues[0];
        throw new WorkspaceAssistantPayloadParsingError(
          "corrupted_structured_envelope",
          firstIssue?.message ?? "envelope_schema_validation_failed"
        );
      }

      return parseResult.data.response;
    }
  }

  // Legacy plaintext fallback (preserves uninvented citations: [])
  return {
    assistantText: decryptedText,
    citations: [],
  };
}
