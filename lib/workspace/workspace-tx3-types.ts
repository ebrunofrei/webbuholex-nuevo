/**
 * Workspace TX3 Types & Contracts
 * Governing: EVII-01B.3D / EVII-01B.3D-FIX-01
 *
 * Defines strongly-typed contracts, Zod schemas, normalization boundaries,
 * and discriminated unions for TX3:
 * - Assistant response validation and normalization
 * - Contextual AES-256-GCM encrypted persistence
 * - Single-transaction cross-schema atomicity
 * - Authoritative response authority verification (TX2 -> TX3)
 * - Authoritative PostgreSQL clock validation (fail-closed, zero node fallbacks)
 * - Quota capture (reserved -> committed)
 * - Controlled concurrency lease release
 * - Idempotent finalization and fail-closed error recovery
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { computeResponseFingerprint } from "./workspace-tx2-types";

export const WORKSPACE_TX3_STATUS_FLAGS = {
  TX1_PERSISTENCE_PHYSICALLY_VERIFIED: "PHYSICALLY_VERIFIED",
  TX2_DURABLE_DISPATCH_PHYSICALLY_VERIFIED: "PHYSICALLY_VERIFIED",
  TX3_ATOMIC_RESPONSE_FINALIZATION_PHYSICALLY_VERIFIED: "PHYSICALLY_VERIFIED",
} as const;

export const MIN_TX3_TOKEN_SECRET_LENGTH = 32 as const;
const TOKEN_PREFIX = "v1" as const;

export class WorkspaceTx3ClockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceTx3ClockError";
  }
}

/**
 * Strictly parses authoritative clock_timestamp() from PostgreSQL.
 * Eliminates insecure fallbacks (zero return new Date()).
 * Fails closed throwing WorkspaceTx3ClockError if rows are malformed,
 * missing the now field, or contain an unparseable/NaN timestamp.
 */
export function parseAuthoritativeClockTimestamp(rows: unknown): Date {
  if (!Array.isArray(rows)) {
    throw new WorkspaceTx3ClockError("clock_query_returned_non_array");
  }
  if (rows.length !== 1) {
    throw new WorkspaceTx3ClockError(
      `clock_query_returned_unexpected_row_count:${rows.length}`
    );
  }
  const first: unknown = rows[0];
  if (typeof first !== "object" || first === null) {
    throw new WorkspaceTx3ClockError("clock_query_returned_non_object_row");
  }
  if (!("now" in first)) {
    throw new WorkspaceTx3ClockError("clock_query_missing_now_field");
  }
  const rawNow: unknown = (first as Record<string, unknown>)["now"];
  if (rawNow instanceof Date) {
    if (isNaN(rawNow.getTime())) {
      throw new WorkspaceTx3ClockError("clock_timestamp_date_is_nan");
    }
    return rawNow;
  }
  if (typeof rawNow === "string") {
    const parsed = new Date(rawNow);
    if (isNaN(parsed.getTime())) {
      throw new WorkspaceTx3ClockError("clock_timestamp_string_unparseable");
    }
    return parsed;
  }
  throw new WorkspaceTx3ClockError(
    `clock_timestamp_unexpected_type:${typeof rawNow}`
  );
}

/**
 * Cryptographically verifies that providerResponse originated from an authorized TX2 dispatch.
 * Matches HMAC against operationId, subjectId, leaseId, and responseFingerprint.
 */
export function verifyResponseAuthorityToken(input: {
  operationId: string;
  subjectId: string;
  leaseId: string;
  providerResponse: unknown;
  responseAuthorityToken: string;
  tokenSecret: string;
}): boolean {
  if (
    !input.responseAuthorityToken ||
    typeof input.responseAuthorityToken !== "string"
  ) {
    return false;
  }

  const parts = input.responseAuthorityToken.split(".");
  if (parts.length !== 8 || parts[0] !== TOKEN_PREFIX || parts[1] !== "resp") {
    return false;
  }

  const [, , opId, subId, leaseId, receivedFingerprint, issuedAtStr, receivedHmac] = parts;
  if (
    !opId ||
    !subId ||
    !leaseId ||
    !receivedFingerprint ||
    !issuedAtStr ||
    !receivedHmac
  ) {
    return false;
  }

  if (
    opId !== input.operationId ||
    subId !== input.subjectId ||
    leaseId !== input.leaseId
  ) {
    return false;
  }

  const expectedFingerprint = computeResponseFingerprint(input.providerResponse);
  if (receivedFingerprint !== expectedFingerprint) {
    return false;
  }

  const issuedAt = Number(issuedAtStr);
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) {
    return false;
  }

  const data = `resp_auth:${opId}:${subId}:${leaseId}:${expectedFingerprint}:${issuedAtStr}`;
  const expectedHmac = createHmac("sha256", input.tokenSecret)
    .update(data)
    .digest("hex");

  if (receivedHmac.length !== expectedHmac.length) {
    return false;
  }

  return timingSafeEqual(Buffer.from(receivedHmac), Buffer.from(expectedHmac));
}

export const workspaceAssistantCitationSchema = z.object({
  title: z.string().trim().min(1).max(500),
  documentNumber: z.string().trim().min(1).max(200).optional(),
  year: z.number().int().min(1900).max(2100).optional(),
  source: z.string().trim().min(1).max(500).optional(),
  url: z.string().url().max(1000).optional(),
  excerpt: z.string().trim().min(1).max(2000).optional(),
});

export type WorkspaceAssistantCitation = z.infer<
  typeof workspaceAssistantCitationSchema
>;

export const workspaceAssistantUsageSchema = z.object({
  promptTokens: z.number().int().nonnegative().optional(),
  completionTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
});

export type WorkspaceAssistantUsage = z.infer<
  typeof workspaceAssistantUsageSchema
>;

export const workspaceAssistantProviderMetadataSchema = z.object({
  provider: z.string().trim().min(1).max(100),
  model: z.string().trim().min(1).max(100),
});

export type WorkspaceAssistantProviderMetadata = z.infer<
  typeof workspaceAssistantProviderMetadataSchema
>;

export const workspaceAssistantResponseContentSchema = z.object({
  assistantText: z.string().trim().min(1, "assistant_text_cannot_be_empty"),
  providerModel: workspaceAssistantProviderMetadataSchema.optional(),
  usage: workspaceAssistantUsageSchema.optional(),
  citations: z.array(workspaceAssistantCitationSchema).default([]),
  technicalMetadata: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional(),
});

export type WorkspaceAssistantResponseContent = z.infer<
  typeof workspaceAssistantResponseContentSchema
>;

export const WORKSPACE_ASSISTANT_ENVELOPE_FORMAT =
  "workspace_assistant_response" as const;
export const CURRENT_WORKSPACE_ASSISTANT_ENVELOPE_VERSION = 1 as const;

export const workspaceAssistantPayloadEnvelopeSchema = z.object({
  format: z.literal(WORKSPACE_ASSISTANT_ENVELOPE_FORMAT),
  version: z.literal(CURRENT_WORKSPACE_ASSISTANT_ENVELOPE_VERSION),
  response: workspaceAssistantResponseContentSchema,
});

export type WorkspaceAssistantPayloadEnvelope = z.infer<
  typeof workspaceAssistantPayloadEnvelopeSchema
>;

export class WorkspaceAssistantPayloadParsingError extends Error {
  readonly code:
    | "corrupted_structured_envelope"
    | "unsupported_envelope_version"
    | "invalid_structured_response";

  constructor(
    code:
      | "corrupted_structured_envelope"
      | "unsupported_envelope_version"
      | "invalid_structured_response",
    message: string
  ) {
    super(message);
    this.name = "WorkspaceAssistantPayloadParsingError";
    this.code = code;
  }
}

/**
 * Serializes a validated WorkspaceAssistantResponseContent into the versioned JSON envelope string.
 * Strictly guarantees that only authorized, normalized response data is serialized.
 */
export function serializeWorkspaceAssistantEnvelope(
  response: WorkspaceAssistantResponseContent
): string {
  const parsedResponse =
    workspaceAssistantResponseContentSchema.parse(response);
  const envelope: WorkspaceAssistantPayloadEnvelope = {
    format: WORKSPACE_ASSISTANT_ENVELOPE_FORMAT,
    version: CURRENT_WORKSPACE_ASSISTANT_ENVELOPE_VERSION,
    response: parsedResponse,
  };
  return JSON.stringify(envelope);
}

export const workspaceTx3FinalizeInputSchema = z.object({
  operationId: z.string().uuid("operation_id_must_be_valid_uuid"),
  subjectId: z.string().uuid("subject_id_must_be_valid_uuid"),
  leaseId: z.string().uuid("lease_id_must_be_valid_uuid"),
  conversationId: z.string().uuid("conversation_id_must_be_valid_uuid"),
  responseAuthorityToken: z.string().min(32, "response_authority_token_required"),
  providerResponse: z.unknown(),
});

export type WorkspaceTx3FinalizeInput = z.infer<
  typeof workspaceTx3FinalizeInputSchema
>;

export class WorkspaceTx3ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceTx3ValidationError";
  }
}

export class WorkspaceTx3SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceTx3SecurityError";
  }
}

export class WorkspaceTx3ExecutionError extends Error {
  readonly causeError?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "WorkspaceTx3ExecutionError";
    this.causeError = cause;
  }
}

export type WorkspaceTx3ResolutionMode = "persisted" | "discarded_inactive";

/**
 * Discriminated result of TX3 atomic response finalization.
 */
export type WorkspaceTx3FinalizeResult =
  | {
      readonly kind: "finalized";
      readonly operationId: string;
      readonly subjectId: string;
      readonly conversationId: string;
      readonly messageId: string;
      readonly turnSequence: number;
      readonly status: "completed_success";
      readonly resolutionMode: "persisted";
      readonly userQuotaStatus: "committed";
      readonly platformCostStatus: "assumed_incurred";
      readonly leaseId: string;
      readonly leaseReleased: true;
      readonly normalizedResponse: WorkspaceAssistantResponseContent;
      readonly completedAt: Date;
    }
  | {
      readonly kind: "discarded_inactive";
      readonly operationId: string;
      readonly subjectId: string;
      readonly conversationId: string;
      readonly status: "completed_success";
      readonly resolutionMode: "discarded_inactive";
      readonly userQuotaStatus: "committed";
      readonly platformCostStatus: "assumed_incurred";
      readonly leaseId: string;
      readonly leaseReleased: true;
      readonly completedAt: Date;
    }
  | {
      readonly kind: "already_finalized";
      readonly operationId: string;
      readonly messageId?: string | undefined;
      readonly turnSequence?: number | undefined;
      readonly status: "completed_success";
      readonly resolutionMode?: WorkspaceTx3ResolutionMode | null | undefined;
      readonly userQuotaStatus: "committed";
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
      readonly kind: "lease_authority_lost";
      readonly operationId: string;
      readonly reason?: string | undefined;
    }
  | {
      readonly kind: "response_invalid";
      readonly operationId: string;
      readonly reason: string;
    }
  | {
      readonly kind: "consistency_failure";
      readonly operationId: string;
      readonly reason:
        | "dispatch_not_consumed"
        | "user_message_unlinked"
        | "conversation_not_found_or_inactive"
        | "conversation_mismatch"
        | "operation_not_in_dispatch_started"
        | "operation_completed_without_assistant_message"
        | "discarded_operation_has_assistant_message"
        | "turn_sequence_inconsistency"
        | "quota_aggregate_mutation_failed"
        | "operation_cas_transition_failed"
        | "lease_release_failed"
        | string;
    }
  | {
      readonly kind: "control_unavailable";
      readonly operationId?: string | undefined;
      readonly reason: string;
    };

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

/**
 * Normalizes and strictly validates arbitrary provider output into safe, typed assistant content.
 * Strips any internal secrets, auth headers, private traces, or invalid tokens.
 * Returns null if the response does not contain valid assistant text.
 */
export function normalizeWorkspaceProviderResponse(
  raw: unknown
): WorkspaceAssistantResponseContent | null {
  if (!isRecord(raw)) {
    return null;
  }

  // 1. Resolve raw assistant text across canonical and provider representations
  let resolvedText: string | null = null;
  if (typeof raw["assistantText"] === "string") {
    resolvedText = raw["assistantText"];
  } else if (typeof raw["text"] === "string") {
    resolvedText = raw["text"];
  } else if (typeof raw["content"] === "string") {
    resolvedText = raw["content"];
  } else if (isRecord(raw["message"]) && typeof raw["message"]["content"] === "string") {
    resolvedText = raw["message"]["content"];
  }

  if (resolvedText === null || resolvedText.trim().length === 0) {
    return null;
  }

  // 2. Extract provider / model info safely
  let providerModel: WorkspaceAssistantProviderMetadata | undefined = undefined;
  if (isRecord(raw["providerModel"])) {
    const parseRes = workspaceAssistantProviderMetadataSchema.safeParse(raw["providerModel"]);
    if (parseRes.success) {
      providerModel = parseRes.data;
    }
  } else if (typeof raw["model"] === "string" && raw["model"].trim().length > 0) {
    const providerStr = typeof raw["provider"] === "string" && raw["provider"].trim().length > 0
      ? raw["provider"]
      : "hermes-provider";
    providerModel = {
      provider: providerStr.trim(),
      model: raw["model"].trim(),
    };
  }

  // 3. Extract usage safely
  let usage: WorkspaceAssistantUsage | undefined = undefined;
  if (isRecord(raw["usage"])) {
    const parseRes = workspaceAssistantUsageSchema.safeParse(raw["usage"]);
    if (parseRes.success) {
      usage = parseRes.data;
    }
  }

  // 4. Extract citations safely (no hallucinated citations, strict schema validation)
  const citations: WorkspaceAssistantCitation[] = [];
  if (Array.isArray(raw["citations"])) {
    for (const citationItem of raw["citations"]) {
      const parseRes = workspaceAssistantCitationSchema.safeParse(citationItem);
      if (parseRes.success) {
        citations.push(parseRes.data);
      }
    }
  }

  // 5. Extract allowed sanitized technical metadata (never include secrets or headers)
  let technicalMetadata: Record<string, string | number | boolean | null> | undefined = undefined;
  if (isRecord(raw["technicalMetadata"])) {
    const sanitized: Record<string, string | number | boolean | null> = {};
    const forbiddenKeys = new Set([
      "apikey",
      "authorization",
      "authheader",
      "secret",
      "headers",
      "token",
      "privatetrace",
    ]);

    for (const [key, value] of Object.entries(raw["technicalMetadata"])) {
      if (forbiddenKeys.has(key.toLowerCase())) {
        continue;
      }
      if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean" ||
        value === null
      ) {
        sanitized[key] = value;
      }
    }
    if (Object.keys(sanitized).length > 0) {
      technicalMetadata = sanitized;
    }
  }

  const candidate = {
    assistantText: resolvedText.trim(),
    providerModel,
    usage,
    citations,
    technicalMetadata,
  };

  const parseResult = workspaceAssistantResponseContentSchema.safeParse(candidate);
  if (!parseResult.success) {
    return null;
  }

  return parseResult.data;
}
