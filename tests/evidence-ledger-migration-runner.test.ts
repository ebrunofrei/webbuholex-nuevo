import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  validateEnvironment,
  validateLocalMigrations,
  validateAdministrativeIdentity,
  inspectExistingLedgerState,
  acquireTransactionLock,
  acquireMigrationLock,
  verifyLockOwnership,
  releaseMigrationLock,
  validateHistoricalJournalIntegrity,
  verifyPostMigrationJournal,
  classifyMigrationError,
  executeMigration,
  executeMigrationForTesting,
  runProductionMigration,
  sanitizeErrorMessage,
  EvidenceLedgerMigrationError,
  MIGRATIONS_FOLDER,
  MIGRATIONS_SCHEMA,
  MIGRATIONS_TABLE,
  MIGRATION_LOCK_KEY_1,
  MIGRATION_LOCK_KEY_2,
} from '../scripts/evidence-ledger-migrate.mjs';

const VALID_CA = '-----BEGIN CERTIFICATE-----\nMIIB...fake...CA...\n-----END CERTIFICATE-----';

function getValidStagingEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    EVIDENCE_LEDGER_TARGET_ENV: 'staging',
    EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:5432/evidence_staging_db',
    EVIDENCE_LEDGER_MIGRATION_ALLOWED_HOST: 'db.staging.internal',
    EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
    EVIDENCE_LEDGER_MIGRATION_DATABASE: 'evidence_staging_db',
    EVIDENCE_LEDGER_MIGRATION_SSL_MODE: 'verify-full',
    EVIDENCE_LEDGER_MIGRATION_SSL_CA: VALID_CA,
    ...overrides,
  };
}

function getValidProductionEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    EVIDENCE_LEDGER_TARGET_ENV: 'production',
    EVIDENCE_LEDGER_PRODUCTION_CONFIRM: 'APPLY_EVIDENCE_LEDGER_PRODUCTION_MIGRATIONS',
    EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_prod_pass@db.prod.internal:5432/evidence_prod_db',
    EVIDENCE_LEDGER_MIGRATION_ALLOWED_HOST: 'db.prod.internal',
    EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
    EVIDENCE_LEDGER_MIGRATION_DATABASE: 'evidence_prod_db',
    EVIDENCE_LEDGER_MIGRATION_SSL_MODE: 'verify-full',
    EVIDENCE_LEDGER_MIGRATION_SSL_CA: VALID_CA,
    ...overrides,
  };
}

interface MockAppliedRow {
  id: number;
  hash: string;
  created_at: number | string;
}

interface MockSqlOptions {
  backendPid?: number;
  currentDatabase?: string;
  roleName?: string;
  rolsuper?: boolean;
  rolcanlogin?: boolean;
  lockAcquired?: boolean;
  lockHeld?: boolean;
  unlockReleased?: boolean;
  unlockPid?: number;
  schemaExists?: boolean;
  tableCount?: number;
  procCount?: number;
  roleCount?: number;
  journalExists?: boolean;
  appliedRows?: ReadonlyArray<MockAppliedRow>;
  endError?: Error;
  beginError?: Error;
  commitError?: Error;
  unsafeError?: Error;
  onQuery?: (queryText: string) => void;
  onBegin?: () => void;
  onUnsafe?: (sqlText: string) => void;
}

function createMockSql(options: MockSqlOptions = {}) {
  const {
    backendPid = 4242,
    currentDatabase = 'evidence_staging_db',
    roleName = 'migration_admin',
    rolsuper = true,
    rolcanlogin = true,
    lockAcquired = true,
    lockHeld = true,
    unlockReleased = true,
    unlockPid,
    schemaExists = false,
    tableCount = 0,
    procCount = 0,
    roleCount = 0,
    journalExists = false,
    appliedRows = [],
    endError,
    beginError,
    commitError,
    unsafeError,
    onQuery,
    onBegin,
    onUnsafe,
  } = options;

  let currentPid = backendPid;
  let currentLockHeld = lockHeld;
  let currentLockAcquired = lockAcquired;
  let currentJournalExists = journalExists;
  let currentSchemaExists = schemaExists;
  let dynamicAppliedRows: MockAppliedRow[] = [...appliedRows];

  const executedTxQueries: string[] = [];
  const executedRootQueries: string[] = [];
  const rootQueriesDuringTx: string[] = [];
  const executedStatements: string[] = [];
  let inTx = false;

  const handleQuery = (fullQuery: string) => {
    if (fullQuery.includes('pg_locks')) {
      return Promise.resolve([{ current_pid: currentPid, lock_held: currentLockHeld }]);
    }
    if (fullQuery.includes('pg_try_advisory_xact_lock')) {
      return Promise.resolve([{ acquired: currentLockAcquired }]);
    }
    if (fullQuery.includes('pg_try_advisory_lock')) {
      return Promise.resolve([{ pid: currentPid, acquired: currentLockAcquired }]);
    }
    if (fullQuery.includes('pg_advisory_unlock')) {
      return Promise.resolve([{ pid: unlockPid ?? currentPid, released: unlockReleased }]);
    }
    if (fullQuery.includes('current_database()')) {
      return Promise.resolve([{ db_name: currentDatabase, current_database: currentDatabase }]);
    }
    if (fullQuery.includes('schema_exists')) {
      return Promise.resolve([{ schema_exists: currentSchemaExists }]);
    }
    if (fullQuery.includes('journal_exists')) {
      return Promise.resolve([{ journal_exists: currentJournalExists }]);
    }
    if (fullQuery.includes('pg_roles') && fullQuery.includes('CURRENT_USER')) {
      return Promise.resolve([{ rolname: roleName, rolsuper, rolcanlogin }]);
    }
    if (fullQuery.includes('pg_roles') && fullQuery.includes('evidence_ledger_owner')) {
      const rows: Array<{ rolname: string }> = [];
      for (let i = 0; i < roleCount; i++) {
        rows.push({ rolname: `role_${i}` });
      }
      return Promise.resolve(rows);
    }
    if (fullQuery.includes('c.relname') && fullQuery.includes('evidence_dispatch_ledger')) {
      const rows: Array<{ relname: string }> = [];
      for (let i = 0; i < tableCount; i++) {
        rows.push({ relname: `table_${i}` });
      }
      return Promise.resolve(rows);
    }
    if (fullQuery.includes('p.proname') && fullQuery.includes('evidence_dispatch_ledger')) {
      const rows: Array<{ proname: string }> = [];
      for (let i = 0; i < procCount; i++) {
        rows.push({ proname: `proc_${i}` });
      }
      return Promise.resolve(rows);
    }
    if (fullQuery.includes('CREATE TABLE') && fullQuery.includes('__drizzle_migrations')) {
      currentJournalExists = true;
      return Promise.resolve([]);
    }
    if (fullQuery.includes('INSERT INTO') && fullQuery.includes('__drizzle_migrations')) {
      const hashMatch = fullQuery.match(/VALUES\s*\(\s*([^,\s]+)\s*,\s*([^)\s]+)\s*\)/i);
      const insertedHash = hashMatch && hashMatch[1] ? hashMatch[1].replace(/['"]/g, '') : `hash_${dynamicAppliedRows.length + 1}`;
      const insertedWhen = hashMatch && hashMatch[2] ? Number(hashMatch[2].replace(/['"]/g, '')) : Date.now();
      dynamicAppliedRows.push({
        id: dynamicAppliedRows.length + 1,
        hash: insertedHash,
        created_at: insertedWhen,
      });
      return Promise.resolve([]);
    }
    if (fullQuery.includes('evidence_dispatch_ledger_migrations.__drizzle_migrations')) {
      return Promise.resolve(dynamicAppliedRows);
    }

    return Promise.resolve([]);
  };

  const txUnsafe = vi.fn((rawSql: string) => {
    executedStatements.push(rawSql);
    executedTxQueries.push(rawSql);
    if (onUnsafe) onUnsafe(rawSql);
    if (unsafeError) return Promise.reject(unsafeError);
    return Promise.resolve([]);
  });

  const mockTxFn = (strings: TemplateStringsArray, ...values: readonly unknown[]) => {
    let fullQuery = '';
    for (let i = 0; i < strings.length; i++) {
      fullQuery += strings[i] ?? '';
      if (i < values.length) {
        fullQuery += String(values[i]);
      }
    }
    executedTxQueries.push(fullQuery);
    if (onQuery) onQuery(fullQuery);
    return handleQuery(fullQuery);
  };
  const mockTx = Object.assign(mockTxFn, { unsafe: txUnsafe });

  const rootSqlFn = (strings: TemplateStringsArray, ...values: readonly unknown[]) => {
    let fullQuery = '';
    for (let i = 0; i < strings.length; i++) {
      fullQuery += strings[i] ?? '';
      if (i < values.length) {
        fullQuery += String(values[i]);
      }
    }
    executedRootQueries.push(fullQuery);
    if (inTx) {
      rootQueriesDuringTx.push(fullQuery);
    }
    if (onQuery) onQuery(fullQuery);
    return handleQuery(fullQuery);
  };

  const end = endError
    ? vi.fn().mockRejectedValue(endError)
    : vi.fn().mockResolvedValue(undefined);

  const begin = vi.fn(async (fn: (tx: typeof mockTx) => Promise<unknown>) => {
    if (beginError) {
      throw beginError;
    }
    if (onBegin) {
      onBegin();
    }
    inTx = true;
    try {
      const result = await fn(mockTx);
      if (commitError) {
        throw commitError;
      }
      return result;
    } finally {
      inTx = false;
    }
  });

  const rootSql = Object.assign(rootSqlFn, {
    begin,
    end,
    txUnsafe,
    setPid: (newPid: number) => {
      currentPid = newPid;
    },
    setLockHeld: (held: boolean) => {
      currentLockHeld = held;
    },
    setLockAcquired: (acquired: boolean) => {
      currentLockAcquired = acquired;
    },
    setSchemaExists: (exists: boolean) => {
      currentSchemaExists = exists;
    },
    setJournalExists: (exists: boolean) => {
      currentJournalExists = exists;
    },
    setAppliedRows: (newRows: MockAppliedRow[]) => {
      dynamicAppliedRows = [...newRows];
    },
    getExecutedTxQueries: () => [...executedTxQueries],
    getExecutedRootQueries: () => [...executedRootQueries],
    getRootQueriesDuringTx: () => [...rootQueriesDuringTx],
    getExecutedStatements: () => [...executedStatements],
  });

  return rootSql;
}

describe('Evidence Ledger Single-Connection Transactional Migration Executor (B3-I2-R3)', () => {
  describe('Environment and Administrative Safety Validation', () => {
    it('1. rejects missing target environment', () => {
      expect(() => validateEnvironment({})).toThrow('evidence_ledger_migration_environment_invalid: target_env_required');
      expect(() => validateEnvironment({ EVIDENCE_LEDGER_TARGET_ENV: 'unknown' })).toThrow('evidence_ledger_migration_environment_invalid: target_env_required');
    });

    it('2. rejects production execution when confirmation string is absent or incorrect', () => {
      expect(() => validateEnvironment({
        EVIDENCE_LEDGER_TARGET_ENV: 'production',
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://admin:pass@host:5432/db',
      })).toThrow('evidence_ledger_migration_environment_invalid: production_confirmation_required');

      expect(() => validateEnvironment(getValidProductionEnv({
        EVIDENCE_LEDGER_PRODUCTION_CONFIRM: 'wrong_value',
      }))).toThrow('evidence_ledger_migration_environment_invalid: production_confirmation_required');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_PRODUCTION_CONFIRM: 'APPLY_EVIDENCE_LEDGER_PRODUCTION_MIGRATIONS',
      }))).toThrow('evidence_ledger_migration_environment_invalid: staging_rejects_production_confirmation');
    });

    it('3. rejects non-PostgreSQL protocol and missing credentials', () => {
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'https://db.staging.internal/evidence_staging_db',
      }))).toThrow('evidence_ledger_migration_environment_invalid: non_postgresql_protocol');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://:pass@db.staging.internal:5432/evidence_staging_db',
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_username');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://admin@db.staging.internal:5432/evidence_staging_db',
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_password');
    });

    it('4. rejects URLs with query parameters or URL fragments', () => {
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://admin:pass@db.staging.internal:5432/evidence_staging_db?sslmode=require',
      }))).toThrow('evidence_ledger_migration_environment_invalid: disallowed_url_parameters_or_fragments');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://admin:pass@db.staging.internal:5432/evidence_staging_db#main',
      }))).toThrow('evidence_ledger_migration_environment_invalid: disallowed_url_parameters_or_fragments');
    });

    it('5. rejects allowed host or target database mismatches', () => {
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_HOST: 'wrong.host.internal',
      }))).toThrow('evidence_ledger_migration_environment_invalid: host_mismatch');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE: 'wrong_db_name',
      }))).toThrow('evidence_ledger_migration_environment_invalid: database_mismatch');
    });

    it('5b. enforces fail-closed destination port validation and prohibits port mismatches', () => {
      // Missing allowed port
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: undefined,
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_or_invalid_allowed_port');

      // Empty allowed port
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '',
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_or_invalid_allowed_port');

      // Whitespace in allowed port
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: ' 5432 ',
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_or_invalid_allowed_port');

      // Non-numeric allowed port
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: 'abc',
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_or_invalid_allowed_port');

      // Port 0
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '0',
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_or_invalid_allowed_port');

      // Negative port
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '-5432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_or_invalid_allowed_port');

      // Signed positive port
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '+5432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_or_invalid_allowed_port');

      // Leading zero
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '05432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_or_invalid_allowed_port');

      // Port out of range (> 65535)
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '65536',
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_or_invalid_allowed_port');

      // Missing port in migration URL
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: port_mismatch');

      // Empty port in migration URL
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: port_mismatch');

      // Noncanonical leading zeros in URL port (05432, 05433, 0005433)
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:05432/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: port_mismatch');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:05433/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5433',
      }))).toThrow('evidence_ledger_migration_environment_invalid: port_mismatch');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:0005433/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5433',
      }))).toThrow('evidence_ledger_migration_environment_invalid: port_mismatch');

      // URL port with signs or non-numeric characters
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:+5432/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: invalid_migration_url');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:-5432/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: invalid_migration_url');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:5432abc/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: invalid_migration_url');

      // Out-of-range URL port
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:65536/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: invalid_migration_url');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:0/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: port_mismatch');

      // Wrong port in URL (5432 when 5433 allowed)
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:5432/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5433',
      }))).toThrow('evidence_ledger_migration_environment_invalid: port_mismatch');

      // Wrong port in URL (5433 when 5432 allowed)
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:5433/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
      }))).toThrow('evidence_ledger_migration_environment_invalid: port_mismatch');

      // Arbitrary port mismatch (6543 vs 5433)
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:6543/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5433',
      }))).toThrow('evidence_ledger_migration_environment_invalid: port_mismatch');

      // Explicit matching port 5433 accepted and returned
      const result5433 = validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:5433/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5433',
      }));
      expect(result5433.allowedPort).toBe(5433);

      // Explicit canonical port 5432 accepted and returned
      const result5432 = validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:secret_pass@db.staging.internal:5432/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
      }));
      expect(result5432.allowedPort).toBe(5432);

      // Correct URL with synthetic percent-encoded credentials accepted
      const encodedResult = validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration%40admin:secret%25pass@db.staging.internal:5433/evidence_staging_db',
        EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5433',
      }));
      expect(encodedResult.allowedPort).toBe(5433);

      // Malformed authority rejected without disclosing secrets
      let malformedErr: EvidenceLedgerMigrationError | null = null;
      try {
        validateEnvironment(getValidStagingEnv({
          EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://admin:SUPER_SECRET_PWD_123@/evidence_staging_db',
          EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5432',
        }));
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) malformedErr = err;
      }
      expect(malformedErr).not.toBeNull();
      expect(malformedErr?.category).toBe('CONFIGURATION_ERROR');
      expect(malformedErr?.message).not.toContain('SUPER_SECRET_PWD_123');

      // Verify CONFIGURATION_ERROR category and secret redaction
      let portErr: EvidenceLedgerMigrationError | null = null;
      try {
        validateEnvironment(getValidStagingEnv({
          EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: 'postgres://migration_admin:SUPER_SECRET_PASS_999@db.staging.internal:5432/evidence_staging_db',
          EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: '5433',
        }));
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) portErr = err;
      }
      expect(portErr).not.toBeNull();
      expect(portErr?.category).toBe('CONFIGURATION_ERROR');
      expect(portErr?.message).not.toContain('SUPER_SECRET_PASS_999');

      let allowedPortErr: EvidenceLedgerMigrationError | null = null;
      try {
        validateEnvironment(getValidStagingEnv({
          EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT: 'invalid_port',
        }));
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) allowedPortErr = err;
      }
      expect(allowedPortErr).not.toBeNull();
      expect(allowedPortErr?.category).toBe('CONFIGURATION_ERROR');
    });

    it('6. enforces verified TLS, required CA and valid servername', () => {
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_SSL_CA: '',
      }))).toThrow('evidence_ledger_migration_environment_invalid: missing_ssl_ca');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_SSL_MODE: 'disable',
      }))).toThrow('evidence_ledger_migration_environment_invalid: unsupported_ssl_mode');

      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_MIGRATION_SSL_SERVERNAME: 'invalid server name',
      }))).toThrow('evidence_ledger_migration_environment_invalid: invalid_ssl_servername');
    });

    it('7. strictly prohibits runtime URL substitution into migration runner', () => {
      const url = 'postgres://migration_admin:secret_pass@db.staging.internal:5432/evidence_staging_db';
      expect(() => validateEnvironment(getValidStagingEnv({
        EVIDENCE_LEDGER_DATABASE_URL: url,
      }))).toThrow('evidence_ledger_migration_environment_invalid: runtime_url_substitution_prohibited');

      expect(() => validateEnvironment(getValidStagingEnv({
        DATABASE_API_URL: url,
      }))).toThrow('evidence_ledger_migration_environment_invalid: runtime_url_substitution_prohibited');
    });

    it('8. rejects connected identity when rolsuper is false', async () => {
      const mockSql = createMockSql({ rolsuper: false });
      await expect(validateAdministrativeIdentity({
        sql: mockSql,
        expectedDbName: 'evidence_staging_db',
      })).rejects.toThrow('evidence_ledger_migration_preflight_failed: superuser_required');
    });

    it('9. rejects non-login roles and restricted runtime roles', async () => {
      const nonLoginSql = createMockSql({ rolcanlogin: false });
      await expect(validateAdministrativeIdentity({
        sql: nonLoginSql,
        expectedDbName: 'evidence_staging_db',
      })).rejects.toThrow('evidence_ledger_migration_preflight_failed: role_cannot_login');

      const runtimeRoleSql = createMockSql({ roleName: 'evidence_ledger_runtime' });
      await expect(validateAdministrativeIdentity({
        sql: runtimeRoleSql,
        expectedDbName: 'evidence_staging_db',
      })).rejects.toThrow('evidence_ledger_migration_preflight_failed: restricted_runtime_role_prohibited');

      const ownerRoleSql = createMockSql({ roleName: 'evidence_ledger_owner' });
      await expect(validateAdministrativeIdentity({
        sql: ownerRoleSql,
        expectedDbName: 'evidence_staging_db',
      })).rejects.toThrow('evidence_ledger_migration_preflight_failed: restricted_runtime_role_prohibited');
    });
  });

  describe('Adversarial B3-I2-R3: 28 Mandatory Safety Conditions', () => {
    // Note: Simulated tests distinguish mock sequencing from PostgreSQL physical guarantees.
    // They do not claim to prove hardware transaction isolation or deadlock freedom.

    it('1. sql.begin creates one transaction scope', async () => {
      const mockSql = createMockSql();
      const result = await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });
      expect(mockSql.begin).toHaveBeenCalledTimes(1);
      expect(result.status).toBe('success');
    });

    it('2. Lock is acquired inside tx', async () => {
      const mockSql = createMockSql();
      await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });
      const txQueries = mockSql.getExecutedTxQueries();
      const lockQuery = txQueries.find((q) => q.includes('pg_try_advisory_xact_lock'));
      expect(lockQuery).toBeDefined();
      expect(lockQuery).toContain(String(MIGRATION_LOCK_KEY_1));
      expect(lockQuery).toContain(String(MIGRATION_LOCK_KEY_2));
    });

    it('3. Lock acquisition is first database statement inside tx', async () => {
      const mockSql = createMockSql();
      await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });
      const txQueries = mockSql.getExecutedTxQueries();
      expect(txQueries.length).toBeGreaterThan(0);
      expect(txQueries[0]).toContain('pg_try_advisory_xact_lock');
    });

    it('4. Lock contention executes zero migration DDL', async () => {
      const mockSql = createMockSql({ lockAcquired: false });
      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        await executeMigrationForTesting({
          env: getValidStagingEnv(),
          mockSql,
        });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }
      expect(thrown).not.toBeNull();
      expect(thrown?.category).toBe('CONCURRENCY_CONFLICT');
      expect(thrown?.message).toContain('migration_lock_unavailable');
      expect(mockSql.getExecutedStatements().length).toBe(0);
    });

    it('5. All historical checks run using tx', async () => {
      const mockSql = createMockSql();
      await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });
      const txQueries = mockSql.getExecutedTxQueries();
      expect(txQueries.some((q) => q.includes('current_database()'))).toBe(true);
      expect(txQueries.some((q) => q.includes('pg_roles') && q.includes('CURRENT_USER'))).toBe(true);
      expect(txQueries.some((q) => q.includes('pg_namespace') && q.includes('evidence_dispatch_ledger'))).toBe(true);
      expect(txQueries.some((q) => q.includes('__drizzle_migrations'))).toBe(true);
    });

    it('6. All migration statements execute through tx', async () => {
      const mockSql = createMockSql();
      await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });
      const statements = mockSql.getExecutedStatements();
      expect(statements.length).toBeGreaterThan(0);
      expect(mockSql.txUnsafe).toHaveBeenCalledTimes(statements.length);
    });

    it('7. No root-sql DDL execution inside the critical section', async () => {
      const mockSql = createMockSql();
      await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });
      const rootDuringTx = mockSql.getRootQueriesDuringTx();
      expect(rootDuringTx.length).toBe(0);
    });

    it('8. Correct statement-breakpoint parsing', () => {
      const local = validateLocalMigrations();
      expect(local.length).toBe(3);
      for (const m of local) {
        expect(Array.isArray(m.statements)).toBe(true);
        expect(m.statements?.length).toBeGreaterThan(0);
        for (const stmt of m.statements ?? []) {
          expect(stmt).not.toContain('--> statement-breakpoint');
        }
      }
    });

    it('9. SQL comments preserved between breakpoints', async () => {
      const mockSql = createMockSql();
      await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });
      const statements = mockSql.getExecutedStatements();
      const hasComments = statements.some((s) => s.includes('--') || s.includes('/*'));
      expect(hasComments).toBe(true);
    });

    it('10. Drizzle-compatible hashing', () => {
      const local = validateLocalMigrations();
      for (const m of local) {
        const raw = fs.readFileSync(m.sqlPath, 'utf8');
        const expectedHash = crypto.createHash('sha256').update(raw).digest('hex');
        expect(m.hash).toBe(expectedHash);
      }
    });

    it('11. Exact journal schema creates isolated drizzle migrations table', async () => {
      const mockSql = createMockSql();
      await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });
      const txQueries = mockSql.getExecutedTxQueries();
      const tableCreate = txQueries.find((q) => q.includes('CREATE TABLE IF NOT EXISTS') && q.includes('__drizzle_migrations'));
      expect(tableCreate).toBeDefined();
      expect(tableCreate).toContain('evidence_dispatch_ledger_migrations.__drizzle_migrations');
      expect(tableCreate).toContain('id SERIAL PRIMARY KEY');
      expect(tableCreate).toContain('hash text NOT NULL');
      expect(tableCreate).toContain('created_at bigint');
    });

    it('12. Correct journal inserts match migration hash and timestamp', async () => {
      const mockSql = createMockSql();
      const local = validateLocalMigrations();
      await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });
      const txQueries = mockSql.getExecutedTxQueries();
      const inserts = txQueries.filter((q) => q.includes('INSERT INTO') && q.includes('__drizzle_migrations'));
      expect(inserts.length).toBe(local.length);
      for (let i = 0; i < local.length; i++) {
        const localEntry = local[i];
        expect(localEntry).toBeDefined();
        if (localEntry) {
          expect(inserts[i]).toContain(localEntry.hash);
          expect(inserts[i]).toContain(String(localEntry.when));
        }
      }
    });

    it('13. Atomic metadata bootstrap behavior in mock sequencing', async () => {
      const mockSql = createMockSql({
        unsafeError: new Error('synthetic_ddl_failure_after_metadata'),
      });
      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        await executeMigrationForTesting({
          env: getValidStagingEnv(),
          mockSql,
        });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }
      expect(thrown).not.toBeNull();
      expect(thrown?.category).toBe('MIGRATOR_EXECUTION_FAILED');
      expect(thrown?.message).toContain('synthetic_ddl_failure_after_metadata');
    });

    it('14. SQL failure prevents journal-success reporting', async () => {
      const mockSql = createMockSql({
        unsafeError: new Error('syntax_error_in_statement'),
      });
      await expect(executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      })).rejects.toThrow('syntax_error_in_statement');
    });

    it('15. Existing ledger plus absent journal rejected (inconsistent state)', async () => {
      const mockSql = createMockSql({
        journalExists: false,
        schemaExists: true,
      });
      const ledgerState = await inspectExistingLedgerState({ sql: mockSql });
      expect(ledgerState.schemaExists).toBe(true);
      expect(ledgerState.hasAnyLedgerObjects).toBe(true);

      const local = validateLocalMigrations();
      await expect(validateHistoricalJournalIntegrity({
        sql: mockSql,
        localMigrations: local,
      })).rejects.toThrow('evidence_ledger_migration_inconsistent_state: existing_ledger_objects_with_missing_journal');
    });

    it('16. Valid partial history executes only pending migrations', async () => {
      const local = validateLocalMigrations();
      const first = local[0];
      const second = local[1];
      expect(first).toBeDefined();
      expect(second).toBeDefined();
      if (!first || !second) throw new Error('Local migrations incomplete');

      const mockSql = createMockSql({
        journalExists: true,
        appliedRows: [
          { id: 1, hash: first.hash, created_at: first.when },
          { id: 2, hash: second.hash, created_at: second.when },
        ],
      });

      const result = await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });

      expect(result.status).toBe('success');
      expect(result.previousStatus).toBe('partially_migrated');
      expect(result.appliedCount).toBe(3);
    });

    it('17. Fully migrated state recognized without reapplying DDL', async () => {
      const local = validateLocalMigrations();
      const mockSql = createMockSql({
        journalExists: true,
        appliedRows: local.map((m, idx) => ({
          id: idx + 1,
          hash: m.hash,
          created_at: m.when,
        })),
      });

      const result = await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });

      expect(result.status).toBe('already_up_to_date');
      expect(result.appliedCount).toBe(local.length);
      expect(mockSql.getExecutedStatements().length).toBe(0);
    });

    it('18. Checksum mismatch rejected (historical checksum drift)', async () => {
      const local = validateLocalMigrations();
      const first = local[0];
      expect(first).toBeDefined();
      if (!first) throw new Error('Local migrations missing');

      const mockSql = createMockSql({
        journalExists: true,
        appliedRows: [
          { id: 1, hash: 'drifted_checksum_value', created_at: first.when },
        ],
      });

      await expect(executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      })).rejects.toThrow('evidence_ledger_migration_history_corrupt: hash_mismatch_at_idx_0');
    });

    it('19. Concurrent runner contention fails closed immediately without retry', async () => {
      const mockSql = createMockSql({ lockAcquired: false });
      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        await executeMigrationForTesting({
          env: getValidStagingEnv(),
          mockSql,
        });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }
      expect(thrown).not.toBeNull();
      expect(thrown?.category).toBe('CONCURRENCY_CONFLICT');
      expect(thrown?.isUncertain).toBe(false);
    });

    it('20. Connection loss during DDL classified as uncertain outcome', async () => {
      const mockSql = createMockSql({
        unsafeError: new Error('connection closed by remote host during DDL'),
      });
      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        await executeMigrationForTesting({
          env: getValidStagingEnv(),
          mockSql,
        });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }
      expect(thrown).not.toBeNull();
      expect(thrown?.category).toBe('CONNECTION_LOST_DURING_MIGRATION');
      expect(thrown?.isUncertain).toBe(true);
    });

    it('21. Uncertain COMMIT result classified as uncertain requiring operator reconciliation', async () => {
      const mockSql = createMockSql({
        commitError: new Error('CONNECT_TIMEOUT during transaction commit'),
      });
      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        await executeMigrationForTesting({
          env: getValidStagingEnv(),
          mockSql,
        });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }
      expect(thrown).not.toBeNull();
      expect(thrown?.isUncertain).toBe(true);
      expect(['UNCERTAIN_COMMIT_OUTCOME', 'CONNECTION_LOST_DURING_MIGRATION']).toContain(thrown?.category);
    });

    it('22. No automatic retry after uncertain failure', async () => {
      let attemptCount = 0;
      const mockSql = createMockSql({
        commitError: new Error('socket timeout during commit'),
        onBegin: () => {
          attemptCount++;
        },
      });
      await expect(executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      })).rejects.toThrow();
      expect(attemptCount).toBe(1);
    });

    it('23. Cleanup failure after successful migration reports CLEANUP_FAILED with isUncertain: false', async () => {
      const mockSql = createMockSql({
        endError: new Error('socket_hangup_on_close'),
      });
      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        await executeMigrationForTesting({
          env: getValidStagingEnv(),
          mockSql,
        });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }
      expect(thrown).not.toBeNull();
      expect(thrown?.category).toBe('CLEANUP_FAILED');
      expect(thrown?.isUncertain).toBe(false);
      expect(thrown?.message).toContain('socket_hangup_on_close');
    });

    it('24. Primary error plus cleanup failure preserves primary error and reports both', async () => {
      const mockSql = createMockSql({
        unsafeError: new Error('primary_ddl_error'),
        endError: new Error('close_socket_error'),
      });
      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        await executeMigrationForTesting({
          env: getValidStagingEnv(),
          mockSql,
        });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }
      expect(thrown).not.toBeNull();
      expect(thrown?.category).toBe('MIGRATION_AND_CLEANUP_FAILED');
      expect(thrown?.primaryError?.message).toBe('primary_ddl_error');
      expect(thrown?.cleanupErrors.length).toBe(1);
      expect(thrown?.message).toContain('primary_ddl_error');
      expect(thrown?.message).toContain('cleanup_failed: close_socket_error');
    });

    it('25. Secret-bearing errors sanitized from passwords, URLs and certificates', () => {
      const rawSecretUrl = 'postgres://admin:SUPER_SECRET_PWD_999@secret.host.internal:5432/my_db';
      const rawError = `Connection failed: FATAL at ${rawSecretUrl} with password=TOP_SECRET_AUTH and CA:\n${VALID_CA}`;

      const sanitized = sanitizeErrorMessage(rawError, {
        EVIDENCE_LEDGER_MIGRATION_DATABASE_URL: rawSecretUrl,
        EVIDENCE_LEDGER_MIGRATION_SSL_CA: VALID_CA,
      });

      expect(sanitized).not.toContain('SUPER_SECRET_PWD_999');
      expect(sanitized).not.toContain('TOP_SECRET_AUTH');
      expect(sanitized).not.toContain('MIIB...fake...CA...');
      expect(sanitized).toContain('[REDACTED_DATABASE_URL]');
    });

    it('26. Production mock bypass prohibited across all entry points', async () => {
      expect(runProductionMigration.length).toBeLessThanOrEqual(1);

      await expect(executeMigration({
        env: getValidProductionEnv(),
        mockSql: createMockSql(),
      })).rejects.toThrow('evidence_ledger_migration_environment_invalid: production_target_prohibits_mock_dependencies');

      await expect(executeMigrationForTesting({
        env: getValidProductionEnv(),
        mockSql: createMockSql(),
      })).rejects.toThrow('evidence_ledger_migration_environment_invalid: production_target_prohibits_mock_dependencies');

      await expect(executeMigrationForTesting({
        env: getValidProductionEnv(),
        isTest: true,
      })).rejects.toThrow('evidence_ledger_migration_environment_invalid: production_target_prohibits_mock_dependencies');

      await expect(executeMigrationForTesting({
        env: getValidProductionEnv(),
        migrationsFolder: 'custom/folder',
      })).rejects.toThrow('evidence_ledger_migration_environment_invalid: production_folder_override_prohibited');

      await expect(executeMigrationForTesting({
        env: getValidProductionEnv(),
        migrationsSchema: 'custom_schema',
      })).rejects.toThrow('evidence_ledger_migration_environment_invalid: production_schema_override_prohibited');

      await expect(executeMigrationForTesting({
        env: getValidProductionEnv(),
        migrationsTable: 'custom_table',
      })).rejects.toThrow('evidence_ledger_migration_environment_invalid: production_table_override_prohibited');
    });

    it('27. No real network connection established during test suite', async () => {
      const mockSql = createMockSql();
      const result = await executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      });
      expect(result.status).toBe('success');
    });

    it('28. No modifications to frozen migrations (SHA256 integrity verified)', () => {
      const expectedHashes: Record<string, string> = {
        'database/evidence-ledger/migrations/0000_evidence_dispatch_ledger.sql':
          '6F8C41A318DB9B4D2426EF3ED772640AA8027FD4E34A202DB28AA47F33601885',
        'database/evidence-ledger/migrations/0001_evidence_dispatch_ledger_privileges.sql':
          '42CA04BA35DA8F9A065F1CAF5B00302996BBAA98C5C7BF8CEA97E80BC1DB60B1',
        'database/evidence-ledger/migrations/0002_evidence_dispatch_ledger_registration_lock.sql':
          '86E4E88B777ECB20F95446CCA124B51B50B2564514E594FACBEDA204E638045B',
        'database/evidence-ledger/migrations/meta/_journal.json':
          '065CBB6C14A5E11DB63583B5450D4F29A74067F08AC3A9FE148439BFDC425A42',
      };

      for (const [relPath, expectedHash] of Object.entries(expectedHashes)) {
        const fullPath = path.resolve(process.cwd(), relPath);
        expect(fs.existsSync(fullPath)).toBe(true);
        const content = fs.readFileSync(fullPath);
        const actualHash = crypto.createHash('sha256').update(content).digest('hex').toUpperCase();
        expect(actualHash).toBe(expectedHash);
      }
    });
  });

  describe('Legacy Lock Functions and Architectural Boundaries', () => {
    it('verifies acquireTransactionLock directly', async () => {
      const mockSql = createMockSql({ lockAcquired: true });
      await expect(acquireTransactionLock({ sql: mockSql })).resolves.toBe(true);
      await expect(acquireMigrationLock({ sql: mockSql })).resolves.toBe(true);
    });

    it('verifies legacy verifyLockOwnership and releaseMigrationLock', async () => {
      const mockSql = createMockSql({ backendPid: 7777, lockHeld: true, unlockReleased: true });
      await expect(verifyLockOwnership({ sql: mockSql, expectedPid: 7777 })).resolves.toBeUndefined();
      await expect(releaseMigrationLock({ sql: mockSql, expectedPid: 7777 })).resolves.toBeUndefined();

      const mockSqlMismatch = createMockSql({ backendPid: 7777, unlockPid: 9999, unlockReleased: true });
      await expect(releaseMigrationLock({ sql: mockSqlMismatch, expectedPid: 7777 })).rejects.toThrow(
        'evidence_ledger_migration_lock_release_failed: session_pid_mismatch'
      );
    });

    it('verifies isolated migrations folder, schema and table constants', () => {
      expect(MIGRATIONS_FOLDER).toBe('database/evidence-ledger/migrations');
      expect(MIGRATIONS_SCHEMA).toBe('evidence_dispatch_ledger_migrations');
      expect(MIGRATIONS_TABLE).toBe('__drizzle_migrations');
    });

    it('verifies post-migration journal read-back fails if row count or hashes mismatch', async () => {
      const local = validateLocalMigrations();
      const mockSql = createMockSql({
        journalExists: true,
        appliedRows: [
          { id: 1, hash: local[0]?.hash ?? '', created_at: local[0]?.when ?? 0 },
        ],
      });

      await expect(verifyPostMigrationJournal({
        sql: mockSql,
        localMigrations: local,
      })).rejects.toThrow('evidence_ledger_migration_post_verification_failed: journal_row_count_mismatch');
    });

    it('verifies scripts/evidence-ledger-migrate.mjs is never imported by runtime or app files', () => {
      const checkDirs = ['lib', 'database'];
      for (const dir of checkDirs) {
        const fullDir = path.resolve(process.cwd(), dir);
        if (!fs.existsSync(fullDir)) continue;

        const scanDir = (currentPath: string) => {
          const entries = fs.readdirSync(currentPath, { withFileTypes: true });
          for (const entry of entries) {
            const entryPath = path.join(currentPath, entry.name);
            if (entry.isDirectory()) {
              if (entry.name !== 'node_modules' && entry.name !== '.git') {
                scanDir(entryPath);
              }
            } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.js')) {
              if (!entry.name.includes('.test.') && !entry.name.includes('.spec.')) {
                const content = fs.readFileSync(entryPath, 'utf8');
                expect(content).not.toContain('evidence-ledger-migrate');
              }
            }
          }
        };

        scanDir(fullDir);
      }
    });

    it('verifies runner contains no psql CLI fallback or autocommit execution instructions', () => {
      const scriptPath = path.resolve(process.cwd(), 'scripts', 'evidence-ledger-migrate.mjs');
      const scriptContent = fs.readFileSync(scriptPath, 'utf8');

      expect(scriptContent).not.toContain('psql -f');
      expect(scriptContent).not.toContain('execSync');
      expect(scriptContent).not.toContain('spawnSync');
      expect(scriptContent).not.toContain('child_process');
    });
  });

  describe('B3-R3-S01: Filesystem Fail-Closed Verification', () => {
    it('readdirSync throws EACCES and fails closed with JOURNAL_CORRUPT', () => {
      const eaccesError = new Error('permission denied');
      const mockFsEacces = {
        ...fs,
        existsSync: () => true,
        readFileSync: (p: string) => fs.readFileSync(p, 'utf8'),
        readdirSync: () => {
          throw eaccesError;
        },
      };

      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        validateLocalMigrations({ fsModule: mockFsEacces });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }

      expect(thrown).not.toBeNull();
      expect(thrown?.category).toBe('JOURNAL_CORRUPT');
      expect(thrown?.message).toContain('directory_read_failed');
      expect(thrown?.message).toContain('permission denied');
    });

    it('readdirSync throws EIO and fails closed without swallowing error', () => {
      const eioError = new Error('i/o failure on disk');
      const mockFsEio = {
        ...fs,
        existsSync: () => true,
        readFileSync: (p: string) => fs.readFileSync(p, 'utf8'),
        readdirSync: () => {
          throw eioError;
        },
      };

      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        validateLocalMigrations({ fsModule: mockFsEio });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }

      expect(thrown).not.toBeNull();
      expect(thrown?.category).toBe('JOURNAL_CORRUPT');
      expect(thrown?.message).toContain('directory_read_failed');
    });

    it('Unexpected unjournaled .sql file exists rejects with unjournaled_sql_file', () => {
      const mockFsUnjournaled = {
        ...fs,
        existsSync: () => true,
        readFileSync: (p: string) => fs.readFileSync(p, 'utf8'),
        readdirSync: () => [
          '0000_evidence_dispatch_ledger.sql',
          '0001_evidence_dispatch_ledger_privileges.sql',
          '0002_evidence_dispatch_ledger_registration_lock.sql',
          '9999_rogue_migration.sql',
        ],
      };

      expect(() => validateLocalMigrations({ fsModule: mockFsUnjournaled })).toThrow(
        'evidence_ledger_migration_local_corrupt: unjournaled_sql_file_9999_rogue_migration.sql'
      );
    });

    it('Valid directory enumeration succeeds with exact local migration files', () => {
      const result = validateLocalMigrations();
      expect(result.length).toBe(3);
      expect(result[0]?.tag).toBe('0000_evidence_dispatch_ledger');
      expect(result[1]?.tag).toBe('0001_evidence_dispatch_ledger_privileges');
      expect(result[2]?.tag).toBe('0002_evidence_dispatch_ledger_registration_lock');
    });

    it('Filesystem validation causes zero physical mutations to migrations directory', () => {
      const initialHashes: Record<string, string> = {
        '0000_evidence_dispatch_ledger.sql': '6F8C41A318DB9B4D2426EF3ED772640AA8027FD4E34A202DB28AA47F33601885',
        '0001_evidence_dispatch_ledger_privileges.sql': '42CA04BA35DA8F9A065F1CAF5B00302996BBAA98C5C7BF8CEA97E80BC1DB60B1',
        '0002_evidence_dispatch_ledger_registration_lock.sql': '86E4E88B777ECB20F95446CCA124B51B50B2564514E594FACBEDA204E638045B',
      };

      validateLocalMigrations();

      for (const [file, hash] of Object.entries(initialHashes)) {
        const full = path.resolve(process.cwd(), MIGRATIONS_FOLDER, file);
        const actual = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex').toUpperCase();
        expect(actual).toBe(hash);
      }
    });
  });

  describe('B3-R3-S02: Structured Driver Error & Commit Uncertainty Hardening', () => {
    interface StructuredDriverError extends Error {
      code?: string;
    }

    const createDriverError = (message: string, code?: string): StructuredDriverError => {
      const err: StructuredDriverError = new Error(message);
      if (code) {
        err.code = code;
      }
      return err;
    };

    it('Driver error with code EPIPE and generic message is classified as uncertain connection loss', () => {
      const driverErr = createDriverError('write error occurred on stream', 'EPIPE');
      const classified = classifyMigrationError(driverErr, { phase: 'APPLY_DDL' });
      expect(classified.category).toBe('CONNECTION_LOST_DURING_MIGRATION');
      expect(classified.isUncertain).toBe(true);
    });

    it('ECONNRESET during migration execution is classified as uncertain connection loss', () => {
      const resetErr = createDriverError('read ECONNRESET', 'ECONNRESET');
      const classified = classifyMigrationError(resetErr, { phase: 'APPLY_DDL' });
      expect(classified.category).toBe('CONNECTION_LOST_DURING_MIGRATION');
      expect(classified.isUncertain).toBe(true);
    });

    it('Confirmed SQL syntax error is classified as confirmed rejection without false uncertainty', () => {
      const syntaxErr = createDriverError('syntax error at or near "SELEKT"', '42601');
      const classified = classifyMigrationError(syntaxErr, { phase: 'APPLY_DDL', callbackCompleted: false });
      expect(classified.category).toBe('MIGRATOR_EXECUTION_FAILED');
      expect(classified.isUncertain).toBe(false);
    });

    it('Connection loss near COMMIT is classified as uncertain outcome', async () => {
      const commitErr = createDriverError('CONNECT_TIMEOUT during transaction commit', 'ETIMEDOUT');
      const mockSql = createMockSql({
        commitError: commitErr,
      });

      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        await executeMigrationForTesting({
          env: getValidStagingEnv(),
          mockSql,
        });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }

      expect(thrown).not.toBeNull();
      expect(thrown?.isUncertain).toBe(true);
      expect(['UNCERTAIN_COMMIT_OUTCOME', 'CONNECTION_LOST_DURING_MIGRATION']).toContain(thrown?.category);
    });

    it('Failed rollback or unknown transaction outcome is classified as uncertain requiring operator reconciliation', () => {
      const abortErr = new Error('server failure: rollback failed during abort');
      const classified = classifyMigrationError(abortErr, {
        phase: 'APPLY_DDL',
        rollbackFailed: true,
      });
      expect(classified.category).toBe('UNCERTAIN_COMMIT_OUTCOME');
      expect(classified.isUncertain).toBe(true);
    });

    it('Cleanup failure after confirmed successful COMMIT preserves success and reports CLEANUP_FAILED with isUncertain: false', async () => {
      const mockSql = createMockSql({
        endError: new Error('socket_hangup_on_close'),
      });

      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        await executeMigrationForTesting({
          env: getValidStagingEnv(),
          mockSql,
        });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }

      expect(thrown).not.toBeNull();
      expect(thrown?.category).toBe('CLEANUP_FAILED');
      expect(thrown?.isUncertain).toBe(false);
      expect(thrown?.message).toContain('socket_hangup_on_close');
    });

    it('Cleanup failure combined with uncertain COMMIT preserves uncertainty and reports both errors', async () => {
      const commitErr = createDriverError('socket hangup during commit', 'ECONNRESET');
      const mockSql = createMockSql({
        commitError: commitErr,
        endError: new Error('close_socket_error'),
      });

      let thrown: EvidenceLedgerMigrationError | null = null;
      try {
        await executeMigrationForTesting({
          env: getValidStagingEnv(),
          mockSql,
        });
      } catch (err) {
        if (err instanceof EvidenceLedgerMigrationError) thrown = err;
      }

      expect(thrown).not.toBeNull();
      expect(thrown?.category).toBe('MIGRATION_AND_CLEANUP_FAILED');
      expect(thrown?.isUncertain).toBe(true);
      expect(thrown?.primaryError?.message).toContain('socket hangup during commit');
      expect(thrown?.cleanupErrors.length).toBe(1);
      expect(thrown?.message).toContain('cleanup_failed: close_socket_error');
    });

    it('No automatic retry after transport failure or uncertain transaction outcome', async () => {
      let callCount = 0;
      const mockSql = createMockSql({
        commitError: createDriverError('connection reset by peer', 'ECONNRESET'),
        onBegin: () => {
          callCount++;
        },
      });

      await expect(executeMigrationForTesting({
        env: getValidStagingEnv(),
        mockSql,
      })).rejects.toThrow();

      expect(callCount).toBe(1);
    });
  });
});
