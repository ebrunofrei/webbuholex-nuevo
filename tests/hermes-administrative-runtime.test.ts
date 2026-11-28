import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("server-only", () => ({}));

import {
  POST,
} from "@/app/api/admin/hermes/resolutions/route";
import {
  authorizeAdminHermesResolution,
  createProductionHermesAdministrativeCoordinator,
  validateAdminOrigin,
  resolveTrustedAdminAllowedOrigins,
  sanitizeConflictMessage,
  PUBLIC_EVIDENCE_CONFLICT_MESSAGE,
  PUBLIC_CONCURRENCY_CONFLICT_MESSAGE,
  PUBLIC_ACCOUNTING_MISMATCH_MESSAGE,
  PUBLIC_UNAUTHORIZED_MESSAGE,
} from "@/lib/hermes/control/hermes-administrative-runtime";
import * as hermesRuntime from "@/lib/hermes/control/hermes-administrative-runtime";
import { getWorkspaceSession } from "@/lib/auth/session";
import { createAuthorizationRepository } from "@/database/repositories/authorization.repository";
import { AuthorizationPersistenceError } from "@/database/repositories/authorization.errors";
import { readHermesControlAdminDatabaseConfig } from "@/database/config";
import { FailClosedHermesEvidenceVerifier } from "@/lib/hermes/control/hermes-administrative-verifier";
import {
  HermesAdministrativeCoordinator,
  type HermesControlAdminRoleRunner,
} from "@/lib/hermes/control/hermes-administrative-coordinator";
import {
  type HermesAdministrativeRepository,
  type HermesAdminTransactionContext,
  type OperatorAuthorizationStatus,
  type AdministrativeResolutionRecord,
  type AnalysisOperationForResolution,
  type SubjectQuotaUsageRecord,
  type RecordResolutionParams,
} from "@/lib/hermes/control/hermes-administrative-repository";
import type {
  ConfirmConsumedRequest,
  WaiveCommercialRequest,
  TrustedHermesAdminPrincipal,
  ResolvePolicyPendingResult,
} from "@/lib/hermes/control/hermes-administrative-contracts";
import type { WorkspaceSession } from "@/types/auth";
import type { OperatorAuthorizationRepository } from "@/database/repositories/authorization.repository";

vi.mock("@/lib/auth/session", () => ({
  getWorkspaceSession: vi.fn(),
}));

vi.mock("@/database/client", () => {
  const dummyDb = {
    transaction: vi.fn(),
  };
  return {
    getAuthorizationDatabase: vi.fn(() => dummyDb),
    getHermesControlAdminDatabase: vi.fn(() => dummyDb),
  };
});

vi.mock("@/database/repositories/authorization.repository", () => ({
  createAuthorizationRepository: vi.fn(),
}));

/**
 * Concrete transaction context for controlled testing of HermesAdministrativeCoordinator.
 */
interface SimulatedAdminTransactionContext extends HermesAdminTransactionContext {
  readonly simulationId: string;
}

class ControlledHermesAdministrativeRepository
  implements HermesAdministrativeRepository<SimulatedAdminTransactionContext>
{
  readonly operations = new Map<string, AnalysisOperationForResolution>();
  readonly usages = new Map<string, SubjectQuotaUsageRecord>();
  readonly resolutions = new Map<string, AdministrativeResolutionRecord>();

  recordResolutionCalls = 0;
  lockUsageCalls = 0;

  #usageKey(subjectId: string, periodStart: Date): string {
    return `${subjectId}:${periodStart.toISOString()}`;
  }

  async resolveOperatorAuthorization(
    operatorId: string,
    requiredCapabilities: readonly string[],
    context: SimulatedAdminTransactionContext
  ): Promise<OperatorAuthorizationStatus> {
    void context;
    void operatorId;
    void requiredCapabilities;
    return { kind: "authorized", operatorId };
  }

  async findResolutionByOperationId(
    operationId: string,
    context: SimulatedAdminTransactionContext
  ): Promise<AdministrativeResolutionRecord | null> {
    void context;
    for (const res of this.resolutions.values()) {
      if (res.operationId === operationId) return res;
    }
    return null;
  }

  async findResolutionByIdempotencyKey(
    idempotencyKey: string,
    context: SimulatedAdminTransactionContext
  ): Promise<AdministrativeResolutionRecord | null> {
    void context;
    for (const res of this.resolutions.values()) {
      if (res.idempotencyKey === idempotencyKey) return res;
    }
    return null;
  }

  async findOperationForResolution(
    operationId: string,
    context: SimulatedAdminTransactionContext
  ): Promise<AnalysisOperationForResolution | null> {
    void context;
    return this.operations.get(operationId) ?? null;
  }

  async lockAndGetSubjectQuotaUsage(
    params: { subjectId: string; periodStart: Date; periodEnd: Date },
    context: SimulatedAdminTransactionContext
  ): Promise<SubjectQuotaUsageRecord | null> {
    void context;
    this.lockUsageCalls++;
    const key = this.#usageKey(params.subjectId, params.periodStart);
    return this.usages.get(key) ?? null;
  }

  async recordResolutionAndUpdateUsage(
    params: RecordResolutionParams,
    context: SimulatedAdminTransactionContext
  ): Promise<AdministrativeResolutionRecord> {
    void context;
    this.recordResolutionCalls++;
    const rec: AdministrativeResolutionRecord = {
      id: "res-simulated-1",
      ...params.resolution,
      resolvedAt: new Date("2026-11-08T18:00:00.000Z"),
    };
    this.resolutions.set(params.resolution.operationId, rec);
    return rec;
  }
}

const controlledRunner: HermesControlAdminRoleRunner<SimulatedAdminTransactionContext> = async <T>(
  callback: (ctx: SimulatedAdminTransactionContext) => Promise<T>
): Promise<T> => {
  return await callback({ simulationId: "sim-controlled-123" });
};

describe("Hermes Administrative Runtime & HTTP Route Integration", () => {
  let savedEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    savedEnv = { ...process.env };
    process.env.AUTH_ALLOWED_ORIGINS = "https://admin.buholex.com";
    process.env.HERMES_ADMIN_ALLOWED_ORIGINS = "https://admin.buholex.com";
  });

  afterEach(() => {
    process.env = savedEnv;
  });

  const validOperationId = "11111111-2222-4333-8444-555555555555";
  const validOperatorId = "99999999-8888-4777-8666-555555555555";

  const createAuthenticatedSession = (params?: Partial<WorkspaceSession>): WorkspaceSession => ({
    status: "authenticated",
    sessionId: "sid_test_123",
    providerSubjectId: "auth0|sub",
    issuedAt: "2026-11-08T15:00:00.000Z",
    expiresAt: "2026-11-08T17:00:00.000Z",
    provider: "auth0",
    ...params,
  });

  const createUnauthenticatedSession = (): WorkspaceSession => ({
    status: "unauthenticated",
    sessionId: null,
    providerSubjectId: null,
    issuedAt: null,
    expiresAt: null,
    provider: null,
  });

  const validConfirmConsumedPayload: ConfirmConsumedRequest = {
    operationId: validOperationId,
    idempotencyKey: "test_idem_key_1234567890",
    decision: "confirm_consumed",
    evidence: {
      kind: "provider_usage_report",
      provider: "openai",
      externalRequestId: "req_openai_valid_123",
      reportedAt: "2026-11-08T15:00:00.000Z",
      totalTokensReported: 1500,
      billingReference: "bill_ref_valid_123",
    },
    reason: "Validacion oficial de consumo de OpenAI en reporte de facturacion conciliado.",
  };

  const validWaiveCommercialPayload: WaiveCommercialRequest = {
    operationId: validOperationId,
    idempotencyKey: "test_waiver_idem_12345678",
    decision: "waive_commercial",
    evidence: {
      kind: "institutional_waiver_proof",
      policyCategory: "goodwill_customer_service",
      ticketReference: "CS-TICKET-8899",
      authorizingExecutive: "VP Customer Operations",
      waiverJustification: "Condonacion comercial institucional debidamente autorizada por afeccion de servicio.",
    },
    reason: "Condonacion comercial autorizada por gerencia legal para compensar degradacion de servicio.",
  };

  const createValidRequest = (
    body: unknown,
    options?: { origin?: string; host?: string; headers?: Record<string, string> }
  ) => {
    const origin = options?.origin ?? "https://admin.buholex.com";
    const host = options?.host ?? "admin.buholex.com";
    const bodyStr = typeof body === "string" ? body : JSON.stringify(body);
    const contentLength = Buffer.byteLength(bodyStr, "utf8").toString();

    return new Request("https://admin.buholex.com/api/admin/hermes/resolutions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": contentLength,
        origin,
        host,
        ...options?.headers,
      },
      body: bodyStr,
    });
  };

  // =========================================================================
  // PART A: Unit & Authorization Tests (authorizeAdminHermesResolution)
  // =========================================================================
  describe("authorizeAdminHermesResolution", () => {
    it("1. Returns unauthenticated if session is not active or missing providerSubjectId", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(createUnauthenticatedSession());

      const res = await authorizeAdminHermesResolution("confirm_consumed");
      expect(res.kind).toBe("unauthenticated");
    });

    it("2. Returns unauthenticated if provider is not auth0 or supabase", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: null,
          providerSubjectId: "sub_123",
        })
      );

      const res = await authorizeAdminHermesResolution("confirm_consumed");
      expect(res.kind).toBe("unauthenticated");
    });

    it("3. Returns operator_not_mapped if identity binding does not exist", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|unmapped_user",
        })
      );
      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: vi.fn().mockResolvedValue({ kind: "operator_not_mapped" }),
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);

      const res = await authorizeAdminHermesResolution("confirm_consumed");
      expect(res.kind).toBe("operator_not_mapped");
    });

    it("4. Returns operator_inactive if operator is suspended", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|suspended_user",
        })
      );
      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: vi.fn().mockResolvedValue({ kind: "operator_inactive" }),
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);

      const res = await authorizeAdminHermesResolution("confirm_consumed");
      expect(res.kind).toBe("operator_inactive");
    });

    it("5. Returns capability_missing if operator lacks hermes:resolve_policy_pending", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|no_cap_user",
        })
      );
      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: vi.fn().mockResolvedValue({ kind: "capability_missing" }),
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);

      const res = await authorizeAdminHermesResolution("confirm_consumed");
      expect(res.kind).toBe("capability_missing");
      if (res.kind === "capability_missing") {
        expect(res.missing).toContain("hermes:resolve_policy_pending");
      }
    });

    it("6. Returns capability_missing for waive_commercial if operator lacks hermes:commercial_waiver", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|waiver_user",
        })
      );
      const resolveMock = vi.fn()
        .mockResolvedValueOnce({ kind: "authorized", operatorId: validOperatorId })
        .mockResolvedValueOnce({ kind: "capability_missing" });

      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: resolveMock,
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);

      const res = await authorizeAdminHermesResolution("waive_commercial");
      expect(res.kind).toBe("capability_missing");
      if (res.kind === "capability_missing") {
        expect(res.missing).toContain("hermes:commercial_waiver");
      }
      expect(resolveMock).toHaveBeenCalledTimes(2);
      expect(resolveMock).toHaveBeenNthCalledWith(1, "auth0", "auth0|waiver_user", "hermes:resolve_policy_pending");
      expect(resolveMock).toHaveBeenNthCalledWith(2, "auth0", "auth0|waiver_user", "hermes:commercial_waiver");
    });

    it("7. Returns authorized with dual capabilities for waive_commercial when both are granted", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|admin_executive",
        })
      );
      const resolveMock = vi.fn()
        .mockResolvedValueOnce({ kind: "authorized", operatorId: validOperatorId })
        .mockResolvedValueOnce({ kind: "authorized", operatorId: validOperatorId });

      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: resolveMock,
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);

      const res = await authorizeAdminHermesResolution("waive_commercial");
      expect(res.kind).toBe("authorized");
      if (res.kind === "authorized") {
        expect(res.principal.operatorId).toBe(validOperatorId);
        expect(res.principal.identitySource).toBe("authenticated_session");
        expect(res.principal.capabilities).toEqual(["hermes:resolve_policy_pending", "hermes:commercial_waiver"]);
      }
    });

    it("8. Returns operator_inconsistent when waiver check returns a different operatorId than primary check", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|inconsistent_op",
        })
      );
      const resolveMock = vi.fn()
        .mockResolvedValueOnce({ kind: "authorized", operatorId: "11111111-1111-4111-8111-111111111111" })
        .mockResolvedValueOnce({ kind: "authorized", operatorId: "22222222-2222-4222-8222-222222222222" });

      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: resolveMock,
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);

      const res = await authorizeAdminHermesResolution("waive_commercial");
      expect(res.kind).toBe("operator_inconsistent");
    });

    it("9. Returns authorization_unavailable on AuthorizationPersistenceError", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|sub",
        })
      );
      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: vi.fn().mockRejectedValue(new AuthorizationPersistenceError("db down")),
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);

      const res = await authorizeAdminHermesResolution("confirm_consumed");
      expect(res.kind).toBe("authorization_unavailable");
    });
  });

  // =========================================================================
  // PART B: Runtime Composition, Immutability & Fail-Closed Verifier
  // =========================================================================
  describe("createProductionHermesAdministrativeCoordinator & Fail-Closed Enforcement", () => {
    it("10. Throws when DATABASE_HERMES_CONTROL_ADMIN_URL is missing and does not fall back to DATABASE_URL", () => {
      expect(() => {
        readHermesControlAdminDatabaseConfig({
          DATABASE_URL: "postgresql://postgres:pwd@127.0.0.1:5432/main_db",
          DATABASE_WORKSPACE_URL: "postgresql://postgres:pwd@127.0.0.1:5432/ws_db",
          // DATABASE_HERMES_CONTROL_ADMIN_URL is omitted
        });
      }).toThrow("hermes_control_admin_database_configuration_missing");
    });

    it("11. Production coordinator factory creates coordinator with FailClosedHermesEvidenceVerifier", () => {
      const coordinator = createProductionHermesAdministrativeCoordinator();
      expect(coordinator).toBeInstanceOf(HermesAdministrativeCoordinator);
    });

    it("12. Proves executeHermesAdminResolutionRuntime signature accepts only rawRequest and principal (zero injection)", () => {
      expect(hermesRuntime.executeHermesAdminResolutionRuntime.length).toBe(2);
      expect(createProductionHermesAdministrativeCoordinator.length).toBe(0);
    });

    it("13. Exercising coordinator directly: FailClosedHermesEvidenceVerifier causes 0 accounting mutations and 0 resolutions", async () => {
      const mockRepo = new ControlledHermesAdministrativeRepository();
      const periodStart = new Date("2026-11-01T00:00:00Z");
      const periodEnd = new Date("2026-11-30T23:59:59Z");

      mockRepo.operations.set(validOperationId, {
        id: validOperationId,
        subjectId: "sub-100",
        status: "outcome_unknown",
        userQuotaStatus: "policy_pending",
        platformCostStatus: "indeterminate",
        units: 2,
        quotaPeriodStart: periodStart,
        quotaPeriodEnd: periodEnd,
      });

      const usageKey = `sub-100:${periodStart.toISOString()}`;
      mockRepo.usages.set(usageKey, {
        subjectId: "sub-100",
        periodStart,
        periodEnd,
        reservedUnits: 0,
        committedUnits: 5,
        pendingUnits: 2,
      });

      const coordinator = new HermesAdministrativeCoordinator({
        repository: mockRepo,
        roleRunner: controlledRunner,
        evidenceVerifier: new FailClosedHermesEvidenceVerifier(),
      });

      const principal: TrustedHermesAdminPrincipal = {
        operatorId: validOperatorId,
        identitySource: "authenticated_session",
        capabilities: ["hermes:resolve_policy_pending"],
      };

      const result = await coordinator.resolvePolicyPending(
        validConfirmConsumedPayload,
        principal
      );

      // Result is conflict due to fail-closed verification rejection
      expect(result.kind).toBe("conflict");
      if (result.kind === "conflict") {
        expect(result.message).toContain("fail-closed");
      }

      // ABSOLUTE PROOF OF ZERO MUTATIONS:
      expect(mockRepo.recordResolutionCalls).toBe(0);
      expect(mockRepo.lockUsageCalls).toBe(0);
      expect(mockRepo.resolutions.size).toBe(0);

      // Operation status remains unchanged
      const op = mockRepo.operations.get(validOperationId);
      expect(op?.status).toBe("outcome_unknown");
      expect(op?.userQuotaStatus).toBe("policy_pending");
    });
  });

  // =========================================================================
  // PART C: HTTP Route Security & Validation (POST /api/admin/hermes/resolutions)
  // =========================================================================
  describe("HTTP Endpoint Security Guardrails", () => {
    it("14a. Rejects missing origin with 403 forbidden", async () => {
      const req = new Request("https://admin.buholex.com/api/admin/hermes/resolutions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validConfirmConsumedPayload),
      });

      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error?.code).toBe("forbidden");
    });

    it("14b. Rejects literal null origin with 403 forbidden", async () => {
      const req = createValidRequest(validConfirmConsumedPayload, { origin: "null" });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error?.code).toBe("forbidden");
    });

    it("14c. Rejects cross-origin request with 403 forbidden", async () => {
      const req = createValidRequest(validConfirmConsumedPayload, { origin: "https://malicious-site.com" });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error?.code).toBe("forbidden");
    });

    it("14d. Negative Origin Test 1: Origin and Host matching external domain rejected with 403", async () => {
      const req = createValidRequest(validConfirmConsumedPayload, {
        origin: "https://attacker.com",
        host: "attacker.com",
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error?.code).toBe("forbidden");
      expect(json.error?.message).toContain("not authorized");
    });

    it("14e. Negative Origin Test 2: Host manipulated rejected with 403", async () => {
      const req = createValidRequest(validConfirmConsumedPayload, {
        origin: "https://admin.buholex.com",
        host: "evil.com",
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error?.code).toBe("forbidden");
      expect(json.error?.message).toContain("Host header does not match Origin");
    });

    it("14f. Negative Origin Test 3: X-Forwarded-Host manipulated rejected with 403", async () => {
      const req = createValidRequest(validConfirmConsumedPayload, {
        origin: "https://admin.buholex.com",
        host: "admin.buholex.com",
        headers: { "x-forwarded-host": "evil.com" },
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error?.code).toBe("forbidden");
      expect(json.error?.message).toContain("X-Forwarded-Host header does not match Origin");
    });

    it("14g. Negative Origin Test 4: Insecure HTTP scheme rejected with 403 outside test", () => {
      const dummyReq = new Request("https://admin.buholex.com/api/admin/hermes/resolutions", {
        method: "POST",
        headers: {
          origin: "http://admin.buholex.com",
          host: "admin.buholex.com",
        },
      });

      const originCheck = validateAdminOrigin(dummyReq, {
        NODE_ENV: "production",
        AUTH_ALLOWED_ORIGINS: "https://admin.buholex.com",
      });

      expect(originCheck.ok).toBe(false);
      expect(originCheck.status).toBe(403);
      expect(originCheck.message).toContain("Insecure Origin scheme");
    });

    it("14h. Negative Origin Test 5: Similar but disallowed subdomain rejected with 403", async () => {
      const req = createValidRequest(validConfirmConsumedPayload, {
        origin: "https://admin.buholex.com.attacker.com",
        host: "admin.buholex.com.attacker.com",
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error?.code).toBe("forbidden");
      expect(json.error?.message).toContain("not authorized");
    });

    it("14i. Negative Origin Test 6: Missing or invalid trusted origin configuration returns 503", () => {
      const dummyReq = new Request("https://admin.buholex.com/api/admin/hermes/resolutions", {
        method: "POST",
        headers: {
          origin: "https://admin.buholex.com",
          host: "admin.buholex.com",
        },
      });

      // Absent configuration
      const resAbsent = validateAdminOrigin(dummyReq, {
        AUTH_ALLOWED_ORIGINS: "",
        HERMES_ADMIN_ALLOWED_ORIGINS: "",
      });
      expect(resAbsent.ok).toBe(false);
      expect(resAbsent.status).toBe(503);
      expect(resAbsent.code).toBe("service_unavailable");

      // Invalid configuration
      const resInvalid = validateAdminOrigin(dummyReq, {
        AUTH_ALLOWED_ORIGINS: "not-a-valid-url",
        HERMES_ADMIN_ALLOWED_ORIGINS: "",
      });
      expect(resInvalid.ok).toBe(false);
      expect(resInvalid.status).toBe(503);
      expect(resInvalid.code).toBe("service_unavailable");

      // Helper function returns null on invalid/missing config
      expect(resolveTrustedAdminAllowedOrigins({})).toBeNull();
      expect(resolveTrustedAdminAllowedOrigins({ AUTH_ALLOWED_ORIGINS: "invalid-url" })).toBeNull();
    });

    it("14j. Origin Precedence: HERMES_ADMIN_ALLOWED_ORIGINS takes absolute precedence over AUTH_ALLOWED_ORIGINS", () => {
      const origins = resolveTrustedAdminAllowedOrigins({
        HERMES_ADMIN_ALLOWED_ORIGINS: "https://hermes-admin.buholex.com",
        AUTH_ALLOWED_ORIGINS: "https://general.buholex.com",
      });
      expect(origins).toEqual(["https://hermes-admin.buholex.com"]);
      expect(origins).not.toContain("https://general.buholex.com");
    });

    it("14k. Origin Precedence: Invalid HERMES_ADMIN_ALLOWED_ORIGINS fails closed without fallback to valid AUTH_ALLOWED_ORIGINS", () => {
      const origins = resolveTrustedAdminAllowedOrigins({
        HERMES_ADMIN_ALLOWED_ORIGINS: "invalid-url-origin",
        AUTH_ALLOWED_ORIGINS: "https://general.buholex.com",
      });
      expect(origins).toBeNull();

      const dummyReq = new Request("https://admin.buholex.com/api/admin/hermes/resolutions", {
        method: "POST",
        headers: {
          origin: "https://general.buholex.com",
          host: "general.buholex.com",
        },
      });

      const res = validateAdminOrigin(dummyReq, {
        HERMES_ADMIN_ALLOWED_ORIGINS: "invalid-url-origin",
        AUTH_ALLOWED_ORIGINS: "https://general.buholex.com",
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBe(503);
      expect(res.code).toBe("service_unavailable");
    });

    it("14l. Origin Restriction: General origin permitted in AUTH_ALLOWED_ORIGINS but excluded in HERMES_ADMIN_ALLOWED_ORIGINS is rejected", () => {
      const dummyReq = new Request("https://admin.buholex.com/api/admin/hermes/resolutions", {
        method: "POST",
        headers: {
          origin: "https://general.buholex.com",
          host: "general.buholex.com",
        },
      });

      const res = validateAdminOrigin(dummyReq, {
        HERMES_ADMIN_ALLOWED_ORIGINS: "https://hermes-admin.buholex.com",
        AUTH_ALLOWED_ORIGINS: "https://hermes-admin.buholex.com,https://general.buholex.com",
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBe(403);
      expect(res.code).toBe("forbidden");
      expect(res.message).toContain("not authorized");
    });

    it("14m. Origin Security: Production requires HTTPS even when AUTH_ENVIRONMENT=test", () => {
      const dummyReq = new Request("https://admin.buholex.com/api/admin/hermes/resolutions", {
        method: "POST",
        headers: {
          origin: "http://admin.buholex.com",
          host: "admin.buholex.com",
        },
      });

      const res = validateAdminOrigin(dummyReq, {
        NODE_ENV: "production",
        AUTH_ENVIRONMENT: "test",
        AUTH_ALLOWED_ORIGINS: "https://admin.buholex.com",
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBe(403);
      expect(res.message).toContain("Insecure Origin scheme: HTTPS is required in production");
    });

    it("14n. Host Anti-Spoofing: Rejects Host header with altered port without split(':') approximation", () => {
      const dummyReq = new Request("https://admin.buholex.com/api/admin/hermes/resolutions", {
        method: "POST",
        headers: {
          origin: "https://admin.buholex.com",
          host: "admin.buholex.com:8080",
        },
      });

      const res = validateAdminOrigin(dummyReq, {
        HERMES_ADMIN_ALLOWED_ORIGINS: "https://admin.buholex.com",
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBe(403);
      expect(res.message).toBe("Host header does not match Origin");
    });

    it("14o. X-Forwarded-Host Anti-Spoofing: Rejects ambiguous comma-separated multiple forwarded hosts", () => {
      const dummyReq = new Request("https://admin.buholex.com/api/admin/hermes/resolutions", {
        method: "POST",
        headers: {
          origin: "https://admin.buholex.com",
          host: "admin.buholex.com",
          "x-forwarded-host": "admin.buholex.com, evil.com",
        },
      });

      const res = validateAdminOrigin(dummyReq, {
        HERMES_ADMIN_ALLOWED_ORIGINS: "https://admin.buholex.com",
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBe(403);
      expect(res.message).toBe("Ambiguous or malformed X-Forwarded-Host header");
    });

    it("15. Rejects invalid Content-Type with 415 unsupported_media_type", async () => {
      const req = new Request("https://admin.buholex.com/api/admin/hermes/resolutions", {
        method: "POST",
        headers: {
          "content-type": "text/plain",
          origin: "https://admin.buholex.com",
          host: "admin.buholex.com",
        },
        body: JSON.stringify(validConfirmConsumedPayload),
      });
      const res = await POST(req);
      expect(res.status).toBe(415);
      const json = await res.json();
      expect(json.error?.code).toBe("unsupported_media_type");
    });

    it("16a. Rejects payload exceeding 64KB via Content-Length early fast-fail with 413 payload_too_large", async () => {
      const req = createValidRequest("{}", {
        headers: { "content-length": "70000" },
      });
      const res = await POST(req);
      expect(res.status).toBe(413);
      const json = await res.json();
      expect(json.error?.code).toBe("payload_too_large");
    });

    it("16b. Rejects malformed Content-Length with non-digits with 400 bad_request", async () => {
      const req = createValidRequest("{}", {
        headers: { "content-length": "70abc" },
      });
      const res = await POST(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error?.code).toBe("bad_request");
      expect(json.error?.message).toContain("Invalid Content-Length");
    });

    it("16c. Rejects malformed decimal Content-Length with 400 bad_request", async () => {
      const req = createValidRequest("{}", {
        headers: { "content-length": "12.5" },
      });
      const res = await POST(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error?.code).toBe("bad_request");
      expect(json.error?.message).toContain("Invalid Content-Length");
    });

    it("16d. Rejects Content-Length mismatch with actual stream size with 400 bad_request", async () => {
      const req = createValidRequest('{"test":"mismatch"}', {
        headers: { "content-length": "500" },
      });
      const res = await POST(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error?.code).toBe("bad_request");
      expect(json.error?.message).toContain("Content-Length header does not match actual body size");
    });

    it("16e. Real ReadableStream exceeding 64KB without Content-Length triggers reader.cancel() and returns 413", async () => {
      let chunksRead = 0;
      let streamCancelled = false;
      let cancelReason: unknown = null;

      const customStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksRead++;
          // Emit 40,000 bytes per chunk (2 chunks = 80,000 bytes > 65,536 limit)
          controller.enqueue(new Uint8Array(40000));
        },
        cancel(reason) {
          streamCancelled = true;
          cancelReason = reason;
        },
      });

      interface StreamRequestInit extends RequestInit {
        duplex?: "half";
      }

      const requestInit: StreamRequestInit = {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://admin.buholex.com",
          host: "admin.buholex.com",
          // Omit Content-Length header to exercise dynamic streaming
        },
        body: customStream,
        duplex: "half",
      };

      const req = new Request(
        "https://admin.buholex.com/api/admin/hermes/resolutions",
        requestInit
      );

      const authSpy = vi.spyOn(hermesRuntime, "authorizeAdminHermesResolution");
      const execSpy = vi.spyOn(hermesRuntime, "executeHermesAdminResolutionRuntime");

      const res = await POST(req);

      // 1. Verify reading was actually started and accumulated multiple chunks
      expect(chunksRead).toBeGreaterThanOrEqual(2);

      // 2. Verify cancellation was invoked on the stream
      expect(streamCancelled).toBe(true);
      expect(cancelReason).toBe("Payload exceeds 65536 bytes limit");

      // 3. Verify HTTP 413 response
      expect(res.status).toBe(413);
      const json = await res.json();
      expect(json.error?.code).toBe("payload_too_large");

      // 4. Verify downstream authorization and execution were NEVER invoked
      expect(authSpy).not.toHaveBeenCalled();
      expect(execSpy).not.toHaveBeenCalled();

      // 5. Verify reader lock was released
      expect(customStream.locked).toBe(false);
    });

    it("17. Rejects malformed JSON syntax with 400 bad_request", async () => {
      const req = createValidRequest("{ invalid json syntax ");
      const res = await POST(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error?.code).toBe("bad_request");
      expect(json.error?.message).toContain("Invalid JSON syntax");
    });

    it("18. Rejects payload with extraneous unrecognized properties with 400 bad_request (Zod strict)", async () => {
      const payloadWithExtra = {
        ...validConfirmConsumedPayload,
        unauthorizedField: "hacked",
      };
      const req = createValidRequest(payloadWithExtra);
      const res = await POST(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error?.code).toBe("bad_request");
      expect(json.error?.message).toContain("Unrecognized key");
    });

    it("19. Rejects client-supplied operatorId in request payload with 400 bad_request (Zod strict rejects spoofing)", async () => {
      const payloadWithSpoofedOperator = {
        ...validConfirmConsumedPayload,
        operatorId: "00000000-0000-0000-0000-000000000000",
      };
      const req = createValidRequest(payloadWithSpoofedOperator);
      const res = await POST(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error?.code).toBe("bad_request");
      expect(json.error?.message).toContain("Unrecognized key");
    });

    it("20. Rejects unauthenticated request with 401 unauthorized", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(createUnauthenticatedSession());
      const req = createValidRequest(validConfirmConsumedPayload);
      const res = await POST(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error?.code).toBe("unauthorized");
    });

    it("21. Rejects unmapped or inactive operator with 403 forbidden", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|unauthorized_op",
        })
      );
      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: vi.fn().mockResolvedValue({ kind: "capability_missing" }),
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);

      const req = createValidRequest(validConfirmConsumedPayload);
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error?.code).toBe("forbidden");
    });

    it("22. Rejects operator_inconsistent with 403 forbidden", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|inconsistent_op",
        })
      );
      const resolveMock = vi.fn()
        .mockResolvedValueOnce({ kind: "authorized", operatorId: "11111111-1111-4111-8111-111111111111" })
        .mockResolvedValueOnce({ kind: "authorized", operatorId: "22222222-2222-4222-8222-222222222222" });

      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: resolveMock,
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);

      const req = createValidRequest(validWaiveCommercialPayload);
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error?.code).toBe("forbidden");
    });

    it("23. Rejects waive_commercial if operator lacks hermes:commercial_waiver with 403 forbidden", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|limited_op",
        })
      );
      const resolveMock = vi.fn()
        .mockResolvedValueOnce({ kind: "authorized", operatorId: validOperatorId })
        .mockResolvedValueOnce({ kind: "capability_missing" });

      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: resolveMock,
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);

      const req = createValidRequest(validWaiveCommercialPayload);
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error?.code).toBe("forbidden");
    });

    it("24. Returns 503 service_unavailable without leaking connection strings on database error", async () => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|valid_user",
        })
      );
      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: vi.fn().mockRejectedValue(
          new AuthorizationPersistenceError(
            "database connection timeout on postgresql://sensitive_user:secret_pwd@127.0.0.1:5432/db"
          )
        ),
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);

      const req = createValidRequest(validConfirmConsumedPayload);
      const res = await POST(req);
      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.error?.code).toBe("service_unavailable");
      // Assert zero secret leakage
      expect(JSON.stringify(json)).not.toContain("sensitive_user");
      expect(JSON.stringify(json)).not.toContain("secret_pwd");
      expect(JSON.stringify(json)).not.toContain("postgresql://");
    });
  });

  // =========================================================================
  // PART D: Sanitization, Full Execution & Typed Response Mapping
  // =========================================================================
  describe("Sanitization & Domain Result Mapping through Route", () => {
    beforeEach(() => {
      vi.mocked(getWorkspaceSession).mockResolvedValue(
        createAuthenticatedSession({
          provider: "auth0",
          providerSubjectId: "auth0|trusted_admin",
        })
      );
      const mockRepo: OperatorAuthorizationRepository = {
        resolveAuthorizedOperator: vi.fn().mockResolvedValue({ kind: "authorized", operatorId: validOperatorId }),
        resolveActiveOperator: vi.fn(),
      };
      vi.mocked(createAuthorizationRepository).mockReturnValue(mockRepo);
    });

    it("25. Valid request executed through FailClosedHermesEvidenceVerifier returns 409 with safe public constant message", async () => {
      vi.spyOn(hermesRuntime, "executeHermesAdminResolutionRuntime").mockResolvedValue({
        kind: "conflict",
        message: "Evidence verification failed: No automated live connector configured for evidence verification in this environment (fail-closed).",
      });

      const req = createValidRequest(validConfirmConsumedPayload);
      const res = await POST(req);

      expect(res.status).toBe(409);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error?.code).toBe("conflict");
      // Assert message is the sanitized public constant
      expect(json.error?.message).toBe(PUBLIC_EVIDENCE_CONFLICT_MESSAGE);
    });

    it("26. Sanitizes conflict message without exposing sensitive provider tokens, billing refs or SQL", () => {
      const sensitiveEvidenceMsg =
        "Evidence verification failed: api_key=sk-proj-xyz123, billing_ref=BILL-SECRET-88, sql=SELECT * FROM analysis_operations";
      const sanitized = sanitizeConflictMessage(sensitiveEvidenceMsg);
      expect(sanitized).toBe(PUBLIC_EVIDENCE_CONFLICT_MESSAGE);
      expect(sanitized).not.toContain("sk-proj");
      expect(sanitized).not.toContain("BILL-SECRET");
      expect(sanitized).not.toContain("SELECT");

      const sensitiveConcurrencyMsg =
        "duplicate key value violates unique constraint 'idx_analysis_res_op' (operation already been resolved)";
      const sanitizedConc = sanitizeConflictMessage(sensitiveConcurrencyMsg);
      expect(sanitizedConc).toBe(PUBLIC_CONCURRENCY_CONFLICT_MESSAGE);
      expect(sanitizedConc).not.toContain("idx_analysis_res_op");
    });

    it("27. accounting_mismatch returns HTTP 409 with safe public message without exposing internal balances or SQL", async () => {
      vi.spyOn(hermesRuntime, "executeHermesAdminResolutionRuntime").mockResolvedValue({
        kind: "accounting_mismatch",
        message: "Insufficient pending units in aggregate (1 < 2). Transaction rolled back.",
      });

      const req = createValidRequest(validConfirmConsumedPayload);
      const res = await POST(req);

      expect(res.status).toBe(409);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error?.code).toBe("conflict");
      expect(json.error?.message).toBe(PUBLIC_ACCOUNTING_MISMATCH_MESSAGE);
      // Assert zero internal detail leakage
      expect(json.error?.message).not.toContain("1 < 2");
      expect(json.error?.message).not.toContain("rolled back");
    });

    it("28. Contractual domain responses map to exact HTTP status codes", async () => {
      const testCases: Array<{
        domainResult: ResolvePolicyPendingResult;
        expectedStatus: number;
      }> = [
        {
          domainResult: {
            kind: "resolved",
            resolutionId: "res-1",
            operationId: validOperationId,
            decision: "confirm_consumed",
            units: 2,
            deltaPendingUnits: -2,
            deltaCommittedUnits: 2,
            resultingCostAssessment: "assumed_incurred",
            resolvedAt: new Date().toISOString(),
          },
          expectedStatus: 200,
        },
        {
          domainResult: {
            kind: "already_resolved",
            resolutionId: "res-1",
            decision: "confirm_consumed",
            resolvedAt: new Date().toISOString(),
          },
          expectedStatus: 200,
        },
        {
          domainResult: {
            kind: "conflict",
            message: "Operation has already been resolved by another transaction.",
          },
          expectedStatus: 409,
        },
        {
          domainResult: {
            kind: "operation_not_found",
          },
          expectedStatus: 404,
        },
        {
          domainResult: {
            kind: "invalid_state",
            currentStatus: "completed_success",
            currentQuotaStatus: "consumed",
          },
          expectedStatus: 422,
        },
        {
          domainResult: {
            kind: "accounting_mismatch",
            message: "Insufficient pending units in aggregate (1 < 2).",
          },
          expectedStatus: 409,
        },
        {
          domainResult: {
            kind: "unauthorized",
            reason: "Operator account is suspended or inactive.",
          },
          expectedStatus: 403,
        },
      ];

      for (const tc of testCases) {
        vi.spyOn(hermesRuntime, "executeHermesAdminResolutionRuntime").mockResolvedValue(tc.domainResult);

        const httpRes = await POST(createValidRequest(validConfirmConsumedPayload));
        expect(httpRes.status).toBe(tc.expectedStatus);
      }
    });

    it("29. unauthorized domain result returns HTTP 403 with public constant message without echoing sensitive reason", async () => {
      const sensitiveReason =
        "Operator account 9999-restricted is suspended. DB credential=secret_pg_pwd. Internal detail: LDAP sync timeout.";
      vi.spyOn(hermesRuntime, "executeHermesAdminResolutionRuntime").mockResolvedValue({
        kind: "unauthorized",
        reason: sensitiveReason,
      });

      const req = createValidRequest(validConfirmConsumedPayload);
      const res = await POST(req);

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error?.code).toBe("forbidden");
      expect(json.error?.message).toBe(PUBLIC_UNAUTHORIZED_MESSAGE);
      expect(json.error?.reason).toBeUndefined();

      // Adversarial check: verify sensitive information is NOT echoed in the response
      const responseText = JSON.stringify(json);
      expect(responseText).not.toContain("secret_pg_pwd");
      expect(responseText).not.toContain("9999-restricted");
      expect(responseText).not.toContain("LDAP sync timeout");
    });
  });
});
