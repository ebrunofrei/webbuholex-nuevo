-- Migration 0002 (Isolated Evidence Ledger): Restricted Daemon Registration Lock
-- TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-B3-I1
--
-- ISOLATION, ADMINISTRATIVE PREREQUISITE & TRUST BOUNDARY:
-- - Targets ONLY dedicated logical schema "evidence_dispatch_ledger".
-- - Preserves 0000_evidence_dispatch_ledger.sql and 0001_evidence_dispatch_ledger_privileges.sql unchanged.
-- - TRUSTED SUPERUSER BOOTSTRAP PREREQUISITE: Drizzle applies this migration atomically in a single
--   transaction. Migration 0002 MUST be executed only by an explicitly trusted PostgreSQL
--   administrative superuser (rolsuper = true in pg_catalog.pg_roles). Do NOT infer superuser
--   status from a role name such as "postgres", and do NOT grant temporary role memberships.
-- - ATOMICITY & PUBLIC REVOKE: Because this migration runs in a single atomic transaction,
--   REVOKE ALL ... FROM PUBLIC, GRANT EXECUTE ... TO evidence_ledger_runtime, and
--   ALTER FUNCTION ... OWNER TO evidence_ledger_owner all commit together; transient PUBLIC
--   visibility never commits.
--
-- FUTURE TRANSACTIONAL DESIGN RECORD (NOT IMPLEMENTED IN B3-I1):
-- Required future registerSessionOwnership operation sequence:
--   1. BEGIN
--   2. SET LOCAL ROLE evidence_ledger_runtime
--   3. Ensure daemon anchor exists (INSERT INTO evidence_daemon_anchors ... ON CONFLICT DO NOTHING)
--   4. Call "evidence_dispatch_ledger"."lock_daemon_anchor_for_session_registration"(daemon_server_id)
--   5. INSERT immutable session ownership row (ON CONFLICT (session_id) DO NOTHING)
--   6. Lock and verify session binding ("evidence_dispatch_ledger"."lock_daemon_and_session"(...))
--   7. Check permanent session latch ("evidence_dispatch_ledger"."evidence_session_safety_latches")
--   8. COMMIT
--   9. Post-commit read-back verification before granting in-memory execution authority
--
-- SAFETY INVARIANTS & LIMITATIONS:
-- - Existing session ownership cannot transfer to a new boot (no UPDATE, no timeout takeover).
-- - A permanent session latch cannot be removed.
-- - An uncertain COMMIT cannot be interpreted as failure (must map to WRITE_OUTCOME_UNKNOWN).
-- - No automatic redispatch after uncertainty.
-- - Post-commit read-back is required; external Docker execution authorization must be checked separately.
-- - This lock prevents the identified same-daemon insertion-order FOR KEY SHARE -> FOR UPDATE
--   deadlock ONLY when the caller follows the required protocol above; it does NOT claim
--   global deadlock freedom across arbitrary SQL callers.

-- ============================================================================
-- 1. FAIL-CLOSED SUPERUSER & B2 PREREQUISITE GATE
-- ============================================================================
DO $$
DECLARE
  v_is_superuser boolean;
  v_role_count integer;
  v_schema_owner name;
  v_table_owner name;
BEGIN
  SELECT rolsuper INTO v_is_superuser
  FROM pg_catalog.pg_roles
  WHERE rolname = CURRENT_USER;

  IF v_is_superuser IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Migration 0002 requires an actual PostgreSQL superuser (rolsuper = true) for CURRENT_USER (%); ordinary CREATEROLE is rejected.', CURRENT_USER;
  END IF;

  SELECT COUNT(*) INTO v_role_count
  FROM pg_catalog.pg_roles
  WHERE rolname IN (
    'evidence_ledger_owner',
    'evidence_ledger_runtime',
    'evidence_ledger_settlement'
  )
    AND rolcanlogin = false
    AND rolsuper = false
    AND rolinherit = false
    AND rolcreatedb = false
    AND rolcreaterole = false
    AND rolreplication = false
    AND rolbypassrls = false;

  IF v_role_count <> 3 THEN
    RAISE EXCEPTION 'Migration 0002 prerequisite failed: expected B2 NOLOGIN roles (evidence_ledger_owner, evidence_ledger_runtime, evidence_ledger_settlement) with strict least-privilege attributes are missing or altered.';
  END IF;

  SELECT r.rolname INTO v_schema_owner
  FROM pg_catalog.pg_namespace n
  JOIN pg_catalog.pg_roles r ON r.oid = n.nspowner
  WHERE n.nspname = 'evidence_dispatch_ledger';

  IF v_schema_owner IS DISTINCT FROM 'evidence_ledger_owner' THEN
    RAISE EXCEPTION 'Migration 0002 prerequisite failed: schema evidence_dispatch_ledger must exist and be owned by evidence_ledger_owner (got %).', v_schema_owner;
  END IF;

  SELECT r.rolname INTO v_table_owner
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
  WHERE n.nspname = 'evidence_dispatch_ledger'
    AND c.relname = 'evidence_daemon_anchors'
    AND c.relkind = 'r';

  IF v_table_owner IS DISTINCT FROM 'evidence_ledger_owner' THEN
    RAISE EXCEPTION 'Migration 0002 prerequisite failed: table evidence_dispatch_ledger.evidence_daemon_anchors must exist and be owned by evidence_ledger_owner (got %).', v_table_owner;
  END IF;
END $$;
--> statement-breakpoint

-- ============================================================================
-- 2. RESTRICTED DAEMON ANCHOR REGISTRATION LOCK FUNCTION
-- ============================================================================
CREATE FUNCTION "evidence_dispatch_ledger"."lock_daemon_anchor_for_session_registration"(
  p_daemon_server_id varchar(128)
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_anchor_daemon varchar(128);
BEGIN
  IF p_daemon_server_id IS NULL THEN
    RAISE EXCEPTION 'Daemon server ID must not be NULL for registration locking.';
  END IF;

  SELECT a.daemon_server_id
  INTO v_anchor_daemon
  FROM "evidence_dispatch_ledger"."evidence_daemon_anchors" a
  WHERE a.daemon_server_id = p_daemon_server_id
  FOR UPDATE;

  IF v_anchor_daemon IS NULL THEN
    RAISE EXCEPTION 'Daemon anchor % not found for registration locking.', p_daemon_server_id;
  END IF;
END;
$$;
--> statement-breakpoint

-- ============================================================================
-- 3. EXPLICIT PUBLIC REVOCATION, RUNTIME-ONLY EXECUTE GRANT & OWNER TRANSFER
-- ============================================================================
REVOKE ALL ON FUNCTION "evidence_dispatch_ledger"."lock_daemon_anchor_for_session_registration"(varchar) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "evidence_dispatch_ledger"."lock_daemon_anchor_for_session_registration"(varchar) TO evidence_ledger_runtime;
--> statement-breakpoint
ALTER FUNCTION "evidence_dispatch_ledger"."lock_daemon_anchor_for_session_registration"(varchar) OWNER TO evidence_ledger_owner;
