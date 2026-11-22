CREATE TABLE IF NOT EXISTS "jurisprudence_internal"."jurisprudence_reconciliation_runs" (
	"run_id" varchar PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"status" varchar NOT NULL,
	"total_targets" integer NOT NULL,
	"processed_targets" integer DEFAULT 0 NOT NULL,
	"executed_by_reference" varchar NOT NULL,
	"owner_token" varchar,
	"fencing_token" integer DEFAULT 1 NOT NULL,
	"lease_expires_at" timestamp with time zone,
	CONSTRAINT "reconciliation_run_status_check" CHECK ("status" IN ('in_progress', 'resumption_required', 'completed', 'aborted', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "jurisprudence_reconciliation_runs_active_unique"
	ON "jurisprudence_internal"."jurisprudence_reconciliation_runs" ((1))
	WHERE "status" IN ('in_progress', 'resumption_required');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "jurisprudence_internal"."jurisprudence_reconciliation_items" (
	"item_id" varchar PRIMARY KEY NOT NULL,
	"run_id" varchar NOT NULL,
	"record_id" varchar NOT NULL,
	"reconciliation_group" varchar NOT NULL,
	"status" varchar NOT NULL,
	"expected_snapshot" jsonb,
	"observed_snapshot_before" jsonb,
	"snapshot_before" jsonb,
	"evidence_after" jsonb,
	"error_message" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reconciliation_item_group_check" CHECK ("reconciliation_group" IN ('A', 'B', 'C', 'D1', 'D2')),
	CONSTRAINT "reconciliation_item_status_check" CHECK ("status" IN (
		'pending',
		'preconditions_verified',
		'public_purged_confirmed',
		'internal_synced_confirmed',
		'verified_clean',
		'aborted_precondition_failed',
		'recoverable_error',
		'public_commit_unknown',
		'needs_human_intervention'
	)),
	CONSTRAINT "jurisprudence_reconciliation_items_run_id_fk" FOREIGN KEY ("run_id")
		REFERENCES "jurisprudence_internal"."jurisprudence_reconciliation_runs"("run_id") ON DELETE restrict,
	CONSTRAINT "jurisprudence_reconciliation_items_run_record_unique" UNIQUE ("run_id", "record_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jurisprudence_reconciliation_items_record_idx"
	ON "jurisprudence_internal"."jurisprudence_reconciliation_items"("record_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "jurisprudence_internal"."jurisprudence_reconciliation_runs" TO "jurisprudence_internal_write_runtime";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "jurisprudence_internal"."jurisprudence_reconciliation_items" TO "jurisprudence_internal_write_runtime";
--> statement-breakpoint
GRANT SELECT ON TABLE "jurisprudence_internal"."jurisprudence_reconciliation_runs" TO "jurisprudence_internal_read_runtime";
--> statement-breakpoint
GRANT SELECT ON TABLE "jurisprudence_internal"."jurisprudence_reconciliation_items" TO "jurisprudence_internal_read_runtime";
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON TABLE "jurisprudence_internal"."jurisprudence_reconciliation_runs" FROM "jurisprudence_public_read_runtime", "jurisprudence_public_write_runtime";
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON TABLE "jurisprudence_internal"."jurisprudence_reconciliation_items" FROM "jurisprudence_public_read_runtime", "jurisprudence_public_write_runtime";
--> statement-breakpoint
GRANT SELECT ON TABLE "jurisprudence_internal"."jurisprudence_publication_executions" TO "jurisprudence_internal_write_runtime";
