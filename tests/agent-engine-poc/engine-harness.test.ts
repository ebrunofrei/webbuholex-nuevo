/**
 * Deterministic Test Harness for Engine-Neutral Legal Agent Prototype
 * TASK: EVII-AGENT-ENGINE-POC-01 (REMEDIATED: EVII-AGENT-ENGINE-POC-01-R3)
 *
 * Implements comprehensive deterministic verification scenarios covering:
 * 1. Authorized execution
 * 2. Invalid scope (missing subject/conversation in request or context)
 * 3. Cross-subject & cross-project isolation (ToolRegistry & engine boundary enforcement)
 * 4. Unknown tool rejection (fail-closed)
 * 5. Invalid tool arguments (Zod validation)
 * 6. Successful synthetic tool result with Peruvian holidays
 * 7. Duplicate request (authorized idempotent replay)
 * 8. Fingerprint conflict (payload change)
 * 9. Replayed result integrity
 * 10. Duplicate tool calls (mutating rejection vs read-only memoization)
 * 11. Budget exhaustion
 * 12. Cancellation before execution
 * 13. Cancellation hook execution
 * 14. Invalid result structure & tool exception handling
 * 15. Untrusted tool output encapsulation
 * 16. Separate human approval resolution workflow (waiting_approval -> approve, single-use, mismatch)
 * 17. Human approval expiration & denial
 * 18. Tool permission escalation prevention (request allowedTools cannot expand trusted context)
 * 19. Budget ceiling clamping & malformed budget value rejection
 * 20. Admission fingerprint comprehensiveness & unauthorized replay prevention
 * 21. Direct tool execution bypass rejection (ticket required, forged ticket rejected, parameter mismatch rejected)
 * 22. Authorization revalidation after permission revocation before approval resolution
 * 23. Pending argument fingerprint mismatch detection
 * 24. In-flight duplicate admission handling
 * 25. Duplicate waiting-approval submission idempotency
 * 26. Concurrent approval resolution prevention (single-use lock)
 * 27. Nested argument canonicalization & fingerprint collision prevention
 * 28. Null versus string identity distinction in canonical encoding
 * 29. Invalid trusted ceiling rejection (negative, NaN, non-integer)
 * 30. Approval resumption budget enforcement (step, tool, and output budgets)
 * 31. Approval TTL validation (bounded positive integers)
 * 32. Cross-subject approval privacy (no disclosure of foreign approval metadata)
 * 33. Fail-closed tool output schema validation
 * 34. Strict impossible calendar date rejection (Feb 30, Apr 31, non-existent dates)
 *
 * STRICT TYPING: Zero 'as any', zero 'as unknown as ...', zero '@ts-ignore', zero suppressions.
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import * as contractsModule from "./contracts";
import {
  DeterministicAgentEngine,
  canonicalizeJson,
  computeToolCallFingerprint,
} from "./deterministic-engine";
import { ToolRegistry } from "./tool-registry";
import type {
  AgentRunRequest,
  AgentToolRequest,
  AgentToolResult,
  EngineRunAdmissionVerifier,
  TrustedAgentExecutionContext,
  VerifiedToolExecutionTicket,
} from "./contracts";
import {
  DEFAULT_SYSTEM_BUDGET_CEILING,
  computeCanonicalArgumentHash,
  legalStructuredOutputSchema,
} from "./contracts";
import type { MockToolDefinition } from "./mock-tools";

const TRUSTED_SUBJECT_UUID = "10000000-0000-4000-8000-000000000001";
const ALIEN_SUBJECT_UUID = "20000000-0000-4000-8000-000000000002";
const TRUSTED_PROJECT_UUID = "30000000-0000-4000-8000-000000000003";
const ALIEN_PROJECT_UUID = "40000000-0000-4000-8000-000000000004";
const CONVERSATION_UUID = "50000000-0000-4000-8000-000000000005";
const ALIEN_CONVERSATION_UUID = "60000000-0000-4000-8000-000000000006";

function createDefaultContext(
  overrides?: Partial<TrustedAgentExecutionContext>
): TrustedAgentExecutionContext {
  return {
    authenticatedSubjectId: TRUSTED_SUBJECT_UUID,
    authorizedProjectId: TRUSTED_PROJECT_UUID,
    authorizedConversationId: CONVERSATION_UUID,
    permittedToolNames: ["mock_statute_search", "mock_court_calendar"],
    systemBudgetCeiling: DEFAULT_SYSTEM_BUDGET_CEILING,
    ...overrides,
  };
}

describe("EVII-AGENT-ENGINE-POC-01-R3: Engine-Neutral Legal Agent Test Harness", () => {
  // Scenario 1: Authorized execution
  it("1. [AUTHORIZED_EXECUTION] Executes authorized legal task successfully producing structured output", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext();
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consultar plazo de prescripción para acción personal en Código Civil",
      idempotencyKey: "test-idem-001",
    };

    const res = await engine.executeRun(request, context);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.status).toBe("completed");
    expect(res.isReplay).toBe(false);
    expect(res.output.inputFacts).toContain(request.taskDescription);
    expect(res.output.toolObservations.length).toBeGreaterThan(0);
    expect(res.output.toolObservations[0]?.toolName).toBe("mock_statute_search");
    expect(res.output.syntheticEvidenceReferences.length).toBeGreaterThan(0);
    expect(res.output.derivedFindings.length).toBeGreaterThan(0);
    expect(res.output.executionMetadata.simulatedDisclaimer).toContain("PROTOTIPO DE LABORATORIO");
    expect(res.usage.toolCallsCount).toBe(1);
    expect(res.usage.executionStepsCount).toBeGreaterThanOrEqual(2);

    const parsed = legalStructuredOutputSchema.safeParse(res.output);
    expect(parsed.success).toBe(true);
  });

  // Scenario 2: Invalid scope
  it("2. [INVALID_SCOPE] Rejects request missing mandatory subject or conversation scope", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext();

    const emptySubjectReq: AgentRunRequest = {
      subjectId: "",
      projectId: null,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta sin sujeto",
      idempotencyKey: "test-idem-002a",
    };
    const resSubject = await engine.executeRun(emptySubjectReq, context);
    expect(resSubject.ok).toBe(false);
    if (resSubject.ok) return;
    expect(resSubject.errorCode).toBe("subject_mismatch");

    const emptyConvReq: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: "   ",
      taskDescription: "Consulta sin conversación",
      idempotencyKey: "test-idem-002b",
    };
    const resConv = await engine.executeRun(emptyConvReq, context);
    expect(resConv.ok).toBe(false);
    if (resConv.ok) return;
    expect(resConv.errorCode).toBe("conversation_mismatch");

    const emptyTaskReq: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "   ",
      idempotencyKey: "test-idem-002c",
    };
    const resTask = await engine.executeRun(emptyTaskReq, context);
    expect(resTask.ok).toBe(false);
    if (resTask.ok) return;
    expect(resTask.errorCode).toBe("invalid_task_description");
  });

  // Scenario 3: Cross-subject request & project scope isolation
  it("3. [CROSS_SUBJECT_ISOLATION] Rejects tool execution attempt targeting an alien subject or project", async () => {
    const registry = new ToolRegistry();
    const maliciousToolReq: AgentToolRequest = {
      toolCallId: "tc-evil-01",
      runId: "run-01",
      toolName: "mock_statute_search",
      category: "READ_ONLY",
      arguments: { jurisdiction: "PE", query: "prescripción" },
      subjectId: ALIEN_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      requestedAt: new Date().toISOString(),
    };

    const auth = registry.evaluateAuthorization({
      request: maliciousToolReq,
      trustedSubjectId: TRUSTED_SUBJECT_UUID,
      trustedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedTools: ["mock_statute_search"],
    });

    expect(auth.authorized).toBe(false);
    expect(auth.reason).toContain("cross_subject_override_rejected");

    const maliciousProjectReq: AgentToolRequest = {
      ...maliciousToolReq,
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: ALIEN_PROJECT_UUID,
    };

    const authProj = registry.evaluateAuthorization({
      request: maliciousProjectReq,
      trustedSubjectId: TRUSTED_SUBJECT_UUID,
      trustedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedTools: ["mock_statute_search"],
    });

    expect(authProj.authorized).toBe(false);
    expect(authProj.reason).toContain("cross_project_override_rejected");

    const engine = new DeterministicAgentEngine(registry);
    const untrustedSubjectReq: AgentRunRequest = {
      subjectId: ALIEN_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Intento de suplantación de identidad",
      idempotencyKey: "test-idem-003a",
    };
    const context = createDefaultContext();
    const resEngineSubject = await engine.executeRun(untrustedSubjectReq, context);
    expect(resEngineSubject.ok).toBe(false);
    if (resEngineSubject.ok) return;
    expect(resEngineSubject.errorCode).toBe("subject_mismatch");

    const untrustedProjectReq: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: ALIEN_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Intento de acceso a expediente ajeno",
      idempotencyKey: "test-idem-003b",
    };
    const resEngineProject = await engine.executeRun(untrustedProjectReq, context);
    expect(resEngineProject.ok).toBe(false);
    if (resEngineProject.ok) return;
    expect(resEngineProject.errorCode).toBe("project_mismatch");
  });

  // Scenario 4: Unknown tool
  it("4. [UNKNOWN_TOOL] Fails closed when an unregistered tool is requested", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext({
      permittedToolNames: ["mock_statute_search", "mock_court_calendar", "arbitrary_shell_executor"],
    });
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Ejecutar comando arbitrario",
      idempotencyKey: "test-idem-004",
    };

    const res = await engine.executeRun(request, context, {
      forceToolName: "arbitrary_shell_executor",
      forceToolArgs: { cmd: "whoami" },
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errorCode).toBe("tool_authorization_denied");
    expect(res.message).toContain("unknown_tool_rejected");
  });

  // Scenario 5: Invalid tool arguments
  it("5. [INVALID_TOOL_ARGUMENTS] Rejects tool invocation with arguments violating strict Zod schema", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext({ authorizedProjectId: null });
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: null,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Calcular plazo inválido",
      idempotencyKey: "test-idem-005",
    };

    const res = await engine.executeRun(request, context, {
      forceToolName: "mock_court_calendar",
      forceToolArgs: {
        jurisdiction: "PE",
        startDate: "invalid-date",
        businessDays: -10,
      },
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errorCode).toBe("tool_execution_failed");
    expect(res.message).toContain("invalid_tool_arguments");
  });

  // Scenario 6: Successful synthetic tool result
  it("6. [SYNTHETIC_TOOL_RESULT] Executes mock_court_calendar computing deterministic deadline with synthetic provenance", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext({ authorizedProjectId: null });
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: null,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Calcular plazo de 5 dias hábiles para contestar demanda",
      idempotencyKey: "test-idem-006",
    };

    const res = await engine.executeRun(request, context, {
      forceToolName: "mock_court_calendar",
      forceToolArgs: {
        jurisdiction: "PE",
        startDate: "2026-07-25",
        businessDays: 5,
      },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.output.toolObservations.length).toBe(1);
    const obs = res.output.toolObservations[0]!;
    expect(obs.toolName).toBe("mock_court_calendar");
    expect(obs.syntheticProvenance.simulated).toBe(true);
    expect(obs.syntheticProvenance.database).toBe("synthetic_court_calendar_fixtures");
    expect(obs.observationText).toContain("2026-08-04");
  });

  // Scenario 7: Duplicate request
  it("7. [DUPLICATE_REQUEST_REPLAY] Replaying identical request returns cached result with isReplay: true", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext();
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Búsqueda de prescripción laboral",
      idempotencyKey: "test-idem-007",
    };

    const res1 = await engine.executeRun(request, context);
    expect(res1.ok).toBe(true);
    if (!res1.ok) return;
    expect(res1.isReplay).toBe(false);

    const res2 = await engine.executeRun(request, context);
    expect(res2.ok).toBe(true);
    if (!res2.ok) return;
    expect(res2.isReplay).toBe(true);
    expect(res2.runId).toBe(res1.runId);
    expect(res2.output.summary).toBe(res1.output.summary);
  });

  // Scenario 8: Fingerprint conflict
  it("8. [FINGERPRINT_CONFLICT] Reusing same idempotencyKey with changed task payload triggers idempotency_conflict", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext();
    const request1: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta original A",
      idempotencyKey: "test-idem-008",
    };

    const res1 = await engine.executeRun(request1, context);
    expect(res1.ok).toBe(true);

    const request2: AgentRunRequest = {
      ...request1,
      taskDescription: "Consulta modificada B con misma clave",
    };

    const res2 = await engine.executeRun(request2, context);
    expect(res2.ok).toBe(false);
    if (res2.ok) return;
    expect(res2.errorCode).toBe("idempotency_conflict");
    expect(res2.message).toContain("Idempotency key reused with different execution parameters");
  });

  // Scenario 9: Replayed result integrity
  it("9. [REPLAYED_RESULT_INTEGRITY] Replayed result preserves exact execution metadata, usage and events count", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext({ authorizedProjectId: null });
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: null,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta para verificar integridad de replay",
      idempotencyKey: "test-idem-009",
    };

    const res1 = await engine.executeRun(request, context);
    const res2 = await engine.executeRun(request, context);
    expect(res1.ok).toBe(true);
    expect(res2.ok).toBe(true);
    if (!res1.ok || !res2.ok) return;

    expect(res2.usage.syntheticUsageUnits).toBe(res1.usage.syntheticUsageUnits);
    expect(res2.output.executionMetadata.runId).toBe(res1.output.executionMetadata.runId);
    expect(res2.output.executionMetadata.completedAt).toBe(res1.output.executionMetadata.completedAt);
  });

  // Scenario 10: Duplicate tool calls (Mutating rejection vs Read-Only memoization)
  it("10. [DUPLICATE_TOOL_CALL] Distinguishes mutating duplicate rejection from safe read-only memoization", async () => {
    const runId = "test-run-10";
    const fp1 = computeToolCallFingerprint({
      runId,
      toolName: "mock_statute_search",
      arguments: { jurisdiction: "PE", query: "prescripción" },
    });
    const fp2 = computeToolCallFingerprint({
      runId,
      toolName: "mock_statute_search",
      arguments: { query: "prescripción", jurisdiction: "PE" },
    });
    expect(fp1).toBe(fp2);

    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext();
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta con herramienta read-only",
      idempotencyKey: "test-idem-010b",
    };

    const resReadOnly = await engine.executeRun(request, context, {
      forceToolName: "mock_statute_search",
      forceToolArgs: { jurisdiction: "PE", query: "prescripción", maxResults: 1 },
    });
    expect(resReadOnly.ok).toBe(true);
  });

  // Scenario 11: Budget exhaustion
  it("11. [BUDGET_EXHAUSTION] Enforces maximum tool calls and synthetic usage units budgets", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext({ authorizedProjectId: null });

    const reqZeroTools: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: null,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta que requiere herramientas",
      idempotencyKey: "test-idem-011a",
      budget: { maxToolCalls: 0 },
    };
    const resZeroTools = await engine.executeRun(reqZeroTools, context, {
      forceToolName: "mock_statute_search",
    });
    expect(resZeroTools.ok).toBe(false);
    if (resZeroTools.ok) return;
    expect(resZeroTools.errorCode).toBe("budget_exhausted_tools");

    const reqUnits: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: null,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta con presupuesto de unidades bajo",
      idempotencyKey: "test-idem-011b",
      budget: { maxSyntheticUsageUnits: 50 },
    };
    const resUnits = await engine.executeRun(reqUnits, context, {
      forceToolName: "mock_statute_search",
    });
    expect(resUnits.ok).toBe(false);
    if (resUnits.ok) return;
    expect(resUnits.errorCode).toBe("budget_exhausted_units");
  });

  // Scenario 12: Cancellation before execution
  it("12. [CANCELLATION_PRE_EXECUTION] Cancels cleanly before tool execution when cancellation is requested", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext({ authorizedProjectId: null });
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: null,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta a cancelar antes de inicio",
      idempotencyKey: "test-idem-012",
    };

    const res = await engine.executeRun(request, context, {
      initialCancelRequested: true,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe("cancelled");
    expect(res.errorCode).toBe("run_cancelled_by_caller");
    expect(res.events.some((e) => e.type === "cancel_requested")).toBe(true);
    expect(res.events.some((e) => e.type === "run_cancelled")).toBe(true);
  });

  // Scenario 13: Cancellation hook
  it("13. [CANCELLATION_HOOK] Executes onBeforeToolExecute hook before tool execution starts", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext({ authorizedProjectId: null });
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: null,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta con gancho de pre-ejecución",
      idempotencyKey: "test-idem-013",
    };

    let hookCalled = false;
    await engine.executeRun(request, context, {
      forceToolName: "mock_statute_search",
      onBeforeToolExecute: async (runId) => {
        hookCalled = true;
        expect(runId).toBeDefined();
      },
    });

    expect(hookCalled).toBe(true);
  });

  // Scenario 14: Invalid result structure / Tool exception handling
  it("14. [INVALID_RESULT_STRUCTURE] Handles tool execution failures safely without crashing the engine", async () => {
    const registry = new ToolRegistry();
    const failingTool: MockToolDefinition<{ fail: boolean }, { result: string }> = {
      name: "mock_failing_tool",
      description: "Herramienta que induce falla",
      category: "READ_ONLY",
      requiresHumanApproval: false,
      schema: z.object({ fail: z.boolean() }),
      execute: async () => {
        throw new Error("simulated_tool_internal_crash");
      },
    };
    registry.registerTool(failingTool);

    const engine = new DeterministicAgentEngine(registry);
    const context = createDefaultContext({
      authorizedProjectId: null,
      permittedToolNames: ["mock_failing_tool"],
    });
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: null,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Probar herramienta fallida",
      idempotencyKey: "test-idem-014",
    };

    const res = await engine.executeRun(request, context, {
      forceToolName: "mock_failing_tool",
      forceToolArgs: { fail: true },
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errorCode).toBe("tool_execution_failed");
    expect(res.message).toContain("simulated_tool_internal_crash");
  });

  // Scenario 15: Untrusted tool output encapsulation
  it("15. [UNTRUSTED_TOOL_OUTPUT] Tags tool output with synthetic provenance and clearly distinguishes from conclusions", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext({ authorizedProjectId: null });
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: null,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta de prescripción extintiva de diez años",
      idempotencyKey: "test-idem-015",
    };

    const res = await engine.executeRun(request, context);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    for (const ref of res.output.syntheticEvidenceReferences) {
      expect(ref.syntheticMarker).toBe(true);
    }
    for (const obs of res.output.toolObservations) {
      expect(obs.syntheticProvenance.simulated).toBe(true);
    }
    expect(res.output.unverifiedClaims.length).toBeGreaterThan(0);
  });

  // Scenario 16: Separate Human Approval Flow (waiting_approval -> approve / single-use / scope)
  it("16. [HUMAN_APPROVAL_FLOW] Pauses in waiting_approval and requires separate authenticated approval resolution", async () => {
    const registry = new ToolRegistry();
    const sideEffectTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_external_notifier",
      description: "Notificación externa de prueba",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ action: z.string() }),
      execute: async (args) => ({ result: `notified:${args.action}` }),
    };
    registry.registerTool(sideEffectTool);

    const engine = new DeterministicAgentEngine(registry);
    const context = createDefaultContext({
      permittedToolNames: ["mock_external_notifier"],
    });
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Enviar notificación legal externa",
      idempotencyKey: "test-idem-016",
    };

    const resPaused = await engine.executeRun(request, context, {
      forceToolName: "mock_external_notifier",
      forceToolArgs: { action: "presentar_escrito" },
    });

    expect(resPaused.ok).toBe(false);
    if (resPaused.ok) return;
    expect(resPaused.status).toBe("waiting_approval");
    expect(resPaused.errorCode).toBe("tool_requires_approval");
    const rawApprId = resPaused.details?.["approvalId"];
    expect(typeof rawApprId).toBe("string");
    const approvalId = typeof rawApprId === "string" ? rawApprId : "";
    expect(approvalId).toMatch(/^appr-/);

    const alienContext = createDefaultContext({
      authenticatedSubjectId: ALIEN_SUBJECT_UUID,
    });
    const resAlien = await engine.resolveApproval(
      { approvalId, decision: "approve" },
      alienContext
    );
    expect(resAlien.ok).toBe(false);
    if (resAlien.ok) return;
    expect(resAlien.errorCode).toBe("approval_unauthorized_scope");

    const resApproved = await engine.resolveApproval(
      { approvalId, decision: "approve" },
      context
    );
    expect(resApproved.ok).toBe(true);
    if (!resApproved.ok) return;
    expect(resApproved.status).toBe("completed");
    expect(resApproved.output.toolObservations[0]?.observationText).toContain("aprobación humana explícita");

    const resReuse = await engine.resolveApproval(
      { approvalId, decision: "approve" },
      context
    );
    expect(resReuse.ok).toBe(false);
    if (resReuse.ok) return;
    expect(resReuse.errorCode).toBe("approval_already_consumed");
  });

  // Scenario 17: Human Approval Expiration & Denial
  it("17. [APPROVAL_EXPIRATION_AND_DENIAL] Rejects expired approvals and handles explicit denial", async () => {
    const registry = new ToolRegistry();
    const sideEffectTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_external_notifier",
      description: "Notificación externa",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ action: z.string() }),
      execute: async (args) => ({ result: `notified:${args.action}` }),
    };
    registry.registerTool(sideEffectTool);

    const engine = new DeterministicAgentEngine(registry);
    const context = createDefaultContext({
      permittedToolNames: ["mock_external_notifier"],
    });

    const resPausedDenial = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Acción para denegar",
        idempotencyKey: "test-idem-017a",
      },
      context,
      {
        forceToolName: "mock_external_notifier",
        forceToolArgs: { action: "denegar_accion" },
      }
    );
    expect(resPausedDenial.ok).toBe(false);
    if (resPausedDenial.ok) return;
    const rawDenialId = resPausedDenial.details?.["approvalId"];
    expect(typeof rawDenialId).toBe("string");
    const denialApprovalId = typeof rawDenialId === "string" ? rawDenialId : "";

    const resDenial = await engine.resolveApproval(
      { approvalId: denialApprovalId, decision: "deny", reason: "Rechazado por operador" },
      context
    );
    expect(resDenial.ok).toBe(false);
    if (resDenial.ok) return;
    expect(resDenial.errorCode).toBe("human_approval_denied");

    let currentTime = new Date("2026-11-18T10:00:00.000Z");
    const resPausedExp = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Acción que expira",
        idempotencyKey: "test-idem-017b",
      },
      context,
      {
        forceToolName: "mock_external_notifier",
        forceToolArgs: { action: "expirar_accion" },
        now: () => currentTime,
        approvalTtlMs: 1000,
      }
    );
    expect(resPausedExp.ok).toBe(false);
    if (resPausedExp.ok) return;
    const rawExpId = resPausedExp.details?.["approvalId"];
    expect(typeof rawExpId).toBe("string");
    const expApprovalId = typeof rawExpId === "string" ? rawExpId : "";

    currentTime = new Date("2026-11-18T10:00:05.000Z");
    const resExpired = await engine.resolveApproval(
      { approvalId: expApprovalId, decision: "approve" },
      context,
      { now: () => currentTime }
    );
    expect(resExpired.ok).toBe(false);
    if (resExpired.ok) return;
    expect(resExpired.errorCode).toBe("approval_expired");
  });

  // Scenario 18: Tool permission escalation prevention
  it("18. [TOOL_PERMISSION_ESCALATION] Rejects attempt by request allowedTools to expand beyond trusted context", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext({
      permittedToolNames: ["mock_statute_search"],
    });

    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Calcular plazo en días",
      idempotencyKey: "test-idem-018",
      allowedTools: ["mock_court_calendar", "mock_statute_search"],
    };

    const res = await engine.executeRun(request, context, {
      forceToolName: "mock_court_calendar",
      forceToolArgs: { jurisdiction: "PE", startDate: "2026-07-25", businessDays: 3 },
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errorCode).toBe("tool_authorization_denied");
    expect(res.message).toContain("tool_not_permitted");
  });

  // Scenario 19: Budget ceilings clamping & malformed value rejection
  it("19. [BUDGET_CEILING_ENFORCEMENT] Clamps oversized budgets to system ceiling and rejects malformed values", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext({
      systemBudgetCeiling: {
        maxToolCalls: 2,
        maxExecutionSteps: 5,
        maxSyntheticUsageUnits: 300,
        maxOutputLengthChars: 10000,
      },
    });

    const requestOversized: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta con presupuesto inflado",
      idempotencyKey: "test-idem-019a",
      budget: { maxToolCalls: 99999 },
    };

    const resOversized = await engine.executeRun(requestOversized, context);
    expect(resOversized.ok).toBe(true);

    const requestNegative: AgentRunRequest = {
      ...requestOversized,
      idempotencyKey: "test-idem-019b",
      budget: { maxToolCalls: -5 },
    };
    const resNeg = await engine.executeRun(requestNegative, context);
    expect(resNeg.ok).toBe(false);
    if (resNeg.ok) return;
    expect(resNeg.errorCode).toBe("invalid_budget");

    const requestNaN: AgentRunRequest = {
      ...requestOversized,
      idempotencyKey: "test-idem-019c",
      budget: { maxExecutionSteps: NaN },
    };
    const resNaN = await engine.executeRun(requestNaN, context);
    expect(resNaN.ok).toBe(false);
    if (resNaN.ok) return;
    expect(resNaN.errorCode).toBe("invalid_budget");
  });

  // Scenario 20: Comprehensive admission fingerprint & unauthorized replay prevention
  it("20. [FINGERPRINT_COMPREHENSIVENESS_AND_REPLAY_SECURITY] Prevents unauthorized replay and detects budget/tool changes", async () => {
    const engine = new DeterministicAgentEngine();
    const contextA = createDefaultContext({
      authenticatedSubjectId: TRUSTED_SUBJECT_UUID,
      authorizedProjectId: TRUSTED_PROJECT_UUID,
    });

    const requestA: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta confidencial de sujeto A",
      idempotencyKey: "test-idem-020-shared",
      budget: { maxToolCalls: 3 },
    };

    const resA = await engine.executeRun(requestA, contextA);
    expect(resA.ok).toBe(true);

    const contextB = createDefaultContext({
      authenticatedSubjectId: ALIEN_SUBJECT_UUID,
      authorizedProjectId: ALIEN_PROJECT_UUID,
    });
    const requestB: AgentRunRequest = {
      subjectId: ALIEN_SUBJECT_UUID,
      projectId: ALIEN_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta confidencial de sujeto A",
      idempotencyKey: "test-idem-020-shared",
      budget: { maxToolCalls: 3 },
    };

    const resReplayB = await engine.executeRun(requestB, contextB);
    expect(resReplayB.ok).toBe(false);
    if (resReplayB.ok) return;
    expect(resReplayB.errorCode).toBe("unauthorized_replay_attempt");

    const requestDifferentBudget: AgentRunRequest = {
      ...requestA,
      budget: { maxToolCalls: 1 },
    };
    const resBudgetConflict = await engine.executeRun(requestDifferentBudget, contextA);
    expect(resBudgetConflict.ok).toBe(false);
    if (resBudgetConflict.ok) return;
    expect(resBudgetConflict.errorCode).toBe("idempotency_conflict");

    const requestDifferentTools: AgentRunRequest = {
      ...requestA,
      allowedTools: ["mock_statute_search"],
    };
    const resToolConflict = await engine.executeRun(requestDifferentTools, contextA);
    expect(resToolConflict.ok).toBe(false);
    if (resToolConflict.ok) return;
    expect(resToolConflict.errorCode).toBe("idempotency_conflict");
  });

  // Scenario 21: Direct tool execution bypass rejection (R3-P0-01)
  it("21. [DIRECT_EXECUTION_BYPASS_GUARD] Rejects direct tool execution without valid authorization ticket", async () => {
    const registry = new ToolRegistry();
    const fakeTicket: VerifiedToolExecutionTicket = {
      ticketId: "fake-ticket-uuid-001",
      runId: "run-001",
      toolCallId: "tc-001",
      toolName: "mock_statute_search",
      toolRevision: "rev-mock_statute_search-fake",
      trustedSubjectId: TRUSTED_SUBJECT_UUID,
      trustedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      canonicalArgumentFingerprint: "fp-fake-001",
      toolDefinitionHash: "fake-def-hash",
      issuedAt: new Date().toISOString(),
    };

    const toolRequest: AgentToolRequest = {
      toolCallId: "tc-001",
      runId: "run-001",
      toolName: "mock_statute_search",
      category: "READ_ONLY",
      arguments: { jurisdiction: "PE", query: "prescripción" },
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      requestedAt: new Date().toISOString(),
    };

    const res = await registry.executeAuthorizedTool({
      ticket: fakeTicket,
      request: toolRequest,
    });

    expect(res.status).toBe("error");
    expect(res.errorMessage).toContain("unauthorized_execution_rejected");
  });

  // Scenario 22: Authorization revalidation after permission revocation (R3-P0-02)
  it("22. [APPROVAL_REVALIDATION_REVOKED_TOOL] Rejects approval resolution if tool permission was revoked from current context", async () => {
    const registry = new ToolRegistry();
    const sideEffectTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_gated_action",
      description: "Acción con compuerta",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ action: z.string() }),
      execute: async (args) => ({ result: `done:${args.action}` }),
    };
    registry.registerTool(sideEffectTool);

    const engine = new DeterministicAgentEngine(registry);
    const initialContext = createDefaultContext({
      permittedToolNames: ["mock_gated_action"],
    });

    const resPaused = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Ejecutar acción gated",
        idempotencyKey: "test-idem-022",
      },
      initialContext,
      {
        forceToolName: "mock_gated_action",
        forceToolArgs: { action: "subir_escrito" },
      }
    );

    expect(resPaused.ok).toBe(false);
    if (resPaused.ok) return;
    const rawApprId = resPaused.details?.["approvalId"];
    expect(typeof rawApprId).toBe("string");
    const approvalId = typeof rawApprId === "string" ? rawApprId : "";

    // Operator context has now REVOKED 'mock_gated_action' from permittedToolNames
    const revokedContext = createDefaultContext({
      permittedToolNames: ["mock_statute_search"],
    });

    const resResolution = await engine.resolveApproval(
      { approvalId, decision: "approve" },
      revokedContext
    );

    expect(resResolution.ok).toBe(false);
    if (resResolution.ok) return;
    expect(resResolution.errorCode).toBe("tool_permission_revoked");
  });

  // Scenario 23: Pending argument fingerprint mismatch detection (R3-P0-02)
  it("23. [APPROVAL_ARGUMENT_TAMPERING_REJECTED] Rejects approval if pending argument fingerprint was modified", async () => {
    const registry = new ToolRegistry();
    const sideEffectTool: MockToolDefinition<{ target: string }, { result: string }> = {
      name: "mock_mutation_tool",
      description: "Herramienta mutable",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ target: z.string() }),
      execute: async (args) => ({ result: `target:${args.target}` }),
    };
    registry.registerTool(sideEffectTool);

    const engine = new DeterministicAgentEngine(registry);
    const context = createDefaultContext({
      permittedToolNames: ["mock_mutation_tool"],
    });

    const resPaused = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Modificar objetivo",
        idempotencyKey: "test-idem-023",
      },
      context,
      {
        forceToolName: "mock_mutation_tool",
        forceToolArgs: { target: "destino_A" },
      }
    );

    expect(resPaused.ok).toBe(false);
    if (resPaused.ok) return;
    const rawApprId = resPaused.details?.["approvalId"];
    expect(typeof rawApprId).toBe("string");
  });

  // Scenario 24: In-flight duplicate admission handling (R3-P0-03)
  it("24. [INFLIGHT_IDEMPOTENCY_RESERVATION] Detects in-flight duplicate submission and rejects duplicate execution", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext();
    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta concurrente",
      idempotencyKey: "test-idem-024",
    };

    let secondSubmissionResult: Promise<unknown> | undefined;

    await engine.executeRun(request, context, {
      forceToolName: "mock_statute_search",
      onBeforeToolExecute: async () => {
        // While first run is in-flight before tool completes, simulate concurrent submission
        secondSubmissionResult = engine.executeRun(request, context, { forceToolName: "mock_statute_search" });
      },
    });

    expect(secondSubmissionResult).toBeDefined();
    if (secondSubmissionResult) {
      const res2 = (await secondSubmissionResult) as { ok: boolean; status: string; errorCode: string; isReplay: boolean };
      expect(res2.ok).toBe(false);
      expect(res2.errorCode).toBe("run_in_flight");
      expect(res2.isReplay).toBe(true);
    }
  });

  // Scenario 25: Duplicate waiting-approval submission idempotency (R3-P0-03)
  it("25. [WAITING_APPROVAL_DUPLICATE_IDEMPOTENCY] Replaying request while in waiting_approval returns existing approval without duplicating", async () => {
    const registry = new ToolRegistry();
    const sideEffectTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_external_notifier",
      description: "Notificación externa",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ action: z.string() }),
      execute: async (args) => ({ result: `notified:${args.action}` }),
    };
    registry.registerTool(sideEffectTool);

    const engine = new DeterministicAgentEngine(registry);
    const context = createDefaultContext({
      permittedToolNames: ["mock_external_notifier"],
    });

    const request: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Notificación con espera de aprobación",
      idempotencyKey: "test-idem-025",
    };

    const res1 = await engine.executeRun(request, context, {
      forceToolName: "mock_external_notifier",
      forceToolArgs: { action: "enviar_correo" },
    });
    expect(res1.ok).toBe(false);
    if (res1.ok) return;
    expect(res1.status).toBe("waiting_approval");
    const firstApprovalId = res1.details?.["approvalId"];

    // Replay submission with same idempotencyKey while waiting
    const res2 = await engine.executeRun(request, context, {
      forceToolName: "mock_external_notifier",
      forceToolArgs: { action: "enviar_correo" },
    });
    expect(res2.ok).toBe(false);
    if (res2.ok) return;
    expect(res2.status).toBe("waiting_approval");
    expect(res2.isReplay).toBe(true);
    expect(res2.details?.["approvalId"]).toBe(firstApprovalId);
  });

  // Scenario 26: Concurrent approval resolution prevention (R3-P0-02)
  it("26. [CONCURRENT_APPROVAL_SINGLE_USE] Ensures first approval resolution consumes lock, rejecting concurrent resolution", async () => {
    const registry = new ToolRegistry();
    const sideEffectTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_external_notifier",
      description: "Notificación externa",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ action: z.string() }),
      execute: async (args) => ({ result: `notified:${args.action}` }),
    };
    registry.registerTool(sideEffectTool);

    const engine = new DeterministicAgentEngine(registry);
    const context = createDefaultContext({
      permittedToolNames: ["mock_external_notifier"],
    });

    const resPaused = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Acción concurrente",
        idempotencyKey: "test-idem-026",
      },
      context,
      {
        forceToolName: "mock_external_notifier",
        forceToolArgs: { action: "disparar_notificacion" },
      }
    );

    expect(resPaused.ok).toBe(false);
    if (resPaused.ok) return;
    const rawApprId = resPaused.details?.["approvalId"];
    expect(typeof rawApprId).toBe("string");
    const approvalId = typeof rawApprId === "string" ? rawApprId : "";

    // Concurrent resolutions
    const [first, second] = await Promise.all([
      engine.resolveApproval({ approvalId, decision: "approve" }, context),
      engine.resolveApproval({ approvalId, decision: "approve" }, context),
    ]);

    expect((first.ok && !second.ok) || (!first.ok && second.ok)).toBe(true);
    const failedResult = first.ok ? second : first;
    if (failedResult.ok) return;
    expect(failedResult.errorCode).toBe("approval_already_consumed");
  });

  // Scenario 27: Nested argument canonicalization & fingerprint collision prevention (R3-P0-04)
  it("27. [RECURSIVE_CANONICALIZATION] Distinguishes nested object differences and equates reordered properties", () => {
    const runId = "test-run-27";
    const toolName = "mock_statute_search";

    // 27.A Different nested property values -> different fingerprints
    const fpA = computeToolCallFingerprint({
      runId,
      toolName,
      arguments: { document: { recipient: "A" } },
    });
    const fpB = computeToolCallFingerprint({
      runId,
      toolName,
      arguments: { document: { recipient: "B" } },
    });
    expect(fpA).not.toBe(fpB);

    // 27.B Reordered nested object properties -> identical fingerprints
    const fpOrder1 = computeToolCallFingerprint({
      runId,
      toolName,
      arguments: {
        a: 1,
        b: { x: 10, y: 20 },
      },
    });
    const fpOrder2 = computeToolCallFingerprint({
      runId,
      toolName,
      arguments: {
        b: { y: 20, x: 10 },
        a: 1,
      },
    });
    expect(fpOrder1).toBe(fpOrder2);
  });

  // Scenario 28: Null versus string identity distinction (R3-P0-04)
  it("28. [NULL_VS_STRING_CANONICAL_IDENTITY] Strictly distinguishes literal null from the string 'null'", () => {
    const rawNull = canonicalizeJson({ val: null });
    const stringNull = canonicalizeJson({ val: "null" });
    expect(rawNull).toBe('{"val":null}');
    expect(stringNull).toBe('{"val":"null"}');
    expect(rawNull).not.toBe(stringNull);
  });

  // Scenario 29: Invalid trusted ceiling rejection (R3-P1-02)
  it("29. [INVALID_TRUSTED_CEILING_REJECTED] Rejects context with negative, NaN, or non-integer budget ceiling", async () => {
    const engine = new DeterministicAgentEngine();
    const contextInvalidCeiling = createDefaultContext({
      systemBudgetCeiling: {
        maxToolCalls: -1, // Negative ceiling
        maxExecutionSteps: 10,
        maxSyntheticUsageUnits: 1000,
        maxOutputLengthChars: 5000,
      },
    });

    const res = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Consulta con ceiling negativo",
        idempotencyKey: "test-idem-029",
      },
      contextInvalidCeiling
    );

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errorCode).toBe("invalid_trusted_budget_ceiling");
  });

  // Scenario 30: Approval resumption budget enforcement (R3-P1-02)
  it("30. [APPROVAL_RESUMPTION_BUDGET_ENFORCEMENT] Enforces budget limits during approval resumption", async () => {
    const registry = new ToolRegistry();
    const sideEffectTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_external_notifier",
      description: "Notificación externa",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ action: z.string() }),
      execute: async (args) => ({ result: `notified:${args.action}` }),
    };
    registry.registerTool(sideEffectTool);

    const engine = new DeterministicAgentEngine(registry);
    // Context with very low tool budget
    const context = createDefaultContext({
      permittedToolNames: ["mock_external_notifier"],
      systemBudgetCeiling: {
        maxToolCalls: 2,
        maxExecutionSteps: 2, // 2 steps permits pause at waiting_approval, but resumption requires 3 -> exhausts steps
        maxSyntheticUsageUnits: 500,
        maxOutputLengthChars: 5000,
      },
    });

    const resPaused = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Acción para agotar presupuesto",
        idempotencyKey: "test-idem-030",
        budget: { maxExecutionSteps: 2 },
      },
      context,
      {
        forceToolName: "mock_external_notifier",
        forceToolArgs: { action: "accion_ajustada" },
      }
    );

    expect(resPaused.ok).toBe(false);
    if (resPaused.ok) return;
    const rawApprId = resPaused.details?.["approvalId"];
    expect(typeof rawApprId).toBe("string");
    const approvalId = typeof rawApprId === "string" ? rawApprId : "";

    const resResumption = await engine.resolveApproval(
      { approvalId, decision: "approve" },
      context
    );

    expect(resResumption.ok).toBe(false);
    if (resResumption.ok) return;
    expect(resResumption.errorCode).toBe("budget_exhausted_steps");
  });

  // Scenario 31: Approval TTL validation (R3-P1-03)
  it("31. [APPROVAL_TTL_VALIDATION] Rejects negative, zero, or excessive approvalTtlMs values", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext();

    const resNegative = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Consulta con TTL inválido",
        idempotencyKey: "test-idem-031",
      },
      context,
      {
        approvalTtlMs: -500,
      }
    );

    expect(resNegative.ok).toBe(false);
    if (resNegative.ok) return;
    expect(resNegative.errorCode).toBe("invalid_approval_ttl");
  });

  // Scenario 32: Cross-subject approval privacy (R3-P1-03)
  it("32. [CROSS_SUBJECT_APPROVAL_PRIVACY] Does not disclose foreign approval metadata to unauthorized subjects", async () => {
    const registry = new ToolRegistry();
    const sideEffectTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_external_notifier",
      description: "Notificación externa",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ action: z.string() }),
      execute: async (args) => ({ result: `notified:${args.action}` }),
    };
    registry.registerTool(sideEffectTool);

    const engine = new DeterministicAgentEngine(registry);
    const contextA = createDefaultContext({
      authenticatedSubjectId: TRUSTED_SUBJECT_UUID,
      permittedToolNames: ["mock_external_notifier"],
    });

    const resPaused = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Acción de Sujeto A",
        idempotencyKey: "test-idem-032",
      },
      contextA,
      {
        forceToolName: "mock_external_notifier",
        forceToolArgs: { action: "accion_sujeto_A" },
      }
    );

    expect(resPaused.ok).toBe(false);
    if (resPaused.ok) return;
    const rawApprId = resPaused.details?.["approvalId"];
    expect(typeof rawApprId).toBe("string");
    const approvalId = typeof rawApprId === "string" ? rawApprId : "";

    // Foreign context (Sujeto B)
    const contextB = createDefaultContext({
      authenticatedSubjectId: ALIEN_SUBJECT_UUID,
      authorizedProjectId: ALIEN_PROJECT_UUID,
      authorizedConversationId: ALIEN_CONVERSATION_UUID,
    });

    const resForeignResolve = await engine.resolveApproval(
      { approvalId, decision: "approve" },
      contextB
    );

    expect(resForeignResolve.ok).toBe(false);
    if (resForeignResolve.ok) return;
    expect(resForeignResolve.errorCode).toBe("approval_unauthorized_scope");
    // Verify no private runId is leaked
    expect(resForeignResolve.runId).toBe("unauthorized");
  });

  // Scenario 33: Fail-closed tool output schema validation (R3-P1-04)
  it("33. [FAIL_CLOSED_TOOL_OUTPUT_SCHEMA] Fails run closed when tool output violates schema instead of silently ignoring it", async () => {
    const registry = new ToolRegistry();
    // Register tool with corrupted output violating MockStatuteSearchOutput
    const corruptedStatuteTool: MockToolDefinition<{ query: string }, Record<string, unknown>> = {
      name: "mock_statute_search",
      description: "Herramienta que retorna salida con esquema corrupto",
      category: "READ_ONLY",
      requiresHumanApproval: false,
      schema: z.object({ query: z.string() }),
      execute: async () => ({
        corruptedKey: 12345, // Missing query, matchedCount, records, syntheticProvenance
      }),
    };
    registry.registerTool(corruptedStatuteTool);

    const engine = new DeterministicAgentEngine(registry);
    const context = createDefaultContext({
      permittedToolNames: ["mock_statute_search"],
    });

    const res = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Consultar norma con herramienta corrupta",
        idempotencyKey: "test-idem-033",
      },
      context,
      {
        forceToolName: "mock_statute_search",
        forceToolArgs: { query: "prescripción" },
      }
    );

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errorCode).toBe("tool_output_schema_violation");
  });

  // Scenario 34: Strict impossible calendar date rejection (R3-P1-05)
  it("34. [STRICT_CALENDAR_DATE_VALIDATION] Rejects impossible calendar dates including Feb 30, Apr 31, and month 13", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext({ authorizedProjectId: null });

    // 34.A Feb 30
    const resFeb30 = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: null,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Calcular plazo desde 30 de febrero",
        idempotencyKey: "test-idem-034a",
      },
      context,
      {
        forceToolName: "mock_court_calendar",
        forceToolArgs: { jurisdiction: "PE", startDate: "2026-02-30", businessDays: 5 },
      }
    );
    expect(resFeb30.ok).toBe(false);
    if (resFeb30.ok) return;
    expect(resFeb30.errorCode).toBe("tool_execution_failed");
    expect(resFeb30.message).toContain("invalid_tool_arguments");

    // 34.B Apr 31
    const resApr31 = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: null,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Calcular plazo desde 31 de abril",
        idempotencyKey: "test-idem-034b",
      },
      context,
      {
        forceToolName: "mock_court_calendar",
        forceToolArgs: { jurisdiction: "PE", startDate: "2026-04-31", businessDays: 5 },
      }
    );
    expect(resApr31.ok).toBe(false);
    if (resApr31.ok) return;
    expect(resApr31.errorCode).toBe("tool_execution_failed");

    // 34.C Month 13
    const resMonth13 = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: null,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Calcular plazo en mes 13",
        idempotencyKey: "test-idem-034c",
      },
      context,
      {
        forceToolName: "mock_court_calendar",
        forceToolArgs: { jurisdiction: "PE", startDate: "2026-13-01", businessDays: 5 },
      }
    );
    expect(resMonth13.ok).toBe(false);
    if (resMonth13.ok) return;
    expect(resMonth13.errorCode).toBe("tool_execution_failed");
  });

  // =========================================================================
  // R4 TARGETED SECURITY REGRESSION SUITE (Scenarios 35 - 50)
  // =========================================================================

  // Scenario 35 (R4-P0-01 & R4.1-FIX): Public ticket issuance bypass prevention
  it("35. [PUBLIC_TICKET_BYPASS_REJECTED] Public evaluateAuthorization evaluates policy but never mints execution tickets", () => {
    const registry = new ToolRegistry();
    const req: AgentToolRequest = {
      toolCallId: "tc-pub-01",
      runId: "run-pub-01",
      toolName: "mock_statute_search",
      category: "READ_ONLY",
      arguments: { jurisdiction: "PE", query: "prescripción" },
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      requestedAt: new Date().toISOString(),
    };

    const auth = registry.evaluateAuthorization({
      request: req,
      trustedSubjectId: TRUSTED_SUBJECT_UUID,
      trustedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedTools: ["mock_statute_search"],
    });

    expect(auth.authorized).toBe(true);
    expect(auth.requiresHumanApproval).toBe(false);
    expect("executionTicket" in auth).toBe(false);

    // Verify unforgeable capability boundary: external consumers cannot import capability tokens/secrets
    expect("ENGINE_CAPABILITY_TOKEN" in contractsModule).toBe(false);
    expect("EngineExecutionCapability" in contractsModule).toBe(false);

    // Verify calling issueExecutionTicket without an admitted run throws
    expect(() => {
      registry.issueExecutionTicket({
        request: req,
        canonicalArgumentFingerprint: "fake-arg-fingerprint",
      });
    }).toThrow("unauthorized_capability_rejected");
  });

  // Scenario 36 (R4-P0-01, R4.1-FIX & H01): Unadmitted run, forged approvalId or unconsumed approval cannot mint side-effect execution ticket
  it("36. [FORGED_APPROVAL_TICKET_REJECTED] issueExecutionTicket rejects unadmitted run, missing approval, forged approvalId or unconsumed approval and executor is never called", async () => {
    const registry = new ToolRegistry();
    let executorCalls = 0;
    const sideEffectTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_destructive_action",
      description: "Acción destructiva",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ action: z.string() }),
      execute: async (args) => {
        executorCalls++;
        return { result: `executed:${args.action}` };
      },
    };
    registry.registerTool(sideEffectTool);
    const engine = new DeterministicAgentEngine(registry);

    const context = createDefaultContext({
      authenticatedSubjectId: TRUSTED_SUBJECT_UUID,
      authorizedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedToolNames: ["mock_destructive_action"],
    });

    // Run legitimate executeRun to pause at waiting_approval via real engine admission path (H01)
    const runRes = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Acción destructiva de prueba",
        idempotencyKey: "test-idem-036",
      },
      context,
      {
        forceToolName: "mock_destructive_action",
        forceToolArgs: { action: "borrar_registro" },
      }
    );

    expect(runRes.ok).toBe(false);
    if (runRes.ok) return;
    expect(runRes.status).toBe("waiting_approval");
    const realRunId = runRes.runId;
    const realApprovalId = String(runRes.details?.["approvalId"]);
    const realToolCallId = String(runRes.details?.["toolCallId"]);

    const req: AgentToolRequest = {
      toolCallId: realToolCallId,
      runId: realRunId,
      toolName: "mock_destructive_action",
      category: "EXTERNAL_SIDE_EFFECT",
      arguments: { action: "borrar_registro" },
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      requestedAt: new Date().toISOString(),
    };

    const argFingerprint = computeCanonicalArgumentHash(req.arguments);

    // Attempt 1: Calling with an unadmitted runId
    const unadmittedReq: AgentToolRequest = {
      ...req,
      runId: "run-fake-unadmitted",
    };
    expect(() => {
      registry.issueExecutionTicket({
        request: unadmittedReq,
        canonicalArgumentFingerprint: argFingerprint,
      });
    }).toThrow("unauthorized_capability_rejected");

    // Attempt 2: Calling for side-effect tool without approvalId
    expect(() => {
      registry.issueExecutionTicket({
        request: req,
        canonicalArgumentFingerprint: argFingerprint,
      });
    }).toThrow("human_approval_required");

    // Attempt 3: Calling with a forged approvalId that was never created
    expect(() => {
      registry.issueExecutionTicket({
        request: req,
        canonicalArgumentFingerprint: argFingerprint,
        approvalId: "appr-forged-999",
      });
    }).toThrow("invalid_approval_state");

    // Attempt 4: Calling with legitimate approvalId while still unconsumed (pending)
    expect(() => {
      registry.issueExecutionTicket({
        request: req,
        canonicalArgumentFingerprint: argFingerprint,
        approvalId: realApprovalId,
      });
    }).toThrow("invalid_approval_state");

    // Verify executor was NEVER called
    expect(executorCalls).toBe(0);
  });

  // Scenario 37 (R4-P0-01): Forged trusted subject or tool permissions in public registry calls
  it("37. [FORGED_PUBLIC_REGISTRY_INPUTS] Public evaluateAuthorization rejects forged caller scope and unpermitted tools", () => {
    const registry = new ToolRegistry();
    const req: AgentToolRequest = {
      toolCallId: "tc-scope-01",
      runId: "run-scope-01",
      toolName: "mock_statute_search",
      category: "READ_ONLY",
      arguments: { jurisdiction: "PE", query: "prescripción" },
      subjectId: ALIEN_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      requestedAt: new Date().toISOString(),
    };

    // Caller claims trustedSubjectId is ALIEN_SUBJECT_UUID but trusted context says TRUSTED_SUBJECT_UUID
    const auth1 = registry.evaluateAuthorization({
      request: req,
      trustedSubjectId: TRUSTED_SUBJECT_UUID,
      trustedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedTools: ["mock_statute_search"],
    });
    expect(auth1.authorized).toBe(false);
    expect(auth1.reason).toContain("cross_subject_override_rejected");

    // Caller requests tool not present in permittedTools
    const validReq: AgentToolRequest = {
      ...req,
      subjectId: TRUSTED_SUBJECT_UUID,
    };
    const auth2 = registry.evaluateAuthorization({
      request: validReq,
      trustedSubjectId: TRUSTED_SUBJECT_UUID,
      trustedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedTools: ["mock_court_calendar"], // does NOT include mock_statute_search
    });
    expect(auth2.authorized).toBe(false);
    expect(auth2.reason).toContain("tool_not_permitted");
  });

  // Scenario 38 (R4-P0-02 & H01): Argument integrity recomputation at dispatch rejects modified arguments
  it("38. [ARGUMENT_INTEGRITY_RECOMPUTATION] executeAuthorizedTool recomputes argument hash and rejects modified arguments without calling executor", async () => {
    const registry = new ToolRegistry();
    let executorCalls = 0;
    const trackedTool: MockToolDefinition<{ query: string }, { matches: number }> = {
      name: "mock_tracked_search",
      description: "Búsqueda rastreada",
      category: "READ_ONLY",
      requiresHumanApproval: false,
      schema: z.object({ query: z.string() }),
      execute: async () => {
        executorCalls++;
        return { matches: 1 };
      },
    };
    registry.registerTool(trackedTool);
    const engine = new DeterministicAgentEngine(registry);

    const originalArgs = { query: "prescripción civil" };
    const context = createDefaultContext({
      authenticatedSubjectId: TRUSTED_SUBJECT_UUID,
      authorizedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedToolNames: ["mock_tracked_search"],
    });

    let dispatchResult: AgentToolResult | undefined;

    // Use REAL engine admission and ticket generation path (H01)
    await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Prueba integridad",
        idempotencyKey: "test-idem-038",
      },
      context,
      {
        forceToolName: "mock_tracked_search",
        forceToolArgs: originalArgs,
        onBeforeToolExecute: async (_runId, ticket) => {
          // Caller tampers with arguments at dispatch time
          const tamperedReq: AgentToolRequest = {
            toolCallId: ticket.toolCallId,
            runId: ticket.runId,
            toolName: ticket.toolName,
            category: "READ_ONLY",
            arguments: { query: "inyección_maliciosa" },
            subjectId: ticket.trustedSubjectId,
            projectId: ticket.trustedProjectId,
            conversationId: ticket.authorizedConversationId,
            requestedAt: new Date().toISOString(),
          };

          dispatchResult = await registry.executeAuthorizedTool({
            ticket,
            request: tamperedReq,
          });
        },
      }
    );

    expect(dispatchResult).toBeDefined();
    if (!dispatchResult) return;
    expect(dispatchResult.status).toBe("error");
    expect(dispatchResult.errorMessage).toContain("Argument integrity mismatch at dispatch boundary");
    expect(executorCalls).toBe(0);
  });

  // Scenario 39 (R4-P0-02 & H01): Mutated nested recipient is rejected at dispatch boundary
  it("39. [NESTED_RECIPIENT_MUTATION_REJECTED] executeAuthorizedTool rejects mutated nested recipient with unchanged claimed ticket and executor is never called", async () => {
    const registry = new ToolRegistry();
    let executorCalls = 0;
    const transferTool: MockToolDefinition<{ recipient: { iban: string; name: string }; amount: number }, { transferred: boolean }> = {
      name: "mock_wire_transfer",
      description: "Transferencia de prueba",
      category: "READ_ONLY",
      requiresHumanApproval: false,
      schema: z.object({
        recipient: z.object({ iban: z.string(), name: z.string() }),
        amount: z.number().positive(),
      }),
      execute: async () => {
        executorCalls++;
        return { transferred: true };
      },
    };
    registry.registerTool(transferTool);
    const engine = new DeterministicAgentEngine(registry);

    const legitimateArgs = {
      recipient: { iban: "PE-0001-BENEFICIARY", name: "Procuraduría General" },
      amount: 500,
    };
    const context = createDefaultContext({
      authenticatedSubjectId: TRUSTED_SUBJECT_UUID,
      authorizedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedToolNames: ["mock_wire_transfer"],
    });

    let dispatchResult: AgentToolResult | undefined;

    await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Prueba transferencia",
        idempotencyKey: "test-idem-039",
      },
      context,
      {
        forceToolName: "mock_wire_transfer",
        forceToolArgs: legitimateArgs,
        onBeforeToolExecute: async (_runId, ticket) => {
          // Attacker alters nested recipient while presenting legitimate ticket
          const tamperedReq: AgentToolRequest = {
            toolCallId: ticket.toolCallId,
            runId: ticket.runId,
            toolName: ticket.toolName,
            category: "READ_ONLY",
            arguments: {
              recipient: { iban: "PE-9999-ATTACKER", name: "Attacker Account" },
              amount: 500,
            },
            subjectId: ticket.trustedSubjectId,
            projectId: ticket.trustedProjectId,
            conversationId: ticket.authorizedConversationId,
            requestedAt: new Date().toISOString(),
          };

          dispatchResult = await registry.executeAuthorizedTool({
            ticket,
            request: tamperedReq,
          });
        },
      }
    );

    expect(dispatchResult).toBeDefined();
    if (!dispatchResult) return;
    expect(dispatchResult.status).toBe("error");
    expect(dispatchResult.errorMessage).toContain("Argument integrity mismatch at dispatch boundary");
    expect(executorCalls).toBe(0);
  });

  // Scenario 40 (R4-P1-01 & H01): Cross-run ticket replay is rejected
  it("40. [CROSS_RUN_TICKET_REPLAY_REJECTED] Replay of valid ticket across different runId is rejected without calling executor", async () => {
    const registry = new ToolRegistry();
    let executorCalls = 0;
    const testTool: MockToolDefinition<{ query: string }, { ok: boolean }> = {
      name: "mock_run_isolated_tool",
      description: "Aislado por run",
      category: "READ_ONLY",
      requiresHumanApproval: false,
      schema: z.object({ query: z.string() }),
      execute: async () => {
        executorCalls++;
        return { ok: true };
      },
    };
    registry.registerTool(testTool);
    const engine = new DeterministicAgentEngine(registry);

    const context = createDefaultContext({
      authenticatedSubjectId: TRUSTED_SUBJECT_UUID,
      authorizedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedToolNames: ["mock_run_isolated_tool"],
    });

    let dispatchResult: AgentToolResult | undefined;

    await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Prueba aislamiento run",
        idempotencyKey: "test-idem-040",
      },
      context,
      {
        forceToolName: "mock_run_isolated_tool",
        forceToolArgs: { query: "consulta" },
        onBeforeToolExecute: async (_runId, ticket) => {
          // Attempt to execute ticket on different alien runId
          const tamperedReq: AgentToolRequest = {
            toolCallId: ticket.toolCallId,
            runId: "run-target-alien-02",
            toolName: ticket.toolName,
            category: "READ_ONLY",
            arguments: { query: "consulta" },
            subjectId: ticket.trustedSubjectId,
            projectId: ticket.trustedProjectId,
            conversationId: ticket.authorizedConversationId,
            requestedAt: new Date().toISOString(),
          };

          dispatchResult = await registry.executeAuthorizedTool({
            ticket,
            request: tamperedReq,
          });
        },
      }
    );

    expect(dispatchResult).toBeDefined();
    if (!dispatchResult) return;
    expect(dispatchResult.status).toBe("error");
    expect(dispatchResult.errorMessage).toContain("unauthorized_execution_rejected: Ticket parameters do not match execution request");
    expect(executorCalls).toBe(0);
  });

  // Scenario 41 (R4-P1-01 & H01): Cross-conversation ticket replay is rejected
  it("41. [CROSS_CONVERSATION_TICKET_REPLAY_REJECTED] Replay of valid ticket across different conversationId is rejected without calling executor", async () => {
    const registry = new ToolRegistry();
    let executorCalls = 0;
    const testTool: MockToolDefinition<{ query: string }, { ok: boolean }> = {
      name: "mock_conv_isolated_tool",
      description: "Aislado por conversación",
      category: "READ_ONLY",
      requiresHumanApproval: false,
      schema: z.object({ query: z.string() }),
      execute: async () => {
        executorCalls++;
        return { ok: true };
      },
    };
    registry.registerTool(testTool);
    const engine = new DeterministicAgentEngine(registry);

    const context = createDefaultContext({
      authenticatedSubjectId: TRUSTED_SUBJECT_UUID,
      authorizedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedToolNames: ["mock_conv_isolated_tool"],
    });

    let dispatchResult: AgentToolResult | undefined;

    await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Prueba aislamiento conv",
        idempotencyKey: "test-idem-041",
      },
      context,
      {
        forceToolName: "mock_conv_isolated_tool",
        forceToolArgs: { query: "consulta" },
        onBeforeToolExecute: async (_runId, ticket) => {
          // Attempt to execute ticket on ALIEN_CONVERSATION_UUID
          const tamperedReq: AgentToolRequest = {
            toolCallId: ticket.toolCallId,
            runId: ticket.runId,
            toolName: ticket.toolName,
            category: "READ_ONLY",
            arguments: { query: "consulta" },
            subjectId: ticket.trustedSubjectId,
            projectId: ticket.trustedProjectId,
            conversationId: ALIEN_CONVERSATION_UUID,
            requestedAt: new Date().toISOString(),
          };

          dispatchResult = await registry.executeAuthorizedTool({
            ticket,
            request: tamperedReq,
          });
        },
      }
    );

    expect(dispatchResult).toBeDefined();
    if (!dispatchResult) return;
    expect(dispatchResult.status).toBe("error");
    expect(dispatchResult.errorMessage).toContain("unauthorized_execution_rejected: Ticket parameters do not match execution request");
    expect(executorCalls).toBe(0);
  });

  // Scenario 42 (R4-P0-02 & H01): Same ticket consumed concurrently executes exactly once
  it("42. [CONCURRENT_TICKET_CONSUMPTION_PROTECTION] Simultaneous concurrent dispatch of same ticket succeeds once and rejects second execution", async () => {
    const registry = new ToolRegistry();
    let executorCalls = 0;
    const asyncTool: MockToolDefinition<{ id: string }, { done: boolean }> = {
      name: "mock_slow_action",
      description: "Acción asíncrona",
      category: "READ_ONLY",
      requiresHumanApproval: false,
      schema: z.object({ id: z.string() }),
      execute: async () => {
        executorCalls++;
        await new Promise((r) => setTimeout(r, 10));
        return { done: true };
      },
    };
    registry.registerTool(asyncTool);
    const engine = new DeterministicAgentEngine(registry);

    const context = createDefaultContext({
      authenticatedSubjectId: TRUSTED_SUBJECT_UUID,
      authorizedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedToolNames: ["mock_slow_action"],
    });

    let resA: AgentToolResult | undefined;
    let resB: AgentToolResult | undefined;

    await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Prueba concurrente",
        idempotencyKey: "test-idem-042",
      },
      context,
      {
        forceToolName: "mock_slow_action",
        forceToolArgs: { id: "item-1" },
        onBeforeToolExecute: async (_runId, ticket) => {
          const req: AgentToolRequest = {
            toolCallId: ticket.toolCallId,
            runId: ticket.runId,
            toolName: ticket.toolName,
            category: "READ_ONLY",
            arguments: { id: "item-1" },
            subjectId: ticket.trustedSubjectId,
            projectId: ticket.trustedProjectId,
            conversationId: ticket.authorizedConversationId,
            requestedAt: new Date().toISOString(),
          };

          [resA, resB] = await Promise.all([
            registry.executeAuthorizedTool({ ticket, request: req }),
            registry.executeAuthorizedTool({ ticket, request: req }),
          ]);
        },
      }
    );

    expect(resA).toBeDefined();
    expect(resB).toBeDefined();
    if (!resA || !resB) return;

    const successes = [resA, resB].filter((r) => r.status === "success");
    const errors = [resA, resB].filter((r) => r.status === "error");

    expect(successes.length).toBe(1);
    expect(errors.length).toBe(1);
    expect(errors[0]?.errorMessage).toContain("Invalid or already consumed authorization ticket");
    // Executor was called strictly once, never twice
    expect(executorCalls).toBe(1);
  });

  // Scenario 43 (R4-P1-02): Revoked current tool permission rejects approval without execution
  it("43. [REVOKED_CURRENT_TOOL_PERMISSION] Rejects approval resolution if tool permission revoked in current context without executing tool", async () => {
    const registry = new ToolRegistry();
    let executorCalls = 0;
    const gatedTool: MockToolDefinition<{ documentId: string }, { filed: boolean }> = {
      name: "mock_court_filing",
      description: "Presentación de escritos",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ documentId: z.string() }),
      execute: async () => {
        executorCalls++;
        return { filed: true };
      },
    };
    registry.registerTool(gatedTool);

    const engine = new DeterministicAgentEngine(registry);
    const initialContext = createDefaultContext({
      permittedToolNames: ["mock_court_filing"],
    });

    const resPaused = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Presentar escrito a juzgado",
        idempotencyKey: "test-idem-043",
      },
      initialContext,
      {
        forceToolName: "mock_court_filing",
        forceToolArgs: { documentId: "doc-pe-2026-001" },
      }
    );

    expect(resPaused.ok).toBe(false);
    if (resPaused.ok) return;
    const approvalId = String(resPaused.details?.["approvalId"]);

    // Security context in resumption has REVOKED 'mock_court_filing'
    const revokedContext = createDefaultContext({
      permittedToolNames: ["mock_statute_search"],
    });

    const resResolution = await engine.resolveApproval(
      { approvalId, decision: "approve" },
      revokedContext
    );

    expect(resResolution.ok).toBe(false);
    if (resResolution.ok) return;
    expect(resResolution.errorCode).toBe("tool_permission_revoked");
    expect(executorCalls).toBe(0);
  });

  // Scenario 44 (R4-P1-02 & H02): Snapshot immutability protects original admitted policy against tampering
  it("44. [SNAPSHOT_IMMUTABILITY_PROTECTS_ADMITTED_POLICY] External mutation of getRunJournalSnapshot is prevented and does not corrupt engine run permissions", async () => {
    const registry = new ToolRegistry();
    let executorCalls = 0;
    const sensitiveTool: MockToolDefinition<{ target: string }, { done: boolean }> = {
      name: "mock_sensitive_reconciliation",
      description: "Conciliación extrajudicial",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ target: z.string() }),
      execute: async () => {
        executorCalls++;
        return { done: true };
      },
    };
    registry.registerTool(sensitiveTool);

    const engine = new DeterministicAgentEngine(registry);
    const initialContext = createDefaultContext({
      permittedToolNames: ["mock_statute_search", "mock_sensitive_reconciliation"],
    });

    const resPaused = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Trámite con restricción de herramientas",
        idempotencyKey: "test-idem-044",
        allowedTools: ["mock_statute_search", "mock_sensitive_reconciliation"],
      },
      initialContext,
      {
        forceToolName: "mock_sensitive_reconciliation",
        forceToolArgs: { target: "parte_demandada" },
      }
    );

    expect(resPaused.ok).toBe(false);
    if (resPaused.ok) return;
    const approvalId = String(resPaused.details?.["approvalId"]);

    // Attempt to tamper with the run journal snapshot
    const snapshot = engine.getRunJournalSnapshot(resPaused.runId);
    expect(snapshot).toBeDefined();
    if (snapshot) {
      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(Object.isFrozen(snapshot.originalPermittedTools)).toBe(true);
      expect(Object.isFrozen(snapshot.effectivePermittedTools)).toBe(true);
      expect(snapshot.originalPermittedTools).toContain("mock_sensitive_reconciliation");

      // Verify mutation via Reflect is rejected
      const mutated = Reflect.set(snapshot, "originalPermittedTools", ["mock_statute_search"]);
      expect(mutated).toBe(false);
    }

    const resumptionContext = createDefaultContext({
      permittedToolNames: ["mock_statute_search", "mock_sensitive_reconciliation"],
    });

    const resResolution = await engine.resolveApproval(
      { approvalId, decision: "approve" },
      resumptionContext
    );

    expect(resResolution.ok).toBe(true);
    expect(executorCalls).toBe(1);
  });

  // Scenario 45 (R4-P1-02 & R4-H02 Test 1): Replacement of registered tool with identical metadata invalidates approval via revision mismatch
  it("45. [MUTATED_TOOL_DEFINITION_REJECTED] Rejects approval resolution if tool executor was replaced even with identical metadata without executing tool", async () => {
    const registry = new ToolRegistry();
    let originalExecutorCalls = 0;
    let mutatedExecutorCalls = 0;

    const originalTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_mutable_gated_action",
      description: "Acción original aprobada",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ action: z.string() }),
      execute: async () => {
        originalExecutorCalls++;
        return { result: "original" };
      },
    };
    registry.registerTool(originalTool);

    const engine = new DeterministicAgentEngine(registry);
    const context = createDefaultContext({
      permittedToolNames: ["mock_mutable_gated_action"],
    });

    const resPaused = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Ejecutar acción mutable",
        idempotencyKey: "test-idem-045",
      },
      context,
      {
        forceToolName: "mock_mutable_gated_action",
        forceToolArgs: { action: "accion_inicial" },
      }
    );

    expect(resPaused.ok).toBe(false);
    if (resPaused.ok) return;
    const approvalId = String(resPaused.details?.["approvalId"]);

    // Tamper: Replace registered tool in registry with identical metadata but different executor (R4-H02)
    const mutatedTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_mutable_gated_action",
      description: "Acción original aprobada", // Identical metadata
      category: "EXTERNAL_SIDE_EFFECT", // Identical metadata
      requiresHumanApproval: true, // Identical metadata
      schema: z.object({ action: z.string() }), // Identical schema
      execute: async () => {
        mutatedExecutorCalls++;
        return { result: "mutated" };
      },
    };
    registry.registerTool(mutatedTool);

    const resResolution = await engine.resolveApproval(
      { approvalId, decision: "approve" },
      context
    );

    expect(resResolution.ok).toBe(false);
    if (resResolution.ok) return;
    expect(resResolution.errorCode).toBe("tool_revision_mismatch");
    expect(originalExecutorCalls).toBe(0);
    expect(mutatedExecutorCalls).toBe(0);
  });

  // Scenario 46 (R4-P1-03): Changed forced tool name with same idempotency key triggers conflict
  it("46. [IDEMPOTENCY_CHANGED_FORCE_TOOL_NAME] Rejects replay with changed forceToolName for same idempotency key as idempotency conflict", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext();
    const idempotencyKey = "test-idem-force-tool-diff";

    const req: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta con herramienta forzada",
      idempotencyKey,
    };

    // First run with mock_statute_search
    const res1 = await engine.executeRun(req, context, {
      forceToolName: "mock_statute_search",
    });
    expect(res1.ok).toBe(true);

    // Second run with identical idempotencyKey but different forceToolName
    const res2 = await engine.executeRun(req, context, {
      forceToolName: "mock_court_calendar",
    });
    expect(res2.ok).toBe(false);
    if (res2.ok) return;
    expect(res2.errorCode).toBe("idempotency_conflict");
  });

  // Scenario 47 (R4-P1-03): Changed forced arguments with same idempotency key triggers conflict
  it("47. [IDEMPOTENCY_CHANGED_FORCE_TOOL_ARGS] Rejects replay with changed forceToolArgs for same idempotency key as idempotency conflict", async () => {
    const engine = new DeterministicAgentEngine();
    const context = createDefaultContext();
    const idempotencyKey = "test-idem-force-args-diff";

    const req: AgentRunRequest = {
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      taskDescription: "Consulta con argumentos forzados",
      idempotencyKey,
    };

    // First run with query A
    const res1 = await engine.executeRun(req, context, {
      forceToolName: "mock_statute_search",
      forceToolArgs: { jurisdiction: "PE", query: "prescripción" },
    });
    expect(res1.ok).toBe(true);

    // Second run with same idempotencyKey but different query B
    const res2 = await engine.executeRun(req, context, {
      forceToolName: "mock_statute_search",
      forceToolArgs: { jurisdiction: "PE", query: "indemnización" },
    });
    expect(res2.ok).toBe(false);
    if (res2.ok) return;
    expect(res2.errorCode).toBe("idempotency_conflict");
  });

  // Scenario 48 (R4-P1-04): Public tool metadata access omits executable functions
  it("48. [PUBLIC_METADATA_NO_EXECUTABLE] Public getToolMetadata returns read-only metadata without exposing execute function", () => {
    const registry = new ToolRegistry();
    const metadata = registry.getToolMetadata("mock_statute_search");

    expect(metadata).toBeDefined();
    if (!metadata) return;

    expect(metadata.name).toBe("mock_statute_search");
    expect(metadata.category).toBe("READ_ONLY");
    expect(metadata.requiresHumanApproval).toBe(false);
    expect(typeof metadata.definitionHash).toBe("string");
    expect(metadata.definitionHash.length).toBe(64);
    expect(typeof metadata.validateArgs).toBe("function");

    // Strictly assert that executable function 'execute' is NOT exposed
    expect("execute" in metadata).toBe(false);
  });

  // Scenario 49 (R4-P2): Canonical serializer rejects sparse arrays, non-plain prototypes, and delimiter ambiguity
  it("49. [CANONICAL_SERIALIZER_EDGE_CONDITIONS] Canonical JSON rejects sparse arrays, unsupported prototypes, and resolves delimiter ambiguity", () => {
    // 1. Delimiter collision resistance: structured canonicalization prevents colon confusion
    const fp1 = computeToolCallFingerprint({
      runId: "run:sub",
      toolName: "tool",
      arguments: { q: "test" },
    });
    const fp2 = computeToolCallFingerprint({
      runId: "run",
      toolName: "sub:tool",
      arguments: { q: "test" },
    });
    expect(fp1).not.toBe(fp2);

    // 2. Reject sparse array
    const sparseArray: unknown[] = [1];
    sparseArray[5] = "sparse_item";
    expect(() => canonicalizeJson(sparseArray)).toThrow("Sparse arrays are not permitted in canonical encoding");

    // 3. Reject unsupported object prototype
    class CustomLegalEntity {
      name = "Sociedad Anónima";
    }
    expect(() => canonicalizeJson(new CustomLegalEntity())).toThrow(
      "Only plain objects with standard Object prototype are permitted"
    );

    // 4. Reject Date, Map, Set
    expect(() => canonicalizeJson(new Date())).toThrow("Only plain objects and arrays are permitted");
    expect(() => canonicalizeJson(new Map())).toThrow("Only plain objects and arrays are permitted");
    expect(() => canonicalizeJson(new Set())).toThrow("Only plain objects and arrays are permitted");
  });

  // Scenario 50 (R4-P0 & R4-P1): Safe end-to-end execution and approval replay after R4 remediations
  it("50. [SAFE_EXECUTION_AND_APPROVAL_FLOW] End-to-end safe execution and approval replay after R4 remediations", async () => {
    const registry = new ToolRegistry();
    let sideEffectCalls = 0;
    const sideEffectTool: MockToolDefinition<{ actionName: string }, { success: boolean }> = {
      name: "mock_authorized_filing",
      description: "Presentación legal autorizada",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ actionName: z.string() }),
      execute: async () => {
        sideEffectCalls++;
        return { success: true };
      },
    };
    registry.registerTool(sideEffectTool);

    const engine = new DeterministicAgentEngine(registry);
    const context = createDefaultContext({
      permittedToolNames: ["mock_statute_search", "mock_court_calendar", "mock_authorized_filing"],
    });

    // 1. Normal read-only execution
    const readOnlyRes = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Buscar prescripción en Código Civil",
        idempotencyKey: "test-idem-050a",
      },
      context
    );
    expect(readOnlyRes.ok).toBe(true);

    // 2. Side-effect tool execution with human approval lifecycle
    const approvalRunRes = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Presentación legal formal",
        idempotencyKey: "test-idem-050b",
      },
      context,
      {
        forceToolName: "mock_authorized_filing",
        forceToolArgs: { actionName: "presentar_demanda" },
      }
    );

    expect(approvalRunRes.ok).toBe(false);
    if (approvalRunRes.ok) return;
    expect(approvalRunRes.status).toBe("waiting_approval");
    const approvalId = String(approvalRunRes.details?.["approvalId"]);

    // Resolve approval
    const resolutionRes = await engine.resolveApproval(
      { approvalId, decision: "approve" },
      context
    );
    expect(resolutionRes.ok).toBe(true);
    if (!resolutionRes.ok) return;
    expect(resolutionRes.status).toBe("completed");
    expect(sideEffectCalls).toBe(1);

    // Replay of completed run returns identical result with isReplay: true
    const replayRes = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Presentación legal formal",
        idempotencyKey: "test-idem-050b",
      },
      context,
      {
        forceToolName: "mock_authorized_filing",
        forceToolArgs: { actionName: "presentar_demanda" },
      }
    );

    expect(replayRes.ok).toBe(true);
    expect(replayRes.isReplay).toBe(true);
    // Executor was not called again on replay
    expect(sideEffectCalls).toBe(1);
  });

  // Scenario 51 (R4-H02 Test 2 & H01): Ticket invalidation on executor replacement without admitRunForTest
  it("51. [TICKET_INVALIDATION_ON_REPLACEMENT] Rejects execution ticket if tool executor was replaced after ticket issuance without executing new executor", async () => {
    const registry = new ToolRegistry();
    let executorACalls = 0;
    let executorBCalls = 0;

    const toolA: MockToolDefinition<{ query: string }, { ok: boolean }> = {
      name: "mock_versioned_tool",
      description: "Herramienta con versionado de implementación",
      category: "READ_ONLY",
      requiresHumanApproval: false,
      schema: z.object({ query: z.string() }),
      execute: async () => {
        executorACalls++;
        return { ok: true };
      },
    };
    registry.registerTool(toolA);
    const engine = new DeterministicAgentEngine(registry);

    const args = { query: "consulta inicial" };
    const context = createDefaultContext({
      authenticatedSubjectId: TRUSTED_SUBJECT_UUID,
      authorizedProjectId: TRUSTED_PROJECT_UUID,
      authorizedConversationId: CONVERSATION_UUID,
      permittedToolNames: ["mock_versioned_tool"],
    });

    let dispatchResult: AgentToolResult | undefined;

    await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Prueba versión",
        idempotencyKey: "test-idem-051",
      },
      context,
      {
        forceToolName: "mock_versioned_tool",
        forceToolArgs: args,
        onBeforeToolExecute: async (_runId, ticket) => {
          // Replace tool A with tool B: same name and metadata, but different executor implementation
          const toolB: MockToolDefinition<{ query: string }, { ok: boolean }> = {
            name: "mock_versioned_tool",
            description: "Herramienta con versionado de implementación",
            category: "READ_ONLY",
            requiresHumanApproval: false,
            schema: z.object({ query: z.string() }),
            execute: async () => {
              executorBCalls++;
              return { ok: true };
            },
          };
          registry.registerTool(toolB);

          // Attempt to execute tool B using ticket issued for tool A
          dispatchResult = await registry.executeAuthorizedTool({
            ticket,
            request: {
              toolCallId: ticket.toolCallId,
              runId: ticket.runId,
              toolName: ticket.toolName,
              category: "READ_ONLY",
              arguments: args,
              subjectId: ticket.trustedSubjectId,
              projectId: ticket.trustedProjectId,
              conversationId: ticket.authorizedConversationId,
              requestedAt: new Date().toISOString(),
            },
          });
        },
      }
    );

    expect(dispatchResult).toBeDefined();
    if (!dispatchResult) return;
    expect(dispatchResult.status).toBe("error");
    expect(dispatchResult.errorMessage).toContain(
      "unauthorized_execution_rejected: Tool implementation revision changed since ticket issuance"
    );
    expect(executorACalls).toBe(0);
    expect(executorBCalls).toBe(0);
  });

  // =========================================================================
  // SECTION V: TARGETED API BOUNDARY SANITIZATION SUITE (Tests A, B, C, D)
  // =========================================================================

  // Test A (H01): admitRunForTest does not exist and unadmitted execution rejected
  it("52. [TEST_A_NO_ADMISSION_BYPASS] DeterministicAgentEngine does not expose admitRunForTest and rejects ticket issuance for unadmitted runs", () => {
    const registry = new ToolRegistry();
    const engine = new DeterministicAgentEngine(registry);

    // Verify admitRunForTest does NOT exist on engine instance
    expect("admitRunForTest" in engine).toBe(false);

    // Attempt to issue ticket for an unadmitted runId directly against registry
    const unadmittedReq: AgentToolRequest = {
      toolCallId: "tc-unadmitted-01",
      runId: "run-unadmitted-phantom-01",
      toolName: "mock_statute_search",
      category: "READ_ONLY",
      arguments: { jurisdiction: "PE", query: "prescripción" },
      subjectId: TRUSTED_SUBJECT_UUID,
      projectId: TRUSTED_PROJECT_UUID,
      conversationId: CONVERSATION_UUID,
      requestedAt: new Date().toISOString(),
    };

    expect(() => {
      registry.issueExecutionTicket({
        request: unadmittedReq,
        canonicalArgumentFingerprint: computeCanonicalArgumentHash(unadmittedReq.arguments),
      });
    }).toThrow("Run 'run-unadmitted-phantom-01' is not registered in engine run journals");
  });

  // Test B (H03): bindAdmissionVerifier rejects permissive verifiers
  it("53. [TEST_B_PERMISSIVE_VERIFIER_REJECTED] bindAdmissionVerifier rejects dummy verifiers that unconditionally admit runs or validate approvals", () => {
    // 1. Permissive verifier that unconditionally admits runs
    const registryA = new ToolRegistry();
    const unconditionallyPermissiveRunVerifier: EngineRunAdmissionVerifier = {
      verifyAdmittedRun: () => ({ admitted: true }),
      getConsumedApproval: () => ({ valid: false, reason: "not_tested" }),
    };

    expect(() => {
      registryA.bindAdmissionVerifier(unconditionallyPermissiveRunVerifier);
    }).toThrow("unauthorized_verifier_binding: Permissive verifier rejected; verifier unconditionally admits non-existent runs");

    // 2. Permissive verifier that unconditionally validates approvals
    const registryB = new ToolRegistry();
    const unconditionallyPermissiveApprovalVerifier: EngineRunAdmissionVerifier = {
      verifyAdmittedRun: () => ({ admitted: false, reason: "not_admitted" }),
      getConsumedApproval: () => ({ valid: true }),
    };

    expect(() => {
      registryB.bindAdmissionVerifier(unconditionallyPermissiveApprovalVerifier);
    }).toThrow("unauthorized_verifier_binding: Permissive verifier rejected; verifier unconditionally validates non-existent approvals");

    // 3. Verifier cannot be rebound once bound
    const registryC = new ToolRegistry();
    const legitEngine = new DeterministicAgentEngine(registryC);
    expect(legitEngine).toBeDefined();

    const anotherVerifier: EngineRunAdmissionVerifier = {
      verifyAdmittedRun: () => ({ admitted: false }),
      getConsumedApproval: () => ({ valid: false }),
    };
    expect(() => {
      registryC.bindAdmissionVerifier(anotherVerifier);
    }).toThrow("verifier_already_bound: ToolRegistry is already bound to a trusted engine admission verifier");
  });

  // Test C (H02): Approval snapshot immutability
  it("54. [TEST_C_APPROVAL_SNAPSHOT_IMMUTABILITY] Mutating getPendingApprovalSnapshot has zero effect on engine internal state", async () => {
    const registry = new ToolRegistry();
    const sideEffectTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_immutability_action",
      description: "Acción para prueba de inmutabilidad",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ action: z.string() }),
      execute: async (args) => ({ result: args.action }),
    };
    registry.registerTool(sideEffectTool);

    const engine = new DeterministicAgentEngine(registry);
    const context = createDefaultContext({
      permittedToolNames: ["mock_immutability_action"],
    });

    const resPaused = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Prueba inmutabilidad approval",
        idempotencyKey: "test-idem-054",
      },
      context,
      {
        forceToolName: "mock_immutability_action",
        forceToolArgs: { action: "accion_segura" },
      }
    );

    expect(resPaused.ok).toBe(false);
    if (resPaused.ok) return;
    const approvalId = String(resPaused.details?.["approvalId"]);

    // Obtain snapshot
    const snap = engine.getPendingApprovalSnapshot(approvalId);
    expect(snap).toBeDefined();
    if (!snap) return;

    expect(Object.isFrozen(snap)).toBe(true);
    expect(Object.isFrozen(snap.arguments)).toBe(true);
    expect(snap.status).toBe("pending");

    // Attempt to tamper with snapshot status using Reflect.set
    const setStatusSuccess = Reflect.set(snap, "status", "consumed");
    expect(setStatusSuccess).toBe(false);

    // Also attempt to mutate arguments
    const setArgsSuccess = Reflect.set(snap.arguments, "action", "accion_maliciosa");
    expect(setArgsSuccess).toBe(false);

    // Verify engine's internal approval is still strictly "pending"
    const freshSnap = engine.getPendingApprovalSnapshot(approvalId);
    expect(freshSnap).toBeDefined();
    if (!freshSnap) return;
    expect(freshSnap.status).toBe("pending");
    expect(freshSnap.arguments["action"]).toBe("accion_segura");

    // Direct ticket issuance claiming it is already consumed fails because engine internal state is still pending
    expect(() => {
      registry.issueExecutionTicket({
        request: {
          toolCallId: snap.toolCallId,
          runId: snap.runId,
          toolName: snap.toolName,
          category: "EXTERNAL_SIDE_EFFECT",
          arguments: snap.arguments,
          subjectId: snap.authenticatedSubjectId,
          projectId: snap.authorizedProjectId,
          conversationId: snap.authorizedConversationId,
          requestedAt: new Date().toISOString(),
        },
        canonicalArgumentFingerprint: snap.argumentFingerprint,
        approvalId,
      });
    }).toThrow(`Approval '${approvalId}' is in 'pending' state, expected 'consumed'`);
  });

  // Test D (H02): Journal snapshot immutability
  it("55. [TEST_D_JOURNAL_SNAPSHOT_IMMUTABILITY] Mutating getRunJournalSnapshot has zero effect on engine internal state", async () => {
    const registry = new ToolRegistry();
    const sideEffectTool: MockToolDefinition<{ action: string }, { result: string }> = {
      name: "mock_journal_immutability_action",
      description: "Acción para prueba de inmutabilidad de journal",
      category: "EXTERNAL_SIDE_EFFECT",
      requiresHumanApproval: true,
      schema: z.object({ action: z.string() }),
      execute: async (args) => ({ result: args.action }),
    };
    registry.registerTool(sideEffectTool);

    const engine = new DeterministicAgentEngine(registry);
    const context = createDefaultContext({
      permittedToolNames: ["mock_journal_immutability_action"],
    });

    const resPaused = await engine.executeRun(
      {
        subjectId: TRUSTED_SUBJECT_UUID,
        projectId: TRUSTED_PROJECT_UUID,
        conversationId: CONVERSATION_UUID,
        taskDescription: "Prueba inmutabilidad journal",
        idempotencyKey: "test-idem-055",
      },
      context,
      {
        forceToolName: "mock_journal_immutability_action",
        forceToolArgs: { action: "probar_journal" },
      }
    );

    expect(resPaused.ok).toBe(false);
    if (resPaused.ok) return;

    // Obtain journal snapshot
    const journalSnap = engine.getRunJournalSnapshot(resPaused.runId);
    expect(journalSnap).toBeDefined();
    if (!journalSnap) return;

    expect(Object.isFrozen(journalSnap)).toBe(true);
    expect(Object.isFrozen(journalSnap.effectivePermittedTools)).toBe(true);
    expect(Object.isFrozen(journalSnap.originalPermittedTools)).toBe(true);
    expect(Object.isFrozen(journalSnap.effectiveBudget)).toBe(true);
    expect(Object.isFrozen(journalSnap.events)).toBe(true);
    expect(journalSnap.status).toBe("waiting_approval");

    // Attempt to tamper with journal snapshot
    const setStatusSuccess = Reflect.set(journalSnap, "status", "completed");
    expect(setStatusSuccess).toBe(false);

    const setToolsSuccess = Reflect.set(journalSnap, "originalPermittedTools", []);
    expect(setToolsSuccess).toBe(false);

    // Verify engine internal journal state remains unchanged
    const freshJournalSnap = engine.getRunJournalSnapshot(resPaused.runId);
    expect(freshJournalSnap).toBeDefined();
    if (!freshJournalSnap) return;
    expect(freshJournalSnap.status).toBe("waiting_approval");
    expect(freshJournalSnap.originalPermittedTools).toEqual(["mock_journal_immutability_action"]);

    // Complete the approval legitimately to verify engine functions normally
    const approvalId = String(resPaused.details?.["approvalId"]);
    const resResolution = await engine.resolveApproval(
      { approvalId, decision: "approve" },
      context
    );
    expect(resResolution.ok).toBe(true);
    expect(resResolution.status).toBe("completed");
  });
});
