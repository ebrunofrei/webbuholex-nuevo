import { NextResponse } from "next/server";
import { resolvePolicyPendingRequestSchema } from "@/lib/hermes/control/hermes-administrative-contracts";
import {
  authorizeAdminHermesResolution,
  executeHermesAdminResolutionRuntime,
  validateAdminOrigin,
  sanitizeConflictMessage,
  PUBLIC_UNAUTHORIZED_MESSAGE,
  PUBLIC_ACCOUNTING_MISMATCH_MESSAGE,
} from "@/lib/hermes/control/hermes-administrative-runtime";
import { AuthorizationPersistenceError } from "@/database/repositories/authorization.errors";

export const runtime = "nodejs";

const MAX_HERMES_ADMIN_BODY_BYTES = 65536;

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
