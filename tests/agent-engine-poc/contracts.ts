/**
 * Engine-Neutral Legal Agent Execution Contracts
 * TASK: EVII-AGENT-ENGINE-POC-01 (REMEDIATED: EVII-AGENT-ENGINE-POC-01-R4.1)
 *
 * Provides strictly typed domain representations for:
 * - AgentRunRequest & AgentRunIdentity
 * - Discriminated AgentRunStatus & AgentRunEvents
 * - AgentToolRequest, AgentToolAuthorization & AgentToolResult
 * - VerifiedToolExecutionTicket with complete operation identity & tool revision binding
 * - ToolMetadata interface decoupling metadata from privileged execution
 * - Loss-free canonical JSON serializer with recursive sorting, sparse array rejection,
 *   and prototype rejection
 * - Tool definition and argument cryptographic hashing
 * - Structured Legal Output Contracts
 * - Resource Usage & Budget Enforcement
 * - Idempotency & Lifecycle States
 *
 * STRICT TYPING: Zero 'as any', zero 'as unknown as ...', zero '@ts-ignore', zero suppressions.
 */

import { createHash } from "node:crypto";
import { z } from "zod";

export const AGENT_RUN_STATUSES = [
  "queued",
  "running",
  "waiting_approval",
  "completed",
  "failed",
  "cancel_requested",
  "cancelled",
  "outcome_unknown",
] as const;

export type AgentRunStatus = (typeof AGENT_RUN_STATUSES)[number];

export const agentRunStatusSchema = z.enum(AGENT_RUN_STATUSES);

export const AGENT_TOOL_CATEGORIES = [
  "READ_ONLY",
  "DERIVATIVE_ANALYSIS",
  "DOCUMENT_CREATION",
  "EXTERNAL_SIDE_EFFECT",
] as const;

export type AgentToolCategory = (typeof AGENT_TOOL_CATEGORIES)[number];

export const agentToolCategorySchema = z.enum(AGENT_TOOL_CATEGORIES);

export interface TrustedAgentExecutionContext {
  readonly authenticatedSubjectId: string;
  readonly authorizedProjectId: string | null;
  readonly authorizedConversationId: string;
  readonly permittedToolNames: readonly string[];
  readonly systemBudgetCeiling: AgentExecutionBudget;
}

export const DEFAULT_SYSTEM_BUDGET_CEILING: AgentExecutionBudget = {
  maxToolCalls: 10,
  maxExecutionSteps: 20,
  maxSyntheticUsageUnits: 5000,
  maxOutputLengthChars: 50000,
};

export interface AgentRunIdentity {
  readonly runId: string;
  readonly subjectId: string;
  readonly projectId: string | null;
  readonly conversationId: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly createdAt: string;
}

export interface AgentExecutionBudget {
  readonly maxToolCalls: number;
  readonly maxExecutionSteps: number;
  readonly maxSyntheticUsageUnits: number;
  readonly maxOutputLengthChars: number;
}

export const DEFAULT_AGENT_BUDGET: AgentExecutionBudget = {
  maxToolCalls: 5,
  maxExecutionSteps: 10,
  maxSyntheticUsageUnits: 1000,
  maxOutputLengthChars: 20000,
};

export interface AgentResourceUsage {
  readonly toolCallsCount: number;
  readonly executionStepsCount: number;
  readonly syntheticUsageUnits: number;
  readonly outputLengthChars: number;
}

export interface AgentRunRequest {
  readonly subjectId: string;
  readonly projectId: string | null;
  readonly conversationId: string;
  readonly taskDescription: string;
  readonly idempotencyKey: string;
  readonly allowedTools?: readonly string[] | undefined;
  readonly budget?: Partial<AgentExecutionBudget> | undefined;
}

export interface AgentApprovalResolutionRequest {
  readonly approvalId: string;
  readonly decision: "approve" | "deny";
  readonly reason?: string | undefined;
}

export interface PendingApprovalRecord {
  readonly approvalId: string;
  readonly runId: string;
  readonly authenticatedSubjectId: string;
  readonly authorizedProjectId: string | null;
  readonly authorizedConversationId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly toolRevision: string;
  readonly toolDefinitionHash: string;
  readonly argumentFingerprint: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly expiresAt: string;
  status: "pending" | "consumed" | "expired" | "rejected";
}

/**
 * Detached immutable snapshot of engine run journal (H02 Protection).
 * Prevents callers from mutating internal journal state, permissions or budgets.
 */
export interface RunJournalSnapshot {
  readonly runId: string;
  readonly subjectId: string;
  readonly projectId: string | null;
  readonly conversationId: string;
  readonly status: AgentRunStatus;
  readonly effectivePermittedTools: readonly string[];
  readonly originalPermittedTools: readonly string[];
  readonly effectiveBudget: AgentExecutionBudget;
  readonly events: readonly AgentRunEvent[];
  readonly pendingToolCall?: {
    readonly toolCallId: string;
    readonly toolName: string;
    readonly toolArgs: Readonly<Record<string, unknown>>;
    readonly stepsCount: number;
    readonly toolCallsCount: number;
    readonly syntheticUsageUnits: number;
  } | undefined;
}

export interface SyntheticProvenanceMarker {
  readonly simulated: true;
  readonly database: string;
  readonly timestamp: string;
  readonly notice: string;
}

export const syntheticProvenanceMarkerSchema = z.object({
  simulated: z.literal(true),
  database: z.string(),
  timestamp: z.string(),
  notice: z.string(),
});

export interface ToolObservation {
  readonly toolName: string;
  readonly observationText: string;
  readonly syntheticProvenance: SyntheticProvenanceMarker;
}

export const toolObservationSchema = z.object({
  toolName: z.string().min(1),
  observationText: z.string().min(1),
  syntheticProvenance: syntheticProvenanceMarkerSchema,
});

export interface SyntheticEvidenceReference {
  readonly identifier: string;
  readonly title: string;
  readonly citationText: string;
  readonly syntheticMarker: true;
}

export const syntheticEvidenceReferenceSchema = z.object({
  identifier: z.string().min(1),
  title: z.string().min(1),
  citationText: z.string().min(1),
  syntheticMarker: z.literal(true),
});

export interface LegalStructuredOutput {
  readonly summary: string;
  readonly inputFacts: readonly string[];
  readonly toolObservations: readonly ToolObservation[];
  readonly syntheticEvidenceReferences: readonly SyntheticEvidenceReference[];
  readonly derivedFindings: readonly string[];
  readonly unverifiedClaims: readonly string[];
  readonly suggestedNextActions: readonly string[];
  readonly executionMetadata: {
    readonly runId: string;
    readonly completedAt: string;
    readonly engineKind: "engine_neutral_poc";
    readonly simulatedDisclaimer: string;
  };
}

export const legalStructuredOutputSchema = z.object({
  summary: z.string().min(1),
  inputFacts: z.array(z.string().min(1)),
  toolObservations: z.array(toolObservationSchema),
  syntheticEvidenceReferences: z.array(syntheticEvidenceReferenceSchema),
  derivedFindings: z.array(z.string().min(1)),
  unverifiedClaims: z.array(z.string().min(1)),
  suggestedNextActions: z.array(z.string().min(1)),
  executionMetadata: z.object({
    runId: z.string().min(1),
    completedAt: z.string().min(1),
    engineKind: z.literal("engine_neutral_poc"),
    simulatedDisclaimer: z.string().min(1),
  }),
});

export interface AgentToolRequest {
  readonly toolCallId: string;
  readonly runId: string;
  readonly toolName: string;
  readonly category: AgentToolCategory;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly subjectId: string;
  readonly projectId: string | null;
  readonly conversationId: string;
  readonly requestedAt: string;
}

export interface VerifiedToolExecutionTicket {
  readonly ticketId: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly toolRevision: string;
  readonly trustedSubjectId: string;
  readonly trustedProjectId: string | null;
  readonly authorizedConversationId: string;
  readonly canonicalArgumentFingerprint: string;
  readonly toolDefinitionHash: string;
  readonly approvalId?: string | undefined;
  readonly issuedAt: string;
}

/**
 * Pure policy evaluation outcome.
 * Separated from privileged ticket issuance (R4-P0-01).
 * Never contains an execution ticket.
 */
export interface AgentToolAuthorization {
  readonly authorized: boolean;
  readonly requiresHumanApproval: boolean;
  readonly reason?: string | undefined;
  readonly decidedAt: string;
}

/**
 * Run admission verifier interface (R4.1-FIX).
 * Implemented by the trusted engine to allow the tool registry to independently
 * verify that an execution request corresponds to an active, admitted engine run
 * and that any side-effect tool has a genuine, consumed human approval record.
 */
export interface EngineRunAdmissionVerifier {
  verifyAdmittedRun(params: {
    readonly runId: string;
    readonly subjectId: string;
    readonly projectId: string | null;
    readonly conversationId: string;
    readonly toolName: string;
  }): { readonly admitted: boolean; readonly reason?: string | undefined };

  getConsumedApproval(params: {
    readonly approvalId: string;
    readonly runId: string;
    readonly toolCallId: string;
    readonly toolName: string;
    readonly toolRevision: string;
    readonly argumentFingerprint: string;
  }): { readonly valid: boolean; readonly approval?: PendingApprovalRecord | undefined; readonly reason?: string | undefined };
}

/**
 * Read-only tool metadata interface (R4-P1-04, R4-H02).
 * Completely omits executable functions to prevent direct execution bypasses.
 * Includes toolRevision to bind approvals and tickets to concrete implementation revisions.
 */
export interface ToolMetadata {
  readonly name: string;
  readonly description: string;
  readonly category: AgentToolCategory;
  readonly requiresHumanApproval: boolean;
  readonly toolRevision: string;
  readonly definitionHash: string;
  readonly validateArgs: (rawArgs: unknown) => { readonly ok: true; readonly data: unknown } | { readonly ok: false; readonly error: string };
}

/**
 * Recursive, deterministic canonical JSON serializer (R4-P2).
 * Preserves nested keys in sorted order, array ordering, distinguishes null from strings,
 * rejects non-finite numbers, circular references, sparse arrays, and non-plain object prototypes.
 * Enforces depth and size bounds.
 */
export function canonicalizeJson(
  value: unknown,
  depth = 0,
  seen = new Set<unknown>()
): string {
  if (depth > 15) {
    throw new Error("canonicalize_depth_exceeded: Object exceeds maximum nested depth of 15");
  }

  if (value === null) {
    return "null";
  }

  if (value === undefined) {
    throw new Error("unsupported_value: undefined is not permitted in canonical encoding");
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`unsupported_value: Non-finite number (${String(value)}) is not permitted`);
    }
    // Normalize -0 to 0
    return Object.is(value, -0) ? "0" : value.toString();
  }

  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  if (typeof value === "string") {
    return JSON.stringify(value);
  }

  if (typeof value === "bigint" || typeof value === "symbol" || typeof value === "function") {
    throw new Error(`unsupported_value: Type '${typeof value}' is not serializable`);
  }

  if (typeof value === "object") {
    if (seen.has(value)) {
      throw new Error("circular_reference_detected: Circular structures cannot be canonicalized");
    }

    if (Array.isArray(value)) {
      // Reject sparse arrays (R4-P2)
      if (Object.keys(value).length !== value.length) {
        throw new Error("unsupported_value: Sparse arrays are not permitted in canonical encoding");
      }
      seen.add(value);
      const items = value.map((item) => canonicalizeJson(item, depth + 1, seen));
      seen.delete(value);
      return `[${items.join(",")}]`;
    }

    // Plain object checks (R4-P2)
    if (Object.prototype.toString.call(value) !== "[object Object]") {
      throw new Error("unsupported_value: Only plain objects and arrays are permitted");
    }

    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) {
      throw new Error("unsupported_value: Only plain objects with standard Object prototype are permitted");
    }

    seen.add(value);
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const entries = keys.map((key) => {
      const canonicalKey = JSON.stringify(key);
      const canonicalVal = canonicalizeJson(obj[key], depth + 1, seen);
      return `${canonicalKey}:${canonicalVal}`;
    });
    seen.delete(value);
    const result = `{${entries.join(",")}}`;
    if (result.length > 100000) {
      throw new Error("canonicalize_size_exceeded: Serialized string exceeds 100000 characters");
    }
    return result;
  }

  throw new Error(`unsupported_value: Unknown type '${typeof value}'`);
}

export function computeCanonicalArgumentHash(args: Readonly<Record<string, unknown>>): string {
  const canonicalStr = canonicalizeJson(args);
  return createHash("sha256").update(canonicalStr, "utf8").digest("hex");
}

export function computeToolDefinitionHash(tool: {
  readonly name: string;
  readonly category: string;
  readonly description: string;
  readonly requiresHumanApproval: boolean;
}): string {
  const structured = {
    category: tool.category,
    description: tool.description,
    name: tool.name,
    requiresHumanApproval: tool.requiresHumanApproval,
  };
  const canonicalStr = canonicalizeJson(structured);
  return createHash("sha256").update(canonicalStr, "utf8").digest("hex");
}

export interface AgentToolResult {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly status: "success" | "error";
  readonly output: Readonly<Record<string, unknown>>;
  readonly syntheticProvenance: SyntheticProvenanceMarker;
  readonly completedAt: string;
  readonly errorMessage?: string | undefined;
}

export type AgentRunEvent =
  | { readonly type: "run_queued"; readonly timestamp: string; readonly runId: string }
  | { readonly type: "run_started"; readonly timestamp: string; readonly runId: string; readonly subjectId: string }
  | { readonly type: "tool_requested"; readonly timestamp: string; readonly runId: string; readonly toolCallId: string; readonly toolName: string }
  | { readonly type: "tool_authorization_evaluated"; readonly timestamp: string; readonly runId: string; readonly toolCallId: string; readonly authorized: boolean; readonly reason?: string | undefined }
  | { readonly type: "tool_waiting_approval"; readonly timestamp: string; readonly runId: string; readonly toolCallId: string; readonly approvalId: string }
  | { readonly type: "tool_approval_resolved"; readonly timestamp: string; readonly runId: string; readonly toolCallId: string; readonly approvalId: string; readonly approved: boolean }
  | { readonly type: "tool_started"; readonly timestamp: string; readonly runId: string; readonly toolCallId: string; readonly toolName: string }
  | { readonly type: "tool_completed"; readonly timestamp: string; readonly runId: string; readonly toolCallId: string; readonly toolName: string }
  | { readonly type: "tool_failed"; readonly timestamp: string; readonly runId: string; readonly toolCallId: string; readonly toolName: string; readonly error: string }
  | { readonly type: "cancel_requested"; readonly timestamp: string; readonly runId: string; readonly reason: string }
  | { readonly type: "budget_exhausted"; readonly timestamp: string; readonly runId: string; readonly metric: string; readonly limit: number }
  | { readonly type: "run_completed"; readonly timestamp: string; readonly runId: string; readonly usage: AgentResourceUsage }
  | { readonly type: "run_failed"; readonly timestamp: string; readonly runId: string; readonly errorCode: string; readonly message: string }
  | { readonly type: "run_cancelled"; readonly timestamp: string; readonly runId: string };

export interface AgentRunSuccessResult {
  readonly ok: true;
  readonly runId: string;
  readonly status: "completed";
  readonly output: LegalStructuredOutput;
  readonly usage: AgentResourceUsage;
  readonly isReplay: boolean;
  readonly completedAt: string;
  readonly events: readonly AgentRunEvent[];
}

export interface AgentRunErrorResult {
  readonly ok: false;
  readonly runId: string;
  readonly status: AgentRunStatus;
  readonly errorCode: string;
  readonly message: string;
  readonly usage: AgentResourceUsage;
  readonly isReplay: boolean;
  readonly failedAt: string;
  readonly events: readonly AgentRunEvent[];
  readonly details?: Readonly<Record<string, unknown>>;
}

export type AgentRunResult = AgentRunSuccessResult | AgentRunErrorResult;
