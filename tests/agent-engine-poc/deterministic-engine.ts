/**
 * Deterministic Legal Agent Prototype Engine
 * TASK: EVII-AGENT-ENGINE-POC-01 (REMEDIATED: EVII-AGENT-ENGINE-POC-01-R4)
 *
 * Implements an isolated, in-memory, deterministic execution flow with:
 * 1. Independent Trusted Execution Context (authenticatedSubjectId, authorizedProjectId, authorizedConversationId).
 * 2. Scope matching & fail-closed mismatch rejection.
 * 3. Atomic In-Flight & Terminal Idempotency Registry with forceToolName/forceToolArgs identity binding (R4-P1-03).
 * 4. Pre-admission authorization checks preventing unauthorized private metadata disclosure.
 * 5. Loss-free, structured canonical JSON serialization rejecting sparse arrays and prototype tampering (R4-P2).
 * 6. Decoupled authorization policy evaluation and unforgeable EngineExecutionCapability ticket issuance (R4-P0-01).
 * 7. Dispatch boundary independent recomputation of canonical argument hashes (R4-P0-02).
 * 8. Full operation identity binding in tickets (runId, toolCallId, toolName, subjectId, projectId, conversationId, toolDefinitionHash) (R4-P1-01).
 * 9. Two-phase human approval with dual-policy permission preservation (original admitted run policy + current execution policy) and tool definition tamper rejection (R4-P1-02).
 * 10. Read-only tool metadata access hiding executable functions (R4-P1-04).
 * 11. Comprehensive budget ceiling validation (trusted ceiling & requested budget) and step-by-step enforcement.
 * 12. Fail-closed evidence extraction on tool output schema mismatch.
 * 13. Strict calendar date validation rejecting impossible dates.
 * 14. Read-only tool memoization & mutating tool duplicate rejection.
 * 15. Runtime Zod schema validation of LegalStructuredOutput.
 *
 * STRICT TYPING: Zero 'as any', zero 'as unknown as ...', zero '@ts-ignore', zero suppressions.
 */

import { createHash, randomUUID } from "node:crypto";
import type {
  AgentRunRequest,
  AgentRunIdentity,
  AgentRunStatus,
  AgentRunEvent,
  AgentRunResult,
  AgentRunSuccessResult,
  AgentRunErrorResult,
  AgentExecutionBudget,
  AgentResourceUsage,
  AgentToolRequest,
  AgentToolResult,
  LegalStructuredOutput,
  ToolObservation,
  SyntheticEvidenceReference,
  TrustedAgentExecutionContext,
  AgentApprovalResolutionRequest,
  PendingApprovalRecord,
  VerifiedToolExecutionTicket,
  EngineRunAdmissionVerifier,
  RunJournalSnapshot,
} from "./contracts";
import {
  DEFAULT_AGENT_BUDGET,
  canonicalizeJson,
  computeCanonicalArgumentHash,
  computeToolDefinitionHash,
  legalStructuredOutputSchema,
} from "./contracts";
import { ToolRegistry } from "./tool-registry";
import {
  mockStatuteSearchOutputSchema,
  mockCourtCalendarOutputSchema,
} from "./mock-tools";

// Re-export canonicalizer utilities for test accessibility & backward compatibility
export { canonicalizeJson, computeCanonicalArgumentHash, computeToolDefinitionHash };

/**
 * Computes structured tool call fingerprint without delimiter-concatenation ambiguity (R4-P2).
 */
export function computeToolCallFingerprint(request: {
  readonly runId: string;
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}): string {
  const structuredData = {
    args: request.arguments,
    runId: request.runId,
    toolName: request.toolName,
  };
  const canonicalStr = canonicalizeJson(structuredData);
  return createHash("sha256").update(canonicalStr, "utf8").digest("hex");
}

/**
 * Computes comprehensive admission fingerprint including test-control forceTool options (R4-P1-03).
 * Prevents operation mutations across replay with identical idempotency keys.
 */
export function computeAdmissionFingerprint(params: {
  readonly trustedSubjectId: string;
  readonly trustedProjectId: string | null;
  readonly conversationId: string;
  readonly taskDescription: string;
  readonly effectivePermittedTools: readonly string[];
  readonly effectiveBudget: AgentExecutionBudget;
  readonly forceToolName?: string | undefined;
  readonly forceToolArgs?: Readonly<Record<string, unknown>> | undefined;
}): string {
  const structuredData = {
    sub: params.trustedSubjectId,
    proj: params.trustedProjectId, // literal null preserved
    conv: params.conversationId,
    task: params.taskDescription,
    tools: [...params.effectivePermittedTools].sort(),
    budget: {
      maxToolCalls: params.effectiveBudget.maxToolCalls,
      maxExecutionSteps: params.effectiveBudget.maxExecutionSteps,
      maxSyntheticUsageUnits: params.effectiveBudget.maxSyntheticUsageUnits,
      maxOutputLengthChars: params.effectiveBudget.maxOutputLengthChars,
    },
    ...(params.forceToolName !== undefined ? { forceTool: params.forceToolName } : {}),
    ...(params.forceToolArgs !== undefined ? { forceArgs: params.forceToolArgs } : {}),
  };
  const canonicalStr = canonicalizeJson(structuredData);
  return createHash("sha256").update(canonicalStr, "utf8").digest("hex");
}

export interface EngineExecutionOptions {
  readonly toolRegistry?: ToolRegistry | undefined;
  readonly now?: (() => Date) | undefined;
  readonly onBeforeToolExecute?: ((runId: string, ticket: VerifiedToolExecutionTicket) => Promise<void> | void) | undefined;
  readonly initialCancelRequested?: boolean | undefined;
  readonly forceToolName?: string | undefined;
  readonly forceToolArgs?: Readonly<Record<string, unknown>> | undefined;
  readonly approvalTtlMs?: number | undefined;
}

interface PendingToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly toolArgs: Readonly<Record<string, unknown>>;
  readonly stepsCount: number;
  readonly toolCallsCount: number;
  readonly syntheticUsageUnits: number;
}

export interface RunJournalEntry {
  readonly identity: AgentRunIdentity;
  readonly request: AgentRunRequest;
  readonly context: TrustedAgentExecutionContext;
  readonly effectivePermittedTools: readonly string[];
  readonly originalPermittedTools: readonly string[];
  readonly effectiveBudget: AgentExecutionBudget;
  readonly options: EngineExecutionOptions;
  status: AgentRunStatus;
  readonly events: AgentRunEvent[];
  readonly executedToolCalls: Set<string>;
  readonly memoizedReadOnlyResults: Map<string, AgentToolResult>;
  pendingToolCall?: PendingToolCall | undefined;
}

interface AdmissionRecord {
  readonly idempotencyKey: string;
  readonly fingerprint: string;
  readonly runId: string;
  readonly subjectId: string;
  readonly projectId: string | null;
  readonly conversationId: string;
  readonly admittedAt: string;
  status: AgentRunStatus;
  approvalId?: string | undefined;
  result?: AgentRunResult | undefined;
}

export class DeterministicAgentEngine {
  readonly #toolRegistry: ToolRegistry;
  readonly #defaultOptions: EngineExecutionOptions;
  readonly #runJournals = new Map<string, RunJournalEntry>();
  readonly #pendingApprovals = new Map<string, PendingApprovalRecord>();
  readonly #admissionRegistry = new Map<string, AdmissionRecord>();
  readonly #admissionVerifier: EngineRunAdmissionVerifier;

  constructor(toolRegistry?: ToolRegistry, options?: EngineExecutionOptions) {
    this.#toolRegistry = toolRegistry ?? new ToolRegistry();
    this.#defaultOptions = options ?? {};
    this.#admissionVerifier = {
      verifyAdmittedRun: (params) => {
        const journal = this.#runJournals.get(params.runId);
        if (!journal) {
          return { admitted: false, reason: `Run '${params.runId}' is not registered in engine run journals` };
        }
        if (journal.status !== "running") {
          if (journal.status === "waiting_approval") {
            if (!journal.pendingToolCall || journal.pendingToolCall.toolName !== params.toolName) {
              return { admitted: false, reason: `Run '${params.runId}' is waiting approval for a different tool` };
            }
          } else {
            return { admitted: false, reason: `Run '${params.runId}' is not in running state (current status: ${journal.status})` };
          }
        }
        if (journal.identity.subjectId !== params.subjectId) {
          return { admitted: false, reason: "Subject ID mismatch against admitted run journal" };
        }
        if (journal.identity.projectId !== params.projectId) {
          return { admitted: false, reason: "Project ID mismatch against admitted run journal" };
        }
        if (journal.identity.conversationId !== params.conversationId) {
          return { admitted: false, reason: "Conversation ID mismatch against admitted run journal" };
        }
        if (!journal.effectivePermittedTools.includes(params.toolName)) {
          return { admitted: false, reason: `Tool '${params.toolName}' is not in admitted permitted tools` };
        }
        return { admitted: true };
      },
      getConsumedApproval: (params) => {
        const pending = this.#pendingApprovals.get(params.approvalId);
        if (!pending) {
          return { valid: false, reason: `Approval '${params.approvalId}' does not exist in engine approval registry` };
        }
        if (pending.status !== "consumed") {
          return { valid: false, reason: `Approval '${params.approvalId}' is in '${pending.status}' state, expected 'consumed'` };
        }
        if (pending.runId !== params.runId) {
          return { valid: false, reason: "Approval runId mismatch" };
        }
        if (pending.toolCallId !== params.toolCallId) {
          return { valid: false, reason: "Approval toolCallId mismatch" };
        }
        if (pending.toolName !== params.toolName) {
          return { valid: false, reason: "Approval toolName mismatch" };
        }
        if (pending.toolRevision !== params.toolRevision) {
          return { valid: false, reason: "Approval toolRevision mismatch" };
        }
        if (pending.argumentFingerprint !== params.argumentFingerprint) {
          return { valid: false, reason: "Approval argument fingerprint mismatch" };
        }
        return { valid: true, approval: pending };
      },
    };
    this.#toolRegistry.bindAdmissionVerifier(this.#admissionVerifier);
  }

  getToolRegistry(): ToolRegistry {
    return this.#toolRegistry;
  }

  /**
   * Returns a detached immutable snapshot of a pending approval (H02 Protection).
   * External callers cannot mutate internal approval records or transition states.
   */
  getPendingApprovalSnapshot(approvalId: string): PendingApprovalRecord | undefined {
    const pending = this.#pendingApprovals.get(approvalId);
    if (!pending) return undefined;
    return Object.freeze({
      approvalId: pending.approvalId,
      runId: pending.runId,
      authenticatedSubjectId: pending.authenticatedSubjectId,
      authorizedProjectId: pending.authorizedProjectId,
      authorizedConversationId: pending.authorizedConversationId,
      toolCallId: pending.toolCallId,
      toolName: pending.toolName,
      toolRevision: pending.toolRevision,
      toolDefinitionHash: pending.toolDefinitionHash,
      argumentFingerprint: pending.argumentFingerprint,
      arguments: Object.freeze({ ...pending.arguments }),
      createdAt: pending.createdAt,
      expiresAt: pending.expiresAt,
      status: pending.status,
    });
  }

  /**
   * Returns a detached immutable projection of a run journal (H02 Protection).
   * Mutations to the projection cannot alter internal run journals, permissions or status.
   */
  getRunJournalSnapshot(runId: string): RunJournalSnapshot | undefined {
    const journal = this.#runJournals.get(runId);
    if (!journal) return undefined;
    return Object.freeze({
      runId: journal.identity.runId,
      subjectId: journal.identity.subjectId,
      projectId: journal.identity.projectId,
      conversationId: journal.identity.conversationId,
      status: journal.status,
      effectivePermittedTools: Object.freeze([...journal.effectivePermittedTools]),
      originalPermittedTools: Object.freeze([...journal.originalPermittedTools]),
      effectiveBudget: Object.freeze({ ...journal.effectiveBudget }),
      events: Object.freeze([...journal.events.map((e) => Object.freeze({ ...e }))]),
      pendingToolCall: journal.pendingToolCall
        ? Object.freeze({
            toolCallId: journal.pendingToolCall.toolCallId,
            toolName: journal.pendingToolCall.toolName,
            toolArgs: Object.freeze({ ...journal.pendingToolCall.toolArgs }),
            stepsCount: journal.pendingToolCall.stepsCount,
            toolCallsCount: journal.pendingToolCall.toolCallsCount,
            syntheticUsageUnits: journal.pendingToolCall.syntheticUsageUnits,
          })
        : undefined,
    });
  }

  /**
   * Main deterministic run execution method.
   * Adopts fail-closed security: rejects untrusted caller overrides and budget violations immediately.
   */
  async executeRun(
    request: AgentRunRequest,
    context: TrustedAgentExecutionContext,
    overrideOptions?: EngineExecutionOptions
  ): Promise<AgentRunResult> {
    const options: EngineExecutionOptions = {
      ...this.#defaultOptions,
      ...overrideOptions,
    };
    const nowFn = options.now ?? (() => new Date());
    const createdAt = nowFn().toISOString();
    const events: AgentRunEvent[] = [];

    // 0. Trusted budget ceiling sanity validation
    let ceiling: AgentExecutionBudget;
    try {
      ceiling = this.#validateSystemBudgetCeiling(context.systemBudgetCeiling);
    } catch (ceilingErr: unknown) {
      return {
        ok: false,
        runId: "invalid_run",
        status: "failed",
        errorCode: "invalid_trusted_budget_ceiling",
        message: ceilingErr instanceof Error ? ceilingErr.message : "System budget ceiling is invalid",
        usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
        isReplay: false,
        failedAt: createdAt,
        events: [],
      };
    }

    // 0.b Approval TTL validation (R3-P1-02)
    if (options.approvalTtlMs !== undefined) {
      if (
        typeof options.approvalTtlMs !== "number" ||
        !Number.isFinite(options.approvalTtlMs) ||
        !Number.isInteger(options.approvalTtlMs) ||
        options.approvalTtlMs <= 0 ||
        options.approvalTtlMs > 86400000
      ) {
        return {
          ok: false,
          runId: "invalid_run",
          status: "failed",
          errorCode: "invalid_approval_ttl",
          message: "approvalTtlMs must be a positive integer between 1 and 86400000 ms",
          usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
          isReplay: false,
          failedAt: createdAt,
          events: [],
        };
      }
    }

    // 0.c Task description validation
    if (!request.taskDescription || !request.taskDescription.trim()) {
      return {
        ok: false,
        runId: "invalid_run",
        status: "failed",
        errorCode: "invalid_task_description",
        message: "taskDescription must be a non-empty string",
        usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
        isReplay: false,
        failedAt: createdAt,
        events: [],
      };
    }

    // 1. Independent Scope Matching & Fail-Closed Enforcement
    if (request.subjectId !== context.authenticatedSubjectId) {
      return {
        ok: false,
        runId: "unauthorized",
        status: "failed",
        errorCode: "subject_mismatch",
        message: "Untrusted request subjectId does not match authenticated caller identity",
        usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
        isReplay: false,
        failedAt: createdAt,
        events: [],
      };
    }

    if (request.projectId !== context.authorizedProjectId) {
      return {
        ok: false,
        runId: "unauthorized",
        status: "failed",
        errorCode: "project_mismatch",
        message: "Untrusted request projectId does not match authorized project scope",
        usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
        isReplay: false,
        failedAt: createdAt,
        events: [],
      };
    }

    if (request.conversationId !== context.authorizedConversationId || !request.conversationId.trim()) {
      return {
        ok: false,
        runId: "unauthorized",
        status: "failed",
        errorCode: "conversation_mismatch",
        message: "Untrusted request conversationId does not match authorized conversation scope",
        usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
        isReplay: false,
        failedAt: createdAt,
        events: [],
      };
    }

    // 2. Derive Effective Tool Permissions (Request may only restrict, never expand)
    const effectivePermittedTools: readonly string[] = request.allowedTools
      ? context.permittedToolNames.filter((tool) => request.allowedTools?.includes(tool))
      : context.permittedToolNames;

    // 3. Validate & Resolve Budget against System Ceiling
    try {
      this.#validateRequestedBudget(request.budget);
    } catch (budgetErr: unknown) {
      return {
        ok: false,
        runId: "invalid_run",
        status: "failed",
        errorCode: "invalid_budget",
        message: budgetErr instanceof Error ? budgetErr.message : "Invalid budget parameters",
        usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
        isReplay: false,
        failedAt: createdAt,
        events: [],
      };
    }

    const effectiveBudget: AgentExecutionBudget = {
      maxToolCalls: Math.min(
        request.budget?.maxToolCalls ?? DEFAULT_AGENT_BUDGET.maxToolCalls,
        ceiling.maxToolCalls
      ),
      maxExecutionSteps: Math.min(
        request.budget?.maxExecutionSteps ?? DEFAULT_AGENT_BUDGET.maxExecutionSteps,
        ceiling.maxExecutionSteps
      ),
      maxSyntheticUsageUnits: Math.min(
        request.budget?.maxSyntheticUsageUnits ?? DEFAULT_AGENT_BUDGET.maxSyntheticUsageUnits,
        ceiling.maxSyntheticUsageUnits
      ),
      maxOutputLengthChars: Math.min(
        request.budget?.maxOutputLengthChars ?? DEFAULT_AGENT_BUDGET.maxOutputLengthChars,
        ceiling.maxOutputLengthChars
      ),
    };

    // 4. Compute Comprehensive Admission Fingerprint including test options (R4-P1-03)
    const admissionFingerprint = computeAdmissionFingerprint({
      trustedSubjectId: context.authenticatedSubjectId,
      trustedProjectId: context.authorizedProjectId,
      conversationId: context.authorizedConversationId,
      taskDescription: request.taskDescription,
      effectivePermittedTools,
      effectiveBudget,
      ...(options.forceToolName !== undefined ? { forceToolName: options.forceToolName } : {}),
      ...(options.forceToolArgs !== undefined ? { forceToolArgs: options.forceToolArgs } : {}),
    });

    // 5. In-Flight & Terminal Idempotency Registry Check
    const existingAdmission = this.#admissionRegistry.get(request.idempotencyKey);
    if (existingAdmission) {
      // PRE-ADMISSION SECURITY: Check authorization BEFORE returning any existing details
      if (
        context.authenticatedSubjectId !== existingAdmission.subjectId ||
        context.authorizedProjectId !== existingAdmission.projectId
      ) {
        return {
          ok: false,
          runId: "unauthorized",
          status: "failed",
          errorCode: "unauthorized_replay_attempt",
          message: "Current security context does not match cached run owner",
          usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
          isReplay: false,
          failedAt: nowFn().toISOString(),
          events: [],
        };
      }

      // Check fingerprint conflict (includes force options)
      if (existingAdmission.fingerprint !== admissionFingerprint) {
        return {
          ok: false,
          runId: existingAdmission.runId,
          status: "failed",
          errorCode: "idempotency_conflict",
          message: "Idempotency key reused with different execution parameters or scope",
          usage: existingAdmission.result?.usage ?? { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
          isReplay: false,
          failedAt: nowFn().toISOString(),
          events: [],
        };
      }

      // In-flight run duplicate submission
      if (existingAdmission.status === "running") {
        return {
          ok: false,
          runId: existingAdmission.runId,
          status: "running",
          errorCode: "run_in_flight",
          message: "Execution already in-flight for this idempotency key",
          usage: { toolCallsCount: 0, executionStepsCount: 1, syntheticUsageUnits: 25, outputLengthChars: 0 },
          isReplay: true,
          failedAt: nowFn().toISOString(),
          events: [],
        };
      }

      // Waiting approval duplicate submission
      if (existingAdmission.status === "waiting_approval") {
        return {
          ok: false,
          runId: existingAdmission.runId,
          status: "waiting_approval",
          errorCode: "tool_requires_approval",
          message: "Existing run is currently waiting for human approval",
          usage: existingAdmission.result?.usage ?? { toolCallsCount: 0, executionStepsCount: 1, syntheticUsageUnits: 25, outputLengthChars: 0 },
          isReplay: true,
          failedAt: nowFn().toISOString(),
          events: existingAdmission.result?.events ?? [],
          details: { approvalId: existingAdmission.approvalId, runId: existingAdmission.runId },
        };
      }

      // Completed / Terminal replay
      if (existingAdmission.result) {
        if (existingAdmission.result.ok) {
          return {
            ...existingAdmission.result,
            isReplay: true,
          };
        }
        return {
          ...existingAdmission.result,
          isReplay: true,
        };
      }
    }

    // 6. Create Run Identity & Record In-Flight Admission
    const runId = randomUUID();
    const identity: AgentRunIdentity = {
      runId,
      subjectId: context.authenticatedSubjectId,
      projectId: context.authorizedProjectId,
      conversationId: context.authorizedConversationId,
      idempotencyKey: request.idempotencyKey,
      requestFingerprint: admissionFingerprint,
      createdAt,
    };

    const executedToolCalls = new Set<string>();
    const memoizedReadOnlyResults = new Map<string, AgentToolResult>();

    // Reserve admission as in-flight ("running")
    const admissionRecord: AdmissionRecord = {
      idempotencyKey: request.idempotencyKey,
      fingerprint: admissionFingerprint,
      runId,
      subjectId: context.authenticatedSubjectId,
      projectId: context.authorizedProjectId,
      conversationId: context.authorizedConversationId,
      admittedAt: createdAt,
      status: "running",
    };
    this.#admissionRegistry.set(request.idempotencyKey, admissionRecord);

    events.push({ type: "run_queued", timestamp: createdAt, runId });
    events.push({ type: "run_started", timestamp: nowFn().toISOString(), runId, subjectId: context.authenticatedSubjectId });

    const journal: RunJournalEntry = {
      identity,
      request,
      context,
      effectivePermittedTools,
      originalPermittedTools: effectivePermittedTools,
      effectiveBudget,
      options,
      status: "running",
      events,
      executedToolCalls,
      memoizedReadOnlyResults,
    };
    this.#runJournals.set(runId, journal);

    let stepsCount = 1;
    let toolCallsCount = 0;
    let syntheticUsageUnits = 25;

    // Check pre-flight cancellation
    if (options.initialCancelRequested) {
      journal.status = "cancelled";
      admissionRecord.status = "cancelled";
      events.push({ type: "cancel_requested", timestamp: nowFn().toISOString(), runId, reason: "pre_execution_cancel" });
      events.push({ type: "run_cancelled", timestamp: nowFn().toISOString(), runId });
      const cancelResult: AgentRunErrorResult = {
        ok: false,
        runId,
        status: "cancelled",
        errorCode: "run_cancelled_by_caller",
        message: "Run was cancelled before execution started",
        usage: { toolCallsCount, executionStepsCount: stepsCount, syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: nowFn().toISOString(),
        events,
      };
      admissionRecord.result = cancelResult;
      return cancelResult;
    }

    // 7. Determine Tool Intent
    let selectedToolName = options.forceToolName;
    let selectedToolArgs = options.forceToolArgs;

    if (!selectedToolName) {
      const lower = request.taskDescription.toLowerCase();
      if (lower.includes("statute") || lower.includes("ley") || lower.includes("prescrip") || lower.includes("civil") || lower.includes("articulo") || lower.includes("artículo")) {
        selectedToolName = "mock_statute_search";
        selectedToolArgs = selectedToolArgs ?? {
          jurisdiction: "PE",
          query: "prescripción",
          maxResults: 2,
        };
      } else if (lower.includes("plazo") || lower.includes("dias") || lower.includes("días") || lower.includes("calendar")) {
        selectedToolName = "mock_court_calendar";
        selectedToolArgs = selectedToolArgs ?? {
          jurisdiction: "PE",
          startDate: "2026-07-25",
          businessDays: 5,
        };
      }
    }

    if (selectedToolName === "mock_statute_search" && !selectedToolArgs) {
      selectedToolArgs = {
        jurisdiction: "PE",
        query: "prescripción",
        maxResults: 2,
      };
    } else if (selectedToolName === "mock_court_calendar" && !selectedToolArgs) {
      selectedToolArgs = {
        jurisdiction: "PE",
        startDate: "2026-07-25",
        businessDays: 5,
      };
    }

    const toolObservations: ToolObservation[] = [];
    const syntheticEvidenceReferences: SyntheticEvidenceReference[] = [];
    const derivedFindings: string[] = [];
    const unverifiedClaims: string[] = [];

    // 8. Execute Tool Loop if tool selected
    if (selectedToolName) {
      stepsCount++;
      if (stepsCount > effectiveBudget.maxExecutionSteps) {
        return this.#failRun(journal, admissionRecord, "budget_exhausted_steps", "Maximum execution steps exceeded", toolCallsCount, stepsCount, syntheticUsageUnits, nowFn);
      }

      if (toolCallsCount + 1 > effectiveBudget.maxToolCalls) {
        return this.#failRun(journal, admissionRecord, "budget_exhausted_tools", "Maximum tool calls exceeded", toolCallsCount, stepsCount, syntheticUsageUnits, nowFn);
      }

      const toolCallId = `tc-${randomUUID()}`;
      const toolMeta = this.#toolRegistry.getToolMetadata(selectedToolName);
      const toolCategory = toolMeta?.category ?? "READ_ONLY";
      const toolRequest: AgentToolRequest = {
        toolCallId,
        runId,
        toolName: selectedToolName,
        category: toolCategory,
        arguments: selectedToolArgs ?? {},
        subjectId: context.authenticatedSubjectId,
        projectId: context.authorizedProjectId,
        conversationId: context.authorizedConversationId,
        requestedAt: nowFn().toISOString(),
      };

      events.push({ type: "tool_requested", timestamp: nowFn().toISOString(), runId, toolCallId, toolName: selectedToolName });

      let toolFingerprint: string;
      let toolArgumentHash: string;
      try {
        toolFingerprint = computeToolCallFingerprint({
          runId,
          toolName: selectedToolName,
          arguments: selectedToolArgs ?? {},
        });
        toolArgumentHash = computeCanonicalArgumentHash(selectedToolArgs ?? {});
      } catch (fpErr: unknown) {
        return this.#failRun(journal, admissionRecord, "invalid_tool_argument_serialization", fpErr instanceof Error ? fpErr.message : "Failed to canonicalize arguments", toolCallsCount, stepsCount, syntheticUsageUnits, nowFn);
      }

      // Duplicate Check with Read-Only Memoization
      if (toolCategory === "READ_ONLY" && memoizedReadOnlyResults.has(toolFingerprint)) {
        const memoized = memoizedReadOnlyResults.get(toolFingerprint)!;
        const extractErr = this.#extractObservations(selectedToolName, memoized, toolObservations, syntheticEvidenceReferences, derivedFindings);
        if (extractErr) {
          return this.#failRun(journal, admissionRecord, "tool_output_schema_violation", extractErr, toolCallsCount, stepsCount, syntheticUsageUnits, nowFn);
        }
      } else {
        if (executedToolCalls.has(toolFingerprint)) {
          return this.#failRun(journal, admissionRecord, "duplicate_tool_invocation", "Duplicate tool invocation detected in same run", toolCallsCount, stepsCount, syntheticUsageUnits, nowFn);
        }

        // Evaluate Authorization Policy (Pure Evaluation - Does NOT Mint Ticket) (R4-P0-01)
        const auth = this.#toolRegistry.evaluateAuthorization({
          request: toolRequest,
          trustedSubjectId: context.authenticatedSubjectId,
          trustedProjectId: context.authorizedProjectId,
          authorizedConversationId: context.authorizedConversationId,
          permittedTools: effectivePermittedTools,
          now: nowFn,
        });

        events.push({
          type: "tool_authorization_evaluated",
          timestamp: nowFn().toISOString(),
          runId,
          toolCallId,
          authorized: auth.authorized,
          ...(auth.reason !== undefined ? { reason: auth.reason } : {}),
        });

        if (!auth.authorized) {
          if (auth.requiresHumanApproval) {
            const approvalId = `appr-${randomUUID()}`;
            const now = nowFn();
            const ttlMs = options.approvalTtlMs ?? 300000;
            const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

            const pendingApproval: PendingApprovalRecord = {
              approvalId,
              runId,
              authenticatedSubjectId: context.authenticatedSubjectId,
              authorizedProjectId: context.authorizedProjectId,
              authorizedConversationId: context.authorizedConversationId,
              toolCallId,
              toolName: selectedToolName,
              toolRevision: toolMeta?.toolRevision ?? "",
              toolDefinitionHash: toolMeta?.definitionHash ?? "",
              argumentFingerprint: toolArgumentHash,
              arguments: selectedToolArgs ?? {},
              createdAt: now.toISOString(),
              expiresAt,
              status: "pending",
            };

            this.#pendingApprovals.set(approvalId, pendingApproval);
            journal.status = "waiting_approval";
            admissionRecord.status = "waiting_approval";
            admissionRecord.approvalId = approvalId;

            const updatedJournal: RunJournalEntry = {
              ...journal,
              status: "waiting_approval",
              pendingToolCall: {
                toolCallId,
                toolName: selectedToolName,
                toolArgs: selectedToolArgs ?? {},
                stepsCount,
                toolCallsCount,
                syntheticUsageUnits,
              },
            };
            this.#runJournals.set(runId, updatedJournal);

            events.push({ type: "tool_waiting_approval", timestamp: now.toISOString(), runId, toolCallId, approvalId });
            const waitingResult: AgentRunErrorResult = {
              ok: false,
              runId,
              status: "waiting_approval",
              errorCode: "tool_requires_approval",
              message: "Tool requires explicit human approval via separate resolution flow",
              usage: { toolCallsCount, executionStepsCount: stepsCount, syntheticUsageUnits, outputLengthChars: 0 },
              isReplay: false,
              failedAt: now.toISOString(),
              events,
              details: { approvalId, toolCallId, toolName: selectedToolName },
            };
            admissionRecord.result = waitingResult;
            return waitingResult;
          }

          return this.#failRun(journal, admissionRecord, "tool_authorization_denied", auth.reason ?? "Tool unauthorized", toolCallsCount, stepsCount, syntheticUsageUnits, nowFn);
        }

        // Issue execution ticket using admitted engine run verifier (R4.1-FIX)
        let executionTicket: VerifiedToolExecutionTicket;
        try {
          executionTicket = this.#toolRegistry.issueExecutionTicket({
            request: toolRequest,
            canonicalArgumentFingerprint: toolArgumentHash,
            now: nowFn,
          });
        } catch (ticketErr: unknown) {
          const errMsg = ticketErr instanceof Error ? ticketErr.message : "Failed to issue execution ticket";
          const errCode = errMsg.includes("invalid_tool_arguments") ? "tool_execution_failed" : "tool_authorization_denied";
          return this.#failRun(
            journal,
            admissionRecord,
            errCode,
            errMsg,
            toolCallsCount,
            stepsCount,
            syntheticUsageUnits,
            nowFn
          );
        }

        // Cancellation hook / test interception check right before tool execution
        if (options.onBeforeToolExecute) {
          await options.onBeforeToolExecute(runId, executionTicket);
        }

        // Execute Tool coupled with verified ticket (R4-P0-02)
        events.push({ type: "tool_started", timestamp: nowFn().toISOString(), runId, toolCallId, toolName: selectedToolName });
        toolCallsCount++;
        syntheticUsageUnits += 80;

        if (syntheticUsageUnits > effectiveBudget.maxSyntheticUsageUnits) {
          return this.#failRun(journal, admissionRecord, "budget_exhausted_units", "Synthetic usage units exceeded", toolCallsCount, stepsCount, syntheticUsageUnits, nowFn);
        }

        const toolResult: AgentToolResult = await this.#toolRegistry.executeAuthorizedTool({
          ticket: executionTicket,
          request: toolRequest,
          now: nowFn,
        });

        executedToolCalls.add(toolFingerprint);
        if (toolCategory === "READ_ONLY") {
          memoizedReadOnlyResults.set(toolFingerprint, toolResult);
        }

        if (toolResult.status === "error") {
          events.push({ type: "tool_failed", timestamp: nowFn().toISOString(), runId, toolCallId, toolName: selectedToolName, error: toolResult.errorMessage ?? "unknown_error" });
          return this.#failRun(journal, admissionRecord, "tool_execution_failed", toolResult.errorMessage ?? "Tool execution failed", toolCallsCount, stepsCount, syntheticUsageUnits, nowFn);
        }

        events.push({ type: "tool_completed", timestamp: nowFn().toISOString(), runId, toolCallId, toolName: selectedToolName });
        const extractErr = this.#extractObservations(selectedToolName, toolResult, toolObservations, syntheticEvidenceReferences, derivedFindings);
        if (extractErr) {
          return this.#failRun(journal, admissionRecord, "tool_output_schema_violation", extractErr, toolCallsCount, stepsCount, syntheticUsageUnits, nowFn);
        }
      }
    } else {
      unverifiedClaims.push("No se ejecutaron herramientas legales para verificar la consulta solicitada.");
    }

    stepsCount++;
    syntheticUsageUnits += 50;

    if (syntheticUsageUnits > effectiveBudget.maxSyntheticUsageUnits) {
      return this.#failRun(journal, admissionRecord, "budget_exhausted_units", "Synthetic usage units exceeded during synthesis", toolCallsCount, stepsCount, syntheticUsageUnits, nowFn);
    }

    // 9. Synthesize Output & Validate Runtime Contract
    const completedAt = nowFn().toISOString();
    const rawOutput: LegalStructuredOutput = {
      summary: `Análisis jurídico determinista completado para tarea: ${request.taskDescription}`,
      inputFacts: [request.taskDescription],
      toolObservations,
      syntheticEvidenceReferences,
      derivedFindings: derivedFindings.length > 0
        ? derivedFindings
        : ["No se generaron hallazgos normativos concluyentes sin invocación de herramientas."],
      unverifiedClaims: unverifiedClaims.length > 0
        ? unverifiedClaims
        : ["Las conclusiones se basan estrictamente en datos sintéticos del entorno de pruebas."],
      suggestedNextActions: [
        "Verificar antecedentes procesales con las partes interesadas.",
        "Monitorear publicaciones oficiales del diario oficial para confirmar vigencia de normas.",
      ],
      executionMetadata: {
        runId,
        completedAt,
        engineKind: "engine_neutral_poc",
        simulatedDisclaimer:
          "AVISO: PROTOTIPO DE LABORATORIO - SIMULACIÓN DETERMINISTA SINTÉTICA (BúhoLex EVII / MisharuDeep). No constituye asesoramiento legal formal ni patrocinio vinculante.",
      },
    };

    // Output length budget validation
    const outputString = JSON.stringify(rawOutput);
    const outputLengthChars = outputString.length;
    if (outputLengthChars > effectiveBudget.maxOutputLengthChars) {
      events.push({ type: "budget_exhausted", timestamp: completedAt, runId, metric: "outputLengthChars", limit: effectiveBudget.maxOutputLengthChars });
      return this.#failRun(journal, admissionRecord, "budget_exhausted_output", `Output length (${outputLengthChars}) exceeded budget ceiling (${effectiveBudget.maxOutputLengthChars})`, toolCallsCount, stepsCount, syntheticUsageUnits, nowFn, outputLengthChars);
    }

    // Runtime Schema Validation (Fail-closed)
    const parsedOutput = legalStructuredOutputSchema.safeParse(rawOutput);
    if (!parsedOutput.success) {
      const issueDetails = parsedOutput.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      return this.#failRun(journal, admissionRecord, "invalid_legal_output_schema", `Synthesized output violated runtime schema: ${issueDetails}`, toolCallsCount, stepsCount, syntheticUsageUnits, nowFn, outputLengthChars);
    }

    journal.status = "completed";
    admissionRecord.status = "completed";
    const usage: AgentResourceUsage = {
      toolCallsCount,
      executionStepsCount: stepsCount,
      syntheticUsageUnits,
      outputLengthChars,
    };

    events.push({ type: "run_completed", timestamp: completedAt, runId, usage });

    const successResult: AgentRunSuccessResult = {
      ok: true,
      runId,
      status: "completed",
      output: parsedOutput.data,
      usage,
      isReplay: false,
      completedAt,
      events,
    };

    admissionRecord.result = successResult;
    return successResult;
  }

  /**
   * Two-phase Human Approval Resolution Flow (R4-P1-02).
   * Validates:
   * - Caller decision authenticity and approval TTL.
   * - Scope matching (authenticatedSubjectId, authorizedProjectId, authorizedConversationId).
   * - Preservation of BOTH original run effective permissions AND current execution permissions.
   * - Tool definition tamper resistance across the approval lifecycle.
   * - Canonical argument integrity recomputation.
   * - Single-use consumption locked before privileged ticket issuance and tool execution.
   */
  async resolveApproval(
    resolution: AgentApprovalResolutionRequest,
    context: TrustedAgentExecutionContext,
    overrideOptions?: EngineExecutionOptions
  ): Promise<AgentRunResult> {
    const options: EngineExecutionOptions = {
      ...this.#defaultOptions,
      ...overrideOptions,
    };
    const nowFn = options.now ?? (() => new Date());
    const decidedAt = nowFn().toISOString();

    const pending = this.#pendingApprovals.get(resolution.approvalId);
    if (!pending) {
      return {
        ok: false,
        runId: "unknown",
        status: "failed",
        errorCode: "approval_not_found",
        message: `Approval request '${resolution.approvalId}' was not found`,
        usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: [],
      };
    }

    // Atomic Status Check (Single-use lock)
    if (pending.status !== "pending") {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "approval_already_consumed",
        message: `Approval request '${resolution.approvalId}' has already been resolved or expired (status: ${pending.status})`,
        usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: [],
      };
    }

    // TTL Check
    const expiresAtMs = new Date(pending.expiresAt).getTime();
    if (nowFn().getTime() > expiresAtMs) {
      pending.status = "expired";
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "approval_expired",
        message: `Approval request '${resolution.approvalId}' has expired`,
        usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: [],
      };
    }

    // Revalidate Caller Security Scope on Resumption
    if (
      pending.authenticatedSubjectId !== context.authenticatedSubjectId ||
      pending.authorizedProjectId !== context.authorizedProjectId ||
      pending.authorizedConversationId !== context.authorizedConversationId
    ) {
      return {
        ok: false,
        runId: "unauthorized",
        status: "failed",
        errorCode: "approval_unauthorized_scope",
        message: "Resumption caller scope does not match original approval subject or project scope",
        usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: [],
      };
    }

    const journal = this.#runJournals.get(pending.runId);
    if (!journal || !journal.pendingToolCall) {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "run_journal_missing",
        message: "Run journal or pending tool call missing for approval resumption",
        usage: { toolCallsCount: 0, executionStepsCount: 0, syntheticUsageUnits: 0, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: [],
      };
    }

    const pendingCall = journal.pendingToolCall;

    // R4-P1-02: Require tool to be authorized by BOTH:
    // 1. Current trusted execution policy
    if (!context.permittedToolNames.includes(pending.toolName)) {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "tool_permission_revoked",
        message: `Tool '${pending.toolName}' is no longer permitted under current trusted policy`,
        usage: { toolCallsCount: 0, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
    }

    // 2. Original admitted run's effective permission boundary (expanded current permissions must not expand original run)
    if (!journal.originalPermittedTools.includes(pending.toolName)) {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "tool_not_permitted_by_original_policy",
        message: `Tool '${pending.toolName}' was not permitted under original admitted run permissions`,
        usage: { toolCallsCount: 0, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
    }

    // R4-P1-04: Use read-only metadata accessor
    const toolMeta = this.#toolRegistry.getToolMetadata(pending.toolName);
    if (!toolMeta) {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "tool_not_found",
        message: `Tool '${pending.toolName}' not found in registry`,
        usage: { toolCallsCount: 0, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
    }

    // R4-H02: Check tool implementation revision has not changed since approval was requested
    if (toolMeta.toolRevision !== pending.toolRevision) {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "tool_revision_mismatch",
        message: `Tool '${pending.toolName}' implementation revision was replaced since approval was requested`,
        usage: { toolCallsCount: 0, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
    }

    // R4-P1-02: Check tool definition has not mutated since approval was requested
    if (toolMeta.definitionHash !== pending.toolDefinitionHash) {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "tool_definition_mutated",
        message: `Tool '${pending.toolName}' security definition was mutated since approval was requested`,
        usage: { toolCallsCount: 0, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
    }

    // Verify canonical argument fingerprint matches
    const currentArgHash = computeCanonicalArgumentHash(pending.arguments);
    if (currentArgHash !== pending.argumentFingerprint) {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "argument_fingerprint_mismatch",
        message: "Pending argument fingerprint does not match canonical encoding",
        usage: { toolCallsCount: 0, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
    }

    // Revalidate arguments against tool schema
    const validation = toolMeta.validateArgs(pending.arguments);
    if (!validation.ok) {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "invalid_tool_arguments",
        message: `Pending arguments failed schema validation: ${validation.error}`,
        usage: { toolCallsCount: 0, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
    }

    // Enforce remaining budget before execution
    if (pendingCall.stepsCount + 1 > journal.effectiveBudget.maxExecutionSteps) {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "budget_exhausted_steps",
        message: "Maximum execution steps exceeded on approval resumption",
        usage: { toolCallsCount: pendingCall.toolCallsCount, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
    }

    if (pendingCall.toolCallsCount + 1 > journal.effectiveBudget.maxToolCalls) {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "budget_exhausted_tools",
        message: "Maximum tool calls exceeded on approval resumption",
        usage: { toolCallsCount: pendingCall.toolCallsCount, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
    }

    if (pendingCall.syntheticUsageUnits + 80 > journal.effectiveBudget.maxSyntheticUsageUnits) {
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "budget_exhausted_units",
        message: "Synthetic usage units exceeded on approval resumption",
        usage: { toolCallsCount: pendingCall.toolCallsCount, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
    }

    const admissionRecord = this.#admissionRegistry.get(journal.request.idempotencyKey);

    // Handle Rejection
    if (resolution.decision === "deny") {
      pending.status = "rejected";
      journal.status = "failed";
      if (admissionRecord) {
        admissionRecord.status = "failed";
      }
      journal.events.push({
        type: "tool_approval_resolved",
        timestamp: decidedAt,
        runId: pending.runId,
        toolCallId: pending.toolCallId,
        approvalId: pending.approvalId,
        approved: false,
      });
      journal.events.push({
        type: "run_failed",
        timestamp: decidedAt,
        runId: pending.runId,
        errorCode: "human_approval_denied",
        message: resolution.reason ?? "Tool execution denied by operator",
      });

      const denyResult: AgentRunErrorResult = {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "human_approval_denied",
        message: resolution.reason ?? "Tool execution denied by operator",
        usage: { toolCallsCount: 0, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
      if (admissionRecord) {
        admissionRecord.result = denyResult;
      }
      return denyResult;
    }

    // Handle Approval: Single-use consumption locked BEFORE execution (R4-P0-01)
    pending.status = "consumed";
    journal.status = "running";
    if (admissionRecord) {
      admissionRecord.status = "running";
    }

    journal.events.push({
      type: "tool_approval_resolved",
      timestamp: decidedAt,
      runId: pending.runId,
      toolCallId: pending.toolCallId,
      approvalId: pending.approvalId,
      approved: true,
    });

    const toolRequest: AgentToolRequest = {
      toolCallId: pendingCall.toolCallId,
      runId: pending.runId,
      toolName: pendingCall.toolName,
      category: toolMeta.category,
      arguments: pendingCall.toolArgs,
      subjectId: context.authenticatedSubjectId,
      projectId: context.authorizedProjectId,
      conversationId: context.authorizedConversationId,
      requestedAt: decidedAt,
    };

    // Obtain verified execution ticket from ToolRegistry presenting consumed approval (R4.1-FIX)
    let ticket: VerifiedToolExecutionTicket;
    try {
      ticket = this.#toolRegistry.issueExecutionTicket({
        request: toolRequest,
        canonicalArgumentFingerprint: pending.argumentFingerprint,
        approvalId: pending.approvalId,
        now: nowFn,
      });
    } catch (ticketErr: unknown) {
      journal.status = "failed";
      if (admissionRecord) {
        admissionRecord.status = "failed";
      }
      return {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "tool_authorization_denied",
        message: ticketErr instanceof Error ? ticketErr.message : "Authorization ticket generation failed on approval resumption",
        usage: { toolCallsCount: pendingCall.toolCallsCount, executionStepsCount: pendingCall.stepsCount, syntheticUsageUnits: pendingCall.syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
    }

    journal.events.push({ type: "tool_started", timestamp: decidedAt, runId: pending.runId, toolCallId: pendingCall.toolCallId, toolName: pendingCall.toolName });
    const toolCallsCount = pendingCall.toolCallsCount + 1;
    let syntheticUsageUnits = pendingCall.syntheticUsageUnits + 80;
    let stepsCount = pendingCall.stepsCount + 1;

    const toolResult = await this.#toolRegistry.executeAuthorizedTool({
      ticket,
      request: toolRequest,
      now: nowFn,
    });

    const toolFingerprint = computeToolCallFingerprint({
      runId: pending.runId,
      toolName: pendingCall.toolName,
      arguments: pendingCall.toolArgs,
    });
    journal.executedToolCalls.add(toolFingerprint);

    if (toolResult.status === "error") {
      journal.status = "failed";
      if (admissionRecord) {
        admissionRecord.status = "failed";
      }
      journal.events.push({ type: "tool_failed", timestamp: decidedAt, runId: pending.runId, toolCallId: pendingCall.toolCallId, toolName: pendingCall.toolName, error: toolResult.errorMessage ?? "tool_error" });
      journal.events.push({ type: "run_failed", timestamp: decidedAt, runId: pending.runId, errorCode: "tool_execution_failed", message: toolResult.errorMessage ?? "Tool failed" });
      const errResult: AgentRunErrorResult = {
        ok: false,
        runId: pending.runId,
        status: "failed",
        errorCode: "tool_execution_failed",
        message: toolResult.errorMessage ?? "Tool failed",
        usage: { toolCallsCount, executionStepsCount: stepsCount, syntheticUsageUnits, outputLengthChars: 0 },
        isReplay: false,
        failedAt: decidedAt,
        events: journal.events,
      };
      if (admissionRecord) {
        admissionRecord.result = errResult;
      }
      return errResult;
    }

    journal.events.push({ type: "tool_completed", timestamp: decidedAt, runId: pending.runId, toolCallId: pendingCall.toolCallId, toolName: pendingCall.toolName });

    const toolObservations: ToolObservation[] = [
      {
        toolName: pendingCall.toolName,
        observationText: `Acción externa ejecutada con aprobación humana explícita (${pending.approvalId}).`,
        syntheticProvenance: toolResult.syntheticProvenance,
      },
    ];

    stepsCount++;
    syntheticUsageUnits += 50;

    const completedAt = nowFn().toISOString();
    const rawOutput: LegalStructuredOutput = {
      summary: `Acción autorizada '${pendingCall.toolName}' ejecutada con éxito tras aprobación humana.`,
      inputFacts: [journal.request.taskDescription],
      toolObservations,
      syntheticEvidenceReferences: [],
      derivedFindings: [`Operación de efecto lateral completada bajo ticket ${ticket.ticketId}.`],
      unverifiedClaims: ["Ejecución de acción externa autorizada confirmada en registro determinista."],
      suggestedNextActions: ["Notificar a las partes sobre la ejecución del trámite legal."],
      executionMetadata: {
        runId: pending.runId,
        completedAt,
        engineKind: "engine_neutral_poc",
        simulatedDisclaimer: "AVISO: Resultado simulado emitido por BúhoLex EVII.",
      },
    };

    const parsedOutput = legalStructuredOutputSchema.safeParse(rawOutput);
    if (!parsedOutput.success) {
      return this.#failRun(journal, admissionRecord!, "invalid_legal_output_schema", "Synthesized output failed schema", toolCallsCount, stepsCount, syntheticUsageUnits, nowFn);
    }

    journal.status = "completed";
    if (admissionRecord) {
      admissionRecord.status = "completed";
    }

    const usage: AgentResourceUsage = {
      toolCallsCount,
      executionStepsCount: stepsCount,
      syntheticUsageUnits,
      outputLengthChars: JSON.stringify(parsedOutput.data).length,
    };

    journal.events.push({ type: "run_completed", timestamp: completedAt, runId: pending.runId, usage });

    const successResult: AgentRunSuccessResult = {
      ok: true,
      runId: pending.runId,
      status: "completed",
      output: parsedOutput.data,
      usage,
      isReplay: false,
      completedAt,
      events: journal.events,
    };

    if (admissionRecord) {
      admissionRecord.result = successResult;
    }
    return successResult;
  }

  #failRun(
    journal: RunJournalEntry,
    admission: AdmissionRecord,
    errorCode: string,
    message: string,
    toolCallsCount: number,
    executionStepsCount: number,
    syntheticUsageUnits: number,
    nowFn: () => Date,
    outputLengthChars = 0
  ): AgentRunErrorResult {
    journal.status = "failed";
    admission.status = "failed";
    journal.events.push({ type: "run_failed", timestamp: nowFn().toISOString(), runId: journal.identity.runId, errorCode, message });
    const errResult: AgentRunErrorResult = {
      ok: false,
      runId: journal.identity.runId,
      status: "failed",
      errorCode,
      message,
      usage: { toolCallsCount, executionStepsCount, syntheticUsageUnits, outputLengthChars },
      isReplay: false,
      failedAt: nowFn().toISOString(),
      events: journal.events,
    };
    admission.result = errResult;
    return errResult;
  }

  #validateSystemBudgetCeiling(ceiling: unknown): AgentExecutionBudget {
    if (typeof ceiling !== "object" || ceiling === null) {
      throw new Error("systemBudgetCeiling must be a non-null object");
    }
    const c = ceiling as Partial<AgentExecutionBudget>;
    const metrics = ["maxToolCalls", "maxExecutionSteps", "maxSyntheticUsageUnits", "maxOutputLengthChars"] as const;
    for (const m of metrics) {
      const val = c[m];
      if (typeof val !== "number" || !Number.isFinite(val) || !Number.isInteger(val) || val < 0) {
        throw new Error(`systemBudgetCeiling metric '${m}' must be a non-negative finite integer, received: ${String(val)}`);
      }
    }
    return ceiling as AgentExecutionBudget;
  }

  #validateRequestedBudget(budget?: Partial<AgentExecutionBudget>): void {
    if (!budget) return;
    const metrics = ["maxToolCalls", "maxExecutionSteps", "maxSyntheticUsageUnits", "maxOutputLengthChars"] as const;
    for (const metric of metrics) {
      const val = budget[metric];
      if (val !== undefined) {
        if (typeof val !== "number" || !Number.isFinite(val) || !Number.isInteger(val) || val < 0) {
          throw new Error(`Metric '${metric}' must be a non-negative finite integer, received: ${String(val)}`);
        }
      }
    }
  }

  /**
   * Extracts observations from tool output.
   * Enforces fail-closed validation: if output fails schema, returns an error string instead of silently dropping it.
   */
  #extractObservations(
    selectedToolName: string,
    toolResult: AgentToolResult,
    toolObservations: ToolObservation[],
    syntheticEvidenceReferences: SyntheticEvidenceReference[],
    derivedFindings: string[]
  ): string | undefined {
    if (selectedToolName === "mock_statute_search") {
      const parsed = mockStatuteSearchOutputSchema.safeParse(toolResult.output);
      if (!parsed.success) {
        return `mock_statute_search output failed schema validation: ${parsed.error.issues.map((i) => i.message).join("; ")}`;
      }
      const statuteOut = parsed.data;
      toolObservations.push({
        toolName: "mock_statute_search",
        observationText: `Búsqueda sintética identificó ${statuteOut.matchedCount} norma(s) relacionada(s).`,
        syntheticProvenance: statuteOut.syntheticProvenance,
      });

      for (const rec of statuteOut.records) {
        syntheticEvidenceReferences.push({
          identifier: rec.statuteId,
          title: `${rec.codeName} - ${rec.articleNumber}`,
          citationText: rec.contentSnippet,
          syntheticMarker: true,
        });
        derivedFindings.push(`Conforme al ${rec.codeName} (${rec.articleNumber}): ${rec.title}.`);
      }
      return undefined;
    }

    if (selectedToolName === "mock_court_calendar") {
      const parsed = mockCourtCalendarOutputSchema.safeParse(toolResult.output);
      if (!parsed.success) {
        return `mock_court_calendar output failed schema validation: ${parsed.error.issues.map((i) => i.message).join("; ")}`;
      }
      const calOut = parsed.data;
      toolObservations.push({
        toolName: "mock_court_calendar",
        observationText: `Cómputo determinista para ${calOut.businessDaysRequested} días hábiles desde ${calOut.startDate} fija vencimiento en ${calOut.deadlineDate}.`,
        syntheticProvenance: calOut.syntheticProvenance,
      });
      derivedFindings.push(`Fecha de vencimiento calculada: ${calOut.deadlineDate} (días inhábiles excluidos: ${calOut.excludedWeekendsCount} fin de semana, ${calOut.excludedHolidaysCount} feriados).`);
      return undefined;
    }

    toolObservations.push({
      toolName: selectedToolName,
      observationText: `Ejecución de ${selectedToolName} completada con estado success.`,
      syntheticProvenance: toolResult.syntheticProvenance,
    });
    return undefined;
  }
}
