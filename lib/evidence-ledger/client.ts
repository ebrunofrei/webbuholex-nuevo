import { sql, type ExtractTablesWithRelations } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PgTransaction } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as evidenceLedgerSchema from "@/database/evidence-ledger/schema";
import {
  buildEvidenceLedgerClientCacheKey,
  readEvidenceLedgerDatabaseConfig,
  type EvidenceLedgerDatabaseRuntimeConfig,
} from "./config";

export const EVIDENCE_LEDGER_RUNTIME_ROLE = "evidence_ledger_runtime" as const;

export type EvidenceLedgerDatabase = PostgresJsDatabase<typeof evidenceLedgerSchema>;

export type EvidenceLedgerTransaction = PgTransaction<
  PostgresJsQueryResultHKT,
  typeof evidenceLedgerSchema,
  ExtractTablesWithRelations<typeof evidenceLedgerSchema>
>;

export interface EvidenceLedgerSqlClosable {
  end(options?: { readonly timeout?: number }): Promise<void>;
}

export interface EvidenceLedgerClientBundle<
  TSql extends EvidenceLedgerSqlClosable = postgres.Sql,
> {
  readonly sql: TSql;
  readonly db: EvidenceLedgerDatabase;
}

export type EvidenceLedgerClientFactory = (
  config: EvidenceLedgerDatabaseRuntimeConfig
) => EvidenceLedgerClientBundle<EvidenceLedgerSqlClosable>;

export interface EvidenceLedgerRoleTransactionScope {
  execute(query: unknown): Promise<unknown>;
}

export interface EvidenceLedgerRoleDatabaseScope<
  TTx extends EvidenceLedgerRoleTransactionScope = EvidenceLedgerTransaction,
> {
  transaction<T>(transaction: (tx: TTx) => Promise<T>): Promise<T>;
}

type EvidenceLedgerClientLifecycleState =
  | { readonly kind: "idle" }
  | { readonly kind: "active"; readonly configKey: string }
  | { readonly kind: "closing"; readonly promise: Promise<void> }
  | { readonly kind: "close_failed"; readonly configKey: string | null };

export function createEvidenceLedgerDatabaseClient(
  config: EvidenceLedgerDatabaseRuntimeConfig
): EvidenceLedgerClientBundle {
  const client = postgres(config.url, {
    max: config.maxConnections,
    idle_timeout: config.idleTimeoutSeconds,
    connect_timeout: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: config.ssl,
  });
  const db = drizzle(client, { schema: evidenceLedgerSchema });
  return { sql: client, db };
}

let evidenceLedgerClientFactory: EvidenceLedgerClientFactory =
  createEvidenceLedgerDatabaseClient;

const evidenceLedgerClientCache = new Map<
  string,
  {
    readonly configKey: string;
    readonly bundle: EvidenceLedgerClientBundle<EvidenceLedgerSqlClosable>;
  }
>();

let lifecycleState: EvidenceLedgerClientLifecycleState = { kind: "idle" };

export function setEvidenceLedgerClientFactoryForTesting(
  factory?: EvidenceLedgerClientFactory
): void {
  if (factory !== undefined && process.env.NODE_ENV === "production") {
    throw new Error("evidence_ledger_test_factory_forbidden_in_production");
  }
  if (lifecycleState.kind === "closing") {
    throw new Error("evidence_ledger_client_closing");
  }
  if (lifecycleState.kind === "close_failed") {
    throw new Error("evidence_ledger_client_close_failed");
  }
  evidenceLedgerClientFactory = factory ?? createEvidenceLedgerDatabaseClient;
}

/**
 * Gracefully closes all cached PostgreSQL client pools.
 *
 * Fail-closed lifecycle invariants:
 * - Blocks new client creation/reuse and factory replacement while closing.
 * - Joins overlapping shutdown calls onto the active closing promise.
 * - Retains any pool whose `sql.end()` rejects so callers can retry closure
 *   without leaking open handles or reporting false shutdown success.
 */
export async function closeEvidenceLedgerDatabaseClients(options?: {
  readonly timeoutSeconds?: number;
}): Promise<void> {
  if (lifecycleState.kind === "closing") {
    return await lifecycleState.promise;
  }

  const entries = Array.from(evidenceLedgerClientCache.entries());
  if (entries.length === 0) {
    lifecycleState = { kind: "idle" };
    return;
  }

  const timeout = options?.timeoutSeconds ?? 5;
  const previousConfigKey =
    lifecycleState.kind === "active" || lifecycleState.kind === "close_failed"
      ? lifecycleState.configKey
      : entries[0]?.[0] ?? null;

  let resolveClosePromise!: () => void;
  let rejectClosePromise!: (reason?: unknown) => void;
  const closePromise = new Promise<void>((resolve, reject) => {
    resolveClosePromise = resolve;
    rejectClosePromise = reject;
  });

  // Enter closing state BEFORE invoking sql.end() so synchronous hooks/tests
  // cannot bypass the closing state or start overlapping closes.
  lifecycleState = { kind: "closing", promise: closePromise };

  void (async () => {
    try {
      const results = await Promise.allSettled(
        entries.map(async ([key, entry]) => {
          await entry.bundle.sql.end({ timeout });
          return key;
        })
      );

      let firstFailure: unknown = null;
      for (let i = 0; i < results.length; i += 1) {
        const result = results[i];
        const entry = entries[i];
        if (result === undefined || entry === undefined) {
          continue;
        }
        if (result.status === "fulfilled") {
          evidenceLedgerClientCache.delete(entry[0]);
        } else if (firstFailure === null) {
          firstFailure = result.reason;
        }
      }

      if (firstFailure !== null || evidenceLedgerClientCache.size > 0) {
        const remainingKey =
          evidenceLedgerClientCache.keys().next().value ?? previousConfigKey;
        lifecycleState = { kind: "close_failed", configKey: remainingKey };
        rejectClosePromise(
          firstFailure instanceof Error
            ? firstFailure
            : new Error("evidence_ledger_client_close_failed")
        );
        return;
      }

      lifecycleState = { kind: "idle" };
      resolveClosePromise();
    } catch (err) {
      lifecycleState = { kind: "close_failed", configKey: previousConfigKey };
      rejectClosePromise(err);
    }
  })();

  return await closePromise;
}

export async function clearEvidenceLedgerClientCacheForTesting(): Promise<void> {
  await closeEvidenceLedgerDatabaseClients({ timeoutSeconds: 0 });
}

export function getEvidenceLedgerDatabaseClientBundle(
  config?: EvidenceLedgerDatabaseRuntimeConfig
): EvidenceLedgerClientBundle<EvidenceLedgerSqlClosable> {
  if (lifecycleState.kind === "closing") {
    throw new Error("evidence_ledger_client_closing");
  }
  if (lifecycleState.kind === "close_failed") {
    throw new Error("evidence_ledger_client_close_failed");
  }

  const resolvedConfig = config ?? readEvidenceLedgerDatabaseConfig();
  const configKey = buildEvidenceLedgerClientCacheKey(resolvedConfig);

  if (lifecycleState.kind === "active" && lifecycleState.configKey !== configKey) {
    throw new Error("evidence_ledger_client_configuration_conflict");
  }

  const cached = evidenceLedgerClientCache.get(configKey);
  if (cached) {
    return cached.bundle;
  }

  const bundle = evidenceLedgerClientFactory(resolvedConfig);
  lifecycleState = { kind: "active", configKey };
  evidenceLedgerClientCache.set(configKey, { configKey, bundle });
  return bundle;
}

export function getEvidenceLedgerDatabase(
  config?: EvidenceLedgerDatabaseRuntimeConfig
): EvidenceLedgerDatabase {
  return getEvidenceLedgerDatabaseClientBundle(config).db;
}

/**
 * Executes a transaction scoped strictly to `evidence_ledger_runtime` via
 * `SET LOCAL ROLE evidence_ledger_runtime`.
 *
 * Fail closed: if `SET LOCAL ROLE` fails, the error propagates, the transaction
 * aborts, and `callback` is never invoked. Never elevates to owner or settlement.
 */
export async function withEvidenceLedgerRuntimeRole<
  T,
  TTx extends EvidenceLedgerRoleTransactionScope = EvidenceLedgerTransaction,
>(
  db: EvidenceLedgerRoleDatabaseScope<TTx>,
  callback: (tx: TTx) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE evidence_ledger_runtime`);
    return await callback(tx);
  });
}
