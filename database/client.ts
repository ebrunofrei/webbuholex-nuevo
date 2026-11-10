import "server-only";
import { createHash } from "crypto";
import postgres from "postgres";
import { drizzle, PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";
import {
  DatabaseRuntimeConfig,
  readDatabaseRuntimeConfig,
  ComplaintsApiDatabaseRuntimeConfig,
  ComplaintsWorkerDatabaseRuntimeConfig,
  readComplaintsApiDatabaseConfig,
  readComplaintsWorkerDatabaseConfig,
  ComplaintsAdminDatabaseRuntimeConfig,
  readComplaintsAdminDatabaseConfig,
  ComplaintsAdminReadDatabaseRuntimeConfig,
  readComplaintsAdminReadDatabaseConfig,
  ComplaintsAdminDetailReadDatabaseRuntimeConfig,
  readComplaintsAdminDetailReadDatabaseConfig,
  AuthorizationDatabaseRuntimeConfig,
  readAuthorizationDatabaseConfig,
  JurisprudencePublicReadDatabaseRuntimeConfig,
  readJurisprudencePublicReadDatabaseConfig,
  JurisprudenceEvidenceDatabaseRuntimeConfig,
  readJurisprudenceEvidenceDatabaseConfig,
  JurisprudencePublicWriteDatabaseRuntimeConfig,
  readJurisprudencePublicWriteDatabaseConfig,
  JurisprudenceInternalDatabaseRuntimeConfig,
  readJurisprudenceInternalDatabaseConfig,
  JurisprudenceOutboxDatabaseRuntimeConfig,
  readJurisprudenceOutboxDatabaseConfig,
  JurisprudenceInternalWriteDatabaseRuntimeConfig,
  readJurisprudenceInternalWriteDatabaseConfig,
  JurisprudenceAuthorizationDatabaseRuntimeConfig,
  readJurisprudenceAuthorizationDatabaseConfig,
  JurisprudenceInterpretationReadDatabaseRuntimeConfig,
  readJurisprudenceInterpretationReadDatabaseConfig,
  HermesControlDatabaseRuntimeConfig,
  readHermesControlDatabaseConfig,
  HermesControlAdminDatabaseRuntimeConfig,
  readHermesControlAdminDatabaseConfig,
  WorkspacePrivateDatabaseRuntimeConfig,
  readWorkspacePrivateDatabaseConfig,
  WorkspaceCoordinatorDatabaseRuntimeConfig,
  readWorkspaceCoordinatorDatabaseConfig,
} from "./config";

export interface DatabaseClientBundle {
  readonly sql: postgres.Sql;
  readonly db: PostgresJsDatabase<typeof schema>;
}

export function createDatabaseClient(config: DatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
  });

  const db = drizzle(sql, { schema });

  return { sql, db };
}

type DatabaseGlobal = typeof globalThis & {
  __buholexDatabaseClient__?: DatabaseClientBundle;
  __buholexComplaintsApiClient__?: DatabaseClientBundle;
  __buholexComplaintsWorkerClient__?: DatabaseClientBundle;
  __buholexComplaintsAdminClient__?: DatabaseClientBundle;
  __buholexComplaintsAdminReadClient__?: DatabaseClientBundle;
  __buholexComplaintsAdminDetailReadClient__?: DatabaseClientBundle;
  __buholexAuthorizationClient__?: DatabaseClientBundle;
  __buholexJurisprudencePublicReadClient__?: DatabaseClientBundle;
  __buholexJurisprudenceEvidenceClient__?: DatabaseClientBundle | undefined;
  __buholexJurisprudenceEvidenceConfig__?: JurisprudenceEvidenceDatabaseRuntimeConfig | undefined;
  __buholexJurisprudencePublicWriteClient__?: DatabaseClientBundle;
  __buholexJurisprudenceInternalClient__?: DatabaseClientBundle;
  __buholexJurisprudenceOutboxClient__?: DatabaseClientBundle;
  __buholexJurisprudenceInternalWriteClient__?: DatabaseClientBundle;
  __buholexJurisprudenceAuthorizationClient__?: DatabaseClientBundle;
};

export function getDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readDatabaseRuntimeConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexDatabaseClient__) {
    g.__buholexDatabaseClient__ = createDatabaseClient(config);
  }
  return g.__buholexDatabaseClient__.db;
}

export function getDatabaseClientBundle(): DatabaseClientBundle {
  const config = readDatabaseRuntimeConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexDatabaseClient__) {
    g.__buholexDatabaseClient__ = createDatabaseClient(config);
  }
  return g.__buholexDatabaseClient__;
}

export function createComplaintsApiDatabaseClient(config: ComplaintsApiDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function createComplaintsWorkerDatabaseClient(config: ComplaintsWorkerDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getComplaintsApiDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readComplaintsApiDatabaseConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexComplaintsApiClient__) {
    g.__buholexComplaintsApiClient__ = createComplaintsApiDatabaseClient(config);
  }
  return g.__buholexComplaintsApiClient__.db;
}

export function getComplaintsWorkerDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readComplaintsWorkerDatabaseConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexComplaintsWorkerClient__) {
    g.__buholexComplaintsWorkerClient__ = createComplaintsWorkerDatabaseClient(config);
  }
  return g.__buholexComplaintsWorkerClient__.db;
}

export function createComplaintsAdminDatabaseClient(config: ComplaintsAdminDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getComplaintsAdminDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readComplaintsAdminDatabaseConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexComplaintsAdminClient__) {
    g.__buholexComplaintsAdminClient__ = createComplaintsAdminDatabaseClient(config);
  }
  return g.__buholexComplaintsAdminClient__.db;
}

export function createComplaintsAdminReadDatabaseClient(config: ComplaintsAdminReadDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getComplaintsAdminReadDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readComplaintsAdminReadDatabaseConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexComplaintsAdminReadClient__) {
    g.__buholexComplaintsAdminReadClient__ = createComplaintsAdminReadDatabaseClient(config);
  }
  return g.__buholexComplaintsAdminReadClient__.db;
}

export function createComplaintsAdminDetailReadDatabaseClient(config: Extract<ComplaintsAdminDetailReadDatabaseRuntimeConfig, { available: true }>): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getComplaintsAdminDetailReadDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readComplaintsAdminDetailReadDatabaseConfig();

  if (!config.available) {
    throw new Error("complaints_admin_detail_read_database_unavailable");
  }

  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexComplaintsAdminDetailReadClient__) {
    g.__buholexComplaintsAdminDetailReadClient__ = createComplaintsAdminDetailReadDatabaseClient(config);
  }
  return g.__buholexComplaintsAdminDetailReadClient__.db;
}

export function createAuthorizationDatabaseClient(config: AuthorizationDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getAuthorizationDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readAuthorizationDatabaseConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexAuthorizationClient__) {
    g.__buholexAuthorizationClient__ = createAuthorizationDatabaseClient(config);
  }
  return g.__buholexAuthorizationClient__.db;
}

export function createJurisprudencePublicReadDatabaseClient(config: JurisprudencePublicReadDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getJurisprudencePublicReadDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readJurisprudencePublicReadDatabaseConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexJurisprudencePublicReadClient__) {
    g.__buholexJurisprudencePublicReadClient__ = createJurisprudencePublicReadDatabaseClient(config);
  }
  return g.__buholexJurisprudencePublicReadClient__.db;
}

export function createJurisprudenceEvidenceDatabaseClient(
  config: JurisprudenceEvidenceDatabaseRuntimeConfig
): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export type JurisprudenceEvidenceDatabaseClientFactory = (
  config: JurisprudenceEvidenceDatabaseRuntimeConfig
) => DatabaseClientBundle;

let jurisprudenceEvidenceClientFactory: JurisprudenceEvidenceDatabaseClientFactory =
  createJurisprudenceEvidenceDatabaseClient;

export function setJurisprudenceEvidenceClientFactoryForTesting(
  factory?: JurisprudenceEvidenceDatabaseClientFactory
): void {
  jurisprudenceEvidenceClientFactory = factory ?? createJurisprudenceEvidenceDatabaseClient;
}

export function getJurisprudenceEvidenceDatabase(
  config?: JurisprudenceEvidenceDatabaseRuntimeConfig
): PostgresJsDatabase<typeof schema> {
  return getJurisprudenceEvidenceDatabaseClientBundle(config).db;
}

export function getJurisprudenceEvidenceDatabaseClientBundle(
  config?: JurisprudenceEvidenceDatabaseRuntimeConfig
): DatabaseClientBundle {
  const resolvedConfig = config ?? readJurisprudenceEvidenceDatabaseConfig();
  const g = globalThis as DatabaseGlobal;

  if (g.__buholexJurisprudenceEvidenceClient__) {
    if (config !== undefined && g.__buholexJurisprudenceEvidenceConfig__ !== undefined) {
      const active = g.__buholexJurisprudenceEvidenceConfig__;
      if (
        config.url !== active.url ||
        config.maxConnections !== active.maxConnections ||
        config.idleTimeoutSeconds !== active.idleTimeoutSeconds ||
        config.connectTimeoutSeconds !== active.connectTimeoutSeconds ||
        config.prepare !== active.prepare
      ) {
        throw new Error("jurisprudence_evidence_client_configuration_conflict");
      }
    }
    return g.__buholexJurisprudenceEvidenceClient__;
  }

  g.__buholexJurisprudenceEvidenceConfig__ = resolvedConfig;
  g.__buholexJurisprudenceEvidenceClient__ = jurisprudenceEvidenceClientFactory(resolvedConfig);
  return g.__buholexJurisprudenceEvidenceClient__;
}

export async function closeJurisprudenceEvidenceClientForTesting(): Promise<void> {
  const g = globalThis as DatabaseGlobal;
  const bundle = g.__buholexJurisprudenceEvidenceClient__;
  delete g.__buholexJurisprudenceEvidenceClient__;
  delete g.__buholexJurisprudenceEvidenceConfig__;

  if (bundle && typeof bundle.sql.end === "function") {
    await bundle.sql.end({ timeout: 1 });
  }
}

export function createJurisprudencePublicWriteDatabaseClient(config: JurisprudencePublicWriteDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getJurisprudencePublicWriteDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readJurisprudencePublicWriteDatabaseConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexJurisprudencePublicWriteClient__) {
    g.__buholexJurisprudencePublicWriteClient__ = createJurisprudencePublicWriteDatabaseClient(config);
  }
  return g.__buholexJurisprudencePublicWriteClient__.db;
}

export function createJurisprudenceInternalDatabaseClient(config: JurisprudenceInternalDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getJurisprudenceInternalDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readJurisprudenceInternalDatabaseConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexJurisprudenceInternalClient__) {
    g.__buholexJurisprudenceInternalClient__ = createJurisprudenceInternalDatabaseClient(config);
  }
  return g.__buholexJurisprudenceInternalClient__.db;
}

export function createJurisprudenceOutboxDatabaseClient(config: JurisprudenceOutboxDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getJurisprudenceOutboxDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readJurisprudenceOutboxDatabaseConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexJurisprudenceOutboxClient__) {
    g.__buholexJurisprudenceOutboxClient__ = createJurisprudenceOutboxDatabaseClient(config);
  }
  return g.__buholexJurisprudenceOutboxClient__.db;
}

export function createJurisprudenceInternalWriteDatabaseClient(config: JurisprudenceInternalWriteDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getJurisprudenceInternalWriteDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readJurisprudenceInternalWriteDatabaseConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexJurisprudenceInternalWriteClient__) {
    g.__buholexJurisprudenceInternalWriteClient__ = createJurisprudenceInternalWriteDatabaseClient(config);
  }
  return g.__buholexJurisprudenceInternalWriteClient__.db;
}

export function createJurisprudenceAuthorizationDatabaseClient(config: JurisprudenceAuthorizationDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getJurisprudenceAuthorizationDatabase(): PostgresJsDatabase<typeof schema> {
  const config = readJurisprudenceAuthorizationDatabaseConfig();
  const g = globalThis as DatabaseGlobal;
  if (!g.__buholexJurisprudenceAuthorizationClient__) {
    g.__buholexJurisprudenceAuthorizationClient__ = createJurisprudenceAuthorizationDatabaseClient(config);
  }
  return g.__buholexJurisprudenceAuthorizationClient__.db;
}

const interpretationReadClientCache = new Map<string, DatabaseClientBundle>();

export function createJurisprudenceInterpretationReadDatabaseClient(config: JurisprudenceInterpretationReadDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getJurisprudenceInterpretationReadDatabase(
  config?: JurisprudenceInterpretationReadDatabaseRuntimeConfig
): PostgresJsDatabase<typeof schema> {
  const resolvedConfig = config ?? readJurisprudenceInterpretationReadDatabaseConfig();
  const cached = interpretationReadClientCache.get(resolvedConfig.url);
  if (cached) {
    return cached.db;
  }
  const created = createJurisprudenceInterpretationReadDatabaseClient(resolvedConfig);
  interpretationReadClientCache.set(resolvedConfig.url, created);
  return created.db;
}

export function buildWorkspaceClientCacheKey(config: DatabaseRuntimeConfig): string {
  let sanitizedHost = "unknown";
  let sanitizedDb = "unknown";

  try {
    const parsed = new URL(config.url);
    sanitizedHost = `${parsed.hostname}:${parsed.port || "5432"}`;
    sanitizedDb = parsed.pathname.replace(/^\//, "");
  } catch {
    sanitizedHost = "invalid-url";
  }

  let sslFingerprint: Record<string, unknown>;
  if (config.ssl && typeof config.ssl === "object") {
    const caDigest = createHash("sha256").update(config.ssl.ca).digest("hex");
    sslFingerprint = {
      type: "strict",
      rejectUnauthorized: config.ssl.rejectUnauthorized,
      caDigest,
      servername: config.ssl.servername ?? "",
    };
  } else {
    sslFingerprint = {
      type: "mode",
      mode: config.ssl ?? "require",
    };
  }

  const fingerprintPayload = JSON.stringify({
    url: config.url,
    max: config.maxConnections,
    idle: config.idleTimeoutSeconds,
    connect: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: sslFingerprint,
  });

  const hash = createHash("sha256").update(fingerprintPayload).digest("hex");

  return `pg:${sanitizedHost}/${sanitizedDb}#${hash}`;
}

export function clearWorkspaceDatabaseClientCachesForTesting(): void {
  hermesControlClientCache.clear();
  hermesControlAdminClientCache.clear();
  workspacePrivateClientCache.clear();
  workspaceCoordinatorClientCache.clear();
}

const hermesControlClientCache = new Map<string, DatabaseClientBundle>();

export function createHermesControlDatabaseClient(config: HermesControlDatabaseRuntimeConfig): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: config.ssl ?? "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getHermesControlDatabase(
  config?: HermesControlDatabaseRuntimeConfig
): PostgresJsDatabase<typeof schema> {
  const resolvedConfig = config ?? readHermesControlDatabaseConfig();
  const cacheKey = buildWorkspaceClientCacheKey(resolvedConfig);
  const cached = hermesControlClientCache.get(cacheKey);
  if (cached) {
    return cached.db;
  }
  const created = createHermesControlDatabaseClient(resolvedConfig);
  hermesControlClientCache.set(cacheKey, created);
  return created.db;
}

const hermesControlAdminClientCache = new Map<string, DatabaseClientBundle>();

export function createHermesControlAdminDatabaseClient(
  config: HermesControlAdminDatabaseRuntimeConfig
): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: config.ssl ?? "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getHermesControlAdminDatabase(
  config?: HermesControlAdminDatabaseRuntimeConfig
): PostgresJsDatabase<typeof schema> {
  const resolvedConfig = config ?? readHermesControlAdminDatabaseConfig();
  const cacheKey = buildWorkspaceClientCacheKey(resolvedConfig);
  const cached = hermesControlAdminClientCache.get(cacheKey);
  if (cached) {
    return cached.db;
  }
  const created = createHermesControlAdminDatabaseClient(resolvedConfig);
  hermesControlAdminClientCache.set(cacheKey, created);
  return created.db;
}

const workspacePrivateClientCache = new Map<string, DatabaseClientBundle>();

export function createWorkspacePrivateDatabaseClient(
  config: WorkspacePrivateDatabaseRuntimeConfig
): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: config.ssl ?? "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getWorkspacePrivateDatabase(
  config?: WorkspacePrivateDatabaseRuntimeConfig
): PostgresJsDatabase<typeof schema> {
  const resolvedConfig = config ?? readWorkspacePrivateDatabaseConfig();
  const cacheKey = buildWorkspaceClientCacheKey(resolvedConfig);
  const cached = workspacePrivateClientCache.get(cacheKey);
  if (cached) {
    return cached.db;
  }
  const created = createWorkspacePrivateDatabaseClient(resolvedConfig);
  workspacePrivateClientCache.set(cacheKey, created);
  return created.db;
}

const workspaceCoordinatorClientCache = new Map<string, DatabaseClientBundle>();

export function createWorkspaceCoordinatorDatabaseClient(
  config: WorkspaceCoordinatorDatabaseRuntimeConfig
): DatabaseClientBundle {
  const sql = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: config.ssl ?? "require",
  });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

export function getWorkspaceCoordinatorDatabase(
  config?: WorkspaceCoordinatorDatabaseRuntimeConfig
): PostgresJsDatabase<typeof schema> {
  const resolvedConfig = config ?? readWorkspaceCoordinatorDatabaseConfig();
  const cacheKey = buildWorkspaceClientCacheKey(resolvedConfig);
  const cached = workspaceCoordinatorClientCache.get(cacheKey);
  if (cached) {
    return cached.db;
  }
  const created = createWorkspaceCoordinatorDatabaseClient(resolvedConfig);
  workspaceCoordinatorClientCache.set(cacheKey, created);
  return created.db;
}
