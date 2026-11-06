/**
 * Hermes Workspace Client
 * Governing: EVII-01B.3I
 *
 * Authenticated HTTP client communicating exclusively with Hermes workspace endpoints:
 * - GET /api/workspace/projects
 * - POST /api/workspace/projects
 * - GET /api/workspace/projects/[projectId]
 * - PATCH /api/workspace/projects/[projectId]
 * - GET /api/workspace/conversations
 * - POST /api/workspace/conversations
 * - GET /api/workspace/conversations/[conversationId]
 * - PATCH /api/workspace/conversations/[conversationId]
 * - GET /api/workspace/conversations/[conversationId]/messages
 * - POST /api/workspace/conversation
 *
 * Security Guarantees:
 * - Never transmits subjectId (the backend resolves session identity authoritatively).
 * - Never includes or leaks client-side credentials or secrets.
 * - Same-origin cookies transmitted automatically by the browser fetch.
 * - Fail-closed: handles non-2xx responses, timeouts, and network interruptions.
 */

import type {
  HermesApiResponse,
  ListProjectsResponseData,
  CreateProjectResponseData,
  FetchProjectResponseData,
  UpdateHermesProjectInput,
  UpdateProjectResponseData,
  MutateProjectLifecycleResponseData,
  ListConversationsResponseData,
  CreateConversationResponseData,
  FetchConversationResponseData,
  MutateConversationLifecycleResponseData,
  ListMessagesResponseData,
  HermesSendMessageSuccessData,
  SendConversationMessageInput,
  FetchConversationsScope,
  CreateConversationScopeInput,
  WorkspaceClientLifecycleStatus,
  WorkspaceProjectDetailDto,
  WorkspaceConversationDetailDto,
} from "./hermes-client-types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseErrorResponse(status: number, json: unknown): HermesApiResponse<never> {
  if (isRecord(json) && json["ok"] === false && isRecord(json["error"])) {
    const errorObj = json["error"];
    const code = typeof errorObj["code"] === "string" ? errorObj["code"] : `http_${status}`;
    const message =
      typeof errorObj["message"] === "string"
        ? errorObj["message"]
        : "Ocurrió un error al procesar la solicitud.";
    return {
      ok: false,
      error: { code, message },
    };
  }

  if (status === 400) {
    return {
      ok: false,
      error: {
        code: "invalid_input",
        message: "Los datos de la solicitud son inválidos o no cumplen el formato esperado.",
      },
    };
  }

  if (status === 401) {
    return {
      ok: false,
      error: {
        code: "authentication_required",
        message: "Su sesión ha expirado o requiere autenticación previa.",
      },
    };
  }

  if (status === 403) {
    return {
      ok: false,
      error: {
        code: "unauthorized",
        message: "No cuenta con autorización para acceder a este recurso.",
      },
    };
  }

  if (status === 404) {
    return {
      ok: false,
      error: {
        code: "not_found",
        message: "El recurso solicitado no fue encontrado.",
      },
    };
  }

  if (status === 409) {
    return {
      ok: false,
      error: {
        code: "conflict",
        message: "La operación entra en conflicto con el estado actual del recurso.",
      },
    };
  }

  if (status === 413) {
    return {
      ok: false,
      error: {
        code: "payload_too_large",
        message: "El cuerpo de la solicitud supera el tamaño máximo permitido.",
      },
    };
  }

  if (status === 415) {
    return {
      ok: false,
      error: {
        code: "unsupported_media_type",
        message: "El tipo de contenido no es compatible.",
      },
    };
  }

  if (status === 429) {
    return {
      ok: false,
      error: {
        code: "quota_or_rate_limit_exhausted",
        message: "Se ha excedido el límite de solicitudes o cuota disponible.",
      },
    };
  }

  if (status === 504) {
    return {
      ok: false,
      error: {
        code: "provider_outcome_unknown",
        message:
          "El resultado del despacho es incierto. La solicitud se encuentra pendiente de conciliación.",
      },
    };
  }

  return {
    ok: false,
    error: {
      code: `http_${status}`,
      message: `Error de servidor HTTP ${status}.`,
    },
  };
}

function parseSuccessResponse<T>(json: unknown): HermesApiResponse<T> {
  if (isRecord(json) && json["ok"] === true && "data" in json) {
    return {
      ok: true,
      data: json["data"] as T,
    };
  }

  return {
    ok: false,
    error: {
      code: "invalid_response_format",
      message: "La estructura de respuesta del servidor es inválida.",
    },
  };
}

const UUID_REGEX =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function validateSafeWorkspaceId(
  id: unknown,
  entityName: "proyecto" | "conversación"
): HermesApiResponse<never> | null {
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    id.trim().length === 0 ||
    id === "." ||
    id === ".." ||
    !UUID_REGEX.test(id)
  ) {
    return {
      ok: false,
      error: {
        code: "invalid_input",
        message: `El identificador de ${entityName} debe ser un UUID válido.`,
      },
    };
  }
  return null;
}

function isWorkspaceClientLifecycleStatus(
  val: unknown
): val is WorkspaceClientLifecycleStatus {
  return (
    val === "active" ||
    val === "archived" ||
    val === "deletion_requested" ||
    val === "deleted"
  );
}

function isValidProjectDetailDto(val: unknown): val is WorkspaceProjectDetailDto {
  if (!isRecord(val)) return false;
  if (typeof val["id"] !== "string" || !UUID_REGEX.test(val["id"])) return false;
  if (typeof val["name"] !== "string" || val["name"].length === 0) return false;
  if (val["description"] !== null && typeof val["description"] !== "string") return false;
  if (!isWorkspaceClientLifecycleStatus(val["lifecycleStatus"])) return false;
  if (typeof val["createdAt"] !== "string" || val["createdAt"].length === 0) return false;
  if (typeof val["updatedAt"] !== "string" || val["updatedAt"].length === 0) return false;
  return true;
}

function isValidConversationDetailDto(
  val: unknown
): val is WorkspaceConversationDetailDto {
  if (!isRecord(val)) return false;
  if (typeof val["id"] !== "string" || !UUID_REGEX.test(val["id"])) return false;
  if (
    typeof val["lastTurnSequence"] !== "number" ||
    !Number.isInteger(val["lastTurnSequence"]) ||
    val["lastTurnSequence"] < 0
  ) {
    return false;
  }
  if (!isWorkspaceClientLifecycleStatus(val["lifecycleStatus"])) return false;
  if (typeof val["createdAt"] !== "string" || val["createdAt"].length === 0) return false;
  if (typeof val["updatedAt"] !== "string" || val["updatedAt"].length === 0) return false;

  const scopeKind = val["scopeKind"];
  const projectId = val["projectId"];

  if (scopeKind === "general") {
    return projectId === null;
  }
  if (scopeKind === "project") {
    return typeof projectId === "string" && UUID_REGEX.test(projectId);
  }
  return false;
}

function parseProjectDetailResponse(
  json: unknown,
  expectedProjectId: string
): HermesApiResponse<{ readonly project: WorkspaceProjectDetailDto }> {
  if (
    isRecord(json) &&
    json["ok"] === true &&
    isRecord(json["data"]) &&
    "project" in json["data"] &&
    isValidProjectDetailDto(json["data"]["project"]) &&
    json["data"]["project"].id.toLowerCase() === expectedProjectId.toLowerCase()
  ) {
    return {
      ok: true,
      data: {
        project: json["data"]["project"],
      },
    };
  }

  return {
    ok: false,
    error: {
      code: "invalid_response_format",
      message: "La estructura de respuesta del servidor es inválida.",
    },
  };
}

function parseConversationDetailResponse(
  json: unknown,
  expectedConversationId: string
): HermesApiResponse<{ readonly conversation: WorkspaceConversationDetailDto }> {
  if (
    isRecord(json) &&
    json["ok"] === true &&
    isRecord(json["data"]) &&
    "conversation" in json["data"] &&
    isValidConversationDetailDto(json["data"]["conversation"]) &&
    json["data"]["conversation"].id.toLowerCase() === expectedConversationId.toLowerCase()
  ) {
    return {
      ok: true,
      data: {
        conversation: json["data"]["conversation"],
      },
    };
  }

  return {
    ok: false,
    error: {
      code: "invalid_response_format",
      message: "La estructura de respuesta del servidor es inválida.",
    },
  };
}

export async function fetchHermesProjects(params?: {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}): Promise<HermesApiResponse<ListProjectsResponseData>> {
  try {
    const query = new URLSearchParams();
    if (params?.limit !== undefined) {
      query.set("limit", String(params.limit));
    }
    if (params?.cursor !== undefined && params.cursor.length > 0) {
      query.set("cursor", params.cursor);
    }

    const url = `/api/workspace/projects${query.toString().length > 0 ? `?${query.toString()}` : ""}`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      cache: "no-store",
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseSuccessResponse<ListProjectsResponseData>(json);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al conectar con el servicio de proyectos.",
      },
    };
  }
}

export async function createHermesProject(input: {
  readonly name: string;
  readonly description?: string | null | undefined;
}): Promise<HermesApiResponse<CreateProjectResponseData>> {
  try {
    const payload: { name: string; description?: string | null } = {
      name: input.name.trim(),
    };
    if (input.description !== undefined) {
      payload.description = input.description ? input.description.trim() : null;
    }

    const response = await fetch("/api/workspace/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      cache: "no-store",
      body: JSON.stringify(payload),
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseSuccessResponse<CreateProjectResponseData>(json);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al registrar el proyecto.",
      },
    };
  }
}

export async function fetchHermesProject(
  projectId: string
): Promise<HermesApiResponse<FetchProjectResponseData>> {
  const idError = validateSafeWorkspaceId(projectId, "proyecto");
  if (idError) {
    return idError;
  }

  try {
    const url = `/api/workspace/projects/${encodeURIComponent(projectId)}`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      cache: "no-store",
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseProjectDetailResponse(json, projectId);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al consultar el proyecto.",
      },
    };
  }
}

export async function updateHermesProject(
  projectId: string,
  input: UpdateHermesProjectInput
): Promise<HermesApiResponse<UpdateProjectResponseData>> {
  const idError = validateSafeWorkspaceId(projectId, "proyecto");
  if (idError) {
    return idError;
  }

  try {
    const payload: { name?: string; description?: string | null } = {};
    if (input.name !== undefined) {
      payload.name = input.name.trim();
    }
    if (input.description !== undefined) {
      payload.description =
        input.description !== null ? input.description.trim() : null;
    }

    const url = `/api/workspace/projects/${encodeURIComponent(projectId)}`;
    const response = await fetch(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      cache: "no-store",
      body: JSON.stringify(payload),
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseProjectDetailResponse(json, projectId);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al actualizar el proyecto.",
      },
    };
  }
}

export async function archiveHermesProject(
  projectId: string
): Promise<HermesApiResponse<MutateProjectLifecycleResponseData>> {
  const idError = validateSafeWorkspaceId(projectId, "proyecto");
  if (idError) {
    return idError;
  }

  try {
    const url = `/api/workspace/projects/${encodeURIComponent(projectId)}`;
    const response = await fetch(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      cache: "no-store",
      body: JSON.stringify({ action: "archive" }),
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseProjectDetailResponse(json, projectId);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al archivar el proyecto.",
      },
    };
  }
}

export async function requestHermesProjectDeletion(
  projectId: string
): Promise<HermesApiResponse<MutateProjectLifecycleResponseData>> {
  const idError = validateSafeWorkspaceId(projectId, "proyecto");
  if (idError) {
    return idError;
  }

  try {
    const url = `/api/workspace/projects/${encodeURIComponent(projectId)}`;
    const response = await fetch(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      cache: "no-store",
      body: JSON.stringify({ action: "request_deletion" }),
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseProjectDetailResponse(json, projectId);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al solicitar la eliminación del proyecto.",
      },
    };
  }
}

export async function fetchHermesConversations(
  scopeOrProjectId: string | FetchConversationsScope,
  params?: {
    readonly limit?: number | undefined;
    readonly cursor?: string | undefined;
  }
): Promise<HermesApiResponse<ListConversationsResponseData>> {
  try {
    const query = new URLSearchParams();
    if (typeof scopeOrProjectId === "string") {
      query.set("projectId", scopeOrProjectId);
    } else if (scopeOrProjectId.scopeKind === "general") {
      query.set("scopeKind", "general");
    } else {
      query.set("projectId", scopeOrProjectId.projectId);
    }

    if (params?.limit !== undefined) {
      query.set("limit", String(params.limit));
    }
    if (params?.cursor !== undefined && params.cursor.length > 0) {
      query.set("cursor", params.cursor);
    }

    const response = await fetch(`/api/workspace/conversations?${query.toString()}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      cache: "no-store",
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseSuccessResponse<ListConversationsResponseData>(json);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al consultar las conversaciones.",
      },
    };
  }
}

export async function createHermesConversation(
  scopeOrProjectId: string | CreateConversationScopeInput
): Promise<HermesApiResponse<CreateConversationResponseData>> {
  try {
    let payload: { scopeKind: "general" } | { scopeKind: "project"; projectId: string } | { projectId: string };
    if (typeof scopeOrProjectId === "string") {
      payload = { projectId: scopeOrProjectId };
    } else if (scopeOrProjectId.scopeKind === "general") {
      payload = { scopeKind: "general" };
    } else {
      payload = { scopeKind: "project", projectId: scopeOrProjectId.projectId };
    }

    const response = await fetch("/api/workspace/conversations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      cache: "no-store",
      body: JSON.stringify(payload),
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseSuccessResponse<CreateConversationResponseData>(json);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al crear la conversación.",
      },
    };
  }
}

export async function fetchHermesConversation(
  conversationId: string
): Promise<HermesApiResponse<FetchConversationResponseData>> {
  const idError = validateSafeWorkspaceId(conversationId, "conversación");
  if (idError) {
    return idError;
  }

  try {
    const url = `/api/workspace/conversations/${encodeURIComponent(conversationId)}`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      cache: "no-store",
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseConversationDetailResponse(json, conversationId);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al consultar la conversación.",
      },
    };
  }
}

export async function archiveHermesConversation(
  conversationId: string
): Promise<HermesApiResponse<MutateConversationLifecycleResponseData>> {
  const idError = validateSafeWorkspaceId(conversationId, "conversación");
  if (idError) {
    return idError;
  }

  try {
    const url = `/api/workspace/conversations/${encodeURIComponent(conversationId)}`;
    const response = await fetch(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      cache: "no-store",
      body: JSON.stringify({ action: "archive" }),
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseConversationDetailResponse(json, conversationId);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al archivar la conversación.",
      },
    };
  }
}

export async function requestHermesConversationDeletion(
  conversationId: string
): Promise<HermesApiResponse<MutateConversationLifecycleResponseData>> {
  const idError = validateSafeWorkspaceId(conversationId, "conversación");
  if (idError) {
    return idError;
  }

  try {
    const url = `/api/workspace/conversations/${encodeURIComponent(conversationId)}`;
    const response = await fetch(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      cache: "no-store",
      body: JSON.stringify({ action: "request_deletion" }),
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseConversationDetailResponse(json, conversationId);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al solicitar la eliminación de la conversación.",
      },
    };
  }
}

export async function fetchHermesMessages(
  conversationId: string,
  params?: {
    readonly limit?: number | undefined;
    readonly cursor?: number | undefined;
    readonly direction?: "asc" | "desc" | undefined;
  }
): Promise<HermesApiResponse<ListMessagesResponseData>> {
  try {
    const query = new URLSearchParams();
    if (params?.limit !== undefined) {
      query.set("limit", String(params.limit));
    }
    if (params?.cursor !== undefined) {
      query.set("cursor", String(params.cursor));
    }
    if (params?.direction !== undefined) {
      query.set("direction", params.direction);
    }

    const qs = query.toString();
    const url = `/api/workspace/conversations/${encodeURIComponent(conversationId)}/messages${qs.length > 0 ? `?${qs}` : ""}`;

    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      cache: "no-store",
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseSuccessResponse<ListMessagesResponseData>(json);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al cargar el historial de mensajes.",
      },
    };
  }
}

export async function sendHermesConversationMessage(
  input: SendConversationMessageInput
): Promise<HermesApiResponse<HermesSendMessageSuccessData>> {
  try {
    const response = await fetch("/api/workspace/conversation", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": input.idempotencyKey,
      },
      cache: "no-store",
      body: JSON.stringify({
        conversationId: input.conversationId,
        messageText: input.messageText,
        idempotencyKey: input.idempotencyKey,
        ...(input.config ? { config: input.config } : {}),
      }),
    });

    const json: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return parseErrorResponse(response.status, json);
    }

    return parseSuccessResponse<HermesSendMessageSuccessData>(json);
  } catch {
    return {
      ok: false,
      error: {
        code: "network_error",
        message: "Error de red al enviar el mensaje al asistente.",
      },
    };
  }
}
