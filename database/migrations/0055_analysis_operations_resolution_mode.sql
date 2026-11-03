-- Migration 0055: Analysis Operations Resolution Mode (EVII-04-PRIVACY-03-PHASE-A2.2-B2)
-- Adds resolution_mode column to hermes_control.analysis_operations to durably distinguish
-- between persisted assistant responses, discarded responses due to inactive resources (Drain/Discard),
-- and unfinalized / corrupted states.
--
-- Security & Operational Invariants:
-- 1. Strictly backward compatible: nullable with NULL default; existing rows remain NULL.
-- 2. No indiscriminate backfill: legacy operations remain NULL.
-- 3. CHECK constraints enforce:
--    - Value must be NULL, 'persisted', or 'discarded_inactive'.
--    - Non-null resolution_mode requires status = 'completed_success'.
--    - Non-null resolution_mode requires feature = 'workspace_conversation'.
--    - Non-null resolution_mode requires dispatch_consumed_at IS NOT NULL.

ALTER TABLE "hermes_control"."analysis_operations"
  ADD COLUMN IF NOT EXISTS "resolution_mode" varchar(32);
--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "hermes_control"."analysis_operations"
    DROP CONSTRAINT IF EXISTS "analysis_operations_resolution_mode_check";
  ALTER TABLE "hermes_control"."analysis_operations"
    ADD CONSTRAINT "analysis_operations_resolution_mode_check"
    CHECK (
      "resolution_mode" IS NULL
      OR "resolution_mode" IN ('persisted', 'discarded_inactive')
    );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "hermes_control"."analysis_operations"
    DROP CONSTRAINT IF EXISTS "analysis_operations_resolution_mode_invariants_check";
  ALTER TABLE "hermes_control"."analysis_operations"
    ADD CONSTRAINT "analysis_operations_resolution_mode_invariants_check"
    CHECK (
      "resolution_mode" IS NULL
      OR (
        "status" = 'completed_success'
        AND "feature" = 'workspace_conversation'
        AND "dispatch_consumed_at" IS NOT NULL
      )
    );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
