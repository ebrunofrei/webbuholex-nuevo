import { describe, it, expect, beforeEach } from "vitest";
import {
  HermesAdministrativeCoordinator,
  createPostgresAdminRoleRunner,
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
  HermesAdministrativeAccountingIntegrityError,
} from "@/lib/hermes/control/hermes-administrative-repository";
import {
  type HermesEvidenceVerifier,
  type EvidenceVerificationResult,
  FailClosedHermesEvidenceVerifier,
} from "@/lib/hermes/control/hermes-administrative-verifier";
import {
  type TrustedHermesAdminPrincipal,
  type ResolvePolicyPendingRequest,
  type HermesAdminDecision,
} from "@/lib/hermes/control/hermes-administrative-contracts";
import { readHermesControlAdminDatabaseConfig } from "@/database/config";
import type { HermesControlAdminDatabaseScope } from "@/database/roles";

/**
 * Concrete test transaction context decoupling domain mocks from Drizzle drivers.
 */
interface SimulatedAdminTransactionContext
  extends HermesAdminTransactionContext {
  readonly simulationId: string;
}

class MockHermesAdministrativeRepository
  implements HermesAdministrativeRepository<SimulatedAdminTransactionContext>
{
  readonly operators = new Map<
    string,
    { status: "active" | "suspended"; capabilities: string[] }
  >();
  readonly operations = new Map<string, AnalysisOperationForResolution>();
  readonly usages = new Map<string, SubjectQuotaUsageRecord>();
  readonly resolutions = new Map<string, AdministrativeResolutionRecord>();

  recordResolutionCalls = 0;
  lockUsageCalls = 0;
  shouldFailOnRecord = false;
  shouldSimulateZeroRowsUpdated = false;
  insertedDuringCurrentTransaction = 0;
  simulatedConstraintName: string | null = null;
  simulatedError: Error | null = null;

  #usageKey(subjectId: string, periodStart: Date): string {
    return `${subjectId}:${periodStart.toISOString()}`;
  }

  setOperator(
    id: string,
    status: "active" | "suspended",
    capabilities: string[]
  ): void {
    this.operators.set(id, { status, capabilities });
  }

  setOperation(op: AnalysisOperationForResolution): void {
    this.operations.set(op.id, op);
  }

  setUsage(usage: SubjectQuotaUsageRecord): void {
    this.usages.set(this.#usageKey(usage.subjectId, usage.periodStart), usage);
  }

  async resolveOperatorAuthorization(
    operatorId: string,
    requiredCapabilities: readonly string[],
    context: SimulatedAdminTransactionContext
  ): Promise<OperatorAuthorizationStatus> {
    void context;
    const op = this.operators.get(operatorId);
    if (!op) {
      return { kind: "not_found" };
    }
    if (op.status !== "active") {
      return { kind: "inactive" };
    }
    const granted = new Set<string>(op.capabilities);
    const missing = requiredCapabilities.filter((c) => !granted.has(c));
    if (missing.length > 0) {
      return { kind: "missing_capabilities", missing };
    }
    return { kind: "authorized", operatorId };
  }

  async findResolutionByOperationId(
    operationId: string,
    context: SimulatedAdminTransactionContext
  ): Promise<AdministrativeResolutionRecord | null> {
    void context;
    for (const res of this.resolutions.values()) {
      if (res.operationId === operationId) {
        return res;
      }
    }
    return null;
  }

  async findResolutionByIdempotencyKey(
    idempotencyKey: string,
    context: SimulatedAdminTransactionContext
  ): Promise<AdministrativeResolutionRecord | null> {
    void context;
    for (const res of this.resolutions.values()) {
      if (res.idempotencyKey === idempotencyKey) {
        return res;
      }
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

    if (this.simulatedError) {
      throw this.simulatedError;
    }

    if (this.simulatedConstraintName) {
      const err = new Error(
        `duplicate key value violates unique constraint "${this.simulatedConstraintName}"`
      );
      Object.assign(err, {
        code: "23505",
        constraint: this.simulatedConstraintName,
      });
      throw err;
    }

    if (this.shouldFailOnRecord) {
      throw new Error(
        "Simulated database write failure during resolution insertion."
      );
    }

    // Step 1: Simulate resolution insertion into ledger
    const record: AdministrativeResolutionRecord = {
      id: "res_uuid_mock_998877",
      ...params.resolution,
      resolvedAt: new Date("2026-11-08T18:00:00.000Z"),
    };
    this.resolutions.set(record.id, record);
    this.insertedDuringCurrentTransaction++;

    // Step 2: Simulate atomic quota usage update
    const key = this.#usageKey(
      params.resolution.subjectId,
      params.resolution.quotaPeriodStart
    );
    const usage = this.usages.get(key);
    if (!usage) {
      throw new HermesAdministrativeAccountingIntegrityError(
        `Failed to update subject_quota_usage aggregate row: expected exactly 1 row updated with pending_units >= ${params.resolution.units}, but got 0. Transaction rolled back.`
      );
    }

    // Strict accounting condition: pending_units >= units required in the update
    if (this.shouldSimulateZeroRowsUpdated || usage.pendingUnits < params.resolution.units) {
      throw new HermesAdministrativeAccountingIntegrityError(
        `Failed to update subject_quota_usage aggregate row: expected exactly 1 row updated with pending_units >= ${params.resolution.units}, but got 0. Transaction rolled back.`
      );
    }

    // Mutate usage in-memory upon successful update
    const updatedUsage: SubjectQuotaUsageRecord = {
      ...usage,
      pendingUnits: usage.pendingUnits + params.deltaPendingUnits,
      committedUnits: usage.committedUnits + params.deltaCommittedUnits,
    };
    this.usages.set(key, updatedUsage);

    return record;
  }
}

class AlwaysValidEvidenceVerifier implements HermesEvidenceVerifier {
  async verifyEvidence(
    _evidence: unknown,
    _operationId: string,
    _units: number,
    _decision: HermesAdminDecision
  ): Promise<EvidenceVerificationResult> {
    void _evidence;
    void _operationId;
    void _units;
    void _decision;
    return {
      verified: true,
      attestationSource: "automated_mock_verifier",
      verifiedAt: "2026-11-08T18:00:00.000Z",
    };
  }
}

class RejectingEvidenceVerifier implements HermesEvidenceVerifier {
  constructor(readonly reason: string = "Provider billing report mismatch") {}

  async verifyEvidence(): Promise<EvidenceVerificationResult> {
    return {
      verified: false,
      failureReason: this.reason,
    };
  }
}

describe("HermesAdministrativeCoordinator (EVII-04-D6-B6-B2-FIX)", () => {
  const opId = "4a7896df-8168-4942-b9cf-2cec0092ed84";
  const subjectId = "sub_99887766-5544-3322-1100-aabbccddeeff";
  const operatorId = "op_11223344-5566-7788-99aa-bbccddeeff00";

  const periodStart = new Date("2026-11-01T00:00:00.000Z");
  const periodEnd = new Date("2026-12-01T00:00:00.000Z");

  const validPrincipal: TrustedHermesAdminPrincipal = {
    operatorId,
    identitySource: "authenticated_session",
    capabilities: ["hermes:resolve_policy_pending", "hermes:commercial_waiver"],
  };

  const validConsumedRequest: ResolvePolicyPendingRequest = {
    operationId: opId,
    idempotencyKey: "admin_idemp_key_consumed_001",
    decision: "confirm_consumed",
    evidence: {
      kind: "provider_usage_report",
      provider: "openai",
      externalRequestId: "req_openai_99881122",
      reportedAt: "2026-11-08T15:00:00.000Z",
      totalTokensReported: 1500,
      billingReference: "inv_2026_nov_01",
    },
    reason: "Confirmed external OpenAI token consumption matching request timestamp.",
  };

  const validUnconsumedRequest: ResolvePolicyPendingRequest = {
    operationId: opId,
    idempotencyKey: "admin_idemp_key_unconsumed_002",
    decision: "confirm_unconsumed",
    evidence: {
      kind: "gateway_rejection_proof",
      gatewayNode: "buholex-edge-01",
      attemptedAt: "2026-11-08T15:00:00.000Z",
      httpStatusCode: 502,
      failureClassification: "pre_egress_connection_refused",
      gatewayTraceId: "trace_edge_001122",
    },
    reason: "Confirmed edge refusal before socket egress; provider never contacted.",
  };

  const validWaiverRequest: ResolvePolicyPendingRequest = {
    operationId: opId,
    idempotencyKey: "admin_idemp_key_waiver_003",
    decision: "waive_commercial",
    evidence: {
      kind: "institutional_waiver_proof",
      policyCategory: "goodwill_customer_service",
      ticketReference: "TICK-WAIVE-7711",
      authorizingExecutive: "VP of Legal Operations",
      waiverJustification: "Special discretionary commercial waiver approved by committee.",
    },
    reason: "Institutional commercial waiver granted per service level agreement credit policy.",
  };

  let repository: MockHermesAdministrativeRepository;
  let coordinator: HermesAdministrativeCoordinator<SimulatedAdminTransactionContext>;
  let mockRoleRunner: HermesControlAdminRoleRunner<SimulatedAdminTransactionContext>;

  beforeEach(() => {
    repository = new MockHermesAdministrativeRepository();

    // Default: active operator with both capabilities
    repository.setOperator(operatorId, "active", [
      "hermes:resolve_policy_pending",
      "hermes:commercial_waiver",
    ]);

    // Default: qualified eligible operation in policy_pending
    repository.setOperation({
      id: opId,
      subjectId,
      status: "outcome_unknown",
      userQuotaStatus: "policy_pending",
      platformCostStatus: "indeterminate",
      units: 1,
      quotaPeriodStart: periodStart,
      quotaPeriodEnd: periodEnd,
    });

    // Default: quota usage with pending balance
    repository.setUsage({
      subjectId,
      periodStart,
      periodEnd,
      reservedUnits: 0,
      committedUnits: 5,
      pendingUnits: 1,
    });

    // Typed transaction runner simulating true transactional rollback on error
    mockRoleRunner = async <T>(
      callback: (context: SimulatedAdminTransactionContext) => Promise<T>
    ) => {
      // Snapshot state for atomic transaction rollback simulation
      const snapshotUsages = new Map(
        Array.from(repository.usages.entries()).map(([k, v]) => [k, { ...v }])
      );
      const snapshotResolutions = new Map(
        Array.from(repository.resolutions.entries()).map(([k, v]) => [k, { ...v }])
      );

      try {
        return await callback({ simulationId: "sim_tx_uuid_1001" });
      } catch (err) {
        // Rollback state cleanly
        repository.usages.clear();
        for (const [k, v] of snapshotUsages) {
          repository.usages.set(k, v);
        }
        repository.resolutions.clear();
        for (const [k, v] of snapshotResolutions) {
          repository.resolutions.set(k, v);
        }
        throw err;
      }
    };

    coordinator = new HermesAdministrativeCoordinator<SimulatedAdminTransactionContext>({
      repository,
      roleRunner: mockRoleRunner,
      evidenceVerifier: new AlwaysValidEvidenceVerifier(),
    });
  });

  describe("1. Accounting Integrity & Rollback (EVII-04-D6-B6-B2-FIX)", () => {
    it("updates quota aggregate with exactly 1 affected row on valid settlement", async () => {
      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("resolved");
      const usage = repository.usages.get(`${subjectId}:${periodStart.toISOString()}`);
      expect(usage?.pendingUnits).toBe(0);
      expect(usage?.committedUnits).toBe(6);
      expect(usage?.reservedUnits).toBe(0); // untouched
    });

    it("rolls back ledger insertion when aggregate update affects 0 rows post-insertion", async () => {
      repository.shouldSimulateZeroRowsUpdated = true;

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("accounting_mismatch");
      if (result.kind === "accounting_mismatch") {
        expect(result.message).toContain("expected exactly 1 row updated");
      }

      // Proves that simulated insertion DID occur in step 1 prior to failure in step 2
      expect(repository.insertedDuringCurrentTransaction).toBe(1);

      // Proves that the rollback restored the pre-transaction state cleanly
      expect(repository.resolutions.size).toBe(0);

      // Quota usage was not modified
      const usage = repository.usages.get(`${subjectId}:${periodStart.toISOString()}`);
      expect(usage?.pendingUnits).toBe(1);
      expect(usage?.committedUnits).toBe(5);
    });

    it("rolls back when database failure occurs prior to ledger insertion", async () => {
      repository.shouldFailOnRecord = true;

      await expect(
        coordinator.resolvePolicyPending(validConsumedRequest, validPrincipal)
      ).rejects.toThrow("Simulated database write failure");

      // Verify zero insertions occurred
      expect(repository.insertedDuringCurrentTransaction).toBe(0);
      expect(repository.resolutions.size).toBe(0);
    });
  });

  describe("2. Precise PostgreSQL 23505 Unique Violation Classification", () => {
    it("classifies operation_id collision with specific conflict message", async () => {
      repository.simulatedConstraintName =
        "administrative_resolutions_operation_id_uniq";

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("conflict");
      if (result.kind === "conflict") {
        expect(result.message).toContain("operation has already been resolved");
      }
    });

    it("classifies idempotency_key collision with specific conflict message", async () => {
      repository.simulatedConstraintName =
        "administrative_resolutions_idempotency_key_uniq";

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("conflict");
      if (result.kind === "conflict") {
        expect(result.message).toContain("idempotency key has already been used");
      }
    });

    it("does NOT mask unique violations with administrative_resolutions_ prefix for unknown constraints", async () => {
      repository.simulatedConstraintName =
        "administrative_resolutions_unknown_column_uniq";

      await expect(
        coordinator.resolvePolicyPending(validConsumedRequest, validPrincipal)
      ).rejects.toThrow("administrative_resolutions_unknown_column_uniq");
    });

    it("does NOT mask 23505 error when constraint name is missing", async () => {
      const genericErr = new Error("Generic unique violation without constraint identifier");
      Object.assign(genericErr, { code: "23505" });
      repository.simulatedError = genericErr;

      await expect(
        coordinator.resolvePolicyPending(validConsumedRequest, validPrincipal)
      ).rejects.toThrow("Generic unique violation without constraint identifier");
    });

    it("identifies 23505 nested in cause and correctly handles it", async () => {
      const innerErr = new Error("Inner unique violation");
      Object.assign(innerErr, {
        code: "23505",
        constraint: "administrative_resolutions_operation_id_uniq",
      });
      repository.simulatedError = new Error("Outer transaction wrapper error", {
        cause: innerErr,
      });

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("conflict");
      if (result.kind === "conflict") {
        expect(result.message).toContain("operation has already been resolved");
      }
    });

    it("propagates non-23505 PostgreSQL errors without converting to conflict", async () => {
      const pgSerializationErr = new Error("could not serialize access due to concurrent update");
      Object.assign(pgSerializationErr, { code: "40001" });
      repository.simulatedError = pgSerializationErr;

      await expect(
        coordinator.resolvePolicyPending(validConsumedRequest, validPrincipal)
      ).rejects.toThrow("could not serialize access due to concurrent update");
    });

    it("does NOT mask unique violations from unexpected external tables and propagates error", async () => {
      repository.simulatedConstraintName = "users_email_uniq"; // Unexpected constraint

      await expect(
        coordinator.resolvePolicyPending(validConsumedRequest, validPrincipal)
      ).rejects.toThrow("users_email_uniq");
    });
  });

  describe("3. Institutional Authorization & RBAC Enforcement", () => {
    it("rejects when operator does not exist in authorization table", async () => {
      const unknownPrincipal: TrustedHermesAdminPrincipal = {
        operatorId: "op_non_existent_9988",
        identitySource: "authenticated_session",
        capabilities: ["hermes:resolve_policy_pending"],
      };

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        unknownPrincipal
      );

      expect(result.kind).toBe("unauthorized");
      if (result.kind === "unauthorized") {
        expect(result.reason).toContain("not found");
      }
      expect(repository.recordResolutionCalls).toBe(0);
    });

    it("rejects when operator status is suspended", async () => {
      repository.setOperator(operatorId, "suspended", [
        "hermes:resolve_policy_pending",
        "hermes:commercial_waiver",
      ]);

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("unauthorized");
      if (result.kind === "unauthorized") {
        expect(result.reason).toContain("suspended or inactive");
      }
      expect(repository.recordResolutionCalls).toBe(0);
    });

    it("rejects when operator lacks hermes:resolve_policy_pending capability", async () => {
      repository.setOperator(operatorId, "active", ["complaints:read"]);

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("unauthorized");
      if (result.kind === "unauthorized") {
        expect(result.reason).toContain("hermes:resolve_policy_pending");
      }
      expect(repository.recordResolutionCalls).toBe(0);
    });

    it("rejects waive_commercial when operator lacks hermes:commercial_waiver capability", async () => {
      repository.setOperator(operatorId, "active", [
        "hermes:resolve_policy_pending",
      ]);

      const result = await coordinator.resolvePolicyPending(
        validWaiverRequest,
        validPrincipal
      );

      expect(result.kind).toBe("unauthorized");
      if (result.kind === "unauthorized") {
        expect(result.reason).toContain("hermes:commercial_waiver");
      }
      expect(repository.recordResolutionCalls).toBe(0);
    });

    it("checks authorization BEFORE disclosing existing resolution (zero info leakage)", async () => {
      const firstResult = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );
      expect(firstResult.kind).toBe("resolved");

      const unauthorizedPrincipal: TrustedHermesAdminPrincipal = {
        operatorId: "op_unauthorized_88",
        identitySource: "authenticated_session",
        capabilities: [],
      };

      const secondResult = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        unauthorizedPrincipal
      );

      expect(secondResult.kind).toBe("unauthorized");
    });
  });

  describe("4. Evidence Verification & Fail-Closed Posture", () => {
    it("fails closed by default when using FailClosedHermesEvidenceVerifier", async () => {
      const prodCoordinator = new HermesAdministrativeCoordinator<SimulatedAdminTransactionContext>({
        repository,
        roleRunner: mockRoleRunner,
        evidenceVerifier: new FailClosedHermesEvidenceVerifier(),
      });

      const result = await prodCoordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("conflict");
      if (result.kind === "conflict") {
        expect(result.message).toContain("fail-closed");
      }
      expect(repository.recordResolutionCalls).toBe(0);
    });

    it("fails closed by default when evidenceVerifier is omitted from coordinator constructor", async () => {
      const defaultVerifierCoordinator = new HermesAdministrativeCoordinator<SimulatedAdminTransactionContext>({
        repository,
        roleRunner: mockRoleRunner,
      });

      const result = await defaultVerifierCoordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("conflict");
      if (result.kind === "conflict") {
        expect(result.message).toContain("fail-closed");
      }
      expect(repository.recordResolutionCalls).toBe(0);
    });

    it("rejects resolution when custom verifier rejects evidence authenticity", async () => {
      const customCoordinator = new HermesAdministrativeCoordinator<SimulatedAdminTransactionContext>({
        repository,
        roleRunner: mockRoleRunner,
        evidenceVerifier: new RejectingEvidenceVerifier("Anthropic request id invalid"),
      });

      const result = await customCoordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("conflict");
      if (result.kind === "conflict") {
        expect(result.message).toContain("Anthropic request id invalid");
      }
      expect(repository.recordResolutionCalls).toBe(0);
    });
  });

  describe("5. Technical State & Operation Eligibility", () => {
    it("rejects when target operation does not exist", async () => {
      const nonExistentRequest = {
        ...validConsumedRequest,
        operationId: "00000000-0000-0000-0000-000000000000",
      };

      const result = await coordinator.resolvePolicyPending(
        nonExistentRequest,
        validPrincipal
      );

      expect(result.kind).toBe("operation_not_found");
      expect(repository.recordResolutionCalls).toBe(0);
    });

    it("rejects when operation status is completed_success (not outcome_unknown)", async () => {
      repository.setOperation({
        id: opId,
        subjectId,
        status: "completed_success",
        userQuotaStatus: "committed",
        platformCostStatus: "assumed_incurred",
        units: 1,
        quotaPeriodStart: periodStart,
        quotaPeriodEnd: periodEnd,
      });

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("invalid_state");
      if (result.kind === "invalid_state") {
        expect(result.currentStatus).toBe("completed_success");
      }
      expect(repository.recordResolutionCalls).toBe(0);
    });

    it("rejects when operation quota status is not policy_pending", async () => {
      repository.setOperation({
        id: opId,
        subjectId,
        status: "outcome_unknown",
        userQuotaStatus: "released",
        platformCostStatus: "indeterminate",
        units: 1,
        quotaPeriodStart: periodStart,
        quotaPeriodEnd: periodEnd,
      });

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("invalid_state");
      if (result.kind === "invalid_state") {
        expect(result.currentQuotaStatus).toBe("released");
      }
      expect(repository.recordResolutionCalls).toBe(0);
    });

    it("strictly preserves technical operation immutability (zero changes to operation)", async () => {
      const opBefore = repository.operations.get(opId);
      expect(opBefore).toBeDefined();

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );
      expect(result.kind).toBe("resolved");

      const opAfter = repository.operations.get(opId);
      expect(opAfter).toEqual(opBefore);
      expect(opAfter?.status).toBe("outcome_unknown");
      expect(opAfter?.userQuotaStatus).toBe("policy_pending");
      expect(opAfter?.platformCostStatus).toBe("indeterminate");
    });
  });

  describe("6. First Resolution & Accounting Settlements", () => {
    it("settles confirm_consumed: pending -1, committed +1, resulting_cost = assumed_incurred", async () => {
      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("resolved");
      if (result.kind === "resolved") {
        expect(result.decision).toBe("confirm_consumed");
        expect(result.units).toBe(1);
        expect(result.deltaPendingUnits).toBe(-1);
        expect(result.deltaCommittedUnits).toBe(1);
        expect(result.resultingCostAssessment).toBe("assumed_incurred");
      }

      const usage = repository.usages.get(`${subjectId}:${periodStart.toISOString()}`);
      expect(usage?.pendingUnits).toBe(0);
      expect(usage?.committedUnits).toBe(6);
      expect(usage?.reservedUnits).toBe(0);
    });

    it("settles confirm_unconsumed: pending -1, committed +0, resulting_cost = none", async () => {
      const result = await coordinator.resolvePolicyPending(
        validUnconsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("resolved");
      if (result.kind === "resolved") {
        expect(result.decision).toBe("confirm_unconsumed");
        expect(result.units).toBe(1);
        expect(result.deltaPendingUnits).toBe(-1);
        expect(result.deltaCommittedUnits).toBe(0);
        expect(result.resultingCostAssessment).toBe("none");
      }

      const usage = repository.usages.get(`${subjectId}:${periodStart.toISOString()}`);
      expect(usage?.pendingUnits).toBe(0);
      expect(usage?.committedUnits).toBe(5);
    });

    it("settles waive_commercial: pending -1, committed +0, resulting_cost = indeterminate_waived", async () => {
      const result = await coordinator.resolvePolicyPending(
        validWaiverRequest,
        validPrincipal
      );

      expect(result.kind).toBe("resolved");
      if (result.kind === "resolved") {
        expect(result.decision).toBe("waive_commercial");
        expect(result.units).toBe(1);
        expect(result.deltaPendingUnits).toBe(-1);
        expect(result.deltaCommittedUnits).toBe(0);
        expect(result.resultingCostAssessment).toBe("indeterminate_waived");
      }

      const usage = repository.usages.get(`${subjectId}:${periodStart.toISOString()}`);
      expect(usage?.pendingUnits).toBe(0);
      expect(usage?.committedUnits).toBe(5);
    });

    it("multi-unit settlement correctly multiplies pending and committed deltas", async () => {
      repository.setOperation({
        id: opId,
        subjectId,
        status: "outcome_unknown",
        userQuotaStatus: "policy_pending",
        platformCostStatus: "indeterminate",
        units: 3,
        quotaPeriodStart: periodStart,
        quotaPeriodEnd: periodEnd,
      });

      repository.setUsage({
        subjectId,
        periodStart,
        periodEnd,
        reservedUnits: 0,
        committedUnits: 10,
        pendingUnits: 3,
      });

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("resolved");
      if (result.kind === "resolved") {
        expect(result.units).toBe(3);
        expect(result.deltaPendingUnits).toBe(-3);
        expect(result.deltaCommittedUnits).toBe(3);
      }

      const usage = repository.usages.get(`${subjectId}:${periodStart.toISOString()}`);
      expect(usage?.pendingUnits).toBe(0);
      expect(usage?.committedUnits).toBe(13);
    });
  });

  describe("7. Idempotency & Conflict Controls", () => {
    it("returns already_resolved on identical retry without re-mutating quota", async () => {
      const first = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );
      expect(first.kind).toBe("resolved");
      expect(repository.recordResolutionCalls).toBe(1);

      const second = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );
      expect(second.kind).toBe("already_resolved");
      if (second.kind === "already_resolved" && first.kind === "resolved") {
        expect(second.resolutionId).toBe(first.resolutionId);
        expect(second.decision).toBe("confirm_consumed");
      }

      expect(repository.recordResolutionCalls).toBe(1);
    });

    it("rejects with conflict when idempotency key is reused with different payload (fingerprint mismatch)", async () => {
      const first = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );
      expect(first.kind).toBe("resolved");

      const conflictingRequest = {
        ...validConsumedRequest,
        reason: "Completely different reason attempting to alter recorded evidence.",
      };

      const second = await coordinator.resolvePolicyPending(
        conflictingRequest,
        validPrincipal
      );

      expect(second.kind).toBe("conflict");
      if (second.kind === "conflict") {
        expect(second.message).toContain("fingerprint mismatch");
      }
    });

    it("rejects with conflict when idempotency key is reused for a different operation ID", async () => {
      const first = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );
      expect(first.kind).toBe("resolved");

      const differentOpRequest = {
        ...validConsumedRequest,
        operationId: "b4b3e6c0-7b24-4f9e-9d2a-8d1e2f3a4b5c",
      };

      const second = await coordinator.resolvePolicyPending(
        differentOpRequest,
        validPrincipal
      );

      expect(second.kind).toBe("conflict");
      if (second.kind === "conflict") {
        expect(second.message).toContain("different operation ID");
      }
    });

    it("rejects with conflict when operation was already resolved under a different idempotency key", async () => {
      const first = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );
      expect(first.kind).toBe("resolved");

      const differentKeyRequest = {
        ...validConsumedRequest,
        idempotencyKey: "completely_different_key_998844",
      };

      const second = await coordinator.resolvePolicyPending(
        differentKeyRequest,
        validPrincipal
      );

      expect(second.kind).toBe("conflict");
      if (second.kind === "conflict") {
        expect(second.message).toContain("already been administratively resolved");
      }
    });
  });

  describe("8. Accounting Guardrails & Historical Period Preservation", () => {
    it("rejects with accounting_mismatch when quota usage row does not exist for operation period", async () => {
      repository.usages.clear();

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("accounting_mismatch");
      if (result.kind === "accounting_mismatch") {
        expect(result.message).toContain("not found for the operation's period");
      }
      expect(repository.recordResolutionCalls).toBe(0);
    });

    it("rejects with accounting_mismatch when pendingUnits is less than operation units", async () => {
      repository.setUsage({
        subjectId,
        periodStart,
        periodEnd,
        reservedUnits: 0,
        committedUnits: 5,
        pendingUnits: 0,
      });

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );

      expect(result.kind).toBe("accounting_mismatch");
      if (result.kind === "accounting_mismatch") {
        expect(result.message).toContain("Insufficient pending units");
      }
      expect(repository.recordResolutionCalls).toBe(0);
    });

    it("affects ONLY the operation's original historical period, never adjacent periods", async () => {
      const nextMonthStart = new Date("2026-12-01T00:00:00.000Z");
      const nextMonthEnd = new Date("2027-01-01T00:00:00.000Z");

      repository.setUsage({
        subjectId,
        periodStart: nextMonthStart,
        periodEnd: nextMonthEnd,
        reservedUnits: 0,
        committedUnits: 0,
        pendingUnits: 0,
      });

      const result = await coordinator.resolvePolicyPending(
        validConsumedRequest,
        validPrincipal
      );
      expect(result.kind).toBe("resolved");

      const historicalUsage = repository.usages.get(`${subjectId}:${periodStart.toISOString()}`);
      expect(historicalUsage?.pendingUnits).toBe(0);
      expect(historicalUsage?.committedUnits).toBe(6);

      const nextMonthUsage = repository.usages.get(`${subjectId}:${nextMonthStart.toISOString()}`);
      expect(nextMonthUsage?.pendingUnits).toBe(0);
      expect(nextMonthUsage?.committedUnits).toBe(0);
    });
  });

  describe("9. PostgreSQL Admin Database Config, Factory & Isolation", () => {
    it("fails closed when DATABASE_HERMES_CONTROL_ADMIN_URL is missing", () => {
      expect(() => readHermesControlAdminDatabaseConfig({})).toThrowError(
        "hermes_control_admin_database_configuration_missing"
      );
    });

    it("throws when DATABASE_HERMES_CONTROL_ADMIN_URL is malformed", () => {
      expect(() =>
        readHermesControlAdminDatabaseConfig({
          DATABASE_HERMES_CONTROL_ADMIN_URL: "invalid_url",
        })
      ).toThrowError("hermes_control_admin_database_configuration_invalid");
    });

    it("fails closed when ordinary DATABASE_HERMES_CONTROL_URL is present but ADMIN is missing (zero fallback)", () => {
      expect(() =>
        readHermesControlAdminDatabaseConfig({
          DATABASE_HERMES_CONTROL_URL:
            "postgresql://hermes_control_login:pwd@host:6543/postgres",
        })
      ).toThrowError("hermes_control_admin_database_configuration_missing");
    });

    it("returns valid admin config when DATABASE_HERMES_CONTROL_ADMIN_URL is provided", () => {
      const adminUrl =
        "postgresql://hermes_admin_login:secret@aws-0-sa-east-1.pooler.supabase.com:6543/postgres";
      const config = readHermesControlAdminDatabaseConfig({
        DATABASE_HERMES_CONTROL_ADMIN_URL: adminUrl,
      });
      expect(config.url).toBe(adminUrl);
      expect(config.maxConnections).toBe(1);
      expect(config.prepare).toBe(false);
    });

    it("HermesAdministrativeCoordinator.create static factory instantiates cleanly", () => {
      const fakeDb: HermesControlAdminDatabaseScope = {
        async transaction<T>(): Promise<T> {
          throw new Error("uninvoked_in_factory_test");
        },
      };
      // Production factory creates HermesAdministrativeCoordinator with PostgresAdminTransactionContext
      const prodCoordinator = HermesAdministrativeCoordinator.create(fakeDb);
      expect(prodCoordinator).toBeInstanceOf(HermesAdministrativeCoordinator);
    });

    it("createPostgresAdminRoleRunner creates an executable runner function", () => {
      const fakeDb: HermesControlAdminDatabaseScope = {
        async transaction<T>(): Promise<T> {
          throw new Error("uninvoked_in_factory_test");
        },
      };
      const runner = createPostgresAdminRoleRunner(fakeDb);
      expect(typeof runner).toBe("function");
    });
  });
});
