import postgres from 'postgres';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_FOLDER = 'database/evidence-ledger/migrations';
export const MIGRATIONS_SCHEMA = 'evidence_dispatch_ledger_migrations';
export const MIGRATIONS_TABLE = '__drizzle_migrations';
export const MIGRATION_LOCK_KEY_1 = 1163282756; // 0x45564944 ('EVID')
export const MIGRATION_LOCK_KEY_2 = 1279607879; // 0x4C454447 ('LEDG')

/**
 * Structured migration error carrying classification, uncertainty status,
 * primary failure, and any cleanup errors.
 */
export class EvidenceLedgerMigrationError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'EvidenceLedgerMigrationError';
    this.category = options.category || 'MIGRATION_ERROR';
    this.isUncertain = Boolean(options.isUncertain);
    this.primaryError = options.primaryError || null;
    this.cleanupErrors = options.cleanupErrors || [];
  }
}

/**
 * Strips URLs, passwords, tokens, and certificate contents from error text.
 * Never logs credentials or secrets to output streams.
 */
export function sanitizeErrorMessage(message, env = {}) {
  if (!message || typeof message !== 'string') {
    return 'unknown_error';
  }

  let sanitized = message;

  // Redact PostgreSQL URLs: postgres(ql)://[user]:[pass]@[host]...
  sanitized = sanitized.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, '[REDACTED_DATABASE_URL]');

  // Redact passwords in connection strings or parameter text
  sanitized = sanitized.replace(/:([^:@/]+)@/g, ':[REDACTED_PASSWORD]@');
  sanitized = sanitized.replace(/(password|passwd|pwd)\s*=\s*['"]?[^\s'";]+['"]?/gi, '$1=[REDACTED]');

  // Redact PEM certificates
  sanitized = sanitized.replace(/-----BEGIN[ A-Z_-]+-----[\s\S]*?-----END[ A-Z_-]+-----/g, '[REDACTED_CERTIFICATE]');

  // Redact specific values from env if present
  if (env && typeof env === 'object') {
    const sensitiveKeys = [
      'EVIDENCE_LEDGER_MIGRATION_DATABASE_URL',
      'EVIDENCE_LEDGER_DATABASE_URL',
      'DATABASE_API_URL',
      'DATABASE_WORKER_URL',
      'DATABASE_MIGRATION_URL',
      'EVIDENCE_LEDGER_MIGRATION_SSL_CA',
    ];
    for (const key of sensitiveKeys) {
      const val = env[key];
      if (val && typeof val === 'string' && val.length > 5) {
        sanitized = sanitized.split(val).join('[REDACTED]');
      }
    }
  }

  return sanitized;
}

/**
 * Validates the migration environment variables against strict security and isolation rules.
 * Never logs credentials, database passwords, or certificate material.
 */
export function validateEnvironment(env) {
  if (!env || typeof env !== 'object') {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: missing_environment', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  const targetEnv = env.EVIDENCE_LEDGER_TARGET_ENV;
  if (!targetEnv || (targetEnv !== 'staging' && targetEnv !== 'production')) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: target_env_required', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  if (targetEnv === 'production') {
    const confirm = env.EVIDENCE_LEDGER_PRODUCTION_CONFIRM;
    if (confirm !== 'APPLY_EVIDENCE_LEDGER_PRODUCTION_MIGRATIONS') {
      throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: production_confirmation_required', {
        category: 'CONFIGURATION_ERROR',
      });
    }
  } else if (targetEnv === 'staging') {
    if (env.EVIDENCE_LEDGER_PRODUCTION_CONFIRM) {
      throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: staging_rejects_production_confirmation', {
        category: 'CONFIGURATION_ERROR',
      });
    }
  }

  const migrationUrl = env.EVIDENCE_LEDGER_MIGRATION_DATABASE_URL;
  if (!migrationUrl || typeof migrationUrl !== 'string' || migrationUrl.trim() === '') {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: missing_migration_url', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  const trimmedUrl = migrationUrl.trim();
  let parsedUrl;
  try {
    parsedUrl = new URL(trimmedUrl);
  } catch {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: invalid_migration_url', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  if (parsedUrl.protocol !== 'postgres:' && parsedUrl.protocol !== 'postgresql:') {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: non_postgresql_protocol', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  if (!parsedUrl.hostname || parsedUrl.hostname.includes(',')) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: invalid_or_multihost_hostname', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  const urlDbName = parsedUrl.pathname ? parsedUrl.pathname.replace(/^\//, '') : '';
  if (!urlDbName || urlDbName.includes('/')) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: missing_or_invalid_database_name', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  if (!parsedUrl.username) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: missing_username', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  if (!parsedUrl.password) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: missing_password', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  if (parsedUrl.search !== '' || parsedUrl.hash !== '') {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: disallowed_url_parameters_or_fragments', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  const allowedHost = env.EVIDENCE_LEDGER_MIGRATION_ALLOWED_HOST;
  if (!allowedHost || typeof allowedHost !== 'string' || allowedHost.trim() === '' || parsedUrl.hostname !== allowedHost.trim()) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: host_mismatch', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  const rawAllowedPort = env.EVIDENCE_LEDGER_MIGRATION_ALLOWED_PORT;
  if (
    typeof rawAllowedPort !== 'string' ||
    !/^[1-9]\d*$/.test(rawAllowedPort)
  ) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: missing_or_invalid_allowed_port', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  const parsedAllowedPort = parseInt(rawAllowedPort, 10);
  if (parsedAllowedPort < 1 || parsedAllowedPort > 65535) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: missing_or_invalid_allowed_port', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  // Extract raw authority from trimmedUrl to prevent WHATWG normalization concealing noncanonical port
  const schemeEnd = trimmedUrl.indexOf('://');
  if (schemeEnd === -1) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: invalid_migration_url', {
      category: 'CONFIGURATION_ERROR',
    });
  }
  const afterScheme = schemeEnd + 3;
  const pathStart = trimmedUrl.indexOf('/', afterScheme);
  const rawAuthority = pathStart === -1 ? trimmedUrl.slice(afterScheme) : trimmedUrl.slice(afterScheme, pathStart);

  const atIndex = rawAuthority.lastIndexOf('@');
  if (atIndex === -1) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: invalid_migration_url', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  const rawHostPort = rawAuthority.slice(atIndex + 1);
  const bracketIndex = rawHostPort.lastIndexOf(']');
  const colonIndex = rawHostPort.lastIndexOf(':');
  const hasExplicitPort = colonIndex !== -1 && colonIndex > bracketIndex;
  const rawUrlPort = hasExplicitPort ? rawHostPort.slice(colonIndex + 1) : null;

  if (
    !rawUrlPort ||
    !/^[1-9]\d*$/.test(rawUrlPort) ||
    rawUrlPort !== rawAllowedPort ||
    parsedUrl.port !== rawAllowedPort
  ) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: port_mismatch', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  const expectedDb = env.EVIDENCE_LEDGER_MIGRATION_DATABASE;
  if (!expectedDb || typeof expectedDb !== 'string' || expectedDb.trim() === '' || urlDbName !== expectedDb.trim()) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: database_mismatch', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  // Runtime and shared URL separation checks
  if (env.EVIDENCE_LEDGER_DATABASE_URL && env.EVIDENCE_LEDGER_DATABASE_URL === trimmedUrl) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: runtime_url_substitution_prohibited', {
      category: 'CONFIGURATION_ERROR',
    });
  }
  if (env.DATABASE_API_URL && env.DATABASE_API_URL === trimmedUrl) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: runtime_url_substitution_prohibited', {
      category: 'CONFIGURATION_ERROR',
    });
  }
  if (env.DATABASE_WORKER_URL && env.DATABASE_WORKER_URL === trimmedUrl) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: runtime_url_substitution_prohibited', {
      category: 'CONFIGURATION_ERROR',
    });
  }
  if (env.DATABASE_MIGRATION_URL && env.DATABASE_MIGRATION_URL === trimmedUrl) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: runtime_url_substitution_prohibited', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  // Administrative TLS policy
  const sslMode = env.EVIDENCE_LEDGER_MIGRATION_SSL_MODE;
  if (!sslMode || (sslMode !== 'verify-full' && sslMode !== 'require')) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: unsupported_ssl_mode', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  const rawCa = env.EVIDENCE_LEDGER_MIGRATION_SSL_CA;
  if (!rawCa || typeof rawCa !== 'string' || rawCa.trim() === '') {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: missing_ssl_ca', {
      category: 'CONFIGURATION_ERROR',
    });
  }

  const trimmedCa = rawCa.trim();
  let caPem;
  if (trimmedCa.includes('-----BEGIN CERTIFICATE-----')) {
    caPem = trimmedCa;
  } else {
    if (!fs.existsSync(trimmedCa)) {
      throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: ssl_ca_file_not_found', {
        category: 'CONFIGURATION_ERROR',
      });
    }
    try {
      caPem = fs.readFileSync(trimmedCa, 'utf8').trim();
    } catch {
      throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: ssl_ca_file_unreadable', {
        category: 'CONFIGURATION_ERROR',
      });
    }
    if (!caPem.includes('-----BEGIN CERTIFICATE-----')) {
      throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: invalid_ssl_ca_pem', {
        category: 'CONFIGURATION_ERROR',
      });
    }
  }

  const rawServername = env.EVIDENCE_LEDGER_MIGRATION_SSL_SERVERNAME;
  let servername;
  if (rawServername !== undefined) {
    const trimmed = rawServername.trim();
    if (trimmed.length === 0 || /\s/.test(trimmed)) {
      throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: invalid_ssl_servername', {
        category: 'CONFIGURATION_ERROR',
      });
    }
    servername = trimmed;
  }

  const sslConfig = {
    rejectUnauthorized: true,
    ca: caPem,
    ...(servername ? { servername } : {}),
  };

  return {
    targetEnv,
    migrationUrl: trimmedUrl,
    allowedHost: parsedUrl.hostname,
    allowedPort: parsedAllowedPort,
    dbName: urlDbName,
    sslConfig,
  };
}

/**
 * Validates local migrations folder and meta/_journal.json integrity.
 * Reproduces installed Drizzle migration reader semantics.
 */
export function validateLocalMigrations({
  migrationsFolder = MIGRATIONS_FOLDER,
  fsModule = fs,
} = {}) {
  const journalPath = path.join(migrationsFolder, 'meta', '_journal.json');
  if (!fsModule.existsSync(journalPath)) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_local_corrupt: missing_journal_file', {
      category: 'JOURNAL_CORRUPT',
    });
  }

  let journal;
  try {
    const raw = fsModule.readFileSync(journalPath, 'utf8');
    journal = JSON.parse(raw);
  } catch {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_local_corrupt: unparseable_journal_json', {
      category: 'JOURNAL_CORRUPT',
    });
  }

  if (!journal || !Array.isArray(journal.entries) || journal.entries.length === 0) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_local_corrupt: empty_or_invalid_journal_entries', {
      category: 'JOURNAL_CORRUPT',
    });
  }

  const entries = journal.entries;
  const validated = [];
  const journalTags = new Set();
  let previousWhen = -1;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry !== 'object') {
      throw new EvidenceLedgerMigrationError(`evidence_ledger_migration_local_corrupt: invalid_entry_at_idx_${i}`, {
        category: 'JOURNAL_CORRUPT',
      });
    }
    if (entry.idx !== i) {
      throw new EvidenceLedgerMigrationError(`evidence_ledger_migration_local_corrupt: non_contiguous_index_at_${i}`, {
        category: 'JOURNAL_CORRUPT',
      });
    }
    if (typeof entry.when !== 'number' || entry.when <= previousWhen) {
      throw new EvidenceLedgerMigrationError(`evidence_ledger_migration_local_corrupt: non_increasing_timestamp_at_idx_${i}`, {
        category: 'JOURNAL_CORRUPT',
      });
    }
    previousWhen = entry.when;

    if (!entry.tag || typeof entry.tag !== 'string' || journalTags.has(entry.tag)) {
      throw new EvidenceLedgerMigrationError(`evidence_ledger_migration_local_corrupt: invalid_or_duplicate_tag_at_idx_${i}`, {
        category: 'JOURNAL_CORRUPT',
      });
    }

    journalTags.add(entry.tag);
    const sqlPath = path.join(migrationsFolder, `${entry.tag}.sql`);
    if (!fsModule.existsSync(sqlPath)) {
      throw new EvidenceLedgerMigrationError(`evidence_ledger_migration_local_corrupt: missing_sql_file_${entry.tag}`, {
        category: 'JOURNAL_CORRUPT',
      });
    }

    let fileContent;
    try {
      fileContent = fsModule.readFileSync(sqlPath, 'utf8');
    } catch {
      throw new EvidenceLedgerMigrationError(`evidence_ledger_migration_local_corrupt: unreadable_sql_file_${entry.tag}`, {
        category: 'JOURNAL_CORRUPT',
      });
    }

    if (fileContent.trim().length === 0) {
      throw new EvidenceLedgerMigrationError(`evidence_ledger_migration_local_corrupt: empty_sql_file_${entry.tag}`, {
        category: 'JOURNAL_CORRUPT',
      });
    }

    const hash = crypto.createHash('sha256').update(fileContent).digest('hex');
    const statements = fileContent.split('--> statement-breakpoint');

    validated.push({
      idx: entry.idx,
      tag: entry.tag,
      when: entry.when,
      sqlPath,
      hash,
      statements,
    });
  }

  try {
    const files = fsModule.readdirSync(migrationsFolder);
    for (const f of files) {
      if (typeof f === 'string' && f.endsWith('.sql')) {
        const tag = f.slice(0, -4);
        if (!journalTags.has(tag)) {
          throw new EvidenceLedgerMigrationError(`evidence_ledger_migration_local_corrupt: unjournaled_sql_file_${f}`, {
            category: 'JOURNAL_CORRUPT',
          });
        }
      }
    }
  } catch (err) {
    if (err instanceof EvidenceLedgerMigrationError) {
      throw err;
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    const sanitized = sanitizeErrorMessage(rawMsg);
    throw new EvidenceLedgerMigrationError(
      `evidence_ledger_migration_local_corrupt: directory_read_failed: ${sanitized}`,
      {
        category: 'JOURNAL_CORRUPT',
        primaryError: err instanceof Error ? err : null,
      }
    );
  }

  return validated;
}

/**
 * Acquires a transaction-scoped advisory lock as the very first query inside tx.
 * pg_try_advisory_xact_lock(1163282756, 1279607879).
 * Fails closed immediately on contention without retries or theft.
 * Released automatically upon transaction completion.
 */
export async function acquireTransactionLock({ sql }) {
  const lockRows = await sql`
    SELECT pg_try_advisory_xact_lock(${MIGRATION_LOCK_KEY_1}, ${MIGRATION_LOCK_KEY_2}) AS acquired
  `;

  if (!lockRows || !lockRows[0] || lockRows[0].acquired !== true) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_concurrency_conflict: migration_lock_unavailable', {
      category: 'CONCURRENCY_CONFLICT',
    });
  }

  return true;
}

export const acquireMigrationLock = acquireTransactionLock;

/**
 * Validates that the connected PostgreSQL identity is an administrative superuser.
 * Fails closed if the role is non-login, not a superuser, or a restricted runtime role.
 */
export async function validateAdministrativeIdentity({ sql, expectedDbName }) {
  const dbRows = await sql`SELECT current_database() AS db_name`;
  if (!dbRows || !dbRows[0] || dbRows[0].db_name !== expectedDbName) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_preflight_failed: database_mismatch', {
      category: 'PREFLIGHT_FAILED',
    });
  }

  const roleRows = await sql`
    SELECT rolname, rolsuper, rolcanlogin
    FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER
  `;
  if (!roleRows || !roleRows[0]) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_preflight_failed: current_user_not_found', {
      category: 'PREFLIGHT_FAILED',
    });
  }

  const role = roleRows[0];
  if (role.rolcanlogin !== true) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_preflight_failed: role_cannot_login', {
      category: 'PREFLIGHT_FAILED',
    });
  }
  if (role.rolsuper !== true) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_preflight_failed: superuser_required', {
      category: 'PREFLIGHT_FAILED',
    });
  }

  const restrictedRoles = new Set([
    'evidence_ledger_owner',
    'evidence_ledger_runtime',
    'evidence_ledger_settlement',
  ]);
  if (restrictedRoles.has(role.rolname)) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_preflight_failed: restricted_runtime_role_prohibited', {
      category: 'PREFLIGHT_FAILED',
    });
  }
}

/**
 * Inspects existing database catalog state to ensure we do not bootstrap migration 0000
 * on a database that already contains partial or orphaned ledger objects without a journal.
 */
export async function inspectExistingLedgerState({ sql }) {
  const schemaRow = await sql`
    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'evidence_dispatch_ledger'
    ) AS schema_exists
  `;
  const schemaExists = Boolean(schemaRow && schemaRow[0] && schemaRow[0].schema_exists);

  const tableRows = await sql`
    SELECT c.relname
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'evidence_dispatch_ledger'
      AND c.relkind IN ('r', 'v', 'm', 'p')
  `;
  const tableCount = tableRows ? tableRows.length : 0;

  const procRows = await sql`
    SELECT p.proname
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'evidence_dispatch_ledger'
  `;
  const procCount = procRows ? procRows.length : 0;

  const roleRows = await sql`
    SELECT rolname
    FROM pg_catalog.pg_roles
    WHERE rolname IN (
      'evidence_ledger_owner',
      'evidence_ledger_runtime',
      'evidence_ledger_settlement'
    )
  `;
  const roleCount = roleRows ? roleRows.length : 0;

  const journalRow = await sql`
    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'evidence_dispatch_ledger_migrations'
        AND c.relname = '__drizzle_migrations'
        AND c.relkind = 'r'
    ) AS journal_exists
  `;
  const journalExists = Boolean(journalRow && journalRow[0] && journalRow[0].journal_exists);

  const hasAnyLedgerObjects = schemaExists || tableCount > 0 || procCount > 0 || roleCount > 0;

  return {
    schemaExists,
    tableCount,
    procCount,
    roleCount,
    journalExists,
    hasAnyLedgerObjects,
  };
}

/**
 * Verifies that previously applied migration history matches local files and hashes.
 * Rejects inconsistent state (e.g. existing ledger objects with missing journal).
 */
export async function validateHistoricalJournalIntegrity({
  sql,
  localMigrations,
  ledgerState,
}) {
  const state = ledgerState || (await inspectExistingLedgerState({ sql }));

  if (!state.journalExists) {
    if (state.hasAnyLedgerObjects) {
      throw new EvidenceLedgerMigrationError(
        'evidence_ledger_migration_inconsistent_state: existing_ledger_objects_with_missing_journal',
        { category: 'INCONSISTENT_STATE' }
      );
    }
    return {
      status: 'uninitialized',
      appliedCount: 0,
      pendingCount: localMigrations.length,
    };
  }

  const rows = await sql`
    SELECT id, hash, created_at
    FROM evidence_dispatch_ledger_migrations.__drizzle_migrations
    ORDER BY created_at ASC, id ASC
  `;

  if (!rows || rows.length === 0) {
    if (state.hasAnyLedgerObjects) {
      throw new EvidenceLedgerMigrationError(
        'evidence_ledger_migration_inconsistent_state: existing_ledger_objects_with_empty_journal',
        { category: 'INCONSISTENT_STATE' }
      );
    }
    return {
      status: 'uninitialized',
      appliedCount: 0,
      pendingCount: localMigrations.length,
    };
  }

  if (rows.length > localMigrations.length) {
    throw new EvidenceLedgerMigrationError(
      'evidence_ledger_migration_history_corrupt: unexpected_applied_migrations_exceed_local',
      { category: 'HISTORY_CORRUPT' }
    );
  }

  let previousCreatedAt = -1;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const local = localMigrations[i];

    const rowCreatedAt = Number(row.created_at);
    if (rowCreatedAt <= previousCreatedAt) {
      throw new EvidenceLedgerMigrationError(
        `evidence_ledger_migration_history_corrupt: non_increasing_created_at_at_idx_${i}`,
        { category: 'HISTORY_CORRUPT' }
      );
    }
    previousCreatedAt = rowCreatedAt;

    if (rowCreatedAt !== local.when) {
      throw new EvidenceLedgerMigrationError(
        `evidence_ledger_migration_history_corrupt: timestamp_mismatch_at_idx_${local.idx}`,
        { category: 'HISTORY_CORRUPT' }
      );
    }

    if (typeof row.hash !== 'string' || row.hash.toLowerCase() !== local.hash.toLowerCase()) {
      throw new EvidenceLedgerMigrationError(
        `evidence_ledger_migration_history_corrupt: hash_mismatch_at_idx_${local.idx}`,
        { category: 'HISTORY_CORRUPT' }
      );
    }
  }

  if (rows.length === localMigrations.length) {
    return {
      status: 'fully_migrated',
      appliedCount: rows.length,
      pendingCount: 0,
    };
  }

  return {
    status: 'partially_migrated',
    appliedCount: rows.length,
    pendingCount: localMigrations.length - rows.length,
  };
}

/**
 * Re-reads the journal to confirm that all migrations were written and accurately recorded.
 */
export async function verifyPostMigrationJournal({ sql, localMigrations }) {
  const rows = await sql`
    SELECT id, hash, created_at
    FROM evidence_dispatch_ledger_migrations.__drizzle_migrations
    ORDER BY created_at ASC, id ASC
  `;

  if (!rows || rows.length !== localMigrations.length) {
    throw new EvidenceLedgerMigrationError(
      'evidence_ledger_migration_post_verification_failed: journal_row_count_mismatch',
      { category: 'POST_VERIFICATION_FAILED', isUncertain: false }
    );
  }

  for (let i = 0; i < localMigrations.length; i++) {
    const row = rows[i];
    const local = localMigrations[i];

    if (Number(row.created_at) !== local.when) {
      throw new EvidenceLedgerMigrationError(
        `evidence_ledger_migration_post_verification_failed: timestamp_mismatch_at_idx_${local.idx}`,
        { category: 'POST_VERIFICATION_FAILED', isUncertain: false }
      );
    }

    if (typeof row.hash !== 'string' || row.hash.toLowerCase() !== local.hash.toLowerCase()) {
      throw new EvidenceLedgerMigrationError(
        `evidence_ledger_migration_post_verification_failed: hash_mismatch_at_idx_${local.idx}`,
        { category: 'POST_VERIFICATION_FAILED', isUncertain: false }
      );
    }
  }
}

/**
 * Legacy session-level helpers preserved for compatibility.
 */
export async function verifyLockOwnership({ sql, expectedPid }) {
  const lockRows = await sql`
    SELECT pg_backend_pid() AS current_pid,
           EXISTS (
             SELECT 1
             FROM pg_catalog.pg_locks
             WHERE locktype = 'advisory'
               AND classid = ${MIGRATION_LOCK_KEY_1}
               AND objid = ${MIGRATION_LOCK_KEY_2}
               AND pid = pg_backend_pid()
               AND granted = true
           ) AS lock_held
  `;

  if (!lockRows || !lockRows[0]) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_lock_lost: cannot_query_pg_locks', {
      category: 'LOCK_LOST_BEFORE_MIGRATION',
      isUncertain: false,
    });
  }

  const currentPid = Number(lockRows[0].current_pid);
  if (currentPid !== expectedPid) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_lock_ownership_lost: connection_switched', {
      category: 'LOCK_OWNERSHIP_LOST',
      isUncertain: false,
    });
  }

  if (lockRows[0].lock_held !== true) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_lock_lost_before_migration: advisory_lock_not_held', {
      category: 'LOCK_LOST_BEFORE_MIGRATION',
      isUncertain: false,
    });
  }
}

export async function releaseMigrationLock({ sql, expectedPid }) {
  const unlockRows = await sql`
    SELECT pg_backend_pid() AS pid,
           pg_advisory_unlock(${MIGRATION_LOCK_KEY_1}, ${MIGRATION_LOCK_KEY_2}) AS released
  `;

  if (!unlockRows || !unlockRows[0]) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_lock_release_failed: query_returned_no_rows', {
      category: 'LOCK_RELEASE_FAILED',
    });
  }

  const currentPid = Number(unlockRows[0].pid);
  if (currentPid !== expectedPid) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_lock_release_failed: session_pid_mismatch', {
      category: 'LOCK_RELEASE_FAILED',
    });
  }

  if (unlockRows[0].released !== true) {
    throw new EvidenceLedgerMigrationError('evidence_ledger_migration_lock_release_failed: lock_was_not_held', {
      category: 'LOCK_RELEASE_FAILED',
    });
  }
}

/**
 * Classifies an error into specific migration error categories and uncertainty states.
 * Inspects structured driver error codes (EPIPE, ECONNRESET, ETIMEDOUT, 08xxx, 57Pxx)
 * and execution phase observation to distinguish confirmed SQL rejections from uncertain outcomes.
 */
export function classifyMigrationError(err, context = {}) {
  if (err instanceof EvidenceLedgerMigrationError) {
    return err;
  }

  const phase = typeof context === 'string' ? context : (context.phase || 'TRANSACTION');
  const callbackCompleted = typeof context === 'object' ? Boolean(context.callbackCompleted) : (phase === 'COMMITTING' || phase === 'commit');
  const rollbackFailed = typeof context === 'object' ? Boolean(context.rollbackFailed) : false;

  const rawMessage = err instanceof Error ? err.message : String(err);
  const code = (err && typeof err === 'object' && err.code) ? String(err.code).toUpperCase() : '';

  const isTransportCode = [
    'EPIPE',
    'ECONNRESET',
    'ETIMEDOUT',
    'ECONNREFUSED',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'EAI_AGAIN',
    'ENOTFOUND',
    'ERR_STREAM_DESTROYED',
    'ERR_SOCKET_CLOSED',
    'UND_ERR_SOCKET',
  ].includes(code) || code.startsWith('08') || code.startsWith('57P');

  const isConnectionLoss = isTransportCode || /connection|closed|timeout|econnreset|destroy|socket|epipe|reset by peer/i.test(rawMessage);
  const isCommitFailure = callbackCompleted || phase === 'COMMITTING' || phase === 'commit' || /commit/i.test(rawMessage);
  const isRollbackFailure = rollbackFailed || /rollback.*fail|failed.*rollback/i.test(rawMessage);

  if (isCommitFailure) {
    return new EvidenceLedgerMigrationError(rawMessage, {
      category: isConnectionLoss ? 'CONNECTION_LOST_DURING_MIGRATION' : 'UNCERTAIN_COMMIT_OUTCOME',
      isUncertain: true,
      primaryError: err instanceof Error ? err : null,
    });
  }

  if (isRollbackFailure) {
    return new EvidenceLedgerMigrationError(rawMessage, {
      category: 'UNCERTAIN_COMMIT_OUTCOME',
      isUncertain: true,
      primaryError: err instanceof Error ? err : null,
    });
  }

  if (isConnectionLoss) {
    return new EvidenceLedgerMigrationError(rawMessage, {
      category: 'CONNECTION_LOST_DURING_MIGRATION',
      isUncertain: true,
      primaryError: err instanceof Error ? err : null,
    });
  }

  return new EvidenceLedgerMigrationError(rawMessage, {
    category: 'MIGRATOR_EXECUTION_FAILED',
    isUncertain: false,
    primaryError: err instanceof Error ? err : null,
  });
}

/**
 * Executes migration orchestration inside a single-connection transaction using sql.begin().
 * Strictly prevents mock override when target is production.
 */
export async function executeMigrationInternal({
  env,
  mockSql,
  mockMigrator,
  mockFs,
  migrationsFolder = MIGRATIONS_FOLDER,
  migrationsSchema = MIGRATIONS_SCHEMA,
  migrationsTable = MIGRATIONS_TABLE,
  isTest = false,
}) {
  const validatedEnv = validateEnvironment(env);

  // Security barrier: production execution strictly prohibits mock overrides or folder/schema changes
  if (validatedEnv.targetEnv === 'production') {
    if (mockSql || mockMigrator || mockFs || isTest) {
      throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: production_target_prohibits_mock_dependencies', {
        category: 'CONFIGURATION_ERROR',
      });
    }
    if (migrationsFolder !== MIGRATIONS_FOLDER) {
      throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: production_folder_override_prohibited', {
        category: 'CONFIGURATION_ERROR',
      });
    }
    if (migrationsSchema !== MIGRATIONS_SCHEMA) {
      throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: production_schema_override_prohibited', {
        category: 'CONFIGURATION_ERROR',
      });
    }
    if (migrationsTable !== MIGRATIONS_TABLE) {
      throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: production_table_override_prohibited', {
        category: 'CONFIGURATION_ERROR',
      });
    }
  }

  const localMigrations = validateLocalMigrations({
    migrationsFolder,
    fsModule: mockFs || fs,
  });

  const sql = mockSql || postgres(validatedEnv.migrationUrl, {
    max: 1,
    prepare: false,
    ssl: validatedEnv.sslConfig,
    connect_timeout: 5,
  });

  let primaryError = null;
  const cleanupErrors = [];
  let migrationResult = null;
  let currentPhase = 'INITIALIZING';
  let callbackCompleted = false;

  try {
    migrationResult = await sql.begin(async (tx) => {
      // 1. Transaction-scoped advisory lock MUST be first database statement inside tx
      currentPhase = 'ACQUIRE_LOCK';
      await acquireTransactionLock({ sql: tx });

      // 2. Validate administrative identity
      currentPhase = 'VALIDATE_IDENTITY';
      await validateAdministrativeIdentity({
        sql: tx,
        expectedDbName: validatedEnv.dbName,
      });

      // 3. Inspect existing ledger state
      currentPhase = 'INSPECT_STATE';
      const ledgerState = await inspectExistingLedgerState({ sql: tx });

      // 4. Validate historical journal
      const journalState = await validateHistoricalJournalIntegrity({
        sql: tx,
        localMigrations,
        ledgerState,
      });

      if (journalState.status === 'fully_migrated') {
        currentPhase = 'PRE_COMMIT_VERIFY';
        await verifyPostMigrationJournal({
          sql: tx,
          localMigrations,
        });
        callbackCompleted = true;
        currentPhase = 'COMMITTING';
        return {
          status: 'already_up_to_date',
          appliedCount: journalState.appliedCount,
          pendingCount: 0,
        };
      }

      // 5. Initialize isolated migration metadata schema and table inside tx
      currentPhase = 'BOOTSTRAP_METADATA';
      await tx`CREATE SCHEMA IF NOT EXISTS evidence_dispatch_ledger_migrations`;
      await tx`
        CREATE TABLE IF NOT EXISTS evidence_dispatch_ledger_migrations.__drizzle_migrations (
          id SERIAL PRIMARY KEY,
          hash text NOT NULL,
          created_at bigint
        )
      `;

      // 6. Execute pending migration statements in exact order
      currentPhase = 'APPLY_DDL';
      const pendingMigrations = localMigrations.slice(journalState.appliedCount);
      if (mockMigrator) {
        await mockMigrator(tx, {
          migrationsFolder,
          migrationsSchema,
          migrationsTable,
        });
      } else {
        for (const migration of pendingMigrations) {
          for (const stmt of migration.statements) {
            if (stmt.trim().length > 0) {
              await tx.unsafe(stmt);
            }
          }

          // 7. Write corresponding journal record
          await tx`
            INSERT INTO evidence_dispatch_ledger_migrations.__drizzle_migrations (hash, created_at)
            VALUES (${migration.hash}, ${migration.when})
          `;
        }
      }

      // 8. Verify journal inside the same transaction
      currentPhase = 'PRE_COMMIT_VERIFY';
      await verifyPostMigrationJournal({
        sql: tx,
        localMigrations,
      });

      callbackCompleted = true;
      currentPhase = 'COMMITTING';
      return {
        status: 'success',
        previousStatus: journalState.status,
        appliedCount: localMigrations.length,
        pendingCount: 0,
      };
    });

    // Post-commit verification check on connection (outside tx after COMMIT)
    currentPhase = 'POST_COMMIT_VERIFY';
    if (migrationResult && migrationResult.status === 'success') {
      try {
        await verifyPostMigrationJournal({
          sql,
          localMigrations,
        });
      } catch (postCommitErr) {
        throw new EvidenceLedgerMigrationError(
          `evidence_ledger_migration_post_commit_verification_failed: ${postCommitErr instanceof Error ? postCommitErr.message : String(postCommitErr)}`,
          {
            category: 'POST_COMMIT_UNCERTAINTY',
            isUncertain: true,
            primaryError: postCommitErr instanceof Error ? postCommitErr : new Error(String(postCommitErr)),
          }
        );
      }
    }

    return migrationResult;
  } catch (err) {
    primaryError = classifyMigrationError(err, {
      phase: currentPhase,
      callbackCompleted,
    });
    throw primaryError;
  } finally {
    if (sql && typeof sql.end === 'function') {
      try {
        await sql.end({ timeout: 5 });
      } catch (endErr) {
        cleanupErrors.push(endErr instanceof Error ? endErr : new Error(String(endErr)));
      }
    }

    // If cleanup failed, ensure errors are reported without swallowing
    if (cleanupErrors.length > 0) {
      if (primaryError) {
        const primaryMsg = sanitizeErrorMessage(primaryError.message, env);
        const cleanupMsgs = cleanupErrors.map((e) => sanitizeErrorMessage(e.message, env)).join('; ');
        throw new EvidenceLedgerMigrationError(
          `${primaryMsg}; cleanup_failed: ${cleanupMsgs}`,
          {
            category: 'MIGRATION_AND_CLEANUP_FAILED',
            isUncertain: Boolean(primaryError instanceof EvidenceLedgerMigrationError && primaryError.isUncertain),
            primaryError,
            cleanupErrors,
          }
        );
      } else {
        const cleanupMsgs = cleanupErrors.map((e) => sanitizeErrorMessage(e.message, env)).join('; ');
        throw new EvidenceLedgerMigrationError(
          `evidence_ledger_migration_cleanup_failed: ${cleanupMsgs}`,
          {
            category: 'CLEANUP_FAILED',
            isUncertain: false,
            cleanupErrors,
          }
        );
      }
    }
  }
}

/**
 * Public production migration entrypoint.
 * Never accepts mock overrides, custom folders, or custom schemas.
 */
export async function runProductionMigration(env = process.env) {
  try {
    return await executeMigrationInternal({
      env,
      migrationsFolder: MIGRATIONS_FOLDER,
      migrationsSchema: MIGRATIONS_SCHEMA,
      migrationsTable: MIGRATIONS_TABLE,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const sanitized = sanitizeErrorMessage(rawMsg, env);
    throw new EvidenceLedgerMigrationError(sanitized, {
      category: err instanceof EvidenceLedgerMigrationError ? err.category : 'EXECUTION_FAILED',
      isUncertain: err instanceof EvidenceLedgerMigrationError ? err.isUncertain : false,
      primaryError: err instanceof Error ? err : null,
      cleanupErrors: err instanceof EvidenceLedgerMigrationError ? err.cleanupErrors : [],
    });
  }
}

/**
 * Migration execution entrypoint.
 */
export async function executeMigration(options) {
  if (options && (options.mockSql || options.mockMigrator || options.mockFs || options.isTest)) {
    if (options.env?.EVIDENCE_LEDGER_TARGET_ENV === 'production') {
      throw new EvidenceLedgerMigrationError('evidence_ledger_migration_environment_invalid: production_target_prohibits_mock_dependencies', {
        category: 'CONFIGURATION_ERROR',
      });
    }
  }
  return executeMigrationInternal(options);
}

/**
 * Explicit test orchestration entrypoint.
 */
export async function executeMigrationForTesting(options) {
  return executeMigrationInternal(options);
}

// CLI entry point
if (typeof process !== 'undefined' && process.argv && process.argv[1]) {
  let isMain = false;
  try {
    isMain = process.argv[1] === fileURLToPath(import.meta.url);
  } catch {
    // Ignore URL parse errors
  }

  if (isMain) {
    runProductionMigration(process.env)
      .then((result) => {
        console.log(`evidence_ledger_migration_completed: ${result.status}`);
      })
      .catch((e) => {
        const rawMsg = e instanceof Error ? e.message : String(e);
        console.error(sanitizeErrorMessage(rawMsg, process.env));
        process.exit(1);
      });
  }
}
