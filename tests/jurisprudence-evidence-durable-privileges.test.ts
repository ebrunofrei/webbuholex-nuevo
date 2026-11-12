import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = process.cwd();
const LEDGER_0001_PATH = path.resolve(
  REPO_ROOT,
  "database/evidence-ledger/migrations/0001_evidence_dispatch_ledger_privileges.sql"
);
const LEDGER_JOURNAL_PATH = path.resolve(
  REPO_ROOT,
  "database/evidence-ledger/migrations/meta/_journal.json"
);

const sql0001Raw = fs.readFileSync(LEDGER_0001_PATH, "utf8");
const journalRaw = fs.readFileSync(LEDGER_JOURNAL_PATH, "utf8");

const stripSqlComments = (sqlText: string): string =>
  sqlText
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

const ALL_NINE_TABLES = [
  "evidence_daemon_anchors",
  "evidence_session_ownership",
  "evidence_identity_registry",
  "evidence_dispatch_claims",
  "evidence_dispatch_attempts",
  "evidence_dispatch_events",
  "evidence_daemon_reservations",
  "evidence_dispatch_outcome_evidence",
  "evidence_session_safety_latches",
] as const;

const APPEND_ONLY_SEVEN_TABLES = [
  "evidence_daemon_anchors",
  "evidence_session_ownership",
  "evidence_identity_registry",
  "evidence_dispatch_attempts",
  "evidence_dispatch_events",
  "evidence_dispatch_outcome_evidence",
  "evidence_session_safety_latches",
] as const;

const EXPECTED_PROPOSED_ROLES = [
  "evidence_ledger_owner",
  "evidence_ledger_runtime",
  "evidence_ledger_settlement",
] as const;

const EXPECTED_CLAIM_MUTABLE_COLUMNS = [
  "status",
  "lock_version",
  "boundary_entered_at",
  "boundary_entered_at_iso",
  "boundary_attempt_id",
  "terminalized_at",
  "terminalized_at_iso",
] as const;

const ALL_NINE_FUNCTION_SIGNATURES = [
  '"evidence_dispatch_ledger"."prevent_append_only_mutation"()',
  '"evidence_dispatch_ledger"."guard_outcome_evidence_insert"()',
  '"evidence_dispatch_ledger"."guard_dispatch_claims_insert"()',
  '"evidence_dispatch_ledger"."guard_dispatch_claims_update"()',
  '"evidence_dispatch_ledger"."guard_daemon_reservations_insert"()',
  '"evidence_dispatch_ledger"."guard_daemon_reservations_update"()',
  '"evidence_dispatch_ledger"."lock_daemon_and_session"(varchar, uuid, uuid)',
  '"evidence_dispatch_ledger"."lock_claim_scope"(varchar, uuid, uuid, uuid)',
  '"evidence_dispatch_ledger"."release_daemon_reservation"(varchar, uuid, uuid, uuid, uuid, uuid, integer, integer, uuid, timestamptz, text)',
] as const;

function assertB2PrivilegeAndSecurityInvariants(rawSql: string): void {
  const sql = stripSqlComments(rawSql);

  // 1 & 2. Exact proposed roles + restrictive NOLOGIN/NOINHERIT/NOSUPERUSER/... attributes
  for (const role of EXPECTED_PROPOSED_ROLES) {
    const roleRegex = new RegExp(
      `CREATE ROLE ${role} WITH NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;`
    );
    expect(sql).toMatch(roleRegex);
  }
  expect(sql).not.toMatch(/CREATE ROLE[^;]*\bLOGIN\b/i);
  expect(sql).not.toMatch(/\bCREATE ROLE IF NOT EXISTS\b/i);
  expect(sql).not.toMatch(/\bPASSWORD\b/i);

  // 3. Fail-closed superuser bootstrap gate + preexisting role collision & pg_auth_members rejection
  expect(sql).toMatch(/SELECT\s+rolsuper\s+INTO\s+v_is_superuser\s+FROM\s+pg_catalog\.pg_roles\s+WHERE\s+rolname\s*=\s*CURRENT_USER;/i);
  expect(sql).toContain("IF v_is_superuser IS DISTINCT FROM true THEN");
  expect(sql).not.toMatch(/\brolcreaterole\b/i);
  expect(sql).toContain("FROM pg_catalog.pg_roles");
  expect(sql).toContain("FROM pg_catalog.pg_auth_members");
  expect(sql).toMatch(/RAISE EXCEPTION 'Preexisting role collision detected:/);

  // 4 & 5. B2-S01 / R2 Direct superuser ownership transfer AFTER all object creation, triggers, ACLs, and function grants; zero temporary owner membership
  expect(sql).not.toMatch(/GRANT\s+evidence_ledger_owner\s+TO\s+CURRENT_USER\b/i);
  expect(sql).not.toMatch(/REVOKE\s+evidence_ledger_owner\s+FROM\s+CURRENT_USER\b/i);

  const lastCreateTriggerIdx = sql.lastIndexOf("CREATE TRIGGER ");
  const lastCreateFnIdx = sql.lastIndexOf("CREATE FUNCTION ");
  const lastGrantIdx = sql.lastIndexOf("GRANT ");
  const lastRevokePublicFnIdx = sql.lastIndexOf("FROM PUBLIC;");
  const alterSchemaOwnerStmt =
    'ALTER SCHEMA "evidence_dispatch_ledger" OWNER TO evidence_ledger_owner;';
  const alterSchemaIdx = sql.indexOf(alterSchemaOwnerStmt);
  expect(lastCreateTriggerIdx).toBeGreaterThan(-1);
  expect(lastCreateFnIdx).toBeGreaterThan(-1);
  expect(lastGrantIdx).toBeGreaterThan(-1);
  expect(lastRevokePublicFnIdx).toBeGreaterThan(-1);
  expect(alterSchemaIdx).toBeGreaterThan(lastCreateTriggerIdx);
  expect(alterSchemaIdx).toBeGreaterThan(lastCreateFnIdx);
  expect(alterSchemaIdx).toBeGreaterThan(lastGrantIdx);
  expect(alterSchemaIdx).toBeGreaterThan(lastRevokePublicFnIdx);

  for (const table of ALL_NINE_TABLES) {
    const stmt = `ALTER TABLE "evidence_dispatch_ledger"."${table}" OWNER TO evidence_ledger_owner;`;
    const idx = sql.indexOf(stmt);
    expect(idx).toBeGreaterThan(alterSchemaIdx);
  }
  for (const fnSig of ALL_NINE_FUNCTION_SIGNATURES) {
    const stmt = `ALTER FUNCTION ${fnSig} OWNER TO evidence_ledger_owner;`;
    const idx = sql.indexOf(stmt);
    expect(idx).toBeGreaterThan(alterSchemaIdx);
  }

  expect(sql).not.toMatch(/GRANT\s+evidence_ledger_owner\s+TO\s+evidence_ledger_runtime\b/i);
  expect(sql).not.toMatch(/GRANT\s+evidence_ledger_owner\s+TO\s+evidence_ledger_settlement\b/i);
  expect(sql).not.toMatch(/GRANT\s+evidence_ledger_settlement\s+TO\s+evidence_ledger_runtime\b/i);
  expect(sql).not.toMatch(/GRANT\s+evidence_ledger_runtime\s+TO\s+evidence_ledger_settlement\b/i);

  // 6 & 7. B2-S03 No PUBLIC schema access, no ineffective per-schema function default-privilege claim, explicit REVOKE on all 9 functions
  expect(sql).toContain('REVOKE ALL ON SCHEMA "evidence_dispatch_ledger" FROM PUBLIC;');
  expect(sql).toContain('REVOKE ALL ON ALL TABLES IN SCHEMA "evidence_dispatch_ledger" FROM PUBLIC;');
  expect(sql).toContain('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "evidence_dispatch_ledger" FROM PUBLIC;');
  expect(sql).not.toMatch(/ALTER\s+DEFAULT\s+PRIVILEGES[\s\S]*?\bON\s+FUNCTIONS\b/i);
  expect(sql).not.toMatch(/GRANT\s+CREATE\s+ON\s+SCHEMA\s+"evidence_dispatch_ledger"/i);
  expect(sql).not.toMatch(/GRANT[^;]*\bTO\s+PUBLIC\b/i);
  for (const fnSig of ALL_NINE_FUNCTION_SIGNATURES) {
    expect(sql).toContain(`REVOKE ALL ON FUNCTION ${fnSig} FROM PUBLIC;`);
  }

  // 8, 9, 10, 11. Exact runtime table privileges, exact 7 claim UPDATE columns, no reservation UPDATE, no DELETE/TRUNCATE
  for (const table of ALL_NINE_TABLES) {
    expect(sql).toContain(
      `REVOKE ALL ON TABLE "evidence_dispatch_ledger"."${table}" FROM PUBLIC, evidence_ledger_runtime, evidence_ledger_settlement;`
    );
    expect(sql).not.toMatch(/\bWITH\s+GRANT\s+OPTION\b/i);
    expect(sql).not.toMatch(
      new RegExp(`GRANT[^;]*\\b(DELETE|TRUNCATE|REFERENCES|TRIGGER)\\b[^;]*\\b${table}\\b`, "i")
    );
  }

  for (const table of APPEND_ONLY_SEVEN_TABLES) {
    expect(sql).toContain(
      `GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."${table}" TO evidence_ledger_runtime;`
    );
    expect(sql).not.toMatch(new RegExp(`GRANT[^;]*\\bUPDATE\\b[^;]*\\b${table}\\b`, "i"));
  }

  expect(sql).toContain(
    'GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."evidence_daemon_reservations" TO evidence_ledger_runtime;'
  );
  expect(sql).not.toMatch(/GRANT[^;]*\bUPDATE\b[^;]*\bevidence_daemon_reservations\b/i);

  expect(sql).toContain(
    'GRANT SELECT, INSERT ON TABLE "evidence_dispatch_ledger"."evidence_dispatch_claims" TO evidence_ledger_runtime;'
  );
  const claimUpdateMatch =
    /GRANT UPDATE\s*\(([^)]+)\)\s*ON TABLE "evidence_dispatch_ledger"\."evidence_dispatch_claims" TO evidence_ledger_runtime;/m.exec(
      sql
    );
  expect(claimUpdateMatch?.[1]).toBeDefined();
  const grantedClaimCols = (claimUpdateMatch?.[1] ?? "")
    .split(",")
    .map((c) => c.replace(/["\s]/g, ""))
    .filter(Boolean);
  expect(grantedClaimCols).toEqual([...EXPECTED_CLAIM_MUTABLE_COLUMNS]);
  expect(sql).not.toMatch(
    /GRANT\s+UPDATE\s+ON\s+TABLE\s+"evidence_dispatch_ledger"\."evidence_dispatch_claims"/i
  );

  // 12 & 13. Immutability trigger attachment & operation for every relevant table (UPDATE/DELETE/TRUNCATE)
  expect(sql).toContain("RAISE EXCEPTION 'Historical immutability violation:");
  for (const table of APPEND_ONLY_SEVEN_TABLES) {
    expect(sql).toMatch(
      new RegExp(
        `BEFORE UPDATE OR DELETE ON "evidence_dispatch_ledger"\\."${table}"\\s+FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"\\."prevent_append_only_mutation"\\(\\);`
      )
    );
    expect(sql).toMatch(
      new RegExp(
        `BEFORE TRUNCATE ON "evidence_dispatch_ledger"\\."${table}"\\s+FOR EACH STATEMENT EXECUTE FUNCTION "evidence_dispatch_ledger"\\."prevent_append_only_mutation"\\(\\);`
      )
    );
  }
  for (const guardedTable of ["evidence_dispatch_claims", "evidence_daemon_reservations"] as const) {
    expect(sql).toMatch(
      new RegExp(
        `BEFORE DELETE ON "evidence_dispatch_ledger"\\."${guardedTable}"\\s+FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"\\."prevent_append_only_mutation"\\(\\);`
      )
    );
    expect(sql).toMatch(
      new RegExp(
        `BEFORE TRUNCATE ON "evidence_dispatch_ledger"\\."${guardedTable}"\\s+FOR EACH STATEMENT EXECUTE FUNCTION "evidence_dispatch_ledger"\\."prevent_append_only_mutation"\\(\\);`
      )
    );
  }

  // B2-S02: OPERATOR_SETTLED INSERT prohibition & trigger attachment on outcome evidence
  expect(sql).toContain("IF NEW.category = 'OPERATOR_SETTLED' THEN");
  expect(sql).toMatch(
    /CREATE TRIGGER "evidence_dispatch_outcome_evidence_insert_guard_trg"\s+BEFORE INSERT ON "evidence_dispatch_ledger"\."evidence_dispatch_outcome_evidence"\s+FOR EACH ROW EXECUTE FUNCTION "evidence_dispatch_ledger"\."guard_outcome_evidence_insert"\(\);/
  );

  // 14, 15, 16. Claim initial insert guard, valid state transitions, terminal immutability, immutable fields
  expect(sql).toContain("IF NEW.status <> 'CLAIMED' THEN");
  expect(sql).toContain("IF NEW.lock_version <> 1 THEN");
  expect(sql).toContain("IF OLD.status IN ('SUCCEEDED', 'FAILED_CONFIRMED', 'BLOCKED') THEN");
  expect(sql).toContain(
    "(OLD.status = 'CLAIMED' AND NEW.status IN ('DISPATCH_BOUNDARY_ENTERED', 'FAILED_CONFIRMED', 'BLOCKED'))"
  );
  expect(sql).toContain(
    "(OLD.status = 'DISPATCH_BOUNDARY_ENTERED' AND NEW.status IN ('SUCCEEDED', 'FAILED_CONFIRMED', 'OUTCOME_UNKNOWN', 'BLOCKED'))"
  );
  expect(sql).toContain("(OLD.status = 'OUTCOME_UNKNOWN' AND NEW.status = 'BLOCKED')");
  expect(sql).toContain("NEW.lock_version IS DISTINCT FROM OLD.lock_version + 1");
  expect(sql).toContain("NEW.auth_execution_authority IS DISTINCT FROM OLD.auth_execution_authority");

  // 17. Reservation insert & no reactivation
  expect(sql).toContain("IF NEW.state <> 'ACTIVE_RESERVED' THEN");
  expect(sql).toContain("IF OLD.state <> 'ACTIVE_RESERVED' OR NEW.state <> 'RELEASED' THEN");
  expect(sql).toContain(
    'BEFORE UPDATE ON "evidence_dispatch_ledger"."evidence_daemon_reservations"'
  );

  // 18, 19, 20 & B2-S04. Settlement execution isolation, event continuity, terminal event, evidence chronology, bindings
  const releaseFnSig =
    '"evidence_dispatch_ledger"."release_daemon_reservation"(varchar, uuid, uuid, uuid, uuid, uuid, integer, integer, uuid, timestamptz, text)';
  expect(sql).toContain(`GRANT EXECUTE ON FUNCTION ${releaseFnSig} TO evidence_ledger_settlement;`);
  expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION[^;]*release_daemon_reservation[^;]*evidence_ledger_runtime/i);
  expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION[^;]*release_daemon_reservation[^;]*PUBLIC/i);

  expect(sql).toContain("IF v_claim_status = 'OUTCOME_UNKNOWN' THEN");
  expect(sql).toContain("IF v_claim_status NOT IN ('SUCCEEDED', 'FAILED_CONFIRMED', 'BLOCKED') THEN");
  expect(sql).toContain("SELECT COUNT(*)::integer, MIN(e.sequence), MAX(e.sequence)");
  expect(sql).toContain("IF v_event_count IS DISTINCT FROM v_claim_lock_version");
  expect(sql).toContain("AND e.sequence = v_claim_lock_version");
  expect(sql).toContain("IF v_terminal_to_status IS DISTINCT FROM v_claim_status");
  expect(sql).toContain("IF v_evidence_recorded_at < v_boundary_occurred_at");
  expect(sql).toContain("OR v_evidence_recorded_at > p_released_at THEN");
  expect(sql).toContain("v_evidence_category <> 'POST_STATE_VERIFIED_SUCCESS'");
  expect(sql).toContain("v_evidence_category <> 'OPERATOR_SETTLED'");
  expect(sql).toContain("v_res_owner_boot IS DISTINCT FROM p_expected_owner_boot_id");
  expect(sql).toContain("v_owner_boot_id IS DISTINCT FROM p_expected_owner_boot_id");

  // 21, 22, 23. Safe search_path, qualified references, no generic privileged SQL API
  const searchPathMatches = sql.match(/SET search_path = pg_catalog/g) ?? [];
  expect(searchPathMatches.length).toBeGreaterThanOrEqual(9);
  expect(sql).not.toMatch(/SET\s+search_path\s*=\s+(?!pg_catalog\b)/i);
  expect(sql).not.toMatch(/\bEXECUTE\s+(?!FUNCTION\b|ON\s+FUNCTION\b)/i);

  // 25 & 26. No shared migration references & no runtime activation
  expect(sql).not.toMatch(/\bhermes_control\b/);
  expect(sql).not.toMatch(/\bjurisprudence_internal\b/);
  expect(sql).not.toMatch(/\bjurisprudence_public\b/);
  expect(sql).not.toMatch(/"public"\./);
}

describe("P3-I2-B2-I1-R1 Isolated Evidence Ledger Privileges, Immutability & Settlement Foundation (Static Only — No Physical Execution)", () => {
  it("enforces all B2 role, ownership order, ACL, immutability, locking, and settlement invariants on 0001 SQL", () => {
    assertB2PrivilegeAndSecurityInvariants(sql0001Raw);
  });

  it("maintains journal 0000/0001 consistency without altering 0000", () => {
    const parsed = JSON.parse(journalRaw) as {
      entries: Array<{ idx: number; tag: string; when: number; breakpoints: boolean }>;
    };
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]?.idx).toBe(0);
    expect(parsed.entries[0]?.tag).toBe("0000_evidence_dispatch_ledger");
    expect(parsed.entries[1]?.idx).toBe(1);
    expect(parsed.entries[1]?.tag).toBe("0001_evidence_dispatch_ledger_privileges");
  });

  it("rejects adversarial in-memory SQL weakenings across R2 superuser bootstrap, B2-S01..S04, and role-isolation boundaries", () => {
    const mutations: Array<{ name: string; transform: (s: string) => string }> = [
      {
        name: "1. Remove superuser assertion",
        transform: (s) =>
          s.replace(
            "IF v_is_superuser IS DISTINCT FROM true THEN",
            "IF false AND v_is_superuser IS DISTINCT FROM true THEN"
          ),
      },
      {
        name: "2. Change assertion to permit ordinary CREATEROLE",
        transform: (s) =>
          s.replace(
            "SELECT rolsuper INTO v_is_superuser",
            "SELECT rolcreaterole INTO v_is_superuser"
          ),
      },
      {
        name: "3. Reintroduce temporary owner membership GRANT",
        transform: (s) =>
          s.replace(
            'ALTER SCHEMA "evidence_dispatch_ledger" OWNER TO evidence_ledger_owner;',
            'GRANT evidence_ledger_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;\nALTER SCHEMA "evidence_dispatch_ledger" OWNER TO evidence_ledger_owner;'
          ),
      },
      {
        name: "4. Reintroduce non-superuser self-REVOKE as purported isolation guarantee",
        transform: (s) => `${s}\nREVOKE evidence_ledger_owner FROM CURRENT_USER;`,
      },
      {
        name: "5. Transfer ownership before required function/ACL work",
        transform: (s) =>
          s
            .replace(
              'ALTER SCHEMA "evidence_dispatch_ledger" OWNER TO evidence_ledger_owner;',
              ""
            )
            .replace(
              'REVOKE ALL ON SCHEMA "evidence_dispatch_ledger" FROM PUBLIC;',
              'REVOKE ALL ON SCHEMA "evidence_dispatch_ledger" FROM PUBLIC;\nALTER SCHEMA "evidence_dispatch_ledger" OWNER TO evidence_ledger_owner;'
            ),
      },
      {
        name: "6. Grant owner membership to runtime",
        transform: (s) =>
          `${s}\nGRANT evidence_ledger_owner TO evidence_ledger_runtime;`,
      },
      {
        name: "7a. Grant settlement EXECUTE to runtime",
        transform: (s) =>
          s.replace(
            'GRANT EXECUTE ON FUNCTION "evidence_dispatch_ledger"."release_daemon_reservation"(varchar, uuid, uuid, uuid, uuid, uuid, integer, integer, uuid, timestamptz, text) TO evidence_ledger_settlement;',
            'GRANT EXECUTE ON FUNCTION "evidence_dispatch_ledger"."release_daemon_reservation"(varchar, uuid, uuid, uuid, uuid, uuid, integer, integer, uuid, timestamptz, text) TO evidence_ledger_runtime;'
          ),
      },
      {
        name: "7b. Grant settlement EXECUTE to PUBLIC",
        transform: (s) =>
          s.replace(
            'GRANT EXECUTE ON FUNCTION "evidence_dispatch_ledger"."release_daemon_reservation"(varchar, uuid, uuid, uuid, uuid, uuid, integer, integer, uuid, timestamptz, text) TO evidence_ledger_settlement;',
            'GRANT EXECUTE ON FUNCTION "evidence_dispatch_ledger"."release_daemon_reservation"(varchar, uuid, uuid, uuid, uuid, uuid, integer, integer, uuid, timestamptz, text) TO PUBLIC;'
          ),
      },
      {
        name: "8a. Remove OPERATOR_SETTLED insertion guard",
        transform: (s) =>
          s.replace(
            "IF NEW.category = 'OPERATOR_SETTLED' THEN",
            "IF false AND NEW.category = 'OPERATOR_SETTLED' THEN"
          ),
      },
      {
        name: "8b. Remove INSERT trigger attachment to outcome evidence",
        transform: (s) =>
          s.replace(
            /CREATE TRIGGER "evidence_dispatch_outcome_evidence_insert_guard_trg"[\s\S]*?;/,
            ""
          ),
      },
      {
        name: "9a. Weaken historical immutability (remove event row trigger)",
        transform: (s) =>
          s.replace(
            /CREATE TRIGGER "evidence_dispatch_events_immutable_row_trg"[\s\S]*?;/,
            ""
          ),
      },
      {
        name: "9b. Weaken historical immutability (remove TRUNCATE protection)",
        transform: (s) =>
          s.replace(
            /CREATE TRIGGER "evidence_dispatch_claims_no_truncate_trg"[\s\S]*?;/,
            ""
          ),
      },
      {
        name: "10a. Weaken release validation (accept OUTCOME_UNKNOWN)",
        transform: (s) =>
          s.replace(
            "IF v_claim_status = 'OUTCOME_UNKNOWN' THEN",
            "IF false AND v_claim_status = 'OUTCOME_UNKNOWN' THEN"
          ),
      },
      {
        name: "10b. Weaken release validation (remove terminal head event check)",
        transform: (s) =>
          s.replace(
            "IF v_terminal_to_status IS DISTINCT FROM v_claim_status",
            "IF false AND v_terminal_to_status IS DISTINCT FROM v_claim_status"
          ),
      },
      {
        name: "10c. Weaken release validation (remove event continuity check)",
        transform: (s) =>
          s.replace(
            "IF v_event_count IS DISTINCT FROM v_claim_lock_version",
            "IF false AND v_event_count IS DISTINCT FROM v_claim_lock_version"
          ),
      },
      {
        name: "10d. Weaken release validation (remove ownerBootId check)",
        transform: (s) =>
          s.replace("OR v_res_owner_boot IS DISTINCT FROM p_expected_owner_boot_id", ""),
      },
    ];

    for (const m of mutations) {
      const mutated = m.transform(sql0001Raw);
      expect(mutated, `Mutation "${m.name}" did not alter SQL`).not.toBe(sql0001Raw);
      expect(
        () => assertB2PrivilegeAndSecurityInvariants(mutated),
        `Mutation "${m.name}" was not rejected`
      ).toThrow();
    }
  });
});
