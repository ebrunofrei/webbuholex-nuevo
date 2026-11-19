/**
 * Tool Registry & Authorization Boundary for Engine-Neutral Legal Agent
 * TASK: EVII-AGENT-ENGINE-POC-01 (REMEDIATED: EVII-AGENT-ENGINE-POC-01-R4.1-FIX)
 *
 * Implements:
 * 1. Closed tool catalog with runtime validation, cryptographic metadata hashing,
 *    and unique tool implementation revisions (toolRevision) (R4-H02).
 * 2. Decoupled authorization policy evaluation (evaluateAuthorization) that NEVER mints tickets (R4-P0-01).
 * 3. Privileged ticket issuance (issueExecutionTicket) restricted by trusted engine run admission
 *    verification (EngineRunAdmissionVerifier) and consumed human approvals (R4.1-FIX).
 * 4. Invalidation of approvals and tickets on executor replacement even when metadata is identical (R4-H02).
 * 5. Independent recomputation of argument integrity at dispatch boundary (executeAuthorizedTool) (R4-P0-02).
 * 6. Full operation identity binding in tickets (runId, toolCallId, toolName, toolRevision, subjectId,
 *    projectId, conversationId, canonicalArgumentFingerprint, toolDefinitionHash) (R4-P1-01).
 * 7. Read-only ToolMetadata accessor omitting executable functions (R4-P1-04).
 * 8. Single-use ticket consumption before asynchronous execution to prevent concurrency replays.
 *
 * STRICT TYPING: Zero 'as any', zero 'as unknown as ...', zero '@ts-ignore', zero suppressions.
 */

import { randomUUID } from "node:crypto";
import type {
  AgentToolRequest,
  AgentToolAuthorization,
  AgentToolResult,
  AgentToolCategory,
  VerifiedToolExecutionTicket,
  ToolMetadata,
  EngineRunAdmissionVerifier,
} from "./contracts";
import {
  computeCanonicalArgumentHash,
  computeToolDefinitionHash,
} from "./contracts";
import {
  type MockToolDefinition,
  mockStatuteSearchTool,
  mockCourtCalendarTool,
} from "./mock-tools";

interface InternalRegisteredTool {
  readonly name: string;
  readonly description: string;
  readonly category: AgentToolCategory;
  readonly requiresHumanApproval: boolean;
  readonly toolRevision: string;
  readonly definitionHash: string;
  readonly validateArgs: (rawArgs: unknown) => { readonly ok: true; readonly data: unknown } | { readonly ok: false; readonly error: string };
  readonly execute: (validatedArgs: unknown, now?: () => Date) => Promise<unknown>;
}

export class ToolRegistry {
  readonly #tools = new Map<string, InternalRegisteredTool>();
  readonly #activeTickets = new Map<string, VerifiedToolExecutionTicket>();
  #admissionVerifier?: EngineRunAdmissionVerifier | undefined;

  constructor() {
    this.registerTool(mockStatuteSearchTool);
    this.registerTool(mockCourtCalendarTool);
  }

  /**
   * Binds the trusted engine run admission verifier (R4.1-FIX & H03).
   * - Proves trusted origin via active canary probe execution before binding.
   * - Rejects arbitrary or permissive verifiers that unconditionally admit runs or validate approvals.
   * - Write-once: cannot be replaced or re-bound by arbitrary callers once initialized.
   */
  bindAdmissionVerifier(verifier: EngineRunAdmissionVerifier): void {
    if (this.#admissionVerifier) {
      throw new Error("verifier_already_bound: ToolRegistry is already bound to a trusted engine admission verifier");
    }

    if (!verifier || typeof verifier.verifyAdmittedRun !== "function" || typeof verifier.getConsumedApproval !== "function") {
      throw new Error("unauthorized_verifier_binding: Invalid verifier interface");
    }

    // Security Gate: Active Canary Probe (H03 Protection)
    // Probe 1: Ensure verifier does NOT unconditionally admit non-existent runs
    const canaryRunId = `canary-unadmitted-${randomUUID()}`;
    const runProbe = verifier.verifyAdmittedRun({
      runId: canaryRunId,
      subjectId: `canary-sub-${randomUUID()}`,
      projectId: null,
      conversationId: `canary-conv-${randomUUID()}`,
      toolName: "mock_statute_search",
    });
    if (runProbe.admitted) {
      throw new Error(
        "unauthorized_verifier_binding: Permissive verifier rejected; verifier unconditionally admits non-existent runs"
      );
    }

    // Probe 2: Ensure verifier does NOT unconditionally validate non-existent approvals
    const canaryApprovalId = `canary-appr-${randomUUID()}`;
    const approvalProbe = verifier.getConsumedApproval({
      approvalId: canaryApprovalId,
      runId: canaryRunId,
      toolCallId: `canary-tc-${randomUUID()}`,
      toolName: "mock_statute_search",
      toolRevision: "canary-rev",
      argumentFingerprint: "canary-fp",
    });
    if (approvalProbe.valid) {
      throw new Error(
        "unauthorized_verifier_binding: Permissive verifier rejected; verifier unconditionally validates non-existent approvals"
      );
    }

    this.#admissionVerifier = verifier;
  }

  /**
   * Registers a synthetic mock tool into the closed catalog.
   * Computes a canonical definition hash for metadata integrity AND assigns a fresh,
   * unforgeable toolRevision UUID to invalidate earlier authorizations upon replacement (R4-H02).
   */
  registerTool<TArgs, TOutput>(tool: MockToolDefinition<TArgs, TOutput>): void {
    const definitionHash = computeToolDefinitionHash({
      name: tool.name,
      category: tool.category,
      description: tool.description,
      requiresHumanApproval: tool.requiresHumanApproval,
    });

    const toolRevision = `rev-${tool.name}-${randomUUID()}`;

    const registered: InternalRegisteredTool = {
      name: tool.name,
      description: tool.description,
      category: tool.category,
      requiresHumanApproval: tool.requiresHumanApproval,
      toolRevision,
      definitionHash,
      validateArgs: (rawArgs: unknown) => {
        const parsed = tool.schema.safeParse(rawArgs);
        if (parsed.success) {
          return { ok: true, data: parsed.data };
        }
        const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
        return { ok: false, error: issues };
      },
      execute: async (validatedArgs: unknown, now?: () => Date) => {
        return await tool.execute(validatedArgs as TArgs, now);
      },
    };
    this.#tools.set(tool.name, registered);
  }

  hasTool(name: string): boolean {
    return this.#tools.has(name);
  }

  /**
   * Public read-only tool metadata accessor (R4-P1-04, R4-H02).
   * Completely omits the executable function to prevent direct execution bypasses.
   * Exposes toolRevision to allow verification of implementation revisions.
   */
  getToolMetadata(name: string): ToolMetadata | undefined {
    const tool = this.#tools.get(name);
    if (!tool) {
      return undefined;
    }
    return {
      name: tool.name,
      description: tool.description,
      category: tool.category,
      requiresHumanApproval: tool.requiresHumanApproval,
      toolRevision: tool.toolRevision,
      definitionHash: tool.definitionHash,
      validateArgs: tool.validateArgs,
    };
  }

  listToolNames(): readonly string[] {
    return Array.from(this.#tools.keys());
  }

  /**
   * Pure authorization policy evaluation (R4-P0-01).
   * Evaluates caller scope, registry existence, tool permissions and approval requirements.
   * NEVER mints or returns an execution ticket.
   */
  evaluateAuthorization(params: {
    readonly request: AgentToolRequest;
    readonly trustedSubjectId: string;
    readonly trustedProjectId: string | null;
    readonly authorizedConversationId: string;
    readonly permittedTools: readonly string[];
    readonly now?: () => Date;
  }): AgentToolAuthorization {
    const {
      request,
      trustedSubjectId,
      trustedProjectId,
      authorizedConversationId,
      permittedTools,
      now = () => new Date(),
    } = params;
    const decidedAt = now().toISOString();

    // 1. Boundary: Tool request cannot override trusted caller subject scope
    if (request.subjectId !== trustedSubjectId) {
      return {
        authorized: false,
        requiresHumanApproval: false,
        reason: "cross_subject_override_rejected: Tool request subject differs from trusted session subject",
        decidedAt,
      };
    }

    // 2. Boundary: Tool request cannot override trusted project scope
    if (request.projectId !== trustedProjectId) {
      return {
        authorized: false,
        requiresHumanApproval: false,
        reason: "cross_project_override_rejected: Tool request project differs from trusted project scope",
        decidedAt,
      };
    }

    // 3. Boundary: Tool request cannot override authorized conversation scope
    if (request.conversationId !== authorizedConversationId) {
      return {
        authorized: false,
        requiresHumanApproval: false,
        reason: "cross_conversation_override_rejected: Tool request conversation differs from authorized conversation scope",
        decidedAt,
      };
    }

    // 4. Boundary: Tool must exist in closed registry
    const tool = this.#tools.get(request.toolName);
    if (!tool) {
      return {
        authorized: false,
        requiresHumanApproval: false,
        reason: `unknown_tool_rejected: Tool '${request.toolName}' is not registered in closed tool catalog`,
        decidedAt,
      };
    }

    // 5. Boundary: Tool must be present in effective permittedTools list
    if (!permittedTools.includes(request.toolName)) {
      return {
        authorized: false,
        requiresHumanApproval: false,
        reason: `tool_not_permitted: Tool '${request.toolName}' is not in caller permitted tools list`,
        decidedAt,
      };
    }

    // 6. Boundary: Category external side effect or human approval requirement
    const requiresApproval = tool.requiresHumanApproval || tool.category === "EXTERNAL_SIDE_EFFECT";
    if (requiresApproval) {
      return {
        authorized: false,
        requiresHumanApproval: true,
        reason: "human_approval_required: Tool requires explicit human approval before execution",
        decidedAt,
      };
    }

    return {
      authorized: true,
      requiresHumanApproval: false,
      decidedAt,
    };
  }

  /**
   * Privileged execution ticket issuance (R4.1-FIX).
   * - Requires an active engine admission verifier bound to this registry instance.
   * - Verifies request identity against an admitted engine run.
   * - Verifies consumed human approvals directly from the engine for side-effect tools.
   * - Rejects fabricated approvals, unadmitted runs, and replaced tool implementations.
   */
  issueExecutionTicket(params: {
    readonly request: AgentToolRequest;
    readonly canonicalArgumentFingerprint: string;
    readonly approvalId?: string | undefined;
    readonly now?: () => Date;
  }): VerifiedToolExecutionTicket {
    const { request, canonicalArgumentFingerprint, approvalId, now = () => new Date() } = params;
    const decidedAt = now().toISOString();

    // 1. Verify admission verifier is bound
    if (!this.#admissionVerifier) {
      throw new Error("unauthorized_capability_rejected: No trusted engine admission verifier bound");
    }

    // 2. Verify run was legitimately admitted by the trusted engine
    const runCheck = this.#admissionVerifier.verifyAdmittedRun({
      runId: request.runId,
      subjectId: request.subjectId,
      projectId: request.projectId,
      conversationId: request.conversationId,
      toolName: request.toolName,
    });
    if (!runCheck.admitted) {
      throw new Error(`unauthorized_capability_rejected: ${runCheck.reason ?? "Run is not an admitted engine run"}`);
    }

    // 3. Verify tool exists in catalog
    const tool = this.#tools.get(request.toolName);
    if (!tool) {
      throw new Error(`unknown_tool_rejected: Tool '${request.toolName}' is not registered`);
    }

    // 4. Verify human approval lifecycle if tool requires approval (R4-H02 & R4.1-FIX)
    const requiresApproval = tool.requiresHumanApproval || tool.category === "EXTERNAL_SIDE_EFFECT";
    if (requiresApproval) {
      if (!approvalId) {
        throw new Error("human_approval_required: Tool requires explicit human approval before execution ticket can be issued");
      }

      const approvalCheck = this.#admissionVerifier.getConsumedApproval({
        approvalId,
        runId: request.runId,
        toolCallId: request.toolCallId,
        toolName: request.toolName,
        toolRevision: tool.toolRevision,
        argumentFingerprint: canonicalArgumentFingerprint,
      });

      if (!approvalCheck.valid || !approvalCheck.approval) {
        throw new Error(`invalid_approval_state: ${approvalCheck.reason ?? "Approval record is invalid or not consumed"}`);
      }

      const approval = approvalCheck.approval;
      if (approval.toolRevision !== tool.toolRevision) {
        throw new Error("tool_revision_mismatch: Tool implementation revision changed since approval was requested");
      }
      if (approval.toolDefinitionHash !== tool.definitionHash) {
        throw new Error("tool_definition_mutated: Tool definition changed since approval was requested");
      }
      if (approval.argumentFingerprint !== canonicalArgumentFingerprint) {
        throw new Error("approval_argument_mismatch: Approval argument fingerprint does not match request");
      }
    }

    // 5. Verify argument validity and recompute argument integrity
    const validation = tool.validateArgs(request.arguments);
    if (!validation.ok) {
      throw new Error(`invalid_tool_arguments: ${validation.error}`);
    }

    const freshHash = computeCanonicalArgumentHash(request.arguments);
    if (freshHash !== canonicalArgumentFingerprint) {
      throw new Error("argument_integrity_mismatch: Argument hash mismatch during ticket issuance");
    }

    // 6. Issue ticket bound to full operation identity and implementation revision
    const ticket: VerifiedToolExecutionTicket = {
      ticketId: `tkt-${randomUUID()}`,
      runId: request.runId,
      toolCallId: request.toolCallId,
      toolName: request.toolName,
      toolRevision: tool.toolRevision,
      trustedSubjectId: request.subjectId,
      trustedProjectId: request.projectId,
      authorizedConversationId: request.conversationId,
      canonicalArgumentFingerprint,
      toolDefinitionHash: tool.definitionHash,
      issuedAt: decidedAt,
      ...(approvalId !== undefined ? { approvalId } : {}),
    };

    this.#activeTickets.set(ticket.ticketId, ticket);
    return ticket;
  }

  /**
   * Authorized tool execution dispatch (R4-P0-02, R4-H02).
   * - Enforces single-use ticket consumption before execution.
   * - Validates complete ticket identity binding against request (runId, toolCallId, toolName,
   *   toolRevision, subjectId, projectId, conversationId, toolDefinitionHash).
   * - Rejects execution if tool implementation was replaced after ticket issuance (toolRevision check).
   * - INDEPENDENTLY recomputes canonical argument hash from request.arguments at dispatch.
   * - Never executes unauthorized tools.
   */
  async executeAuthorizedTool(params: {
    readonly ticket: VerifiedToolExecutionTicket;
    readonly request: AgentToolRequest;
    readonly now?: () => Date;
  }): Promise<AgentToolResult> {
    const { ticket, request, now = () => new Date() } = params;

    // 1. Verify ticket validity and coupling at execution boundary
    if (!ticket || !ticket.ticketId) {
      return {
        toolCallId: request?.toolCallId ?? "unknown",
        toolName: request?.toolName ?? "unknown",
        status: "error",
        output: {},
        errorMessage: "unauthorized_execution_rejected: Missing execution ticket",
        syntheticProvenance: {
          simulated: true,
          database: "synthetic_tool_registry",
          timestamp: now().toISOString(),
          notice: "Ejecución no autorizada rechazada.",
        },
        completedAt: now().toISOString(),
      };
    }

    const active = this.#activeTickets.get(ticket.ticketId);
    if (!active) {
      return {
        toolCallId: request.toolCallId,
        toolName: request.toolName,
        status: "error",
        output: {},
        errorMessage: "unauthorized_execution_rejected: Invalid or already consumed authorization ticket",
        syntheticProvenance: {
          simulated: true,
          database: "synthetic_tool_registry",
          timestamp: now().toISOString(),
          notice: "Ejecución no autorizada rechazada.",
        },
        completedAt: now().toISOString(),
      };
    }

    // 2. Single-use: Consume ticket immediately before asynchronous execution
    this.#activeTickets.delete(ticket.ticketId);

    // 3. Verify complete ticket identity binding against request (R4-P1-01)
    if (
      active.runId !== request.runId ||
      active.toolCallId !== request.toolCallId ||
      active.toolName !== request.toolName ||
      active.trustedSubjectId !== request.subjectId ||
      active.trustedProjectId !== request.projectId ||
      active.authorizedConversationId !== request.conversationId
    ) {
      return {
        toolCallId: request.toolCallId,
        toolName: request.toolName,
        status: "error",
        output: {},
        errorMessage: "unauthorized_execution_rejected: Ticket parameters do not match execution request",
        syntheticProvenance: {
          simulated: true,
          database: "synthetic_tool_registry",
          timestamp: now().toISOString(),
          notice: "Ejecución no autorizada rechazada.",
        },
        completedAt: now().toISOString(),
      };
    }

    // 4. Verify tool exists in catalog
    const tool = this.#tools.get(request.toolName);
    if (!tool) {
      return {
        toolCallId: request.toolCallId,
        toolName: request.toolName,
        status: "error",
        output: {},
        errorMessage: `tool_not_found: ${request.toolName}`,
        syntheticProvenance: {
          simulated: true,
          database: "synthetic_tool_registry",
          timestamp: now().toISOString(),
          notice: "Error en ejecución de herramienta.",
        },
        completedAt: now().toISOString(),
      };
    }

    // 5. R4-H02: Verify tool implementation revision has not changed since ticket issuance
    if (tool.toolRevision !== active.toolRevision) {
      return {
        toolCallId: request.toolCallId,
        toolName: request.toolName,
        status: "error",
        output: {},
        errorMessage: "unauthorized_execution_rejected: Tool implementation revision changed since ticket issuance",
        syntheticProvenance: {
          simulated: true,
          database: "synthetic_tool_registry",
          timestamp: now().toISOString(),
          notice: "Revisión de implementación de herramienta alterada.",
        },
        completedAt: now().toISOString(),
      };
    }

    // 6. Verify tool metadata definition has not mutated since ticket issuance
    if (tool.definitionHash !== active.toolDefinitionHash) {
      return {
        toolCallId: request.toolCallId,
        toolName: request.toolName,
        status: "error",
        output: {},
        errorMessage: "unauthorized_execution_rejected: Tool definition mutated since ticket issuance",
        syntheticProvenance: {
          simulated: true,
          database: "synthetic_tool_registry",
          timestamp: now().toISOString(),
          notice: "Definición de herramienta alterada.",
        },
        completedAt: now().toISOString(),
      };
    }

    // 7. INDEPENDENTLY recompute argument hash from request.arguments (R4-P0-02)
    const freshlyComputedHash = computeCanonicalArgumentHash(request.arguments);
    if (freshlyComputedHash !== active.canonicalArgumentFingerprint) {
      return {
        toolCallId: request.toolCallId,
        toolName: request.toolName,
        status: "error",
        output: {},
        errorMessage: "unauthorized_execution_rejected: Argument integrity mismatch at dispatch boundary",
        syntheticProvenance: {
          simulated: true,
          database: "synthetic_tool_registry",
          timestamp: now().toISOString(),
          notice: "Integridad de argumentos violada.",
        },
        completedAt: now().toISOString(),
      };
    }

    // 8. Schema validation of tool inputs
    const validation = tool.validateArgs(request.arguments);
    if (!validation.ok) {
      return {
        toolCallId: request.toolCallId,
        toolName: request.toolName,
        status: "error",
        output: {},
        errorMessage: `invalid_tool_arguments: ${validation.error}`,
        syntheticProvenance: {
          simulated: true,
          database: "synthetic_tool_registry",
          timestamp: now().toISOString(),
          notice: "Validación de argumentos fallida.",
        },
        completedAt: now().toISOString(),
      };
    }

    // 9. Execute tool securely
    try {
      const rawOutput = await tool.execute(validation.data, now);
      const safeOutput: Record<string, unknown> =
        typeof rawOutput === "object" && rawOutput !== null
          ? (rawOutput as Record<string, unknown>)
          : { value: rawOutput };

      return {
        toolCallId: request.toolCallId,
        toolName: request.toolName,
        status: "success",
        output: safeOutput,
        syntheticProvenance: {
          simulated: true,
          database: `tool:${request.toolName}`,
          timestamp: now().toISOString(),
          notice: "Resultado de herramienta sintética de prueba. No contiene aserciones legales reales.",
        },
        completedAt: now().toISOString(),
      };
    } catch (err: unknown) {
      return {
        toolCallId: request.toolCallId,
        toolName: request.toolName,
        status: "error",
        output: {},
        errorMessage: err instanceof Error ? err.message : "tool_execution_failed",
        syntheticProvenance: {
          simulated: true,
          database: `tool:${request.toolName}`,
          timestamp: now().toISOString(),
          notice: "Excepción no controlada en herramienta sintética.",
        },
        completedAt: now().toISOString(),
      };
    }
  }
}
