/**
 * Hermes Administrative Resolution Contracts, Types & Zod Schemas
 * Governing: EVII-04-D6-B6-A.1 / EVII-04-D6-B6-B1-FIX
 * Phase: D6-B6-B1-FIX
 *
 * Strict, pure domain definitions for authorized manual liquidation of
 * ambiguous 'policy_pending' operations without mutating technical execution history.
 * Canonical recursive JSON stringification for deterministic fingerprinting.
 * Strict Zod validation prohibiting unrecognized properties.
 * Zero unsafe casts, zero external database calls.
 */

import { z } from "zod";
import crypto from "node:crypto";

/**
 * Permissible commercial resolution decisions for ambiguous policy_pending operations.
 */
export const HERMES_ADMIN_DECISIONS = [
  "confirm_consumed",
  "confirm_unconsumed",
  "waive_commercial",
] as const;

export type HermesAdminDecision = (typeof HERMES_ADMIN_DECISIONS)[number];

export const hermesAdminDecisionSchema = z.enum(HERMES_ADMIN_DECISIONS);

/**
 * Admissible evidence types strictly bound to specific resolution decisions.
 */
export const HERMES_EVIDENCE_TYPES = [
  "provider_usage_report",
  "gateway_rejection_proof",
  "institutional_waiver_proof",
] as const;

export type HermesEvidenceType = (typeof HERMES_EVIDENCE_TYPES)[number];

export const hermesEvidenceTypeSchema = z.enum(HERMES_EVIDENCE_TYPES);

/**
 * Resulting cost assessments tracked in the administrative resolutions ledger.
 */
export const HERMES_RESULTING_COST_ASSESSMENTS = [
  "assumed_incurred",
  "none",
  "indeterminate_waived",
] as const;

export type HermesResultingCostAssessment =
  (typeof HERMES_RESULTING_COST_ASSESSMENTS)[number];

export const hermesResultingCostAssessmentSchema = z.enum(
  HERMES_RESULTING_COST_ASSESSMENTS
);

/**
 * 1. Evidence of Confirmed External Provider Consumption
 * Required exclusively for 'confirm_consumed'.
 * Strict object validation rejects unknown or extraneous properties.
 */
export const providerUsageReportEvidenceSchema = z
  .object({
    kind: z.literal("provider_usage_report"),
    provider: z.enum(["openai", "anthropic", "google"]),
    externalRequestId: z.string().trim().min(5).max(128),
    reportedAt: z.string().datetime(),
    totalTokensReported: z.number().int().nonnegative(),
    billingReference: z.string().trim().min(3).max(128),
  })
  .strict();

export type ProviderUsageReportEvidence = z.infer<
  typeof providerUsageReportEvidenceSchema
>;

/**
 * 2. Evidence of Proven Gateway Rejection or Absence of External Incurred Cost
 * Required exclusively for 'confirm_unconsumed'.
 * Strict positive evidence of non-dispatch or early rejection prior to model execution.
 * Generic HTTP timeouts or missing headers are explicitly rejected as proof of unconsumed quota.
 */
export const gatewayRejectionProofEvidenceSchema = z
  .object({
    kind: z.literal("gateway_rejection_proof"),
    gatewayNode: z.string().trim().min(3).max(64),
    attemptedAt: z.string().datetime(),
    httpStatusCode: z.number().int().min(400).max(599),
    failureClassification: z.enum([
      "pre_egress_connection_refused",
      "pre_egress_dns_failure",
      "provider_rejected_unprocessed_4xx",
    ]),
    gatewayTraceId: z.string().trim().min(8).max(128),
  })
  .strict();

export type GatewayRejectionProofEvidence = z.infer<
  typeof gatewayRejectionProofEvidenceSchema
>;

/**
 * 3. Evidence of Authorized Institutional Commercial Waiver
 * Required exclusively for 'waive_commercial'.
 * Discretionary commercial benefit approved by executive authority.
 */
export const institutionalWaiverProofEvidenceSchema = z
  .object({
    kind: z.literal("institutional_waiver_proof"),
    policyCategory: z.enum([
      "goodwill_customer_service",
      "platform_incident_concession",
      "disputed_billing_settlement",
    ]),
    ticketReference: z.string().trim().min(3).max(64),
    incidentId: z.string().trim().max(64).optional(),
    authorizingExecutive: z.string().trim().min(3).max(128),
    waiverJustification: z.string().trim().min(20).max(2000),
  })
  .strict();

export type InstitutionalWaiverProofEvidence = z.infer<
  typeof institutionalWaiverProofEvidenceSchema
>;

/**
 * Unified Discriminated Union of Admissible Evidences.
 */
export const hermesResolutionEvidenceSchema = z.discriminatedUnion("kind", [
  providerUsageReportEvidenceSchema,
  gatewayRejectionProofEvidenceSchema,
  institutionalWaiverProofEvidenceSchema,
]);

export type HermesResolutionEvidence = z.infer<
  typeof hermesResolutionEvidenceSchema
>;

/**
 * Strict Decision-to-Evidence Request Schemas with .strict() validation.
 * Enforces compile-time and runtime invariant:
 * - confirm_consumed ONLY accepts provider_usage_report
 * - confirm_unconsumed ONLY accepts gateway_rejection_proof
 * - waive_commercial ONLY accepts institutional_waiver_proof
 */
export const confirmConsumedRequestSchema = z
  .object({
    operationId: z.string().uuid(),
    idempotencyKey: z.string().trim().min(16).max(64),
    decision: z.literal("confirm_consumed"),
    evidence: providerUsageReportEvidenceSchema,
    reason: z.string().trim().min(20).max(2000),
  })
  .strict();

export type ConfirmConsumedRequest = z.infer<
  typeof confirmConsumedRequestSchema
>;

export const confirmUnconsumedRequestSchema = z
  .object({
    operationId: z.string().uuid(),
    idempotencyKey: z.string().trim().min(16).max(64),
    decision: z.literal("confirm_unconsumed"),
    evidence: gatewayRejectionProofEvidenceSchema,
    reason: z.string().trim().min(20).max(2000),
  })
  .strict();

export type ConfirmUnconsumedRequest = z.infer<
  typeof confirmUnconsumedRequestSchema
>;

export const waiveCommercialRequestSchema = z
  .object({
    operationId: z.string().uuid(),
    idempotencyKey: z.string().trim().min(16).max(64),
    decision: z.literal("waive_commercial"),
    evidence: institutionalWaiverProofEvidenceSchema,
    reason: z.string().trim().min(20).max(2000),
  })
  .strict();

export type WaiveCommercialRequest = z.infer<
  typeof waiveCommercialRequestSchema
>;

/**
 * Authoritative Request Discriminated Union on 'decision'.
 */
export const resolvePolicyPendingRequestSchema = z.discriminatedUnion(
  "decision",
  [
    confirmConsumedRequestSchema,
    confirmUnconsumedRequestSchema,
    waiveCommercialRequestSchema,
  ]
);

export type ResolvePolicyPendingRequest = z.infer<
  typeof resolvePolicyPendingRequestSchema
>;

/**
 * Accounting Delta computed deterministically from the decision and operation units.
 */
export interface AccountingDelta {
  readonly deltaPendingUnits: number;
  readonly deltaCommittedUnits: number;
}

export function computeAccountingDelta(
  decision: HermesAdminDecision,
  units: number
): AccountingDelta {
  if (!Number.isInteger(units) || units < 1) {
    throw new Error(
      `[HermesAdminContracts] Invalid units: expected positive integer, got ${units}`
    );
  }
  return {
    deltaPendingUnits: -units,
    deltaCommittedUnits: decision === "confirm_consumed" ? units : 0,
  };
}

/**
 * Maps decision to authoritative cost assessment tracked in the ledger.
 * Strictly mirrors the SQL constraint administrative_resolutions_cost_decision_match.
 */
export function getResultingCostAssessment(
  decision: HermesAdminDecision
): HermesResultingCostAssessment {
  switch (decision) {
    case "confirm_consumed":
      return "assumed_incurred";
    case "confirm_unconsumed":
      return "none";
    case "waive_commercial":
      return "indeterminate_waived";
  }
}

/**
 * Extracts a concise human-readable evidence reference string for indexation.
 */
export function extractEvidenceReference(
  evidence: HermesResolutionEvidence
): string {
  switch (evidence.kind) {
    case "provider_usage_report":
      return `${evidence.provider}:${evidence.externalRequestId}`;
    case "gateway_rejection_proof":
      return `${evidence.gatewayNode}:${evidence.gatewayTraceId}`;
    case "institutional_waiver_proof":
      return `${evidence.policyCategory}:${evidence.ticketReference}`;
  }
}

/**
 * Pure, deterministic recursive canonical JSON serializer.
 * Recursively sorts all object keys at every nesting depth.
 * Guarantees that evidence sub-properties are fully preserved and order-independent.
 */
export function canonicalJsonStringify(val: unknown): string {
  if (val === null || typeof val !== "object") {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    return `[${val.map(canonicalJsonStringify).join(",")}]`;
  }
  const obj = val as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  const pairs = sortedKeys.map(
    (k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`
  );
  return `{${pairs.join(",")}}`;
}

/**
 * Computes a deterministic SHA-256 fingerprint from the canonical request parameters
 * excluding exclusively the idempotency key.
 *
 * Uses recursive canonical JSON serialization so that nested evidence fields
 * (e.g., externalRequestId, totalTokensReported, gatewayTraceId) are completely
 * preserved and contribute directly to the cryptographic digest.
 */
export function computeResolutionRequestFingerprint(
  request: ResolvePolicyPendingRequest
): string {
  const canonicalObject = {
    decision: request.decision,
    evidence: request.evidence,
    operationId: request.operationId,
    reason: request.reason,
  };

  const canonicalString = canonicalJsonStringify(canonicalObject);

  return crypto
    .createHash("sha256")
    .update(canonicalString, "utf8")
    .digest("hex");
}

/**
 * Architectural Trust Boundary for Authenticated Hermes Operator Sessions.
 */
export interface TrustedHermesAdminPrincipal {
  readonly operatorId: string;
  readonly identitySource: "authenticated_session" | "service_context";
  readonly capabilities: readonly string[];
}

/**
 * Domain Result Types for Administrative Resolutions.
 */
export type ResolvePolicyPendingResult =
  | {
      readonly kind: "resolved";
      readonly resolutionId: string;
      readonly operationId: string;
      readonly decision: HermesAdminDecision;
      readonly units: number;
      readonly deltaPendingUnits: number;
      readonly deltaCommittedUnits: number;
      readonly resultingCostAssessment: HermesResultingCostAssessment;
      readonly resolvedAt: string;
    }
  | {
      readonly kind: "already_resolved";
      readonly resolutionId: string;
      readonly decision: HermesAdminDecision;
      readonly resolvedAt: string;
    }
  | { readonly kind: "operation_not_found" }
  | {
      readonly kind: "invalid_state";
      readonly currentStatus: string;
      readonly currentQuotaStatus: string;
    }
  | { readonly kind: "conflict"; readonly message: string }
  | { readonly kind: "unauthorized"; readonly reason: string }
  | { readonly kind: "accounting_mismatch"; readonly message: string };
