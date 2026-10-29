-- Migration 0048: Workspace Cross-Schema Transaction Coordinator Roles & Privileges
-- Provisions dedicated least-privilege runtime role (workspace_coordinator_runtime) and
-- login role (workspace_coordinator_login) with SET TRUE / INHERIT FALSE membership,
-- enabling single-transaction atomic coordination across workspace_private and hermes_control
-- without escalating privileges of existing runtimes (EVII-01B.3A).
--
-- Security Invariants:
-- 1. Zero Escalation on Existing Runtimes:
--    - hermes_control_runtime receives ZERO grants on workspace_private.
--    - workspace_private_runtime receives ZERO additional grants on hermes_control.
--    - jurisprudence_* runtimes receive ZERO grants on workspace_private.
-- 2. Least Privilege Boundary for Coordinator:
--    - workspace_coordinator_runtime receives USAGE on schemas workspace_private and hermes_control.
--    - workspace_private: SELECT, INSERT, UPDATE, REFERENCES on projects, conversations, messages (NO DELETE).
--    - hermes_control: SELECT, REFERENCES on subject_identities; SELECT on subject_entitlements;
--      SELECT, INSERT, UPDATE on subject_quota_usage; SELECT, INSERT, UPDATE, REFERENCES on analysis_operations.
--    - ZERO grants on complaints, authorization, jurisprudence schemas.
--    - ZERO grants on concurrency_leases and provider_daily_usage (TX1 never dispatches or acquires leases).
-- 3. Connection & Role Assumption:
--    - workspace_coordinator_login has INHERIT FALSE, requiring explicit SET LOCAL ROLE workspace_coordinator_runtime.

-- 1. Create Roles
DO $$ BEGIN
  CREATE ROLE workspace_coordinator_runtime NOLOGIN NOINHERIT;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE ROLE workspace_coordinator_login LOGIN NOINHERIT;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

-- 2. Role Membership (INHERIT FALSE, SET TRUE)
GRANT workspace_coordinator_runtime TO workspace_coordinator_login WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
--> statement-breakpoint

-- 3. Schema Usage Grants
GRANT USAGE ON SCHEMA "workspace_private" TO workspace_coordinator_runtime;
--> statement-breakpoint

GRANT USAGE ON SCHEMA "hermes_control" TO workspace_coordinator_runtime;
--> statement-breakpoint

-- 4. Table Grants on workspace_private
GRANT SELECT, INSERT, UPDATE, REFERENCES ON TABLE "workspace_private"."projects" TO workspace_coordinator_runtime;
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, REFERENCES ON TABLE "workspace_private"."conversations" TO workspace_coordinator_runtime;
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, REFERENCES ON TABLE "workspace_private"."messages" TO workspace_coordinator_runtime;
--> statement-breakpoint

-- 5. Table Grants on hermes_control
GRANT SELECT, REFERENCES ON TABLE "hermes_control"."subject_identities" TO workspace_coordinator_runtime;
--> statement-breakpoint

GRANT SELECT ON TABLE "hermes_control"."subject_entitlements" TO workspace_coordinator_runtime;
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON TABLE "hermes_control"."subject_quota_usage" TO workspace_coordinator_runtime;
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, REFERENCES ON TABLE "hermes_control"."analysis_operations" TO workspace_coordinator_runtime;
