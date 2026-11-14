export interface ValidatedEnvironment {
  targetEnv: 'staging' | 'production';
  migrationUrl: string;
  allowedHost: string;
  allowedPort: number;
  dbName: string;
  sslConfig: {
    rejectUnauthorized: true;
    ca: string;
    servername?: string;
  };
}

export interface LocalMigration {
  idx: number;
  tag: string;
  when: number;
  sqlPath: string;
  hash: string;
  statements?: string[];
}

export interface ExistingLedgerState {
  schemaExists: boolean;
  tableCount: number;
  procCount: number;
  roleCount: number;
  journalExists: boolean;
  hasAnyLedgerObjects: boolean;
}

export interface HistoricalJournalState {
  status: 'uninitialized' | 'partially_migrated' | 'fully_migrated';
  appliedCount: number;
  pendingCount: number;
}

export interface MigrationExecutionResult {
  status: 'success' | 'already_up_to_date';
  previousStatus?: string;
  appliedCount: number;
  pendingCount?: number;
}

export class EvidenceLedgerMigrationError extends Error {
  readonly category: string;
  readonly isUncertain: boolean;
  readonly primaryError: Error | null;
  readonly cleanupErrors: Error[];
  constructor(
    message: string,
    options?: {
      category?: string;
      isUncertain?: boolean;
      primaryError?: Error | null;
      cleanupErrors?: Error[];
    }
  );
}

export const MIGRATIONS_FOLDER: string;
export const MIGRATIONS_SCHEMA: string;
export const MIGRATIONS_TABLE: string;
export const MIGRATION_LOCK_KEY_1: number;
export const MIGRATION_LOCK_KEY_2: number;

export function sanitizeErrorMessage(
  message: string,
  env?: Readonly<Record<string, string | undefined>>
): string;

export function validateEnvironment(
  env: Readonly<Record<string, string | undefined>>
): ValidatedEnvironment;

export function validateLocalMigrations(options?: {
  migrationsFolder?: string;
  fsModule?: unknown;
}): LocalMigration[];

export function acquireTransactionLock(options: {
  sql: unknown;
}): Promise<boolean>;

export function acquireMigrationLock(options: {
  sql: unknown;
}): Promise<boolean>;

export function validateAdministrativeIdentity(options: {
  sql: unknown;
  expectedDbName: string;
}): Promise<void>;

export function inspectExistingLedgerState(options: {
  sql: unknown;
}): Promise<ExistingLedgerState>;

export function verifyLockOwnership(options: {
  sql: unknown;
  expectedPid: number;
}): Promise<void>;

export function releaseMigrationLock(options: {
  sql: unknown;
  expectedPid: number;
}): Promise<void>;

export function validateHistoricalJournalIntegrity(options: {
  sql: unknown;
  localMigrations: LocalMigration[];
  ledgerState?: ExistingLedgerState;
}): Promise<HistoricalJournalState>;

export function verifyPostMigrationJournal(options: {
  sql: unknown;
  localMigrations: LocalMigration[];
  expectedPid?: number;
}): Promise<void>;

export function classifyMigrationError(
  err: unknown,
  context?:
    | string
    | {
        phase?: string;
        callbackCompleted?: boolean;
        rollbackFailed?: boolean;
      }
): EvidenceLedgerMigrationError;

export function executeMigrationInternal(options: {
  env: Readonly<Record<string, string | undefined>>;
  mockSql?: unknown;
  mockMigrator?: unknown;
  mockFs?: unknown;
  migrationsFolder?: string;
  migrationsSchema?: string;
  migrationsTable?: string;
  isTest?: boolean;
}): Promise<MigrationExecutionResult>;

export function runProductionMigration(
  env?: Readonly<Record<string, string | undefined>>
): Promise<MigrationExecutionResult>;

export function executeMigration(options: {
  env: Readonly<Record<string, string | undefined>>;
  mockSql?: unknown;
  mockMigrator?: unknown;
  mockFs?: unknown;
  migrationsFolder?: string;
  migrationsSchema?: string;
  migrationsTable?: string;
  isTest?: boolean;
}): Promise<MigrationExecutionResult>;

export function executeMigrationForTesting(options: {
  env: Readonly<Record<string, string | undefined>>;
  mockSql?: unknown;
  mockMigrator?: unknown;
  mockFs?: unknown;
  migrationsFolder?: string;
  migrationsSchema?: string;
  migrationsTable?: string;
  isTest?: boolean;
}): Promise<MigrationExecutionResult>;
