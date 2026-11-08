import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  HERMES_ADMIN_DECISIONS,
  HERMES_EVIDENCE_TYPES,
  HERMES_RESULTING_COST_ASSESSMENTS,
  resolvePolicyPendingRequestSchema,
  computeAccountingDelta,
  computeResolutionRequestFingerprint,
  canonicalJsonStringify,
  extractEvidenceReference,
  getResultingCostAssessment,
  type ConfirmConsumedRequest,
  type ConfirmUnconsumedRequest,
  type WaiveCommercialRequest,
} from "@/lib/hermes/control/hermes-administrative-contracts";
import { administrativeResolutions } from "@/database/schema/hermes-control";

describe("Hermes Administrative Resolution Contracts (EVII-04-D6-B6-B1-FIX)", () => {
  const validOpId = "4a7896df-8168-4942-b9cf-2cec0092ed84";
  const validIdempotencyKey = "admin_res_test_key_1234567890";
  const validReason = "Official provider usage confirmed via OpenAI billing reconciliation report #88412";

  describe("Enum constants", () => {
    it("exports exact canonical decisions", () => {
      expect(HERMES_ADMIN_DECISIONS).toEqual([
        "confirm_consumed",
        "confirm_unconsumed",
        "waive_commercial",
      ]);
    });

    it("exports exact canonical evidence types", () => {
      expect(HERMES_EVIDENCE_TYPES).toEqual([
        "provider_usage_report",
        "gateway_rejection_proof",
        "institutional_waiver_proof",
      ]);
    });

    it("exports exact canonical resulting cost assessments", () => {
      expect(HERMES_RESULTING_COST_ASSESSMENTS).toEqual([
        "assumed_incurred",
        "none",
        "indeterminate_waived",
      ]);
    });
  });

  describe("Decision-to-Evidence Strict Binding", () => {
    it("validates confirm_consumed with valid provider_usage_report", () => {
      const payload: ConfirmConsumedRequest = {
        operationId: validOpId,
        idempotencyKey: validIdempotencyKey,
        decision: "confirm_consumed",
        evidence: {
          kind: "provider_usage_report",
          provider: "openai",
          externalRequestId: "req_openai_9988776655443322",
          reportedAt: "2026-11-08T14:30:00.000Z",
          totalTokensReported: 1420,
          billingReference: "inv_2026_nov_batch_44",
        },
        reason: validReason,
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(true);
    });

    it("rejects confirm_consumed when paired with gateway_rejection_proof", () => {
      const payload = {
        operationId: validOpId,
        idempotencyKey: validIdempotencyKey,
        decision: "confirm_consumed",
        evidence: {
          kind: "gateway_rejection_proof",
          gatewayNode: "buholex-egress-01",
          attemptedAt: "2026-11-08T14:30:00.000Z",
          httpStatusCode: 502,
          failureClassification: "pre_egress_connection_refused",
          gatewayTraceId: "trace_gateway_0011223344",
        },
        reason: validReason,
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(false);
    });

    it("rejects confirm_consumed when paired with institutional_waiver_proof", () => {
      const payload = {
        operationId: validOpId,
        idempotencyKey: validIdempotencyKey,
        decision: "confirm_consumed",
        evidence: {
          kind: "institutional_waiver_proof",
          policyCategory: "goodwill_customer_service",
          ticketReference: "TICK-88412",
          authorizingExecutive: "Director of Legal Ops",
          waiverJustification: "Special discretionary commercial consideration approved by legal board",
        },
        reason: validReason,
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(false);
    });

    it("validates confirm_unconsumed with valid gateway_rejection_proof", () => {
      const payload: ConfirmUnconsumedRequest = {
        operationId: validOpId,
        idempotencyKey: validIdempotencyKey,
        decision: "confirm_unconsumed",
        evidence: {
          kind: "gateway_rejection_proof",
          gatewayNode: "buholex-edge-sa-east",
          attemptedAt: "2026-11-08T14:31:00.000Z",
          httpStatusCode: 502,
          failureClassification: "pre_egress_connection_refused",
          gatewayTraceId: "trace_edge_sa_889900",
        },
        reason: "Gateway connection refused prior to packet egress; 0 external bytes sent.",
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(true);
    });

    it("rejects confirm_unconsumed when classification is a generic gateway timeout", () => {
      const payload = {
        operationId: validOpId,
        idempotencyKey: validIdempotencyKey,
        decision: "confirm_unconsumed",
        evidence: {
          kind: "gateway_rejection_proof",
          gatewayNode: "buholex-edge-sa-east",
          attemptedAt: "2026-11-08T14:31:00.000Z",
          httpStatusCode: 504,
          failureClassification: "gateway_timeout_pre_headers", // REJECTED: generic timeout is not proof
          gatewayTraceId: "trace_edge_sa_889900",
        },
        reason: "Attempting to claim unconsumed based on generic response timeout",
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(false);
    });

    it("rejects confirm_unconsumed when paired with provider_usage_report", () => {
      const payload = {
        operationId: validOpId,
        idempotencyKey: validIdempotencyKey,
        decision: "confirm_unconsumed",
        evidence: {
          kind: "provider_usage_report",
          provider: "openai",
          externalRequestId: "req_openai_9988776655443322",
          reportedAt: "2026-11-08T14:30:00.000Z",
          totalTokensReported: 1420,
          billingReference: "inv_2026_nov_batch_44",
        },
        reason: "Attempting to confirm unconsumed with consumed evidence",
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(false);
    });

    it("validates waive_commercial with valid institutional_waiver_proof", () => {
      const payload: WaiveCommercialRequest = {
        operationId: validOpId,
        idempotencyKey: validIdempotencyKey,
        decision: "waive_commercial",
        evidence: {
          kind: "institutional_waiver_proof",
          policyCategory: "platform_incident_concession",
          ticketReference: "INC-2026-11-08-01",
          incidentId: "INC-9912",
          authorizingExecutive: "Chief Technology Officer",
          waiverJustification: "Infrastructure failure during provider timeout; approved customer concession.",
        },
        reason: "Approved commercial concession for degraded user experience during network glitch.",
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(true);
    });

    it("rejects waive_commercial when justification is too short", () => {
      const payload = {
        operationId: validOpId,
        idempotencyKey: validIdempotencyKey,
        decision: "waive_commercial",
        evidence: {
          kind: "institutional_waiver_proof",
          policyCategory: "platform_incident_concession",
          ticketReference: "INC-2026",
          authorizingExecutive: "CTO",
          waiverJustification: "Too short", // < 20 chars
        },
        reason: "Reason is long enough but justification inside evidence is too short.",
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(false);
    });

    it("rejects requests with reason shorter than 20 characters", () => {
      const payload = {
        operationId: validOpId,
        idempotencyKey: validIdempotencyKey,
        decision: "confirm_consumed",
        evidence: {
          kind: "provider_usage_report",
          provider: "openai",
          externalRequestId: "req_openai_9988776655443322",
          reportedAt: "2026-11-08T14:30:00.000Z",
          totalTokensReported: 100,
          billingReference: "inv_batch_44",
        },
        reason: "Too short reason", // 16 chars < 20
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(false);
    });

    it("rejects requests with invalid UUID operationId", () => {
      const payload = {
        operationId: "not-a-valid-uuid",
        idempotencyKey: validIdempotencyKey,
        decision: "confirm_consumed",
        evidence: {
          kind: "provider_usage_report",
          provider: "openai",
          externalRequestId: "req_openai_9988776655443322",
          reportedAt: "2026-11-08T14:30:00.000Z",
          totalTokensReported: 100,
          billingReference: "inv_batch_44",
        },
        reason: validReason,
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(false);
    });

    it("rejects requests with idempotencyKey shorter than 16 characters", () => {
      const payload = {
        operationId: validOpId,
        idempotencyKey: "short_key",
        decision: "confirm_consumed",
        evidence: {
          kind: "provider_usage_report",
          provider: "openai",
          externalRequestId: "req_openai_9988776655443322",
          reportedAt: "2026-11-08T14:30:00.000Z",
          totalTokensReported: 100,
          billingReference: "inv_batch_44",
        },
        reason: validReason,
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(false);
    });
  });

  describe("Strict Validation (Rejection of Unknown Properties)", () => {
    it("rejects unrecognized properties in request object", () => {
      const payload = {
        operationId: validOpId,
        idempotencyKey: validIdempotencyKey,
        decision: "confirm_consumed",
        evidence: {
          kind: "provider_usage_report",
          provider: "openai",
          externalRequestId: "req_openai_9988776655443322",
          reportedAt: "2026-11-08T14:30:00.000Z",
          totalTokensReported: 1420,
          billingReference: "inv_2026_nov_batch_44",
        },
        reason: validReason,
        unexpectedTopLevelProp: "malicious_injection",
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(false);
    });

    it("rejects unrecognized properties in evidence object", () => {
      const payload = {
        operationId: validOpId,
        idempotencyKey: validIdempotencyKey,
        decision: "confirm_consumed",
        evidence: {
          kind: "provider_usage_report",
          provider: "openai",
          externalRequestId: "req_openai_9988776655443322",
          reportedAt: "2026-11-08T14:30:00.000Z",
          totalTokensReported: 1420,
          billingReference: "inv_2026_nov_batch_44",
          unexpectedNestedProp: "secret_or_junk",
        },
        reason: validReason,
      };

      const result = resolvePolicyPendingRequestSchema.safeParse(payload);
      expect(result.success).toBe(false);
    });
  });

  describe("Deterministic Recursive Canonical Serializer", () => {
    it("serializes nested objects with sorted keys at all levels", () => {
      const obj1 = {
        z: 1,
        a: {
          y: 2,
          b: 3,
        },
      };
      const obj2 = {
        a: {
          b: 3,
          y: 2,
        },
        z: 1,
      };

      expect(canonicalJsonStringify(obj1)).toBe('{"a":{"b":3,"y":2},"z":1}');
      expect(canonicalJsonStringify(obj1)).toBe(canonicalJsonStringify(obj2));
    });

    it("handles primitives, arrays, nulls, booleans and zero cleanly", () => {
      expect(canonicalJsonStringify(null)).toBe("null");
      expect(canonicalJsonStringify("hello")).toBe('"hello"');
      expect(canonicalJsonStringify(42)).toBe("42");
      expect(canonicalJsonStringify(0)).toBe("0");
      expect(canonicalJsonStringify(true)).toBe("true");
      expect(canonicalJsonStringify(false)).toBe("false");
      expect(canonicalJsonStringify([3, 1, 2])).toBe("[3,1,2]");
    });

    it("serializes nested objects inside arrays deterministically", () => {
      const arr = [
        { z: 10, a: "first" },
        { d: true, c: null },
      ];
      expect(canonicalJsonStringify(arr)).toBe(
        '[{"a":"first","z":10},{"c":null,"d":true}]'
      );
    });

    it("is pure and does not mutate input objects", () => {
      const input = { b: 2, a: 1 };
      const originalKeys = Object.keys(input);
      canonicalJsonStringify(input);
      expect(Object.keys(input)).toEqual(originalKeys);
    });
  });

  describe("Cryptographic Fingerprint Sensitivity to Nested Evidence Mutations", () => {
    const baseRequest: ConfirmConsumedRequest = {
      operationId: validOpId,
      idempotencyKey: validIdempotencyKey,
      decision: "confirm_consumed",
      evidence: {
        kind: "provider_usage_report",
        provider: "openai",
        externalRequestId: "req_openai_9988776655443322",
        reportedAt: "2026-11-08T14:30:00.000Z",
        totalTokensReported: 1420,
        billingReference: "inv_2026_nov_batch_44",
      },
      reason: validReason,
    };

    const baseUnconsumedRequest: ConfirmUnconsumedRequest = {
      operationId: validOpId,
      idempotencyKey: validIdempotencyKey,
      decision: "confirm_unconsumed",
      evidence: {
        kind: "gateway_rejection_proof",
        gatewayNode: "buholex-edge-01",
        attemptedAt: "2026-11-08T14:30:00.000Z",
        httpStatusCode: 502,
        failureClassification: "pre_egress_connection_refused",
        gatewayTraceId: "trace_gw_12345678",
      },
      reason: validReason,
    };

    const baseWaiverRequest: WaiveCommercialRequest = {
      operationId: validOpId,
      idempotencyKey: validIdempotencyKey,
      decision: "waive_commercial",
      evidence: {
        kind: "institutional_waiver_proof",
        policyCategory: "goodwill_customer_service",
        ticketReference: "TICK-9900",
        authorizingExecutive: "Executive Officer",
        waiverJustification: "Special discretionary commercial consideration approved by legal board",
      },
      reason: validReason,
    };

    const baseFp = computeResolutionRequestFingerprint(baseRequest);

    it("1. changes fingerprint when externalRequestId is mutated", () => {
      const mutated = {
        ...baseRequest,
        evidence: { ...baseRequest.evidence, externalRequestId: "req_openai_DIFFERENT_9988" },
      };
      expect(computeResolutionRequestFingerprint(mutated)).not.toBe(baseFp);
    });

    it("2. changes fingerprint when billingReference is mutated", () => {
      const mutated = {
        ...baseRequest,
        evidence: { ...baseRequest.evidence, billingReference: "inv_DIFFERENT_batch" },
      };
      expect(computeResolutionRequestFingerprint(mutated)).not.toBe(baseFp);
    });

    it("3. changes fingerprint when totalTokensReported is mutated", () => {
      const mutated = {
        ...baseRequest,
        evidence: { ...baseRequest.evidence, totalTokensReported: 9999 },
      };
      expect(computeResolutionRequestFingerprint(mutated)).not.toBe(baseFp);
    });

    it("4. changes fingerprint when reportedAt is mutated", () => {
      const mutated = {
        ...baseRequest,
        evidence: { ...baseRequest.evidence, reportedAt: "2026-11-08T15:00:00.000Z" },
      };
      expect(computeResolutionRequestFingerprint(mutated)).not.toBe(baseFp);
    });

    it("5. changes fingerprint when gatewayTraceId is mutated (unconsumed)", () => {
      const fpUnconsumed = computeResolutionRequestFingerprint(baseUnconsumedRequest);
      const mutated = {
        ...baseUnconsumedRequest,
        evidence: { ...baseUnconsumedRequest.evidence, gatewayTraceId: "trace_DIFFERENT_99" },
      };
      expect(computeResolutionRequestFingerprint(mutated)).not.toBe(fpUnconsumed);
    });

    it("6. changes fingerprint when failureClassification is mutated (unconsumed)", () => {
      const fpUnconsumed = computeResolutionRequestFingerprint(baseUnconsumedRequest);
      const mutated: ConfirmUnconsumedRequest = {
        ...baseUnconsumedRequest,
        evidence: {
          ...baseUnconsumedRequest.evidence,
          failureClassification: "pre_egress_dns_failure",
        },
      };
      expect(computeResolutionRequestFingerprint(mutated)).not.toBe(fpUnconsumed);
    });

    it("7. changes fingerprint when ticketReference is mutated (waiver)", () => {
      const fpWaiver = computeResolutionRequestFingerprint(baseWaiverRequest);
      const mutated = {
        ...baseWaiverRequest,
        evidence: { ...baseWaiverRequest.evidence, ticketReference: "TICK-DIFFERENT" },
      };
      expect(computeResolutionRequestFingerprint(mutated)).not.toBe(fpWaiver);
    });

    it("8. changes fingerprint when waiverJustification is mutated (waiver)", () => {
      const fpWaiver = computeResolutionRequestFingerprint(baseWaiverRequest);
      const mutated = {
        ...baseWaiverRequest,
        evidence: { ...baseWaiverRequest.evidence, waiverJustification: "Completely different justification text approved." },
      };
      expect(computeResolutionRequestFingerprint(mutated)).not.toBe(fpWaiver);
    });

    it("9. changes fingerprint when reason is mutated", () => {
      const mutated = {
        ...baseRequest,
        reason: "Different reason that exceeds twenty characters in length.",
      };
      expect(computeResolutionRequestFingerprint(mutated)).not.toBe(baseFp);
    });

    it("10. changes fingerprint when decision changes", () => {
      const fpConsumed = computeResolutionRequestFingerprint(baseRequest);
      const fpUnconsumed = computeResolutionRequestFingerprint(baseUnconsumedRequest);
      expect(fpConsumed).not.toBe(fpUnconsumed);
    });

    it("produces identical fingerprint when object keys are in different order", () => {
      const reorderedEvidence = {
        totalTokensReported: 1420,
        billingReference: "inv_2026_nov_batch_44",
        provider: "openai" as const,
        reportedAt: "2026-11-08T14:30:00.000Z",
        kind: "provider_usage_report" as const,
        externalRequestId: "req_openai_9988776655443322",
      };

      const reorderedRequest = {
        reason: validReason,
        idempotencyKey: validIdempotencyKey,
        evidence: reorderedEvidence,
        decision: "confirm_consumed" as const,
        operationId: validOpId,
      };

      expect(computeResolutionRequestFingerprint(reorderedRequest)).toBe(baseFp);
    });

    it("does not change fingerprint if ONLY idempotencyKey changes", () => {
      const requestWithDifferentKey = {
        ...baseRequest,
        idempotencyKey: "completely_different_key_998877665544",
      };
      expect(computeResolutionRequestFingerprint(requestWithDifferentKey)).toBe(baseFp);
    });
  });

  describe("Accounting Delta Calculation", () => {
    it("computes exact deltas for confirm_consumed", () => {
      const delta1 = computeAccountingDelta("confirm_consumed", 1);
      expect(delta1).toEqual({ deltaPendingUnits: -1, deltaCommittedUnits: 1 });

      const delta5 = computeAccountingDelta("confirm_consumed", 5);
      expect(delta5).toEqual({ deltaPendingUnits: -5, deltaCommittedUnits: 5 });
    });

    it("computes exact deltas for confirm_unconsumed (zero committed)", () => {
      const delta1 = computeAccountingDelta("confirm_unconsumed", 1);
      expect(delta1).toEqual({ deltaPendingUnits: -1, deltaCommittedUnits: 0 });

      const delta3 = computeAccountingDelta("confirm_unconsumed", 3);
      expect(delta3).toEqual({ deltaPendingUnits: -3, deltaCommittedUnits: 0 });
    });

    it("computes exact deltas for waive_commercial (zero committed)", () => {
      const delta1 = computeAccountingDelta("waive_commercial", 1);
      expect(delta1).toEqual({ deltaPendingUnits: -1, deltaCommittedUnits: 0 });

      const delta4 = computeAccountingDelta("waive_commercial", 4);
      expect(delta4).toEqual({ deltaPendingUnits: -4, deltaCommittedUnits: 0 });
    });

    it("throws on invalid units (zero, negative, float)", () => {
      expect(() => computeAccountingDelta("confirm_consumed", 0)).toThrow();
      expect(() => computeAccountingDelta("confirm_consumed", -1)).toThrow();
      expect(() => computeAccountingDelta("confirm_consumed", 1.5)).toThrow();
    });
  });

  describe("Cost Assessment Mapping", () => {
    it("maps confirm_consumed to assumed_incurred", () => {
      expect(getResultingCostAssessment("confirm_consumed")).toBe("assumed_incurred");
    });

    it("maps confirm_unconsumed to none", () => {
      expect(getResultingCostAssessment("confirm_unconsumed")).toBe("none");
    });

    it("maps waive_commercial to indeterminate_waived", () => {
      expect(getResultingCostAssessment("waive_commercial")).toBe("indeterminate_waived");
    });
  });

  describe("Evidence Reference Extraction", () => {
    it("extracts provider and externalRequestId for provider_usage_report", () => {
      const ref = extractEvidenceReference({
        kind: "provider_usage_report",
        provider: "anthropic",
        externalRequestId: "msg_anthropic_12345",
        reportedAt: "2026-11-08T14:00:00.000Z",
        totalTokensReported: 500,
        billingReference: "ref_nov",
      });
      expect(ref).toBe("anthropic:msg_anthropic_12345");
    });

    it("extracts gatewayNode and traceId for gateway_rejection_proof", () => {
      const ref = extractEvidenceReference({
        kind: "gateway_rejection_proof",
        gatewayNode: "node-iad1",
        attemptedAt: "2026-11-08T14:00:00.000Z",
        httpStatusCode: 502,
        failureClassification: "pre_egress_connection_refused",
        gatewayTraceId: "trace-9988",
      });
      expect(ref).toBe("node-iad1:trace-9988");
    });

    it("extracts policyCategory and ticketReference for institutional_waiver_proof", () => {
      const ref = extractEvidenceReference({
        kind: "institutional_waiver_proof",
        policyCategory: "goodwill_customer_service",
        ticketReference: "CS-4411",
        authorizingExecutive: "Executive",
        waiverJustification: "Approved concession due to user inconvenience on platform.",
      });
      expect(ref).toBe("goodwill_customer_service:CS-4411");
    });
  });

  describe("Database Migration 0056 & Drizzle Schema Alignment", () => {
    it("migration file 0056 exists on disk and enforces strict privilege isolation and immutability", () => {
      const migrationPath = path.resolve(
        process.cwd(),
        "database/migrations/0056_hermes_administrative_resolutions.sql"
      );
      expect(fs.existsSync(migrationPath)).toBe(true);
      const content = fs.readFileSync(migrationPath, "utf8");
      expect(content.length).toBeGreaterThan(500);
      expect(content).toContain('CREATE TABLE IF NOT EXISTS "hermes_control"."administrative_resolutions"');
      expect(content).toContain('CREATE ROLE hermes_control_admin_runtime NOLOGIN NOINHERIT');
      expect(content).not.toContain('CREATE ROLE hermes_control_admin_login LOGIN');
      // EVII-04-D6-B6-B1-SEC: Strict isolation: ordinary runtime login must NOT inherit admin role
      expect(content).not.toContain('GRANT hermes_control_admin_runtime TO hermes_control_login');
      // EVII-04-D6-B6-B1-SEC: Immutability: analysis_operations is strictly SELECT only, zero UPDATE
      expect(content).toContain('GRANT SELECT ON TABLE "hermes_control"."analysis_operations" TO hermes_control_admin_runtime');
      expect(content).not.toContain('UPDATE (updated_at) ON TABLE "hermes_control"."analysis_operations"');
      expect(content).toContain('GRANT SELECT, INSERT ON TABLE "hermes_control"."administrative_resolutions"');
      expect(content).toContain('CONSTRAINT "administrative_resolutions_cost_decision_match"');
    });

    it("journal meta includes 0056 entry with idx 56", () => {
      const journalPath = path.resolve(
        process.cwd(),
        "database/migrations/meta/_journal.json"
      );
      const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
      const entry56 = journal.entries.find(
        (e: { tag: string }) => e.tag === "0056_hermes_administrative_resolutions"
      );
      expect(entry56).toBeDefined();
      expect(entry56.idx).toBe(56);
      expect(entry56.breakpoints).toBe(true);
    });

    it("Drizzle administrativeResolutions table definition matches migration structure", () => {
      expect(administrativeResolutions).toBeDefined();
      expect(administrativeResolutions.id).toBeDefined();
      expect(administrativeResolutions.operationId).toBeDefined();
      expect(administrativeResolutions.subjectId).toBeDefined();
      expect(administrativeResolutions.quotaPeriodStart).toBeDefined();
      expect(administrativeResolutions.quotaPeriodEnd).toBeDefined();
      expect(administrativeResolutions.operatorId).toBeDefined();
      expect(administrativeResolutions.idempotencyKey).toBeDefined();
      expect(administrativeResolutions.requestFingerprint).toBeDefined();
      expect(administrativeResolutions.decision).toBeDefined();
      expect(administrativeResolutions.evidenceType).toBeDefined();
      expect(administrativeResolutions.evidenceReference).toBeDefined();
      expect(administrativeResolutions.evidencePayload).toBeDefined();
      expect(administrativeResolutions.reason).toBeDefined();
      expect(administrativeResolutions.units).toBeDefined();
      expect(administrativeResolutions.deltaPendingUnits).toBeDefined();
      expect(administrativeResolutions.deltaCommittedUnits).toBeDefined();
      expect(administrativeResolutions.resultingCostAssessment).toBeDefined();
      expect(administrativeResolutions.resolvedAt).toBeDefined();
    });
  });
});
