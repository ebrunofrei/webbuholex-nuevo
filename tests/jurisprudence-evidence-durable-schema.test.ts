import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import { z } from "zod";
import * as globalSchemaBarrel from "@/database/schema";
import {
  AUTHORIZED_OPERATION_TYPES,
  DISPATCH_CLAIM_STATUSES,
} from "./helpers/jurisprudence-evidence-operator-authorizer";
import {
  EVIDENCE_DISPATCH_LEDGER_SCHEMA_NAME,
  EVIDENCE_LEDGER_ALL_CLAIM_STATUSES,
  EVIDENCE_LEDGER_FAILURE_KINDS,
  EVIDENCE_LEDGER_FUTURE_TRANSACTIONAL_OBLIGATIONS,
  EVIDENCE_LEDGER_IDENTITY_KINDS,
  EVIDENCE_LEDGER_ISO_OFFSET_TIMESTAMP_REGEX,
  EVIDENCE_LEDGER_LATCH_REASONS,
  EVIDENCE_LEDGER_MAX_SAFE_GENERATION,
  EVIDENCE_LEDGER_OPERATION_TYPES,
  EVIDENCE_LEDGER_OUTCOME_CATEGORIES,
  EVIDENCE_LEDGER_PERSISTED_CLAIM_STATUSES,
  EVIDENCE_LEDGER_RESERVATION_RELEASE_REASONS,
  EVIDENCE_LEDGER_RESERVATION_STATES,
  EVIDENCE_LEDGER_TRANSITION_ACTORS,
  evidenceDaemonAnchors,
  evidenceDaemonReservations,
  evidenceDispatchAttempts,
  evidenceDispatchClaims,
  evidenceDispatchEvents,
  evidenceDispatchLedgerSchema,
  evidenceDispatchOutcomeEvidence,
  evidenceIdentityRegistry,
  evidenceSessionOwnership,
  evidenceSessionSafetyLatches,
} from "@/database/evidence-ledger/schema";

const REPO_ROOT = process.cwd();
const SCHEMA_FILE_PATH = path.resolve(REPO_ROOT, "database/evidence-ledger/schema.ts");
const SQL_FILE_PATH = path.resolve(
  REPO_ROOT,
  "database/evidence-ledger/migrations/0000_evidence_dispatch_ledger.sql"
);
const GLOBAL_SCHEMA_BARREL_PATH = path.resolve(REPO_ROOT, "database/schema/index.ts");

const schemaSource = fs.readFileSync(SCHEMA_FILE_PATH, "utf8");
const sqlSource = fs.readFileSync(SQL_FILE_PATH, "utf8");
const globalBarrelSource = fs.readFileSync(GLOBAL_SCHEMA_BARREL_PATH, "utf8");

const ALL_LEDGER_TABLES = [
  evidenceDaemonAnchors,
  evidenceSessionOwnership,
  evidenceIdentityRegistry,
  evidenceDispatchClaims,
  evidenceDispatchAttempts,
  evidenceDispatchEvents,
  evidenceDaemonReservations,
  evidenceDispatchOutcomeEvidence,
  evidenceSessionSafetyLatches,
] as const;

describe("P3-I2-B1 Isolated Durable Evidence Dispatch Ledger Schema (Static Only — Does Not Prove Physical DDL Execution)", () => {
  describe("1. Isolation and Connection-Free Definition", () => {
    it("defines a dedicated logical PostgreSQL schema isolated from global schema barrels and runtime DB clients", () => {
      expect(EVIDENCE_DISPATCH_LEDGER_SCHEMA_NAME).toBe("evidence_dispatch_ledger");
      expect(evidenceDispatchLedgerSchema.schemaName).toBe("evidence_dispatch_ledger");

      expect(globalBarrelSource).not.toContain("evidence-ledger");
      expect(globalBarrelSource).not.toContain("evidence_dispatch_ledger");
      expect(Object.keys(globalSchemaBarrel)).not.toContain("evidenceDispatchClaims");
      expect(Object.keys(globalSchemaBarrel)).not.toContain("evidenceDaemonReservations");
      expect(Object.keys(globalSchemaBarrel)).not.toContain("evidenceSessionOwnership");

      // Zero imports that open PostgreSQL connections, run migrations, or invoke Docker/subprocess
      expect(schemaSource).not.toMatch(/from\s+["']postgres["']/);
      expect(schemaSource).not.toMatch(/from\s+["']drizzle-orm\/postgres-js["']/);
      expect(schemaSource).not.toMatch(/from\s+["']node:child_process["']/);
      expect(schemaSource).not.toContain("database/client");
      expect(schemaSource).not.toContain("database/roles");
      expect(schemaSource).not.toContain("DATABASE_URL");
      expect(schemaSource).not.toContain("5432");
      expect(schemaSource).not.toContain("5433");
    });

    it("places all nine relational entities inside the dedicated evidence_dispatch_ledger schema", () => {
      const configs = ALL_LEDGER_TABLES.map((t) => getTableConfig(t));
      expect(configs.map((c) => c.name)).toEqual([
        "evidence_daemon_anchors",
        "evidence_session_ownership",
        "evidence_identity_registry",
        "evidence_dispatch_claims",
        "evidence_dispatch_attempts",
        "evidence_dispatch_events",
        "evidence_daemon_reservations",
        "evidence_dispatch_outcome_evidence",
        "evidence_session_safety_latches",
      ]);
      for (const config of configs) {
        expect(config.schema).toBe("evidence_dispatch_ledger");
      }
    });
  });

  describe("2. Contract-to-Column & Enum Alignment (P3-I1 and P3-I2-A)", () => {
    it("aligns enum tuples strictly with the committed P1/P3-I1/P3-I2-A contracts", () => {
      expect(EVIDENCE_LEDGER_OPERATION_TYPES).toEqual(AUTHORIZED_OPERATION_TYPES);
      expect(EVIDENCE_LEDGER_ALL_CLAIM_STATUSES).toEqual(DISPATCH_CLAIM_STATUSES);
      expect(EVIDENCE_LEDGER_PERSISTED_CLAIM_STATUSES).toEqual([
        "CLAIMED",
        "DISPATCH_BOUNDARY_ENTERED",
        "OUTCOME_UNKNOWN",
        "SUCCEEDED",
        "FAILED_CONFIRMED",
        "BLOCKED",
      ]);
      expect(EVIDENCE_LEDGER_TRANSITION_ACTORS).toEqual([
        "DISPATCHER",
        "RECOVERY_RECONCILER",
        "OPERATOR",
      ]);
      expect(EVIDENCE_LEDGER_IDENTITY_KINDS).toEqual(["CLAIM", "ATTEMPT"]);
      expect(EVIDENCE_LEDGER_RESERVATION_STATES).toEqual(["ACTIVE_RESERVED", "RELEASED"]);
      expect(EVIDENCE_LEDGER_RESERVATION_RELEASE_REASONS).toEqual([
        "POST_STATE_VERIFIED_TERMINAL_SETTLED",
        "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED",
      ]);
      expect(EVIDENCE_LEDGER_OUTCOME_CATEGORIES).toEqual([
        "POST_STATE_VERIFIED_SUCCESS",
        "POST_STATE_VERIFIED_FAILURE",
        "OUTCOME_UNKNOWN",
        "OPERATOR_SETTLED",
      ]);
      expect(EVIDENCE_LEDGER_FAILURE_KINDS).toEqual([
        "CONFIRMED_STATE_MISMATCH",
        "CONFIRMED_COMMAND_FAILURE",
        "CONFIRMED_NONEXECUTION",
      ]);
      expect(EVIDENCE_LEDGER_LATCH_REASONS).toEqual([
        "OUTCOME_UNKNOWN",
        "BOUNDARY_PERSISTENCE_UNCERTAIN",
        "STORAGE_WRITE_UNCERTAIN",
        "TERMINAL_PERSISTENCE_UNCERTAIN",
        "INCONSISTENT_LEDGER_STATE",
        "OPERATOR_BLOCKED_AFTER_UNCERTAINTY",
      ]);
    });

    it("maps DurableSessionOwnershipRecord fields without storing an authority-granting verified boolean", () => {
      const cfg = getTableConfig(evidenceSessionOwnership);
      const colNames = cfg.columns.map((c) => c.name);
      expect(colNames).toEqual([
        "session_id",
        "daemon_server_id",
        "owner_boot_id",
        "worker_id",
        "registered_at",
        "registered_at_iso",
      ]);
      expect(colNames).not.toContain("verified");
      expect(colNames).not.toContain("is_verified");
      expect(colNames).not.toContain("execution_authority");
      expect(colNames).not.toContain("commit_verification");
    });

    it("maps all DurableDispatchClaimRecord and embedded DurableAuthorizationReference fields plus lossless *_iso timestamps", () => {
      const cfg = getTableConfig(evidenceDispatchClaims);
      const colNames = cfg.columns.map((c) => c.name);
      expect(colNames).toEqual([
        "claim_id",
        "claim_identity_kind",
        "session_id",
        "ticket_id",
        "signed_run_id",
        "operation_type",
        "resource_generation",
        "target_resource_identity",
        "idempotency_key",
        "command_spec_digest",
        "expected_daemon_server_id",
        "expected_docker_context",
        "expected_docker_endpoint",
        "status",
        "lock_version",
        "claimed_at",
        "claimed_at_iso",
        "boundary_entered_at",
        "boundary_entered_at_iso",
        "boundary_attempt_id",
        "terminalized_at",
        "terminalized_at_iso",
        "auth_signed_grant_digest",
        "auth_key_id",
        "auth_ticket_id",
        "auth_session_id",
        "auth_operator_identity",
        "auth_authorized_run_id",
        "auth_permitted_operations",
        "auth_provisioning_expires_at",
        "auth_provisioning_expires_at_iso",
        "auth_cleanup_grace_period_expires_at",
        "auth_cleanup_grace_period_expires_at_iso",
        "auth_target_daemon_server_id",
        "auth_target_docker_context",
        "auth_target_docker_endpoint",
        "auth_target_immutable_image_digest",
        "auth_recorded_at",
        "auth_recorded_at_iso",
        "auth_execution_authority",
      ]);
    });

    it("maps all fields of attempts, events, daemon reservations, outcome evidence, and latches with paired *_iso columns", () => {
      expect(getTableConfig(evidenceDispatchAttempts).columns.map((c) => c.name)).toEqual([
        "dispatch_attempt_id",
        "attempt_identity_kind",
        "claim_id",
        "attempt_ordinal",
        "worker_id",
        "created_at",
        "created_at_iso",
      ]);

      expect(getTableConfig(evidenceDispatchEvents).columns.map((c) => c.name)).toEqual([
        "event_id",
        "claim_id",
        "sequence",
        "from_status",
        "to_status",
        "occurred_at",
        "occurred_at_iso",
        "resulting_lock_version",
        "attempt_id",
        "actor",
        "details",
      ]);

      expect(getTableConfig(evidenceDaemonReservations).columns.map((c) => c.name)).toEqual([
        "reservation_id",
        "daemon_server_id",
        "session_id",
        "claim_id",
        "dispatch_attempt_id",
        "owner_boot_id",
        "boundary_event_id",
        "boundary_lock_version",
        "boundary_event_status",
        "reserved_at",
        "reserved_at_iso",
        "state",
        "released_at",
        "released_at_iso",
        "release_reason",
        "expires_at",
        "is_execution_capability",
      ]);

      expect(getTableConfig(evidenceDispatchOutcomeEvidence).columns.map((c) => c.name)).toEqual([
        "evidence_id",
        "claim_id",
        "dispatch_attempt_id",
        "category",
        "failure_kind",
        "raw_exit_code",
        "raw_stdout_digest",
        "sanitized_diagnostic",
        "post_inspection_digest",
        "verified_resource_id",
        "recorded_at",
        "recorded_at_iso",
        "mock_derived",
        "physical_outcome_asserted_by_producer",
      ]);

      expect(getTableConfig(evidenceSessionSafetyLatches).columns.map((c) => c.name)).toEqual([
        "session_id",
        "triggering_claim_id",
        "reason",
        "latched_at",
        "latched_at_iso",
        "permanent",
      ]);
    });
  });

  describe("3. Primary Keys, Unique Constraints, Foreign Keys, Partial Indexes & CHECKs", () => {
    it("enforces required PRIMARY KEY and UNIQUE constraints including claim/attempt registry and generation tuple", () => {
      const claimsCfg = getTableConfig(evidenceDispatchClaims);
      const claimUniqueNames = claimsCfg.uniqueConstraints.map((u) => u.name);
      expect(claimUniqueNames).toContain("evidence_dispatch_claims_idempotency_key_uniq");
      expect(claimUniqueNames).toContain("evidence_dispatch_claims_boundary_attempt_id_uniq");
      expect(claimUniqueNames).toContain("evidence_dispatch_claims_generation_tuple_uniq");
      expect(claimUniqueNames).toContain("evidence_dispatch_claims_claim_session_uniq");
      expect(claimUniqueNames).toContain("evidence_dispatch_claims_claim_session_daemon_uniq");

      const genUniq = claimsCfg.uniqueConstraints.find(
        (u) => u.name === "evidence_dispatch_claims_generation_tuple_uniq"
      );
      expect(genUniq?.columns.map((c) => c.name)).toEqual([
        "session_id",
        "operation_type",
        "target_resource_identity",
        "resource_generation",
      ]);

      const attemptsCfg = getTableConfig(evidenceDispatchAttempts);
      expect(attemptsCfg.uniqueConstraints.map((u) => u.name)).toContain(
        "evidence_dispatch_attempts_claim_uniq"
      );
      expect(attemptsCfg.uniqueConstraints.map((u) => u.name)).toContain(
        "evidence_dispatch_attempts_claim_attempt_uniq"
      );

      const eventsCfg = getTableConfig(evidenceDispatchEvents);
      expect(eventsCfg.uniqueConstraints.map((u) => u.name)).toContain(
        "evidence_dispatch_events_claim_sequence_uniq"
      );
      expect(eventsCfg.uniqueConstraints.map((u) => u.name)).toContain(
        "evidence_dispatch_events_boundary_ref_uniq"
      );

      const registryCfg = getTableConfig(evidenceIdentityRegistry);
      expect(registryCfg.uniqueConstraints.map((u) => u.name)).toContain(
        "evidence_identity_registry_id_kind_uniq"
      );
    });

    it("enforces composite foreign keys with strict ON DELETE RESTRICT and zero ON DELETE CASCADE anywhere", () => {
      for (const table of ALL_LEDGER_TABLES) {
        const cfg = getTableConfig(table);
        for (const fk of cfg.foreignKeys) {
          expect(fk.onDelete).toBe("restrict");
        }
      }
      expect(sqlSource).not.toMatch(/ON\s+DELETE\s+CASCADE/i);
      expect(schemaSource).not.toContain('onDelete("cascade")');

      const resFks = getTableConfig(evidenceDaemonReservations).foreignKeys.map((fk) => fk.getName());
      expect(resFks).toContain("evidence_daemon_reservations_daemon_fk");
      expect(resFks).toContain("evidence_daemon_reservations_ownership_fk");
      expect(resFks).toContain("evidence_daemon_reservations_claim_fk");
      expect(resFks).toContain("evidence_daemon_reservations_attempt_fk");
      expect(resFks).toContain("evidence_daemon_reservations_boundary_event_fk");

      const claimFks = getTableConfig(evidenceDispatchClaims).foreignKeys.map((fk) => fk.getName());
      expect(claimFks).toContain("evidence_dispatch_claims_identity_fk");
      expect(claimFks).toContain("evidence_dispatch_claims_ownership_fk");

      const attemptFks = getTableConfig(evidenceDispatchAttempts).foreignKeys.map((fk) => fk.getName());
      expect(attemptFks).toContain("evidence_dispatch_attempts_identity_fk");
      expect(attemptFks).toContain("evidence_dispatch_attempts_claim_fk");

      const latchFks = getTableConfig(evidenceSessionSafetyLatches).foreignKeys.map((fk) => fk.getName());
      expect(latchFks).toContain("evidence_session_safety_latches_session_fk");
      expect(latchFks).toContain("evidence_session_safety_latches_claim_session_fk");
    });

    it("defines partial unique indexes for at most one ACTIVE_RESERVED daemon reservation per daemon and one boundary event per claim", () => {
      const resCfg = getTableConfig(evidenceDaemonReservations);
      const activeDaemonUidx = resCfg.indexes.find(
        (idx) => idx.config.name === "evidence_daemon_reservations_active_daemon_uidx"
      );
      expect(activeDaemonUidx?.config.unique).toBe(true);
      expect(activeDaemonUidx?.config.where).toBeDefined();
      expect(activeDaemonUidx?.config.columns).toHaveLength(1);

      expect(sqlSource).toContain(
        'CREATE UNIQUE INDEX "evidence_daemon_reservations_active_daemon_uidx" ON "evidence_dispatch_ledger"."evidence_daemon_reservations" ("daemon_server_id") WHERE "state" = \'ACTIVE_RESERVED\';'
      );

      const evtCfg = getTableConfig(evidenceDispatchEvents);
      const boundaryUidx = evtCfg.indexes.find(
        (idx) => idx.config.name === "evidence_dispatch_events_one_boundary_per_claim_uidx"
      );
      expect(boundaryUidx?.config.unique).toBe(true);
      expect(boundaryUidx?.config.where).toBeDefined();
    });

    it("preserves append-only and non-authority invariants while NOT requiring consecutive generation numbers", () => {
      const dialect = new PgDialect();

      // Resource generation is bigint (PgBigInt53) with [1, 9007199254740991] so >int4 (e.g. 2147483648) is valid and gaps (2, 5, 9) are allowed
      const claimsCfg = getTableConfig(evidenceDispatchClaims);
      const rgCol = claimsCfg.columns.find((c) => c.name === "resource_generation");
      expect(rgCol?.getSQLType()).toBe("bigint");
      expect(rgCol?.dataType).toBe("number");
      expect(rgCol?.notNull).toBe(true);

      const rgCheck = claimsCfg.checks.find(
        (c) => c.name === "evidence_dispatch_claims_resource_generation_check"
      );
      expect(rgCheck).toBeDefined();
      const rgCheckSql = rgCheck ? dialect.sqlToQuery(rgCheck.value).sql : "";
      expect(rgCheckSql).toContain('"resource_generation" >= 1');
      expect(rgCheckSql).toContain(String(EVIDENCE_LEDGER_MAX_SAFE_GENERATION));
      expect(sqlSource).toContain(
        'CHECK ("resource_generation" >= 1 AND "resource_generation" <= 9007199254740991)'
      );
      expect(sqlSource).not.toMatch(/resource_generation"\s*=\s*1\b/);

      // All *_iso columns use unbounded text for lossless preservation
      for (const table of ALL_LEDGER_TABLES) {
        const cfg = getTableConfig(table);
        for (const col of cfg.columns) {
          if (col.name.endsWith("_iso")) {
            expect(col.getSQLType()).toBe("text");
          }
        }
      }

      // Append-only event/outcome/latch tables omit mutable updated_at columns
      expect(
        getTableConfig(evidenceDispatchEvents).columns.map((c) => c.name)
      ).not.toContain("updated_at");
      expect(
        getTableConfig(evidenceDispatchOutcomeEvidence).columns.map((c) => c.name)
      ).not.toContain("updated_at");
      expect(
        getTableConfig(evidenceSessionSafetyLatches).columns.map((c) => c.name)
      ).not.toContain("updated_at");

      // Permanent latch, non-capability reservation, zero TTL expiry, and NULL-safe lifecycle CHECKs
      const resCfg = getTableConfig(evidenceDaemonReservations);
      const resLifecycleCheck = resCfg.checks.find(
        (c) => c.name === "evidence_daemon_reservations_state_lifecycle_check"
      );
      const resLifecycleSql = resLifecycleCheck ? dialect.sqlToQuery(resLifecycleCheck.value).sql : "";
      expect(resLifecycleSql).toContain('"release_reason" IS NOT NULL');
      expect(resLifecycleSql).toContain("'ACTIVE_RESERVED'");
      expect(resLifecycleSql).toContain("'RELEASED'");

      const outcomeCfg = getTableConfig(evidenceDispatchOutcomeEvidence);
      const failureKindCheck = outcomeCfg.checks.find(
        (c) => c.name === "evidence_dispatch_outcome_evidence_failure_kind_check"
      );
      const failureKindSql = failureKindCheck ? dialect.sqlToQuery(failureKindCheck.value).sql : "";
      expect(failureKindSql).toContain('"failure_kind" IS NOT NULL');
      expect(failureKindSql).toContain("'POST_STATE_VERIFIED_FAILURE'");

      const resChecks = resCfg.checks.map((c) => c.name);
      expect(resChecks).toContain("evidence_daemon_reservations_expires_null_check");
      expect(resChecks).toContain("evidence_daemon_reservations_no_capability_check");

      const latchChecks = getTableConfig(evidenceSessionSafetyLatches).checks.map((c) => c.name);
      expect(latchChecks).toContain("evidence_session_safety_latches_permanent_check");
    });

    it("aligns *_iso CHECK regex with Zod datetime({ offset: true }) for minute-only, >9 fractional digits, leap years, and invalid calendar rejection", () => {
      const zodOffsetSchema = z.string().datetime({ offset: true });
      const sqlRegex = new RegExp(EVIDENCE_LEDGER_ISO_OFFSET_TIMESTAMP_REGEX);

      const validCases = [
        "2026-11-11T10:00Z",
        "2026-11-11T10:00:00Z",
        "2026-11-11T10:00:00.1234567890Z",
        "2026-11-11T10:00:00.12345678901234567890+05:30",
        "2026-11-11T10:00-05:00",
        "2024-02-29T23:59:59Z",
        "2000-02-29T00:00:00+00:00",
      ];
      for (const ts of validCases) {
        expect(zodOffsetSchema.safeParse(ts).success).toBe(true);
        expect(sqlRegex.test(ts)).toBe(true);
      }

      const invalidCases = [
        "2026-99-99T99:99:99Z",
        "2026-02-30T10:00:00Z",
        "2026-04-31T10:00:00Z",
        "2100-02-29T00:00:00Z",
        "2026-02-29T00:00:00Z",
        "2026-11-11T24:00:00Z",
        "2026-11-11T10:00:60Z",
        "2026-11-11T10:00:00",
        "2026-11-11T10:00:00.Z",
      ];
      for (const ts of invalidCases) {
        expect(zodOffsetSchema.safeParse(ts).success).toBe(false);
        expect(sqlRegex.test(ts)).toBe(false);
      }
    });

    it("detects SQL weakening via in-memory mutation probes (resource_generation type and NULL-bypassed CHECKs)", () => {
      const assertSqlInvariants = (candidateSql: string): void => {
        expect(candidateSql).toMatch(/"resource_generation"\s+bigint\s+NOT\s+NULL/);
        expect(candidateSql).toContain(
          'CONSTRAINT "evidence_dispatch_claims_resource_generation_check" CHECK ("resource_generation" >= 1 AND "resource_generation" <= 9007199254740991)'
        );
        expect(candidateSql).toMatch(
          /CONSTRAINT "evidence_daemon_reservations_state_lifecycle_check" CHECK \([^;]*?"release_reason" IS NOT NULL[^;]*?"release_reason" IN/
        );
        expect(candidateSql).toMatch(
          /CONSTRAINT "evidence_dispatch_outcome_evidence_failure_kind_check" CHECK \([^;]*?"failure_kind" IS NOT NULL[^;]*?"failure_kind" IN/
        );
      };

      // Real SQL passes
      assertSqlInvariants(sqlSource);

      // Mutation probe 1: resource_generation bigint -> text (or integer)
      const mutatedTypeToText = sqlSource.replace(
        '"resource_generation" bigint NOT NULL',
        '"resource_generation" text NOT NULL'
      );
      expect(() => assertSqlInvariants(mutatedTypeToText)).toThrow();

      const mutatedTypeToInt = sqlSource.replace(
        '"resource_generation" bigint NOT NULL',
        '"resource_generation" integer NOT NULL'
      );
      expect(() => assertSqlInvariants(mutatedTypeToInt)).toThrow();

      // Mutation probe 2: reservation lifecycle CHECK -> CHECK (true) or missing release_reason IS NOT NULL
      const mutatedResCheckTrue = sqlSource.replace(
        /CONSTRAINT "evidence_daemon_reservations_state_lifecycle_check" CHECK \([^\n]+\)/,
        'CONSTRAINT "evidence_daemon_reservations_state_lifecycle_check" CHECK (true)'
      );
      expect(() => assertSqlInvariants(mutatedResCheckTrue)).toThrow();

      const mutatedResNullBypass = sqlSource.replace(
        'AND "release_reason" IS NOT NULL AND "release_reason" IN',
        'AND "release_reason" IN'
      );
      expect(() => assertSqlInvariants(mutatedResNullBypass)).toThrow();

      // Mutation probe 3: failure evidence CHECK -> CHECK (true) or missing failure_kind IS NOT NULL
      const mutatedOutcomeCheckTrue = sqlSource.replace(
        /CONSTRAINT "evidence_dispatch_outcome_evidence_failure_kind_check" CHECK \([^\n]+\)/,
        'CONSTRAINT "evidence_dispatch_outcome_evidence_failure_kind_check" CHECK (true)'
      );
      expect(() => assertSqlInvariants(mutatedOutcomeCheckTrue)).toThrow();

      const mutatedOutcomeNullBypass = sqlSource.replace(
        'AND "failure_kind" IS NOT NULL AND "failure_kind" IN',
        'AND "failure_kind" IN'
      );
      expect(() => assertSqlInvariants(mutatedOutcomeNullBypass)).toThrow();
    });

    it("explicitly enumerates remaining future transactional obligations without pretending SQL CHECKs enforce them", () => {
      expect(EVIDENCE_LEDGER_FUTURE_TRANSACTIONAL_OBLIGATIONS).toEqual([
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
      ]);

      for (const obligation of EVIDENCE_LEDGER_FUTURE_TRANSACTIONAL_OBLIGATIONS) {
        expect(sqlSource).toContain(obligation);
      }
    });
  });
});
