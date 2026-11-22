import "server-only";
import { NextResponse } from "next/server";
import { getWorkspaceSession } from "@/lib/auth/session";
import type { WorkspaceSession } from "@/types/auth";
import {
  extractHermesSubjectIdentity,
  HermesSubjectIdentityValidationError,
} from "@/lib/hermes/control/hermes-subject-repository";
import { workspaceConversationHttpRequestSchema } from "@/lib/schemas/workspace-conversation-http";
import {
  createWorkspaceConversationRuntime,
  type WorkspaceConversationRuntime,
} from "./workspace-conversation-runtime";
import {
  WorkspaceConversationConfigError,
  parseWorkspaceConversationKillSwitch,
} from "./workspace-conversation-config";

export const MAX_CONVERSATION_BODY_BYTES = 65536 as const; // 64 KB

export interface WorkspaceConversationHandlerDependencies {
  readonly runtimeFactory?: (() => WorkspaceConversationRuntime) | undefined;
  readonly getSession?: (() => Promise<WorkspaceSession | null | undefined>) | undefined;
  readonly generateRequestId?: (() => string) | undefined;
  readonly maxBodyBytes?: number | undefined;
  readonly isKillSwitchActive?: (() => boolean) | undefined;
  readonly env?: Partial<NodeJS.ProcessEnv> | undefined;
}

function errorResponse(
  status: number,
  code: string,
  message: string,
  headers: Readonly<Record<string, string>> = {}
): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      error: {
        code,
        message,
      },
    },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json",
        ...headers,
      },
    }
  );
}

function validateOrigin(request: Request): { readonly ok: boolean } {
  const originHeader = request.headers.get("origin");
  if (!originHeader) {
    // Direct / same-process / server callers without Origin header are allowed
    return { ok: true };
  }

  const trimmedOrigin = originHeader.trim();
  if (trimmedOrigin.length === 0 || trimmedOrigin === "null") {
    return { ok: false };
  }

  let requestUrl: URL;
  try {
    requestUrl = new URL(request.url);
  } catch {
    return { ok: false };
  }

  let originUrl: URL;
  try {
    originUrl = new URL(trimmedOrigin);
  } catch {
    return { ok: false };
  }

  const originNormalized = `${originUrl.protocol.toLowerCase()}//${originUrl.host.toLowerCase()}`;
  const requestNormalized = `${requestUrl.protocol.toLowerCase()}//${requestUrl.host.toLowerCase()}`;

  return { ok: originNormalized === requestNormalized };
}

type ReadBodyResult =
  | { readonly ok: true; readonly json: unknown }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly message: string;
    };

async function readBodyWithLimit(
  request: Request,
  maximumBytes: number
): Promise<ReadBodyResult> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isInteger(length) || length < 0) {
      return {
        ok: false,
        status: 400,
        code: "malformed_json",
        message: "Encabezado Content-Length no válido.",
      };
    }
    if (length > maximumBytes) {
      return {
        ok: false,
        status: 413,
        code: "payload_too_large",
        message: "El cuerpo de la solicitud supera el tamaño máximo permitido.",
      };
    }
  }

  if (request.body === null) {
    return {
      ok: false,
      status: 400,
      code: "malformed_json",
      message: "Se requiere un cuerpo JSON en la solicitud.",
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBytes) {
        return {
          ok: false,
          status: 413,
          code: "payload_too_large",
          message: "El cuerpo de la solicitud supera el tamaño máximo permitido.",
        };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (size === 0) {
    return {
      ok: false,
      status: 400,
      code: "malformed_json",
      message: "Se requiere un cuerpo JSON en la solicitud.",
    };
  }

  const fullBytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    fullBytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder().decode(fullBytes);
    const parsed: unknown = JSON.parse(text);
    return { ok: true, json: parsed };
  } catch {
    return {
      ok: false,
      status: 400,
      code: "malformed_json",
      message: "El cuerpo de la solicitud no contiene un JSON válido.",
    };
  }
}

export function createWorkspaceConversationHandler(
  deps: WorkspaceConversationHandlerDependencies = {}
) {
  const getSession = deps.getSession ?? getWorkspaceSession;
  const maxBodyBytes = deps.maxBodyBytes ?? MAX_CONVERSATION_BODY_BYTES;

  return async function handleWorkspaceConversationPost(
    request: Request
  ): Promise<NextResponse> {
    const requestId =
      request.headers.get("x-request-id")?.trim() ||
      (deps.generateRequestId ? deps.generateRequestId() : crypto.randomUUID());

    const responseHeaders: Record<string, string> = {
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
      "x-request-id": requestId,
    };

    try {
      // 1. Method verification
      if (request.method !== "POST") {
        return errorResponse(
          405,
          "method_not_allowed",
          "Método HTTP no permitido.",
          { ...responseHeaders, Allow: "POST" }
        );
      }

      // 2. Content-Type verification
      const contentTypeHeader = request.headers.get("content-type");
      if (!contentTypeHeader) {
        return errorResponse(
          415,
          "unsupported_media_type",
          "Se requiere Content-Type application/json.",
          responseHeaders
        );
      }

      const mediaType = contentTypeHeader.split(";", 1)[0]?.trim().toLowerCase();
      if (mediaType !== "application/json") {
        return errorResponse(
          415,
          "unsupported_media_type",
          "Tipo de contenido no soportado. Utilice application/json.",
          responseHeaders
        );
      }

      // 3. CSRF / Origin Policy Gate
      const originResult = validateOrigin(request);
      if (!originResult.ok) {
        return errorResponse(
          403,
          "origin_not_allowed",
          "Origen de solicitud no autorizado.",
          responseHeaders
        );
      }

      // 3.5. Kill Switch Gate: Immediate, non-mutating cut-off prior to TX1 (Fail-Closed)
      let isKillSwitchActive = false;
      try {
        isKillSwitchActive =
          deps.isKillSwitchActive !== undefined
            ? deps.isKillSwitchActive()
            : parseWorkspaceConversationKillSwitch(
                deps.env?.WORKSPACE_CONVERSATION_KILL_SWITCH ??
                  process.env.WORKSPACE_CONVERSATION_KILL_SWITCH
              );
      } catch {
        // Fail-closed: invalid kill switch value or callback error disables service safely with 503
        return errorResponse(
          503,
          "workspace_conversation_disabled",
          "El servicio de asistente conversacional se encuentra temporalmente deshabilitado por contingencia técnica o error en verificación de control.",
          {
            ...responseHeaders,
            "Retry-After": "300",
          }
        );
      }

      if (isKillSwitchActive) {
        return errorResponse(
          503,
          "workspace_conversation_disabled",
          "El servicio de asistente conversacional se encuentra temporalmente deshabilitado por contingencia técnica.",
          {
            ...responseHeaders,
            "Retry-After": "300",
          }
        );
      }

      // 4. Authenticated Session Gate
      let session: WorkspaceSession | null | undefined;
      try {
        session = await getSession();
      } catch {
        return errorResponse(
          500,
          "unexpected_internal_failure",
          "Ocurrió un error inesperado al verificar la autenticación.",
          responseHeaders
        );
      }

      if (!session || session.status !== "authenticated") {
        return errorResponse(
          401,
          "authentication_required",
          "Debes iniciar sesión para utilizar el asistente conversacional.",
          responseHeaders
        );
      }

      // 5. Backend Subject Identity Extraction
      let identity;
      try {
        identity = extractHermesSubjectIdentity(session);
      } catch (err: unknown) {
        if (err instanceof HermesSubjectIdentityValidationError) {
          return errorResponse(
            401,
            "unauthorized",
            "Identidad de sesión no válida.",
            responseHeaders
          );
        }
        return errorResponse(
          500,
          "unexpected_internal_failure",
          "Error al procesar la identidad del sujeto.",
          responseHeaders
        );
      }

      // 6. Runtime Factory & Control Pre-Flight Validation
      let runtimeBundle: WorkspaceConversationRuntime;
      try {
        runtimeBundle = deps.runtimeFactory
          ? deps.runtimeFactory()
          : createWorkspaceConversationRuntime();
      } catch (err: unknown) {
        if (err instanceof WorkspaceConversationConfigError) {
          return errorResponse(
            503,
            "control_unavailable",
            "El servicio de conversación no se encuentra configurado correctamente.",
            responseHeaders
          );
        }
        return errorResponse(
          503,
          "control_unavailable",
          "El servicio de orquestación conversacional no está disponible.",
          responseHeaders
        );
      }

      // 7. Authoritative Backend Subject Resolution
      let subjectId: string;
      try {
        const subjectRes =
          await runtimeBundle.subjectRepository.resolveOrCreateSubject(identity);
        if (subjectRes.kind === "unavailable") {
          return errorResponse(
            503,
            "control_unavailable",
            "El servicio de control de acceso no se encuentra disponible.",
            responseHeaders
          );
        }
        subjectId = subjectRes.subjectId;
      } catch {
        return errorResponse(
          503,
          "control_unavailable",
          "Error al resolver la identidad del usuario.",
          responseHeaders
        );
      }

      // 8. Body Size Enforcement & JSON Parse
      const bodyResult = await readBodyWithLimit(request, maxBodyBytes);
      if (!bodyResult.ok) {
        return errorResponse(
          bodyResult.status,
          bodyResult.code,
          bodyResult.message,
          responseHeaders
        );
      }

      // 9. Strict Zod Schema Validation
      const parsedBody = workspaceConversationHttpRequestSchema.safeParse(
        bodyResult.json
      );
      if (!parsedBody.success) {
        return errorResponse(
          400,
          "invalid_input",
          "Los parámetros de la solicitud son inválidos o contienen campos no autorizados.",
          responseHeaders
        );
      }

      const input = parsedBody.data;

      // 10. Optional Idempotency-Key Header Match Enforcement
      const headerIdempotencyKey = request.headers.get("idempotency-key");
      if (
        headerIdempotencyKey !== null &&
        headerIdempotencyKey.trim() !== input.idempotencyKey
      ) {
        return errorResponse(
          400,
          "invalid_input",
          "El encabezado Idempotency-Key no coincide con la clave del cuerpo.",
          responseHeaders
        );
      }

      // 11. End-to-End Orchestrator Execution
      const result =
        await runtimeBundle.orchestrator.processConversationMessage(
          subjectId,
          input
        );

      // 12. HTTP Outcome Mapping
      switch (result.kind) {
        case "completed_success":
          return NextResponse.json(
            {
              ok: true,
              data: {
                conversationId: result.conversationId,
                userMessageId: result.userMessageId,
                assistantMessageId: result.assistantMessageId,
                userTurnSequence: result.userTurnSequence,
                assistantTurnSequence: result.assistantTurnSequence,
                response: result.response,
                isReplay: result.isReplay,
                completedAt: result.completedAt.toISOString(),
              },
            },
            {
              status: 200,
              headers: responseHeaders,
            }
          );

        case "invalid_input":
          return errorResponse(
            400,
            "invalid_input",
            "Los parámetros proporcionados son inválidos.",
            responseHeaders
          );

        case "unauthorized":
          return errorResponse(
            403,
            "unauthorized",
            "No estás autorizado para interactuar con esta conversación.",
            responseHeaders
          );

        case "conversation_not_found":
          return errorResponse(
            404,
            "conversation_not_found",
            "La conversación solicitada no existe o no se encuentra disponible.",
            responseHeaders
          );

        case "conversation_inactive":
          return errorResponse(
            409,
            "conversation_inactive",
            "La conversación se encuentra inactiva.",
            responseHeaders
          );

        case "conversation_completed":
          return errorResponse(
            409,
            "conversation_completed",
            "Esta operación conversacional ya fue completada previamente.",
            responseHeaders
          );

        case "idempotency_conflict":
          return errorResponse(
            409,
            "idempotency_conflict",
            "La clave de idempotencia ya fue utilizada con parámetros distintos.",
            responseHeaders
          );

        case "quota_exhausted":
          return errorResponse(
            429,
            "quota_exhausted",
            "Has alcanzado el límite mensual de cuota asignado para tu cuenta.",
            responseHeaders
          );

        case "subject_concurrency_conflict":
          return errorResponse(
            429,
            "subject_concurrency_conflict",
            "Ya existe un mensaje en procesamiento simultáneo para este usuario. Por favor espera a que finalice.",
            responseHeaders
          );

        case "provider_daily_limit_exhausted":
          return errorResponse(
            429,
            "provider_daily_limit_exhausted",
            "Se ha alcanzado la capacidad diaria global del servicio. Intente nuevamente mañana.",
            responseHeaders
          );

        case "provider_dispatch_already_started":
          return errorResponse(
            409,
            "provider_dispatch_already_started",
            "El despacho del proveedor ya se encuentra iniciado para esta solicitud.",
            responseHeaders
          );

        case "provider_outcome_unknown":
          return errorResponse(
            504,
            "provider_outcome_unknown",
            "El proveedor no respondió a tiempo; el estado de la solicitud es incierto y está pendiente de conciliación.",
            responseHeaders
          );

        case "response_invalid":
          return errorResponse(
            502,
            "response_invalid",
            "La respuesta devuelta por el proveedor no cumple con la estructura esperada.",
            responseHeaders
          );

        case "finalization_failed":
          return errorResponse(
            500,
            "finalization_failed",
            "No se pudo completar el registro de la respuesta en la conversación.",
            responseHeaders
          );

        case "control_unavailable":
        default:
          return errorResponse(
            503,
            "control_unavailable",
            "El servicio de control y orquestación no se encuentra disponible temporalmente.",
            responseHeaders
          );
      }
    } catch {
      return errorResponse(
        500,
        "unexpected_internal_failure",
        "Ocurrió un error inesperado al procesar la solicitud.",
        responseHeaders
      );
    }
  };
}

export const handleWorkspaceConversationPost =
  createWorkspaceConversationHandler();
