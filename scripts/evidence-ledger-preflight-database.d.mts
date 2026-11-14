export interface DatabaseConnectionDetails {
  database: string;
  user: string;
  host: string;
  port: number;
  tlsVersion: string;
  tlsCipher: string;
  dataDir: string;
  readOnlyTransactionEnforced: boolean;
}

export interface DatabasePreflightReport {
  status: 'passed';
  timestamp: string;
  connection: DatabaseConnectionDetails;
}

export class EvidenceLedgerDatabasePreflightError extends Error {
  readonly category: string;
  readonly details: unknown;
  constructor(message: string, options?: { category?: string; details?: unknown });
}

export const TARGET_HOST: string;
export const TARGET_PORT: number;
export const TARGET_DATABASE: string;
export const TARGET_USER: string;
export const TARGET_SERVERNAME: string;
export const TARGET_CA_PATH: string;
export const TARGET_DATA_DIR: string;

export const DEFAULT_HOST: string;
export const DEFAULT_PORT: number;
export const DEFAULT_DATABASE: string;
export const DEFAULT_USER: string;
export const DEFAULT_SERVERNAME: string;
export const DEFAULT_CA_PATH: string;
export const DEFAULT_DATA_DIR: string;

export interface InteractiveTerminalStream {
  isTTY?: boolean;
  isRaw?: boolean;
  on(event: string, listener: (...args: unknown[]) => void): this;
  removeListener(event: string, listener: (...args: unknown[]) => void): this;
  resume?(): this;
  setRawMode?(mode: boolean): this;
}

export interface InteractiveOutputStream {
  write(chunk: string | Uint8Array): boolean;
}

export function sanitizePreflightErrorMessage(message: string): string;

export function promptMaskedPassword(
  promptText?: string,
  inputStream?: InteractiveTerminalStream,
  outputStream?: InteractiveOutputStream
): Promise<string>;

export function loadSslCa(caPath: string, fsModule?: unknown): string;

export interface DatabaseProbeTargetConfig {
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  expectedDataDir?: string;
  servername?: string;
}

export interface DatabasePreflightProbeSqlClient {
  begin(
    mode: string,
    callback: (tx: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>) => Promise<DatabaseConnectionDetails>
  ): Promise<DatabaseConnectionDetails>;
}

export interface DatabasePreflightProbeOptions {
  sqlClient: DatabasePreflightProbeSqlClient;
  targetConfig?: DatabaseProbeTargetConfig;
}

export function executeDatabasePreflightProbe(
  options: DatabasePreflightProbeOptions
): Promise<DatabaseConnectionDetails>;

export interface OperationalDatabasePreflightOptions {
  inputStream?: InteractiveTerminalStream;
  outputStream?: InteractiveOutputStream;
  [key: string]: unknown;
}

export function runDatabasePreflight(
  options?: OperationalDatabasePreflightOptions
): Promise<DatabasePreflightReport>;
