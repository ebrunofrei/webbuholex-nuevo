/**
 * Hermes Workspace Client
 * Governing: EVII-01B.3I
 *
 * Authenticated HTTP client communicating exclusively with Hermes workspace endpoints:
 * - GET /api/workspace/projects
 * - POST /api/workspace/projects
 * - GET /api/workspace/conversations
 * - POST /api/workspace/conversations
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
  ListConversationsResponseData,
  CreateConversationResponseData,
  ListMessagesResponseData,
  HermesSendMessageSuccessData,
  SendConversationMessageInput,
  FetchConversationsScope,
  CreateConversationScopeInput,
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
