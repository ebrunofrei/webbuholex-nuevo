import { NextResponse } from "next/server";
import { resolvePolicyPendingRequestSchema } from "@/lib/hermes/control/hermes-administrative-contracts";
import {
  authorizeAdminHermesResolution,
  executeHermesAdminResolutionRuntime,
} from "@/lib/hermes/control/hermes-administrative-runtime";
import { loadAuthenticationConfiguration } from "@/lib/authentication-configuration";
import { AuthorizationPersistenceError } from "@/database/repositories/authorization.errors";

export const runtime = "nodejs";

const MAX_HERMES_ADMIN_BODY_BYTES = 65536;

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

interface OriginValidationResult {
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

export async function POST(request: Request) {
  try {
    // 1. Origin verification
    const originCheck = validateAdminOrigin(request);
    if (!originCheck.ok) {
      return NextResponse.json(
        { success: false, error: { code: originCheck.code, message: originCheck.message } },
        { status: originCheck.status, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
      );
    }

    // 2. Content-Type verification
    const contentType = request.headers.get("content-type") || "";
    const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase();
    if (mediaType !== "application/json") {
      return NextResponse.json(
        { success: false, error: { code: "unsupported_media_type", message: "Content-Type must be application/json" } },
        { status: 415, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
      );
    }

    // 3. Content-Length header verification
    let declaredContentLength: number | null = null;
    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader !== null) {
      const trimmed = contentLengthHeader.trim();
      if (!/^\d+$/.test(trimmed)) {
        return NextResponse.json(
          { success: false, error: { code: "bad_request", message: "Invalid Content-Length header" } },
          { status: 400, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
        );
      }
      declaredContentLength = Number(trimmed);
      if (!Number.isSafeInteger(declaredContentLength) || declaredContentLength < 0) {
        return NextResponse.json(
          { success: false, error: { code: "bad_request", message: "Invalid Content-Length header" } },
          { status: 400, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
        );
      }
      if (declaredContentLength > MAX_HERMES_ADMIN_BODY_BYTES) {
        return NextResponse.json(
          { success: false, error: { code: "payload_too_large", message: "Payload exceeds 65536 bytes limit" } },
          { status: 413, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
        );
      }
    }

    // 4. Request body verification
    if (request.body === null) {
      return NextResponse.json(
        { success: false, error: { code: "bad_request", message: "Request body is required" } },
        { status: 400, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
      );
    }

    // 5. Bounded incremental stream consumption
    const reader = request.body.getReader();
    let bodyLength = 0;
    const chunks: Uint8Array[] = [];

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          bodyLength += value.byteLength;
          if (bodyLength > MAX_HERMES_ADMIN_BODY_BYTES) {
            await reader.cancel("Payload exceeds 65536 bytes limit");
            return NextResponse.json(
              { success: false, error: { code: "payload_too_large", message: "Payload exceeds 65536 bytes limit" } },
              { status: 413, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
            );
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (bodyLength === 0) {
      return NextResponse.json(
        { success: false, error: { code: "bad_request", message: "Request body cannot be empty" } },
        { status: 400, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
      );
    }

    if (declaredContentLength !== null && declaredContentLength !== bodyLength) {
      return NextResponse.json(
        { success: false, error: { code: "bad_request", message: "Content-Length header does not match actual body size" } },
        { status: 400, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
      );
    }

    // 6. Decode and parse JSON
    const totalBytes = new Uint8Array(bodyLength);
    let offset = 0;
    for (const chunk of chunks) {
      totalBytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const rawText = new TextDecoder("utf-8").decode(totalBytes);

    let jsonBody: unknown;
    try {
      jsonBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        { success: false, error: { code: "bad_request", message: "Invalid JSON syntax" } },
        { status: 400, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
      );
    }

    // 7. Strict Zod schema validation
    const parseResult = resolvePolicyPendingRequestSchema.safeParse(jsonBody);
    if (!parseResult.success) {
      const details = parseResult.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ");
      return NextResponse.json(
        { success: false, error: { code: "bad_request", message: `Validation failed: ${details}` } },
        { status: 400, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
      );
    }

    const validatedPayload = parseResult.data;

    // 8. Server-side Authentication & Institutional Authorization
    const authResult = await authorizeAdminHermesResolution(validatedPayload.decision);

    if (authResult.kind === "unauthenticated") {
      return NextResponse.json(
        { success: false, error: { code: "unauthorized" } },
        { status: 401, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
      );
    }

    if (
      authResult.kind === "operator_not_mapped" ||
      authResult.kind === "operator_inactive" ||
      authResult.kind === "capability_missing" ||
      authResult.kind === "operator_inconsistent"
    ) {
      return NextResponse.json(
        { success: false, error: { code: "forbidden" } },
        { status: 403, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
      );
    }

    if (authResult.kind === "authorization_unavailable") {
      return NextResponse.json(
        { success: false, error: { code: "service_unavailable" } },
        { status: 503, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
      );
    }

    const principal = authResult.principal;

    // 9. Runtime Execution (Fail-Closed)
    const result = await executeHermesAdminResolutionRuntime(validatedPayload, principal);

    // 10. Typed Response Mapping with Constant Sanitized Messages
    switch (result.kind) {
      case "resolved":
        return NextResponse.json(
          { success: true, data: result },
          { status: 200, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
        );

      case "already_resolved":
        return NextResponse.json(
          { success: true, data: result },
          { status: 200, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
        );

      case "conflict":
        return NextResponse.json(
          { success: false, error: { code: "conflict", message: sanitizeConflictMessage(result.message) } },
          { status: 409, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
        );

      case "unauthorized":
        return NextResponse.json(
          { success: false, error: { code: "forbidden", message: PUBLIC_UNAUTHORIZED_MESSAGE } },
          { status: 403, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
        );

      case "operation_not_found":
        return NextResponse.json(
          { success: false, error: { code: "not_found", message: "Operation not found" } },
          { status: 404, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
        );

      case "invalid_state":
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "invalid_state",
              currentStatus: result.currentStatus,
              currentQuotaStatus: result.currentQuotaStatus,
            },
          },
          { status: 422, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
        );

      case "accounting_mismatch":
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "conflict",
              message: PUBLIC_ACCOUNTING_MISMATCH_MESSAGE,
            },
          },
          { status: 409, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
        );
    }
  } catch (error: unknown) {
    const isConfigError =
      error instanceof Error &&
      (error.message === "hermes_control_admin_database_configuration_missing" ||
        error.message === "hermes_control_admin_database_configuration_invalid");

    const isPersistence =
      error instanceof AuthorizationPersistenceError || isConfigError;

    const code = isPersistence ? "service_unavailable" : "internal_error";
    const status = isPersistence ? 503 : 500;
    const message = isPersistence ? "Service temporarily unavailable" : "An unexpected error occurred";

    return NextResponse.json(
      { success: false, error: { code, message } },
      { status, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
    );
  }
}
