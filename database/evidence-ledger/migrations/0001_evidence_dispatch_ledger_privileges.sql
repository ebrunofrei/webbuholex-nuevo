-- Migration 0001 (Isolated Evidence Ledger): Dedicated Privileges, Immutability Guards,
-- Restricted Locking and Protected Settlement Foundation
-- TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-B2-I1-R2
--
-- ISOLATION, ADMINISTRATIVE BOOTSTRAP PREREQUISITE & TRUST BOUNDARY:
-- - Targets ONLY dedicated logical schema "evidence_dispatch_ledger".
-- - Zero dependencies on public, hermes_control, jurisprudence_internal, or jurisprudence_public.
-- - Zero runtime LOGIN roles, zero passwords, zero migration-principal credentials.
-- - TRUSTED SUPERUSER BOOTSTRAP PREREQUISITE: Drizzle applies this file atomically in a single
--   transaction. Migration 0001 MUST be executed only by an explicitly trusted PostgreSQL
--   administrative superuser (rolsuper = true in pg_catalog.pg_roles). Non-superuser CREATEROLE
--   is rejected fail-closed because PostgreSQL 16/17 automatically grants the creator
--   bootstrap-superuser-owned ADMIN TRUE membership on newly created roles that cannot be
--   self-revoked. Do NOT assume a role named "postgres" is a true superuser; a managed
--   database without a usable superuser principal cannot apply this migration as written and
--   would require a separately authorized administrative bootstrap strategy. The trusted
--   administrative superuser remains outside the application runtime trust boundary (SQL
--   controls cannot restrict a superuser itself).
-- - DEFAULT PRIVILEGES LIMITATION: PostgreSQL grants EXECUTE on new functions to PUBLIC
--   globally, so per-schema ALTER DEFAULT PRIVILEGES ... IN SCHEMA ... REVOKE ALL ON FUNCTIONS
--   FROM PUBLIC does NOT prevent global PUBLIC EXECUTE. Therefore every privileged function
--   here explicitly revokes EXECUTE from PUBLIC by exact signature, and any future migration
--   adding functions must likewise revoke PUBLIC EXECUTE explicitly (or establish a separate
--   administrative global default-privilege policy outside B2 scope).
-- - evidence_ledger_settlement is NOLOGIN with ZERO members; release_daemon_reservation
--   remains completely inaccessible to evidence_ledger_runtime and PUBLIC.
-- - OPERATOR_SETTLED outcome evidence insertion is strictly prohibited in B2 until a trusted
--   operator authority path is separately authorized.
-- - CRITICAL TRUST LIMIT: Stored-row inspection inside release_daemon_reservation does NOT
--   independently authenticate an operator or external Docker state; operator settlement
--   remains deactivated until the future trusted authority is implemented.
-- - Local triggers do NOT by themselves guarantee cross-table atomic event sequencing,
--   post-commit read-back, or global deadlock freedom; those remain V2 coordinator duties.

-- ============================================================================
-- 1. FAIL-CLOSED SUPERUSER GATE & ROLE COLLISION / MEMBERSHIP CHECK
-- ============================================================================
DO $$
DECLARE
  v_is_superuser boolean;
  v_colliding_role text;
BEGIN
  SELECT rolsuper INTO v_is_superuser
  FROM pg_catalog.pg_roles
  WHERE rolname = CURRENT_USER;

  IF v_is_superuser IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Migration 0001 requires an actual PostgreSQL superuser (rolsuper = true) for CURRENT_USER (%); non-superuser CREATEROLE is rejected.', CURRENT_USER;
  END IF;

  SELECT rolname INTO v_colliding_role
  FROM pg_catalog.pg_roles
  WHERE rolname IN (
    'evidence_ledger_owner',
    'evidence_ledger_runtime',
    'evidence_ledger_settlement'
  )
  LIMIT 1;

  IF v_colliding_role IS NOT NULL THEN
    RAISE EXCEPTION 'Preexisting role collision detected: role % already exists. Aborting migration 0001.', v_colliding_role;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members am
    JOIN pg_catalog.pg_roles r ON r.oid = am.roleid
    WHERE r.rolname IN (
      'evidence_ledger_owner',
      'evidence_ledger_runtime',
      'evidence_ledger_settlement'
    )
  ) THEN
    RAISE EXCEPTION 'Preexisting role membership detected in pg_auth_members for prospective evidence ledger roles. Aborting migration 0001.';
  END IF;
END $$;
--> statement-breakpoint

-- ============================================================================
-- 2. DEDICATED NOLOGIN ROLES (LEAST-PRIVILEGE ATTRIBUTES)
-- ============================================================================
CREATE ROLE evidence_ledger_owner WITH NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
--> statement-breakpoint

CREATE ROLE evidence_ledger_runtime WITH NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
--> statement-breakpoint

CREATE ROLE evidence_ledger_settlement WITH NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
--> statement-breakpoint

-- ============================================================================
-- 3. PUBLIC LOCKDOWN & EXACT NINE-TABLE PRIVILEGE MATRIX (WHILE MIGRATION PRINCIPAL OWNS OBJECTS)
-- ============================================================================
REVOKE ALL ON SCHEMA "evidence_dispatch_ledger" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA "evidence_dispatch_ledger" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ALL SEQUENCES IN SCHEMA "evidence_dispatch_ledger" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "evidence_dispatch_ledger" FROM PUBLIC;
--> statement-breakpoint

GRANT USAGE ON SCHEMA "evidence_dispatch_ledger" TO evidence_ledger_runtime;
--> statement-breakpoint
GRANT USAGE ON SCHEMA "evidence_dispatch_ledger" TO evidence_ledger_settlement;
--> statement-breakpoint

REVOKE ALL ON TABLE "evidence_dispatch_ledger"."evidence_daemon_anchors" FROM PUBLIC, evidence_ledger_runtime, evidence_ledger_settlement;
--> statement-breakpoint
REVOKE ALL ON TABLE "evidence_dispatch_ledger"."evidence_session_ownership" FROM PUBLIC, evidence_ledger_runtime, evidence_ledger_settlement;
--> statement-breakpoint
REVOKE ALL ON TABLE "evidence_dispatch_ledger"."evidence_identity_registry" FROM PUBLIC, evidence_ledger_runtime, evidence_ledger_settlement;
--> statement-breakpoint
REVOKE ALL ON TABLE "evidence_dispatch_ledger"."evidence_dispatch_claims" FROM PUBLIC, evidence_ledger_runtime, evidence_ledger_settlement;
--> statement-breakpoint
REVOKE ALL ON TABLE "evidence_dispatch_ledger"."evidence_dispatch_attempts" FROM PUBLIC, evidence_ledger_runtime, evidence_ledger_settlement;
--> statement-breakpoint
REVOKE ALL ON TABLE "evidence_dispatch_ledger"."evidence_dispatch_events" FROM PUBLIC, evidence_ledger_runtime, evidence_ledger_settlement;
--> statement-breakpoint
REVOKE ALL ON TABLE "evidence_dispatch_ledger"."evidence_daemon_reservations" FROM PUBLIC, evidence_ledger_runtime, evidence_ledger_settlement;
--> statement-breakpoint
REVOKE ALL ON TABLE "evidence_dispatch_ledger"."evidence_dispatch_outcome_evidence" FROM PUBLIC, evidence_ledger_runtime, evidence_ledger_settlement;
--> statement-breakpoint
REVOKE ALL ON TABLE "evidence_dispatch_ledger"."evidence_session_safety_latches" FROM PUBLIC, evidence_ledger_runtime, evidence_ledger_settlement;
--> statement-breakpoint

-- Append-only tables: runtime receives SELECT + INSERT only (zero UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER)
GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."evidence_daemon_anchors" TO evidence_ledger_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."evidence_session_ownership" TO evidence_ledger_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."evidence_identity_registry" TO evidence_ledger_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."evidence_dispatch_attempts" TO evidence_ledger_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."evidence_dispatch_events" TO evidence_ledger_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."evidence_dispatch_outcome_evidence" TO evidence_ledger_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."evidence_session_safety_latches" TO evidence_ledger_runtime;
--> statement-breakpoint

-- Reservations: runtime receives SELECT + INSERT only (NO direct UPDATE; settlement uses restricted SECURITY DEFINER function)
GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."evidence_daemon_reservations" TO evidence_ledger_runtime;
--> statement-breakpoint

-- Claims: runtime receives SELECT + INSERT + strictly column-scoped UPDATE on the seven mutable lifecycle columns
GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."evidence_dispatch_claims" TO evidence_ledger_runtime;
--> statement-breakpoint
GRANT UPDATE (
  "status",
  "lock_version",
  "boundary_entered_at",
  "boundary_entered_at_iso",
  "boundary_attempt_id",
  "terminalized_at",
  "terminalized_at_iso"
) ON TABLE "evidence_dispatch_ledger"."evidence_dispatch_claims" TO evidence_ledger_runtime;
--> statement-breakpoint

-- ============================================================================
-- 4. HISTORICAL IMMUTABILITY & OUTCOME EVIDENCE INSERT GUARD FUNCTIONS
-- ============================================================================
CREATE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Historical immutability violation: % on %.% is strictly prohibited.',
    TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME;
END;
$$;
--> statement-breakpoint

CREATE FUNCTION "evidence_dispatch_ledger"."guard_outcome_evidence_insert"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.category = 'OPERATOR_SETTLED' THEN
    RAISE EXCEPTION 'OPERATOR_SETTLED outcome evidence insertion is strictly prohibited in B2 until a trusted operator authority path is separately authorized.';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- ============================================================================
-- 5. CLAIM INITIAL INSERT & STATE-TRANSITION GUARD FUNCTIONS
-- ============================================================================
CREATE FUNCTION "evidence_dispatch_ledger"."guard_dispatch_claims_insert"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.status <> 'CLAIMED' THEN
    RAISE EXCEPTION 'Claim INSERT must start in status CLAIMED (got %).', NEW.status;
  END IF;

  IF NEW.lock_version <> 1 THEN
    RAISE EXCEPTION 'Claim INSERT must start with lock_version = 1 (got %).', NEW.lock_version;
  END IF;

  IF NEW.boundary_entered_at IS NOT NULL
     OR NEW.boundary_entered_at_iso IS NOT NULL
     OR NEW.boundary_attempt_id IS NOT NULL THEN
    RAISE EXCEPTION 'Claim INSERT cannot pre-populate boundary_entered_at or boundary_attempt_id.';
  END IF;

  IF NEW.terminalized_at IS NOT NULL
     OR NEW.terminalized_at_iso IS NOT NULL THEN
    RAISE EXCEPTION 'Claim INSERT cannot pre-populate terminalized_at.';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint

CREATE FUNCTION "evidence_dispatch_ledger"."guard_dispatch_claims_update"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  -- 1. Preserve all immutable claim identity, target, generation, and historical auth fields
  IF NEW.claim_id IS DISTINCT FROM OLD.claim_id
     OR NEW.claim_identity_kind IS DISTINCT FROM OLD.claim_identity_kind
     OR NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.ticket_id IS DISTINCT FROM OLD.ticket_id
     OR NEW.signed_run_id IS DISTINCT FROM OLD.signed_run_id
     OR NEW.operation_type IS DISTINCT FROM OLD.operation_type
     OR NEW.resource_generation IS DISTINCT FROM OLD.resource_generation
     OR NEW.target_resource_identity IS DISTINCT FROM OLD.target_resource_identity
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.command_spec_digest IS DISTINCT FROM OLD.command_spec_digest
     OR NEW.expected_daemon_server_id IS DISTINCT FROM OLD.expected_daemon_server_id
     OR NEW.expected_docker_context IS DISTINCT FROM OLD.expected_docker_context
     OR NEW.expected_docker_endpoint IS DISTINCT FROM OLD.expected_docker_endpoint
     OR NEW.claimed_at IS DISTINCT FROM OLD.claimed_at
     OR NEW.claimed_at_iso IS DISTINCT FROM OLD.claimed_at_iso
     OR NEW.auth_signed_grant_digest IS DISTINCT FROM OLD.auth_signed_grant_digest
     OR NEW.auth_key_id IS DISTINCT FROM OLD.auth_key_id
     OR NEW.auth_ticket_id IS DISTINCT FROM OLD.auth_ticket_id
     OR NEW.auth_session_id IS DISTINCT FROM OLD.auth_session_id
     OR NEW.auth_operator_identity IS DISTINCT FROM OLD.auth_operator_identity
     OR NEW.auth_authorized_run_id IS DISTINCT FROM OLD.auth_authorized_run_id
     OR NEW.auth_permitted_operations IS DISTINCT FROM OLD.auth_permitted_operations
     OR NEW.auth_provisioning_expires_at IS DISTINCT FROM OLD.auth_provisioning_expires_at
     OR NEW.auth_provisioning_expires_at_iso IS DISTINCT FROM OLD.auth_provisioning_expires_at_iso
     OR NEW.auth_cleanup_grace_period_expires_at IS DISTINCT FROM OLD.auth_cleanup_grace_period_expires_at
     OR NEW.auth_cleanup_grace_period_expires_at_iso IS DISTINCT FROM OLD.auth_cleanup_grace_period_expires_at_iso
     OR NEW.auth_target_daemon_server_id IS DISTINCT FROM OLD.auth_target_daemon_server_id
     OR NEW.auth_target_docker_context IS DISTINCT FROM OLD.auth_target_docker_context
     OR NEW.auth_target_docker_endpoint IS DISTINCT FROM OLD.auth_target_docker_endpoint
     OR NEW.auth_target_immutable_image_digest IS DISTINCT FROM OLD.auth_target_immutable_image_digest
     OR NEW.auth_recorded_at IS DISTINCT FROM OLD.auth_recorded_at
     OR NEW.auth_recorded_at_iso IS DISTINCT FROM OLD.auth_recorded_at_iso
     OR NEW.auth_execution_authority IS DISTINCT FROM OLD.auth_execution_authority THEN
    RAISE EXCEPTION 'Forbidden mutation of immutable claim or authorization provenance column on claim %.', OLD.claim_id;
  END IF;

  -- 2. Terminal claims are strictly immutable
  IF OLD.status IN ('SUCCEEDED', 'FAILED_CONFIRMED', 'BLOCKED') THEN
    RAISE EXCEPTION 'Terminal claim % (status %) cannot be mutated.', OLD.claim_id, OLD.status;
  END IF;

  -- 3. Enforce legal P3-I1 state transitions
  IF NOT (
    (OLD.status = 'CLAIMED' AND NEW.status IN ('DISPATCH_BOUNDARY_ENTERED', 'FAILED_CONFIRMED', 'BLOCKED'))
    OR (OLD.status = 'DISPATCH_BOUNDARY_ENTERED' AND NEW.status IN ('SUCCEEDED', 'FAILED_CONFIRMED', 'OUTCOME_UNKNOWN', 'BLOCKED'))
    OR (OLD.status = 'OUTCOME_UNKNOWN' AND NEW.status = 'BLOCKED')
  ) THEN
    RAISE EXCEPTION 'Illegal claim state transition from % to % on claim %.', OLD.status, NEW.status, OLD.claim_id;
  END IF;

  -- 4. Optimistic CAS lock_version increment
  IF NEW.lock_version IS DISTINCT FROM OLD.lock_version + 1 THEN
    RAISE EXCEPTION 'Claim UPDATE must increment lock_version by 1 (expected %, got %).', OLD.lock_version + 1, NEW.lock_version;
  END IF;

  -- 5. Preserve previously established boundary timestamps/identity and original ISO strings
  IF OLD.boundary_entered_at IS NOT NULL THEN
    IF NEW.boundary_entered_at IS DISTINCT FROM OLD.boundary_entered_at
       OR NEW.boundary_entered_at_iso IS DISTINCT FROM OLD.boundary_entered_at_iso
       OR NEW.boundary_attempt_id IS DISTINCT FROM OLD.boundary_attempt_id THEN
      RAISE EXCEPTION 'Previously established boundary fields cannot be rewritten on claim %.', OLD.claim_id;
    END IF;
  END IF;

  IF OLD.terminalized_at IS NOT NULL THEN
    IF NEW.terminalized_at IS DISTINCT FROM OLD.terminalized_at
       OR NEW.terminalized_at_iso IS DISTINCT FROM OLD.terminalized_at_iso THEN
      RAISE EXCEPTION 'Previously established terminalized fields cannot be rewritten on claim %.', OLD.claim_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- ============================================================================
-- 6. RESERVATION INITIAL INSERT & RELEASE-ONLY GUARD FUNCTIONS
-- ============================================================================
CREATE FUNCTION "evidence_dispatch_ledger"."guard_daemon_reservations_insert"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.state <> 'ACTIVE_RESERVED' THEN
    RAISE EXCEPTION 'Reservation INSERT must start in state ACTIVE_RESERVED (got %).', NEW.state;
  END IF;

  IF NEW.released_at IS NOT NULL
     OR NEW.released_at_iso IS NOT NULL
     OR NEW.release_reason IS NOT NULL THEN
    RAISE EXCEPTION 'Reservation INSERT cannot pre-populate release fields.';
  END IF;

  IF NEW.expires_at IS NOT NULL THEN
    RAISE EXCEPTION 'Reservation expires_at must be NULL (no timeout theft).';
  END IF;

  IF NEW.is_execution_capability IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Reservation is_execution_capability must be false.';
  END IF;

  IF NEW.boundary_event_status IS DISTINCT FROM 'DISPATCH_BOUNDARY_ENTERED' THEN
    RAISE EXCEPTION 'Reservation boundary_event_status must be DISPATCH_BOUNDARY_ENTERED.';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint

CREATE FUNCTION "evidence_dispatch_ledger"."guard_daemon_reservations_update"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.reservation_id IS DISTINCT FROM OLD.reservation_id
     OR NEW.daemon_server_id IS DISTINCT FROM OLD.daemon_server_id
     OR NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.claim_id IS DISTINCT FROM OLD.claim_id
     OR NEW.dispatch_attempt_id IS DISTINCT FROM OLD.dispatch_attempt_id
     OR NEW.owner_boot_id IS DISTINCT FROM OLD.owner_boot_id
     OR NEW.boundary_event_id IS DISTINCT FROM OLD.boundary_event_id
     OR NEW.boundary_lock_version IS DISTINCT FROM OLD.boundary_lock_version
     OR NEW.boundary_event_status IS DISTINCT FROM OLD.boundary_event_status
     OR NEW.reserved_at IS DISTINCT FROM OLD.reserved_at
     OR NEW.reserved_at_iso IS DISTINCT FROM OLD.reserved_at_iso
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.is_execution_capability IS DISTINCT FROM OLD.is_execution_capability THEN
    RAISE EXCEPTION 'Forbidden mutation of immutable reservation identity or boundary binding on reservation %.', OLD.reservation_id;
  END IF;

  IF OLD.state <> 'ACTIVE_RESERVED' OR NEW.state <> 'RELEASED' THEN
    RAISE EXCEPTION 'Reservation % can only transition from ACTIVE_RESERVED to RELEASED (got % -> %).', OLD.reservation_id, OLD.state, NEW.state;
  END IF;

  IF NEW.released_at IS NULL
     OR NEW.released_at_iso IS NULL
     OR NEW.release_reason NOT IN ('POST_STATE_VERIFIED_TERMINAL_SETTLED', 'OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED')
     OR NEW.released_at < OLD.reserved_at THEN
    RAISE EXCEPTION 'Reservation % release requires valid released_at, released_at_iso, and release_reason.', OLD.reservation_id;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- ============================================================================
-- 7. RESTRICTED CANONICAL LOCKING FUNCTIONS (V2 TRANSACTIONAL FOUNDATION)
-- ============================================================================
CREATE FUNCTION "evidence_dispatch_ledger"."lock_daemon_and_session"(
  p_daemon_server_id varchar(128),
  p_session_id uuid,
  p_expected_owner_boot_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_anchor_daemon varchar(128);
  v_session_daemon varchar(128);
  v_owner_boot_id uuid;
BEGIN
  -- Canonical lock order: 1. DAEMON -> 2. SESSION
  SELECT a.daemon_server_id
  INTO v_anchor_daemon
  FROM "evidence_dispatch_ledger"."evidence_daemon_anchors" a
  WHERE a.daemon_server_id = p_daemon_server_id
  FOR UPDATE;

  IF v_anchor_daemon IS NULL THEN
    RAISE EXCEPTION 'Daemon anchor % not found for locking.', p_daemon_server_id;
  END IF;

  SELECT s.daemon_server_id, s.owner_boot_id
  INTO v_session_daemon, v_owner_boot_id
  FROM "evidence_dispatch_ledger"."evidence_session_ownership" s
  WHERE s.session_id = p_session_id
  FOR UPDATE;

  IF v_session_daemon IS NULL THEN
    RAISE EXCEPTION 'Session ownership % not found for locking.', p_session_id;
  END IF;

  IF v_session_daemon IS DISTINCT FROM p_daemon_server_id
     OR v_owner_boot_id IS DISTINCT FROM p_expected_owner_boot_id THEN
    RAISE EXCEPTION 'Session % ownership binding mismatch (expected daemon/boot %, %, got %, %).',
      p_session_id, p_daemon_server_id, p_expected_owner_boot_id, v_session_daemon, v_owner_boot_id;
  END IF;
END;
$$;
--> statement-breakpoint

CREATE FUNCTION "evidence_dispatch_ledger"."lock_claim_scope"(
  p_daemon_server_id varchar(128),
  p_session_id uuid,
  p_expected_owner_boot_id uuid,
  p_claim_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_claim_session uuid;
  v_claim_daemon varchar(128);
BEGIN
  -- Canonical lock order: 1. DAEMON -> 2. SESSION -> 3. CLAIM
  PERFORM "evidence_dispatch_ledger"."lock_daemon_and_session"(
    p_daemon_server_id,
    p_session_id,
    p_expected_owner_boot_id
  );

  SELECT c.session_id, c.expected_daemon_server_id
  INTO v_claim_session, v_claim_daemon
  FROM "evidence_dispatch_ledger"."evidence_dispatch_claims" c
  WHERE c.claim_id = p_claim_id
  FOR UPDATE;

  IF v_claim_session IS NULL THEN
    RAISE EXCEPTION 'Dispatch claim % not found for locking.', p_claim_id;
  END IF;

  IF v_claim_session IS DISTINCT FROM p_session_id
     OR v_claim_daemon IS DISTINCT FROM p_daemon_server_id THEN
    RAISE EXCEPTION 'Claim % binding mismatch with session % / daemon %.',
      p_claim_id, p_session_id, p_daemon_server_id;
  END IF;
END;
$$;
--> statement-breakpoint

-- ============================================================================
-- 8. RESTRICTED RESERVATION SETTLEMENT RELEASE FUNCTION (SETTLEMENT ROLE ONLY)
-- ============================================================================
CREATE FUNCTION "evidence_dispatch_ledger"."release_daemon_reservation"(
  p_daemon_server_id varchar(128),
  p_session_id uuid,
  p_expected_owner_boot_id uuid,
  p_claim_id uuid,
  p_dispatch_attempt_id uuid,
  p_expected_boundary_event_id uuid,
  p_expected_boundary_lock_version integer,
  p_expected_claim_lock_version integer,
  p_evidence_id uuid,
  p_released_at timestamptz,
  p_released_at_iso text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_claim_status varchar(32);
  v_claim_lock_version integer;
  v_claim_attempt_id uuid;
  v_claim_terminalized_at timestamptz;
  v_event_count integer;
  v_min_seq integer;
  v_max_seq integer;
  v_boundary_occurred_at timestamptz;
  v_terminal_to_status varchar(32);
  v_terminal_lock_version integer;
  v_terminal_occurred_at timestamptz;
  v_evidence_category varchar(32);
  v_evidence_mock_derived boolean;
  v_evidence_recorded_at timestamptz;
  v_res_state varchar(32);
  v_res_reserved_at timestamptz;
  v_res_daemon varchar(128);
  v_res_session uuid;
  v_res_owner_boot uuid;
  v_res_attempt uuid;
  v_res_boundary_event uuid;
  v_res_boundary_lock integer;
  v_derived_release_reason varchar(64);
BEGIN
  -- 1 & 2 & 3. Canonical lock order: DAEMON -> SESSION -> CLAIM
  PERFORM "evidence_dispatch_ledger"."lock_claim_scope"(
    p_daemon_server_id,
    p_session_id,
    p_expected_owner_boot_id,
    p_claim_id
  );

  SELECT c.status, c.lock_version, c.boundary_attempt_id, c.terminalized_at
  INTO v_claim_status, v_claim_lock_version, v_claim_attempt_id, v_claim_terminalized_at
  FROM "evidence_dispatch_ledger"."evidence_dispatch_claims" c
  WHERE c.claim_id = p_claim_id;

  IF v_claim_lock_version IS DISTINCT FROM p_expected_claim_lock_version THEN
    RAISE EXCEPTION 'Claim % lock_version mismatch (expected %, got %).',
      p_claim_id, p_expected_claim_lock_version, v_claim_lock_version;
  END IF;

  IF v_claim_status = 'OUTCOME_UNKNOWN' THEN
    RAISE EXCEPTION 'Claim % in OUTCOME_UNKNOWN can never be released.', p_claim_id;
  END IF;

  IF v_claim_status NOT IN ('SUCCEEDED', 'FAILED_CONFIRMED', 'BLOCKED') THEN
    RAISE EXCEPTION 'Claim % is not in a terminal state (status %).', p_claim_id, v_claim_status;
  END IF;

  IF v_claim_attempt_id IS DISTINCT FROM p_dispatch_attempt_id THEN
    RAISE EXCEPTION 'Claim % boundary_attempt_id mismatch.', p_claim_id;
  END IF;

  -- 4. Lock related records: ATTEMPT -> EVENT HISTORY CONTINUITY -> OUTCOME EVIDENCE -> RESERVATION
  IF NOT EXISTS (
    SELECT 1
    FROM "evidence_dispatch_ledger"."evidence_dispatch_attempts" a
    WHERE a.claim_id = p_claim_id
      AND a.dispatch_attempt_id = p_dispatch_attempt_id
    FOR UPDATE
  ) THEN
    RAISE EXCEPTION 'Dispatch attempt % for claim % not found.', p_dispatch_attempt_id, p_claim_id;
  END IF;

  -- Verify complete contiguous event sequence (1..v_claim_lock_version) without gaps
  SELECT COUNT(*)::integer, MIN(e.sequence), MAX(e.sequence)
  INTO v_event_count, v_min_seq, v_max_seq
  FROM "evidence_dispatch_ledger"."evidence_dispatch_events" e
  WHERE e.claim_id = p_claim_id;

  IF v_event_count IS DISTINCT FROM v_claim_lock_version
     OR v_min_seq IS DISTINCT FROM 1
     OR v_max_seq IS DISTINCT FROM v_claim_lock_version THEN
    RAISE EXCEPTION 'Claim % event sequence continuity check failed (count %, min %, max %, claim lock_version %).',
      p_claim_id, v_event_count, v_min_seq, v_max_seq, v_claim_lock_version;
  END IF;

  IF p_expected_boundary_lock_version >= v_claim_lock_version THEN
    RAISE EXCEPTION 'Boundary lock_version % must precede terminal lock_version % on claim %.',
      p_expected_boundary_lock_version, v_claim_lock_version, p_claim_id;
  END IF;

  SELECT e.occurred_at
  INTO v_boundary_occurred_at
  FROM "evidence_dispatch_ledger"."evidence_dispatch_events" e
  WHERE e.claim_id = p_claim_id
    AND e.event_id = p_expected_boundary_event_id
    AND e.resulting_lock_version = p_expected_boundary_lock_version
    AND e.to_status = 'DISPATCH_BOUNDARY_ENTERED'
    AND e.attempt_id = p_dispatch_attempt_id
  FOR UPDATE;

  IF v_boundary_occurred_at IS NULL THEN
    RAISE EXCEPTION 'Committed DISPATCH_BOUNDARY_ENTERED event % (version %) for claim % not found.',
      p_expected_boundary_event_id, p_expected_boundary_lock_version, p_claim_id;
  END IF;

  -- Verify matching terminal head event at sequence = v_claim_lock_version
  SELECT e.to_status, e.resulting_lock_version, e.occurred_at
  INTO v_terminal_to_status, v_terminal_lock_version, v_terminal_occurred_at
  FROM "evidence_dispatch_ledger"."evidence_dispatch_events" e
  WHERE e.claim_id = p_claim_id
    AND e.sequence = v_claim_lock_version
  FOR UPDATE;

  IF v_terminal_to_status IS DISTINCT FROM v_claim_status
     OR v_terminal_lock_version IS DISTINCT FROM v_claim_lock_version
     OR v_terminal_occurred_at IS DISTINCT FROM v_claim_terminalized_at THEN
    RAISE EXCEPTION 'Claim % terminal head event mismatch with claim state.', p_claim_id;
  END IF;

  SELECT oe.category, oe.mock_derived, oe.recorded_at
  INTO v_evidence_category, v_evidence_mock_derived, v_evidence_recorded_at
  FROM "evidence_dispatch_ledger"."evidence_dispatch_outcome_evidence" oe
  WHERE oe.evidence_id = p_evidence_id
    AND oe.claim_id = p_claim_id
    AND oe.dispatch_attempt_id = p_dispatch_attempt_id
  FOR UPDATE;

  IF v_evidence_category IS NULL THEN
    RAISE EXCEPTION 'Outcome evidence % for claim % / attempt % not found.',
      p_evidence_id, p_claim_id, p_dispatch_attempt_id;
  END IF;

  IF v_evidence_mock_derived IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Mock-derived outcome evidence % cannot settle a reservation.', p_evidence_id;
  END IF;

  IF v_evidence_recorded_at < v_boundary_occurred_at
     OR v_evidence_recorded_at > p_released_at THEN
    RAISE EXCEPTION 'Outcome evidence % chronology violation for claim %.', p_evidence_id, p_claim_id;
  END IF;

  IF v_claim_status = 'SUCCEEDED' THEN
    IF v_evidence_category <> 'POST_STATE_VERIFIED_SUCCESS' THEN
      RAISE EXCEPTION 'SUCCEEDED claim % requires POST_STATE_VERIFIED_SUCCESS evidence (got %).',
        p_claim_id, v_evidence_category;
    END IF;
    v_derived_release_reason := 'POST_STATE_VERIFIED_TERMINAL_SETTLED';
  ELSIF v_claim_status IN ('FAILED_CONFIRMED', 'BLOCKED') THEN
    IF v_evidence_category <> 'OPERATOR_SETTLED' THEN
      RAISE EXCEPTION 'Claim % (status %) requires OPERATOR_SETTLED evidence (got %).',
        p_claim_id, v_claim_status, v_evidence_category;
    END IF;
    v_derived_release_reason := 'OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED';
  ELSE
    RAISE EXCEPTION 'Unsupported terminal status % for reservation release.', v_claim_status;
  END IF;

  SELECT
    r.state,
    r.reserved_at,
    r.daemon_server_id,
    r.session_id,
    r.owner_boot_id,
    r.dispatch_attempt_id,
    r.boundary_event_id,
    r.boundary_lock_version
  INTO
    v_res_state,
    v_res_reserved_at,
    v_res_daemon,
    v_res_session,
    v_res_owner_boot,
    v_res_attempt,
    v_res_boundary_event,
    v_res_boundary_lock
  FROM "evidence_dispatch_ledger"."evidence_daemon_reservations" r
  WHERE r.claim_id = p_claim_id
  FOR UPDATE;

  IF v_res_state IS NULL THEN
    RAISE EXCEPTION 'Reservation for claim % not found.', p_claim_id;
  END IF;

  IF v_res_state <> 'ACTIVE_RESERVED' THEN
    RAISE EXCEPTION 'Reservation for claim % is already % (repeat release/reactivation prohibited).',
      p_claim_id, v_res_state;
  END IF;

  IF v_res_daemon IS DISTINCT FROM p_daemon_server_id
     OR v_res_session IS DISTINCT FROM p_session_id
     OR v_res_owner_boot IS DISTINCT FROM p_expected_owner_boot_id
     OR v_res_attempt IS DISTINCT FROM p_dispatch_attempt_id
     OR v_res_boundary_event IS DISTINCT FROM p_expected_boundary_event_id
     OR v_res_boundary_lock IS DISTINCT FROM p_expected_boundary_lock_version THEN
    RAISE EXCEPTION 'Reservation binding mismatch for claim %.', p_claim_id;
  END IF;

  IF p_released_at IS NULL OR p_released_at_iso IS NULL
     OR v_res_reserved_at < v_boundary_occurred_at
     OR v_claim_terminalized_at < v_res_reserved_at
     OR p_released_at < v_res_reserved_at
     OR (v_claim_terminalized_at IS NOT NULL AND p_released_at < v_claim_terminalized_at) THEN
    RAISE EXCEPTION 'Invalid settlement chronology for claim % reservation release.', p_claim_id;
  END IF;

  UPDATE "evidence_dispatch_ledger"."evidence_daemon_reservations"
  SET
    state = 'RELEASED',
    released_at = p_released_at,
    released_at_iso = p_released_at_iso,
    release_reason = v_derived_release_reason
  WHERE claim_id = p_claim_id
    AND state = 'ACTIVE_RESERVED';
END;
$$;
--> statement-breakpoint

-- ============================================================================
-- 9. TRIGGER ATTACHMENTS (WHILE MIGRATION PRINCIPAL STILL OWNS TABLES & FUNCTIONS)
-- ============================================================================
-- 7 fully append-only tables: block UPDATE, DELETE, and TRUNCATE
CREATE TRIGGER "evidence_daemon_anchors_immutable_row_trg"
  BEFORE UPDATE OR DELETE ON "evidence_dispatch_ledger"."evidence_daemon_anchors"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint
CREATE TRIGGER "evidence_daemon_anchors_immutable_truncate_trg"
  BEFORE TRUNCATE ON "evidence_dispatch_ledger"."evidence_daemon_anchors"
  FOR EACH STATEMENT EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint

CREATE TRIGGER "evidence_session_ownership_immutable_row_trg"
  BEFORE UPDATE OR DELETE ON "evidence_dispatch_ledger"."evidence_session_ownership"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint
CREATE TRIGGER "evidence_session_ownership_immutable_truncate_trg"
  BEFORE TRUNCATE ON "evidence_dispatch_ledger"."evidence_session_ownership"
  FOR EACH STATEMENT EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint

CREATE TRIGGER "evidence_identity_registry_immutable_row_trg"
  BEFORE UPDATE OR DELETE ON "evidence_dispatch_ledger"."evidence_identity_registry"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint
CREATE TRIGGER "evidence_identity_registry_immutable_truncate_trg"
  BEFORE TRUNCATE ON "evidence_dispatch_ledger"."evidence_identity_registry"
  FOR EACH STATEMENT EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint

CREATE TRIGGER "evidence_dispatch_attempts_immutable_row_trg"
  BEFORE UPDATE OR DELETE ON "evidence_dispatch_ledger"."evidence_dispatch_attempts"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint
CREATE TRIGGER "evidence_dispatch_attempts_immutable_truncate_trg"
  BEFORE TRUNCATE ON "evidence_dispatch_ledger"."evidence_dispatch_attempts"
  FOR EACH STATEMENT EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint

CREATE TRIGGER "evidence_dispatch_events_immutable_row_trg"
  BEFORE UPDATE OR DELETE ON "evidence_dispatch_ledger"."evidence_dispatch_events"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint
CREATE TRIGGER "evidence_dispatch_events_immutable_truncate_trg"
  BEFORE TRUNCATE ON "evidence_dispatch_ledger"."evidence_dispatch_events"
  FOR EACH STATEMENT EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint

CREATE TRIGGER "evidence_dispatch_outcome_evidence_insert_guard_trg"
  BEFORE INSERT ON "evidence_dispatch_ledger"."evidence_dispatch_outcome_evidence"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."guard_outcome_evidence_insert"();
--> statement-breakpoint
CREATE TRIGGER "evidence_dispatch_outcome_evidence_immutable_row_trg"
  BEFORE UPDATE OR DELETE ON "evidence_dispatch_ledger"."evidence_dispatch_outcome_evidence"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint
CREATE TRIGGER "evidence_dispatch_outcome_evidence_immutable_truncate_trg"
  BEFORE TRUNCATE ON "evidence_dispatch_ledger"."evidence_dispatch_outcome_evidence"
  FOR EACH STATEMENT EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint

CREATE TRIGGER "evidence_session_safety_latches_immutable_row_trg"
  BEFORE UPDATE OR DELETE ON "evidence_dispatch_ledger"."evidence_session_safety_latches"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint
CREATE TRIGGER "evidence_session_safety_latches_immutable_truncate_trg"
  BEFORE TRUNCATE ON "evidence_dispatch_ledger"."evidence_session_safety_latches"
  FOR EACH STATEMENT EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint

-- Claims & reservations: block DELETE/TRUNCATE and guard INSERT/UPDATE
CREATE TRIGGER "evidence_dispatch_claims_no_delete_trg"
  BEFORE DELETE ON "evidence_dispatch_ledger"."evidence_dispatch_claims"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint
CREATE TRIGGER "evidence_dispatch_claims_no_truncate_trg"
  BEFORE TRUNCATE ON "evidence_dispatch_ledger"."evidence_dispatch_claims"
  FOR EACH STATEMENT EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint
CREATE TRIGGER "evidence_dispatch_claims_insert_guard_trg"
  BEFORE INSERT ON "evidence_dispatch_ledger"."evidence_dispatch_claims"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."guard_dispatch_claims_insert"();
--> statement-breakpoint
CREATE TRIGGER "evidence_dispatch_claims_update_guard_trg"
  BEFORE UPDATE ON "evidence_dispatch_ledger"."evidence_dispatch_claims"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."guard_dispatch_claims_update"();
--> statement-breakpoint

CREATE TRIGGER "evidence_daemon_reservations_no_delete_trg"
  BEFORE DELETE ON "evidence_dispatch_ledger"."evidence_daemon_reservations"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint
CREATE TRIGGER "evidence_daemon_reservations_no_truncate_trg"
  BEFORE TRUNCATE ON "evidence_dispatch_ledger"."evidence_daemon_reservations"
  FOR EACH STATEMENT EXECUTE FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"();
--> statement-breakpoint
CREATE TRIGGER "evidence_daemon_reservations_insert_guard_trg"
  BEFORE INSERT ON "evidence_dispatch_ledger"."evidence_daemon_reservations"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."guard_daemon_reservations_insert"();
--> statement-breakpoint
CREATE TRIGGER "evidence_daemon_reservations_update_guard_trg"
  BEFORE UPDATE ON "evidence_dispatch_ledger"."evidence_daemon_reservations"
  FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"."guard_daemon_reservations_update"();
--> statement-breakpoint

-- ============================================================================
-- 10. EXPLICIT FUNCTION EXECUTE ISOLATION (ALL 9 FUNCTIONS BY EXACT SIGNATURE)
-- ============================================================================
REVOKE ALL ON FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "evidence_dispatch_ledger"."guard_outcome_evidence_insert"() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "evidence_dispatch_ledger"."guard_dispatch_claims_insert"() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "evidence_dispatch_ledger"."guard_dispatch_claims_update"() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "evidence_dispatch_ledger"."guard_daemon_reservations_insert"() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "evidence_dispatch_ledger"."guard_daemon_reservations_update"() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "evidence_dispatch_ledger"."lock_daemon_and_session"(varchar, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "evidence_dispatch_ledger"."lock_claim_scope"(varchar, uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "evidence_dispatch_ledger"."release_daemon_reservation"(varchar, uuid, uuid, uuid, uuid, uuid, integer, integer, uuid, timestamptz, text) FROM PUBLIC;
--> statement-breakpoint

GRANT EXECUTE ON FUNCTION "evidence_dispatch_ledger"."lock_daemon_and_session"(varchar, uuid, uuid) TO evidence_ledger_runtime;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "evidence_dispatch_ledger"."lock_claim_scope"(varchar, uuid, uuid, uuid) TO evidence_ledger_runtime;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "evidence_dispatch_ledger"."release_daemon_reservation"(varchar, uuid, uuid, uuid, uuid, uuid, integer, integer, uuid, timestamptz, text) TO evidence_ledger_settlement;
--> statement-breakpoint

-- ============================================================================
-- 11. FINAL DIRECT OWNERSHIP TRANSFER (BY TRUSTED SUPERUSER; NO SELF-GRANT)
-- ============================================================================
ALTER SCHEMA "evidence_dispatch_ledger" OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER TABLE "evidence_dispatch_ledger"."evidence_daemon_anchors" OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER TABLE "evidence_dispatch_ledger"."evidence_session_ownership" OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER TABLE "evidence_dispatch_ledger"."evidence_identity_registry" OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER TABLE "evidence_dispatch_ledger"."evidence_dispatch_claims" OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER TABLE "evidence_dispatch_ledger"."evidence_dispatch_attempts" OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER TABLE "evidence_dispatch_ledger"."evidence_dispatch_events" OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER TABLE "evidence_dispatch_ledger"."evidence_daemon_reservations" OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER TABLE "evidence_dispatch_ledger"."evidence_dispatch_outcome_evidence" OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER TABLE "evidence_dispatch_ledger"."evidence_session_safety_latches" OWNER TO evidence_ledger_owner;
--> statement-breakpoint

ALTER FUNCTION "evidence_dispatch_ledger"."prevent_append_only_mutation"() OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER FUNCTION "evidence_dispatch_ledger"."guard_outcome_evidence_insert"() OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER FUNCTION "evidence_dispatch_ledger"."guard_dispatch_claims_insert"() OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER FUNCTION "evidence_dispatch_ledger"."guard_dispatch_claims_update"() OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER FUNCTION "evidence_dispatch_ledger"."guard_daemon_reservations_insert"() OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER FUNCTION "evidence_dispatch_ledger"."guard_daemon_reservations_update"() OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER FUNCTION "evidence_dispatch_ledger"."lock_daemon_and_session"(varchar, uuid, uuid) OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER FUNCTION "evidence_dispatch_ledger"."lock_claim_scope"(varchar, uuid, uuid, uuid) OWNER TO evidence_ledger_owner;
--> statement-breakpoint
ALTER FUNCTION "evidence_dispatch_ledger"."release_daemon_reservation"(varchar, uuid, uuid, uuid, uuid, uuid, integer, integer, uuid, timestamptz, text) OWNER TO evidence_ledger_owner;
