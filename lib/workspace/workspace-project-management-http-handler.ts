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
  createWorkspaceProjectManagementRuntime,
  type WorkspaceProjectManagementRuntime,
} from "./workspace-project-runtime";
import {
  createWorkspaceProjectSchema,
  updateWorkspaceProjectSchema,
  listWorkspaceProjectsQuerySchema,
  mutateWorkspaceProjectLifecycleSchema,
} from "@/lib/schemas/workspace-project-management";

export const MAX_PROJECT_MANAGEMENT_BODY_BYTES = 16384 as const; // 16 KB

export interface WorkspaceProjectManagementHandlerDependencies {
  readonly runtimeFactory?:
    | (() => WorkspaceProjectManagementRuntime)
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
  readonly runtime: WorkspaceProjectManagementRuntime;
  readonly requestId: string;
  readonly responseHeaders: Record<string, string>;
}

type AuthGateResult =
  | { readonly ok: true; readonly context: ResolvedSubjectContext }
  | { readonly ok: false; readonly response: NextResponse };

async function executeAuthAndRuntimeGate(
  request: Request,
  deps: WorkspaceProjectManagementHandlerDependencies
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
  let runtime: WorkspaceProjectManagementRuntime;
  try {
    runtime = deps.runtimeFactory
      ? deps.runtimeFactory()
      : createWorkspaceProjectManagementRuntime();
  } catch {
    return {
      ok: false,
      response: errorResponse(
        503,
        "control_unavailable",
        "El servicio de gestión de proyectos no se encuentra disponible.",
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

const FORBIDDEN_PROJECT_MUTATION_KEYS = [
  "subjectId",
  "id",
  "createdAt",
  "updatedAt",
  "lifecycleStatus",
] as const;

function checkForbiddenMutationKeys(
  json: unknown
): string | null {
  if (typeof json !== "object" || json === null) {
    return null;
  }
  for (const key of FORBIDDEN_PROJECT_MUTATION_KEYS) {
    if (key in json) {
      return key;
    }
  }
  return null;
}

export function createWorkspaceProjectsCollectionHandler(
  deps: WorkspaceProjectManagementHandlerDependencies = {}
) {
  const maxBodyBytes = deps.maxBodyBytes ?? MAX_PROJECT_MANAGEMENT_BODY_BYTES;

  return async function handleProjectsCollection(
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

    // --- POST: Create workspace project ---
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

      // Check client did not send forbidden immutable/server fields
      const forbiddenKey = checkForbiddenMutationKeys(bodyResult.json);
      if (forbiddenKey !== null) {
        return errorResponse(
          400,
          "invalid_input",
          `No está permitido especificar '${forbiddenKey}' desde el cliente.`,
          responseHeaders
        );
      }

      const parseResult = createWorkspaceProjectSchema.safeParse(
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

      try {
        const createResult = await runtime.projectService.createProject(
          subjectId,
          parseResult.data
        );

        return NextResponse.json(
          {
            ok: true,
            data: {
              project: createResult.project,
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
          "Error inesperado al crear el proyecto.",
          responseHeaders
        );
      }
    }

    // --- GET: List workspace projects ---
    let requestUrl: URL;
    try {
      requestUrl = new URL(request.url);
    } catch {
      return errorResponse(
        400,
        "invalid_request_url",
        "URL de solicitud no válida.",
        responseHeaders
      );
    }

    const rawParams = {
      limit: requestUrl.searchParams.get("limit") ?? undefined,
      cursor: requestUrl.searchParams.get("cursor") ?? undefined,
    };

    const parseResult = listWorkspaceProjectsQuerySchema.safeParse(rawParams);
    if (!parseResult.success) {
      const issue = parseResult.error.issues[0];
      return errorResponse(
        400,
        "invalid_input",
        issue?.message ?? "Parámetros de consulta no válidos.",
        responseHeaders
      );
    }

    const { limit, cursor } = parseResult.data;

    try {
      const listResult = await runtime.projectService.listProjects(
        subjectId,
        { limit, cursor }
      );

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
        "Error inesperado al listar los proyectos.",
        responseHeaders
      );
    }
  };
}

export function createWorkspaceProjectDetailHandler(
  deps: WorkspaceProjectManagementHandlerDependencies = {}
) {
  const maxBodyBytes = deps.maxBodyBytes ?? MAX_PROJECT_MANAGEMENT_BODY_BYTES;

  return async function handleProjectDetail(
    request: Request,
    context?: {
      params?: Promise<{ projectId: string }> | { projectId: string };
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
    const rawProjectId = resolvedParams?.projectId;

    const parseId = uuidParamSchema.safeParse(rawProjectId);
    if (!parseId.success) {
      return errorResponse(
        400,
        "invalid_input",
        "El identificador de proyecto debe ser un UUID válido.",
        responseHeaders
      );
    }
    const projectId = parseId.data;

    // --- GET: Consultar detalle de proyecto propio ---
    if (method === "GET") {
      try {
        const getResult = await runtime.projectService.getProject(
          subjectId,
          projectId
        );

        if (getResult.kind === "project_not_found") {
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
              project: getResult.project,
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
          "Error inesperado al consultar el proyecto.",
          responseHeaders
        );
      }
    }

    // --- PATCH: Actualizar metadatos permitidos ---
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
    const forbiddenKey = checkForbiddenMutationKeys(bodyResult.json);
    if (forbiddenKey !== null) {
      return errorResponse(
        400,
        "invalid_input",
        `No está permitido modificar '${forbiddenKey}' desde el cliente.`,
        responseHeaders
      );
    }

    const isLifecycleAction =
      typeof bodyResult.json === "object" &&
      bodyResult.json !== null &&
      "action" in bodyResult.json;

    if (isLifecycleAction) {
      const parseResult = mutateWorkspaceProjectLifecycleSchema.safeParse(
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
            ? await runtime.projectService.archiveProject(subjectId, projectId)
            : await runtime.projectService.requestProjectDeletion(subjectId, projectId);

        if (result.kind === "project_not_found") {
          return errorResponse(
            404,
            "project_not_found",
            "El proyecto especificado no existe o no se encuentra autorizado.",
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
              project: result.project,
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
          "Error inesperado al mutar el ciclo de vida del proyecto.",
          responseHeaders
        );
      }
    }

    const parseResult = updateWorkspaceProjectSchema.safeParse(
      bodyResult.json
    );
    if (!parseResult.success) {
      const issue = parseResult.error.issues[0];
      return errorResponse(
        400,
        "invalid_input",
        issue?.message ?? "Parámetros de actualización no válidos.",
        responseHeaders
      );
    }

    try {
      const updateResult = await runtime.projectService.updateProject(
        subjectId,
        projectId,
        parseResult.data
      );

      if (updateResult.kind === "project_not_found") {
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
            project: updateResult.project,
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
        "Error inesperado al actualizar el proyecto.",
        responseHeaders
      );
    }
  };
}

export const handleWorkspaceProjectsCollection =
  createWorkspaceProjectsCollectionHandler();

export const handleWorkspaceProjectDetail =
  createWorkspaceProjectDetailHandler();
