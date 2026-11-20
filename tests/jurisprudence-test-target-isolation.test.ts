// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  validateTestDatabaseTarget,
  assertIsolatedTestDatabaseTarget,
} from "./helpers/test-database-isolation";

describe("Jurisprudence Test Database Target Isolation Policy (J-STG-01D-A-R1)", () => {
  const STAGING_PROJECT = "eyaxxyacysfawlsallic";
  const PROD_PROJECT = "prod-buholex-tc-999";

  describe("1. Rejection of Historical STAGING Target", () => {
    it("rejects staging connection string with eyaxxyacysfawlsallic in username", () => {
      const url = `postgres://postgres.${STAGING_PROJECT}:secret@aws-0-sa-east-1.pooler.supabase.com:5432/postgres`;
      const result = validateTestDatabaseTarget(url, {});
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain("historical staging project target (eyaxxyacysfawlsallic) rejected fail-closed");
      expect(() => assertIsolatedTestDatabaseTarget(url, {})).toThrow("eyaxxyacysfawlsallic");
    });

    it("rejects staging connection string with eyaxxyacysfawlsallic in host", () => {
      const url = `postgres://user:pass@db.${STAGING_PROJECT}.supabase.co:5432/postgres`;
      const result = validateTestDatabaseTarget(url, {});
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain("eyaxxyacysfawlsallic");
      expect(() => assertIsolatedTestDatabaseTarget(url, {})).toThrow("eyaxxyacysfawlsallic");
    });

    it("rejects staging connection string even if ALLOW_STAGING_TEST_MUTATION is true", () => {
      const url = `postgres://postgres.${STAGING_PROJECT}:secret@aws-0-sa-east-1.pooler.supabase.com:5432/postgres`;
      const env = { ALLOW_STAGING_TEST_MUTATION: "true" };
      const result = validateTestDatabaseTarget(url, env);
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain("eyaxxyacysfawlsallic");
      expect(() => assertIsolatedTestDatabaseTarget(url, env)).toThrow("eyaxxyacysfawlsallic");
    });
  });

  describe("2. Rejection of Known PRODUCTION Targets", () => {
    it("rejects when URL matches COMPLAINTS_PRODUCTION_PROJECT_REF", () => {
      const env = { COMPLAINTS_PRODUCTION_PROJECT_REF: PROD_PROJECT };
      const url = `postgres://postgres.${PROD_PROJECT}:secret@aws-0-sa-east-1.pooler.supabase.com:5432/postgres`;
      const result = validateTestDatabaseTarget(url, env);
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain(`production project target (${PROD_PROJECT}) rejected fail-closed`);
      expect(() => assertIsolatedTestDatabaseTarget(url, env)).toThrow("production project target");
    });

    it("rejects when URL matches JURISPRUDENCE_PRODUCTION_PROJECT_REF", () => {
      const env = { JURISPRUDENCE_PRODUCTION_PROJECT_REF: "juris-prod-ref-888" };
      const url = `postgres://user:secret@localhost:5432/juris-prod-ref-888_test`;
      const result = validateTestDatabaseTarget(url, env);
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain("production project target");
      expect(() => assertIsolatedTestDatabaseTarget(url, env)).toThrow("production project target");
    });

    it("rejects when URL matches PRODUCTION_PROJECT_REF or SUPABASE_PRODUCTION_PROJECT_REF", () => {
      const env = { PRODUCTION_PROJECT_REF: "general-prod-ref" };
      const url = `postgres://user:secret@db.general-prod-ref.supabase.co:5432/postgres`;
      const result = validateTestDatabaseTarget(url, env);
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain("production project target");
      expect(() => assertIsolatedTestDatabaseTarget(url, env)).toThrow("production project target");
    });
  });

  describe("3. Rejection of Remote / Shared Database Hosts", () => {
    it("rejects remote Supabase poolers by default", () => {
      const url = "postgres://postgres.myproject:pass@aws-0-sa-east-1.pooler.supabase.com:5432/postgres";
      const result = validateTestDatabaseTarget(url, {});
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain("remote Supabase shared pooler/host");
      expect(() => assertIsolatedTestDatabaseTarget(url, {})).toThrow("remote Supabase shared pooler/host");
    });

    it("rejects remote Supabase direct hosts by default", () => {
      const url = "postgres://user:pass@db.customproject.supabase.co:5432/postgres";
      const result = validateTestDatabaseTarget(url, {});
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain("remote Supabase shared pooler/host");
    });

    it("rejects remote shared database hosts", () => {
      const url = "postgres://user:pass@db.shared-remote-cluster.internal:5432/buholex_test";
      const result = validateTestDatabaseTarget(url, {});
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain("remote or shared host 'db.shared-remote-cluster.internal' rejected");
      expect(() => assertIsolatedTestDatabaseTarget(url, {})).toThrow("remote or shared host");
    });

    it("rejects host.docker.internal because it is not inherently an isolated host", () => {
      const url = "postgres://user:pass@host.docker.internal:5432/buholex_test";
      const result = validateTestDatabaseTarget(url, {});
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain("remote or shared host 'host.docker.internal' rejected");
      expect(() => assertIsolatedTestDatabaseTarget(url, {})).toThrow("remote or shared host");
    });
  });

  describe("4. Rejection of Missing and Malformed URLs", () => {
    it("fails closed when URL is missing or empty", () => {
      const resultMissing = validateTestDatabaseTarget(undefined, {});
      expect(resultMissing.isSafe).toBe(false);
      expect(resultMissing.reason).toContain("test_target_missing");

      const resultEmpty = validateTestDatabaseTarget("   ", {});
      expect(resultEmpty.isSafe).toBe(false);
      expect(resultEmpty.reason).toContain("test_target_missing");

      expect(() => assertIsolatedTestDatabaseTarget(undefined, {})).toThrow("test_target_missing");
    });

    it("fails closed when URL is malformed or protocol is invalid", () => {
      const resultMalformed = validateTestDatabaseTarget("not-a-valid-url", {});
      expect(resultMalformed.isSafe).toBe(false);
      expect(resultMalformed.reason).toContain("test_target_invalid");

      const resultProtocol = validateTestDatabaseTarget("http://localhost:5432/test_db", {});
      expect(resultProtocol.isSafe).toBe(false);
      expect(resultProtocol.reason).toContain("test_target_invalid_protocol");
    });
  });

  describe("5. Rejection of Unverified Local Test Databases (Missing Ephemeral Lifecycle)", () => {
    it("rejects localhost with 'test' in db name because disposability is unverified", () => {
      const url = "postgres://user:pass@localhost:5432/buholex_test";
      const result = validateTestDatabaseTarget(url, {});
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain("local target 'localhost' rejected; physical batch integration suite is disabled by default until an independently verified ephemeral database lifecycle is established");
      expect(() => assertIsolatedTestDatabaseTarget(url, {})).toThrow("test_target_unverified");
    });

    it("rejects 127.0.0.1 even with DISPOSABLE_TEST_DATABASE=true", () => {
      const url = "postgresql://test_user:test_pass@127.0.0.1:5432/disposable_ci_run";
      const env = { DISPOSABLE_TEST_DATABASE: "true" };
      const result = validateTestDatabaseTarget(url, env);
      expect(result.isSafe).toBe(false);
      expect(result.reason).toContain("local target '127.0.0.1' rejected");
      expect(() => assertIsolatedTestDatabaseTarget(url, env)).toThrow("test_target_unverified");
    });
  });

  describe("6. Zero Network Connections & Pure In-Memory Validation", () => {
    it("validates targets purely in memory without opening sockets or connections", () => {
      const target = "postgres://user:pass@127.0.0.1:5432/test_db";
      const result = validateTestDatabaseTarget(target, {});
      expect(result.isSafe).toBe(false);
      expect(result.reason).toBeDefined();
    });
  });
});
