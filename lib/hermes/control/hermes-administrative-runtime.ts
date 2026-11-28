import "server-only";
import { getWorkspaceSession } from "@/lib/auth/session";
import { getAuthorizationDatabase, getHermesControlAdminDatabase } from "@/database/client";
import { createAuthorizationRepository } from "@/database/repositories/authorization.repository";
import { AuthorizationPersistenceError } from "@/database/repositories/authorization.errors";
import { loadAuthenticationConfiguration } from "@/lib/authentication-configuration";
import { PostgresHermesAdministrativeRepository } from "./hermes-administrative-repository";
import {
  HermesAdministrativeCoordinator,
  createPostgresAdminRoleRunner,
} from "./hermes-administrative-coordinator";
import { FailClosedHermesEvidenceVerifier } from "./hermes-administrative-verifier";
import type {
  HermesAdminDecision,
  TrustedHermesAdminPrincipal,
  ResolvePolicyPendingResult,
} from "./hermes-administrative-contracts";
import type { PostgresAdminTransactionContext } from "./hermes-administrative-repository";

export type ResolveTrustedHermesAdminPrincipalResult =
  | {
    kind: "authorized";
    principal: TrustedHermesAdminPrincipal;
  }
  | { kind: "unauthenticated" }
  | { kind: "operator_not_mapped" }
  | { kind: "operator_inactive" }
  | { kind: "capability_missing"; missing: readonly string[] }
  | { kind: "operator_inconsistent" }
  | { kind: "authorization_unavailable" };

/**
 * Resolves trusted institutional operator identity and verifies required capabilities
 * server-side from session tokens. Zero trust in client-supplied operatorId.
 */
export async function authorizeAdminHermesResolution(
  decision: HermesAdminDecision
): Promise<ResolveTrustedHermesAdminPrincipalResult> {
  const session = await getWorkspaceSession();

  if (
    session.status !== "authenticated" ||
    (session.provider !== "auth0" && session.provider !== "supabase") ||
    !session.providerSubjectId ||
    session.providerSubjectId.trim() === ""
  ) {
    return { kind: "unauthenticated" };
  }

  try {
    const authDb = getAuthorizationDatabase();
    const authRepo = createAuthorizationRepository(authDb);
    const provider = session.provider;
    const externalSubjectId = session.providerSubjectId.trim();

    // 1. Verify primary resolution capability
    const primaryResult = await authRepo.resolveAuthorizedOperator(
      provider,
      externalSubjectId,
      "hermes:resolve_policy_pending"
    );

    if (primaryResult.kind !== "authorized") {
      if (primaryResult.kind === "capability_missing") {
        return { kind: "capability_missing", missing: ["hermes:resolve_policy_pending"] };
      }
      return primaryResult;
    }

    const operatorId = primaryResult.operatorId;
    const capabilities: string[] = ["hermes:resolve_policy_pending"];

    // 2. If decision is waive_commercial, verify secondary commercial waiver capability
    if (decision === "waive_commercial") {
      const waiverResult = await authRepo.resolveAuthorizedOperator(
        provider,
        externalSubjectId,
        "hermes:commercial_waiver"
      );

      if (waiverResult.kind !== "authorized") {
        if (waiverResult.kind === "capability_missing") {
          return { kind: "capability_missing", missing: ["hermes:commercial_waiver"] };
        }
        return waiverResult;
      }

      // Explicit fail-closed check: operatorId across both capabilities must be identical
      if (waiverResult.operatorId !== operatorId) {
        return { kind: "operator_inconsistent" };
      }

      capabilities.push("hermes:commercial_waiver");
    }

    return {
      kind: "authorized",
      principal: {
        operatorId,
        identitySource: "authenticated_session",
        capabilities,
      },
    };
  } catch (error) {
    if (error instanceof AuthorizationPersistenceError) {
      return { kind: "authorization_unavailable" };
    }
    throw error;
  }
}

/**
 * Factory for the production Hermes Administrative Coordinator.
 * Injects FailClosedHermesEvidenceVerifier to guarantee strict fail-closed posture
 * until live external authority connectors are provisioned.
 *
 * Uses getHermesControlAdminDatabase() exclusively, without fallback.
 */
export function createProductionHermesAdministrativeCoordinator(): HermesAdministrativeCoordinator<PostgresAdminTransactionContext> {
  const db = getHermesControlAdminDatabase();
  const repository = new PostgresHermesAdministrativeRepository();
  const roleRunner = createPostgresAdminRoleRunner(db);
  const evidenceVerifier = new FailClosedHermesEvidenceVerifier();

  return new HermesAdministrativeCoordinator({
    repository,
    roleRunner,
    evidenceVerifier,
  });
}

/**
 * Executes an administrative resolution request within the scoped operator context.
 * The operator identity is strictly bounded to the function call, avoiding singleton leaks.
 * Always constructs the production coordinator fail-closed; zero parameter substitution allowed.
 */
export async function executeHermesAdminResolutionRuntime(
  rawRequest: unknown,
  principal: TrustedHermesAdminPrincipal
): Promise<ResolvePolicyPendingResult> {
  const coordinator = createProductionHermesAdministrativeCoordinator();

  return await coordinator.resolvePolicyPending(rawRequest, principal);
}

export const PUBLIC_EVIDENCE_CONFLICT_MESSAGE =
  "Evidence verification failed: unverified or invalid administrative evidence.";
export const PUBLIC_CONCURRENCY_CONFLICT_MESSAGE =
  "Operation resolution conflict: the operation was already resolved or concurrently modified.";
export const PUBLIC_STATE_CONFLICT_MESSAGE =
  "Operation conflict: the operation state is not eligible for administrative resolution.";
export const PUBLIC_GENERIC_CONFLICT_MESSAGE =
  "Operation could not be resolved due to an administrative policy conflict.";
export const PUBLIC_ACCOUNTING_MISMATCH_MESSAGE =
  "Accounting integrity mismatch: aggregate quota balance does not match required units.";
export const PUBLIC_UNAUTHORIZED_MESSAGE =
  "Administrative operation is not authorized.";

export interface OriginValidationResult {
  readonly ok: boolean;
  readonly status: 403 | 503;
  readonly code: "forbidden" | "service_unavailable";
  readonly message: string;
}

/**
 * Resolves trusted administrative allowed origins under the following precedence and security policy:
 * 1. If HERMES_ADMIN_ALLOWED_ORIGINS is configured (defined):
 *    - It acts as the specific, strict authority for Hermes administrative operations.
 *    - If invalid or empty, it FAILS CLOSED (returns null) with NO silent fallback to general origins.
 * 2. If HERMES_ADMIN_ALLOWED_ORIGINS is not configured (undefined):
 *    - Fall back to the general authentication policy (AUTH_ALLOWED_ORIGINS), either via
 *      loadAuthenticationConfiguration(env) or explicit AUTH_ALLOWED_ORIGINS.
 * 3. General origins cannot widen a specific administrative policy when HERMES_ADMIN_ALLOWED_ORIGINS is present.
 * 4. All origins must be canonical, complete, and exact URLs (url.origin === originStr), without paths,
 *    trailing slashes, wildcards (*), or implicit subdomains.
 * 5. In production (NODE_ENV === "production"), HTTPS is mandatory regardless of AUTH_ENVIRONMENT.
 */
export function resolveTrustedAdminAllowedOrigins(
  env: Record<string, string | undefined> = process.env
): readonly string[] | null {
  const isProduction = env.NODE_ENV === "production";

  const validateOriginList = (raw: string): readonly string[] | null => {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;

    const items = trimmed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return null;

    const validated: string[] = [];
    for (const item of items) {
      let parsed: URL;
      try {
        parsed = new URL(item);
      } catch {
        return null;
      }

      if (parsed.origin !== item) {
        return null;
      }

      if (parsed.hostname.includes("*") || parsed.hostname.length === 0) {
        return null;
      }

      if (isProduction && parsed.protocol !== "https:") {
        return null;
      }

      validated.push(parsed.origin);
    }

    return validated.length > 0 ? validated : null;
  };

  // Branch A: Specific Hermes administrative configuration takes precedence
  if (env.HERMES_ADMIN_ALLOWED_ORIGINS !== undefined) {
    return validateOriginList(env.HERMES_ADMIN_ALLOWED_ORIGINS);
  }

  // Branch B: General authentication configuration fallback
  try {
    const authConfig = loadAuthenticationConfiguration(env);
    if (authConfig.status === "configured" || authConfig.status === "configured_for_test") {
      if (authConfig.allowedOrigins && authConfig.allowedOrigins.length > 0) {
        if (isProduction) {
          const allHttps = authConfig.allowedOrigins.every((o) => o.startsWith("https://"));
          if (!allHttps) return null;
        }
        return authConfig.allowedOrigins;
      }
    }
  } catch {
    // Continue to raw AUTH_ALLOWED_ORIGINS fallback
  }

  if (env.AUTH_ALLOWED_ORIGINS !== undefined) {
    return validateOriginList(env.AUTH_ALLOWED_ORIGINS);
  }

  return null;
}

/**
 * Validates request origin against institutional allowlist and anti-spoofing policies.
 * Host and X-Forwarded-Host are verified strictly without approximate split(":") comparisons.
 */
export function validateAdminOrigin(
  request: Request,
  env: Record<string, string | undefined> = process.env
): OriginValidationResult {
  const originHeader = request.headers.get("origin");

  if (!originHeader || originHeader.trim() === "" || originHeader.trim() === "null") {
    return {
      ok: false,
      status: 403,
      code: "forbidden",
      message: "Origin header is required and cannot be null",
    };
  }

  const trimmedOrigin = originHeader.trim();
  let originUrl: URL;
  try {
    originUrl = new URL(trimmedOrigin);
  } catch {
    return {
      ok: false,
      status: 403,
      code: "forbidden",
      message: "Malformed Origin header",
    };
  }

  if (originUrl.origin !== trimmedOrigin) {
    return {
      ok: false,
      status: 403,
      code: "forbidden",
      message: "Origin header must match canonical origin format",
    };
  }

  const isProduction = env.NODE_ENV === "production";
  if (isProduction && originUrl.protocol !== "https:") {
    return {
      ok: false,
      status: 403,
      code: "forbidden",
      message: "Insecure Origin scheme: HTTPS is required in production",
    };
  }

  const allowedOrigins = resolveTrustedAdminAllowedOrigins(env);
  if (!allowedOrigins || allowedOrigins.length === 0) {
    return {
      ok: false,
      status: 503,
      code: "service_unavailable",
      message: "Trusted origin policy is not configured or invalid",
    };
  }

  if (!allowedOrigins.includes(originUrl.origin)) {
    return {
      ok: false,
      status: 403,
      code: "forbidden",
      message: "Origin is not authorized",
    };
  }

  const hostHeader = request.headers.get("host");
  if (hostHeader !== null) {
    const trimmedHost = hostHeader.trim().toLowerCase();
    const expectedHost = originUrl.host.toLowerCase();

    // Exact host comparison without split(":") to prevent port mismatch bypass
    if (trimmedHost !== expectedHost) {
      return {
        ok: false,
        status: 403,
        code: "forbidden",
        message: "Host header does not match Origin",
      };
    }
  }

  const xForwardedHost = request.headers.get("x-forwarded-host");
  if (xForwardedHost !== null) {
    const trimmedXForwardedHost = xForwardedHost.trim().toLowerCase();

    // Reject multiple comma-separated hosts or ambiguous values
    if (trimmedXForwardedHost.includes(",") || trimmedXForwardedHost.includes(" ")) {
      return {
        ok: false,
        status: 403,
        code: "forbidden",
        message: "Ambiguous or malformed X-Forwarded-Host header",
      };
    }

    const expectedHost = originUrl.host.toLowerCase();
    if (trimmedXForwardedHost !== expectedHost) {
      return {
        ok: false,
        status: 403,
        code: "forbidden",
        message: "X-Forwarded-Host header does not match Origin",
      };
    }
  }

  return { ok: true, status: 403, code: "forbidden", message: "" };
}

/**
 * Sanitizes conflict messages to safe, predefined public constants.
 * Never echoes internal details, provider tokens, billing refs, SQL or exception dumps.
 */
export function sanitizeConflictMessage(msg: string | undefined): string {
  if (!msg || typeof msg !== "string") {
    return PUBLIC_GENERIC_CONFLICT_MESSAGE;
  }
  if (msg.startsWith("Evidence verification failed:")) {
    return PUBLIC_EVIDENCE_CONFLICT_MESSAGE;
  }
  if (
    msg.includes("already been resolved") ||
    msg.includes("concurrency") ||
    msg.includes("23505") ||
    msg.includes("idempotency")
  ) {
    return PUBLIC_CONCURRENCY_CONFLICT_MESSAGE;
  }
  if (msg.includes("state") || msg.includes("status")) {
    return PUBLIC_STATE_CONFLICT_MESSAGE;
  }
  return PUBLIC_GENERIC_CONFLICT_MESSAGE;
}
