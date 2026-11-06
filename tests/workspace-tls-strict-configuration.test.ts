import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { writeFileSync, unlinkSync, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { X509Certificate } from "crypto";
import {
  readHermesControlDatabaseConfig,
  readWorkspacePrivateDatabaseConfig,
  readWorkspaceCoordinatorDatabaseConfig,
  resolveDatabaseSslConfig,
} from "@/database/config";
import {
  createHermesControlDatabaseClient,
  createWorkspacePrivateDatabaseClient,
  createWorkspaceCoordinatorDatabaseClient,
  getHermesControlDatabase,
  getWorkspacePrivateDatabase,
  getWorkspaceCoordinatorDatabase,
  clearWorkspaceDatabaseClientCachesForTesting,
  buildWorkspaceClientCacheKey,
} from "@/database/client";
import {
  TEST_TRUSTED_CA_PEM,
  TEST_SERVER_CRT_PEM,
  TEST_UNTRUSTED_CA_PEM,
} from "./fixtures/test-tls-certs";
import postgres from "postgres";

vi.mock("server-only", () => ({}));

vi.mock("postgres", () => ({
  default: vi.fn(() => ({
    // Mock postgres client
  })),
}));

vi.mock("drizzle-orm/postgres-js", () => ({
  drizzle: vi.fn((sql) => ({
    sql,
    mockDrizzleInstance: true,
  })),
}));

const SAMPLE_INVALID_PEM = `NOT_A_VALID_PEM_BLOCK`;

describe("Workspace TLS Strict Configuration and Factories", () => {
  const originalEnv = process.env;
  let tempCaFilePath: string;
  let tempEmptyFilePath: string;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
    vi.clearAllMocks();
    clearWorkspaceDatabaseClientCachesForTesting();

    const tempDir = join(tmpdir(), `test-tls-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    tempCaFilePath = join(tempDir, "test-ca.crt");
    tempEmptyFilePath = join(tempDir, "empty.crt");
    writeFileSync(tempCaFilePath, TEST_TRUSTED_CA_PEM, "utf8");
    writeFileSync(tempEmptyFilePath, "   ", "utf8");
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
    clearWorkspaceDatabaseClientCachesForTesting();
    try {
      if (existsSync(tempCaFilePath)) unlinkSync(tempCaFilePath);
      if (existsSync(tempEmptyFilePath)) unlinkSync(tempEmptyFilePath);
    } catch {
      // Ignore cleanup error
    }
  });

  describe("resolveDatabaseSslConfig", () => {
    it("returns undefined when no SSL variables are set (backward compatible)", () => {
      const config = resolveDatabaseSslConfig({});
      expect(config).toBeUndefined();
    });

    it("parses valid inline PEM from DATABASE_WORKSPACE_SSL_CA", () => {
      const config = resolveDatabaseSslConfig({
        DATABASE_WORKSPACE_SSL_CA: TEST_TRUSTED_CA_PEM,
      });

      expect(config).toEqual({
        rejectUnauthorized: true,
        ca: TEST_TRUSTED_CA_PEM,
      });
    });

    it("parses valid CA from file path in DATABASE_WORKSPACE_SSL_CA", () => {
      const config = resolveDatabaseSslConfig({
        DATABASE_WORKSPACE_SSL_CA: tempCaFilePath,
      });

      expect(config).toEqual({
        rejectUnauthorized: true,
        ca: TEST_TRUSTED_CA_PEM,
      });
    });

    it("supports optional servername for SAN validation", () => {
      const config = resolveDatabaseSslConfig({
        DATABASE_WORKSPACE_SSL_CA: TEST_TRUSTED_CA_PEM,
        DATABASE_WORKSPACE_SSL_SERVERNAME: "localhost",
      });

      expect(config).toEqual({
        rejectUnauthorized: true,
        ca: TEST_TRUSTED_CA_PEM,
        servername: "localhost",
      });
    });

    it("prioritizes domain-specific CA over shared workspace CA", () => {
      const specificCa = `${TEST_TRUSTED_CA_PEM}\n# SPECIFIC`;
      const config = resolveDatabaseSslConfig(
        {
          DATABASE_WORKSPACE_PRIVATE_SSL_CA: specificCa,
          DATABASE_WORKSPACE_SSL_CA: TEST_TRUSTED_CA_PEM,
        },
        "DATABASE_WORKSPACE_PRIVATE"
      );

      expect(config).toEqual({
        rejectUnauthorized: true,
        ca: specificCa,
      });
    });

    it("fails closed when CA file does not exist", () => {
      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_CA: "C:\\nonexistent\\path\\to\\ca.crt",
        })
      ).toThrowError(/CA file not found at/);
    });

    it("fails closed when CA file is empty or does not contain valid PEM", () => {
      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_CA: tempEmptyFilePath,
        })
      ).toThrowError(/does not contain valid PEM certificate/);
    });

    it("fails closed when inline CA is not empty but lacks PEM header", () => {
      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_CA: SAMPLE_INVALID_PEM,
        })
      ).toThrowError(/CA file not found at/);
    });

    it("fails closed when unsupported SSL mode is specified", () => {
      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_MODE: "disable",
        })
      ).toThrowError(/unsupported ssl mode 'disable'/);

      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_MODE: "prefer",
        })
      ).toThrowError(/unsupported ssl mode 'prefer'/);

      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_MODE: "insecure",
        })
      ).toThrowError(/unsupported ssl mode 'insecure'/);
    });

    it("fails closed when verify-full is set without providing a CA", () => {
      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_MODE: "verify-full",
        })
      ).toThrowError(/verify-full mode requires CA certificate/);
    });

    it("fails closed when CA is present but empty", () => {
      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_CA: "",
        })
      ).toThrowError(/empty CA/);
    });

    it("fails closed when CA is present with whitespace only", () => {
      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_CA: "   ",
        })
      ).toThrowError(/empty CA/);
    });

    it("fails closed when domain-specific CA is empty despite valid shared CA", () => {
      expect(() =>
        resolveDatabaseSslConfig(
          {
            DATABASE_WORKSPACE_PRIVATE_SSL_CA: "",
            DATABASE_WORKSPACE_SSL_CA: TEST_TRUSTED_CA_PEM,
          },
          "DATABASE_WORKSPACE_PRIVATE"
        )
      ).toThrowError(/empty CA/);
    });

    it("fails closed when SSL mode is empty or whitespace-only", () => {
      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_MODE: "",
        })
      ).toThrowError(/empty ssl mode/);

      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_MODE: "   ",
        })
      ).toThrowError(/empty ssl mode/);
    });

    it("fails closed when servername is empty or whitespace-only", () => {
      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_CA: TEST_TRUSTED_CA_PEM,
          DATABASE_WORKSPACE_SSL_SERVERNAME: "",
        })
      ).toThrowError(/empty servername/);

      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_CA: TEST_TRUSTED_CA_PEM,
          DATABASE_WORKSPACE_SSL_SERVERNAME: "   ",
        })
      ).toThrowError(/empty servername/);
    });

    it("fails closed when servername is configured without a CA certificate", () => {
      expect(() =>
        resolveDatabaseSslConfig({
          DATABASE_WORKSPACE_SSL_SERVERNAME: "localhost",
        })
      ).toThrowError(/servername requires CA certificate/);
    });

    it("preserves 'require' mode when CA is absent and mode is explicitly set to require", () => {
      const config = resolveDatabaseSslConfig({
        DATABASE_WORKSPACE_SSL_MODE: "require",
      });
      expect(config).toBe("require");
    });
  });

  describe("Runtime Config Readers", () => {
    const validUrl = "postgresql://user:pass@127.0.0.1:54335/misharudev_workspace_dev";

    it("readWorkspacePrivateDatabaseConfig returns strict SSL when CA is configured", () => {
      const config = readWorkspacePrivateDatabaseConfig({
        DATABASE_WORKSPACE_PRIVATE_URL: validUrl,
        DATABASE_WORKSPACE_SSL_CA: tempCaFilePath,
      });

      expect(config.ssl).toEqual({
        rejectUnauthorized: true,
        ca: TEST_TRUSTED_CA_PEM,
      });
    });

    it("readWorkspaceCoordinatorDatabaseConfig returns strict SSL when CA is configured", () => {
      const config = readWorkspaceCoordinatorDatabaseConfig({
        DATABASE_WORKSPACE_COORDINATOR_URL: validUrl,
        DATABASE_WORKSPACE_COORDINATOR_SSL_CA: tempCaFilePath,
        DATABASE_WORKSPACE_COORDINATOR_SSL_SERVERNAME: "localhost",
      });

      expect(config.ssl).toEqual({
        rejectUnauthorized: true,
        ca: TEST_TRUSTED_CA_PEM,
        servername: "localhost",
      });
    });

    it("readHermesControlDatabaseConfig returns strict SSL when CA is configured", () => {
      const config = readHermesControlDatabaseConfig({
        DATABASE_HERMES_CONTROL_URL: validUrl,
        DATABASE_HERMES_CONTROL_SSL_CA: tempCaFilePath,
      });

      expect(config.ssl).toEqual({
        rejectUnauthorized: true,
        ca: TEST_TRUSTED_CA_PEM,
      });
    });

    it("readHermesControlDatabaseConfig preserves default behavior when no SSL vars set", () => {
      const config = readHermesControlDatabaseConfig({
        DATABASE_HERMES_CONTROL_URL: validUrl,
      });

      expect(config.ssl).toBeUndefined();
    });
  });

  describe("Database Client Factories and Memoization", () => {
    const validUrl = "postgresql://user:pass@127.0.0.1:54335/misharudev_workspace_dev";

    it("createWorkspacePrivateDatabaseClient passes strict TLS options to postgres driver", () => {
      const config = {
        url: validUrl,
        maxConnections: 1,
        idleTimeoutSeconds: 20,
        connectTimeoutSeconds: 5,
        prepare: false as const,
        ssl: {
          rejectUnauthorized: true as const,
          ca: TEST_TRUSTED_CA_PEM,
          servername: "localhost",
        },
      };

      createWorkspacePrivateDatabaseClient(config);

      expect(postgres).toHaveBeenCalledWith(
        validUrl,
        expect.objectContaining({
          ssl: {
            rejectUnauthorized: true,
            ca: TEST_TRUSTED_CA_PEM,
            servername: "localhost",
          },
        })
      );
    });

    it("createWorkspaceCoordinatorDatabaseClient passes strict TLS options to postgres driver", () => {
      const config = {
        url: validUrl,
        maxConnections: 1,
        idleTimeoutSeconds: 20,
        connectTimeoutSeconds: 5,
        prepare: false as const,
        ssl: {
          rejectUnauthorized: true as const,
          ca: TEST_TRUSTED_CA_PEM,
        },
      };

      createWorkspaceCoordinatorDatabaseClient(config);

      expect(postgres).toHaveBeenCalledWith(
        validUrl,
        expect.objectContaining({
          ssl: {
            rejectUnauthorized: true,
            ca: TEST_TRUSTED_CA_PEM,
          },
        })
      );
    });

    it("createHermesControlDatabaseClient passes strict TLS options to postgres driver", () => {
      const config = {
        url: validUrl,
        maxConnections: 1,
        idleTimeoutSeconds: 20,
        connectTimeoutSeconds: 5,
        prepare: false as const,
        ssl: {
          rejectUnauthorized: true as const,
          ca: TEST_TRUSTED_CA_PEM,
        },
      };

      createHermesControlDatabaseClient(config);

      expect(postgres).toHaveBeenCalledWith(
        validUrl,
        expect.objectContaining({
          ssl: {
            rejectUnauthorized: true,
            ca: TEST_TRUSTED_CA_PEM,
          },
        })
      );
    });

    it("memoization caches differentiate instances when SSL options differ on same URL", () => {
      process.env.DATABASE_WORKSPACE_PRIVATE_URL = validUrl;
      process.env.DATABASE_HERMES_CONTROL_URL = validUrl;
      process.env.DATABASE_WORKSPACE_COORDINATOR_URL = validUrl;

      // 1. First call with default (no CA)
      delete process.env.DATABASE_WORKSPACE_SSL_CA;
      const dbPrivate1 = getWorkspacePrivateDatabase();
      const dbHermes1 = getHermesControlDatabase();
      const dbCoord1 = getWorkspaceCoordinatorDatabase();

      // 2. Second call with custom CA on same URL
      process.env.DATABASE_WORKSPACE_SSL_CA = tempCaFilePath;
      const dbPrivate2 = getWorkspacePrivateDatabase();
      const dbHermes2 = getHermesControlDatabase();
      const dbCoord2 = getWorkspaceCoordinatorDatabase();

      expect(dbPrivate1).toBeDefined();
      expect(dbPrivate2).toBeDefined();
      expect(dbPrivate1).not.toBe(dbPrivate2);

      expect(dbHermes1).toBeDefined();
      expect(dbHermes2).toBeDefined();
      expect(dbHermes1).not.toBe(dbHermes2);

      expect(dbCoord1).toBeDefined();
      expect(dbCoord2).toBeDefined();
      expect(dbCoord1).not.toBe(dbCoord2);

      expect(postgres).toHaveBeenCalledTimes(6);
    });

    it("all three factories preserve default 'require' when config.ssl is undefined", () => {
      const baseConfig = {
        url: validUrl,
        maxConnections: 1,
        idleTimeoutSeconds: 20,
        connectTimeoutSeconds: 5,
        prepare: false as const,
      };

      createHermesControlDatabaseClient(baseConfig);
      createWorkspacePrivateDatabaseClient(baseConfig);
      createWorkspaceCoordinatorDatabaseClient(baseConfig);

      expect(postgres).toHaveBeenNthCalledWith(
        1,
        validUrl,
        expect.objectContaining({ ssl: "require" })
      );
      expect(postgres).toHaveBeenNthCalledWith(
        2,
        validUrl,
        expect.objectContaining({ ssl: "require" })
      );
      expect(postgres).toHaveBeenNthCalledWith(
        3,
        validUrl,
        expect.objectContaining({ ssl: "require" })
      );
    });
  });

  describe("Cache Key Hashing and Security", () => {
    const baseConfig = {
      url: "postgresql://workspace_dev_user:secret_password_123@127.0.0.1:54335/misharudev_workspace_dev",
      maxConnections: 1,
      idleTimeoutSeconds: 20,
      connectTimeoutSeconds: 5,
      prepare: false as const,
      ssl: {
        rejectUnauthorized: true as const,
        ca: TEST_TRUSTED_CA_PEM,
        servername: "localhost",
      },
    };

    it("formats cache key as pg:<host>:<port>/<dbname>#<sha256> without sensitive data", () => {
      const key = buildWorkspaceClientCacheKey(baseConfig);

      expect(key).toMatch(/^pg:127\.0\.0\.1:54335\/misharudev_workspace_dev#[a-f0-9]{64}$/);
      expect(key).not.toContain("secret_password_123");
      expect(key).not.toContain("workspace_dev_user");
      expect(key).not.toContain("BEGIN CERTIFICATE");
      expect(key).not.toContain(TEST_TRUSTED_CA_PEM);
    });

    it("produces deterministic keys for identical configurations", () => {
      const key1 = buildWorkspaceClientCacheKey(baseConfig);
      const key2 = buildWorkspaceClientCacheKey({ ...baseConfig });

      expect(key1).toBe(key2);
    });

    it("produces distinct cache keys when passwords differ without leaking passwords", () => {
      const key1 = buildWorkspaceClientCacheKey(baseConfig);
      const key2 = buildWorkspaceClientCacheKey({
        ...baseConfig,
        url: "postgresql://workspace_dev_user:different_pass_456@127.0.0.1:54335/misharudev_workspace_dev",
      });

      expect(key1).not.toBe(key2);
      expect(key2).not.toContain("different_pass_456");
    });

    it("produces distinct cache keys when CA certificates differ", () => {
      const key1 = buildWorkspaceClientCacheKey(baseConfig);
      const key2 = buildWorkspaceClientCacheKey({
        ...baseConfig,
        ssl: {
          rejectUnauthorized: true,
          ca: TEST_UNTRUSTED_CA_PEM,
          servername: "localhost",
        },
      });

      expect(key1).not.toBe(key2);
    });

    it("produces distinct cache keys when servernames differ", () => {
      const key1 = buildWorkspaceClientCacheKey(baseConfig);
      const key2 = buildWorkspaceClientCacheKey({
        ...baseConfig,
        ssl: {
          rejectUnauthorized: true,
          ca: TEST_TRUSTED_CA_PEM,
          servername: "alternate.host",
        },
      });

      expect(key1).not.toBe(key2);
    });

    it("produces distinct cache keys when pooling parameters differ", () => {
      const key1 = buildWorkspaceClientCacheKey(baseConfig);
      const key2 = buildWorkspaceClientCacheKey({
        ...baseConfig,
        maxConnections: 5,
      });

      expect(key1).not.toBe(key2);
    });
  });

  describe("Cryptographic X.509 Strict Validation and SAN Verification", () => {
    it("successfully verifies certificate chain when signed by trusted CA", () => {
      const serverCert = new X509Certificate(TEST_SERVER_CRT_PEM);
      const trustedCa = new X509Certificate(TEST_TRUSTED_CA_PEM);

      expect(serverCert.verify(trustedCa.publicKey)).toBe(true);
    });

    it("strictly rejects certificate verification when signed by untrusted/rogue CA", () => {
      const serverCert = new X509Certificate(TEST_SERVER_CRT_PEM);
      const untrustedCa = new X509Certificate(TEST_UNTRUSTED_CA_PEM);

      expect(serverCert.verify(untrustedCa.publicKey)).toBe(false);
    });

    it("matches SAN for authorized hostnames and IP 127.0.0.1", () => {
      const serverCert = new X509Certificate(TEST_SERVER_CRT_PEM);

      expect(serverCert.checkHost("localhost")).toBe("localhost");
      expect(serverCert.checkIP("127.0.0.1")).toBe("127.0.0.1");
    });

    it("strictly rejects non-matching IP or unauthorized hostnames", () => {
      const serverCert = new X509Certificate(TEST_SERVER_CRT_PEM);

      expect(serverCert.checkHost("unrelated.domain.buholex.internal")).toBeUndefined();
      expect(serverCert.checkIP("127.0.0.2")).toBeUndefined();
      expect(serverCert.checkIP("192.168.1.1")).toBeUndefined();
    });
  });
});
