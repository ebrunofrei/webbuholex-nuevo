export interface RepoState {
  toplevel: string;
  repoRoot: string;
  branch: string;
  head: string;
  isAuditedBase: boolean;
  descendantFromAuditedBase: boolean;
  repositoryIntegrityVerified: boolean;
  mode?: string;
}

export interface WindowsIdentityState {
  currentUser: string;
  isElevated: boolean;
}

export interface PostmasterState {
  postmasterPid: number;
  dataDir: string;
  port: number;
}

export interface PortState {
  port5433Verified: boolean;
  localAddress?: string;
  verified?: boolean;
  protectedServiceVerified?: boolean;
}

export interface ConfigHashState {
  confHash: string;
  hbaHash: string;
  migrationsVerified: boolean;
}

export interface CertificateState {
  caSubject: string;
  serverSubject: string;
  caValidTo: string;
  serverValidTo: string;
  cryptographicallyVerified: boolean;
}

export interface EnvironmentVariableState {
  productionConfirmAbsent: boolean;
  detectedMigrationVariables: string[];
}

export interface OfflinePreflightReport {
  status: 'passed';
  timestamp: string;
  repo: RepoState;
  identity: WindowsIdentityState;
  postmaster: PostmasterState;
  ports: PortState;
  config: ConfigHashState;
  certificates: CertificateState;
  environment: EnvironmentVariableState;
}

export class EvidenceLedgerPreflightError extends Error {
  readonly category: string;
  readonly details: unknown;
  constructor(message: string, options?: { category?: string; details?: unknown });
}

export const AUDITED_BASE_HEAD: string;
export const EXPECTED_HEAD: string;
export const EXPECTED_BRANCH: string;
export const EXPECTED_REPO_NAME: string;
export const EXPECTED_REPO_ROOT: string;
export const DEFAULT_EXPECTED_USER: string;
export const DEFAULT_DATA_DIR: string;
export const DEFAULT_SSL_DIR: string;
export const EXPECTED_POSTGRES_EXE: string;
export const EXPECTED_POSTGRESQL_CONF_HASH: string;
export const EXPECTED_PG_HBA_CONF_HASH: string;
export const EXPECTED_MIGRATION_HASHES: Record<string, string>;
export const EXPECTED_CA_SUBJECT: string;
export const EXPECTED_SERVER_SUBJECT: string;
export const PERMITTED_DEVELOPMENT_UNTRACKED_FILES: readonly string[];
export const EXACT_PROHIBITED_ENV_VARS: readonly string[];

export function defaultExecCommand(command: string, args?: string[]): string;
export function defaultGitCommand(subcommand: string, args?: string[]): string;
export function defaultOsCommand(command: string, args?: string[]): string;

export function tokenizeCommandLine(cmdLine: string): string[];
export function extractAndValidatePostmasterDataDir(cmdLine: string, expectedDataDir: string): string;

export interface RepoEvaluationOptions {
  repoPath?: string;
  expectedRepoRoot?: string;
  expectedHead?: string;
  expectedBranch?: string;
  mode?: 'operational' | 'development';
  gitCommand?: (subcommand: string, args?: string[]) => string;
}

export function evaluateRepoStateForTest(options?: RepoEvaluationOptions): RepoState;
export function validateOperationalRepoState(): RepoState;
export function validateRepoState(options?: RepoEvaluationOptions): RepoState;

export function validateWindowsIdentity(options?: {
  expectedUser?: string;
  osModule?: unknown;
  execCommand?: (command: string, args?: string[]) => string;
}): WindowsIdentityState;

export function validatePostmasterProcess(options?: {
  dataDir?: string;
  expectedPostgresExe?: string;
  expectedUser?: string;
  fsModule?: unknown;
  execCommand?: (command: string, args?: string[]) => string;
}): PostmasterState;

export function validatePortListeners(options?: {
  postmasterPid?: number;
  execCommand?: (command: string, args?: string[]) => string;
}): PortState;

export function validateConfigurationHashes(options?: {
  dataDir?: string;
  repoRoot?: string;
  repoPath?: string;
  expectedPostgresqlConfHash?: string;
  expectedPgHbaConfHash?: string;
  expectedMigrationHashes?: Record<string, string>;
  fsModule?: unknown;
  cryptoModule?: unknown;
}): ConfigHashState;

export function validateCertificates(options?: {
  sslDir?: string;
  expectedCaSubject?: string;
  expectedServerSubject?: string;
  now?: Date;
  fsModule?: unknown;
  cryptoModule?: unknown;
}): CertificateState;

export function validateEnvironmentVariables(options?: {
  env?: Readonly<Record<string, string | undefined>>;
}): EnvironmentVariableState;

export interface OfflinePreflightTestOptions {
  repoPath?: string;
  expectedRepoRoot?: string;
  expectedHead?: string;
  expectedBranch?: string;
  expectedUser?: string;
  dataDir?: string;
  sslDir?: string;
  mode?: 'operational' | 'development';
  expectedPostgresExe?: string;
  expectedPostgresqlConfHash?: string;
  expectedPgHbaConfHash?: string;
  expectedMigrationHashes?: Record<string, string>;
  env?: Readonly<Record<string, string | undefined>>;
  fsModule?: unknown;
  cryptoModule?: unknown;
  osModule?: unknown;
  gitCommand?: (subcommand: string, args?: string[]) => string;
  execCommand?: (command: string, args?: string[]) => string;
}

export function evaluateOfflinePreflightForTest(
  options?: OfflinePreflightTestOptions
): Promise<OfflinePreflightReport>;

export function runOfflinePreflight(
  options?: Record<string, unknown>
): Promise<OfflinePreflightReport>;
