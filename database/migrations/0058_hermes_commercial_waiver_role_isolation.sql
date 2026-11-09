-- Migration 0058: Hermes Commercial Waiver Dual-Control Role Isolation Foundation (PKG-2-P1)
-- Declares dedicated NOLOGIN least-privilege roles, establishes audit function ownership transfer,
-- and preserves strict fail-closed boundaries without activating positive waiver workflow authority.

-- 1. Pre-Execution Role Collision Check (Strict Fail-Closed)
-- Asserts that none of the target roles exist in the cluster before creation.
-- Rejects preexisting roles explicitly instead of silently accepting unsafe configuration.
DO $$
DECLARE
  v_colliding_role text;
BEGIN
  SELECT rolname INTO v_colliding_role
  FROM pg_catalog.pg_roles
  WHERE rolname IN (
    'hermes_waiver_requester_runtime',
    'hermes_waiver_approver_runtime',
    'hermes_control_audit_owner'
  )
  LIMIT 1;

  IF v_colliding_role IS NOT NULL THEN
    RAISE EXCEPTION 'Preexisting role collision detected: role % already exists in cluster. Aborting migration 0058 for administrative reconciliation.', v_colliding_role;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members am
    JOIN pg_catalog.pg_roles r ON r.oid = am.roleid
    WHERE r.rolname IN (
      'hermes_waiver_requester_runtime',
      'hermes_waiver_approver_runtime',
      'hermes_control_audit_owner'
    )
  ) THEN
    RAISE EXCEPTION 'Preexisting role membership detected in pg_auth_members for prospective roles. Aborting migration 0058 for administrative reconciliation.';
  END IF;
END $$;
--> statement-breakpoint

-- 2. Create Dedicated NOLOGIN Roles
-- Provenance guaranteed clean: all roles created with negative privilege attributes.
CREATE ROLE hermes_waiver_requester_runtime WITH NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
--> statement-breakpoint

CREATE ROLE hermes_waiver_approver_runtime WITH NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
--> statement-breakpoint

CREATE ROLE hermes_control_audit_owner WITH NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
--> statement-breakpoint

-- 3. Schema USAGE Grants
-- Narrow schema usage for future institutional workflow roles.
-- Zero table privileges (INSERT/UPDATE/DELETE/TRUNCATE) granted in PKG-2-P1.
GRANT USAGE ON SCHEMA "hermes_control" TO hermes_waiver_requester_runtime;
--> statement-breakpoint

GRANT USAGE ON SCHEMA "hermes_control" TO hermes_waiver_approver_runtime;
--> statement-breakpoint

GRANT USAGE ON SCHEMA "hermes_control" TO hermes_control_audit_owner;
--> statement-breakpoint

-- 4. Least-Privilege Grants for Audit Function Owner
-- Required functional authority for commercial_waiver_approvals_audit_fn:
-- - INSERT into commercial_waiver_approval_events
-- - Column-scoped SELECT (id, operator_id) on administrative_resolutions
-- Zero privileges on all other tables. Zero UPDATE/DELETE on event ledger.
GRANT INSERT ON TABLE "hermes_control"."commercial_waiver_approval_events" TO hermes_control_audit_owner;
--> statement-breakpoint

GRANT SELECT (id, operator_id) ON TABLE "hermes_control"."administrative_resolutions" TO hermes_control_audit_owner;
--> statement-breakpoint

-- 5. Secure Ownership Transfer of commercial_waiver_approvals_audit_fn
-- Prerequisites:
-- a) Pre-transfer validation: fail closed if unexpected preexisting membership or schema CREATE exists.
-- b) Migration runner requires temporary membership in hermes_control_audit_owner with explicit PG17 options.
-- c) Target owner requires temporary CREATE on schema hermes_control during ALTER FUNCTION OWNER TO.
-- d) Both temporary privileges are immediately revoked after ownership transfer.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members am
    JOIN pg_catalog.pg_roles r ON r.oid = am.roleid
    JOIN pg_catalog.pg_roles m ON m.oid = am.member
    WHERE r.rolname = 'hermes_control_audit_owner'
      AND m.rolname = CURRENT_USER
  ) THEN
    RAISE EXCEPTION 'Unexpected preexisting membership detected between CURRENT_USER (%) and hermes_control_audit_owner. Aborting migration 0058 for administrative reconciliation.', CURRENT_USER;
  END IF;

  IF has_schema_privilege('hermes_control_audit_owner', 'hermes_control', 'CREATE') THEN
    RAISE EXCEPTION 'Unexpected preexisting CREATE privilege on schema hermes_control for hermes_control_audit_owner. Aborting migration 0058 for administrative reconciliation.';
  END IF;
END $$;
--> statement-breakpoint

GRANT hermes_control_audit_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
--> statement-breakpoint

GRANT CREATE ON SCHEMA "hermes_control" TO hermes_control_audit_owner;
--> statement-breakpoint

ALTER FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"() OWNER TO hermes_control_audit_owner;
--> statement-breakpoint

REVOKE CREATE ON SCHEMA "hermes_control" FROM hermes_control_audit_owner;
--> statement-breakpoint

REVOKE hermes_control_audit_owner FROM CURRENT_USER;
--> statement-breakpoint

-- 6. Preserve Function Execution Entitlements
-- Reaffirm REVOKE ALL FROM PUBLIC and maintain settlement runtime EXECUTE privilege.
REVOKE ALL ON FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"() FROM PUBLIC;
--> statement-breakpoint

GRANT EXECUTE ON FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"() TO hermes_control_admin_runtime;
