import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

export const TARGET_HOST = '127.0.0.1';
export const TARGET_PORT = 5433;
export const TARGET_DATABASE = 'buholex_evidence_disposable_test';
export const TARGET_USER = 'hermes_test_admin';
export const TARGET_SERVERNAME = 'localhost';

export const TARGET_CA_PATH = path.join(
  os.homedir(),
  '.hermes',
  'evidence-ledger-disposable-pg17',
  'ssl',
  'ca.crt'
);

export const TARGET_DATA_DIR = path.join(
  os.homedir(),
  '.hermes',
  'evidence-ledger-disposable-pg17',
  'data'
);

// Backward-compatible aliases for default constants
export const DEFAULT_HOST = TARGET_HOST;
export const DEFAULT_PORT = TARGET_PORT;
export const DEFAULT_DATABASE = TARGET_DATABASE;
export const DEFAULT_USER = TARGET_USER;
export const DEFAULT_SERVERNAME = TARGET_SERVERNAME;
export const DEFAULT_CA_PATH = TARGET_CA_PATH;
export const DEFAULT_DATA_DIR = TARGET_DATA_DIR;

export class EvidenceLedgerDatabasePreflightError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'EvidenceLedgerDatabasePreflightError';
    this.category = options.category || 'DATABASE_PREFLIGHT_FAILED';
    this.details = options.details || null;
  }
}

/**
 * Strips credentials, URLs, and secrets from any error message.
 */
export function sanitizePreflightErrorMessage(message) {
  if (!message || typeof message !== 'string') {
    return 'unknown_error';
  }
  let sanitized = message;
  sanitized = sanitized.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, '[REDACTED_DATABASE_URL]');
  sanitized = sanitized.replace(
    /\b(password|passwd|pwd)\b(\s*(?:=|:|\s+is|\s+was)?\s*)(['"]?)[^\s'";]+(\3)/gi,
    '$1$2$3[REDACTED]$4'
  );
  sanitized = sanitized.replace(/:([^:@/]+)@/g, ':[REDACTED_PASSWORD]@');
  return sanitized;
}

/**
 * Interactive masked password prompt that never echoes credentials to the console
 * or records them in shell command history.
 * Strictly requires an interactive TTY supporting setRawMode.
 * Records the previous raw mode state and restores it upon completion, cancellation,
 * EOF, or terminal error.
 * Rejects unsafe transitions, input errors, and restoration failures.
 */
export async function promptMaskedPassword(
  promptText = 'Enter password for hermes_test_admin: ',
  inputStream = process.stdin,
  outputStream = process.stdout
) {
  if (!inputStream || !inputStream.isTTY) {
    throw new EvidenceLedgerDatabasePreflightError(
      'non_interactive_stdin_prohibited: password prompt requires an interactive TTY',
      { category: 'CREDENTIAL_ERROR', details: null }
    );
  }

  if (typeof inputStream.setRawMode !== 'function') {
    throw new EvidenceLedgerDatabasePreflightError(
      'raw_mode_unsupported: terminal input stream does not support setRawMode',
      { category: 'CREDENTIAL_ERROR', details: null }
    );
  }

  // Record initial terminal raw mode state
  const previousRawMode = Boolean(inputStream.isRaw);

  return new Promise((resolve, reject) => {
    let input = '';
    let cleanedUp = false;
    let isSettled = false;
    let rawModeActivated = false;

    const cleanup = () => {
      if (cleanedUp) return null;
      cleanedUp = true;

      let removalFailed = false;
      try {
        inputStream.removeListener('data', onData);
      } catch {
        removalFailed = true;
      }
      try {
        inputStream.removeListener('error', onError);
      } catch {
        removalFailed = true;
      }
      try {
        inputStream.removeListener('end', onEnd);
      } catch {
        removalFailed = true;
      }

      let restoreFailed = false;
      if (rawModeActivated || Boolean(inputStream.isRaw) !== previousRawMode) {
        try {
          inputStream.setRawMode(previousRawMode);
          if (Boolean(inputStream.isRaw) !== previousRawMode) {
            restoreFailed = true;
          }
        } catch {
          restoreFailed = true;
        }
      }

      if (restoreFailed) {
        return new EvidenceLedgerDatabasePreflightError(
          'terminal_restoration_failed: unable to restore previous terminal raw mode state',
          { category: 'CREDENTIAL_ERROR', details: null }
        );
      }

      if (removalFailed) {
        return new EvidenceLedgerDatabasePreflightError(
          'terminal_cleanup_failed: unable to remove terminal stream listeners',
          { category: 'CREDENTIAL_ERROR', details: null }
        );
      }

      return null;
    };

    const settleReject = (err) => {
      if (isSettled) return;
      isSettled = true;
      input = '';
      const cleanupErr = cleanup();
      reject(cleanupErr || err);
    };

    const settleResolve = (val) => {
      if (isSettled) return;
      isSettled = true;
      input = '';
      const cleanupErr = cleanup();
      if (cleanupErr) {
        reject(cleanupErr);
      } else {
        resolve(val);
      }
    };

    const writeOutput = (text, failureDetail) => {
      try {
        outputStream.write(text);
        return true;
      } catch {
        input = '';
        settleReject(
          new EvidenceLedgerDatabasePreflightError(
            `terminal_output_failed: unable to write ${failureDetail} to terminal output stream`,
            { category: 'CREDENTIAL_ERROR', details: null }
          )
        );
        return false;
      }
    };

    const onError = () => {
      if (cleanedUp || isSettled) return;
      settleReject(
        new EvidenceLedgerDatabasePreflightError(
          'terminal_error_during_password_prompt: an error occurred on the terminal stream',
          { category: 'CREDENTIAL_ERROR', details: null }
        )
      );
    };

    const onEnd = () => {
      if (cleanedUp || isSettled) return;
      if (!writeOutput('\n', 'newline')) {
        return;
      }
      settleReject(
        new EvidenceLedgerDatabasePreflightError(
          'password_prompt_aborted_eof: input terminated before completion',
          { category: 'CREDENTIAL_ERROR', details: null }
        )
      );
    };

    const onData = (chunk) => {
      if (cleanedUp || isSettled) return;

      try {
        const str = chunk.toString();
        for (const char of str) {
          if (cleanedUp || isSettled) return;

          if (char === '\n' || char === '\r') {
            if (!writeOutput('\n', 'newline')) {
              return;
            }
            if (!input) {
              settleReject(
                new EvidenceLedgerDatabasePreflightError('password_required: empty password entered', {
                  category: 'CREDENTIAL_ERROR',
                  details: null,
                })
              );
            } else {
              settleResolve(input);
            }
            return;
          } else if (char === '\u0004') {
            // Ctrl+D (EOF): cancels unconditionally even if partial input exists
            if (!writeOutput('\n', 'newline')) {
              return;
            }
            settleReject(
              new EvidenceLedgerDatabasePreflightError('password_prompt_aborted_eof: EOF received during input', {
                category: 'CREDENTIAL_ERROR',
                details: null,
              })
            );
            return;
          } else if (char === '\u0003') {
            // Ctrl+C: cancellation
            if (!writeOutput('\n', 'newline')) {
              return;
            }
            settleReject(
              new EvidenceLedgerDatabasePreflightError('password_prompt_cancelled_by_user', {
                category: 'CREDENTIAL_ERROR',
                details: null,
              })
            );
            return;
          } else if (char === '\b' || char === '\x7f') {
            if (input.length > 0) {
              input = input.slice(0, -1);
              if (!writeOutput('\b \b', 'backspace')) {
                return;
              }
            }
          } else {
            input += char;
            if (!writeOutput('*', 'masked character')) {
              return;
            }
          }
        }
      } catch {
        settleReject(
          new EvidenceLedgerDatabasePreflightError(
            'terminal_input_processing_failed: error during terminal input processing',
            { category: 'CREDENTIAL_ERROR', details: null }
          )
        );
      }
    };

    // Prompt output
    if (!writeOutput(promptText, 'prompt')) {
      return;
    }

    // Raw mode activation and listener registration
    try {
      inputStream.setRawMode(true);
      rawModeActivated = true;
      if (typeof inputStream.resume === 'function') {
        inputStream.resume();
      }
      inputStream.on('data', onData);
      inputStream.on('error', onError);
      inputStream.on('end', onEnd);
    } catch {
      settleReject(
        new EvidenceLedgerDatabasePreflightError(
          'failed_to_initialize_raw_terminal: unable to activate raw mode or register listeners',
          { category: 'CREDENTIAL_ERROR', details: null }
        )
      );
    }
  });
}

/**
 * Validates the local CA certificate file and returns its PEM content.
 */
export function loadSslCa(caPath, fsModule = fs) {
  if (!caPath || typeof caPath !== 'string') {
    throw new EvidenceLedgerDatabasePreflightError('missing_ssl_ca_path', {
      category: 'CONFIGURATION_ERROR',
      details: null,
    });
  }

  if (caPath.includes('-----BEGIN CERTIFICATE-----')) {
    return caPath.trim();
  }

  let exists = false;
  try {
    exists = fsModule.existsSync(caPath);
  } catch {
    throw new EvidenceLedgerDatabasePreflightError(
      'ssl_ca_file_not_found: local CA certificate file could not be verified',
      { category: 'CONFIGURATION_ERROR', details: null }
    );
  }

  if (!exists) {
    throw new EvidenceLedgerDatabasePreflightError(
      'ssl_ca_file_not_found: local CA certificate file does not exist',
      { category: 'CONFIGURATION_ERROR', details: null }
    );
  }

  let pem;
  try {
    pem = fsModule.readFileSync(caPath, 'utf8').trim();
  } catch {
    throw new EvidenceLedgerDatabasePreflightError(
      'ssl_ca_file_unreadable: local CA certificate file could not be read',
      { category: 'CONFIGURATION_ERROR', details: null }
    );
  }

  if (!pem.includes('-----BEGIN CERTIFICATE-----')) {
    throw new EvidenceLedgerDatabasePreflightError(
      'invalid_ssl_ca_pem: missing PEM certificate header',
      { category: 'CONFIGURATION_ERROR', details: null }
    );
  }

  return pem;
}

/**
 * Internal probe engine that executes all catalog, schema, role, routine, and endpoint
 * verifications inside an explicit READ ONLY transaction.
 * Separated from operational entrypoint for clean test adapter decoupling.
 */
export async function executeDatabasePreflightProbe({
  sqlClient,
  targetConfig = {},
}) {
  const host = targetConfig.host ?? TARGET_HOST;
  const port = targetConfig.port ?? TARGET_PORT;
  const database = targetConfig.database ?? TARGET_DATABASE;
  const user = targetConfig.user ?? TARGET_USER;
  const expectedDataDir = targetConfig.expectedDataDir ?? TARGET_DATA_DIR;

  try {
    return await sqlClient.begin('read only', async (tx) => {
      // 1. Current Database
      const dbRows = await tx`SELECT current_database() AS db`;
      if (!dbRows || !dbRows[0] || dbRows[0].db !== database) {
        throw new EvidenceLedgerDatabasePreflightError(
          `database_mismatch: expected ${database}, got ${dbRows?.[0]?.db}`,
          { category: 'DATABASE_MISMATCH' }
        );
      }

      // 2. Current User
      const userRows = await tx`SELECT CURRENT_USER AS user`;
      if (!userRows || !userRows[0] || userRows[0].user !== user) {
        throw new EvidenceLedgerDatabasePreflightError(
          `user_mismatch: expected ${user}, got ${userRows?.[0]?.user}`,
          { category: 'USER_MISMATCH' }
        );
      }

      // 3. Endpoint Host and Port
      const epRows = await tx`SELECT host(inet_server_addr()) AS host, inet_server_port() AS port`;
      if (!epRows || !epRows[0]) {
        throw new EvidenceLedgerDatabasePreflightError('unable_to_read_endpoint_information', {
          category: 'ENDPOINT_MISMATCH',
        });
      }
      if (epRows[0].host !== host || Number(epRows[0].port) !== Number(port)) {
        throw new EvidenceLedgerDatabasePreflightError(
          `endpoint_mismatch: expected ${host}:${port}, got ${epRows[0].host}:${epRows[0].port}`,
          { category: 'ENDPOINT_MISMATCH' }
        );
      }

      // 4. Data Directory: exact normalized equality
      const ddRows = await tx`SELECT current_setting('data_directory') AS data_dir`;
      const actualDataDir = ddRows?.[0]?.data_dir || '';
      const normActual = path.resolve(actualDataDir).replace(/\\/g, '/').toLowerCase();
      const normExpected = path.resolve(expectedDataDir).replace(/\\/g, '/').toLowerCase();
      if (normActual !== normExpected) {
        throw new EvidenceLedgerDatabasePreflightError(
          `data_directory_mismatch: expected ${normExpected}, got ${normActual}`,
          { category: 'DATA_DIR_MISMATCH' }
        );
      }

      // 5. Privileges: Superuser and Login
      const roleRows = await tx`
        SELECT rolsuper, rolcanlogin
        FROM pg_catalog.pg_roles
        WHERE rolname = CURRENT_USER
      `;
      if (!roleRows || !roleRows[0] || roleRows[0].rolsuper !== true || roleRows[0].rolcanlogin !== true) {
        throw new EvidenceLedgerDatabasePreflightError(
          'insufficient_privileges: superuser and canlogin required for hermes_test_admin',
          { category: 'INSUFFICIENT_PRIVILEGES' }
        );
      }

      // 6. TLS Active Status and Protocol Version
      const sslRows = await tx`
        SELECT ssl, version, cipher
        FROM pg_stat_ssl
        WHERE pid = pg_backend_pid()
      `;
      if (!sslRows || !sslRows[0] || sslRows[0].ssl !== true) {
        throw new EvidenceLedgerDatabasePreflightError('tls_inactive: SSL connection is not active', {
          category: 'TLS_INACTIVE',
        });
      }
      if (sslRows[0].version !== 'TLSv1.3') {
        throw new EvidenceLedgerDatabasePreflightError(
          `tls_version_mismatch: expected TLSv1.3, got ${sslRows[0].version}`,
          { category: 'TLS_VERSION_MISMATCH' }
        );
      }

      // 7. Absence of Ledger Runtime/Owner Roles
      const ledgerRoles = await tx`
        SELECT rolname
        FROM pg_catalog.pg_roles
        WHERE rolname IN ('evidence_ledger_owner', 'evidence_ledger_runtime', 'evidence_ledger_settlement')
           OR rolname LIKE '%evidence%'
      `;
      if (ledgerRoles && ledgerRoles.length > 0) {
        throw new EvidenceLedgerDatabasePreflightError(
          `unexpected_ledger_roles_exist: ${ledgerRoles.map((r) => r.rolname).join(', ')}`,
          { category: 'UNEXPECTED_OBJECTS' }
        );
      }

      // 8. Catalog Cleanliness: Absence of Unexpected User Schemas
      const userSchemas = await tx`
        SELECT nspname
        FROM pg_catalog.pg_namespace
        WHERE nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast', 'public')
          AND nspname NOT LIKE 'pg_temp_%'
          AND nspname NOT LIKE 'pg_toast_temp_%'
      `;
      if (userSchemas && userSchemas.length > 0) {
        throw new EvidenceLedgerDatabasePreflightError(
          `unexpected_user_schemas_exist: ${userSchemas.map((s) => s.nspname).join(', ')}`,
          { category: 'UNEXPECTED_OBJECTS' }
        );
      }

      // 9. Catalog Cleanliness: Absence of ANY User Relations in all non-system schemas (tables, views, matviews, sequences, indexes, partitioned tables/indexes, foreign tables, etc.)
      const userRelations = await tx`
        SELECT c.relname, n.nspname, c.relkind
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          AND n.nspname NOT LIKE 'pg_temp_%'
          AND n.nspname NOT LIKE 'pg_toast_temp_%'
      `;
      if (userRelations && userRelations.length > 0) {
        throw new EvidenceLedgerDatabasePreflightError(
          `unexpected_user_relations_exist: ${userRelations.map((r) => `${r.nspname}.${r.relname} (kind: ${r.relkind})`).join(', ')}`,
          { category: 'UNEXPECTED_OBJECTS' }
        );
      }

      // 10. Absence of Migration Journal Table in ANY schema
      const journalTables = await tx`
        SELECT c.relname, n.nspname
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relname = '__drizzle_migrations'
      `;
      if (journalTables && journalTables.length > 0) {
        throw new EvidenceLedgerDatabasePreflightError(
          `unexpected_migration_journal_exists: __drizzle_migrations in schema ${journalTables.map((j) => j.nspname).join(', ')}`,
          { category: 'UNEXPECTED_OBJECTS' }
        );
      }

      // 11. Absence of Unexpected User Routines or Colliding Functions
      const userRoutines = await tx`
        SELECT p.proname, n.nspname
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE (n.nspname NOT IN ('pg_catalog', 'information_schema')
               AND n.nspname NOT LIKE 'pg_temp_%'
               AND n.nspname NOT LIKE 'pg_toast_temp_%')
           OR p.proname LIKE '%evidence%'
      `;
      if (userRoutines && userRoutines.length > 0) {
        throw new EvidenceLedgerDatabasePreflightError(
          `unexpected_user_routines_exist: ${userRoutines.map((p) => `${p.nspname}.${p.proname}`).join(', ')}`,
          { category: 'UNEXPECTED_OBJECTS' }
        );
      }

      return {
        database,
        user,
        host,
        port,
        tlsVersion: sslRows[0].version,
        tlsCipher: sslRows[0].cipher,
        dataDir: actualDataDir,
        readOnlyTransactionEnforced: true,
      };
    });
  } catch (err) {
    if (err instanceof EvidenceLedgerDatabasePreflightError) {
      err.message = sanitizePreflightErrorMessage(err.message);
      err.details = null;
      throw err;
    }
    throw new EvidenceLedgerDatabasePreflightError(
      'database_connection_or_query_failed: PostgreSQL query or connection execution failed',
      {
        category: 'DATABASE_CONNECTION_OR_QUERY_ERROR',
        details: null,
      }
    );
  }
}

const ALLOWED_OPERATIONAL_OPTIONS = new Set([
  'inputStream',
  'outputStream',
]);

/**
 * Operational Entrypoint: Executes authenticated, read-only preflight against the disposable PostgreSQL cluster.
 * Rejects direct password injection, fsModule injection, mock SQL injection, or endpoint overrides.
 */
export async function runDatabasePreflight(options = {}) {
  // Reject any unauthorized options outside permitted operational arguments
  for (const key of Object.keys(options)) {
    if (!ALLOWED_OPERATIONAL_OPTIONS.has(key)) {
      throw new EvidenceLedgerDatabasePreflightError(
        `unauthorized_operational_option: operational preflight does not accept '${key}'`,
        { category: 'TARGET_LOCKED' }
      );
    }
  }

  const {
    inputStream = process.stdin,
    outputStream = process.stdout,
  } = options;

  let password = await promptMaskedPassword(`Enter password for ${TARGET_USER}: `, inputStream, outputStream);

  if (!password) {
    password = null;
    throw new EvidenceLedgerDatabasePreflightError('password_required: empty or aborted password prompt', {
      category: 'CREDENTIAL_ERROR',
    });
  }

  let sql = null;
  let verificationDetails = null;

  try {
    let caPem;
    try {
      caPem = loadSslCa(TARGET_CA_PATH, fs);
    } catch {
      throw new EvidenceLedgerDatabasePreflightError(
        'failed_to_load_ca: unable to load local CA certificate',
        { category: 'CONFIGURATION_ERROR', details: null }
      );
    }

    try {
      sql = postgres({
        host: TARGET_HOST,
        port: TARGET_PORT,
        database: TARGET_DATABASE,
        username: TARGET_USER,
        password,
        ssl: {
          rejectUnauthorized: true,
          ca: caPem,
          servername: TARGET_SERVERNAME,
        },
        max: 1,
        connect_timeout: 5,
        prepare: false,
      });
    } catch {
      throw new EvidenceLedgerDatabasePreflightError(
        'failed_to_initialize_client: unable to construct database client',
        { category: 'DATABASE_CONNECTION_OR_QUERY_ERROR', details: null }
      );
    }

    verificationDetails = await executeDatabasePreflightProbe({
      sqlClient: sql,
      targetConfig: {
        host: TARGET_HOST,
        port: TARGET_PORT,
        database: TARGET_DATABASE,
        user: TARGET_USER,
        expectedDataDir: TARGET_DATA_DIR,
      },
    });
  } catch (err) {
    if (err instanceof EvidenceLedgerDatabasePreflightError) {
      err.message = sanitizePreflightErrorMessage(err.message);
      err.details = null;
      throw err;
    }
    throw new EvidenceLedgerDatabasePreflightError(
      'database_connection_or_query_failed: PostgreSQL query or connection execution failed',
      {
        category: 'DATABASE_CONNECTION_OR_QUERY_ERROR',
        details: null,
      }
    );
  } finally {
    // Best-effort cleanup of in-memory password reference.
    // Note: Immutable JavaScript strings cannot be guaranteed zeroed in V8 memory,
    // but clearing the variable reference minimizes reference retention lifetime.
    password = null;
    if (sql && typeof sql.end === 'function') {
      try {
        await sql.end({ timeout: 2 });
      } catch {
        // Silently handle close errors
      }
    }
  }

  return {
    status: 'passed',
    timestamp: new Date().toISOString(),
    connection: verificationDetails,
  };
}

// CLI Execution Entry Point
if (typeof process !== 'undefined' && process.argv && process.argv[1]) {
  let isMain = false;
  try {
    isMain = process.argv[1] === fileURLToPath(import.meta.url);
  } catch {
    // Ignore URL parse error
  }

  if (isMain) {
    runDatabasePreflight()
      .then((report) => {
        console.log(JSON.stringify(report, null, 2));
        console.log('\n[PASS] Evidence Ledger Authenticated Read-Only Database Preflight Verified.');
        process.exit(0);
      })
      .catch((err) => {
        const category = err instanceof EvidenceLedgerDatabasePreflightError ? err.category : 'FATAL_ERROR';
        console.error(`\n[FAIL] Database Preflight Failed [${category}]: ${err.message}`);
        process.exit(1);
      });
  }
}
