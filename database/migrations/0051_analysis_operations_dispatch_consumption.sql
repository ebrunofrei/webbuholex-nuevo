-- Migration 0051: Workspace Dispatch Consumption Column
-- Adds dispatch_consumed_at column to hermes_control.analysis_operations (EVII-01B.3C-FIX-01).
--
-- Security & Operational Invariants:
-- 1. Additive & Strictly Backward Compatible:
--    - dispatch_consumed_at is nullable with default NULL.
--    - Existing jurisprudence operations and historical records remain NULL and unaffected.
-- 2. Least Privilege Invariants:
--    - hermes_control_runtime already has UPDATE on hermes_control.analysis_operations.
--    - ZERO privilege escalation.

DO $$ BEGIN
  ALTER TABLE "hermes_control"."analysis_operations"
    ADD COLUMN "dispatch_consumed_at" timestamp with time zone;
EXCEPTION
  WHEN duplicate_column THEN null;
END $$;
