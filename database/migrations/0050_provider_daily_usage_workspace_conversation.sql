-- Migration 0050: Provider Daily Usage Workspace Conversation Feature Support
-- Expands provider_daily_usage_feature_check to include 'workspace_conversation' (EVII-01B.3C).
--
-- Security & Operational Invariants:
-- 1. Additive & Strictly Backward Compatible:
--    - provider_daily_usage retains its primary key (day_utc, feature).
--    - 'jurisprudence_interpretation' calls continue to be counted under their existing feature key.
--    - 'workspace_conversation' calls are isolated under their own feature key.
-- 2. Least Privilege Invariants:
--    - Zero grant escalation. Existing hermes_control_runtime retains exact SELECT, INSERT, UPDATE grants.
--    - Zero grants to workspace_coordinator_runtime or workspace_private_runtime.

DO $$ BEGIN
  ALTER TABLE "hermes_control"."provider_daily_usage"
    DROP CONSTRAINT IF EXISTS "provider_daily_usage_feature_check";
  ALTER TABLE "hermes_control"."provider_daily_usage"
    ADD CONSTRAINT "provider_daily_usage_feature_check"
    CHECK ("feature" IN ('jurisprudence_interpretation', 'workspace_conversation'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
