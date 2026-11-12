-- Migration 0000 (Isolated Evidence Ledger): Durable Evidence Dispatch Control Ledger
-- TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-B1
--
-- ISOLATION GUARANTEE:
-- - Targets ONLY dedicated logical schema "evidence_dispatch_ledger".
-- - Zero dependencies on public tables, complaints, jurisprudence, hermes_control,
--   or database/migrations/0000..0058.
-- - Contains ZERO roles, ZERO GRANT/REVOKE statements (deferred to future privilege
--   migration 0001), ZERO SQL execution side effects, and ZERO runtime activation.
--
-- TIMESTAMP & IDENTITY FIDELITY:
-- - PostgreSQL `timestamptz` normalizes instants to UTC with microsecond (6-digit)
--   precision and discards original textual ISO-8601 timezone offsets. Every
--   contractual timestamp is therefore paired with an explicit `*_iso` `text`
--   column verified against the exact P3-I1 ISO-8601 offset/calendar regex so
--   strict post-commit read-back preserves exact textual equality (including
--   minute-only precision and arbitrary fractional digits) without truncation or
--   unsafe SQL `::timestamptz` casts. Exact instant correspondence between `*_iso`
--   and `timestamptz` (and sub-microsecond truncation awareness) is validated by
--   the future V2 adapter prior to write.
--
-- DECLARATIVE BOUNDARY VS FUTURE TRANSACTIONAL OBLIGATIONS (V2 ADAPTER):
-- Declarative SQL constraints below enforce entity uniqueness, referential bindings,
-- single active daemon reservation, CLAIM/ATTEMPT UUID separation, immutable statuses/
-- ordinals, paired ISO timestamps, and local payload CHECKs. The following invariants
-- remain EXPLICIT FUTURE TRANSACTIONAL OBLIGATIONS and are NOT claimed to be enforced
-- solely by B1 DDL:
--   1. CANONICAL_LOCK_ORDER_DAEMON_SESSION_CLAIM_RELATED_RECORDS: Future adapter must
--      acquire row/anchor locks strictly in order DAEMON -> SESSION -> CLAIM ->
--      RELATED_RECORDS.
--   2. FIRST_DAEMON_ANCHOR_INSERTION_IDEMPOTENT_UNDER_TX: Idempotent anchor creation
--      inside transaction before first session ownership lock.
--   3. FIRST_SESSION_OWNERSHIP_REGISTRATION_AND_BOOT_IMMUTABILITY: Initial session
--      registration must lock DAEMON anchor, insert unique session_id row without
--      overwriting or transferring ownerBootId across restarts, and verify via
--      post-commit read-back before conferring execution eligibility.
--   4. CLAIM_STATUS_AND_LOCK_VERSION_OPTIMISTIC_CAS: Transitions must conditionally
--      update claims WHERE claim_id = $1 AND status = $expected AND lock_version = $expected
--      with lock_version = expected + 1.
--   5. GENERATION_STRICT_MONOTONICITY_REVALIDATION_UNDER_LOCK: UNIQUE generation tuple
--      prevents duplicates while CHECK (resource_generation >= 1) allows gaps (2, 5, 9),
--      but rejecting out-of-order late inserts (e.g. gen=3 after gen=5) requires
--      in-lock MAX(resource_generation) revalidation.
--   6. CONTIGUOUS_EVENT_SEQUENCE_APPEND_AND_CLAIM_HEAD_SYNC: Contiguous sequences
--      (prev_max + 1 without gaps), exact claims.boundary_attempt_id = attempts.dispatch_attempt_id,
--      and synchronization between claims head status/lock_version and tail event
--      must be enforced atomically by the transition transaction (and future triggers).
--   7. ATOMIC_BOUNDARY_ENTRY_ATTEMPT_EVENT_CAS_RESERVATION_BUNDLE: Boundary persistence
--      must execute Gate A outside DB locks and atomically persist ATTEMPT identity,
--      attempt row, boundary event, claim CAS, and ACTIVE_RESERVED reservation together.
--   8. PERMANENT_LATCH_AND_APPEND_ONLY_TRIGGER_OR_PRIVILEGE_ISOLATION: Blocking UPDATE/
--      DELETE on append-only events, outcome evidence, latches, identity registry,
--      attempts, and ownership owner_boot_id requires future privilege migration 0001
--      and append-only triggers.
--   9. VERIFIED_TERMINAL_RESERVATION_SETTLEMENT_RELEASE_NO_TIMEOUT_THEFT: Releasing
--      ACTIVE_RESERVED -> RELEASED requires verified terminal settlement and may never
--      trigger from timeouts, heartbeats, or restarts.
--  10. POST_COMMIT_READ_BACK_VERIFICATION_OUTSIDE_WRITE_TX: Driver promise resolution
--      is not commit proof; Gate B requires independent post-commit read-back in a
--      fresh transaction/snapshot.
--  11. SESSION_WIDE_REPEATABLE_READ_OR_SERIALIZABLE_RECOVERY_SNAPSHOT: Session recovery
--      reads ownership, latch, reservation, complete claimId inventory, and all active
--      + terminal claim histories in one coherent snapshot.
--  12. CROSS_DAEMON_CONFLICT_AND_SERIALIZABLE_RETRY_BOUNDARY: SERIALIZABLE / 40001
--      retries must re-read before any mutation and never blindly retry uncertain writes.

CREATE SCHEMA "evidence_dispatch_ledger";
--> statement-breakpoint

-- 1. Stable Daemon Coordination Anchor
CREATE TABLE "evidence_dispatch_ledger"."evidence_daemon_anchors" (
  "daemon_server_id" varchar(128) PRIMARY KEY NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "created_at_iso" text NOT NULL,
  CONSTRAINT "evidence_daemon_anchors_id_check" CHECK (char_length("daemon_server_id") BETWEEN 8 AND 128 AND "daemon_server_id" ~ '\S'),
  CONSTRAINT "evidence_daemon_anchors_created_at_iso_check" CHECK ("created_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$')
);
--> statement-breakpoint

-- 2. Immutable Session Ownership (No stored boolean authority bit)
CREATE TABLE "evidence_dispatch_ledger"."evidence_session_ownership" (
  "session_id" uuid PRIMARY KEY NOT NULL,
  "daemon_server_id" varchar(128) NOT NULL,
  "owner_boot_id" uuid NOT NULL,
  "worker_id" varchar(128) NOT NULL,
  "registered_at" timestamp with time zone NOT NULL,
  "registered_at_iso" text NOT NULL,
  CONSTRAINT "evidence_session_ownership_daemon_fk" FOREIGN KEY ("daemon_server_id") REFERENCES "evidence_dispatch_ledger"."evidence_daemon_anchors"("daemon_server_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_session_ownership_session_daemon_uniq" UNIQUE ("session_id", "daemon_server_id"),
  CONSTRAINT "evidence_session_ownership_session_daemon_boot_uniq" UNIQUE ("session_id", "daemon_server_id", "owner_boot_id"),
  CONSTRAINT "evidence_session_ownership_worker_id_check" CHECK (char_length("worker_id") BETWEEN 1 AND 128 AND "worker_id" ~ '\S'),
  CONSTRAINT "evidence_session_ownership_registered_at_iso_check" CHECK ("registered_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$')
);
--> statement-breakpoint

-- 3. Shared Identity Registry (Global CLAIM vs ATTEMPT UUID Collision Protection)
CREATE TABLE "evidence_dispatch_ledger"."evidence_identity_registry" (
  "identity_id" uuid PRIMARY KEY NOT NULL,
  "entity_kind" varchar(16) NOT NULL,
  "registered_at" timestamp with time zone NOT NULL,
  "registered_at_iso" text NOT NULL,
  CONSTRAINT "evidence_identity_registry_id_kind_uniq" UNIQUE ("identity_id", "entity_kind"),
  CONSTRAINT "evidence_identity_registry_kind_check" CHECK ("entity_kind" IN ('CLAIM', 'ATTEMPT')),
  CONSTRAINT "evidence_identity_registry_registered_at_iso_check" CHECK ("registered_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$')
);
--> statement-breakpoint

-- 4. Durable Dispatch Claims + Persisted Historical Authorization Reference
CREATE TABLE "evidence_dispatch_ledger"."evidence_dispatch_claims" (
  "claim_id" uuid PRIMARY KEY NOT NULL,
  "claim_identity_kind" varchar(16) NOT NULL DEFAULT 'CLAIM',
  "session_id" uuid NOT NULL,
  "ticket_id" uuid NOT NULL,
  "signed_run_id" varchar(64) NOT NULL,
  "operation_type" varchar(32) NOT NULL,
  "resource_generation" bigint NOT NULL,
  "target_resource_identity" varchar(512) NOT NULL,
  "idempotency_key" varchar(64) NOT NULL,
  "command_spec_digest" varchar(64) NOT NULL,
  "expected_daemon_server_id" varchar(128) NOT NULL,
  "expected_docker_context" varchar(64) NOT NULL,
  "expected_docker_endpoint" varchar(256) NOT NULL,
  "status" varchar(32) NOT NULL,
  "lock_version" integer NOT NULL,
  "claimed_at" timestamp with time zone NOT NULL,
  "claimed_at_iso" text NOT NULL,
  "boundary_entered_at" timestamp with time zone,
  "boundary_entered_at_iso" text,
  "boundary_attempt_id" uuid,
  "terminalized_at" timestamp with time zone,
  "terminalized_at_iso" text,
  "auth_signed_grant_digest" varchar(64) NOT NULL,
  "auth_key_id" varchar(128) NOT NULL,
  "auth_ticket_id" uuid NOT NULL,
  "auth_session_id" uuid NOT NULL,
  "auth_operator_identity" varchar(128) NOT NULL,
  "auth_authorized_run_id" varchar(64) NOT NULL,
  "auth_permitted_operations" jsonb NOT NULL,
  "auth_provisioning_expires_at" timestamp with time zone NOT NULL,
  "auth_provisioning_expires_at_iso" text NOT NULL,
  "auth_cleanup_grace_period_expires_at" timestamp with time zone NOT NULL,
  "auth_cleanup_grace_period_expires_at_iso" text NOT NULL,
  "auth_target_daemon_server_id" varchar(128) NOT NULL,
  "auth_target_docker_context" varchar(64) NOT NULL,
  "auth_target_docker_endpoint" varchar(256) NOT NULL,
  "auth_target_immutable_image_digest" varchar(71) NOT NULL,
  "auth_recorded_at" timestamp with time zone NOT NULL,
  "auth_recorded_at_iso" text NOT NULL,
  "auth_execution_authority" varchar(32) NOT NULL DEFAULT 'NONE_HISTORICAL_EVIDENCE_ONLY',
  CONSTRAINT "evidence_dispatch_claims_identity_fk" FOREIGN KEY ("claim_id", "claim_identity_kind") REFERENCES "evidence_dispatch_ledger"."evidence_identity_registry"("identity_id", "entity_kind") ON DELETE RESTRICT,
  CONSTRAINT "evidence_dispatch_claims_ownership_fk" FOREIGN KEY ("session_id", "expected_daemon_server_id") REFERENCES "evidence_dispatch_ledger"."evidence_session_ownership"("session_id", "daemon_server_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_dispatch_claims_idempotency_key_uniq" UNIQUE ("idempotency_key"),
  CONSTRAINT "evidence_dispatch_claims_boundary_attempt_id_uniq" UNIQUE ("boundary_attempt_id"),
  CONSTRAINT "evidence_dispatch_claims_generation_tuple_uniq" UNIQUE ("session_id", "operation_type", "target_resource_identity", "resource_generation"),
  CONSTRAINT "evidence_dispatch_claims_claim_session_uniq" UNIQUE ("claim_id", "session_id"),
  CONSTRAINT "evidence_dispatch_claims_claim_session_daemon_uniq" UNIQUE ("claim_id", "session_id", "expected_daemon_server_id"),
  CONSTRAINT "evidence_dispatch_claims_identity_kind_check" CHECK ("claim_identity_kind" = 'CLAIM'),
  CONSTRAINT "evidence_dispatch_claims_operation_type_check" CHECK ("operation_type" IN ('CREATE_VOLUME', 'RUN_CONTAINER', 'STOP_CONTAINER', 'REMOVE_CONTAINER', 'REMOVE_VOLUME', 'PURGE_SECRETS')),
  CONSTRAINT "evidence_dispatch_claims_resource_generation_check" CHECK ("resource_generation" >= 1 AND "resource_generation" <= 9007199254740991),
  CONSTRAINT "evidence_dispatch_claims_lock_version_check" CHECK ("lock_version" >= 1),
  CONSTRAINT "evidence_dispatch_claims_status_check" CHECK ("status" IN ('CLAIMED', 'DISPATCH_BOUNDARY_ENTERED', 'OUTCOME_UNKNOWN', 'SUCCEEDED', 'FAILED_CONFIRMED', 'BLOCKED')),
  CONSTRAINT "evidence_dispatch_claims_signed_run_id_check" CHECK (char_length("signed_run_id") BETWEEN 8 AND 64),
  CONSTRAINT "evidence_dispatch_claims_target_identity_check" CHECK (char_length("target_resource_identity") BETWEEN 1 AND 512 AND "target_resource_identity" ~ '\S'),
  CONSTRAINT "evidence_dispatch_claims_idempotency_key_hex_check" CHECK ("idempotency_key" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "evidence_dispatch_claims_command_spec_digest_check" CHECK ("command_spec_digest" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "evidence_dispatch_claims_boundary_attempt_distinct_check" CHECK ("boundary_attempt_id" IS NULL OR "boundary_attempt_id" <> "claim_id"),
  CONSTRAINT "evidence_dispatch_claims_boundary_pair_check" CHECK (("boundary_entered_at" IS NULL) = ("boundary_entered_at_iso" IS NULL) AND ("boundary_entered_at" IS NULL) = ("boundary_attempt_id" IS NULL)),
  CONSTRAINT "evidence_dispatch_claims_terminal_pair_check" CHECK (("terminalized_at" IS NULL) = ("terminalized_at_iso" IS NULL)),
  CONSTRAINT "evidence_dispatch_claims_status_lifecycle_check" CHECK (("status" = 'CLAIMED' AND "boundary_entered_at" IS NULL AND "boundary_attempt_id" IS NULL AND "terminalized_at" IS NULL) OR ("status" IN ('DISPATCH_BOUNDARY_ENTERED', 'OUTCOME_UNKNOWN') AND "boundary_entered_at" IS NOT NULL AND "boundary_attempt_id" IS NOT NULL AND "terminalized_at" IS NULL) OR ("status" = 'SUCCEEDED' AND "boundary_entered_at" IS NOT NULL AND "boundary_attempt_id" IS NOT NULL AND "terminalized_at" IS NOT NULL) OR ("status" IN ('FAILED_CONFIRMED', 'BLOCKED') AND "terminalized_at" IS NOT NULL)),
  CONSTRAINT "evidence_dispatch_claims_chronology_check" CHECK (("boundary_entered_at" IS NULL OR "boundary_entered_at" >= "claimed_at") AND ("terminalized_at" IS NULL OR "terminalized_at" >= "claimed_at") AND ("terminalized_at" IS NULL OR "boundary_entered_at" IS NULL OR "terminalized_at" >= "boundary_entered_at")),
  CONSTRAINT "evidence_dispatch_claims_claimed_at_iso_check" CHECK ("claimed_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$'),
  CONSTRAINT "evidence_dispatch_claims_boundary_entered_at_iso_check" CHECK ("boundary_entered_at_iso" IS NULL OR "boundary_entered_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$'),
  CONSTRAINT "evidence_dispatch_claims_terminalized_at_iso_check" CHECK ("terminalized_at_iso" IS NULL OR "terminalized_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$'),
  CONSTRAINT "evidence_dispatch_claims_auth_bindings_check" CHECK ("auth_signed_grant_digest" ~ '^[a-f0-9]{64}$' AND char_length("auth_key_id") BETWEEN 8 AND 128 AND "auth_key_id" ~ '^[a-zA-Z0-9_-]+$' AND "auth_ticket_id" = "ticket_id" AND "auth_session_id" = "session_id" AND char_length("auth_operator_identity") BETWEEN 3 AND 128 AND "auth_authorized_run_id" = "signed_run_id" AND jsonb_typeof("auth_permitted_operations") = 'array' AND jsonb_array_length("auth_permitted_operations") >= 1 AND "auth_target_daemon_server_id" = "expected_daemon_server_id" AND "auth_target_docker_context" = "expected_docker_context" AND "auth_target_docker_endpoint" = "expected_docker_endpoint" AND "auth_target_immutable_image_digest" ~ '^sha256:[a-fA-F0-9]{64}$' AND "auth_execution_authority" = 'NONE_HISTORICAL_EVIDENCE_ONLY'),
  CONSTRAINT "evidence_dispatch_claims_auth_timestamps_iso_check" CHECK ("auth_provisioning_expires_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$' AND "auth_cleanup_grace_period_expires_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$' AND "auth_recorded_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$')
);
--> statement-breakpoint

CREATE INDEX "evidence_dispatch_claims_session_status_idx" ON "evidence_dispatch_ledger"."evidence_dispatch_claims" ("session_id", "status");
--> statement-breakpoint

-- 5. Single Dispatch Attempt Identity per Claim
CREATE TABLE "evidence_dispatch_ledger"."evidence_dispatch_attempts" (
  "dispatch_attempt_id" uuid PRIMARY KEY NOT NULL,
  "attempt_identity_kind" varchar(16) NOT NULL DEFAULT 'ATTEMPT',
  "claim_id" uuid NOT NULL,
  "attempt_ordinal" integer NOT NULL,
  "worker_id" varchar(128) NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "created_at_iso" text NOT NULL,
  CONSTRAINT "evidence_dispatch_attempts_identity_fk" FOREIGN KEY ("dispatch_attempt_id", "attempt_identity_kind") REFERENCES "evidence_dispatch_ledger"."evidence_identity_registry"("identity_id", "entity_kind") ON DELETE RESTRICT,
  CONSTRAINT "evidence_dispatch_attempts_claim_fk" FOREIGN KEY ("claim_id") REFERENCES "evidence_dispatch_ledger"."evidence_dispatch_claims"("claim_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_dispatch_attempts_claim_uniq" UNIQUE ("claim_id"),
  CONSTRAINT "evidence_dispatch_attempts_claim_attempt_uniq" UNIQUE ("claim_id", "dispatch_attempt_id"),
  CONSTRAINT "evidence_dispatch_attempts_identity_kind_check" CHECK ("attempt_identity_kind" = 'ATTEMPT'),
  CONSTRAINT "evidence_dispatch_attempts_ordinal_check" CHECK ("attempt_ordinal" = 1),
  CONSTRAINT "evidence_dispatch_attempts_distinct_ids_check" CHECK ("dispatch_attempt_id" <> "claim_id"),
  CONSTRAINT "evidence_dispatch_attempts_worker_id_check" CHECK (char_length("worker_id") BETWEEN 1 AND 128 AND "worker_id" ~ '\S'),
  CONSTRAINT "evidence_dispatch_attempts_created_at_iso_check" CHECK ("created_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$')
);
--> statement-breakpoint

-- 6. Append-Only Claim Transition Events
CREATE TABLE "evidence_dispatch_ledger"."evidence_dispatch_events" (
  "event_id" uuid PRIMARY KEY NOT NULL,
  "claim_id" uuid NOT NULL,
  "sequence" integer NOT NULL,
  "from_status" varchar(32) NOT NULL,
  "to_status" varchar(32) NOT NULL,
  "occurred_at" timestamp with time zone NOT NULL,
  "occurred_at_iso" text NOT NULL,
  "resulting_lock_version" integer NOT NULL,
  "attempt_id" uuid,
  "actor" varchar(32) NOT NULL,
  "details" varchar(512),
  CONSTRAINT "evidence_dispatch_events_claim_fk" FOREIGN KEY ("claim_id") REFERENCES "evidence_dispatch_ledger"."evidence_dispatch_claims"("claim_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_dispatch_events_claim_attempt_fk" FOREIGN KEY ("claim_id", "attempt_id") REFERENCES "evidence_dispatch_ledger"."evidence_dispatch_attempts"("claim_id", "dispatch_attempt_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_dispatch_events_claim_sequence_uniq" UNIQUE ("claim_id", "sequence"),
  CONSTRAINT "evidence_dispatch_events_boundary_ref_uniq" UNIQUE ("claim_id", "event_id", "resulting_lock_version", "to_status"),
  CONSTRAINT "evidence_dispatch_events_sequence_check" CHECK ("sequence" >= 1),
  CONSTRAINT "evidence_dispatch_events_lock_version_check" CHECK ("resulting_lock_version" >= 1 AND "resulting_lock_version" = "sequence"),
  CONSTRAINT "evidence_dispatch_events_actor_check" CHECK ("actor" IN ('DISPATCHER', 'RECOVERY_RECONCILER', 'OPERATOR')),
  CONSTRAINT "evidence_dispatch_events_transition_check" CHECK (("from_status" = 'UNCLAIMED' AND "to_status" = 'CLAIMED') OR ("from_status" = 'CLAIMED' AND "to_status" IN ('DISPATCH_BOUNDARY_ENTERED', 'FAILED_CONFIRMED', 'BLOCKED')) OR ("from_status" = 'DISPATCH_BOUNDARY_ENTERED' AND "to_status" IN ('SUCCEEDED', 'FAILED_CONFIRMED', 'OUTCOME_UNKNOWN', 'BLOCKED')) OR ("from_status" = 'OUTCOME_UNKNOWN' AND "to_status" = 'BLOCKED')),
  CONSTRAINT "evidence_dispatch_events_initial_and_boundary_attempt_check" CHECK ((("sequence" = 1) = ("from_status" = 'UNCLAIMED' AND "to_status" = 'CLAIMED' AND "resulting_lock_version" = 1 AND "attempt_id" IS NULL)) AND ("to_status" <> 'DISPATCH_BOUNDARY_ENTERED' OR "attempt_id" IS NOT NULL)),
  CONSTRAINT "evidence_dispatch_events_occurred_at_iso_check" CHECK ("occurred_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$'),
  CONSTRAINT "evidence_dispatch_events_details_len_check" CHECK ("details" IS NULL OR char_length("details") <= 512)
);
--> statement-breakpoint

CREATE UNIQUE INDEX "evidence_dispatch_events_one_boundary_per_claim_uidx" ON "evidence_dispatch_ledger"."evidence_dispatch_events" ("claim_id") WHERE "to_status" = 'DISPATCH_BOUNDARY_ENTERED';
--> statement-breakpoint

-- 7. Persistent Single-Active Daemon Reservation
CREATE TABLE "evidence_dispatch_ledger"."evidence_daemon_reservations" (
  "reservation_id" uuid PRIMARY KEY NOT NULL,
  "daemon_server_id" varchar(128) NOT NULL,
  "session_id" uuid NOT NULL,
  "claim_id" uuid NOT NULL,
  "dispatch_attempt_id" uuid NOT NULL,
  "owner_boot_id" uuid NOT NULL,
  "boundary_event_id" uuid NOT NULL,
  "boundary_lock_version" integer NOT NULL,
  "boundary_event_status" varchar(32) NOT NULL DEFAULT 'DISPATCH_BOUNDARY_ENTERED',
  "reserved_at" timestamp with time zone NOT NULL,
  "reserved_at_iso" text NOT NULL,
  "state" varchar(32) NOT NULL,
  "released_at" timestamp with time zone,
  "released_at_iso" text,
  "release_reason" varchar(64),
  "expires_at" timestamp with time zone,
  "is_execution_capability" boolean NOT NULL DEFAULT false,
  CONSTRAINT "evidence_daemon_reservations_daemon_fk" FOREIGN KEY ("daemon_server_id") REFERENCES "evidence_dispatch_ledger"."evidence_daemon_anchors"("daemon_server_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_daemon_reservations_ownership_fk" FOREIGN KEY ("session_id", "daemon_server_id", "owner_boot_id") REFERENCES "evidence_dispatch_ledger"."evidence_session_ownership"("session_id", "daemon_server_id", "owner_boot_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_daemon_reservations_claim_fk" FOREIGN KEY ("claim_id", "session_id", "daemon_server_id") REFERENCES "evidence_dispatch_ledger"."evidence_dispatch_claims"("claim_id", "session_id", "expected_daemon_server_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_daemon_reservations_attempt_fk" FOREIGN KEY ("claim_id", "dispatch_attempt_id") REFERENCES "evidence_dispatch_ledger"."evidence_dispatch_attempts"("claim_id", "dispatch_attempt_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_daemon_reservations_boundary_event_fk" FOREIGN KEY ("claim_id", "boundary_event_id", "boundary_lock_version", "boundary_event_status") REFERENCES "evidence_dispatch_ledger"."evidence_dispatch_events"("claim_id", "event_id", "resulting_lock_version", "to_status") ON DELETE RESTRICT,
  CONSTRAINT "evidence_daemon_reservations_claim_uniq" UNIQUE ("claim_id"),
  CONSTRAINT "evidence_daemon_reservations_attempt_uniq" UNIQUE ("dispatch_attempt_id"),
  CONSTRAINT "evidence_daemon_reservations_boundary_status_check" CHECK ("boundary_event_status" = 'DISPATCH_BOUNDARY_ENTERED' AND "boundary_lock_version" >= 2),
  CONSTRAINT "evidence_daemon_reservations_expires_null_check" CHECK ("expires_at" IS NULL),
  CONSTRAINT "evidence_daemon_reservations_no_capability_check" CHECK ("is_execution_capability" = false),
  CONSTRAINT "evidence_daemon_reservations_state_lifecycle_check" CHECK (("state" = 'ACTIVE_RESERVED' AND "released_at" IS NULL AND "released_at_iso" IS NULL AND "release_reason" IS NULL) OR ("state" = 'RELEASED' AND "released_at" IS NOT NULL AND "released_at_iso" IS NOT NULL AND "release_reason" IS NOT NULL AND "release_reason" IN ('POST_STATE_VERIFIED_TERMINAL_SETTLED', 'OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED') AND "released_at" >= "reserved_at")),
  CONSTRAINT "evidence_daemon_reservations_reserved_at_iso_check" CHECK ("reserved_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$'),
  CONSTRAINT "evidence_daemon_reservations_released_at_iso_check" CHECK ("released_at_iso" IS NULL OR "released_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$')
);
--> statement-breakpoint

CREATE UNIQUE INDEX "evidence_daemon_reservations_active_daemon_uidx" ON "evidence_dispatch_ledger"."evidence_daemon_reservations" ("daemon_server_id") WHERE "state" = 'ACTIVE_RESERVED';
--> statement-breakpoint

-- 8. Append-Only Outcome Evidence
CREATE TABLE "evidence_dispatch_ledger"."evidence_dispatch_outcome_evidence" (
  "evidence_id" uuid PRIMARY KEY NOT NULL,
  "claim_id" uuid NOT NULL,
  "dispatch_attempt_id" uuid NOT NULL,
  "category" varchar(32) NOT NULL,
  "failure_kind" varchar(32),
  "raw_exit_code" integer,
  "raw_stdout_digest" varchar(64),
  "sanitized_diagnostic" varchar(512),
  "post_inspection_digest" varchar(64),
  "verified_resource_id" varchar(128),
  "recorded_at" timestamp with time zone NOT NULL,
  "recorded_at_iso" text NOT NULL,
  "mock_derived" boolean NOT NULL,
  "physical_outcome_asserted_by_producer" boolean NOT NULL,
  CONSTRAINT "evidence_dispatch_outcome_evidence_attempt_fk" FOREIGN KEY ("claim_id", "dispatch_attempt_id") REFERENCES "evidence_dispatch_ledger"."evidence_dispatch_attempts"("claim_id", "dispatch_attempt_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_dispatch_outcome_evidence_category_check" CHECK ("category" IN ('POST_STATE_VERIFIED_SUCCESS', 'POST_STATE_VERIFIED_FAILURE', 'OUTCOME_UNKNOWN', 'OPERATOR_SETTLED')),
  CONSTRAINT "evidence_dispatch_outcome_evidence_failure_kind_check" CHECK (("category" = 'POST_STATE_VERIFIED_FAILURE' AND "failure_kind" IS NOT NULL AND "failure_kind" IN ('CONFIRMED_STATE_MISMATCH', 'CONFIRMED_COMMAND_FAILURE', 'CONFIRMED_NONEXECUTION')) OR ("category" <> 'POST_STATE_VERIFIED_FAILURE' AND "failure_kind" IS NULL)),
  CONSTRAINT "evidence_dispatch_outcome_evidence_mock_provenance_check" CHECK (NOT ("mock_derived" AND "physical_outcome_asserted_by_producer")),
  CONSTRAINT "evidence_dispatch_outcome_evidence_digests_check" CHECK (("raw_stdout_digest" IS NULL OR "raw_stdout_digest" ~ '^[a-f0-9]{64}$') AND ("post_inspection_digest" IS NULL OR "post_inspection_digest" ~ '^[a-f0-9]{64}$')),
  CONSTRAINT "evidence_dispatch_outcome_evidence_recorded_at_iso_check" CHECK ("recorded_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$')
);
--> statement-breakpoint

CREATE INDEX "evidence_dispatch_outcome_evidence_claim_recorded_idx" ON "evidence_dispatch_ledger"."evidence_dispatch_outcome_evidence" ("claim_id", "recorded_at");
--> statement-breakpoint

-- 9. Permanent Session Safety Latches
CREATE TABLE "evidence_dispatch_ledger"."evidence_session_safety_latches" (
  "session_id" uuid PRIMARY KEY NOT NULL,
  "triggering_claim_id" uuid,
  "reason" varchar(64) NOT NULL,
  "latched_at" timestamp with time zone NOT NULL,
  "latched_at_iso" text NOT NULL,
  "permanent" boolean NOT NULL DEFAULT true,
  CONSTRAINT "evidence_session_safety_latches_session_fk" FOREIGN KEY ("session_id") REFERENCES "evidence_dispatch_ledger"."evidence_session_ownership"("session_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_session_safety_latches_claim_session_fk" FOREIGN KEY ("triggering_claim_id", "session_id") REFERENCES "evidence_dispatch_ledger"."evidence_dispatch_claims"("claim_id", "session_id") ON DELETE RESTRICT,
  CONSTRAINT "evidence_session_safety_latches_reason_check" CHECK ("reason" IN ('OUTCOME_UNKNOWN', 'BOUNDARY_PERSISTENCE_UNCERTAIN', 'STORAGE_WRITE_UNCERTAIN', 'TERMINAL_PERSISTENCE_UNCERTAIN', 'INCONSISTENT_LEDGER_STATE', 'OPERATOR_BLOCKED_AFTER_UNCERTAINTY')),
  CONSTRAINT "evidence_session_safety_latches_permanent_check" CHECK ("permanent" = true),
  CONSTRAINT "evidence_session_safety_latches_latched_at_iso_check" CHECK ("latched_at_iso" ~ '^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$')
);
