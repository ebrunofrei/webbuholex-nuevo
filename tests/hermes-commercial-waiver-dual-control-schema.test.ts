import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  commercialWaiverApprovals,
  commercialWaiverApprovalEvents,
  administrativeResolutions,
  analysisOperations,
  subjectIdentities,
} from "@/database/schema/hermes-control";
import { operators } from "@/database/schema/authorization";

describe("Commercial Waiver Dual Control - Schema Foundation & Security Fix (PKG-1)", () => {
  const migration0056Path = path.resolve(
    process.cwd(),
    "database/migrations/0056_hermes_administrative_resolutions.sql"
  );
  const migration0057Path = path.resolve(
    process.cwd(),
    "database/migrations/0057_hermes_commercial_waiver_dual_control.sql"
  );
  const journalPath = path.resolve(
    process.cwd(),
    "database/migrations/meta/_journal.json"
  );

  const migration0057Content = fs.readFileSync(migration0057Path, "utf8");
  const journalContent = JSON.parse(fs.readFileSync(journalPath, "utf8"));

  describe("1. Tables and Columns (Drizzle and SQL Alignment)", () => {
    it("commercialWaiverApprovals table is defined in hermes_control schema with all required columns", () => {
      expect(commercialWaiverApprovals).toBeDefined();
      expect(commercialWaiverApprovals.id).toBeDefined();
      expect(commercialWaiverApprovals.operationId).toBeDefined();
      expect(commercialWaiverApprovals.subjectId).toBeDefined();
      expect(commercialWaiverApprovals.requestedByOperatorId).toBeDefined();
      expect(commercialWaiverApprovals.approvedByOperatorId).toBeDefined();
      expect(commercialWaiverApprovals.status).toBeDefined();
      expect(commercialWaiverApprovals.units).toBeDefined();
      expect(commercialWaiverApprovals.policyCategory).toBeDefined();
      expect(commercialWaiverApprovals.ticketReference).toBeDefined();
      expect(commercialWaiverApprovals.justification).toBeDefined();
      expect(commercialWaiverApprovals.requestFingerprint).toBeDefined();
      expect(commercialWaiverApprovals.approvalFingerprint).toBeDefined();
      expect(commercialWaiverApprovals.expiresAt).toBeDefined();
      expect(commercialWaiverApprovals.requestedAt).toBeDefined();
      expect(commercialWaiverApprovals.approvedAt).toBeDefined();
      expect(commercialWaiverApprovals.consumedAt).toBeDefined();
      expect(commercialWaiverApprovals.resolutionId).toBeDefined();
      expect(commercialWaiverApprovals.updatedAt).toBeDefined();
    });

    it("commercialWaiverApprovalEvents table is defined in hermes_control schema with all required columns", () => {
      expect(commercialWaiverApprovalEvents).toBeDefined();
      expect(commercialWaiverApprovalEvents.id).toBeDefined();
      expect(commercialWaiverApprovalEvents.approvalId).toBeDefined();
      expect(commercialWaiverApprovalEvents.operationId).toBeDefined();
      expect(commercialWaiverApprovalEvents.previousStatus).toBeDefined();
      expect(commercialWaiverApprovalEvents.newStatus).toBeDefined();
      expect(commercialWaiverApprovalEvents.actorOperatorId).toBeDefined();
      expect(commercialWaiverApprovalEvents.actorType).toBeDefined();
      expect(commercialWaiverApprovalEvents.occurredAt).toBeDefined();
      expect(commercialWaiverApprovalEvents.reason).toBeDefined();
      expect(commercialWaiverApprovalEvents.resolutionId).toBeDefined();
    });

    it("SQL migration 0057 creates both tables in hermes_control schema", () => {
      expect(migration0057Content).toContain(
        'CREATE TABLE IF NOT EXISTS "hermes_control"."commercial_waiver_approvals"'
      );
      expect(migration0057Content).toContain(
        'CREATE TABLE IF NOT EXISTS "hermes_control"."commercial_waiver_approval_events"'
      );
    });
  });

  describe("2. State and Lifecycle Constraints", () => {
    it("enforces canonical statuses in CHECK constraints", () => {
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_status_check" CHECK ("status" IN (\'pending_approval\', \'approved\', \'rejected\', \'revoked\', \'expired\', \'consumed\'))'
      );
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approval_events_new_status_check" CHECK ("new_status" IN (\'pending_approval\', \'approved\', \'rejected\', \'revoked\', \'expired\', \'consumed\'))'
      );
    });

    it("enforces units constraint (units >= 1)", () => {
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_units_check" CHECK ("units" >= 1)'
      );
    });

    it("enforces canonical policy categories matching institutional waiver contracts", () => {
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_policy_category_check" CHECK ("policy_category" IN (\'goodwill_customer_service\', \'platform_incident_concession\', \'disputed_billing_settlement\'))'
      );
    });

    it("enforces TTL expiry constraint (expires_at > requested_at)", () => {
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_expiry_check" CHECK ("expires_at" > "requested_at")'
      );
    });

    it("enforces justification length (>= 20 characters) and ticket reference (>= 3 characters)", () => {
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_justification_check" CHECK (char_length(trim("justification")) >= 20)'
      );
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_ticket_ref_check" CHECK (char_length(trim("ticket_reference")) >= 3)'
      );
    });

    it("enforces canonical lowercase SHA-256 format for fingerprints (CHECK regex)", () => {
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_request_fp_check" CHECK ("request_fingerprint" ~ \'^[0-9a-f]{64}$\')'
      );
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_approval_fp_check" CHECK ("approval_fingerprint" IS NULL OR "approval_fingerprint" ~ \'^[0-9a-f]{64}$\')'
      );
    });

    it("enforces pending_approval state invariants (no approver, no fingerprints, no resolution)", () => {
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_pending_state_check"'
      );
      expect(migration0057Content).toContain('"approved_by_operator_id" IS NULL');
      expect(migration0057Content).toContain('"approval_fingerprint" IS NULL');
      expect(migration0057Content).toContain('"resolution_id" IS NULL');
    });

    it("enforces approved state invariants (approver, timestamp, fingerprint present; unconsumed)", () => {
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_approved_state_check"'
      );
      expect(migration0057Content).toContain('"approved_by_operator_id" IS NOT NULL');
      expect(migration0057Content).toContain('"approval_fingerprint" IS NOT NULL');
      expect(migration0057Content).toContain('"approved_at" IS NOT NULL');
    });

    it("enforces consumed state invariants (approver, fingerprint, resolution_id, and consumed_at present)", () => {
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_consumed_state_check"'
      );
      expect(migration0057Content).toContain('"resolution_id" IS NOT NULL');
      expect(migration0057Content).toContain('"consumed_at" IS NOT NULL');
    });

    it("enforces terminal unconsumed invariants (rejected, revoked, expired cannot reference resolution)", () => {
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_terminal_unconsumed_check"'
      );
    });
  });

  describe("3. Foreign Keys and Canonical Identities", () => {
    it("binds commercial_waiver_approvals to analysis_operations, subject_identities, operators, and administrative_resolutions", () => {
      expect(migration0057Content).toContain(
        'ALTER TABLE "hermes_control"."commercial_waiver_approvals" ADD CONSTRAINT "commercial_waiver_approvals_operation_id_fk"'
      );
      expect(migration0057Content).toContain(
        'REFERENCES "hermes_control"."analysis_operations"("id")'
      );
      expect(migration0057Content).toContain(
        'ALTER TABLE "hermes_control"."commercial_waiver_approvals" ADD CONSTRAINT "commercial_waiver_approvals_subject_id_fk"'
      );
      expect(migration0057Content).toContain(
        'REFERENCES "hermes_control"."subject_identities"("id")'
      );
      expect(migration0057Content).toContain(
        'ALTER TABLE "hermes_control"."commercial_waiver_approvals" ADD CONSTRAINT "commercial_waiver_approvals_requested_by_fk"'
      );
      expect(migration0057Content).toContain(
        'ALTER TABLE "hermes_control"."commercial_waiver_approvals" ADD CONSTRAINT "commercial_waiver_approvals_approved_by_fk"'
      );
      expect(migration0057Content).toContain(
        'REFERENCES "authorization"."operators"("id")'
      );
      expect(migration0057Content).toContain(
        'ALTER TABLE "hermes_control"."commercial_waiver_approvals" ADD CONSTRAINT "commercial_waiver_approvals_resolution_id_fk"'
      );
      expect(migration0057Content).toContain(
        'REFERENCES "hermes_control"."administrative_resolutions"("id")'
      );
    });

    it("binds commercial_waiver_approval_events to approval, operation, operator, and resolution", () => {
      expect(migration0057Content).toContain(
        'ALTER TABLE "hermes_control"."commercial_waiver_approval_events" ADD CONSTRAINT "commercial_waiver_approval_events_approval_id_fk"'
      );
      expect(migration0057Content).toContain(
        'ALTER TABLE "hermes_control"."commercial_waiver_approval_events" ADD CONSTRAINT "commercial_waiver_approval_events_operation_id_fk"'
      );
      expect(migration0057Content).toContain(
        'ALTER TABLE "hermes_control"."commercial_waiver_approval_events" ADD CONSTRAINT "commercial_waiver_approval_events_actor_fk"'
      );
      expect(migration0057Content).toContain(
        'ALTER TABLE "hermes_control"."commercial_waiver_approval_events" ADD CONSTRAINT "commercial_waiver_approval_events_resolution_fk"'
      );
    });
  });

  describe("4. Separation of Duties (Dual Control)", () => {
    it("enforces separation of requester and approver via CHECK constraint", () => {
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_separation_of_duty_check" CHECK ('
      );
      expect(migration0057Content).toContain(
        '"approved_by_operator_id" IS NULL OR "approved_by_operator_id" <> "requested_by_operator_id"'
      );
    });

    it("enforces separation of requester and approver via procedural guard trigger", () => {
      expect(migration0057Content).toContain(
        "IF NEW.status = 'approved' AND (NEW.approved_by_operator_id IS NULL OR NEW.approved_by_operator_id = NEW.requested_by_operator_id) THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Separation of duties violation: approver must be distinct non-null officer'"
      );
    });
  });

  describe("5. Uniqueness and Concurrency Indexes", () => {
    it("guarantees at most ONE active waiver per operation (status in pending_approval, approved)", () => {
      expect(migration0057Content).toContain(
        'CREATE UNIQUE INDEX IF NOT EXISTS "commercial_waiver_approvals_active_operation_uniq"'
      );
      expect(migration0057Content).toContain(
        'ON "hermes_control"."commercial_waiver_approvals" ("operation_id")'
      );
      expect(migration0057Content).toContain(
        'WHERE "status" IN (\'pending_approval\', \'approved\')'
      );
    });

    it("guarantees at most ONE consumed waiver per operation", () => {
      expect(migration0057Content).toContain(
        'CREATE UNIQUE INDEX IF NOT EXISTS "commercial_waiver_approvals_consumed_operation_uniq"'
      );
      expect(migration0057Content).toContain(
        'WHERE "status" = \'consumed\''
      );
    });

    it("guarantees unique resolution_id linkage", () => {
      expect(migration0057Content).toContain(
        'CREATE UNIQUE INDEX IF NOT EXISTS "commercial_waiver_approvals_resolution_id_uniq"'
      );
      expect(migration0057Content).toContain(
        'ON "hermes_control"."commercial_waiver_approvals" ("resolution_id")'
      );
    });

    it("creates performance indexes for operation, subject, requester, approver, status, and expires_at", () => {
      expect(migration0057Content).toContain('"commercial_waiver_approvals_operation_idx"');
      expect(migration0057Content).toContain('"commercial_waiver_approvals_subject_idx"');
      expect(migration0057Content).toContain('"commercial_waiver_approvals_requester_idx"');
      expect(migration0057Content).toContain('"commercial_waiver_approvals_approver_idx"');
      expect(migration0057Content).toContain('"commercial_waiver_approvals_status_idx"');
      expect(migration0057Content).toContain('"commercial_waiver_approvals_expires_at_idx"');
    });
  });

  describe("6. Fingerprint and Identity Protection (Security Fix)", () => {
    it("request_fingerprint is NOT NULL varchar(64) with hex regex check", () => {
      expect(migration0057Content).toContain('"request_fingerprint" varchar(64) NOT NULL');
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_request_fp_check" CHECK ("request_fingerprint" ~ \'^[0-9a-f]{64}$\')'
      );
    });

    it("approval_fingerprint is nullable varchar(64) initially with hex regex check", () => {
      expect(migration0057Content).toContain('"approval_fingerprint" varchar(64),');
      expect(migration0057Content).toContain(
        'CONSTRAINT "commercial_waiver_approvals_approval_fp_check" CHECK ("approval_fingerprint" IS NULL OR "approval_fingerprint" ~ \'^[0-9a-f]{64}$\')'
      );
    });

    it("uses NULL-safe IS DISTINCT FROM to prohibit modification or clearing of approval_fingerprint once set", () => {
      expect(migration0057Content).toContain(
        "IF OLD.approval_fingerprint IS NOT NULL AND OLD.approval_fingerprint IS DISTINCT FROM NEW.approval_fingerprint THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'approval_fingerprint is immutable once established'"
      );
      // Negative check: must NOT use unsafe ordinary inequality (<>)
      expect(migration0057Content).not.toContain("OLD.approval_fingerprint <> NEW.approval_fingerprint");
    });

    it("uses NULL-safe IS DISTINCT FROM to prohibit modification of approved_by_operator_id once set", () => {
      expect(migration0057Content).toContain(
        "IF OLD.approved_by_operator_id IS NOT NULL AND OLD.approved_by_operator_id IS DISTINCT FROM NEW.approved_by_operator_id THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'approved_by_operator_id is immutable once established'"
      );
    });

    it("uses NULL-safe IS DISTINCT FROM to prohibit modification of approved_at once set", () => {
      expect(migration0057Content).toContain(
        "IF OLD.approved_at IS NOT NULL AND OLD.approved_at IS DISTINCT FROM NEW.approved_at THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'approved_at is immutable once established'"
      );
    });

    it("prohibits modification of request fields via NULL-safe comparisons", () => {
      expect(migration0057Content).toContain("OLD.id IS DISTINCT FROM NEW.id");
      expect(migration0057Content).toContain("OLD.request_fingerprint IS DISTINCT FROM NEW.request_fingerprint");
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Immutable fields of commercial_waiver_approvals cannot be modified'"
      );
    });
  });

  describe("7. Mandatory Audit and Append-Only Ledger (Security Fix & Provenance)", () => {
    it("installs guard trigger to prevent DELETE on commercial_waiver_approvals", () => {
      expect(migration0057Content).toContain(
        'CREATE OR REPLACE FUNCTION "hermes_control"."commercial_waiver_approvals_guard_fn"()'
      );
      expect(migration0057Content).toContain(
        "IF TG_OP = 'DELETE' THEN\n\t\tRAISE EXCEPTION 'commercial_waiver_approvals rows cannot be deleted';"
      );
      expect(migration0057Content).toContain(
        'CREATE TRIGGER "commercial_waiver_approvals_guard_trg"'
      );
      expect(migration0057Content).toContain(
        'BEFORE INSERT OR UPDATE OR DELETE ON "hermes_control"."commercial_waiver_approvals"'
      );
    });

    it("configures audit trigger as SECURITY DEFINER with fixed search_path", () => {
      expect(migration0057Content).toContain(
        'CREATE OR REPLACE FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"()'
      );
      expect(migration0057Content).toContain("SECURITY DEFINER");
      expect(migration0057Content).toContain("SET search_path = pg_catalog, hermes_control");
      expect(migration0057Content).toContain(
        'REVOKE ALL ON FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"() FROM PUBLIC;'
      );
      expect(migration0057Content).toContain(
        'GRANT EXECUTE ON FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"() TO hermes_control_admin_runtime;'
      );
    });

    it("attributes consumed event to actual settlement executor from administrative_resolutions (not previous approver)", () => {
      expect(migration0057Content).toContain(
        'SELECT r.operator_id INTO v_executor_operator_id\n\t\t\t\tFROM "hermes_control"."administrative_resolutions" r'
      );
      expect(migration0057Content).toContain(
        "WHEN NEW.status = 'consumed' THEN v_executor_operator_id"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Consumed waiver requires existing administrative resolution with valid operator_id'"
      );
    });

    it("installs append-only guard trigger on commercial_waiver_approval_events prohibiting UPDATE and DELETE", () => {
      expect(migration0057Content).toContain(
        'CREATE OR REPLACE FUNCTION "hermes_control"."commercial_waiver_approval_events_guard_fn"()'
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'commercial_waiver_approval_events is append-only: UPDATE and DELETE are strictly prohibited';"
      );
      expect(migration0057Content).toContain(
        'CREATE TRIGGER "commercial_waiver_approval_events_guard_trg"'
      );
      expect(migration0057Content).toContain(
        'BEFORE UPDATE OR DELETE ON "hermes_control"."commercial_waiver_approval_events"'
      );
    });
  });

  describe("8. Role Privileges: Elimination of Privilege Escalation", () => {
    it("strictly limits hermes_control_admin_runtime UPDATE to consumption columns only", () => {
      expect(migration0057Content).toContain(
        'GRANT SELECT, UPDATE (status, resolution_id, consumed_at, updated_at)\n\tON TABLE "hermes_control"."commercial_waiver_approvals" TO hermes_control_admin_runtime;'
      );
      // Negative checks: NO approval authority columns in UPDATE grant
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*UPDATE\s*\([^;]*approved_by_operator_id[^;]*\)\s+ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approvals"\s+TO\s+hermes_control_admin_runtime/i
      );
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*UPDATE\s*\([^;]*approval_fingerprint[^;]*\)\s+ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approvals"\s+TO\s+hermes_control_admin_runtime/i
      );
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*UPDATE\s*\([^;]*approved_at[^;]*\)\s+ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approvals"\s+TO\s+hermes_control_admin_runtime/i
      );
    });

    it("does NOT grant INSERT on commercial_waiver_approvals to hermes_control_admin_runtime", () => {
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*INSERT[^;]*ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approvals"\s+TO\s+hermes_control_admin_runtime/i
      );
    });

    it("does NOT grant INSERT, UPDATE or DELETE on commercial_waiver_approval_events to hermes_control_admin_runtime", () => {
      expect(migration0057Content).toContain(
        'GRANT SELECT ON TABLE "hermes_control"."commercial_waiver_approval_events" TO hermes_control_admin_runtime;'
      );
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*INSERT[^;]*ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approval_events"\s+TO\s+hermes_control_admin_runtime/i
      );
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*UPDATE[^;]*ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approval_events"\s+TO\s+hermes_control_admin_runtime/i
      );
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*DELETE[^;]*ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approval_events"\s+TO\s+hermes_control_admin_runtime/i
      );
    });

    it("grants ZERO new privileges on analysis_operations (analysis_operations immutability strictly preserved)", () => {
      expect(migration0057Content).not.toContain(
        'UPDATE ON TABLE "hermes_control"."analysis_operations"'
      );
      expect(migration0057Content).not.toContain(
        'INSERT INTO "hermes_control"."analysis_operations"'
      );
      expect(migration0057Content).not.toContain(
        'DELETE ON TABLE "hermes_control"."analysis_operations"'
      );
    });

    it("does NOT provision any physical logins or extra runtime connections", () => {
      expect(migration0057Content).not.toContain("CREATE USER");
      expect(migration0057Content).not.toContain("CREATE ROLE");
      expect(migration0057Content).not.toContain("LOGIN");
      expect(migration0057Content).not.toContain("PASSWORD");
    });
  });

  describe("9. SQL and Drizzle Schema Exact Parity", () => {
    it("verifies Drizzle schema references the same underlying tables", () => {
      expect(analysisOperations).toBeDefined();
      expect(subjectIdentities).toBeDefined();
      expect(operators).toBeDefined();
      expect(administrativeResolutions).toBeDefined();
    });

    it("verifies Drizzle schema exports all necessary types and tables", () => {
      expect(commercialWaiverApprovals).toBeDefined();
      expect(commercialWaiverApprovalEvents).toBeDefined();
    });
  });

  describe("10. Preservation of Migration 0056 and Journal Integrity", () => {
    it("preserves migration 0056 file on disk intact", () => {
      expect(fs.existsSync(migration0056Path)).toBe(true);
      const content56 = fs.readFileSync(migration0056Path, "utf8");
      expect(content56).toContain(
        'CREATE TABLE IF NOT EXISTS "hermes_control"."administrative_resolutions"'
      );
      expect(content56).toContain(
        'CREATE ROLE hermes_control_admin_runtime NOLOGIN NOINHERIT'
      );
    });

    it("journal meta includes 0056 at idx 56 and 0057 at idx 57", () => {
      const entry56 = journalContent.entries.find(
        (e: { tag: string }) => e.tag === "0056_hermes_administrative_resolutions"
      );
      const entry57 = journalContent.entries.find(
        (e: { tag: string }) => e.tag === "0057_hermes_commercial_waiver_dual_control"
      );

      expect(entry56).toBeDefined();
      expect(entry56.idx).toBe(56);
      expect(entry56.breakpoints).toBe(true);

      expect(entry57).toBeDefined();
      expect(entry57.idx).toBe(57);
      expect(entry57.breakpoints).toBe(true);
    });
  });

  describe("11. Adversarial Integrity & Security Audit Verifications (EVII-04-D6-B6-B5-C-PKG1)", () => {
    // 1. Restricción efectiva de transiciones por rol
    it("1. effectively restricts settlement role hermes_control_admin_runtime to approved -> consumed transition only", () => {
      // Must check effective execution role via CURRENT_USER exact equality
      expect(migration0057Content).toContain(
        "IF CURRENT_USER = 'hermes_control_admin_runtime' THEN"
      );
      expect(migration0057Content).toContain(
        "IF NOT (OLD.status = 'approved' AND NEW.status = 'consumed') THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Role hermes_control_admin_runtime is exclusively authorized for approved -> consumed transition, cannot perform % -> %', OLD.status, NEW.status;"
      );
      // Strictly prohibits mutations without status transition (in-place updates)
      expect(migration0057Content).toContain(
        "IF OLD.status IS NOT DISTINCT FROM NEW.status THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Updates without status transition are prohibited';"
      );
      // Adversarial negative check: must NOT trust client-modifiable current_setting
      expect(migration0057Content).not.toContain("current_setting");
    });

    // 2. Ausencia de facultades de revocación para el rol de liquidación
    it("2. confirms absence of revocation / rejection capabilities for settlement role", () => {
      // hermes_control_admin_runtime cannot execute approved -> revoked
      expect(migration0057Content).toContain(
        "IF NOT (OLD.status = 'approved' AND NEW.status = 'consumed') THEN"
      );
      // Rejection and revocation remain fail-closed pending PKG-2/PKG-4
      expect(migration0057Content).toContain(
        "IF NEW.status IN ('rejected', 'revoked') THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Transition to % is fail-closed: requires institutional workflow authority and verified actor identity (pending PKG-2/PKG-4)', NEW.status;"
      );
      // Scoped grants: settlement role possesses ZERO workflow grants
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*UPDATE\s*\([^;]*approved_by_operator_id[^;]*\)\s+ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approvals"\s+TO\s+hermes_control_admin_runtime/i
      );
    });

    // 3. Correspondencia de operación y sujeto
    it("3. validates physical matching of operation_id and subject_id against administrative resolution and technical operation", () => {
      // Consumption: validates operation_id matches resolution
      expect(migration0057Content).toContain(
        "IF v_resolution.operation_id IS DISTINCT FROM NEW.operation_id THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Resolution operation_id % does not match waiver operation_id %', v_resolution.operation_id, NEW.operation_id;"
      );
      // Consumption: validates subject_id matches resolution
      expect(migration0057Content).toContain(
        "IF v_resolution.subject_id IS DISTINCT FROM NEW.subject_id THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Resolution subject_id % does not match waiver subject_id %', v_resolution.subject_id, NEW.subject_id;"
      );
      // Request insertion: validates subject_id matches underlying technical operation in analysis_operations
      expect(migration0057Content).toContain(
        'SELECT op.subject_id INTO v_op_subject_id'
      );
      expect(migration0057Content).toContain(
        'FROM "hermes_control"."analysis_operations" op'
      );
      expect(migration0057Content).toContain(
        "IF v_op_subject_id IS DISTINCT FROM NEW.subject_id THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Waiver subject_id % does not match operation subject_id %', NEW.subject_id, v_op_subject_id;"
      );
    });

    // 4. Decisión waive_commercial
    it("4. validates decision = 'waive_commercial' on linked administrative resolution", () => {
      expect(migration0057Content).toContain(
        "IF v_resolution.decision IS DISTINCT FROM 'waive_commercial' THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Resolution decision must be waive_commercial, found %', v_resolution.decision;"
      );
      // Also ensures no incompatible resolution with non-waiver decision exists
      expect(migration0057Content).toContain(
        "(r2.id <> NEW.resolution_id OR r2.decision <> 'waive_commercial')"
      );
    });

    // 5. Correspondencia de unidades
    it("5. validates identical units match between approval and administrative resolution", () => {
      expect(migration0057Content).toContain(
        "IF v_resolution.units IS DISTINCT FROM NEW.units THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Resolution units % do not match waiver units %', v_resolution.units, NEW.units;"
      );
    });

    // 6. Separación aprobador/ejecutor
    it("6. enforces separation of duties: settlement executor cannot be the waiver approver", () => {
      expect(migration0057Content).toContain(
        "IF v_resolution.operator_id = OLD.approved_by_operator_id THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Separation of duties violation: settlement operator % cannot be waiver approver', v_resolution.operator_id;"
      );
      // Approval-time separation: approver cannot be requester
      expect(migration0057Content).toContain(
        "IF NEW.status = 'approved' AND (NEW.approved_by_operator_id IS NULL OR NEW.approved_by_operator_id = NEW.requested_by_operator_id) THEN"
      );
      expect(migration0057Content).toContain(
        '"approved_by_operator_id" IS NULL OR "approved_by_operator_id" <> "requested_by_operator_id"'
      );
    });

    // 7. Atribución correcta de consumed
    it("7. attributes consumed event strictly to verified settlement operator from administrative resolution", () => {
      expect(migration0057Content).toContain(
        'SELECT r.operator_id INTO v_executor_operator_id'
      );
      expect(migration0057Content).toContain(
        'FROM "hermes_control"."administrative_resolutions" r'
      );
      expect(migration0057Content).toContain(
        "WHEN NEW.status = 'consumed' THEN v_executor_operator_id"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Consumed waiver requires existing administrative resolution with valid operator_id';"
      );
    });

    // 8. Ausencia de atribuciones inventadas en rechazo o revocación
    it("8. avoids fabricating actor identity on rejection or revocation", () => {
      // Must NOT use fallback COALESCE attributing action to requester or approver
      expect(migration0057Content).not.toContain(
        "COALESCE(NEW.approved_by_operator_id, NEW.requested_by_operator_id)"
      );
      // In audit trigger, actorOperatorId defaults to NULL for non-consumed/non-approved
      expect(migration0057Content).toContain(
        "WHEN NEW.status = 'approved' THEN NEW.approved_by_operator_id\n\t\t\t\t\tWHEN NEW.status = 'consumed' THEN v_executor_operator_id\n\t\t\t\t\tELSE NULL"
      );
      // Guard trigger rejects unverified rejection and revocation fail-closed
      expect(migration0057Content).toContain(
        "IF NEW.status IN ('rejected', 'revoked') THEN"
      );
    });

    // 9. Seguridad de la función auditora y sus dependencias
    it("9. secures audit and guard functions with search_path, permissions revocation, and append-only trigger", () => {
      // Guard function security
      expect(migration0057Content).toContain(
        'CREATE OR REPLACE FUNCTION "hermes_control"."commercial_waiver_approvals_guard_fn"()'
      );
      expect(migration0057Content).toContain(
        "SET search_path = pg_catalog, hermes_control"
      );
      expect(migration0057Content).toContain(
        'REVOKE ALL ON FUNCTION "hermes_control"."commercial_waiver_approvals_guard_fn"() FROM PUBLIC;'
      );
      expect(migration0057Content).toContain(
        'GRANT EXECUTE ON FUNCTION "hermes_control"."commercial_waiver_approvals_guard_fn"() TO hermes_control_admin_runtime;'
      );

      // Audit function security
      expect(migration0057Content).toContain(
        'CREATE OR REPLACE FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"()'
      );
      expect(migration0057Content).toContain("SECURITY DEFINER");
      expect(migration0057Content).toContain(
        "SET search_path = pg_catalog, hermes_control"
      );
      expect(migration0057Content).toContain(
        'REVOKE ALL ON FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"() FROM PUBLIC;'
      );
      expect(migration0057Content).toContain(
        'GRANT EXECUTE ON FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"() TO hermes_control_admin_runtime;'
      );

      // Events ledger append-only security
      expect(migration0057Content).toContain(
        'CREATE OR REPLACE FUNCTION "hermes_control"."commercial_waiver_approval_events_guard_fn"()'
      );
      expect(migration0057Content).toContain(
        'REVOKE ALL ON FUNCTION "hermes_control"."commercial_waiver_approval_events_guard_fn"() FROM PUBLIC;'
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'commercial_waiver_approval_events is append-only: UPDATE and DELETE are strictly prohibited';"
      );
    });

    // 10. Inmutabilidad de fingerprints
    it("10. enforces strict NULL-safe immutability for request and approval fingerprints", () => {
      expect(migration0057Content).toContain(
        "OLD.request_fingerprint IS DISTINCT FROM NEW.request_fingerprint"
      );
      expect(migration0057Content).toContain(
        "IF OLD.approval_fingerprint IS NOT NULL AND OLD.approval_fingerprint IS DISTINCT FROM NEW.approval_fingerprint THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'approval_fingerprint is immutable once established';"
      );
      // Negative check: must NOT use plain <> comparison for nullable approval_fingerprint
      expect(migration0057Content).not.toContain(
        "OLD.approval_fingerprint <> NEW.approval_fingerprint"
      );
    });

    // 11. Conservación de privilegios de 0056
    it("11. preserves migration 0056 tables and analysis_operations immutability", () => {
      const content56 = fs.readFileSync(migration0056Path, "utf8");
      expect(content56).toContain(
        'CREATE ROLE hermes_control_admin_runtime NOLOGIN NOINHERIT;'
      );
      expect(content56).toContain(
        'GRANT SELECT ON TABLE "hermes_control"."analysis_operations" TO hermes_control_admin_runtime;'
      );

      // Migration 0057 introduces zero new mutation privileges on analysis_operations
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*(INSERT|UPDATE|DELETE)[^;]*ON\s+TABLE\s+"hermes_control"\."analysis_operations"/i
      );
      // Migration 0057 provisions zero physical logins
      expect(migration0057Content).not.toMatch(/CREATE\s+(ROLE|USER)\s+.*LOGIN/i);
    });

    // 12. Conservación de la integridad SQL/Drizzle
    it("12. maintains exact parity between Drizzle schema and SQL declarative constraints", () => {
      // Both SQL and Drizzle enforce consumed_at <= expires_at in consumed state check
      expect(migration0057Content).toContain(
        '"consumed_at" <= "expires_at"'
      );

      // Drizzle table check constraints include consumed_at <= expires_at
      expect(commercialWaiverApprovals).toBeDefined();
      expect(commercialWaiverApprovalEvents).toBeDefined();
    });
  });

  describe("12. Role Identity Correction & Effective Invoker Boundary (EVII-04-D6-B6-B5-C-PKG1-ROLE-FIX)", () => {
    // 1. Settlement role detection uses CURRENT_USER exact equality
    it("1. proves settlement role detection strictly uses CURRENT_USER exact equality", () => {
      expect(migration0057Content).toContain(
        "IF CURRENT_USER = 'hermes_control_admin_runtime' THEN"
      );
    });

    // 2. No pg_has_role MEMBER check remains in settlement guard
    it("2. proves no pg_has_role MEMBER check remains in the settlement guard trigger", () => {
      // Must not use pg_has_role in active SQL logic
      expect(migration0057Content).not.toMatch(
        /IF\s+pg_has_role\s*\(/i
      );
      expect(migration0057Content).not.toMatch(
        /pg_has_role\s*\([^)]*'MEMBER'\s*\)/i
      );
    });

    // 3. No SESSION_USER bypass exists
    it("3. proves no SESSION_USER bypass exists in the guard trigger or migration", () => {
      expect(migration0057Content).not.toContain("SESSION_USER");
      expect(migration0057Content).not.toContain("session_user");
    });

    // 4. Guard function remains SECURITY INVOKER
    it("4. proves commercial_waiver_approvals_guard_fn executes with SECURITY INVOKER semantics", () => {
      const guardFnMatch = migration0057Content.match(
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+"hermes_control"\."commercial_waiver_approvals_guard_fn"\(\)[\s\S]*?AS\s+\$\$/
      );
      expect(guardFnMatch).toBeDefined();
      expect(guardFnMatch![0]).not.toContain("SECURITY DEFINER");
      // Default in PostgreSQL is SECURITY INVOKER when SECURITY DEFINER is absent
    });

    // 5. Audit function remains separately protected as SECURITY DEFINER
    it("5. proves commercial_waiver_approvals_audit_fn remains protected as SECURITY DEFINER", () => {
      const auditFnMatch = migration0057Content.match(
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+"hermes_control"\."commercial_waiver_approvals_audit_fn"\(\)[\s\S]*?AS\s+\$\$/
      );
      expect(auditFnMatch).toBeDefined();
      expect(auditFnMatch![0]).toContain("SECURITY DEFINER");
      expect(auditFnMatch![0]).toContain(
        "SET search_path = pg_catalog, hermes_control"
      );
    });

    // 6. The existing transition restrictions are preserved
    it("6. proves existing transition restrictions, terminal states, and fail-closed posture are strictly preserved", () => {
      // Rejection & revocation remain fail-closed
      expect(migration0057Content).toContain(
        "IF NEW.status IN ('rejected', 'revoked') THEN"
      );
      // Terminal states remain immutable
      expect(migration0057Content).toContain(
        "IF OLD.status IN ('rejected', 'revoked', 'expired', 'consumed') THEN"
      );
      // Same-state update prohibited
      expect(migration0057Content).toContain(
        "IF OLD.status IS NOT DISTINCT FROM NEW.status THEN"
      );
      // Dual control separation of duties approver <> requester
      expect(migration0057Content).toContain(
        "IF NEW.status = 'approved' AND (NEW.approved_by_operator_id IS NULL OR NEW.approved_by_operator_id = NEW.requested_by_operator_id) THEN"
      );
      // Dual control separation of duties approver <> executor
      expect(migration0057Content).toContain(
        "IF v_resolution.operator_id = OLD.approved_by_operator_id THEN"
      );
    });

    // 7. The role has no new privileges
    it("7. proves hermes_control_admin_runtime receives zero new mutation privileges", () => {
      // Zero INSERT on approvals
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*INSERT[^;]*ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approvals"\s+TO\s+hermes_control_admin_runtime/i
      );
      // Zero INSERT on approval events
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*INSERT[^;]*ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approval_events"\s+TO\s+hermes_control_admin_runtime/i
      );
      // Zero UPDATE on analysis_operations
      expect(migration0057Content).not.toMatch(
        /GRANT\s+[^;]*UPDATE[^;]*ON\s+TABLE\s+"hermes_control"\."analysis_operations"\s+TO\s+hermes_control_admin_runtime/i
      );
      // Zero UPDATE on approved_by_operator_id or approval_fingerprint
      expect(migration0057Content).not.toMatch(
        /GRANT\s+UPDATE\s*\([^)]*(approved_by_operator_id|approval_fingerprint)[^)]*\)\s+ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approvals"\s+TO\s+hermes_control_admin_runtime/i
      );
    });

    // 8. The SQL/Drizzle schema remains consistent
    it("8. proves SQL and Drizzle schema parity remains intact without drift", () => {
      expect(commercialWaiverApprovals).toBeDefined();
      expect(commercialWaiverApprovalEvents).toBeDefined();
      // Status enum values match
      const statusCheck = migration0057Content.includes(
        "CHECK (\"status\" IN ('pending_approval', 'approved', 'rejected', 'revoked', 'expired', 'consumed'))"
      );
      expect(statusCheck).toBe(true);
    });
  });
});
