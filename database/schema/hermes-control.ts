import {
  pgSchema,
  uuid,
  varchar,
  integer,
  timestamp,
  date,
  unique,
  uniqueIndex,
  index,
  primaryKey,
  check,
  jsonb,
  text,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { operators } from "./authorization";

export const hermesControlSchema = pgSchema("hermes_control");

/**
 * Subject Identities: Maps third-party authentication identities (Auth0 sub)
 * to internal immutable UUID subject anchors.
 */
export const subjectIdentities = hermesControlSchema.table(
  "subject_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: varchar("provider", { length: 32, enum: ["auth0", "supabase"] }).notNull(),
    providerSubjectId: varchar("provider_subject_id", { length: 128 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("subject_identities_provider_subject_uniq").on(table.provider, table.providerSubjectId),
    check("subject_identities_provider_check", sql`${table.provider} IN ('auth0', 'supabase')`),
  ]
);

/**
 * Subject Entitlements: Administrative commercial authority defining tier and allowances.
 * Fail-closed: read-only to Hermes web runtime; missing row denies access.
 */
export const subjectEntitlements = hermesControlSchema.table(
  "subject_entitlements",
  {
    subjectId: uuid("subject_id")
      .primaryKey()
      .references(() => subjectIdentities.id, { onDelete: "restrict" }),
    planTier: varchar("plan_tier", { length: 32 }).notNull(),
    status: varchar("status", {
      length: 32,
      enum: ["active", "suspended", "expired"],
    }).notNull(),
    monthlyQuota: integer("monthly_quota").notNull(),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("subject_entitlements_monthly_quota_check", sql`${table.monthlyQuota} >= 0`),
    check("subject_entitlements_period_check", sql`${table.periodEnd} > ${table.periodStart}`),
    check(
      "subject_entitlements_status_check",
      sql`${table.status} IN ('active', 'suspended', 'expired')`
    ),
  ]
);

/**
 * Subject Quota Usage: Mutable ledger tracking in-flight reservations,
 * permanently committed analysis units, and policy-pending review units.
 */
export const subjectQuotaUsage = hermesControlSchema.table(
  "subject_quota_usage",
  {
    subjectId: uuid("subject_id")
      .notNull()
      .references(() => subjectIdentities.id, { onDelete: "restrict" }),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    reservedUnits: integer("reserved_units").notNull().default(0),
    committedUnits: integer("committed_units").notNull().default(0),
    pendingUnits: integer("pending_units").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.subjectId, table.periodStart, table.periodEnd],
      name: "subject_quota_usage_pk",
    }),
    check(
      "subject_quota_usage_non_negative",
      sql`${table.reservedUnits} >= 0 AND ${table.committedUnits} >= 0 AND ${table.pendingUnits} >= 0`
    ),
  ]
);

/**
 * Analysis Operations: Authoritative state machine tracking each jurisprudence
 * interpretation request lifecycle, idempotency key, and cost/quota statuses.
 */
export const analysisOperations = hermesControlSchema.table(
  "analysis_operations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subjectId: uuid("subject_id")
      .notNull()
      .references(() => subjectIdentities.id, { onDelete: "restrict" }),
    idempotencyKey: varchar("idempotency_key", { length: 64 }).notNull(),
    feature: varchar("feature", {
      length: 32,
      enum: ["jurisprudence_interpretation", "workspace_conversation"],
    })
      .notNull()
      .default("jurisprudence_interpretation"),
    requestFingerprint: varchar("request_fingerprint", { length: 128 }),
    recordId: varchar("record_id", { length: 64 }),
    recordVersion: integer("record_version"),
    status: varchar("status", {
      length: 32,
      enum: [
        "reserved",
        "released",
        "expired_before_dispatch",
        "provider_dispatch_started",
        "completed_success",
        "completed_validation_failure",
        "completed_grounding_failure",
        "outcome_unknown",
      ],
    })
      .notNull()
      .default("reserved"),
    platformCostStatus: varchar("platform_cost_status", {
      length: 32,
      enum: ["none", "indeterminate", "assumed_incurred"],
    })
      .notNull()
      .default("none"),
    userQuotaStatus: varchar("user_quota_status", {
      length: 32,
      enum: ["unreserved", "reserved", "committed", "policy_pending", "released"],
    })
      .notNull()
      .default("reserved"),
    units: integer("units").notNull().default(1),
    quotaPeriodStart: timestamp("quota_period_start", { withTimezone: true }).notNull(),
    quotaPeriodEnd: timestamp("quota_period_end", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    reservedExpiresAt: timestamp("reserved_expires_at", { withTimezone: true }).notNull(),
    dispatchStartedAt: timestamp("dispatch_started_at", { withTimezone: true }),
    dispatchConsumedAt: timestamp("dispatch_consumed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    resolutionMode: varchar("resolution_mode", {
      length: 32,
      enum: ["persisted", "discarded_inactive"],
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("analysis_operations_subject_idempotency_key_uniq").on(
      table.subjectId,
      table.idempotencyKey
    ),
    unique("analysis_operations_id_subject_id_uniq").on(
      table.id,
      table.subjectId
    ),
    uniqueIndex("analysis_operations_active_doc_idx")
      .on(table.subjectId, table.recordId, table.recordVersion)
      .where(sql`${table.status} IN ('reserved', 'provider_dispatch_started')`),
    check("analysis_operations_units_check", sql`${table.units} >= 1`),
    check(
      "analysis_operations_feature_check",
      sql`${table.feature} IN ('jurisprudence_interpretation', 'workspace_conversation')`
    ),
    check(
      "analysis_operations_feature_record_check",
      sql`(${table.feature} = 'jurisprudence_interpretation' AND ${table.recordId} IS NOT NULL AND ${table.recordVersion} IS NOT NULL AND ${table.recordVersion} > 0) OR (${table.feature} = 'workspace_conversation' AND ${table.recordId} IS NULL AND ${table.recordVersion} IS NULL)`
    ),
    check(
      "analysis_operations_status_check",
      sql`${table.status} IN ('reserved', 'released', 'expired_before_dispatch', 'provider_dispatch_started', 'completed_success', 'completed_validation_failure', 'completed_grounding_failure', 'outcome_unknown')`
    ),
    check(
      "analysis_operations_platform_cost_status_check",
      sql`${table.platformCostStatus} IN ('none', 'indeterminate', 'assumed_incurred')`
    ),
    check(
      "analysis_operations_user_quota_status_check",
      sql`${table.userQuotaStatus} IN ('unreserved', 'reserved', 'committed', 'policy_pending', 'released')`
    ),
    check(
      "analysis_operations_quota_period_check",
      sql`${table.quotaPeriodEnd} > ${table.quotaPeriodStart}`
    ),
    check(
      "analysis_operations_resolution_mode_check",
      sql`${table.resolutionMode} IS NULL OR ${table.resolutionMode} IN ('persisted', 'discarded_inactive')`
    ),
    check(
      "analysis_operations_resolution_mode_invariants_check",
      sql`${table.resolutionMode} IS NULL OR (${table.status} = 'completed_success' AND ${table.feature} = 'workspace_conversation' AND ${table.dispatchConsumedAt} IS NOT NULL)`
    ),
  ]
);

/**
 * Concurrency Leases: Active serverless execution locks ensuring at most 1 in-flight
 * analysis per subject, with TTL protection for graceful recovery.
 */
export const concurrencyLeases = hermesControlSchema.table(
  "concurrency_leases",
  {
    leaseId: uuid("lease_id").primaryKey().defaultRandom(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => analysisOperations.id, { onDelete: "restrict" }),
    subjectId: uuid("subject_id")
      .notNull()
      .references(() => subjectIdentities.id, { onDelete: "restrict" }),
    acquiredAt: timestamp("acquired_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("concurrency_leases_subject_id_uniq").on(table.subjectId),
    unique("concurrency_leases_operation_id_uniq").on(table.operationId),
    index("concurrency_leases_expires_at_idx").on(table.expiresAt),
  ]
);

/**
 * Provider Daily Usage: PostgreSQL-backed atomic daily feature call counter
 * bucketed strictly in UTC calendar days to enforce global platform ceilings.
 */
export const providerDailyUsage = hermesControlSchema.table(
  "provider_daily_usage",
  {
    dayUtc: date("day_utc").notNull(),
    feature: varchar("feature", {
      length: 32,
      enum: ["jurisprudence_interpretation", "workspace_conversation"],
    }).notNull(),
    callCount: integer("call_count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.dayUtc, table.feature],
      name: "provider_daily_usage_pk",
    }),
    check("provider_daily_usage_call_count_check", sql`${table.callCount} >= 0`),
    check(
      "provider_daily_usage_feature_check",
      sql`${table.feature} IN ('jurisprudence_interpretation', 'workspace_conversation')`
    ),
  ]
);

/**
 * Administrative Resolutions: Append-only audit ledger recording authorized
 * human operator settlements of ambiguous policy_pending operations.
 * Technical state in analysis_operations remains immutable (outcome_unknown).
 */
export const administrativeResolutions = hermesControlSchema.table(
  "administrative_resolutions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => analysisOperations.id, { onDelete: "restrict" }),
    subjectId: uuid("subject_id")
      .notNull()
      .references(() => subjectIdentities.id, { onDelete: "restrict" }),
    quotaPeriodStart: timestamp("quota_period_start", { withTimezone: true }).notNull(),
    quotaPeriodEnd: timestamp("quota_period_end", { withTimezone: true }).notNull(),
    operatorId: uuid("operator_id")
      .notNull()
      .references(() => operators.id, { onDelete: "restrict" }),
    idempotencyKey: varchar("idempotency_key", { length: 64 }).notNull(),
    requestFingerprint: varchar("request_fingerprint", { length: 64 }).notNull(),
    decision: varchar("decision", {
      length: 32,
      enum: ["confirm_consumed", "confirm_unconsumed", "waive_commercial"],
    }).notNull(),
    evidenceType: varchar("evidence_type", {
      length: 64,
      enum: [
        "provider_usage_report",
        "gateway_rejection_proof",
        "institutional_waiver_proof",
      ],
    }).notNull(),
    evidenceReference: varchar("evidence_reference", { length: 256 }).notNull(),
    evidencePayload: jsonb("evidence_payload").notNull(),
    reason: text("reason").notNull(),
    units: integer("units").notNull(),
    deltaPendingUnits: integer("delta_pending_units").notNull(),
    deltaCommittedUnits: integer("delta_committed_units").notNull(),
    resultingCostAssessment: varchar("resulting_cost_assessment", {
      length: 32,
      enum: ["assumed_incurred", "none", "indeterminate_waived"],
    }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("administrative_resolutions_operation_id_uniq").on(table.operationId),
    unique("administrative_resolutions_idempotency_key_uniq").on(table.idempotencyKey),
    index("administrative_resolutions_operator_idx").on(table.operatorId),
    index("administrative_resolutions_resolved_at_idx").on(table.resolvedAt),
    check(
      "administrative_resolutions_decision_check",
      sql`${table.decision} IN ('confirm_consumed', 'confirm_unconsumed', 'waive_commercial')`
    ),
    check(
      "administrative_resolutions_evidence_type_check",
      sql`${table.evidenceType} IN ('provider_usage_report', 'gateway_rejection_proof', 'institutional_waiver_proof')`
    ),
    check("administrative_resolutions_units_check", sql`${table.units} >= 1`),
    check(
      "administrative_resolutions_period_check",
      sql`${table.quotaPeriodEnd} > ${table.quotaPeriodStart}`
    ),
    check(
      "administrative_resolutions_delta_pending_check",
      sql`${table.deltaPendingUnits} = - ${table.units}`
    ),
    check(
      "administrative_resolutions_delta_committed_check",
      sql`(${table.decision} = 'confirm_consumed' AND ${table.deltaCommittedUnits} = ${table.units}) OR (${table.decision} IN ('confirm_unconsumed', 'waive_commercial') AND ${table.deltaCommittedUnits} = 0)`
    ),
    check(
      "administrative_resolutions_reason_check",
      sql`char_length(trim(${table.reason})) >= 20`
    ),
    check(
      "administrative_resolutions_cost_check",
      sql`${table.resultingCostAssessment} IN ('assumed_incurred', 'none', 'indeterminate_waived')`
    ),
    check(
      "administrative_resolutions_evidence_decision_match",
      sql`(${table.decision} = 'confirm_consumed' AND ${table.evidenceType} = 'provider_usage_report') OR (${table.decision} = 'confirm_unconsumed' AND ${table.evidenceType} = 'gateway_rejection_proof') OR (${table.decision} = 'waive_commercial' AND ${table.evidenceType} = 'institutional_waiver_proof')`
    ),
    check(
      "administrative_resolutions_cost_decision_match",
      sql`(${table.decision} = 'confirm_consumed' AND ${table.resultingCostAssessment} = 'assumed_incurred') OR (${table.decision} = 'confirm_unconsumed' AND ${table.resultingCostAssessment} = 'none') OR (${table.decision} = 'waive_commercial' AND ${table.resultingCostAssessment} = 'indeterminate_waived')`
    ),
  ]
);

/**
 * Commercial Waiver Approvals: Authoritative dual-control authorization state for
 * commercial waiver resolutions ('waive_commercial').
 * Enforces separation of duties: requested_by_operator_id <> approved_by_operator_id.
 */
export const commercialWaiverApprovals = hermesControlSchema.table(
  "commercial_waiver_approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => analysisOperations.id, { onDelete: "restrict" }),
    subjectId: uuid("subject_id")
      .notNull()
      .references(() => subjectIdentities.id, { onDelete: "restrict" }),
    requestedByOperatorId: uuid("requested_by_operator_id")
      .notNull()
      .references(() => operators.id, { onDelete: "restrict" }),
    approvedByOperatorId: uuid("approved_by_operator_id").references(
      () => operators.id,
      { onDelete: "restrict" }
    ),
    status: varchar("status", {
      length: 32,
      enum: [
        "pending_approval",
        "approved",
        "rejected",
        "revoked",
        "expired",
        "consumed",
      ],
    })
      .notNull()
      .default("pending_approval"),
    units: integer("units").notNull(),
    policyCategory: varchar("policy_category", {
      length: 64,
      enum: [
        "goodwill_customer_service",
        "platform_incident_concession",
        "disputed_billing_settlement",
      ],
    }).notNull(),
    ticketReference: varchar("ticket_reference", { length: 64 }).notNull(),
    justification: text("justification").notNull(),
    requestFingerprint: varchar("request_fingerprint", { length: 64 }).notNull(),
    approvalFingerprint: varchar("approval_fingerprint", { length: 64 }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    resolutionId: uuid("resolution_id").references(
      () => administrativeResolutions.id,
      { onDelete: "restrict" }
    ),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("commercial_waiver_approvals_active_operation_uniq")
      .on(table.operationId)
      .where(sql`${table.status} IN ('pending_approval', 'approved')`),
    uniqueIndex("commercial_waiver_approvals_consumed_operation_uniq")
      .on(table.operationId)
      .where(sql`${table.status} = 'consumed'`),
    uniqueIndex("commercial_waiver_approvals_resolution_id_uniq")
      .on(table.resolutionId)
      .where(sql`${table.resolutionId} IS NOT NULL`),
    index("commercial_waiver_approvals_operation_idx").on(table.operationId),
    index("commercial_waiver_approvals_subject_idx").on(table.subjectId),
    index("commercial_waiver_approvals_requester_idx").on(
      table.requestedByOperatorId
    ),
    index("commercial_waiver_approvals_approver_idx").on(
      table.approvedByOperatorId
    ),
    index("commercial_waiver_approvals_status_idx").on(table.status),
    index("commercial_waiver_approvals_expires_at_idx").on(table.expiresAt),
    check("commercial_waiver_approvals_units_check", sql`${table.units} >= 1`),
    check(
      "commercial_waiver_approvals_policy_category_check",
      sql`${table.policyCategory} IN ('goodwill_customer_service', 'platform_incident_concession', 'disputed_billing_settlement')`
    ),
    check(
      "commercial_waiver_approvals_status_check",
      sql`${table.status} IN ('pending_approval', 'approved', 'rejected', 'revoked', 'expired', 'consumed')`
    ),
    check(
      "commercial_waiver_approvals_expiry_check",
      sql`${table.expiresAt} > ${table.requestedAt}`
    ),
    check(
      "commercial_waiver_approvals_justification_check",
      sql`char_length(trim(${table.justification})) >= 20`
    ),
    check(
      "commercial_waiver_approvals_ticket_ref_check",
      sql`char_length(trim(${table.ticketReference})) >= 3`
    ),
    check(
      "commercial_waiver_approvals_request_fp_check",
      sql`${table.requestFingerprint} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      "commercial_waiver_approvals_approval_fp_check",
      sql`${table.approvalFingerprint} IS NULL OR ${table.approvalFingerprint} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      "commercial_waiver_approvals_separation_of_duty_check",
      sql`${table.approvedByOperatorId} IS NULL OR ${table.approvedByOperatorId} <> ${table.requestedByOperatorId}`
    ),
    check(
      "commercial_waiver_approvals_pending_state_check",
      sql`${table.status} <> 'pending_approval' OR (${table.approvedByOperatorId} IS NULL AND ${table.approvedAt} IS NULL AND ${table.approvalFingerprint} IS NULL AND ${table.resolutionId} IS NULL AND ${table.consumedAt} IS NULL)`
    ),
    check(
      "commercial_waiver_approvals_approved_state_check",
      sql`${table.status} <> 'approved' OR (${table.approvedByOperatorId} IS NOT NULL AND ${table.approvedAt} IS NOT NULL AND ${table.approvalFingerprint} IS NOT NULL AND ${table.resolutionId} IS NULL AND ${table.consumedAt} IS NULL)`
    ),
    check(
      "commercial_waiver_approvals_consumed_state_check",
      sql`${table.status} <> 'consumed' OR (${table.approvedByOperatorId} IS NOT NULL AND ${table.approvedAt} IS NOT NULL AND ${table.approvalFingerprint} IS NOT NULL AND ${table.resolutionId} IS NOT NULL AND ${table.consumedAt} IS NOT NULL AND ${table.consumedAt} <= ${table.expiresAt})`
    ),
    check(
      "commercial_waiver_approvals_terminal_unconsumed_check",
      sql`${table.status} NOT IN ('rejected', 'revoked', 'expired') OR (${table.resolutionId} IS NULL AND ${table.consumedAt} IS NULL)`
    ),
  ]
);

/**
 * Commercial Waiver Approval Events: Append-only audit history of dual-control state transitions.
 * Enforces tamper resistance: zero UPDATE or DELETE permissions.
 */
export const commercialWaiverApprovalEvents = hermesControlSchema.table(
  "commercial_waiver_approval_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    approvalId: uuid("approval_id")
      .notNull()
      .references(() => commercialWaiverApprovals.id, { onDelete: "restrict" }),
    operationId: uuid("operation_id")
      .notNull()
      .references(() => analysisOperations.id, { onDelete: "restrict" }),
    previousStatus: varchar("previous_status", {
      length: 32,
      enum: [
        "pending_approval",
        "approved",
        "rejected",
        "revoked",
        "expired",
        "consumed",
      ],
    }),
    newStatus: varchar("new_status", {
      length: 32,
      enum: [
        "pending_approval",
        "approved",
        "rejected",
        "revoked",
        "expired",
        "consumed",
      ],
    }).notNull(),
    actorOperatorId: uuid("actor_operator_id").references(() => operators.id, {
      onDelete: "restrict",
    }),
    actorType: varchar("actor_type", {
      length: 32,
      enum: ["operator", "system"],
    })
      .notNull()
      .default("operator"),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    reason: text("reason").notNull(),
    resolutionId: uuid("resolution_id").references(
      () => administrativeResolutions.id,
      { onDelete: "restrict" }
    ),
  },
  (table) => [
    index("commercial_waiver_approval_events_approval_idx").on(
      table.approvalId
    ),
    index("commercial_waiver_approval_events_operation_idx").on(
      table.operationId
    ),
    index("commercial_waiver_approval_events_occurred_at_idx").on(
      table.occurredAt
    ),
    index("commercial_waiver_approval_events_actor_idx").on(
      table.actorOperatorId
    ),
    check(
      "commercial_waiver_approval_events_actor_type_check",
      sql`${table.actorType} IN ('operator', 'system')`
    ),
    check(
      "commercial_waiver_approval_events_new_status_check",
      sql`${table.newStatus} IN ('pending_approval', 'approved', 'rejected', 'revoked', 'expired', 'consumed')`
    ),
    check(
      "commercial_waiver_approval_events_prev_status_check",
      sql`${table.previousStatus} IS NULL OR ${table.previousStatus} IN ('pending_approval', 'approved', 'rejected', 'revoked', 'expired', 'consumed')`
    ),
    check(
      "commercial_waiver_approval_events_reason_check",
      sql`char_length(trim(${table.reason})) >= 10`
    ),
  ]
);

export type CommercialWaiverApproval = typeof commercialWaiverApprovals.$inferSelect;
export type NewCommercialWaiverApproval = typeof commercialWaiverApprovals.$inferInsert;

export type CommercialWaiverApprovalEvent = typeof commercialWaiverApprovalEvents.$inferSelect;
export type NewCommercialWaiverApprovalEvent = typeof commercialWaiverApprovalEvents.$inferInsert;
