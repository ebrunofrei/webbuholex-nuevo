import { sql, ExtractTablesWithRelations } from "drizzle-orm";
import { PostgresJsDatabase, PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import { PgTransaction } from "drizzle-orm/pg-core";
import * as schema from "./schema";

export type ComplaintsTransaction = PgTransaction<PostgresJsQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;

export async function withComplaintsApiRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: ComplaintsTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE complaints_api_runtime`);
    return await callback(tx);
  });
}

export async function withComplaintsWorkerRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: ComplaintsTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE complaints_outbox_worker`);
    return await callback(tx);
  });
}

export async function withComplaintsAdminRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: ComplaintsTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE complaints_admin_runtime`);
    return await callback(tx);
  });
}

export async function withComplaintsAuthorizationRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: ComplaintsTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE complaints_authorization_runtime`);
    return await callback(tx);
  });
}

export type OperatorAuthorizationTransaction = PgTransaction<PostgresJsQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;

export async function withOperatorAuthorizationRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: OperatorAuthorizationTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE operator_authorization_runtime`);
    return await callback(tx);
  });
}

export async function withComplaintsAdminReadRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: ComplaintsTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE complaints_admin_read_runtime`);
    return await callback(tx);
  });
}

export async function withComplaintsAdminDetailReadRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: ComplaintsTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE complaints_admin_detail_read_runtime`);
    return await callback(tx);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export type JurisprudenceTransaction = PgTransaction<PostgresJsQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;

export interface JurisprudencePublicReadRoleOptions {
  readonly statementTimeoutMs?: number | undefined;
}

export const MIN_STATEMENT_TIMEOUT_MS = 1;
export const MAX_STATEMENT_TIMEOUT_MS = 60000;

export function validateStatementTimeoutMs(timeoutMs: unknown): number {
  if (
    typeof timeoutMs !== "number" ||
    !Number.isInteger(timeoutMs) ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs < MIN_STATEMENT_TIMEOUT_MS ||
    timeoutMs > MAX_STATEMENT_TIMEOUT_MS
  ) {
    throw new Error("invalid_statement_timeout_milliseconds");
  }
  return timeoutMs;
}

export async function withJurisprudencePublicReadRole<
  T,
  TTx extends JurisprudenceRoleTransactionScope = JurisprudenceTransaction,
>(
  db: JurisprudenceRoleDatabaseScope<TTx>,
  callback: (tx: TTx) => Promise<T>,
  options?: JurisprudencePublicReadRoleOptions
): Promise<T> {
  const validatedTimeoutMs =
    options?.statementTimeoutMs !== undefined
      ? validateStatementTimeoutMs(options.statementTimeoutMs)
      : undefined;

  return await db.transaction(async (tx) => {
    if (validatedTimeoutMs !== undefined) {
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${validatedTimeoutMs}`));
    }
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE jurisprudence_public_read_runtime`);
    return await callback(tx);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export interface JurisprudenceTransactionTimeoutOptions {
  lockTimeoutMs?: number;
  statementTimeoutMs?: number;
  idleInTxTimeoutMs?: number;
  transactionTimeoutMs?: number;
}

async function applyTransactionTimeouts(
  tx: JurisprudenceTransaction,
  options?: JurisprudenceTransactionTimeoutOptions
): Promise<void> {
  if (!options) return;
  if (options.lockTimeoutMs && Number.isInteger(options.lockTimeoutMs) && options.lockTimeoutMs > 0) {
    await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${options.lockTimeoutMs}ms'`));
  }
  if (options.statementTimeoutMs && Number.isInteger(options.statementTimeoutMs) && options.statementTimeoutMs > 0) {
    await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${options.statementTimeoutMs}ms'`));
  }
  if (options.idleInTxTimeoutMs && Number.isInteger(options.idleInTxTimeoutMs) && options.idleInTxTimeoutMs > 0) {
    await tx.execute(sql.raw(`SET LOCAL idle_in_transaction_session_timeout = '${options.idleInTxTimeoutMs}ms'`));
  }
  if (options.transactionTimeoutMs && Number.isInteger(options.transactionTimeoutMs) && options.transactionTimeoutMs > 0) {
    await tx.execute(sql.raw(`SET LOCAL transaction_timeout = '${options.transactionTimeoutMs}ms'`));
  }
}

export async function withJurisprudencePublicWriteRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: JurisprudenceTransaction) => Promise<T>,
  options?: JurisprudenceTransactionTimeoutOptions
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE jurisprudence_public_write_runtime`);
    await applyTransactionTimeouts(tx, options);
    return await callback(tx);
  });
}

export async function withJurisprudencePublicationOutboxRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: JurisprudenceTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE jurisprudence_publication_outbox_runtime`);
    return await callback(tx);
  });
}

export async function withJurisprudencePublicationCommandRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: JurisprudenceTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE jurisprudence_publication_command_runtime`);
    return await callback(tx);
  });
}

export async function withJurisprudenceInternalWriteRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: JurisprudenceTransaction) => Promise<T>,
  options?: JurisprudenceTransactionTimeoutOptions
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE jurisprudence_internal_write_runtime`);
    await applyTransactionTimeouts(tx, options);
    return await callback(tx);
  });
}

export async function withJurisprudenceAuthorizationRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: JurisprudenceTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE jurisprudence_authorization_runtime`);
    return await callback(tx);
  });
}

export interface JurisprudenceRoleTransactionScope {
  execute(query: unknown): Promise<unknown>;
}

export interface JurisprudenceRoleDatabaseScope<TTx extends JurisprudenceRoleTransactionScope = JurisprudenceTransaction> {
  transaction<T>(
    transaction: (tx: TTx) => Promise<T>,
    config?: {
      isolationLevel?: "read uncommitted" | "read committed" | "repeatable read" | "serializable";
      accessMode?: "read only" | "read write";
      deferrable?: boolean;
    }
  ): Promise<T>;
}

export async function withJurisprudenceInterpretationReadRole<
  T,
  TTx extends JurisprudenceRoleTransactionScope = JurisprudenceTransaction,
>(
  db: JurisprudenceRoleDatabaseScope<TTx>,
  callback: (tx: TTx) => Promise<T>
): Promise<T> {
  return await db.transaction(
    async (tx) => {
      // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
      await tx.execute(sql`SET LOCAL ROLE jurisprudence_interpretation_read_runtime`);
      return await callback(tx);
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}

export type HermesControlTransaction = PgTransaction<PostgresJsQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;

/**
 * Executes a transaction under the least-privilege hermes_control_runtime role.
 *
 * Invariant: Caller connection role must be authorized to SET LOCAL ROLE
 * hermes_control_runtime (e.g. hermes_control_login, an authorized member role,
 * or an appropriately privileged administrative role). A3.2 does not provision
 * a runtime connection or new DATABASE_* environment variable.
 */
export async function withHermesControlRole<T>(
  db: PostgresJsDatabase<typeof schema>,
  callback: (tx: HermesControlTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE hermes_control_runtime`);
    return await callback(tx);
  });
}

export type HermesControlAdminTransaction = PgTransaction<
  PostgresJsQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>;

export interface HermesControlAdminDatabaseScope {
  transaction<T>(
    callback: (tx: HermesControlAdminTransaction) => Promise<T>
  ): Promise<T>;
}

/**
 * Executes a transaction under the least-privilege hermes_control_admin_runtime role.
 *
 * Invariant: Caller connection role must be authorized to SET LOCAL ROLE
 * hermes_control_admin_runtime (e.g. a dedicated administrative login role).
 * Under EVII-04-D6-B6-B1-SEC, hermes_control_login does NOT have permission to assume this role.
 */
export async function withHermesControlAdminRole<T>(
  db: HermesControlAdminDatabaseScope,
  callback: (tx: HermesControlAdminTransaction) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE hermes_control_admin_runtime`);
    return await callback(tx);
  });
}

export type WorkspacePrivateTransaction = PgTransaction<
  PostgresJsQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>;

export interface WorkspacePrivateRoleTransactionScope {
  execute(query: unknown): Promise<unknown>;
}

export interface WorkspacePrivateRoleDatabaseScope<
  TTx extends WorkspacePrivateRoleTransactionScope = WorkspacePrivateTransaction,
> {
  transaction<T>(transaction: (tx: TTx) => Promise<T>): Promise<T>;
}

/**
 * Executes a transaction under the least-privilege workspace_private_runtime role.
 *
 * Invariant: Caller connection role must be authorized to SET LOCAL ROLE
 * workspace_private_runtime (e.g. workspace_private_login or an authorized
 * administrative role). Fails closed before executing callback if role switch fails.
 */
export async function withWorkspacePrivateRole<
  T,
  TTx extends WorkspacePrivateRoleTransactionScope = WorkspacePrivateTransaction,
>(
  db: WorkspacePrivateRoleDatabaseScope<TTx>,
  callback: (tx: TTx) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE workspace_private_runtime`);
    return await callback(tx);
  });
}

export type WorkspaceCoordinatorTransaction = PgTransaction<
  PostgresJsQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>;

export interface WorkspaceCoordinatorRoleTransactionScope {
  execute(query: unknown): Promise<unknown>;
}

export interface WorkspaceCoordinatorRoleDatabaseScope<
  TTx extends WorkspaceCoordinatorRoleTransactionScope = WorkspaceCoordinatorTransaction,
> {
  transaction<T>(transaction: (tx: TTx) => Promise<T>): Promise<T>;
}

/**
 * Executes a transaction under the least-privilege workspace_coordinator_runtime role.
 *
 * Invariant: Caller connection role must be authorized to SET LOCAL ROLE
 * workspace_coordinator_runtime (e.g. workspace_coordinator_login or an authorized
 * administrative role). Fails closed before executing callback if role switch fails.
 */
export async function withWorkspaceCoordinatorRole<
  T,
  TTx extends WorkspaceCoordinatorRoleTransactionScope = WorkspaceCoordinatorTransaction,
>(
  db: WorkspaceCoordinatorRoleDatabaseScope<TTx>,
  callback: (tx: TTx) => Promise<T>
): Promise<T> {
  return await db.transaction(async (tx) => {
    // FAIL CLOSED: If SET LOCAL ROLE fails, an error is thrown and callback is NEVER executed.
    await tx.execute(sql`SET LOCAL ROLE workspace_coordinator_runtime`);
    return await callback(tx);
  });
}
