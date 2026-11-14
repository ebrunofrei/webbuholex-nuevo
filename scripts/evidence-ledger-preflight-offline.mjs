import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import child_process from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const AUDITED_BASE_HEAD = '7a54dfdeb7052454b7cc0625065e0acb444d2aaa';
export const EXPECTED_HEAD = AUDITED_BASE_HEAD;
export const EXPECTED_BRANCH = 'main';
export const EXPECTED_REPO_NAME = 'WebBuholex';
export const EXPECTED_REPO_ROOT = 'C:\\Projects\\Buholex-rev\\WebBuholex';
export const DEFAULT_EXPECTED_USER = 'USER';

/**
 * Baseline audited commit hash.
 *
 * Operational Commit Authorization Boundary:
 * The preflight tool mathematically verifies repository integrity:
 * 1. Exact authorized repository root and branch main.
 * 2. Unbroken ancestry deriving from AUDITED_BASE_HEAD.
 * 3. Commits since AUDITED_BASE_HEAD touch ONLY authorized preflight tooling files.
 * 4. Completely clean working tree (no untracked, staged, or unstaged changes).
 *
 * The tool does NOT provide automated commit approval or accept caller-supplied
 * authorization tokens. Exact operational HEAD authorization must be established
 * independently by the human operator by explicitly verifying and pinning HEAD
 * before executing live preflights or migrations.
 */

export const DEFAULT_DATA_DIR = path.join(
  os.homedir(),
  '.hermes',
  'evidence-ledger-disposable-pg17',
  'data'
);
export const DEFAULT_SSL_DIR = path.join(
  os.homedir(),
  '.hermes',
  'evidence-ledger-disposable-pg17',
  'ssl'
);

export const EXPECTED_POSTGRES_EXE = 'C:\\Program Files\\PostgreSQL\\17\\bin\\postgres.exe';

export const EXPECTED_POSTGRESQL_CONF_HASH = '263265DF44AA60A5388A2FADE4A40DA708CC5244FF98B1CD2A71344EA04A04F3';
export const EXPECTED_PG_HBA_CONF_HASH = 'E34319501BC57445EA6F5D4ABD5C3F8CC576BBD4AC24FAD9855261431BF42963';

export const EXPECTED_MIGRATION_HASHES = {
  'database/evidence-ledger/migrations/0000_evidence_dispatch_ledger.sql':
    '6F8C41A318DB9B4D2426EF3ED772640AA8027FD4E34A202DB28AA47F33601885',
  'database/evidence-ledger/migrations/0001_evidence_dispatch_ledger_privileges.sql':
    '42CA04BA35DA8F9A065F1CAF5B00302996BBAA98C5C7BF8CEA97E80BC1DB60B1',
  'database/evidence-ledger/migrations/0002_evidence_dispatch_ledger_registration_lock.sql':
    '86E4E88B777ECB20F95446CCA124B51B50B2564514E594FACBEDA204E638045B',
  'database/evidence-ledger/migrations/meta/_journal.json':
    '065CBB6C14A5E11DB63583B5450D4F29A74067F08AC3A9FE148439BFDC425A42',
};

export const EXPECTED_CA_SUBJECT = 'CN=Hermes Evidence Disposable Local Root CA';
export const EXPECTED_SERVER_SUBJECT = 'CN=127.0.0.1';

export const PERMITTED_DEVELOPMENT_UNTRACKED_FILES = [
  'scripts/evidence-ledger-preflight-offline.mjs',
  'scripts/evidence-ledger-preflight-offline.d.mts',
  'scripts/evidence-ledger-preflight-database.mjs',
  'scripts/evidence-ledger-preflight-database.d.mts',
  'tests/evidence-ledger-preflight.test.ts',
];

export const EXACT_PROHIBITED_ENV_VARS = [
  'EVIDENCE_LEDGER_PRODUCTION_CONFIRM',
  'EVIDENCE_LEDGER_TARGET_ENV',
  'EVIDENCE_LEDGER_DATABASE_URL',
  'DATABASE_URL',
  'DATABASE_API_URL',
  'DATABASE_WORKER_URL',
  'DATABASE_MIGRATION_URL',
  'PGHOST',
  'PGPORT',
  'PGDATABASE',
  'PGUSER',
  'PGPASSWORD',
  'PGPASSFILE',
  'PGSERVICE',
  'PGSERVICEFILE',
  'PGSSLMODE',
  'PGREQUIRESSL',
  'PGSSLCERT',
  'PGSSLKEY',
  'PGSSLROOTCERT',
  'PGSSLCRL',
  'PGAPPNAME',
  'PGOPTIONS',
  'PGCHANNELBINDING',
  'PGTARGETSESSIONATTRS',
];

export class EvidenceLedgerPreflightError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'EvidenceLedgerPreflightError';
    this.category = options.category || 'PREFLIGHT_FAILED';
    this.details = options.details || null;
  }
}

export function defaultExecCommand(command, args = []) {
  try {
    return child_process.execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }).trim();
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    throw new Error(`Command failed: ${command} ${args.join(' ')}${stderr ? ` - ${stderr}` : ''}`);
  }
}

export function defaultGitCommand(subcommand, args = []) {
  return defaultExecCommand('git', [subcommand, ...args]);
}

export function defaultOsCommand(command, args = []) {
  return defaultExecCommand(command, args);
}

function normalizePath(p) {
  return path.resolve(p).replace(/\\/g, '/').toLowerCase();
}

/**
 * Tokenizes a command line string into arguments respecting quotes.
 */
export function tokenizeCommandLine(cmdLine) {
  const tokens = [];
  let current = '';
  let inQuotes = false;
  let quoteChar = '';

  for (let i = 0; i < cmdLine.length; i++) {
    const char = cmdLine[i];
    if (char === '"' || char === "'") {
      if (!inQuotes) {
        inQuotes = true;
        quoteChar = char;
      } else if (char === quoteChar) {
        inQuotes = false;
        quoteChar = '';
      } else {
        current += char;
      }
    } else if (/\s/.test(char) && !inQuotes) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += char;
    }
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

/**
 * Parses and verifies postmaster command-line data directory arguments.
 * Supports quoted and unquoted flags and paths, rejects duplicates, relative paths, and mismatches.
 */
export function extractAndValidatePostmasterDataDir(cmdLine, expectedDataDir) {
  if (!cmdLine || typeof cmdLine !== 'string' || cmdLine.trim().length === 0) {
    throw new EvidenceLedgerPreflightError('invalid_postmaster_commandline: empty command line', {
      category: 'COMMANDLINE_MISMATCH',
    });
  }

  const tokens = tokenizeCommandLine(cmdLine);
  const dMatches = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '-D' || token === '/D') {
      if (i + 1 >= tokens.length || !tokens[i + 1] || tokens[i + 1].trim().length === 0) {
        throw new EvidenceLedgerPreflightError('invalid_postmaster_commandline: missing path after -D flag', {
          category: 'COMMANDLINE_MISMATCH',
        });
      }
      dMatches.push({ rawPath: tokens[i + 1] });
      i++; // skip path token
    } else if (token.startsWith('-D') || token.startsWith('/D')) {
      const remaining = token.slice(2).trim();
      if (!remaining) {
        throw new EvidenceLedgerPreflightError('invalid_postmaster_commandline: missing path after -D flag', {
          category: 'COMMANDLINE_MISMATCH',
        });
      }
      dMatches.push({ rawPath: remaining });
    }
  }

  if (dMatches.length === 0) {
    throw new EvidenceLedgerPreflightError('invalid_postmaster_commandline: missing -D data directory argument', {
      category: 'COMMANDLINE_MISMATCH',
    });
  }

  if (dMatches.length > 1) {
    throw new EvidenceLedgerPreflightError(
      'invalid_postmaster_commandline: duplicate ambiguous -D data directory flags detected',
      { category: 'COMMANDLINE_MISMATCH' }
    );
  }

  const rawPath = dMatches[0].rawPath;

  // Absolute path check on Windows: drive letter or UNC
  const isAbsolute = path.win32.isAbsolute(rawPath) || /^[a-zA-Z]:[/\\]/.test(rawPath);
  if (!isAbsolute) {
    throw new EvidenceLedgerPreflightError(
      `invalid_postmaster_commandline: relative data directory path rejected: '${rawPath}'`,
      { category: 'COMMANDLINE_MISMATCH' }
    );
  }

  // Exact normalized equality to expectedDataDir
  if (normalizePath(rawPath) !== normalizePath(expectedDataDir)) {
    throw new EvidenceLedgerPreflightError(
      `invalid_postmaster_commandline: expected data dir '${expectedDataDir}', got '${rawPath}'`,
      { category: 'COMMANDLINE_MISMATCH' }
    );
  }

  return rawPath;
}

/**
 * Evaluates repository path, branch, commit HEAD, ancestry, and working tree cleanliness.
 * Separated test evaluation function that accepts injected dependencies.
 */
export function evaluateRepoStateForTest({
  repoPath = EXPECTED_REPO_ROOT,
  expectedRepoRoot = EXPECTED_REPO_ROOT,
  expectedHead,
  expectedBranch = EXPECTED_BRANCH,
  mode = 'operational',
  gitCommand = defaultGitCommand,
} = {}) {
  let toplevel;
  try {
    toplevel = gitCommand('rev-parse', ['--show-toplevel']);
  } catch {
    throw new EvidenceLedgerPreflightError('git_toplevel_failed: not inside a git repository', {
      category: 'GIT_ERROR',
    });
  }

  if (normalizePath(toplevel) !== normalizePath(expectedRepoRoot)) {
    throw new EvidenceLedgerPreflightError(
      `repository_path_mismatch: expected root ${expectedRepoRoot}, got ${toplevel}`,
      { category: 'REPO_MISMATCH' }
    );
  }

  if (repoPath && normalizePath(toplevel) !== normalizePath(repoPath)) {
    throw new EvidenceLedgerPreflightError(
      `repository_path_mismatch: expected path ${repoPath}, got ${toplevel}`,
      { category: 'REPO_MISMATCH' }
    );
  }

  let branch;
  try {
    branch = gitCommand('branch', ['--show-current']);
  } catch {
    throw new EvidenceLedgerPreflightError('git_branch_failed: unable to determine branch', {
      category: 'GIT_ERROR',
    });
  }

  if (branch !== expectedBranch) {
    throw new EvidenceLedgerPreflightError(
      `git_branch_mismatch: expected ${expectedBranch}, got ${branch}`,
      { category: 'BRANCH_MISMATCH' }
    );
  }

  let head;
  try {
    head = gitCommand('rev-parse', ['HEAD']);
  } catch {
    throw new EvidenceLedgerPreflightError('git_head_failed: unable to read HEAD', {
      category: 'GIT_ERROR',
    });
  }

  if (expectedHead && head !== expectedHead) {
    throw new EvidenceLedgerPreflightError(
      `git_head_mismatch: expected ${expectedHead}, got ${head}`,
      { category: 'HEAD_MISMATCH' }
    );
  }

  // Repository integrity verification: Audited Base vs Descendant Lineage
  const isAuditedBase = head === AUDITED_BASE_HEAD;

  if (!isAuditedBase) {
    // Lineage verification: HEAD must have AUDITED_BASE_HEAD as ancestor
    try {
      gitCommand('merge-base', ['--is-ancestor', AUDITED_BASE_HEAD, head]);
    } catch {
      throw new EvidenceLedgerPreflightError(
        `git_head_mismatch: commit_lineage_unverified: HEAD (${head}) is not a descendant of audited base commit (${AUDITED_BASE_HEAD})`,
        { category: 'LINEAGE_ERROR' }
      );
    }

    // Diff verification: commit diff from base must ONLY touch permitted preflight files
    let diffFiles;
    try {
      const diffOutput = gitCommand('diff', ['--name-only', AUDITED_BASE_HEAD, head]);
      diffFiles = diffOutput
        .split(/\r?\n/)
        .map((f) => f.trim())
        .filter((f) => f.length > 0);
    } catch {
      throw new EvidenceLedgerPreflightError('failed_to_inspect_commit_diff', {
        category: 'GIT_ERROR',
      });
    }

    for (const f of diffFiles) {
      const normalizedF = f.replace(/\\/g, '/');
      if (!PERMITTED_DEVELOPMENT_UNTRACKED_FILES.includes(normalizedF)) {
        throw new EvidenceLedgerPreflightError(
          `unauthorized_commit_diff: commit modifies protected file '${normalizedF}' outside preflight tooling`,
          { category: 'UNAUTHORIZED_DIFF' }
        );
      }
    }
  }

  let status;
  try {
    status = gitCommand('status', ['--porcelain']);
  } catch {
    throw new EvidenceLedgerPreflightError('git_status_failed', { category: 'GIT_ERROR' });
  }

  const statusLines = status
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (mode === 'operational') {
    if (statusLines.length > 0) {
      throw new EvidenceLedgerPreflightError(
        'git_working_tree_dirty: untracked or modified files present in operational baseline',
        { category: 'DIRTY_WORKING_TREE' }
      );
    }
  } else if (mode === 'development') {
    for (const line of statusLines) {
      if (!line.startsWith('?? ')) {
        throw new EvidenceLedgerPreflightError(
          `git_working_tree_dirty: tracked modifications or staged index present: ${line}`,
          { category: 'DIRTY_WORKING_TREE' }
        );
      }
      const rawFile = line.slice(3).trim().replace(/\\/g, '/');
      if (!PERMITTED_DEVELOPMENT_UNTRACKED_FILES.includes(rawFile)) {
        throw new EvidenceLedgerPreflightError(
          `git_working_tree_dirty: unexpected untracked file present in development baseline: ${rawFile}`,
          { category: 'DIRTY_WORKING_TREE' }
        );
      }
    }
  } else {
    throw new EvidenceLedgerPreflightError(`invalid_preflight_mode: '${mode}'`, {
      category: 'CONFIG_ERROR',
    });
  }

  return {
    toplevel,
    repoRoot: toplevel,
    branch,
    head,
    isAuditedBase,
    descendantFromAuditedBase: !isAuditedBase,
    repositoryIntegrityVerified: true,
    mode,
  };
}

/**
 * Parameter-free fixed production repository validator for operational preflight.
 */
export function validateOperationalRepoState() {
  return evaluateRepoStateForTest({
    repoPath: EXPECTED_REPO_ROOT,
    expectedRepoRoot: EXPECTED_REPO_ROOT,
    expectedHead: undefined,
    expectedBranch: EXPECTED_BRANCH,
    mode: 'operational',
    gitCommand: defaultGitCommand,
  });
}

/**
 * Repository state validator (delegates to evaluateRepoStateForTest for test evaluation).
 */
export function validateRepoState(options = {}) {
  return evaluateRepoStateForTest(options);
}

/**
 * Validates Windows user identity and non-elevated terminal privilege.
 * Fail-closed: missing expected user, failure to evaluate elevation, or malformed output halts execution.
 */
export function validateWindowsIdentity({
  expectedUser = DEFAULT_EXPECTED_USER,
  osModule = os,
  execCommand = defaultExecCommand,
} = {}) {
  if (!expectedUser || typeof expectedUser !== 'string' || expectedUser.trim().length === 0) {
    throw new EvidenceLedgerPreflightError(
      'missing_expected_user_identity: authorized Windows username must be explicitly specified',
      { category: 'CONFIG_ERROR' }
    );
  }

  let currentUser = '';
  try {
    currentUser = osModule.userInfo().username;
  } catch {
    currentUser = process.env.USERNAME || '';
  }

  if (currentUser.toLowerCase() !== expectedUser.toLowerCase()) {
    throw new EvidenceLedgerPreflightError(
      `user_identity_mismatch: expected ${expectedUser}, got ${currentUser}`,
      { category: 'USER_MISMATCH' }
    );
  }

  // Elevation check on Windows via PowerShell
  if (process.platform === 'win32') {
    let rawOutput;
    try {
      rawOutput = execCommand('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
      ]);
    } catch {
      throw new EvidenceLedgerPreflightError(
        'windows_elevation_check_failed: unable to determine token elevation',
        { category: 'ELEVATION_CHECK_FAILED' }
      );
    }

    const trimmed = typeof rawOutput === 'string' ? rawOutput.trim() : '';
    if (trimmed !== 'True' && trimmed !== 'False') {
      throw new EvidenceLedgerPreflightError(
        `windows_elevation_check_malformed: received invalid response '${trimmed}'`,
        { category: 'ELEVATION_CHECK_MALFORMED' }
      );
    }

    if (trimmed === 'True') {
      throw new EvidenceLedgerPreflightError(
        'elevated_privileges_prohibited: process is running as Administrator',
        { category: 'ELEVATED_PRIVILEGES' }
      );
    }
  }

  return { currentUser, isElevated: false };
}

/**
 * Validates PostgreSQL postmaster.pid file, binary path, positive integer PID,
 * exact 127.0.0.1 listen address, ownership, and exact data directory arguments.
 */
export function validatePostmasterProcess({
  dataDir = DEFAULT_DATA_DIR,
  expectedPostgresExe = EXPECTED_POSTGRES_EXE,
  expectedUser = DEFAULT_EXPECTED_USER,
  fsModule = fs,
  execCommand = defaultExecCommand,
} = {}) {
  if (!expectedUser || typeof expectedUser !== 'string' || expectedUser.trim().length === 0) {
    throw new EvidenceLedgerPreflightError(
      'missing_expected_user_identity: expected user identity must be defined',
      { category: 'CONFIG_ERROR' }
    );
  }

  // 1. Data directory exact normalized equality
  if (normalizePath(dataDir) !== normalizePath(DEFAULT_DATA_DIR)) {
    throw new EvidenceLedgerPreflightError(
      `data_directory_mismatch: expected ${DEFAULT_DATA_DIR}, got ${dataDir}`,
      { category: 'DATA_DIR_MISMATCH' }
    );
  }

  // 2. PG_VERSION
  const versionFile = path.join(dataDir, 'PG_VERSION');
  if (!fsModule.existsSync(versionFile)) {
    throw new EvidenceLedgerPreflightError(`missing_pg_version_file: ${versionFile}`, {
      category: 'DATA_DIR_INVALID',
    });
  }

  const versionContent = fsModule.readFileSync(versionFile, 'utf8').trim();
  if (versionContent !== '17') {
    throw new EvidenceLedgerPreflightError(
      `pg_version_mismatch: expected 17, got ${versionContent}`,
      { category: 'VERSION_MISMATCH' }
    );
  }

  // 3. postmaster.pid
  const pidFile = path.join(dataDir, 'postmaster.pid');
  if (!fsModule.existsSync(pidFile)) {
    throw new EvidenceLedgerPreflightError(`missing_postmaster_pid: cluster not running (${pidFile})`, {
      category: 'CLUSTER_NOT_RUNNING',
    });
  }

  const pidLines = fsModule.readFileSync(pidFile, 'utf8').split(/\r?\n/);
  if (pidLines.length < 6) {
    throw new EvidenceLedgerPreflightError(
      'postmaster_pid_malformed: file has fewer than 6 required header lines',
      { category: 'PID_MALFORMED' }
    );
  }

  const rawPid = pidLines[0] ? pidLines[0].trim() : '';
  if (!/^\d+$/.test(rawPid)) {
    throw new EvidenceLedgerPreflightError(`invalid_postmaster_pid: '${rawPid}' is not a numeric integer`, {
      category: 'PID_INVALID',
    });
  }

  const postmasterPid = parseInt(rawPid, 10);
  if (postmasterPid <= 0) {
    throw new EvidenceLedgerPreflightError(`invalid_postmaster_pid: '${rawPid}' must be a positive integer`, {
      category: 'PID_INVALID',
    });
  }

  const rawDataDir = pidLines[1] ? pidLines[1].trim() : '';
  if (normalizePath(rawDataDir) !== normalizePath(dataDir)) {
    throw new EvidenceLedgerPreflightError(
      `postmaster_pid_datadir_mismatch: expected ${dataDir}, got ${rawDataDir}`,
      { category: 'PID_DATADIR_MISMATCH' }
    );
  }

  const rawPort = pidLines[3] ? pidLines[3].trim() : '';
  if (rawPort !== '5433') {
    throw new EvidenceLedgerPreflightError(
      `postmaster_pid_port_mismatch: expected 5433, got ${rawPort}`,
      { category: 'PID_PORT_MISMATCH' }
    );
  }

  // Require exact '127.0.0.1' listen address in line 5
  const rawListenAddress = pidLines[5].trim();
  if (rawListenAddress !== '127.0.0.1') {
    throw new EvidenceLedgerPreflightError(
      `postmaster_pid_listen_address_invalid: expected exact '127.0.0.1', got '${rawListenAddress}'`,
      { category: 'PID_LISTEN_ADDRESS_INVALID' }
    );
  }

  // 4. Verify process identity on Windows
  if (process.platform === 'win32') {
    let procJson = '';
    try {
      procJson = execCommand('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${postmasterPid}"; if (-not $p) { exit 1 }; $o = Invoke-CimMethod -InputObject $p -MethodName GetOwner; [PSCustomObject]@{ ProcessId = $p.ProcessId; ExecutablePath = $p.ExecutablePath; CommandLine = $p.CommandLine; Owner = $o.User } | ConvertTo-Json`,
      ]);
    } catch {
      throw new EvidenceLedgerPreflightError(
        `postmaster_process_not_found: PID ${postmasterPid} is not active`,
        { category: 'PROCESS_NOT_FOUND' }
      );
    }

    if (!procJson || procJson.trim().length === 0) {
      throw new EvidenceLedgerPreflightError(
        `postmaster_process_not_found: PID ${postmasterPid} returned no process info`,
        { category: 'PROCESS_NOT_FOUND' }
      );
    }

    let procInfo;
    try {
      procInfo = JSON.parse(procJson);
    } catch {
      throw new EvidenceLedgerPreflightError('failed_to_parse_process_info_json: malformed process info JSON', {
        category: 'PROCESS_ERROR',
      });
    }

    if (!procInfo || typeof procInfo !== 'object' || Array.isArray(procInfo)) {
      throw new EvidenceLedgerPreflightError('failed_to_parse_process_info_json: invalid process info shape', {
        category: 'PROCESS_ERROR',
      });
    }

    if (Number(procInfo.ProcessId) !== postmasterPid) {
      throw new EvidenceLedgerPreflightError(
        `postmaster_process_id_mismatch: expected ${postmasterPid}, got ${procInfo.ProcessId}`,
        { category: 'PROCESS_NOT_FOUND' }
      );
    }

    // Exact normalized path check for postgres.exe
    const actualExe = procInfo.ExecutablePath || '';
    if (normalizePath(actualExe) !== normalizePath(expectedPostgresExe)) {
      throw new EvidenceLedgerPreflightError(
        `invalid_postmaster_executable: expected ${expectedPostgresExe}, got ${actualExe}`,
        { category: 'EXECUTABLE_MISMATCH' }
      );
    }

    // Robust tokenized command line -D flag validation
    extractAndValidatePostmasterDataDir(procInfo.CommandLine || '', dataDir);

    // Positive evidence of process owner verification
    const actualOwner = typeof procInfo.Owner === 'string' ? procInfo.Owner.trim() : '';
    if (!actualOwner) {
      throw new EvidenceLedgerPreflightError(
        'missing_process_owner: CIM process returned missing or empty Owner',
        { category: 'PROCESS_OWNER_MISSING' }
      );
    }
    if (actualOwner.toLowerCase() !== expectedUser.toLowerCase()) {
      throw new EvidenceLedgerPreflightError(
        `postmaster_process_owner_mismatch: expected '${expectedUser}', got '${actualOwner}'`,
        { category: 'PROCESS_OWNER_MISMATCH' }
      );
    }
  }

  return { postmasterPid, dataDir, port: 5433 };
}

/**
 * Validates exactly one listener on 127.0.0.1:5433, active protected service postgresql-x64-17,
 * and active protected listener on port 5432.
 */
export function validatePortListeners({
  postmasterPid,
  execCommand = defaultExecCommand,
} = {}) {
  if (process.platform !== 'win32') {
    return { verified: true };
  }

  // 1. Port 5433 listener check: exactly one listener on 127.0.0.1:5433 owned by postmasterPid
  let connJson = '';
  try {
    connJson = execCommand('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-NetTCPConnection -LocalPort 5433 -State Listen -ErrorAction Stop | Select-Object LocalAddress, LocalPort, OwningProcess | ConvertTo-Json',
    ]);
  } catch {
    throw new EvidenceLedgerPreflightError('net_tcp_connection_failed_port_5433: query failed', {
      category: 'NETWORK_CHECK_FAILED',
    });
  }

  if (!connJson || connJson.trim().length === 0) {
    throw new EvidenceLedgerPreflightError(
      'no_listener_on_port_5433: disposable cluster is not listening',
      { category: 'PORT_NOT_LISTENING' }
    );
  }

  let conns;
  try {
    const parsed = JSON.parse(connJson);
    conns = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    throw new EvidenceLedgerPreflightError('failed_to_parse_listener_json: malformed JSON from port 5433 query', {
      category: 'NETWORK_CHECK_FAILED',
    });
  }

  if (conns.length !== 1) {
    throw new EvidenceLedgerPreflightError(
      `disposable_listener_count_invalid: expected exactly 1 listener on port 5433, found ${conns.length}`,
      { category: 'DISPOSABLE_LISTENER_INVALID' }
    );
  }

  const conn = conns[0];
  if (!conn || typeof conn !== 'object') {
    throw new EvidenceLedgerPreflightError('disposable_listener_invalid: missing connection object', {
      category: 'DISPOSABLE_LISTENER_INVALID',
    });
  }

  if (conn.LocalAddress !== '127.0.0.1') {
    throw new EvidenceLedgerPreflightError(
      `non_loopback_listener_detected: port 5433 listening on ${conn.LocalAddress}`,
      { category: 'NON_LOOPBACK_LISTENER' }
    );
  }

  if (Number(conn.LocalPort) !== 5433) {
    throw new EvidenceLedgerPreflightError(
      `port_5433_port_mismatch: expected 5433, got ${conn.LocalPort}`,
      { category: 'PORT_MISMATCH' }
    );
  }

  if (postmasterPid && Number(conn.OwningProcess) !== Number(postmasterPid)) {
    throw new EvidenceLedgerPreflightError(
      `port_5433_owner_mismatch: expected PID ${postmasterPid}, got ${conn.OwningProcess}`,
      { category: 'PORT_OWNER_MISMATCH' }
    );
  }

  // 2. Protected Windows service check: postgresql-x64-17 (positive evidence required)
  let svcJson = '';
  try {
    svcJson = execCommand('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-Service -Name "postgresql-x64-17" -ErrorAction Stop | Select-Object Status, ServiceName | ConvertTo-Json',
    ]);
  } catch {
    throw new EvidenceLedgerPreflightError('protected_service_query_failed: unable to query postgresql-x64-17', {
      category: 'PROTECTED_SERVICE_STATE',
    });
  }

  if (!svcJson || svcJson.trim().length === 0) {
    throw new EvidenceLedgerPreflightError(
      'protected_service_missing: postgresql-x64-17 service not found',
      { category: 'PROTECTED_SERVICE_STATE' }
    );
  }

  let svcInfo;
  try {
    svcInfo = JSON.parse(svcJson);
  } catch {
    throw new EvidenceLedgerPreflightError('protected_service_malformed_json: failed to parse service info JSON', {
      category: 'PROTECTED_SERVICE_STATE',
    });
  }

  if (!svcInfo || typeof svcInfo !== 'object' || svcInfo.ServiceName !== 'postgresql-x64-17') {
    throw new EvidenceLedgerPreflightError(
      'protected_service_invalid: unexpected service object',
      { category: 'PROTECTED_SERVICE_STATE' }
    );
  }

  const isRunning = svcInfo.Status === 4 || svcInfo.Status === 'Running';
  if (!isRunning) {
    throw new EvidenceLedgerPreflightError(
      `protected_service_not_running: postgresql-x64-17 status is ${svcInfo.Status}`,
      { category: 'PROTECTED_SERVICE_STATE' }
    );
  }

  // 3. Port 5432 listener check: positive evidence required, must NOT be owned by postmasterPid
  let prodConnJson = '';
  try {
    prodConnJson = execCommand('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-NetTCPConnection -LocalPort 5432 -State Listen -ErrorAction Stop | Select-Object LocalAddress, LocalPort, OwningProcess | ConvertTo-Json',
    ]);
  } catch {
    throw new EvidenceLedgerPreflightError('protected_port_query_failed: unable to query port 5432', {
      category: 'NETWORK_CHECK_FAILED',
    });
  }

  if (!prodConnJson || prodConnJson.trim().length === 0) {
    throw new EvidenceLedgerPreflightError(
      'protected_port_5432_not_listening: positive evidence of port 5432 required',
      { category: 'PROTECTED_PORT_MISSING' }
    );
  }

  let prodConns;
  try {
    const parsed = JSON.parse(prodConnJson);
    prodConns = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    throw new EvidenceLedgerPreflightError('protected_port_5432_malformed_json: failed to parse port 5432 JSON', {
      category: 'NETWORK_CHECK_FAILED',
    });
  }

  if (prodConns.length === 0) {
    throw new EvidenceLedgerPreflightError(
      'protected_port_5432_not_listening: positive evidence of port 5432 required',
      { category: 'PROTECTED_PORT_MISSING' }
    );
  }

  for (const c of prodConns) {
    if (!c || typeof c !== 'object') {
      throw new EvidenceLedgerPreflightError('protected_port_5432_malformed_entry: invalid listener entry', {
        category: 'NETWORK_CHECK_FAILED',
      });
    }
    if (postmasterPid && Number(c.OwningProcess) === Number(postmasterPid)) {
      throw new EvidenceLedgerPreflightError(
        'disposable_postmaster_bound_to_port_5432: port collision detected',
        { category: 'PORT_COLLISION' }
      );
    }
  }

  return { port5433Verified: true, localAddress: '127.0.0.1', protectedServiceVerified: true };
}

/**
 * Validates configuration file SHA-256 hashes and migration source hashes.
 */
export function validateConfigurationHashes({
  dataDir = DEFAULT_DATA_DIR,
  repoRoot = EXPECTED_REPO_ROOT,
  repoPath,
  expectedPostgresqlConfHash = EXPECTED_POSTGRESQL_CONF_HASH,
  expectedPgHbaConfHash = EXPECTED_PG_HBA_CONF_HASH,
  expectedMigrationHashes = EXPECTED_MIGRATION_HASHES,
  fsModule = fs,
  cryptoModule = crypto,
} = {}) {
  const effectiveRepoRoot = repoPath ?? repoRoot;

  // 1. postgresql.conf
  const confPath = path.join(dataDir, 'postgresql.conf');
  if (!fsModule.existsSync(confPath)) {
    throw new EvidenceLedgerPreflightError(`missing_postgresql_conf: ${confPath}`, {
      category: 'CONFIG_MISSING',
    });
  }
  const confHash = cryptoModule
    .createHash('sha256')
    .update(fsModule.readFileSync(confPath))
    .digest('hex')
    .toUpperCase();
  if (confHash !== expectedPostgresqlConfHash.toUpperCase()) {
    throw new EvidenceLedgerPreflightError(
      `postgresql_conf_hash_mismatch: expected ${expectedPostgresqlConfHash}, got ${confHash}`,
      { category: 'CONFIG_HASH_MISMATCH' }
    );
  }

  // 2. pg_hba.conf
  const hbaPath = path.join(dataDir, 'pg_hba.conf');
  if (!fsModule.existsSync(hbaPath)) {
    throw new EvidenceLedgerPreflightError(`missing_pg_hba_conf: ${hbaPath}`, {
      category: 'CONFIG_MISSING',
    });
  }
  const hbaHash = cryptoModule
    .createHash('sha256')
    .update(fsModule.readFileSync(hbaPath))
    .digest('hex')
    .toUpperCase();
  if (hbaHash !== expectedPgHbaConfHash.toUpperCase()) {
    throw new EvidenceLedgerPreflightError(
      `pg_hba_conf_hash_mismatch: expected ${expectedPgHbaConfHash}, got ${hbaHash}`,
      { category: 'CONFIG_HASH_MISMATCH' }
    );
  }

  // 3. Migration files
  for (const [relPath, expHash] of Object.entries(expectedMigrationHashes)) {
    const fullPath = path.join(effectiveRepoRoot, relPath);
    if (!fsModule.existsSync(fullPath)) {
      throw new EvidenceLedgerPreflightError(`missing_migration_file: ${relPath}`, {
        category: 'MIGRATION_FILE_MISSING',
      });
    }
    const actualHash = cryptoModule
      .createHash('sha256')
      .update(fsModule.readFileSync(fullPath))
      .digest('hex')
      .toUpperCase();
    if (actualHash !== expHash.toUpperCase()) {
      throw new EvidenceLedgerPreflightError(
        `migration_file_hash_mismatch for ${relPath}: expected ${expHash}, got ${actualHash}`,
        { category: 'MIGRATION_HASH_MISMATCH' }
      );
    }
  }

  return { confHash, hbaHash, migrationsVerified: true };
}

/**
 * Validates CA and Server TLS certificates: existence, exact subject equality, issuer relationship, and validity window.
 */
export function validateCertificates({
  sslDir = DEFAULT_SSL_DIR,
  expectedCaSubject = EXPECTED_CA_SUBJECT,
  expectedServerSubject = EXPECTED_SERVER_SUBJECT,
  now = new Date(),
  fsModule = fs,
  cryptoModule = crypto,
} = {}) {
  const caPath = path.join(sslDir, 'ca.crt');
  const serverPath = path.join(sslDir, 'server.crt');

  if (!fsModule.existsSync(caPath)) {
    throw new EvidenceLedgerPreflightError(`missing_ca_certificate: ${caPath}`, {
      category: 'TLS_CA_MISSING',
    });
  }
  if (!fsModule.existsSync(serverPath)) {
    throw new EvidenceLedgerPreflightError(`missing_server_certificate: ${serverPath}`, {
      category: 'TLS_SERVER_CERT_MISSING',
    });
  }

  const caPem = fsModule.readFileSync(caPath, 'utf8');
  const serverPem = fsModule.readFileSync(serverPath, 'utf8');

  let caCert;
  try {
    caCert = new cryptoModule.X509Certificate(caPem);
  } catch (err) {
    throw new EvidenceLedgerPreflightError(`invalid_ca_certificate_pem: ${err.message}`, {
      category: 'TLS_CA_INVALID',
    });
  }

  let serverCert;
  try {
    serverCert = new cryptoModule.X509Certificate(serverPem);
  } catch (err) {
    throw new EvidenceLedgerPreflightError(`invalid_server_certificate_pem: ${err.message}`, {
      category: 'TLS_SERVER_CERT_INVALID',
    });
  }

  // Exact Subject equality checks (normalize whitespace/newlines)
  const normalizedCaSubject = caCert.subject.replace(/[\r\n]+/g, ', ').trim();
  const normalizedExpectedCaSubject = expectedCaSubject.replace(/[\r\n]+/g, ', ').trim();
  if (normalizedCaSubject !== normalizedExpectedCaSubject) {
    throw new EvidenceLedgerPreflightError(
      `ca_subject_mismatch: expected '${normalizedExpectedCaSubject}', got '${normalizedCaSubject}'`,
      { category: 'CA_SUBJECT_MISMATCH' }
    );
  }

  const normalizedServerSubject = serverCert.subject.replace(/[\r\n]+/g, ', ').trim();
  const normalizedExpectedServerSubject = expectedServerSubject.replace(/[\r\n]+/g, ', ').trim();
  if (normalizedServerSubject !== normalizedExpectedServerSubject) {
    throw new EvidenceLedgerPreflightError(
      `server_subject_mismatch: expected '${normalizedExpectedServerSubject}', got '${normalizedServerSubject}'`,
      { category: 'SERVER_SUBJECT_MISMATCH' }
    );
  }

  // Validity windows
  const caValidFrom = new Date(caCert.validFrom);
  const caValidTo = new Date(caCert.validTo);
  if (now < caValidFrom || now > caValidTo) {
    throw new EvidenceLedgerPreflightError(
      `ca_certificate_expired_or_not_yet_valid: valid between ${caCert.validFrom} and ${caCert.validTo}`,
      { category: 'CA_EXPIRED' }
    );
  }

  const serverValidFrom = new Date(serverCert.validFrom);
  const serverValidTo = new Date(serverCert.validTo);
  if (now < serverValidFrom || now > serverValidTo) {
    throw new EvidenceLedgerPreflightError(
      `server_certificate_expired_or_not_yet_valid: valid between ${serverCert.validFrom} and ${serverCert.validTo}`,
      { category: 'SERVER_CERT_EXPIRED' }
    );
  }

  // Cryptographic Issuer relationship
  if (typeof serverCert.verify === 'function') {
    const isVerified = serverCert.verify(caCert.publicKey);
    if (!isVerified) {
      throw new EvidenceLedgerPreflightError('server_certificate_signature_verification_failed', {
        category: 'CERTIFICATE_CHAIN_INVALID',
      });
    }
  }

  return {
    caSubject: caCert.subject,
    serverSubject: serverCert.subject,
    caValidTo: caCert.validTo,
    serverValidTo: serverCert.validTo,
    cryptographicallyVerified: true,
  };
}

/**
 * Validates environment variables: fails closed on prohibited migration, runtime URL,
 * and routing variables matching B2-H4-V4 specifications, even if defined as empty string.
 */
export function validateEnvironmentVariables({ env = process.env } = {}) {
  // 1. Exact prohibited variables check
  for (const key of EXACT_PROHIBITED_ENV_VARS) {
    if (Object.prototype.hasOwnProperty.call(env, key) || key in env) {
      if (env[key] !== undefined) {
        throw new EvidenceLedgerPreflightError(
          `prohibited_environment_variable_present: ${key} is defined in environment`,
          { category: 'ENV_PROHIBITED_VARIABLE' }
        );
      }
    }
  }

  // 2. Prefix and routing checks (EVIDENCE_LEDGER_MIGRATION_* and PG* variables)
  for (const key of Object.keys(env)) {
    if (env[key] === undefined) continue;

    if (key.startsWith('EVIDENCE_LEDGER_MIGRATION_')) {
      throw new EvidenceLedgerPreflightError(
        `prohibited_environment_variable_present: ${key} is defined in environment`,
        { category: 'ENV_PROHIBITED_VARIABLE' }
      );
    }

    if (/^PG[A-Z0-9_]/i.test(key) && !EXACT_PROHIBITED_ENV_VARS.includes(key)) {
      throw new EvidenceLedgerPreflightError(
        `prohibited_environment_variable_present: ${key} is defined in environment`,
        { category: 'ENV_PROHIBITED_VARIABLE' }
      );
    }
  }

  // 3. Report only variable names, never values
  const detectedMigrationVariables = [];
  for (const key of Object.keys(env)) {
    if (key.startsWith('EVIDENCE_LEDGER_') || key.startsWith('DATABASE_')) {
      detectedMigrationVariables.push(key);
    }
  }

  return {
    productionConfirmAbsent: true,
    detectedMigrationVariables,
  };
}

/**
 * Parameter-free operational offline infrastructure preflight entrypoint.
 * Fails closed on any caller-supplied options or argument overrides.
 * Uses fixed production validators and fixed repository constants.
 */
export async function runOfflinePreflight(options) {
  if (options !== undefined && Object.keys(options).length > 0) {
    const key = Object.keys(options)[0];
    throw new EvidenceLedgerPreflightError(
      `unauthorized_operational_option: runOfflinePreflight is a parameter-free operational entrypoint, received option '${key}'`,
      { category: 'UNAUTHORIZED_OPERATIONAL_OPTION' }
    );
  }

  const repoState = validateOperationalRepoState();
  const identityState = validateWindowsIdentity({
    expectedUser: DEFAULT_EXPECTED_USER,
    osModule: os,
    execCommand: defaultExecCommand,
  });
  const postmasterState = validatePostmasterProcess({
    dataDir: DEFAULT_DATA_DIR,
    expectedPostgresExe: EXPECTED_POSTGRES_EXE,
    expectedUser: DEFAULT_EXPECTED_USER,
    fsModule: fs,
    execCommand: defaultExecCommand,
  });
  const portState = validatePortListeners({
    postmasterPid: postmasterState.postmasterPid,
    execCommand: defaultExecCommand,
  });
  const configState = validateConfigurationHashes({
    dataDir: DEFAULT_DATA_DIR,
    repoRoot: EXPECTED_REPO_ROOT,
    fsModule: fs,
    cryptoModule: crypto,
  });
  const certState = validateCertificates({
    sslDir: DEFAULT_SSL_DIR,
    expectedCaSubject: EXPECTED_CA_SUBJECT,
    expectedServerSubject: EXPECTED_SERVER_SUBJECT,
    fsModule: fs,
    cryptoModule: crypto,
  });
  const envState = validateEnvironmentVariables({
    env: process.env,
  });

  return {
    status: 'passed',
    timestamp: new Date().toISOString(),
    repo: repoState,
    identity: identityState,
    postmaster: postmasterState,
    ports: portState,
    config: configState,
    certificates: certState,
    environment: envState,
  };
}

/**
 * Separately identified test evaluation orchestrator for offline infrastructure preflight.
 * Accepts mocked dependencies and test options for isolated unit testing.
 */
export async function evaluateOfflinePreflightForTest(options = {}) {
  const repoState = evaluateRepoStateForTest(options);
  const identityState = validateWindowsIdentity(options);
  const postmasterState = validatePostmasterProcess(options);
  const portState = validatePortListeners({
    ...options,
    postmasterPid: postmasterState.postmasterPid,
  });
  const configState = validateConfigurationHashes(options);
  const certState = validateCertificates(options);
  const envState = validateEnvironmentVariables(options);

  return {
    status: 'passed',
    timestamp: new Date().toISOString(),
    repo: repoState,
    identity: identityState,
    postmaster: postmasterState,
    ports: portState,
    config: configState,
    certificates: certState,
    environment: envState,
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
    runOfflinePreflight()
      .then((report) => {
        console.log(JSON.stringify(report, null, 2));
        console.log('\n[PASS] Evidence Ledger Offline Infrastructure Preflight Verified.');
        process.exit(0);
      })
      .catch((err) => {
        const category = err instanceof EvidenceLedgerPreflightError ? err.category : 'FATAL_ERROR';
        console.error(`\n[FAIL] Preflight Failed [${category}]: ${err.message}`);
        process.exit(1);
      });
  }
}
