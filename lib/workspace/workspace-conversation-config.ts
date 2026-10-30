import { WORKSPACE_MESSAGE_KEY_BYTES } from "@/lib/security/workspace-message-encryption";
import type { HermesProviderBoundaryLimits } from "@/lib/hermes/control/hermes-provider-boundary-coordinator";

export interface WorkspaceConversationConfig {
  readonly encryptionKey: Buffer;
  readonly encryptionKeyVersion: string;
  readonly fingerprintSecret: string;
  readonly tokenSecret: string;
  readonly limits: HermesProviderBoundaryLimits;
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

export function readWorkspaceConversationConfig(
  env: Partial<NodeJS.ProcessEnv> = process.env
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
