import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getWorkspaceSession } from "@/lib/auth/session";
import type { WorkspaceSession } from "@/types/auth";
import {
  extractHermesSubjectIdentity,
  HermesSubjectIdentityValidationError,
} from "@/lib/hermes/control/hermes-subject-repository";
import {
  createWorkspaceConversationManagementRuntime,
  type WorkspaceConversationManagementRuntime,
} from "./workspace-conversation-runtime";
import { WorkspaceConversationConfigError } from "./workspace-conversation-config";
import {
  createWorkspaceConversationSchema,
  listWorkspaceConversationsQuerySchema,
  listWorkspaceMessagesQuerySchema,
  mutateWorkspaceConversationLifecycleSchema,
} from "@/lib/schemas/workspace-conversation-management";

export const MAX_MANAGEMENT_BODY_BYTES = 16384 as const; // 16 KB

export interface WorkspaceConversationManagementHandlerDependencies {
  readonly runtimeFactory?:
    | (() => WorkspaceConversationManagementRuntime)
    | undefined;
  readonly getSession?:
    | (() => Promise<WorkspaceSession | null | undefined>)
    | undefined;
  readonly generateRequestId?: (() => string) | undefined;
  readonly maxBodyBytes?: number | undefined;
}

const uuidParamSchema = z.string().uuid();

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
        message: `El cuerpo de la solicitud supera el límite permitido de ${maximumBytes} bytes.`,
      };
    }
  }

  if (!request.body) {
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
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        size += value.byteLength;
        if (size > maximumBytes) {
          try {
            await reader.cancel();
          } catch {
            // Ignore cancel error
          }
          return {
            ok: false,
            status: 413,
            code: "payload_too_large",
            message: `El cuerpo de la solicitud supera el límite permitido de ${maximumBytes} bytes.`,
          };
        }
        chunks.push(value);
      }
    }
  } catch {
    return {
      ok: false,
      status: 400,
      code: "malformed_json",
      message: "Error al leer los bytes del cuerpo de la solicitud.",
    };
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

interface ResolvedSubjectContext {
  readonly subjectId: string;
  readonly runtime: WorkspaceConversationManagementRuntime;
  readonly requestId: string;
  readonly responseHeaders: Record<string, string>;
}

type AuthGateResult =
  | { readonly ok: true; readonly context: ResolvedSubjectContext }
  | { readonly ok: false; readonly response: NextResponse };

async function executeAuthAndRuntimeGate(
  request: Request,
  deps: WorkspaceConversationManagementHandlerDependencies
): Promise<AuthGateResult> {
  const getSession = deps.getSession ?? getWorkspaceSession;
  const requestId =
    request.headers.get("x-request-id")?.trim() ||
    (deps.generateRequestId ? deps.generateRequestId() : crypto.randomUUID());

  const responseHeaders: Record<string, string> = {
    "Cache-Control": "no-store",
    "Content-Type": "application/json",
    "x-request-id": requestId,
  };

  // 1. Origin / CSRF Policy Check
  const originResult = validateOrigin(request);
  if (!originResult.ok) {
    return {
      ok: false,
      response: errorResponse(
        403,
        "origin_not_allowed",
        "Origen de solicitud no autorizado.",
        responseHeaders
      ),
    };
  }

  // 2. Authenticated Session Gate
  let session: WorkspaceSession | null | undefined;
  try {
    session = await getSession();
  } catch {
    return {
      ok: false,
      response: errorResponse(
        500,
        "unexpected_internal_failure",
        "Ocurrió un error inesperado al verificar la autenticación.",
        responseHeaders
      ),
    };
  }

  if (!session || session.status !== "authenticated") {
    return {
      ok: false,
      response: errorResponse(
        401,
        "authentication_required",
        "Debes iniciar sesión para realizar esta operación.",
        responseHeaders
      ),
    };
  }

  // 3. Backend Subject Identity Extraction
  let identity;
  try {
    identity = extractHermesSubjectIdentity(session);
  } catch (err: unknown) {
    if (err instanceof HermesSubjectIdentityValidationError) {
      return {
        ok: false,
        response: errorResponse(
          401,
          "unauthorized",
          "Identidad de sesión no válida.",
          responseHeaders
        ),
      };
    }
    return {
      ok: false,
      response: errorResponse(
        500,
        "unexpected_internal_failure",
        "Error al procesar la identidad del sujeto.",
        responseHeaders
      ),
    };
  }

  // 4. Runtime Factory
  let runtime: WorkspaceConversationManagementRuntime;
  try {
    runtime = deps.runtimeFactory
      ? deps.runtimeFactory()
      : createWorkspaceConversationManagementRuntime();
  } catch (err: unknown) {
    if (err instanceof WorkspaceConversationConfigError) {
      return {
        ok: false,
        response: errorResponse(
          503,
          "control_unavailable",
          "El servicio de conversación no se encuentra configurado correctamente.",
          responseHeaders
        ),
      };
    }
    return {
      ok: false,
      response: errorResponse(
        503,
        "control_unavailable",
        "El servicio de orquestación conversacional no está disponible.",
        responseHeaders
      ),
    };
  }

  // 5. Authoritative Backend Subject Resolution
  let subjectId: string;
  try {
    const subjectRes =
      await runtime.subjectRepository.resolveOrCreateSubject(identity);
    if (subjectRes.kind === "unavailable") {
      return {
        ok: false,
        response: errorResponse(
          500,
          "subject_resolution_failed",
          "No fue posible resolver la identidad del usuario.",
          responseHeaders
        ),
      };
    }
    subjectId = subjectRes.subjectId;
  } catch {
    return {
      ok: false,
      response: errorResponse(
        503,
        "control_unavailable",
        "El servicio de resolución de sujetos no está disponible.",
        responseHeaders
      ),
    };
  }

  return {
    ok: true,
    context: {
      subjectId,
      runtime,
      requestId,
      responseHeaders,
    },
  };
}

export function createWorkspaceConversationsCollectionHandler(
  deps: WorkspaceConversationManagementHandlerDependencies = {}
) {
  const maxBodyBytes = deps.maxBodyBytes ?? MAX_MANAGEMENT_BODY_BYTES;

  return async function handleConversationsCollection(
    request: Request
  ): Promise<NextResponse> {
    const method = request.method;

    if (method !== "GET" && method !== "POST") {
      return errorResponse(
        405,
        "method_not_allowed",
        "Método HTTP no permitido.",
        { Allow: "GET, POST" }
      );
    }

    // Early Content-Type verification for POST
    if (method === "POST") {
      const contentTypeHeader = request.headers.get("content-type");
      if (!contentTypeHeader) {
        return errorResponse(
          415,
          "unsupported_media_type",
          "Se requiere Content-Type application/json."
        );
      }
      const mediaType = contentTypeHeader.split(";", 1)[0]?.trim().toLowerCase();
      if (mediaType !== "application/json") {
        return errorResponse(
          415,
          "unsupported_media_type",
          "Tipo de contenido no soportado. Utilice application/json."
        );
      }
    }

    const gateResult = await executeAuthAndRuntimeGate(request, deps);
    if (!gateResult.ok) {
      return gateResult.response;
    }
    const { subjectId, runtime, responseHeaders } = gateResult.context;

    // --- POST: Create conversation in project ---
    if (method === "POST") {
      const bodyResult = await readBodyWithLimit(request, maxBodyBytes);
      if (!bodyResult.ok) {
        return errorResponse(
          bodyResult.status,
          bodyResult.code,
          bodyResult.message,
          responseHeaders
        );
      }

      // Check client did not send forbidden subjectId
      if (
        typeof bodyResult.json === "object" &&
        bodyResult.json !== null &&
        "subjectId" in bodyResult.json
      ) {
        return errorResponse(
          400,
          "invalid_input",
          "No está permitido especificar subjectId desde el cliente.",
          responseHeaders
        );
      }

      const parseResult = createWorkspaceConversationSchema.safeParse(
        bodyResult.json
      );
      if (!parseResult.success) {
        const issue = parseResult.error.issues[0];
        return errorResponse(
          400,
          "invalid_input",
          issue?.message ?? "Parámetros de entrada no válidos.",
          responseHeaders
        );
      }

      const scope = parseResult.data;

      try {
        const createResult = await runtime.managementService.createConversation(
          subjectId,
          scope
        );

        if (createResult.kind === "project_not_found") {
          return errorResponse(
            404,
            "project_not_found",
            "El proyecto especificado no existe o no se encuentra autorizado.",
            responseHeaders
          );
        }

        return NextResponse.json(
          {
            ok: true,
            data: {
              conversation: createResult.conversation,
            },
          },
          {
            status: 201,
            headers: responseHeaders,
          }
        );
      } catch {
        return errorResponse(
          500,
          "unexpected_internal_failure",
          "Error inesperado al crear la conversación.",
          responseHeaders
        );
      }
    }

    // --- GET: List conversations in project ---
    let requestUrl: URL;
    try {
      requestUrl = new URL(request.url);
    } catch {
      return errorResponse(
        400,
        "invalid_input",
        "URL de solicitud no válida.",
        responseHeaders
      );
    }

    if (requestUrl.searchParams.has("subjectId")) {
      return errorResponse(
        400,
        "invalid_input",
        "No está permitido especificar subjectId desde el cliente.",
        responseHeaders
      );
    }

    const rawParams = {
      scopeKind: requestUrl.searchParams.get("scopeKind") ?? undefined,
      projectId: requestUrl.searchParams.get("projectId") ?? undefined,
      limit: requestUrl.searchParams.get("limit") ?? undefined,
      cursor: requestUrl.searchParams.get("cursor") ?? undefined,
    };

    const parseResult = listWorkspaceConversationsQuerySchema.safeParse(rawParams);
    if (!parseResult.success) {
      const issue = parseResult.error.issues[0];
      return errorResponse(
        400,
        "invalid_input",
        issue?.message ?? "Parámetros de consulta no válidos.",
        responseHeaders
      );
    }

    const query = parseResult.data;

    try {
      const listResult = await runtime.managementService.listConversations(
        subjectId,
        query,
        { limit: query.limit, cursor: query.cursor }
      );

      if (listResult.kind === "project_not_found") {
        return errorResponse(
          404,
          "project_not_found",
          "El proyecto especificado no existe o no se encuentra autorizado.",
          responseHeaders
        );
      }

      if (listResult.kind === "invalid_cursor") {
        return errorResponse(
          400,
          "invalid_input",
          "El cursor de paginación proporcionado no es válido.",
          responseHeaders
        );
      }

      return NextResponse.json(
        {
          ok: true,
          data: {
            items: listResult.items,
            nextCursor: listResult.nextCursor,
            hasMore: listResult.hasMore,
          },
        },
        {
          status: 200,
          headers: responseHeaders,
        }
      );
    } catch {
      return errorResponse(
        500,
        "unexpected_internal_failure",
        "Error inesperado al listar las conversaciones.",
        responseHeaders
      );
    }
  };
}

const FORBIDDEN_CONVERSATION_MUTATION_KEYS = [
  "subjectId",
  "id",
  "createdAt",
  "updatedAt",
  "lifecycleStatus",
] as const;

function checkForbiddenConversationMutationKeys(
  json: unknown
): string | null {
  if (typeof json !== "object" || json === null) {
    return null;
  }
  for (const key of FORBIDDEN_CONVERSATION_MUTATION_KEYS) {
    if (key in json) {
      return key;
    }
  }
  return null;
}

export function createWorkspaceConversationDetailHandler(
  deps: WorkspaceConversationManagementHandlerDependencies = {}
) {
  const maxBodyBytes = deps.maxBodyBytes ?? MAX_MANAGEMENT_BODY_BYTES;

  return async function handleConversationDetail(
    request: Request,
    context?: {
      params?: Promise<{ conversationId: string }> | { conversationId: string };
    }
  ): Promise<NextResponse> {
    const method = request.method;

    if (method !== "GET" && method !== "PATCH") {
      return errorResponse(
        405,
        "method_not_allowed",
        "Método HTTP no permitido.",
        { Allow: "GET, PATCH" }
      );
    }

    // Early Content-Type verification for PATCH
    if (method === "PATCH") {
      const contentTypeHeader = request.headers.get("content-type");
      if (!contentTypeHeader) {
        return errorResponse(
          415,
          "unsupported_media_type",
          "Se requiere Content-Type application/json."
        );
      }
      const mediaType = contentTypeHeader.split(";", 1)[0]?.trim().toLowerCase();
      if (mediaType !== "application/json") {
        return errorResponse(
          415,
          "unsupported_media_type",
          "Tipo de contenido no soportado. Utilice application/json."
        );
      }
    }

    const gateResult = await executeAuthAndRuntimeGate(request, deps);
    if (!gateResult.ok) {
      return gateResult.response;
    }
    const { subjectId, runtime, responseHeaders } = gateResult.context;

    const resolvedParams = await Promise.resolve(context?.params);
    const rawConversationId = resolvedParams?.conversationId;

    const parseId = uuidParamSchema.safeParse(rawConversationId);
    if (!parseId.success) {
      return errorResponse(
        400,
        "invalid_input",
        "El identificador de conversación debe ser un UUID válido.",
        responseHeaders
      );
    }
    const conversationId = parseId.data;

    // --- GET: Consultar detalle de conversación propia ---
    if (method === "GET") {
      try {
        const getResult = await runtime.managementService.getConversation(
          subjectId,
          conversationId
        );

        if (getResult.kind === "conversation_not_found") {
          return errorResponse(
            404,
            "conversation_not_found",
            "La conversación solicitada no existe o no se encuentra autorizada.",
            responseHeaders
          );
        }

        return NextResponse.json(
          {
            ok: true,
            data: {
              conversation: getResult.conversation,
            },
          },
          {
            status: 200,
            headers: responseHeaders,
          }
        );
      } catch {
        return errorResponse(
          500,
          "unexpected_internal_failure",
          "Error inesperado al consultar la conversación.",
          responseHeaders
        );
      }
    }

    // --- PATCH: Mutar ciclo de vida de conversación ---
    const bodyResult = await readBodyWithLimit(request, maxBodyBytes);
    if (!bodyResult.ok) {
      return errorResponse(
        bodyResult.status,
        bodyResult.code,
        bodyResult.message,
        responseHeaders
      );
    }

    // Check client did not send forbidden immutable/server fields
    const forbiddenKey = checkForbiddenConversationMutationKeys(bodyResult.json);
    if (forbiddenKey !== null) {
      return errorResponse(
        400,
        "invalid_input",
        `No está permitido modificar '${forbiddenKey}' desde el cliente.`,
        responseHeaders
      );
    }

    const parseResult = mutateWorkspaceConversationLifecycleSchema.safeParse(
      bodyResult.json
    );
    if (!parseResult.success) {
      const issue = parseResult.error.issues[0];
      return errorResponse(
        400,
        "invalid_input",
        issue?.message ?? "Parámetros de mutación de ciclo de vida no válidos.",
        responseHeaders
      );
    }

    const { action } = parseResult.data;

    try {
      const result =
        action === "archive"
          ? await runtime.managementService.archiveConversation(
              subjectId,
              conversationId
            )
          : await runtime.managementService.requestConversationDeletion(
              subjectId,
              conversationId
            );

      if (result.kind === "conversation_not_found") {
        return errorResponse(
          404,
          "conversation_not_found",
          "La conversación solicitada no existe o no se encuentra autorizada.",
          responseHeaders
        );
      }

      if (result.kind === "invalid_lifecycle_transition") {
        return errorResponse(
          409,
          "invalid_lifecycle_transition",
          "Transición de ciclo de vida no permitida.",
          responseHeaders
        );
      }

      return NextResponse.json(
        {
          ok: true,
          data: {
            conversation: result.conversation,
          },
        },
        {
          status: 200,
          headers: responseHeaders,
        }
      );
    } catch {
      return errorResponse(
        500,
        "unexpected_internal_failure",
        "Error inesperado al mutar el ciclo de vida de la conversación.",
        responseHeaders
      );
    }
  };
}

export function createWorkspaceConversationMessagesHandler(
  deps: WorkspaceConversationManagementHandlerDependencies = {}
) {
  return async function handleConversationMessages(
    request: Request,
    context?: {
      params?: Promise<{ conversationId: string }> | { conversationId: string };
    }
  ): Promise<NextResponse> {
    if (request.method !== "GET") {
      return errorResponse(
        405,
        "method_not_allowed",
        "Método HTTP no permitido.",
        { Allow: "GET" }
      );
    }

    const gateResult = await executeAuthAndRuntimeGate(request, deps);
    if (!gateResult.ok) {
      return gateResult.response;
    }
    const { subjectId, runtime, responseHeaders } = gateResult.context;

    const resolvedParams = await Promise.resolve(context?.params);
    const rawConversationId = resolvedParams?.conversationId;

    const parseId = uuidParamSchema.safeParse(rawConversationId);
    if (!parseId.success) {
      return errorResponse(
        400,
        "invalid_input",
        "El identificador de conversación debe ser un UUID válido.",
        responseHeaders
      );
    }
    const conversationId = parseId.data;

    let requestUrl: URL;
    try {
      requestUrl = new URL(request.url);
    } catch {
      return errorResponse(
        400,
        "invalid_input",
        "URL de solicitud no válida.",
        responseHeaders
      );
    }

    if (requestUrl.searchParams.has("subjectId")) {
      return errorResponse(
        400,
        "invalid_input",
        "No está permitido especificar subjectId desde el cliente.",
        responseHeaders
      );
    }

    const rawParams = {
      limit: requestUrl.searchParams.get("limit") ?? undefined,
      cursor: requestUrl.searchParams.get("cursor") ?? undefined,
      direction: requestUrl.searchParams.get("direction") ?? undefined,
    };

    const parseResult = listWorkspaceMessagesQuerySchema.safeParse(rawParams);
    if (!parseResult.success) {
      const issue = parseResult.error.issues[0];
      return errorResponse(
        400,
        "invalid_input",
        issue?.message ?? "Parámetros de consulta de mensajes no válidos.",
        responseHeaders
      );
    }

    const { limit, cursor, direction } = parseResult.data;

    try {
      const listResult = await runtime.managementService.listMessages(
        subjectId,
        conversationId,
        { limit, cursor, direction }
      );

      if (listResult.kind === "conversation_not_found") {
        return errorResponse(
          404,
          "conversation_not_found",
          "La conversación solicitada no existe o no se encuentra autorizada.",
          responseHeaders
        );
      }

      if (listResult.kind === "decryption_failed") {
        return errorResponse(
          500,
          "message_decryption_failed",
          "No fue posible descifrar uno o más mensajes de la conversación.",
          responseHeaders
        );
      }

      return NextResponse.json(
        {
          ok: true,
          data: {
            items: listResult.items,
            nextCursor: listResult.nextCursor,
            hasMore: listResult.hasMore,
          },
        },
        {
          status: 200,
          headers: responseHeaders,
        }
      );
    } catch {
      return errorResponse(
        500,
        "unexpected_internal_failure",
        "Error inesperado al recuperar los mensajes de la conversación.",
        responseHeaders
      );
    }
  };
}

export const handleWorkspaceConversationsCollection =
  createWorkspaceConversationsCollectionHandler();

export const handleWorkspaceConversationDetail =
  createWorkspaceConversationDetailHandler();

export const handleWorkspaceConversationMessages =
  createWorkspaceConversationMessagesHandler();
