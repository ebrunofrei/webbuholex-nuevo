import { WORKSPACE_MESSAGE_KEY_BYTES } from "@/lib/security/workspace-message-encryption";
import type { HermesProviderBoundaryLimits } from "@/lib/hermes/control/hermes-provider-boundary-coordinator";
import { readOpenAIWorkspaceConversationConfig } from "./adapters/openai-workspace-conversation-config";

export type WorkspaceConversationProviderKind = "simulated" | "openai";

export type WorkspaceDeploymentEnvironment =
  | "production"
  | "staging"
  | "test"
  | "development";

export interface WorkspaceConversationProviderPolicy {
  readonly environment: WorkspaceDeploymentEnvironment;
  readonly providerKind: WorkspaceConversationProviderKind;
}

export interface WorkspaceConversationManagementConfig {
  readonly encryptionKey: Buffer;
  readonly encryptionKeyVersion: string;
}

export interface WorkspaceConversationConfig {
  readonly encryptionKey: Buffer;
  readonly encryptionKeyVersion: string;
  readonly fingerprintSecret: string;
  readonly tokenSecret: string;
  readonly limits: HermesProviderBoundaryLimits;
  readonly providerKind: WorkspaceConversationProviderKind;
  readonly killSwitch: boolean;
}

export class WorkspaceConversationConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceConversationConfigError";
  }
}

export const DEFAULT_WORKSPACE_CONVERSATION_LIMITS: HermesProviderBoundaryLimits = {
  concurrencyLimit: 5,
  dailyProviderCallLimit: 50,
  leaseTtlSeconds: 75,
};

const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/;

function parseEncryptionKey(raw: string | undefined): Buffer {
  if (!raw || raw.trim().length === 0) {
    throw new WorkspaceConversationConfigError(
      "WORKSPACE_MESSAGE_ENCRYPTION_KEY is required and must not be empty"
    );
  }

  const trimmed = raw.trim();
  if (HEX_64_REGEX.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }

  const utf8Buf = Buffer.from(trimmed, "utf8");
  if (utf8Buf.length === WORKSPACE_MESSAGE_KEY_BYTES) {
    return utf8Buf;
  }

  throw new WorkspaceConversationConfigError(
    `WORKSPACE_MESSAGE_ENCRYPTION_KEY must resolve to exactly ${WORKSPACE_MESSAGE_KEY_BYTES} bytes (64-character hex string or 32 UTF-8 bytes)`
  );
}

function parseSecret(
  raw: string | undefined,
  name: string,
  minLen: number
): string {
  if (!raw || raw.trim().length === 0) {
    throw new WorkspaceConversationConfigError(
      `${name} is required and must not be empty`
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length < minLen) {
    throw new WorkspaceConversationConfigError(
      `${name} must contain at least ${minLen} characters`
    );
  }
  return trimmed;
}

function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number
): number {
  if (raw === undefined || raw.trim().length === 0) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new WorkspaceConversationConfigError(
      `${name} must be a positive integer between ${min} and ${max}`
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new WorkspaceConversationConfigError(
      `${name} must be a positive integer between ${min} and ${max}`
    );
  }
  return parsed;
}

export function readWorkspaceConversationManagementConfig(
  env: Partial<NodeJS.ProcessEnv> = process.env
): WorkspaceConversationManagementConfig {
  const encryptionKey = parseEncryptionKey(env.WORKSPACE_MESSAGE_ENCRYPTION_KEY);

  const rawKeyVersion = env.WORKSPACE_MESSAGE_KEY_VERSION?.trim();
  const encryptionKeyVersion =
    rawKeyVersion && rawKeyVersion.length > 0 ? rawKeyVersion : "v1";

  return {
    encryptionKey,
    encryptionKeyVersion,
  };
}

export const MANDATORY_WORKSPACE_DATABASE_URL_KEYS = [
  "DATABASE_WORKSPACE_COORDINATOR_URL",
  "DATABASE_HERMES_CONTROL_URL",
  "DATABASE_WORKSPACE_PRIVATE_URL",
] as const;

export function validateSimulatedLoopbackDatabaseUrls(
  env: Partial<NodeJS.ProcessEnv>
): void {
  for (const key of MANDATORY_WORKSPACE_DATABASE_URL_KEYS) {
    const rawVal = env[key];
    if (typeof rawVal !== "string" || rawVal.trim().length === 0) {
      throw new WorkspaceConversationConfigError(
        `missing_required_database_url: ${key} is required and cannot be empty when workspace conversation provider is simulated`
      );
    }

    const trimmed = rawVal.trim();
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new WorkspaceConversationConfigError(
        `malformed_database_url: ${key} is not a valid URL`
      );
    }

    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== "postgres:" && protocol !== "postgresql:") {
      throw new WorkspaceConversationConfigError(
        `invalid_database_url_protocol: ${key} must use postgres: or postgresql: protocol`
      );
    }

    const rawHostname = parsed.hostname.toLowerCase();
    if (!rawHostname || rawHostname.length === 0) {
      throw new WorkspaceConversationConfigError(
        `invalid_database_url_host: ${key} does not contain a valid hostname`
      );
    }

    // Node.js URL parser normalizes IPv6 hostnames with brackets, e.g. "[::1]"
    const normalizedHostname = rawHostname.replace(/^\[|\]$/g, "");
    const isLoopback =
      normalizedHostname === "127.0.0.1" ||
      normalizedHostname === "localhost" ||
      normalizedHostname === "::1";

    if (!isLoopback) {
      throw new WorkspaceConversationConfigError(
        `simulated_provider_requires_local_loopback: ${key} host is not a local loopback interface`
      );
    }
  }
}

export function resolveWorkspaceDeploymentEnvironment(
  env: Partial<NodeJS.ProcessEnv> = process.env
): WorkspaceDeploymentEnvironment {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const appEnv = env.APP_ENV?.trim().toLowerCase();
  const vercelEnv = env.VERCEL_ENV?.trim().toLowerCase();

  // 1. Validate known values if present
  if (
    nodeEnv &&
    nodeEnv !== "production" &&
    nodeEnv !== "development" &&
    nodeEnv !== "test"
  ) {
    throw new WorkspaceConversationConfigError(
      `unknown_environment_configuration: unrecognized NODE_ENV '${nodeEnv}'`
    );
  }

  if (
    appEnv &&
    appEnv !== "production" &&
    appEnv !== "staging" &&
    appEnv !== "development" &&
    appEnv !== "local" &&
    appEnv !== "test"
  ) {
    throw new WorkspaceConversationConfigError(
      `unknown_environment_configuration: unrecognized APP_ENV '${appEnv}'`
    );
  }

  if (
    vercelEnv &&
    vercelEnv !== "production" &&
    vercelEnv !== "preview" &&
    vercelEnv !== "development"
  ) {
    throw new WorkspaceConversationConfigError(
      `unknown_environment_configuration: unrecognized VERCEL_ENV '${vercelEnv}'`
    );
  }

  // 2. Cross-variable contradiction checks
  if (appEnv === "production" && nodeEnv === "development") {
    throw new WorkspaceConversationConfigError(
      "contradictory_environment_configuration: APP_ENV=production cannot be combined with NODE_ENV=development"
    );
  }
  if (appEnv === "staging" && nodeEnv === "production") {
    throw new WorkspaceConversationConfigError(
      "contradictory_environment_configuration: APP_ENV=staging cannot be combined with NODE_ENV=production"
    );
  }
  if (vercelEnv === "production" && appEnv === "staging") {
    throw new WorkspaceConversationConfigError(
      "contradictory_environment_configuration: VERCEL_ENV=production cannot be combined with APP_ENV=staging"
    );
  }
  if (vercelEnv === "preview" && appEnv === "production") {
    throw new WorkspaceConversationConfigError(
      "contradictory_environment_configuration: VERCEL_ENV=preview cannot be combined with APP_ENV=production"
    );
  }
  if (vercelEnv === "production" && nodeEnv === "development") {
    throw new WorkspaceConversationConfigError(
      "contradictory_environment_configuration: VERCEL_ENV=production cannot be combined with NODE_ENV=development"
    );
  }
  if (vercelEnv === "preview" && nodeEnv === "development" && appEnv !== "staging") {
    throw new WorkspaceConversationConfigError(
      "contradictory_environment_configuration: VERCEL_ENV=preview cannot be combined with NODE_ENV=development"
    );
  }

  // 3. Positive match for Production
  if (
    nodeEnv === "production" ||
    appEnv === "production" ||
    vercelEnv === "production"
  ) {
    return "production";
  }

  // 4. Positive match for Staging
  if (appEnv === "staging" || vercelEnv === "preview") {
    return "staging";
  }

  // 5. Positive match for Test
  if (nodeEnv === "test" || appEnv === "test") {
    return "test";
  }

  // 6. Positive match for Development (strictly recognized)
  if (
    nodeEnv === "development" ||
    appEnv === "development" ||
    appEnv === "local" ||
    vercelEnv === "development"
  ) {
    if (nodeEnv && nodeEnv !== "development") {
      throw new WorkspaceConversationConfigError(
        `contradictory_environment_configuration: NODE_ENV=${nodeEnv} cannot be combined with development environment`
      );
    }
    return "development";
  }

  // 7. Unknown or incomplete environment: fail closed (NO permissive fallback)
  throw new WorkspaceConversationConfigError(
    "unrecognized_deployment_environment: deployment environment is unknown or not explicitly recognized (expected production, staging, test, or development)"
  );
}

export function resolveWorkspaceConversationProviderPolicy(
  env: Partial<NodeJS.ProcessEnv> = process.env,
  options: { readonly isTestIsolatedInjection?: boolean } = {}
): WorkspaceConversationProviderPolicy {
  const environment = resolveWorkspaceDeploymentEnvironment(env);
  const rawProvider = env.WORKSPACE_CONVERSATION_PROVIDER?.trim().toLowerCase();

  // Production prohibition (Rule III.A)
  if (environment === "production") {
    if (rawProvider === "simulated") {
      throw new WorkspaceConversationConfigError(
        "simulated_provider_prohibited_in_production: SimulatedWorkspaceConversationProvider is strictly prohibited in production environments"
      );
    }
    if (
      env.WORKSPACE_CONVERSATION_ENABLE_SIMULATOR === "true" ||
      env.WORKSPACE_CONVERSATION_ALLOW_SIMULATOR === "true"
    ) {
      throw new WorkspaceConversationConfigError(
        "simulation_override_prohibited_in_production: Simulation exception flags are strictly prohibited in production environments"
      );
    }
    if (rawProvider === "openai") {
      return {
        environment: "production",
        providerKind: "openai",
      };
    }
    throw new WorkspaceConversationConfigError(
      "real_conversational_provider_missing: No authorized real conversational LLM provider is configured for production"
    );
  }

  // Staging prohibition (Rule III.B)
  if (environment === "staging") {
    if (rawProvider === "simulated") {
      throw new WorkspaceConversationConfigError(
        "simulated_provider_prohibited_in_staging: SimulatedWorkspaceConversationProvider is strictly prohibited in staging environments"
      );
    }
    if (
      env.WORKSPACE_CONVERSATION_ENABLE_SIMULATOR === "true" ||
      env.WORKSPACE_CONVERSATION_ALLOW_SIMULATOR === "true"
    ) {
      throw new WorkspaceConversationConfigError(
        "simulation_override_prohibited_in_staging: Simulation exception flags are strictly prohibited in staging environments"
      );
    }
    if (rawProvider === "openai") {
      return {
        environment: "staging",
        providerKind: "openai",
      };
    }
    throw new WorkspaceConversationConfigError(
      "real_conversational_provider_missing: No authorized real conversational LLM provider is configured for staging"
    );
  }

  // Reject unsupported / invalid provider names across non-production environments
  if (rawProvider && rawProvider !== "simulated" && rawProvider !== "openai") {
    throw new WorkspaceConversationConfigError(
      `invalid_workspace_conversation_provider: unknown or unsupported provider '${rawProvider}'`
    );
  }

  // Automated test environment (Rule III.D)
  if (environment === "test") {
    if (rawProvider === "openai") {
      return {
        environment: "test",
        providerKind: "openai",
      };
    }
    if (rawProvider === "simulated" || options.isTestIsolatedInjection) {
      return {
        environment: "test",
        providerKind: "simulated",
      };
    }
    throw new WorkspaceConversationConfigError(
      "workspace_conversation_provider_unconfigured: in test environment, WORKSPACE_CONVERSATION_PROVIDER must be explicitly set to 'simulated' or 'openai' or provided via test dependencies"
    );
  }

  // Local development (Rule III.C)
  if (environment === "development") {
    if (!rawProvider) {
      throw new WorkspaceConversationConfigError(
        "workspace_conversation_provider_unconfigured: in local development, provider must be explicitly selected (e.g. WORKSPACE_CONVERSATION_PROVIDER=simulated or WORKSPACE_CONVERSATION_PROVIDER=openai). NODE_ENV=development is not sufficient alone"
      );
    }

    if (rawProvider === "openai") {
      return {
        environment: "development",
        providerKind: "openai",
      };
    }

    // Nature of local execution: reject Vercel deployed markers or cloud execution indicators
    if (
      env.VERCEL === "1" ||
      env.VERCEL_ENV === "production" ||
      env.VERCEL_ENV === "preview" ||
      Boolean(env.AWS_LAMBDA_FUNCTION_NAME) ||
      Boolean(env.AWS_EXECUTION_ENV)
    ) {
      throw new WorkspaceConversationConfigError(
        "simulated_provider_prohibited_in_cloud_environment: Simulated provider is strictly prohibited in cloud or remote environments"
      );
    }

    // Validate mandatory database URLs
    validateSimulatedLoopbackDatabaseUrls(env);

    return {
      environment: "development",
      providerKind: "simulated",
    };
  }

  throw new WorkspaceConversationConfigError(
    "unrecognized_deployment_environment: unable to resolve valid deployment environment"
  );
}

export function parseWorkspaceConversationKillSwitch(
  raw: string | undefined
): boolean {
  if (raw === undefined || raw.trim().length === 0) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") {
    return true;
  }
  if (normalized === "false" || normalized === "0") {
    return false;
  }
  throw new WorkspaceConversationConfigError(
    `invalid_kill_switch_value: unrecognized WORKSPACE_CONVERSATION_KILL_SWITCH '${raw}'. Expected 'true', '1', 'false', '0', or unset`
  );
}

export function readWorkspaceConversationConfig(
  env: Partial<NodeJS.ProcessEnv> = process.env,
  options: { readonly isTestIsolatedInjection?: boolean } = {}
): WorkspaceConversationConfig {
  const encryptionKey = parseEncryptionKey(env.WORKSPACE_MESSAGE_ENCRYPTION_KEY);

  const rawKeyVersion = env.WORKSPACE_MESSAGE_KEY_VERSION?.trim();
  const encryptionKeyVersion =
    rawKeyVersion && rawKeyVersion.length > 0 ? rawKeyVersion : "v1";

  const fingerprintSecret = parseSecret(
    env.WORKSPACE_FINGERPRINT_SECRET,
    "WORKSPACE_FINGERPRINT_SECRET",
    32
  );

  const tokenSecret = parseSecret(
    env.WORKSPACE_TOKEN_SECRET,
    "WORKSPACE_TOKEN_SECRET",
    32
  );

  const concurrencyLimit = parseBoundedInt(
    env.HERMES_CONVERSATION_CONCURRENCY_LIMIT,
    DEFAULT_WORKSPACE_CONVERSATION_LIMITS.concurrencyLimit,
    "HERMES_CONVERSATION_CONCURRENCY_LIMIT",
    1,
    100
  );

  const dailyProviderCallLimit = parseBoundedInt(
    env.HERMES_CONVERSATION_DAILY_LIMIT,
    DEFAULT_WORKSPACE_CONVERSATION_LIMITS.dailyProviderCallLimit,
    "HERMES_CONVERSATION_DAILY_LIMIT",
    1,
    10000
  );

  const leaseTtlSeconds = parseBoundedInt(
    env.HERMES_CONVERSATION_LEASE_TTL_SECONDS,
    DEFAULT_WORKSPACE_CONVERSATION_LIMITS.leaseTtlSeconds,
    "HERMES_CONVERSATION_LEASE_TTL_SECONDS",
    30,
    300
  );

  const policy = resolveWorkspaceConversationProviderPolicy(env, options);

  const killSwitch = parseWorkspaceConversationKillSwitch(
    env.WORKSPACE_CONVERSATION_KILL_SWITCH
  );

  if (policy.providerKind === "openai" && !options.isTestIsolatedInjection) {
    try {
      readOpenAIWorkspaceConversationConfig(env);
    } catch (err: unknown) {
      if (err instanceof Error) {
        throw new WorkspaceConversationConfigError(err.message);
      }
      throw err;
    }
  }

  return {
    encryptionKey,
    encryptionKeyVersion,
    fingerprintSecret,
    tokenSecret,
    limits: {
      concurrencyLimit,
      dailyProviderCallLimit,
      leaseTtlSeconds,
    },
    providerKind: policy.providerKind,
    killSwitch,
  };
}

export function isWorkspaceConversationConfigured(
  env: Partial<NodeJS.ProcessEnv> = process.env
): boolean {
  try {
    readWorkspaceConversationConfig(env);
    const hasCoordinatorDb = Boolean(env.DATABASE_WORKSPACE_COORDINATOR_URL?.trim());
    const hasHermesDb = Boolean(env.DATABASE_HERMES_CONTROL_URL?.trim());
    return hasCoordinatorDb && hasHermesDb;
  } catch {
    return false;
  }
}
