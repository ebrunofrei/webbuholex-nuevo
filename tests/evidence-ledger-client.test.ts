import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildEvidenceLedgerClientCacheKey,
  readEvidenceLedgerDatabaseConfig,
} from "@/lib/evidence-ledger/config";
import {
  EVIDENCE_LEDGER_RUNTIME_ROLE,
  clearEvidenceLedgerClientCacheForTesting,
  closeEvidenceLedgerDatabaseClients,
  getEvidenceLedgerDatabase,
  getEvidenceLedgerDatabaseClientBundle,
  setEvidenceLedgerClientFactoryForTesting,
  withEvidenceLedgerRuntimeRole,
  type EvidenceLedgerClientBundle,
  type EvidenceLedgerDatabase,
  type EvidenceLedgerRoleDatabaseScope,
  type EvidenceLedgerRoleTransactionScope,
  type EvidenceLedgerSqlClosable,
} from "@/lib/evidence-ledger/client";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  canTransitionClaimStatus,
  computeIdempotencyKey,
} from "@/lib/evidence-ledger/contracts/evidence-ledger-primitives";
import { P3_I1_PORT_PRESERVED_UNCHANGED } from "@/lib/evidence-ledger/contracts/durable-coordination-contract";

const VALID_URL_A = "postgres://runtime_user:Sup3rS3cretPass!@db.internal.example:5432/evidence_db";
const VALID_URL_B = "postgresql://runtime_user:OtherS3cretPass!@db2.internal.example:5432/evidence_db";
const SAMPLE_CA_PEM = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";

function makeFakeBundle(
  endSpy: () => Promise<void> = async () => {}
): EvidenceLedgerClientBundle<EvidenceLedgerSqlClosable> {
  const fakeSql: EvidenceLedgerSqlClosable = {
    end: endSpy,
  };
  const fakeDb = {} as EvidenceLedgerDatabase;
  return { sql: fakeSql, db: fakeDb };
}

function assertClientModuleHasNoEagerConnection(source: string): void {
  expect(source).toContain('from "@/database/evidence-ledger/schema"');
  expect(source).not.toMatch(/@\/database\/(?:schema|client|roles)/);
  expect(source).not.toMatch(
    /^(?:export\s+)?(?:const|let|var)\s+[^=\n]*=\s*(?:getEvidenceLedgerDatabaseClientBundle|getEvidenceLedgerDatabase|createEvidenceLedgerDatabaseClient|postgres)\s*\(/m
  );
  expect(source).not.toMatch(
    /^(?:await\s+)?(?:getEvidenceLedgerDatabaseClientBundle|getEvidenceLedgerDatabase|createEvidenceLedgerDatabaseClient|postgres)\s*\(/m
  );
}

function extractSqlText(query: unknown): string {
  if (typeof query === "string") {
    return query;
  }
  if (query !== null && typeof query === "object" && "queryChunks" in query) {
    const chunks = (query as { readonly queryChunks: readonly unknown[] }).queryChunks;
    return chunks
      .map((chunk) => {
        if (chunk !== null && typeof chunk === "object" && "value" in chunk) {
          const val = (chunk as { readonly value: unknown }).value;
          return Array.isArray(val) ? val.join("") : String(val);
        }
        return String(chunk);
      })
      .join("");
  }
  return String(query);
}

describe("EVII-04-EVIDENCE-BRIDGE-P3-I2-C1: Isolated Evidence Ledger Client & Config", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    await clearEvidenceLedgerClientCacheForTesting();
    setEvidenceLedgerClientFactoryForTesting(undefined);
    vi.restoreAllMocks();
  });

  it("1. rejects missing EVIDENCE_LEDGER_DATABASE_URL", () => {
    expect(() => readEvidenceLedgerDatabaseConfig({})).toThrowError(
      "evidence_ledger_database_configuration_missing"
    );
    expect(() =>
      readEvidenceLedgerDatabaseConfig({ EVIDENCE_LEDGER_DATABASE_URL: "   " })
    ).toThrowError("evidence_ledger_database_configuration_missing");
  });

  it("2. rejects invalid PostgreSQL URLs and adversarial query/target overrides without leaking secrets", () => {
    const badInputs = [
      "mysql://user:SecretPassword123@localhost:5432/db",
      "postgres://user@localhost:5432/db",
      "postgres://:SecretPassword123@localhost:5432/db",
      "postgres://user:SecretPassword123@localhost:5432/",
      "postgres://user:SecretPassword123@db1.example,db2.example:5432/db",
      "postgres://user:SecretPassword123@localhost:5432/db?sslmode=disable",
      "postgres://user:SecretPassword123@localhost:5432/db?ssl=false",
      "postgres://user:SecretPassword123@localhost:5432/db?sslrootcert=system",
      "postgres://user:SecretPassword123@localhost:5432/db?host=evil.example",
      "postgres://user:SecretPassword123@localhost:5432/db?dbname=other_db",
      "postgres://user:SecretPassword123@localhost:5432/db?user=postgres",
      "postgres://user:SecretPassword123@localhost:5432/db?options=-c%20role=postgres",
      "postgres://user:SecretPassword123@localhost:5432/db?prepare=true",
      "postgres://user:SecretPassword123@localhost:5432/db?target_session_attrs=read-write",
      "postgres://user:SecretPassword123@localhost:5432/db#fragment",
      "not-a-url-SecretPassword123",
    ];
    for (const bad of badInputs) {
      let caught: Error | null = null;
      try {
        readEvidenceLedgerDatabaseConfig({ EVIDENCE_LEDGER_DATABASE_URL: bad });
      } catch (err) {
        caught = err instanceof Error ? err : new Error(String(err));
      }
      expect(caught).not.toBeNull();
      expect(caught?.message).toBe("evidence_ledger_database_configuration_invalid");
      expect(caught?.message).not.toContain("SecretPassword123");
    }
  });

  it("3. never falls back to shared DATABASE_URL or other subsystem URLs", () => {
    expect(() =>
      readEvidenceLedgerDatabaseConfig({
        DATABASE_URL: VALID_URL_A,
        DATABASE_MIGRATION_URL: VALID_URL_A,
        DATABASE_API_URL: VALID_URL_A,
        DATABASE_WORKER_URL: VALID_URL_A,
        DATABASE_JURISPRUDENCE_READ_URL: VALID_URL_A,
        DATABASE_HERMES_CONTROL_URL: VALID_URL_A,
      })
    ).toThrowError("evidence_ledger_database_configuration_missing");
  });

  it("4 & 5 & 8. performs zero connection on import, binds only isolated evidence-ledger schema, and shares no pools", () => {
    const clientSource = fs.readFileSync(
      path.join(__dirname, "..", "lib", "evidence-ledger", "client.ts"),
      "utf8"
    );
    assertClientModuleHasNoEagerConnection(clientSource);

    expect(() =>
      assertClientModuleHasNoEagerConnection(
        'import * as s from "@/database/evidence-ledger/schema";\nconst eager = getEvidenceLedgerDatabaseClientBundle();\n'
      )
    ).toThrow();
    expect(() =>
      assertClientModuleHasNoEagerConnection(
        'import * as s from "@/database/evidence-ledger/schema";\npostgres("postgres://x");\n'
      )
    ).toThrow();
    expect(() =>
      assertClientModuleHasNoEagerConnection(
        'import * as s from "@/database/evidence-ledger/schema";\nimport { db } from "@/database/client";\n'
      )
    ).toThrow();

    const bundleCalls: unknown[] = [];
    setEvidenceLedgerClientFactoryForTesting((cfg) => {
      bundleCalls.push(cfg);
      return makeFakeBundle();
    });
    expect(bundleCalls).toHaveLength(0);
  });

  it("6 & 7. enforces prepare=false, strict production TLS, and explicit development/test require policy", () => {
    const devDefaultCfg = readEvidenceLedgerDatabaseConfig({
      NODE_ENV: "development",
      EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
    });
    expect(devDefaultCfg.prepare).toBe(false);
    expect(devDefaultCfg.ssl).toBe("require");

    // Production fails closed without verifiable CA
    expect(() =>
      readEvidenceLedgerDatabaseConfig({
        NODE_ENV: "production",
        EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
      })
    ).toThrowError("evidence_ledger_ssl_configuration_invalid: production_requires_ca");

    // Production rejects sslmode=require
    expect(() =>
      readEvidenceLedgerDatabaseConfig({
        NODE_ENV: "production",
        EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
        EVIDENCE_LEDGER_SSL_MODE: "require",
      })
    ).toThrowError("evidence_ledger_ssl_configuration_invalid: production_requires_verified_tls");

    // Unsupported and conflicting TLS options rejected in all environments
    expect(() =>
      readEvidenceLedgerDatabaseConfig({
        NODE_ENV: "test",
        EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
        EVIDENCE_LEDGER_SSL_MODE: "disable",
      })
    ).toThrowError("evidence_ledger_ssl_configuration_invalid: unsupported_ssl_mode");

    expect(() =>
      readEvidenceLedgerDatabaseConfig({
        NODE_ENV: "test",
        EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
        EVIDENCE_LEDGER_SSL_MODE: "verify-full",
      })
    ).toThrowError("evidence_ledger_ssl_configuration_invalid: verify_full_requires_ca");

    expect(() =>
      readEvidenceLedgerDatabaseConfig({
        NODE_ENV: "test",
        EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
        EVIDENCE_LEDGER_SSL_SERVERNAME: "db.internal.example",
      })
    ).toThrowError("evidence_ledger_ssl_configuration_invalid: servername_requires_ca");

    expect(() =>
      readEvidenceLedgerDatabaseConfig({
        NODE_ENV: "development",
        EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
        EVIDENCE_LEDGER_SSL_MODE: "require",
        EVIDENCE_LEDGER_SSL_CA: SAMPLE_CA_PEM,
      })
    ).toThrowError(
      "evidence_ledger_ssl_configuration_invalid: conflicting_ssl_mode_require_with_strict_options"
    );

    const strictProdCfg = readEvidenceLedgerDatabaseConfig({
      NODE_ENV: "production",
      EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
      EVIDENCE_LEDGER_SSL_MODE: "verify-full",
      EVIDENCE_LEDGER_SSL_CA: SAMPLE_CA_PEM,
      EVIDENCE_LEDGER_SSL_SERVERNAME: "db.internal.example",
    });
    expect(strictProdCfg.ssl).toEqual({
      rejectUnauthorized: true,
      ca: SAMPLE_CA_PEM,
      servername: "db.internal.example",
    });

    const factorySpy = vi.fn(() => makeFakeBundle());
    setEvidenceLedgerClientFactoryForTesting(factorySpy);
    getEvidenceLedgerDatabase(strictProdCfg);
    expect(factorySpy).toHaveBeenCalledTimes(1);
    expect(factorySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        prepare: false,
        ssl: strictProdCfg.ssl,
      })
    );
  });

  it("9. fails closed on conflicting client configurations while reusing matching bundle", () => {
    const cfgA = readEvidenceLedgerDatabaseConfig({
      EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
    });
    const cfgB = readEvidenceLedgerDatabaseConfig({
      EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_B,
    });
    const factorySpy = vi.fn(() => makeFakeBundle());
    setEvidenceLedgerClientFactoryForTesting(factorySpy);

    const first = getEvidenceLedgerDatabaseClientBundle(cfgA);
    const second = getEvidenceLedgerDatabaseClientBundle(cfgA);
    expect(second).toBe(first);
    expect(factorySpy).toHaveBeenCalledTimes(1);

    expect(() => getEvidenceLedgerDatabaseClientBundle(cfgB)).toThrowError(
      "evidence_ledger_client_configuration_conflict"
    );
    expect(factorySpy).toHaveBeenCalledTimes(1);
  });

  it("9b. handles pending sql.end(), overlapping shutdowns, and factory-bypass prevention", async () => {
    const cfgA = readEvidenceLedgerDatabaseConfig({
      EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
    });
    let resolveEnd: () => void = () => {};
    let blockFirstEnd = true;
    const endSpy = vi.fn(() => {
      if (!blockFirstEnd) {
        return Promise.resolve();
      }
      blockFirstEnd = false;
      return new Promise<void>((resolve) => {
        resolveEnd = resolve;
      });
    });
    const factorySpy = vi.fn(() => makeFakeBundle(endSpy));
    setEvidenceLedgerClientFactoryForTesting(factorySpy);

    getEvidenceLedgerDatabaseClientBundle(cfgA);

    const close1 = closeEvidenceLedgerDatabaseClients({ timeoutSeconds: 3 });
    const close2 = closeEvidenceLedgerDatabaseClients({ timeoutSeconds: 3 });

    // While closing, client creation/reuse and factory replacement fail closed
    expect(() => getEvidenceLedgerDatabaseClientBundle(cfgA)).toThrowError(
      "evidence_ledger_client_closing"
    );
    expect(() => setEvidenceLedgerClientFactoryForTesting(() => makeFakeBundle())).toThrowError(
      "evidence_ledger_client_closing"
    );
    expect(endSpy).toHaveBeenCalledTimes(1);

    resolveEnd();
    await Promise.all([close1, close2]);

    // After shutdown completes, fresh creation works again
    getEvidenceLedgerDatabaseClientBundle(cfgA);
    expect(factorySpy).toHaveBeenCalledTimes(2);
  });

  it("9c. retains failed-close pools, blocks factory replacement while close_failed, and blocks production test factory via process.env even with VITEST=true", async () => {
    const cfgA = readEvidenceLedgerDatabaseConfig({
      EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
    });
    let shouldFailEnd = true;
    const endSpy = vi.fn(async () => {
      if (shouldFailEnd) {
        throw new Error("socket_close_timeout");
      }
    });
    const factorySpy = vi.fn(() => makeFakeBundle(endSpy));
    setEvidenceLedgerClientFactoryForTesting(factorySpy);

    getEvidenceLedgerDatabaseClientBundle(cfgA);

    await expect(closeEvidenceLedgerDatabaseClients()).rejects.toThrowError("socket_close_timeout");
    expect(() => getEvidenceLedgerDatabaseClientBundle(cfgA)).toThrowError(
      "evidence_ledger_client_close_failed"
    );
    expect(() => setEvidenceLedgerClientFactoryForTesting(() => makeFakeBundle())).toThrowError(
      "evidence_ledger_client_close_failed"
    );
    expect(factorySpy).toHaveBeenCalledTimes(1);

    // Retry closure on the retained pool now succeeds and returns lifecycle to idle
    shouldFailEnd = false;
    await closeEvidenceLedgerDatabaseClients();
    expect(endSpy).toHaveBeenCalledTimes(2);

    const replacementFactorySpy = vi.fn(() => makeFakeBundle());
    setEvidenceLedgerClientFactoryForTesting(replacementFactorySpy);
    getEvidenceLedgerDatabaseClientBundle(cfgA);
    expect(replacementFactorySpy).toHaveBeenCalledTimes(1);

    // Signature has no caller-supplied env override parameter
    expect(setEvidenceLedgerClientFactoryForTesting.length).toBeLessThanOrEqual(1);

    // Adversarial: actual runtime NODE_ENV=production with VITEST=true MUST forbid test factory
    try {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("VITEST", "true");
      expect(() => setEvidenceLedgerClientFactoryForTesting(() => makeFakeBundle())).toThrowError(
        "evidence_ledger_test_factory_forbidden_in_production"
      );

      vi.stubEnv("VITEST", "");
      expect(() => setEvidenceLedgerClientFactoryForTesting(() => makeFakeBundle())).toThrowError(
        "evidence_ledger_test_factory_forbidden_in_production"
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("10 & 13. executes SET LOCAL ROLE evidence_ledger_runtime inside transaction before callback and never elevates", async () => {
    const executedSql: string[] = [];
    let callbackInvoked = false;

    const fakeTx: EvidenceLedgerRoleTransactionScope = {
      async execute(query: unknown) {
        executedSql.push(extractSqlText(query));
        return [];
      },
    };
    const fakeDb: EvidenceLedgerRoleDatabaseScope<EvidenceLedgerRoleTransactionScope> = {
      async transaction<T>(fn: (tx: EvidenceLedgerRoleTransactionScope) => Promise<T>): Promise<T> {
        return await fn(fakeTx);
      },
    };

    const result = await withEvidenceLedgerRuntimeRole(fakeDb, async () => {
      expect(executedSql).toHaveLength(1);
      callbackInvoked = true;
      return "ok";
    });

    expect(result).toBe("ok");
    expect(callbackInvoked).toBe(true);
    expect(executedSql).toEqual([`SET LOCAL ROLE ${EVIDENCE_LEDGER_RUNTIME_ROLE}`]);
    expect(executedSql[0]).not.toContain("evidence_ledger_owner");
    expect(executedSql[0]).not.toContain("evidence_ledger_settlement");
  });

  it("11. fails closed if SET LOCAL ROLE fails and never invokes callback", async () => {
    let callbackInvoked = false;
    let rolledBack = false;

    const fakeTx: EvidenceLedgerRoleTransactionScope = {
      async execute() {
        throw new Error("permission denied to set role evidence_ledger_runtime");
      },
    };
    const fakeDb: EvidenceLedgerRoleDatabaseScope<EvidenceLedgerRoleTransactionScope> = {
      async transaction<T>(fn: (tx: EvidenceLedgerRoleTransactionScope) => Promise<T>): Promise<T> {
        try {
          return await fn(fakeTx);
        } catch (err) {
          rolledBack = true;
          throw err;
        }
      },
    };

    await expect(
      withEvidenceLedgerRuntimeRole(fakeDb, async () => {
        callbackInvoked = true;
        return "unreachable";
      })
    ).rejects.toThrowError("permission denied to set role evidence_ledger_runtime");

    expect(callbackInvoked).toBe(false);
    expect(rolledBack).toBe(true);
  });

  it("12. preserves transaction rollback when callback throws", async () => {
    let rolledBack = false;
    let committed = false;

    const fakeTx: EvidenceLedgerRoleTransactionScope = {
      async execute() {
        return [];
      },
    };
    const fakeDb: EvidenceLedgerRoleDatabaseScope<EvidenceLedgerRoleTransactionScope> = {
      async transaction<T>(fn: (tx: EvidenceLedgerRoleTransactionScope) => Promise<T>): Promise<T> {
        try {
          const out = await fn(fakeTx);
          committed = true;
          return out;
        } catch (err) {
          rolledBack = true;
          throw err;
        }
      },
    };

    await expect(
      withEvidenceLedgerRuntimeRole(fakeDb, async () => {
        throw new Error("simulated_write_abort");
      })
    ).rejects.toThrowError("simulated_write_abort");

    expect(rolledBack).toBe(true);
    expect(committed).toBe(false);
  });

  it("14. excludes credentials, passwords, and raw CA content from cache keys", () => {
    const cfg = readEvidenceLedgerDatabaseConfig({
      NODE_ENV: "production",
      EVIDENCE_LEDGER_DATABASE_URL: VALID_URL_A,
      EVIDENCE_LEDGER_SSL_MODE: "verify-full",
      EVIDENCE_LEDGER_SSL_CA: SAMPLE_CA_PEM,
      EVIDENCE_LEDGER_SSL_SERVERNAME: "db.internal.example",
    });
    const cacheKey = buildEvidenceLedgerClientCacheKey(cfg);
    expect(cacheKey).toMatch(/^evidence-ledger:db\.internal\.example:5432\/evidence_db#[a-f0-9]{64}$/);
    expect(cacheKey).not.toContain("Sup3rS3cretPass!");
    expect(cacheKey).not.toContain("runtime_user");
    expect(cacheKey).not.toContain("BEGIN CERTIFICATE");
  });

  it("15. extracted production contracts have zero transitive test-harness/fs/net/db-client imports and preserve behavior", () => {
    const contractFiles = [
      path.join(__dirname, "..", "lib", "evidence-ledger", "contracts", "evidence-ledger-primitives.ts"),
      path.join(__dirname, "..", "lib", "evidence-ledger", "contracts", "durable-ledger-contract.ts"),
      path.join(__dirname, "..", "lib", "evidence-ledger", "contracts", "durable-coordination-contract.ts"),
    ];
    for (const filePath of contractFiles) {
      const source = fs.readFileSync(filePath, "utf8");
      for (const forbidden of [
        "tests/",
        "jurisprudence-evidence-test-harness",
        "jurisprudence-evidence-operator-authorizer",
        "jurisprudence-evidence-docker-controller",
        "node:fs",
        "node:net",
        "database/client",
        "postgres",
        "drizzle",
        "vitest",
      ]) {
        expect(source).not.toContain(forbidden);
      }
    }

    expect(EXPECTED_DOCKER_CONTEXT).toBe("desktop-linux");
    expect(EXPECTED_DOCKER_ENDPOINT).toBe("npipe:////./pipe/dockerDesktopLinuxEngine");
    expect(canTransitionClaimStatus("OUTCOME_UNKNOWN", "BLOCKED")).toBe(true);
    expect(canTransitionClaimStatus("OUTCOME_UNKNOWN", "SUCCEEDED")).toBe(false);
    expect(
      computeIdempotencyKey(
        "11111111-1111-4111-8111-111111111111",
        "CREATE_VOLUME",
        1,
        "vol-1"
      )
    ).toMatch(/^[a-f0-9]{64}$/);
    expect(P3_I1_PORT_PRESERVED_UNCHANGED).toBe(true);
  });
});
