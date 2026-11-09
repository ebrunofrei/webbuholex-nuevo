import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import {
  FailClosedHermesEvidenceVerifier,
} from "@/lib/hermes/control/hermes-administrative-verifier";

describe("Commercial Waiver Role Isolation Foundation (PKG-2-P1-HARDENING-R1)", () => {
  const migration0056Path = path.resolve(
    process.cwd(),
    "database/migrations/0056_hermes_administrative_resolutions.sql"
  );
  const migration0057Path = path.resolve(
    process.cwd(),
    "database/migrations/0057_hermes_commercial_waiver_dual_control.sql"
  );
  const migration0058Path = path.resolve(
    process.cwd(),
    "database/migrations/0058_hermes_commercial_waiver_role_isolation.sql"
  );
  const journalPath = path.resolve(
    process.cwd(),
    "database/migrations/meta/_journal.json"
  );
  const runtimePath = path.resolve(
    process.cwd(),
    "lib/hermes/control/hermes-administrative-runtime.ts"
  );

  const migration0056Content = fs.readFileSync(migration0056Path, "utf8");
  const migration0057Content = fs.readFileSync(migration0057Path, "utf8");
  const migration0058Content = fs.readFileSync(migration0058Path, "utf8");
  const journalContent = JSON.parse(fs.readFileSync(journalPath, "utf8"));
  const runtimeContent = fs.readFileSync(runtimePath, "utf8");

  describe("1. Role Collision Prevention & Strict Fail-Closed Verification", () => {
    it("inspects pg_catalog.pg_roles for preexisting role collision and raises an explicit exception", () => {
      expect(migration0058Content).toMatch(/SELECT\s+rolname\s+INTO\s+v_colliding_role\s+FROM\s+pg_catalog\.pg_roles/i);
      expect(migration0058Content).toContain("'hermes_waiver_requester_runtime'");
      expect(migration0058Content).toContain("'hermes_waiver_approver_runtime'");
      expect(migration0058Content).toContain("'hermes_control_audit_owner'");
      expect(migration0058Content).toContain(
        "RAISE EXCEPTION 'Preexisting role collision detected: role % already exists in cluster. Aborting migration 0058 for administrative reconciliation.', v_colliding_role;"
      );
    });

    it("inspects pg_catalog.pg_auth_members for prospective roles and fails closed if membership exists", () => {
      expect(migration0058Content).toMatch(/SELECT\s+1\s+FROM\s+pg_catalog\.pg_auth_members\s+am/i);
      expect(migration0058Content).toContain(
        "RAISE EXCEPTION 'Preexisting role membership detected in pg_auth_members for prospective roles. Aborting migration 0058 for administrative reconciliation.';"
      );
    });

    it("does NOT use duplicate_object as a silent bypass for role creation", () => {
      expect(migration0058Content).not.toMatch(/duplicate_object\s+THEN\s+null/i);
    });

    it("does NOT issue ALTER ROLE to silently sanitize or modify preexisting roles", () => {
      expect(migration0058Content).not.toMatch(/ALTER\s+ROLE\b/i);
    });

    it("declares hermes_waiver_requester_runtime with all seven negative security attributes", () => {
      expect(migration0058Content).toMatch(
        /CREATE\s+ROLE\s+hermes_waiver_requester_runtime\s+WITH\s+NOLOGIN\s+NOINHERIT\s+NOSUPERUSER\s+NOCREATEDB\s+NOCREATEROLE\s+NOREPLICATION\s+NOBYPASSRLS\s*;/i
      );
    });

    it("declares hermes_waiver_approver_runtime with all seven negative security attributes", () => {
      expect(migration0058Content).toMatch(
        /CREATE\s+ROLE\s+hermes_waiver_approver_runtime\s+WITH\s+NOLOGIN\s+NOINHERIT\s+NOSUPERUSER\s+NOCREATEDB\s+NOCREATEROLE\s+NOREPLICATION\s+NOBYPASSRLS\s*;/i
      );
    });

    it("declares hermes_control_audit_owner with all seven negative security attributes", () => {
      expect(migration0058Content).toMatch(
        /CREATE\s+ROLE\s+hermes_control_audit_owner\s+WITH\s+NOLOGIN\s+NOINHERIT\s+NOSUPERUSER\s+NOCREATEDB\s+NOCREATEROLE\s+NOREPLICATION\s+NOBYPASSRLS\s*;/i
      );
    });

    it("does not create application logins, passwords, or users in migration 0058", () => {
      expect(migration0058Content).not.toMatch(/\bPASSWORD\b/i);
      expect(migration0058Content).not.toMatch(/CREATE\s+ROLE\s+[^;]*\bLOGIN\b/i);
      expect(migration0058Content).not.toMatch(/CREATE\s+USER\b/i);
    });

    it("does not grant membership in these three roles to application logins or runtime roles", () => {
      expect(migration0058Content).not.toMatch(
        /GRANT\s+hermes_waiver_requester_runtime\s+TO\s+(?!CURRENT_USER\b)\w+/i
      );
      expect(migration0058Content).not.toMatch(
        /GRANT\s+hermes_waiver_approver_runtime\s+TO\s+(?!CURRENT_USER\b)\w+/i
      );
      expect(migration0058Content).not.toMatch(
        /GRANT\s+hermes_control_audit_owner\s+TO\s+(?!CURRENT_USER\b)\w+/i
      );
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*\s+TO\s+hermes_control_login\b/i
      );
    });

    it("does not permit requester or approver roles to assume the audit owner role", () => {
      expect(migration0058Content).not.toMatch(
        /GRANT\s+hermes_control_audit_owner\s+TO\s+hermes_waiver_requester_runtime\b/i
      );
      expect(migration0058Content).not.toMatch(
        /GRANT\s+hermes_control_audit_owner\s+TO\s+hermes_waiver_approver_runtime\b/i
      );
    });
  });

  describe("2. Requester and Approver Privilege Boundaries (Fail-Closed)", () => {
    it("grants USAGE on schema hermes_control to requester and approver", () => {
      expect(migration0058Content).toMatch(
        /GRANT\s+USAGE\s+ON\s+SCHEMA\s+"hermes_control"\s+TO\s+hermes_waiver_requester_runtime\s*;/i
      );
      expect(migration0058Content).toMatch(
        /GRANT\s+USAGE\s+ON\s+SCHEMA\s+"hermes_control"\s+TO\s+hermes_waiver_approver_runtime\s*;/i
      );
    });

    it("strictly grants ZERO DML privileges (INSERT, UPDATE, DELETE, TRUNCATE) to requester and approver on commercial_waiver_approvals", () => {
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*(INSERT|UPDATE|DELETE|TRUNCATE)\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"commercial_waiver_approvals"\s+TO\s+hermes_waiver_requester_runtime/i
      );
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*(INSERT|UPDATE|DELETE|TRUNCATE)\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"commercial_waiver_approvals"\s+TO\s+hermes_waiver_approver_runtime/i
      );
    });

    it("strictly grants ZERO table privileges to requester and approver on commercial_waiver_approvals in PKG-2-P1", () => {
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"commercial_waiver_approvals"\s+TO\s+hermes_waiver_requester_runtime/i
      );
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"commercial_waiver_approvals"\s+TO\s+hermes_waiver_approver_runtime/i
      );
    });

    it("strictly grants ZERO DML privileges on administrative_resolutions to workflow roles", () => {
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*(INSERT|UPDATE|DELETE|TRUNCATE)\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"administrative_resolutions"\s+TO\s+hermes_waiver_requester_runtime/i
      );
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*(INSERT|UPDATE|DELETE|TRUNCATE)\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"administrative_resolutions"\s+TO\s+hermes_waiver_approver_runtime/i
      );
    });

    it("strictly grants ZERO privileges on subject_quota_usage to workflow roles", () => {
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"subject_quota_usage"\s+TO\s+hermes_waiver_requester_runtime/i
      );
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"subject_quota_usage"\s+TO\s+hermes_waiver_approver_runtime/i
      );
    });

    it("strictly grants ZERO privileges on analysis_operations to workflow roles", () => {
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"analysis_operations"\s+TO\s+hermes_waiver_requester_runtime/i
      );
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"analysis_operations"\s+TO\s+hermes_waiver_approver_runtime/i
      );
    });

    it("strictly grants ZERO privileges on commercial_waiver_approval_events to workflow roles", () => {
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"commercial_waiver_approval_events"\s+TO\s+hermes_waiver_requester_runtime/i
      );
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*ON\s+(TABLE\s+)?("hermes_control"\.)?"commercial_waiver_approval_events"\s+TO\s+hermes_waiver_approver_runtime/i
      );
    });

    it("strictly denies EXECUTE privileges to requester and approver on functions enabling positive state changes", () => {
      expect(migration0058Content).not.toMatch(
        /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+[^;]*\s+TO\s+hermes_waiver_requester_runtime/i
      );
      expect(migration0058Content).not.toMatch(
        /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+[^;]*\s+TO\s+hermes_waiver_approver_runtime/i
      );
    });
  });

  describe("3. Audit Function Owner Privileges & Ownership Transfer Hardening", () => {
    it("grants USAGE on schema hermes_control to hermes_control_audit_owner", () => {
      expect(migration0058Content).toMatch(
        /GRANT\s+USAGE\s+ON\s+SCHEMA\s+"hermes_control"\s+TO\s+hermes_control_audit_owner\s*;/i
      );
    });

    it("grants INSERT on commercial_waiver_approval_events to hermes_control_audit_owner", () => {
      expect(migration0058Content).toMatch(
        /GRANT\s+INSERT\s+ON\s+TABLE\s+"hermes_control"\."commercial_waiver_approval_events"\s+TO\s+hermes_control_audit_owner\s*;/i
      );
    });

    it("grants column-scoped SELECT (id, operator_id) on administrative_resolutions to hermes_control_audit_owner", () => {
      expect(migration0058Content).toMatch(
        /GRANT\s+SELECT\s*\(\s*id\s*,\s*operator_id\s*\)\s+ON\s+TABLE\s+"hermes_control"\."administrative_resolutions"\s+TO\s+hermes_control_audit_owner\s*;/i
      );
    });

    it("does not grant broad DML (UPDATE, DELETE, TRUNCATE) to audit owner on any table", () => {
      expect(migration0058Content).not.toMatch(
        /GRANT\s+[^;]*(UPDATE|DELETE|TRUNCATE)\s+[^;]*TO\s+hermes_control_audit_owner/i
      );
    });

    it("does not grant privileges on unrelated tables (analysis_operations, subject_quota_usage, subject_entitlements, subject_identities, concurrency_leases)", () => {
      const unrelatedTables = [
        "analysis_operations",
        "subject_quota_usage",
        "subject_entitlements",
        "subject_identities",
        "concurrency_leases",
        "commercial_waiver_approvals",
      ];

      for (const table of unrelatedTables) {
        const tableRegex = new RegExp(
          `GRANT\\s+[^;]*ON\\s+(TABLE\\s+)?("hermes_control"\\.)?"${table}"\\s+TO\\s+hermes_control_audit_owner`,
          "i"
        );
        expect(migration0058Content).not.toMatch(tableRegex);
      }
    });

    it("pre-inspects pg_auth_members for unexpected preexisting membership before temporary grant", () => {
      expect(migration0058Content).toContain(
        "RAISE EXCEPTION 'Unexpected preexisting membership detected between CURRENT_USER (%) and hermes_control_audit_owner. Aborting migration 0058 for administrative reconciliation.', CURRENT_USER;"
      );
    });

    it("pre-inspects schema privileges for unexpected preexisting CREATE before temporary grant", () => {
      expect(migration0058Content).toContain(
        "RAISE EXCEPTION 'Unexpected preexisting CREATE privilege on schema hermes_control for hermes_control_audit_owner. Aborting migration 0058 for administrative reconciliation.';"
      );
    });

    it("uses explicit PostgreSQL 17 membership options: WITH INHERIT FALSE, SET TRUE, ADMIN FALSE", () => {
      expect(migration0058Content).toMatch(
        /GRANT\s+hermes_control_audit_owner\s+TO\s+CURRENT_USER\s+WITH\s+INHERIT\s+FALSE\s*,\s*SET\s+TRUE\s*,\s*ADMIN\s+FALSE\s*;/i
      );
    });

    it("explicitly transfers ownership of commercial_waiver_approvals_audit_fn to hermes_control_audit_owner", () => {
      expect(migration0058Content).toMatch(
        /ALTER\s+FUNCTION\s+"hermes_control"\."commercial_waiver_approvals_audit_fn"\(\)\s+OWNER\s+TO\s+hermes_control_audit_owner\s*;/i
      );
    });

    it("revokes temporary CREATE ON SCHEMA from hermes_control_audit_owner immediately after ALTER OWNER", () => {
      expect(migration0058Content).toMatch(
        /REVOKE\s+CREATE\s+ON\s+SCHEMA\s+"hermes_control"\s+FROM\s+hermes_control_audit_owner\s*;/i
      );
    });

    it("revokes temporary membership from CURRENT_USER immediately after ALTER OWNER", () => {
      expect(migration0058Content).toMatch(
        /REVOKE\s+hermes_control_audit_owner\s+FROM\s+CURRENT_USER\s*;/i
      );
    });

    it("strictly preserves the safe ownership-transfer statement sequence", () => {
      const preValidationIdx = migration0058Content.indexOf("Unexpected preexisting membership detected");
      const grantMemberIdx = migration0058Content.indexOf("GRANT hermes_control_audit_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;");
      const grantCreateIdx = migration0058Content.indexOf('GRANT CREATE ON SCHEMA "hermes_control" TO hermes_control_audit_owner;');
      const alterOwnerIdx = migration0058Content.indexOf('ALTER FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"() OWNER TO hermes_control_audit_owner;');
      const revokeCreateIdx = migration0058Content.indexOf('REVOKE CREATE ON SCHEMA "hermes_control" FROM hermes_control_audit_owner;');
      const revokeMemberIdx = migration0058Content.indexOf("REVOKE hermes_control_audit_owner FROM CURRENT_USER;");

      expect(preValidationIdx).toBeGreaterThan(-1);
      expect(grantMemberIdx).toBeGreaterThan(preValidationIdx);
      expect(grantCreateIdx).toBeGreaterThan(grantMemberIdx);
      expect(alterOwnerIdx).toBeGreaterThan(grantCreateIdx);
      expect(revokeCreateIdx).toBeGreaterThan(alterOwnerIdx);
      expect(revokeMemberIdx).toBeGreaterThan(revokeCreateIdx);
    });

    it("re-enforces REVOKE ALL FROM PUBLIC on audit function and maintains hermes_control_admin_runtime EXECUTE grant", () => {
      expect(migration0058Content).toMatch(
        /REVOKE\s+ALL\s+ON\s+FUNCTION\s+"hermes_control"\."commercial_waiver_approvals_audit_fn"\(\)\s+FROM\s+PUBLIC\s*;/i
      );
      expect(migration0058Content).toMatch(
        /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+"hermes_control"\."commercial_waiver_approvals_audit_fn"\(\)\s+TO\s+hermes_control_admin_runtime\s*;/i
      );
    });
  });

  describe("4. Preservation of Historical Migrations, Guard Function & Journal Consistency", () => {
    it("migration 0056 is identical to git baseline HEAD", () => {
      expect(migration0056Content.length).toBeGreaterThan(0);
      const gitDiff56 = execSync(
        "git diff HEAD -- database/migrations/0056_hermes_administrative_resolutions.sql",
        { encoding: "utf8" }
      );
      expect(gitDiff56.trim()).toBe("");
    });

    it("migration 0057 is identical to git baseline HEAD", () => {
      expect(migration0057Content.length).toBeGreaterThan(0);
      const gitDiff57 = execSync(
        "git diff HEAD -- database/migrations/0057_hermes_commercial_waiver_dual_control.sql",
        { encoding: "utf8" }
      );
      expect(gitDiff57.trim()).toBe("");
    });

    it("migration 0057 guard function commercial_waiver_approvals_guard_fn remains unedited and strictly fail-closed", () => {
      expect(migration0057Content).toContain(
        "IF NEW.status IN ('rejected', 'revoked') THEN"
      );
      expect(migration0057Content).toContain(
        "RAISE EXCEPTION 'Transition to % is fail-closed: requires institutional workflow authority and verified actor identity (pending PKG-2/PKG-4)', NEW.status;"
      );
      expect(migration0057Content).toContain(
        "IF CURRENT_USER = 'hermes_control_admin_runtime' THEN"
      );
      expect(migration0057Content).toContain(
        "IF NOT (OLD.status = 'approved' AND NEW.status = 'consumed') THEN"
      );
    });

    it("migration journal records 0058 exactly once at index 58 with tag 0058_hermes_commercial_waiver_role_isolation", () => {
      const entries58 = journalContent.entries.filter(
        (e: { tag: string }) => e.tag === "0058_hermes_commercial_waiver_role_isolation"
      );
      expect(entries58).toHaveLength(1);

      const entry = entries58[0];
      expect(entry.idx).toBe(58);
      expect(entry.version).toBe("7");
      expect(entry.when).toBe(1791050000000);
      expect(entry.breakpoints).toBe(true);

      // Verify strictly preceded by 0057
      expect(journalContent.entries[57].tag).toBe(
        "0057_hermes_commercial_waiver_dual_control"
      );
      expect(journalContent.entries[58].tag).toBe(
        "0058_hermes_commercial_waiver_role_isolation"
      );
    });
  });

  describe("5. Production Runtime Posture Verification", () => {
    it("production runtime factory injects FailClosedHermesEvidenceVerifier", () => {
      expect(runtimeContent).toContain(
        "const evidenceVerifier = new FailClosedHermesEvidenceVerifier();"
      );
      expect(runtimeContent).toContain(
        "export function createProductionHermesAdministrativeCoordinator(): HermesAdministrativeCoordinator<PostgresAdminTransactionContext> {"
      );
    });

    it("FailClosedHermesEvidenceVerifier rejects all verification attempts by default", async () => {
      const verifier = new FailClosedHermesEvidenceVerifier();
      const result = await verifier.verifyEvidence(
        {
          kind: "institutional_waiver_proof",
          policyCategory: "goodwill_customer_service",
          ticketReference: "TIC-12345",
          authorizingExecutive: "Executive Officer",
          waiverJustification: "Standard institutional commercial waiver justification string.",
        },
        "00000000-0000-0000-0000-000000000001",
        1,
        "waive_commercial"
      );

      expect(result.verified).toBe(false);
      expect(result.failureReason).toContain("fail-closed");
    });
  });
});
