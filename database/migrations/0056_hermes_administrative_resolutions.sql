-- Migration 0056: Hermes Administrative Resolutions Ledger & Role Isolation
-- Append-only ledger for policy_pending settlements without mutating analysis_operations

CREATE TABLE IF NOT EXISTS "hermes_control"."administrative_resolutions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operation_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"quota_period_start" timestamp with time zone NOT NULL,
	"quota_period_end" timestamp with time zone NOT NULL,
	"operator_id" uuid NOT NULL,
	"idempotency_key" varchar(64) NOT NULL,
	"request_fingerprint" varchar(64) NOT NULL,
	"decision" varchar(32) NOT NULL,
	"evidence_type" varchar(64) NOT NULL,
	"evidence_reference" varchar(256) NOT NULL,
	"evidence_payload" jsonb NOT NULL,
	"reason" text NOT NULL,
	"units" integer NOT NULL,
	"delta_pending_units" integer NOT NULL,
	"delta_committed_units" integer NOT NULL,
	"resulting_cost_assessment" varchar(32) NOT NULL,
	"resolved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "administrative_resolutions_operation_id_uniq" UNIQUE("operation_id"),
	CONSTRAINT "administrative_resolutions_idempotency_key_uniq" UNIQUE("idempotency_key"),
	CONSTRAINT "administrative_resolutions_decision_check" CHECK ("decision" IN ('confirm_consumed', 'confirm_unconsumed', 'waive_commercial')),
	CONSTRAINT "administrative_resolutions_evidence_type_check" CHECK ("evidence_type" IN ('provider_usage_report', 'gateway_rejection_proof', 'institutional_waiver_proof')),
	CONSTRAINT "administrative_resolutions_units_check" CHECK ("units" >= 1),
	CONSTRAINT "administrative_resolutions_period_check" CHECK ("quota_period_end" > "quota_period_start"),
	CONSTRAINT "administrative_resolutions_delta_pending_check" CHECK ("delta_pending_units" = - "units"),
	CONSTRAINT "administrative_resolutions_delta_committed_check" CHECK (
		("decision" = 'confirm_consumed' AND "delta_committed_units" = "units") OR
		("decision" IN ('confirm_unconsumed', 'waive_commercial') AND "delta_committed_units" = 0)
	),
	CONSTRAINT "administrative_resolutions_reason_check" CHECK (char_length(trim("reason")) >= 20),
	CONSTRAINT "administrative_resolutions_cost_check" CHECK ("resulting_cost_assessment" IN ('assumed_incurred', 'none', 'indeterminate_waived')),
	CONSTRAINT "administrative_resolutions_evidence_decision_match" CHECK (
		("decision" = 'confirm_consumed' AND "evidence_type" = 'provider_usage_report') OR
		("decision" = 'confirm_unconsumed' AND "evidence_type" = 'gateway_rejection_proof') OR
		("decision" = 'waive_commercial' AND "evidence_type" = 'institutional_waiver_proof')
	),
	CONSTRAINT "administrative_resolutions_cost_decision_match" CHECK (
		("decision" = 'confirm_consumed' AND "resulting_cost_assessment" = 'assumed_incurred') OR
		("decision" = 'confirm_unconsumed' AND "resulting_cost_assessment" = 'none') OR
		("decision" = 'waive_commercial' AND "resulting_cost_assessment" = 'indeterminate_waived')
	)
);
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."administrative_resolutions" ADD CONSTRAINT "administrative_resolutions_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "hermes_control"."analysis_operations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."administrative_resolutions" ADD CONSTRAINT "administrative_resolutions_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "hermes_control"."subject_identities"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."administrative_resolutions" ADD CONSTRAINT "administrative_resolutions_operator_id_fk" FOREIGN KEY ("operator_id") REFERENCES "authorization"."operators"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "administrative_resolutions_operator_idx" ON "hermes_control"."administrative_resolutions" USING btree ("operator_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "administrative_resolutions_resolved_at_idx" ON "hermes_control"."administrative_resolutions" USING btree ("resolved_at");
--> statement-breakpoint

DO $$ BEGIN
  CREATE ROLE hermes_control_admin_runtime NOLOGIN NOINHERIT;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

GRANT USAGE ON SCHEMA "hermes_control" TO hermes_control_admin_runtime;
--> statement-breakpoint

GRANT USAGE ON SCHEMA "authorization" TO hermes_control_admin_runtime;
--> statement-breakpoint

-- Least-Privilege Grants:
-- Read-only on analysis_operations: immutability strictly preserved.
-- Zero UPDATE or DELETE privileges.
-- Concurrency and double-resolution prevention are enforced at database level by
-- UNIQUE ("operation_id") on administrative_resolutions and row locking on subject_quota_usage.
GRANT SELECT ON TABLE "hermes_control"."analysis_operations" TO hermes_control_admin_runtime;
--> statement-breakpoint

-- Column-level update on subject_quota_usage: pending_units and committed_units only.
GRANT SELECT, UPDATE (pending_units, committed_units, updated_at) ON TABLE "hermes_control"."subject_quota_usage" TO hermes_control_admin_runtime;
--> statement-breakpoint

-- Append-only on ledger: SELECT and INSERT only. Zero UPDATE or DELETE privilege.
GRANT SELECT, INSERT ON TABLE "hermes_control"."administrative_resolutions" TO hermes_control_admin_runtime;
--> statement-breakpoint

-- Read-only on operators and capabilities for server-side verification.
GRANT SELECT ON TABLE "authorization"."operators" TO hermes_control_admin_runtime;
--> statement-breakpoint

GRANT SELECT ON TABLE "authorization"."operator_capabilities" TO hermes_control_admin_runtime;
