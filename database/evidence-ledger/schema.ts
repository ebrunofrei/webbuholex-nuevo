/**
 * ISOLATED DURABLE EVIDENCE DISPATCH CONTROL LEDGER SCHEMA
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-B1
 *
 * ISOLATION BOUNDARY:
 * - Lives in dedicated PostgreSQL schema `"evidence_dispatch_ledger"`.
 * - Intentionally NOT exported from `database/schema/index.ts`.
 * - Managed by dedicated `drizzle.evidence-ledger.config.ts` and
 *   `database/evidence-ledger/migrations/*`.
 * - Contains ZERO database connection factories, migration runners, roles/grants,
 *   SQL execution, or physical Docker/executor triggers.
 * - Storing rows here NEVER by itself confers runtime execution authority or
 *   proves external Docker execution.
 *
 * TIMESTAMP & IDENTITY FIDELITY:
 * - PostgreSQL `timestamptz` normalizes instants to UTC with microsecond
 *   (6-digit) precision and discards original ISO-8601 offset formatting.
 *   Every contractual timestamp therefore pairs a `timestamptz` column (for
 *   chronological CHECKs and SQL indexing) with an unbounded `*_iso` `text`
 *   column checked against the exact P3-I1 ISO-8601 offset/calendar regex so
 *   post-commit read-back preserves exact textual equality (including minute-only
 *   precision and arbitrary fractional digits) without truncation or unsafe
 *   SQL `::timestamptz` casts. Exact instant correspondence between `*_iso` and
 *   `timestamptz` (and sub-microsecond truncation awareness) is validated by the
 *   future V2 adapter prior to write.
 */

import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { AuthorizedOperationType } from "@/tests/helpers/jurisprudence-evidence-operator-authorizer";

export const EVIDENCE_DISPATCH_LEDGER_SCHEMA_NAME = "evidence_dispatch_ledger" as const;

export const evidenceDispatchLedgerSchema = pgSchema(EVIDENCE_DISPATCH_LEDGER_SCHEMA_NAME);

export const EVIDENCE_LEDGER_OPERATION_TYPES = [
  "CREATE_VOLUME",
  "RUN_CONTAINER",
  "STOP_CONTAINER",
  "REMOVE_CONTAINER",
  "REMOVE_VOLUME",
  "PURGE_SECRETS",
] as const;

export const EVIDENCE_LEDGER_ALL_CLAIM_STATUSES = [
  "UNCLAIMED",
  "CLAIMED",
  "DISPATCH_BOUNDARY_ENTERED",
  "OUTCOME_UNKNOWN",
  "SUCCEEDED",
  "FAILED_CONFIRMED",
  "BLOCKED",
] as const;

export const EVIDENCE_LEDGER_PERSISTED_CLAIM_STATUSES = [
  "CLAIMED",
  "DISPATCH_BOUNDARY_ENTERED",
  "OUTCOME_UNKNOWN",
  "SUCCEEDED",
  "FAILED_CONFIRMED",
  "BLOCKED",
] as const;

export const EVIDENCE_LEDGER_TRANSITION_ACTORS = [
  "DISPATCHER",
  "RECOVERY_RECONCILER",
  "OPERATOR",
] as const;

export const EVIDENCE_LEDGER_IDENTITY_KINDS = ["CLAIM", "ATTEMPT"] as const;

export const EVIDENCE_LEDGER_RESERVATION_STATES = ["ACTIVE_RESERVED", "RELEASED"] as const;

export const EVIDENCE_LEDGER_RESERVATION_RELEASE_REASONS = [
  "POST_STATE_VERIFIED_TERMINAL_SETTLED",
  "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED",
] as const;

export const EVIDENCE_LEDGER_OUTCOME_CATEGORIES = [
  "POST_STATE_VERIFIED_SUCCESS",
  "POST_STATE_VERIFIED_FAILURE",
  "OUTCOME_UNKNOWN",
  "OPERATOR_SETTLED",
] as const;

export const EVIDENCE_LEDGER_FAILURE_KINDS = [
  "CONFIRMED_STATE_MISMATCH",
  "CONFIRMED_COMMAND_FAILURE",
  "CONFIRMED_NONEXECUTION",
] as const;

export const EVIDENCE_LEDGER_LATCH_REASONS = [
  "OUTCOME_UNKNOWN",
  "BOUNDARY_PERSISTENCE_UNCERTAIN",
  "STORAGE_WRITE_UNCERTAIN",
  "TERMINAL_PERSISTENCE_UNCERTAIN",
  "INCONSISTENT_LEDGER_STATE",
  "OPERATOR_BLOCKED_AFTER_UNCERTAINTY",
] as const;

export const EVIDENCE_LEDGER_MAX_SAFE_GENERATION = 9007199254740991 as const;

export const EVIDENCE_LEDGER_ISO_OFFSET_TIMESTAMP_REGEX =
  "^(([0-9]{2}[2468][048]|[0-9]{2}[13579][26]|[0-9]{2}0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8])))T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$";

const ISO_OFFSET_TIMESTAMP_REGEX = EVIDENCE_LEDGER_ISO_OFFSET_TIMESTAMP_REGEX;
const SHA256_LOWER_HEX_REGEX = "^[a-f0-9]{64}$";
const IMAGE_DIGEST_REGEX = "^sha256:[a-fA-F0-9]{64}$";
const KEY_ID_REGEX = "^[a-zA-Z0-9_-]+$";

/**
 * Documented future transactional obligations that cannot be guaranteed solely by
 * declarative SQL constraints in B1.
 */
export const EVIDENCE_LEDGER_FUTURE_TRANSACTIONAL_OBLIGATIONS = Object.freeze([
  "CANONICAL_LOCK_ORDER_DAEMON_SESSION_CLAIM_RELATED_RECORDS",
  "FIRST_DAEMON_ANCHOR_INSERTION_IDEMPOTENT_UNDER_TX",
  "FIRST_SESSION_OWNERSHIP_REGISTRATION_AND_BOOT_IMMUTABILITY",
  "CLAIM_STATUS_AND_LOCK_VERSION_OPTIMISTIC_CAS",
  "GENERATION_STRICT_MONOTONICITY_REVALIDATION_UNDER_LOCK",
  "CONTIGUOUS_EVENT_SEQUENCE_APPEND_AND_CLAIM_HEAD_SYNC",
  "ATOMIC_BOUNDARY_ENTRY_ATTEMPT_EVENT_CAS_RESERVATION_BUNDLE",
  "PERMANENT_LATCH_AND_APPEND_ONLY_TRIGGER_OR_PRIVILEGE_ISOLATION",
  "VERIFIED_TERMINAL_RESERVATION_SETTLEMENT_RELEASE_NO_TIMEOUT_THEFT",
  "POST_COMMIT_READ_BACK_VERIFICATION_OUTSIDE_WRITE_TX",
  "SESSION_WIDE_REPEATABLE_READ_OR_SERIALIZABLE_RECOVERY_SNAPSHOT",
  "CROSS_DAEMON_CONFLICT_AND_SERIALIZABLE_RETRY_BOUNDARY",
] as const);

/**
 * 1. Stable Daemon Coordination Anchor
 * Outer coordination lock target (`DAEMON`) for first session ownership
 * registration, claim admission, and single active daemon reservation checks.
 */
export const evidenceDaemonAnchors = evidenceDispatchLedgerSchema.table(
  "evidence_daemon_anchors",
  {
    daemonServerId: varchar("daemon_server_id", { length: 128 }).primaryKey(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    createdAtIso: text("created_at_iso").notNull(),
  },
  (table) => [
    check(
      "evidence_daemon_anchors_id_check",
      sql`char_length(${table.daemonServerId}) BETWEEN 8 AND 128 AND ${table.daemonServerId} ~ '\\S'`
    ),
    check(
      "evidence_daemon_anchors_created_at_iso_check",
      sql`${table.createdAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
  ]
);

/**
 * 2. Immutable Session Ownership
 * Binds `sessionId` immutably to a single `ownerBootId` and `daemonServerId`.
 * Contains NO boolean `verified` or execution-authority column; post-commit
 * read-back verification is an active verification step, not a trusted bit.
 */
export const evidenceSessionOwnership = evidenceDispatchLedgerSchema.table(
  "evidence_session_ownership",
  {
    sessionId: uuid("session_id").primaryKey(),
    daemonServerId: varchar("daemon_server_id", { length: 128 }).notNull(),
    ownerBootId: uuid("owner_boot_id").notNull(),
    workerId: varchar("worker_id", { length: 128 }).notNull(),
    registeredAt: timestamp("registered_at", { withTimezone: true }).notNull(),
    registeredAtIso: text("registered_at_iso").notNull(),
  },
  (table) => [
    foreignKey({
      name: "evidence_session_ownership_daemon_fk",
      columns: [table.daemonServerId],
      foreignColumns: [evidenceDaemonAnchors.daemonServerId],
    }).onDelete("restrict"),
    unique("evidence_session_ownership_session_daemon_uniq").on(
      table.sessionId,
      table.daemonServerId
    ),
    unique("evidence_session_ownership_session_daemon_boot_uniq").on(
      table.sessionId,
      table.daemonServerId,
      table.ownerBootId
    ),
    check(
      "evidence_session_ownership_worker_id_check",
      sql`char_length(${table.workerId}) BETWEEN 1 AND 128 AND ${table.workerId} ~ '\\S'`
    ),
    check(
      "evidence_session_ownership_registered_at_iso_check",
      sql`${table.registeredAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
  ]
);

/**
 * 3. Shared Identity Registry (CLAIM vs ATTEMPT)
 * Prevents cross-type UUID collisions between `claimId` and `dispatchAttemptId`.
 */
export const evidenceIdentityRegistry = evidenceDispatchLedgerSchema.table(
  "evidence_identity_registry",
  {
    identityId: uuid("identity_id").primaryKey(),
    entityKind: varchar("entity_kind", {
      length: 16,
      enum: EVIDENCE_LEDGER_IDENTITY_KINDS,
    }).notNull(),
    registeredAt: timestamp("registered_at", { withTimezone: true }).notNull(),
    registeredAtIso: text("registered_at_iso").notNull(),
  },
  (table) => [
    unique("evidence_identity_registry_id_kind_uniq").on(table.identityId, table.entityKind),
    check(
      "evidence_identity_registry_kind_check",
      sql`${table.entityKind} IN ('CLAIM', 'ATTEMPT')`
    ),
    check(
      "evidence_identity_registry_registered_at_iso_check",
      sql`${table.registeredAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
  ]
);

/**
 * 4. Durable Dispatch Claims + Persisted Historical Authorization Reference
 * All `auth_*` columns preserve `DurableAuthorizationReference` with
 * `auth_execution_authority = 'NONE_HISTORICAL_EVIDENCE_ONLY'`.
 */
export const evidenceDispatchClaims = evidenceDispatchLedgerSchema.table(
  "evidence_dispatch_claims",
  {
    claimId: uuid("claim_id").primaryKey(),
    claimIdentityKind: varchar("claim_identity_kind", { length: 16 })
      .notNull()
      .default("CLAIM"),
    sessionId: uuid("session_id").notNull(),
    ticketId: uuid("ticket_id").notNull(),
    signedRunId: varchar("signed_run_id", { length: 64 }).notNull(),
    operationType: varchar("operation_type", {
      length: 32,
      enum: EVIDENCE_LEDGER_OPERATION_TYPES,
    }).notNull(),
    resourceGeneration: bigint("resource_generation", { mode: "number" }).notNull(),
    targetResourceIdentity: varchar("target_resource_identity", { length: 512 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 64 }).notNull(),
    commandSpecDigest: varchar("command_spec_digest", { length: 64 }).notNull(),
    expectedDaemonServerId: varchar("expected_daemon_server_id", { length: 128 }).notNull(),
    expectedDockerContext: varchar("expected_docker_context", { length: 64 }).notNull(),
    expectedDockerEndpoint: varchar("expected_docker_endpoint", { length: 256 }).notNull(),
    status: varchar("status", {
      length: 32,
      enum: EVIDENCE_LEDGER_PERSISTED_CLAIM_STATUSES,
    }).notNull(),
    lockVersion: integer("lock_version").notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull(),
    claimedAtIso: text("claimed_at_iso").notNull(),
    boundaryEnteredAt: timestamp("boundary_entered_at", { withTimezone: true }),
    boundaryEnteredAtIso: text("boundary_entered_at_iso"),
    boundaryAttemptId: uuid("boundary_attempt_id"),
    terminalizedAt: timestamp("terminalized_at", { withTimezone: true }),
    terminalizedAtIso: text("terminalized_at_iso"),
    // Embedded historical DurableAuthorizationReference (never live authority)
    authSignedGrantDigest: varchar("auth_signed_grant_digest", { length: 64 }).notNull(),
    authKeyId: varchar("auth_key_id", { length: 128 }).notNull(),
    authTicketId: uuid("auth_ticket_id").notNull(),
    authSessionId: uuid("auth_session_id").notNull(),
    authOperatorIdentity: varchar("auth_operator_identity", { length: 128 }).notNull(),
    authAuthorizedRunId: varchar("auth_authorized_run_id", { length: 64 }).notNull(),
    authPermittedOperations: jsonb("auth_permitted_operations")
      .$type<readonly AuthorizedOperationType[]>()
      .notNull(),
    authProvisioningExpiresAt: timestamp("auth_provisioning_expires_at", {
      withTimezone: true,
    }).notNull(),
    authProvisioningExpiresAtIso: text("auth_provisioning_expires_at_iso").notNull(),
    authCleanupGracePeriodExpiresAt: timestamp("auth_cleanup_grace_period_expires_at", {
      withTimezone: true,
    }).notNull(),
    authCleanupGracePeriodExpiresAtIso: text("auth_cleanup_grace_period_expires_at_iso").notNull(),
    authTargetDaemonServerId: varchar("auth_target_daemon_server_id", {
      length: 128,
    }).notNull(),
    authTargetDockerContext: varchar("auth_target_docker_context", { length: 64 }).notNull(),
    authTargetDockerEndpoint: varchar("auth_target_docker_endpoint", {
      length: 256,
    }).notNull(),
    authTargetImmutableImageDigest: varchar("auth_target_immutable_image_digest", {
      length: 71,
    }).notNull(),
    authRecordedAt: timestamp("auth_recorded_at", { withTimezone: true }).notNull(),
    authRecordedAtIso: text("auth_recorded_at_iso").notNull(),
    authExecutionAuthority: varchar("auth_execution_authority", { length: 32 })
      .notNull()
      .default("NONE_HISTORICAL_EVIDENCE_ONLY"),
  },
  (table) => [
    foreignKey({
      name: "evidence_dispatch_claims_identity_fk",
      columns: [table.claimId, table.claimIdentityKind],
      foreignColumns: [evidenceIdentityRegistry.identityId, evidenceIdentityRegistry.entityKind],
    }).onDelete("restrict"),
    foreignKey({
      name: "evidence_dispatch_claims_ownership_fk",
      columns: [table.sessionId, table.expectedDaemonServerId],
      foreignColumns: [
        evidenceSessionOwnership.sessionId,
        evidenceSessionOwnership.daemonServerId,
      ],
    }).onDelete("restrict"),
    unique("evidence_dispatch_claims_idempotency_key_uniq").on(table.idempotencyKey),
    unique("evidence_dispatch_claims_boundary_attempt_id_uniq").on(table.boundaryAttemptId),
    unique("evidence_dispatch_claims_generation_tuple_uniq").on(
      table.sessionId,
      table.operationType,
      table.targetResourceIdentity,
      table.resourceGeneration
    ),
    unique("evidence_dispatch_claims_claim_session_uniq").on(table.claimId, table.sessionId),
    unique("evidence_dispatch_claims_claim_session_daemon_uniq").on(
      table.claimId,
      table.sessionId,
      table.expectedDaemonServerId
    ),
    index("evidence_dispatch_claims_session_status_idx").on(table.sessionId, table.status),
    check(
      "evidence_dispatch_claims_identity_kind_check",
      sql`${table.claimIdentityKind} = 'CLAIM'`
    ),
    check(
      "evidence_dispatch_claims_operation_type_check",
      sql`${table.operationType} IN ('CREATE_VOLUME', 'RUN_CONTAINER', 'STOP_CONTAINER', 'REMOVE_CONTAINER', 'REMOVE_VOLUME', 'PURGE_SECRETS')`
    ),
    // Legal P3-I1 generations must be >= 1 and fit JS safe integers (up to 9007199254740991);
    // starting at > 1 and gaps (e.g. 2, 5, 9) are allowed.
    check(
      "evidence_dispatch_claims_resource_generation_check",
      sql`${table.resourceGeneration} >= 1 AND ${table.resourceGeneration} <= 9007199254740991`
    ),
    check("evidence_dispatch_claims_lock_version_check", sql`${table.lockVersion} >= 1`),
    check(
      "evidence_dispatch_claims_status_check",
      sql`${table.status} IN ('CLAIMED', 'DISPATCH_BOUNDARY_ENTERED', 'OUTCOME_UNKNOWN', 'SUCCEEDED', 'FAILED_CONFIRMED', 'BLOCKED')`
    ),
    check(
      "evidence_dispatch_claims_signed_run_id_check",
      sql`char_length(${table.signedRunId}) BETWEEN 8 AND 64`
    ),
    check(
      "evidence_dispatch_claims_target_identity_check",
      sql`char_length(${table.targetResourceIdentity}) BETWEEN 1 AND 512 AND ${table.targetResourceIdentity} ~ '\\S'`
    ),
    check(
      "evidence_dispatch_claims_idempotency_key_hex_check",
      sql`${table.idempotencyKey} ~ ${sql.raw(`'${SHA256_LOWER_HEX_REGEX}'`)}`
    ),
    check(
      "evidence_dispatch_claims_command_spec_digest_check",
      sql`${table.commandSpecDigest} ~ ${sql.raw(`'${SHA256_LOWER_HEX_REGEX}'`)}`
    ),
    check(
      "evidence_dispatch_claims_boundary_attempt_distinct_check",
      sql`${table.boundaryAttemptId} IS NULL OR ${table.boundaryAttemptId} <> ${table.claimId}`
    ),
    check(
      "evidence_dispatch_claims_boundary_pair_check",
      sql`(${table.boundaryEnteredAt} IS NULL) = (${table.boundaryEnteredAtIso} IS NULL) AND (${table.boundaryEnteredAt} IS NULL) = (${table.boundaryAttemptId} IS NULL)`
    ),
    check(
      "evidence_dispatch_claims_terminal_pair_check",
      sql`(${table.terminalizedAt} IS NULL) = (${table.terminalizedAtIso} IS NULL)`
    ),
    check(
      "evidence_dispatch_claims_status_lifecycle_check",
      sql`(
        (${table.status} = 'CLAIMED' AND ${table.boundaryEnteredAt} IS NULL AND ${table.boundaryAttemptId} IS NULL AND ${table.terminalizedAt} IS NULL)
        OR (${table.status} IN ('DISPATCH_BOUNDARY_ENTERED', 'OUTCOME_UNKNOWN') AND ${table.boundaryEnteredAt} IS NOT NULL AND ${table.boundaryAttemptId} IS NOT NULL AND ${table.terminalizedAt} IS NULL)
        OR (${table.status} = 'SUCCEEDED' AND ${table.boundaryEnteredAt} IS NOT NULL AND ${table.boundaryAttemptId} IS NOT NULL AND ${table.terminalizedAt} IS NOT NULL)
        OR (${table.status} IN ('FAILED_CONFIRMED', 'BLOCKED') AND ${table.terminalizedAt} IS NOT NULL)
      )`
    ),
    check(
      "evidence_dispatch_claims_chronology_check",
      sql`(${table.boundaryEnteredAt} IS NULL OR ${table.boundaryEnteredAt} >= ${table.claimedAt}) AND (${table.terminalizedAt} IS NULL OR ${table.terminalizedAt} >= ${table.claimedAt}) AND (${table.terminalizedAt} IS NULL OR ${table.boundaryEnteredAt} IS NULL OR ${table.terminalizedAt} >= ${table.boundaryEnteredAt})`
    ),
    check(
      "evidence_dispatch_claims_claimed_at_iso_check",
      sql`${table.claimedAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
    check(
      "evidence_dispatch_claims_boundary_entered_at_iso_check",
      sql`${table.boundaryEnteredAtIso} IS NULL OR ${table.boundaryEnteredAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
    check(
      "evidence_dispatch_claims_terminalized_at_iso_check",
      sql`${table.terminalizedAtIso} IS NULL OR ${table.terminalizedAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
    check(
      "evidence_dispatch_claims_auth_bindings_check",
      sql`${table.authSignedGrantDigest} ~ ${sql.raw(`'${SHA256_LOWER_HEX_REGEX}'`)} AND char_length(${table.authKeyId}) BETWEEN 8 AND 128 AND ${table.authKeyId} ~ ${sql.raw(`'${KEY_ID_REGEX}'`)} AND ${table.authTicketId} = ${table.ticketId} AND ${table.authSessionId} = ${table.sessionId} AND char_length(${table.authOperatorIdentity}) BETWEEN 3 AND 128 AND ${table.authAuthorizedRunId} = ${table.signedRunId} AND jsonb_typeof(${table.authPermittedOperations}) = 'array' AND jsonb_array_length(${table.authPermittedOperations}) >= 1 AND ${table.authTargetDaemonServerId} = ${table.expectedDaemonServerId} AND ${table.authTargetDockerContext} = ${table.expectedDockerContext} AND ${table.authTargetDockerEndpoint} = ${table.expectedDockerEndpoint} AND ${table.authTargetImmutableImageDigest} ~ ${sql.raw(`'${IMAGE_DIGEST_REGEX}'`)} AND ${table.authExecutionAuthority} = 'NONE_HISTORICAL_EVIDENCE_ONLY'`
    ),
    check(
      "evidence_dispatch_claims_auth_timestamps_iso_check",
      sql`${table.authProvisioningExpiresAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)} AND ${table.authCleanupGracePeriodExpiresAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)} AND ${table.authRecordedAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
  ]
);

/**
 * 5. Single Dispatch Attempt Identity per Claim
 * Protected globally against UUID collision with claims via `evidenceIdentityRegistry`.
 */
export const evidenceDispatchAttempts = evidenceDispatchLedgerSchema.table(
  "evidence_dispatch_attempts",
  {
    dispatchAttemptId: uuid("dispatch_attempt_id").primaryKey(),
    attemptIdentityKind: varchar("attempt_identity_kind", { length: 16 })
      .notNull()
      .default("ATTEMPT"),
    claimId: uuid("claim_id").notNull(),
    attemptOrdinal: integer("attempt_ordinal").notNull(),
    workerId: varchar("worker_id", { length: 128 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    createdAtIso: text("created_at_iso").notNull(),
  },
  (table) => [
    foreignKey({
      name: "evidence_dispatch_attempts_identity_fk",
      columns: [table.dispatchAttemptId, table.attemptIdentityKind],
      foreignColumns: [evidenceIdentityRegistry.identityId, evidenceIdentityRegistry.entityKind],
    }).onDelete("restrict"),
    foreignKey({
      name: "evidence_dispatch_attempts_claim_fk",
      columns: [table.claimId],
      foreignColumns: [evidenceDispatchClaims.claimId],
    }).onDelete("restrict"),
    unique("evidence_dispatch_attempts_claim_uniq").on(table.claimId),
    unique("evidence_dispatch_attempts_claim_attempt_uniq").on(
      table.claimId,
      table.dispatchAttemptId
    ),
    check(
      "evidence_dispatch_attempts_identity_kind_check",
      sql`${table.attemptIdentityKind} = 'ATTEMPT'`
    ),
    check("evidence_dispatch_attempts_ordinal_check", sql`${table.attemptOrdinal} = 1`),
    check(
      "evidence_dispatch_attempts_distinct_ids_check",
      sql`${table.dispatchAttemptId} <> ${table.claimId}`
    ),
    check(
      "evidence_dispatch_attempts_worker_id_check",
      sql`char_length(${table.workerId}) BETWEEN 1 AND 128 AND ${table.workerId} ~ '\\S'`
    ),
    check(
      "evidence_dispatch_attempts_created_at_iso_check",
      sql`${table.createdAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
  ]
);

/**
 * 6. Append-Only Claim Transition Events
 */
export const evidenceDispatchEvents = evidenceDispatchLedgerSchema.table(
  "evidence_dispatch_events",
  {
    eventId: uuid("event_id").primaryKey(),
    claimId: uuid("claim_id").notNull(),
    sequence: integer("sequence").notNull(),
    fromStatus: varchar("from_status", {
      length: 32,
      enum: EVIDENCE_LEDGER_ALL_CLAIM_STATUSES,
    }).notNull(),
    toStatus: varchar("to_status", {
      length: 32,
      enum: EVIDENCE_LEDGER_PERSISTED_CLAIM_STATUSES,
    }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    occurredAtIso: text("occurred_at_iso").notNull(),
    resultingLockVersion: integer("resulting_lock_version").notNull(),
    attemptId: uuid("attempt_id"),
    actor: varchar("actor", {
      length: 32,
      enum: EVIDENCE_LEDGER_TRANSITION_ACTORS,
    }).notNull(),
    details: varchar("details", { length: 512 }),
  },
  (table) => [
    foreignKey({
      name: "evidence_dispatch_events_claim_fk",
      columns: [table.claimId],
      foreignColumns: [evidenceDispatchClaims.claimId],
    }).onDelete("restrict"),
    foreignKey({
      name: "evidence_dispatch_events_claim_attempt_fk",
      columns: [table.claimId, table.attemptId],
      foreignColumns: [
        evidenceDispatchAttempts.claimId,
        evidenceDispatchAttempts.dispatchAttemptId,
      ],
    }).onDelete("restrict"),
    unique("evidence_dispatch_events_claim_sequence_uniq").on(table.claimId, table.sequence),
    unique("evidence_dispatch_events_boundary_ref_uniq").on(
      table.claimId,
      table.eventId,
      table.resultingLockVersion,
      table.toStatus
    ),
    uniqueIndex("evidence_dispatch_events_one_boundary_per_claim_uidx")
      .on(table.claimId)
      .where(sql`${table.toStatus} = 'DISPATCH_BOUNDARY_ENTERED'`),
    check("evidence_dispatch_events_sequence_check", sql`${table.sequence} >= 1`),
    check(
      "evidence_dispatch_events_lock_version_check",
      sql`${table.resultingLockVersion} >= 1 AND ${table.resultingLockVersion} = ${table.sequence}`
    ),
    check(
      "evidence_dispatch_events_actor_check",
      sql`${table.actor} IN ('DISPATCHER', 'RECOVERY_RECONCILER', 'OPERATOR')`
    ),
    check(
      "evidence_dispatch_events_transition_check",
      sql`(
        (${table.fromStatus} = 'UNCLAIMED' AND ${table.toStatus} = 'CLAIMED')
        OR (${table.fromStatus} = 'CLAIMED' AND ${table.toStatus} IN ('DISPATCH_BOUNDARY_ENTERED', 'FAILED_CONFIRMED', 'BLOCKED'))
        OR (${table.fromStatus} = 'DISPATCH_BOUNDARY_ENTERED' AND ${table.toStatus} IN ('SUCCEEDED', 'FAILED_CONFIRMED', 'OUTCOME_UNKNOWN', 'BLOCKED'))
        OR (${table.fromStatus} = 'OUTCOME_UNKNOWN' AND ${table.toStatus} = 'BLOCKED')
      )`
    ),
    check(
      "evidence_dispatch_events_initial_and_boundary_attempt_check",
      sql`((${table.sequence} = 1) = (${table.fromStatus} = 'UNCLAIMED' AND ${table.toStatus} = 'CLAIMED' AND ${table.resultingLockVersion} = 1 AND ${table.attemptId} IS NULL)) AND (${table.toStatus} <> 'DISPATCH_BOUNDARY_ENTERED' OR ${table.attemptId} IS NOT NULL)`
    ),
    check(
      "evidence_dispatch_events_occurred_at_iso_check",
      sql`${table.occurredAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
    check(
      "evidence_dispatch_events_details_len_check",
      sql`${table.details} IS NULL OR char_length(${table.details}) <= 512`
    ),
  ]
);

/**
 * 7. Persistent Single-Active Daemon Reservation
 * Bound via composite FKs to anchor, session ownership (`ownerBootId`), claim,
 * attempt, and exact committed `DISPATCH_BOUNDARY_ENTERED` event.
 */
export const evidenceDaemonReservations = evidenceDispatchLedgerSchema.table(
  "evidence_daemon_reservations",
  {
    reservationId: uuid("reservation_id").primaryKey(),
    daemonServerId: varchar("daemon_server_id", { length: 128 }).notNull(),
    sessionId: uuid("session_id").notNull(),
    claimId: uuid("claim_id").notNull(),
    dispatchAttemptId: uuid("dispatch_attempt_id").notNull(),
    ownerBootId: uuid("owner_boot_id").notNull(),
    boundaryEventId: uuid("boundary_event_id").notNull(),
    boundaryLockVersion: integer("boundary_lock_version").notNull(),
    boundaryEventStatus: varchar("boundary_event_status", { length: 32 })
      .notNull()
      .default("DISPATCH_BOUNDARY_ENTERED"),
    reservedAt: timestamp("reserved_at", { withTimezone: true }).notNull(),
    reservedAtIso: text("reserved_at_iso").notNull(),
    state: varchar("state", {
      length: 32,
      enum: EVIDENCE_LEDGER_RESERVATION_STATES,
    }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedAtIso: text("released_at_iso"),
    releaseReason: varchar("release_reason", {
      length: 64,
      enum: EVIDENCE_LEDGER_RESERVATION_RELEASE_REASONS,
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    isExecutionCapability: boolean("is_execution_capability").notNull().default(false),
  },
  (table) => [
    foreignKey({
      name: "evidence_daemon_reservations_daemon_fk",
      columns: [table.daemonServerId],
      foreignColumns: [evidenceDaemonAnchors.daemonServerId],
    }).onDelete("restrict"),
    foreignKey({
      name: "evidence_daemon_reservations_ownership_fk",
      columns: [table.sessionId, table.daemonServerId, table.ownerBootId],
      foreignColumns: [
        evidenceSessionOwnership.sessionId,
        evidenceSessionOwnership.daemonServerId,
        evidenceSessionOwnership.ownerBootId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "evidence_daemon_reservations_claim_fk",
      columns: [table.claimId, table.sessionId, table.daemonServerId],
      foreignColumns: [
        evidenceDispatchClaims.claimId,
        evidenceDispatchClaims.sessionId,
        evidenceDispatchClaims.expectedDaemonServerId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "evidence_daemon_reservations_attempt_fk",
      columns: [table.claimId, table.dispatchAttemptId],
      foreignColumns: [
        evidenceDispatchAttempts.claimId,
        evidenceDispatchAttempts.dispatchAttemptId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "evidence_daemon_reservations_boundary_event_fk",
      columns: [
        table.claimId,
        table.boundaryEventId,
        table.boundaryLockVersion,
        table.boundaryEventStatus,
      ],
      foreignColumns: [
        evidenceDispatchEvents.claimId,
        evidenceDispatchEvents.eventId,
        evidenceDispatchEvents.resultingLockVersion,
        evidenceDispatchEvents.toStatus,
      ],
    }).onDelete("restrict"),
    unique("evidence_daemon_reservations_claim_uniq").on(table.claimId),
    unique("evidence_daemon_reservations_attempt_uniq").on(table.dispatchAttemptId),
    uniqueIndex("evidence_daemon_reservations_active_daemon_uidx")
      .on(table.daemonServerId)
      .where(sql`${table.state} = 'ACTIVE_RESERVED'`),
    check(
      "evidence_daemon_reservations_boundary_status_check",
      sql`${table.boundaryEventStatus} = 'DISPATCH_BOUNDARY_ENTERED' AND ${table.boundaryLockVersion} >= 2`
    ),
    check(
      "evidence_daemon_reservations_expires_null_check",
      sql`${table.expiresAt} IS NULL`
    ),
    check(
      "evidence_daemon_reservations_no_capability_check",
      sql`${table.isExecutionCapability} = false`
    ),
    check(
      "evidence_daemon_reservations_state_lifecycle_check",
      sql`(
        (${table.state} = 'ACTIVE_RESERVED' AND ${table.releasedAt} IS NULL AND ${table.releasedAtIso} IS NULL AND ${table.releaseReason} IS NULL)
        OR (${table.state} = 'RELEASED' AND ${table.releasedAt} IS NOT NULL AND ${table.releasedAtIso} IS NOT NULL AND ${table.releaseReason} IS NOT NULL AND ${table.releaseReason} IN ('POST_STATE_VERIFIED_TERMINAL_SETTLED', 'OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED') AND ${table.releasedAt} >= ${table.reservedAt})
      )`
    ),
    check(
      "evidence_daemon_reservations_reserved_at_iso_check",
      sql`${table.reservedAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
    check(
      "evidence_daemon_reservations_released_at_iso_check",
      sql`${table.releasedAtIso} IS NULL OR ${table.releasedAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
  ]
);

/**
 * 8. Append-Only Outcome Evidence
 * Preserves all `DurableDispatchOutcomeEvidence` producer-assertion fields and
 * enforces `(claimId, dispatchAttemptId)` binding via `evidenceDispatchAttempts`.
 */
export const evidenceDispatchOutcomeEvidence = evidenceDispatchLedgerSchema.table(
  "evidence_dispatch_outcome_evidence",
  {
    evidenceId: uuid("evidence_id").primaryKey(),
    claimId: uuid("claim_id").notNull(),
    dispatchAttemptId: uuid("dispatch_attempt_id").notNull(),
    category: varchar("category", {
      length: 32,
      enum: EVIDENCE_LEDGER_OUTCOME_CATEGORIES,
    }).notNull(),
    failureKind: varchar("failure_kind", {
      length: 32,
      enum: EVIDENCE_LEDGER_FAILURE_KINDS,
    }),
    rawExitCode: integer("raw_exit_code"),
    rawStdoutDigest: varchar("raw_stdout_digest", { length: 64 }),
    sanitizedDiagnostic: varchar("sanitized_diagnostic", { length: 512 }),
    postInspectionDigest: varchar("post_inspection_digest", { length: 64 }),
    verifiedResourceId: varchar("verified_resource_id", { length: 128 }),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    recordedAtIso: text("recorded_at_iso").notNull(),
    mockDerived: boolean("mock_derived").notNull(),
    physicalOutcomeAssertedByProducer: boolean("physical_outcome_asserted_by_producer").notNull(),
  },
  (table) => [
    foreignKey({
      name: "evidence_dispatch_outcome_evidence_attempt_fk",
      columns: [table.claimId, table.dispatchAttemptId],
      foreignColumns: [
        evidenceDispatchAttempts.claimId,
        evidenceDispatchAttempts.dispatchAttemptId,
      ],
    }).onDelete("restrict"),
    index("evidence_dispatch_outcome_evidence_claim_recorded_idx").on(
      table.claimId,
      table.recordedAt
    ),
    check(
      "evidence_dispatch_outcome_evidence_category_check",
      sql`${table.category} IN ('POST_STATE_VERIFIED_SUCCESS', 'POST_STATE_VERIFIED_FAILURE', 'OUTCOME_UNKNOWN', 'OPERATOR_SETTLED')`
    ),
    check(
      "evidence_dispatch_outcome_evidence_failure_kind_check",
      sql`(${table.category} = 'POST_STATE_VERIFIED_FAILURE' AND ${table.failureKind} IS NOT NULL AND ${table.failureKind} IN ('CONFIRMED_STATE_MISMATCH', 'CONFIRMED_COMMAND_FAILURE', 'CONFIRMED_NONEXECUTION')) OR (${table.category} <> 'POST_STATE_VERIFIED_FAILURE' AND ${table.failureKind} IS NULL)`
    ),
    check(
      "evidence_dispatch_outcome_evidence_mock_provenance_check",
      sql`NOT (${table.mockDerived} AND ${table.physicalOutcomeAssertedByProducer})`
    ),
    check(
      "evidence_dispatch_outcome_evidence_digests_check",
      sql`(${table.rawStdoutDigest} IS NULL OR ${table.rawStdoutDigest} ~ ${sql.raw(`'${SHA256_LOWER_HEX_REGEX}'`)}) AND (${table.postInspectionDigest} IS NULL OR ${table.postInspectionDigest} ~ ${sql.raw(`'${SHA256_LOWER_HEX_REGEX}'`)})`
    ),
    check(
      "evidence_dispatch_outcome_evidence_recorded_at_iso_check",
      sql`${table.recordedAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
  ]
);

/**
 * 9. Permanent Session Safety Latches
 * At most one permanent safety latch per session (`permanent = true`).
 */
export const evidenceSessionSafetyLatches = evidenceDispatchLedgerSchema.table(
  "evidence_session_safety_latches",
  {
    sessionId: uuid("session_id").primaryKey(),
    triggeringClaimId: uuid("triggering_claim_id"),
    reason: varchar("reason", {
      length: 64,
      enum: EVIDENCE_LEDGER_LATCH_REASONS,
    }).notNull(),
    latchedAt: timestamp("latched_at", { withTimezone: true }).notNull(),
    latchedAtIso: text("latched_at_iso").notNull(),
    permanent: boolean("permanent").notNull().default(true),
  },
  (table) => [
    foreignKey({
      name: "evidence_session_safety_latches_session_fk",
      columns: [table.sessionId],
      foreignColumns: [evidenceSessionOwnership.sessionId],
    }).onDelete("restrict"),
    foreignKey({
      name: "evidence_session_safety_latches_claim_session_fk",
      columns: [table.triggeringClaimId, table.sessionId],
      foreignColumns: [evidenceDispatchClaims.claimId, evidenceDispatchClaims.sessionId],
    }).onDelete("restrict"),
    check(
      "evidence_session_safety_latches_reason_check",
      sql`${table.reason} IN ('OUTCOME_UNKNOWN', 'BOUNDARY_PERSISTENCE_UNCERTAIN', 'STORAGE_WRITE_UNCERTAIN', 'TERMINAL_PERSISTENCE_UNCERTAIN', 'INCONSISTENT_LEDGER_STATE', 'OPERATOR_BLOCKED_AFTER_UNCERTAINTY')`
    ),
    check(
      "evidence_session_safety_latches_permanent_check",
      sql`${table.permanent} = true`
    ),
    check(
      "evidence_session_safety_latches_latched_at_iso_check",
      sql`${table.latchedAtIso} ~ ${sql.raw(`'${ISO_OFFSET_TIMESTAMP_REGEX}'`)}`
    ),
  ]
);
