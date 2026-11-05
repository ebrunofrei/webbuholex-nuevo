// @vitest-environment node
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { withAppliedWorkspaceConversationMigrations } from "./helpers/workspace-test-harness";
import { PostgresWorkspaceProjectManagementService } from "@/lib/workspace/workspace-project-management-service";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import type { WorkspaceSession } from "@/types/auth";
import type { HermesSubjectRepository, HermesSubjectIdentityInput, HermesSubjectResolutionResult } from "@/lib/hermes/control/hermes-subject-repository";
import {
  createWorkspaceConversationsCollectionHandler,
  createWorkspaceConversationDetailHandler,
  createWorkspaceConversationMessagesHandler,
} from "@/lib/workspace/workspace-conversation-management-http-handler";
import {
  PostgresWorkspaceConversationManagementService,
  type WorkspaceConversationManagementService,
} from "@/lib/workspace/workspace-conversation-management-service";
import {
  createWorkspaceConversationManagementRuntime,
  createWorkspaceConversationRuntime,
} from "@/lib/workspace/workspace-conversation-runtime";
import { withWorkspacePrivateRole } from "@/database/roles";
import { sql } from "drizzle-orm";
import {
  encryptWorkspaceMessagePayload,
  decryptWorkspaceMessagePayload,
} from "@/lib/security/workspace-message-encryption";
import {
  serializeWorkspaceAssistantEnvelope,
  type WorkspaceAssistantResponseContent,
} from "@/lib/workspace/workspace-conversation-orchestrator-types";
import {
  encodeConversationsCursor,
  decodeConversationsCursor,
} from "@/lib/schemas/workspace-conversation-management";
import * as conversationRoute from "@/app/api/workspace/conversations/[conversationId]/route";

const VALID_SUBJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VALID_SUBJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const VALID_PROJECT_A1 = "11111111-1111-4111-8111-111111111111";
const VALID_CONVERSATION_A1 = "22222222-2222-4222-8222-222222222222";

function createAuthenticatedSession(
  provider: "auth0" | "supabase" = "auth0",
  providerSubjectId = "auth0|user_a"
): WorkspaceSession {
  return {
    status: "authenticated",
    sessionId: "test-session-id",
    providerSubjectId,
    issuedAt: "2026-10-30T10:00:00Z",
    expiresAt: "2026-10-30T18:00:00Z",
    provider,
  };
}

function createMockSubjectRepository(resolvedSubjectId = VALID_SUBJECT_A): HermesSubjectRepository {
  return {
    async resolveOrCreateSubject(identity: HermesSubjectIdentityInput): Promise<HermesSubjectResolutionResult> {
      void identity;
      return { kind: "resolved", subjectId: resolvedSubjectId };
    },
  };
}

function makeJsonRequest(
  url: string,
  method = "POST",
  body?: unknown,
  headers: Record<string, string> = {}
): Request {
  const init: RequestInit = {
    method,
    headers: {
      origin: "https://www.buholex.com",
      ...headers,
    },
  };
  if (body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
    if (!("content-type" in headers)) {
      (init.headers as Record<string, string>)["content-type"] = "application/json";
    }
  }
  return new Request(url, init);
}

export interface ConcurrencySignal {
  readonly wait: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (reason: unknown) => void;
  readonly isSettled: () => boolean;
}

export function createSignal(): ConcurrencySignal {
  let res!: () => void;
  let rej!: (reason: unknown) => void;
  let settled = false;

  const wait = new Promise<void>((r, j) => {
    res = () => {
      if (!settled) {
        settled = true;
        r();
      }
    };
    rej = (reason: unknown) => {
      if (!settled) {
        settled = true;
        j(reason);
      }
    };
  });

  return {
    wait,
    resolve: res,
    reject: rej,
    isSettled: () => settled,
  };
}

export class ConcurrencyTestScope {
  private readonly tasks: Promise<unknown>[] = [];
  private readonly signals: ConcurrencySignal[] = [];

  createSignal(): ConcurrencySignal {
    const sig = createSignal();
    this.signals.push(sig);
    return sig;
  }

  trackTask<T>(task: Promise<T>): Promise<T> {
    // Attach an immediate rejection observer to prevent unhandled rejection events in Node.js runtime
    task.catch(() => {});
    this.tasks.push(task);
    return task;
  }

  releaseAllSignals(): void {
    for (const sig of this.signals) {
      if (!sig.isSettled()) {
        sig.resolve();
      }
    }
  }

  async runWithCleanup<T>(fn: () => Promise<T>): Promise<T> {
    let primaryError: unknown = null;
    let hasPrimaryError = false;

    try {
      return await fn();
    } catch (err) {
      primaryError = err;
      hasPrimaryError = true;
      throw err;
    } finally {
      // 1. Release any unreleased signals to avoid deadlock or indefinite wait on blocker tasks
      this.releaseAllSignals();

      // 2. Await all tracked tasks to guarantee no dangling background executions
      const results = await Promise.allSettled(this.tasks);

      // 3. Inspect task settlement results for secondary/unobserved errors
      const backgroundErrors: unknown[] = [];
      for (const res of results) {
        if (res.status === "rejected") {
          if (!hasPrimaryError || res.reason !== primaryError) {
            backgroundErrors.push(res.reason);
          }
        }
      }

      if (hasPrimaryError) {
        if (backgroundErrors.length > 0) {
          const secondaryMsg = backgroundErrors
            .map((e) => (e instanceof Error ? e.message : String(e)))
            .join("; ");
          const combined = new AggregateError(
            [primaryError, ...backgroundErrors],
            `${primaryError instanceof Error ? primaryError.message : String(primaryError)} (Background errors during cleanup: ${secondaryMsg})`
          );
          throw combined;
        }
      } else if (backgroundErrors.length > 0) {
        if (backgroundErrors.length === 1) {
          throw backgroundErrors[0];
        }
        throw new AggregateError(
          backgroundErrors,
          "Multiple concurrency tasks failed during execution"
        );
      }
    }
  }
}

export const httpConversationGeneralSchema = z
  .object({
    id: z.string().uuid(),
    scopeKind: z.literal("general"),
    projectId: z.null(),
    lastTurnSequence: z.number().int().nonnegative(),
    lifecycleStatus: z.enum(["active", "archived", "deletion_requested", "deleted"]),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const httpConversationProjectSchema = z
  .object({
    id: z.string().uuid(),
    scopeKind: z.literal("project"),
    projectId: z.string().uuid(),
    lastTurnSequence: z.number().int().nonnegative(),
    lifecycleStatus: z.enum(["active", "archived", "deletion_requested", "deleted"]),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const httpConversationSummaryItemSchema = z.discriminatedUnion("scopeKind", [
  httpConversationGeneralSchema,
  httpConversationProjectSchema,
]);

export type HttpConversationSummaryItem = z.infer<typeof httpConversationSummaryItemSchema>;

export const httpCitationSchema = z
  .object({
    title: z.string(),
    documentNumber: z.string().optional(),
    year: z.number().int().optional(),
    source: z.string().optional(),
    url: z.string().optional(),
    excerpt: z.string().optional(),
  })
  .passthrough();

export const httpUserMessageSchema = z
  .object({
    id: z.string().uuid(),
    turnSequence: z.number().int().positive(),
    messageRole: z.literal("user"),
    content: z.string(),
    createdAt: z.string().datetime(),
  })
  .strict();

export const httpAssistantMessageSchema = z
  .object({
    id: z.string().uuid(),
    turnSequence: z.number().int().positive(),
    messageRole: z.literal("assistant"),
    content: z.string(),
    response: z
      .object({
        assistantText: z.string(),
        citations: z.array(httpCitationSchema).default([]),
        providerModel: z
          .object({
            provider: z.string(),
            model: z.string(),
          })
          .optional(),
        usage: z
          .object({
            promptTokens: z.number().optional(),
            completionTokens: z.number().optional(),
            totalTokens: z.number().optional(),
          })
          .optional(),
      })
      .passthrough(),
    createdAt: z.string().datetime(),
  })
  .strict();

export const httpDecryptedMessageSchema = z.discriminatedUnion("messageRole", [
  httpUserMessageSchema,
  httpAssistantMessageSchema,
]);

export type HttpDecryptedWorkspaceMessage = z.infer<typeof httpDecryptedMessageSchema>;

export const httpErrorSchema = z
  .object({
    code: z.string().min(1),
    message: z.string(),
  })
  .strict();

export const httpConversationListResponseBodySchema = z
  .object({
    ok: z.boolean(),
    data: z
      .object({
        items: z.array(httpConversationSummaryItemSchema),
        nextCursor: z.string().nullable(),
        hasMore: z.boolean(),
      })
      .strict()
      .optional(),
    error: httpErrorSchema.optional(),
  })
  .strict()
  .refine(
    (res) =>
      res.ok
        ? res.data !== undefined && res.error === undefined
        : res.error !== undefined && res.data === undefined,
    {
      message:
        "Conversation list response must have data (and no error) when ok=true, or error (and no data) when ok=false",
    }
  );

export type HttpConversationListResponseBody = z.infer<
  typeof httpConversationListResponseBodySchema
>;

export const httpMessagesListResponseBodySchema = z
  .object({
    ok: z.boolean(),
    data: z
      .object({
        items: z.array(httpDecryptedMessageSchema),
        nextCursor: z.number().int().positive().nullable(),
        hasMore: z.boolean(),
      })
      .strict()
      .optional(),
    error: httpErrorSchema.optional(),
  })
  .strict()
  .refine(
    (res) =>
      res.ok
        ? res.data !== undefined && res.error === undefined
        : res.error !== undefined && res.data === undefined,
    {
      message:
        "Messages list response must have data (and no error) when ok=true, or error (and no data) when ok=false",
    }
  );

export type HttpMessagesListResponseBody = z.infer<
  typeof httpMessagesListResponseBodySchema
>;

export const httpResponseBodySchema = z
  .object({
    ok: z.boolean(),
    data: z
      .object({
        conversation: httpConversationSummaryItemSchema.optional(),
        items: z
          .array(
            z.union([
              httpConversationSummaryItemSchema,
              httpDecryptedMessageSchema,
            ])
          )
          .optional(),
        nextCursor: z.union([z.string(), z.number()]).nullable().optional(),
        hasMore: z.boolean().optional(),
      })
      .strict()
      .optional(),
    error: httpErrorSchema.optional(),
  })
  .strict()
  .refine(
    (res) =>
      res.ok
        ? res.error === undefined
        : res.error !== undefined && res.data === undefined,
    {
      message:
        "HTTP response must have no error when ok=true, and must have error (and no data) when ok=false",
    }
  );

export type HttpResponseBody = z.infer<typeof httpResponseBodySchema>;

export function isHttpResponseBody(val: unknown): val is HttpResponseBody {
  return httpResponseBodySchema.safeParse(val).success;
}

export function isHttpConversationListResponseBody(
  val: unknown
): val is HttpConversationListResponseBody {
  return httpConversationListResponseBodySchema.safeParse(val).success;
}

export function isHttpMessagesListResponseBody(
  val: unknown
): val is HttpMessagesListResponseBody {
  return httpMessagesListResponseBodySchema.safeParse(val).success;
}

export async function parseResponseBody(response: Response): Promise<HttpResponseBody> {
  const json: unknown = await response.json();
  const parsed = httpResponseBodySchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`Invalid response JSON structure: ${parsed.error.message}`);
  }
  return parsed.data;
}

export async function parseConversationsListResponse(
  response: Response
): Promise<HttpConversationListResponseBody> {
  const json: unknown = await response.json();
  const parsed = httpConversationListResponseBodySchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `Invalid conversations list response JSON structure: ${parsed.error.message}`
    );
  }
  return parsed.data;
}

export async function parseMessagesListResponse(
  response: Response
): Promise<HttpMessagesListResponseBody> {
  const json: unknown = await response.json();
  const parsed = httpMessagesListResponseBodySchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `Invalid messages list response JSON structure: ${parsed.error.message}`
    );
  }
  return parsed.data;
}

const defaultMockService: WorkspaceConversationManagementService = {
  async createConversation(_subId, scope) {
    if (typeof scope === "object" && scope.scopeKind === "general") {
      return {
        kind: "success",
        conversation: {
          id: "33333333-3333-4333-8333-333333333333",
          scopeKind: "general",
          projectId: null,
          lastTurnSequence: 0,
          lifecycleStatus: "active",
          createdAt: "2026-10-30T10:00:00.000Z",
          updatedAt: "2026-10-30T10:00:00.000Z",
        },
      };
    }
    return { kind: "project_not_found" };
  },
  async listConversations(_subId, scope) {
    if (typeof scope === "object" && scope.scopeKind === "general") {
      return {
        kind: "success",
        items: [
          {
            id: "33333333-3333-4333-8333-333333333333",
            scopeKind: "general",
            projectId: null,
            lastTurnSequence: 0,
            lifecycleStatus: "active",
            createdAt: "2026-10-30T10:00:00.000Z",
            updatedAt: "2026-10-30T10:00:00.000Z",
          },
        ],
        nextCursor: null,
        hasMore: false,
      };
    }
    return { kind: "success", items: [], nextCursor: null, hasMore: false };
  },
  async getConversation() {
    return { kind: "conversation_not_found" };
  },
  async listMessages() {
    return { kind: "conversation_not_found" };
  },
  async archiveConversation() {
    return { kind: "conversation_not_found" };
  },
  async requestConversationDeletion() {
    return { kind: "conversation_not_found" };
  },
};

const defaultMockDeps = {
  getSession: async () => createAuthenticatedSession(),
  runtimeFactory: () => ({
    managementService: defaultMockService,
    subjectRepository: createMockSubjectRepository(),
  }),
};

describe("EVII-01B.3G: Workspace Conversation Management & Message Recovery", () => {
  // =========================================================================
  // I. UNIT TESTS: VALIDATION, CSRF, AUTORIZACIÓN & ERRORES HTTP
  // =========================================================================
  describe("I. Controles HTTP, Validación Zod y Seguridad de Entrada", () => {
    it("A. rechaza solicitudes sin sesión autenticada con HTTP 401", async () => {
      const handler = createWorkspaceConversationsCollectionHandler({
        getSession: async () => null,
      });

      const resPost = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          projectId: VALID_PROJECT_A1,
        })
      );
      expect(resPost.status).toBe(401);
      const bodyPost = await parseResponseBody(resPost);
      expect(bodyPost.ok).toBe(false);
      expect(bodyPost.error?.code).toBe("authentication_required");

      const resGet = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations?projectId=" + VALID_PROJECT_A1, "GET")
      );
      expect(resGet.status).toBe(401);
    });

    it("B. rechaza solicitudes con origen no autorizado (CSRF protection) con HTTP 403", async () => {
      const handler = createWorkspaceConversationsCollectionHandler({
        getSession: async () => createAuthenticatedSession(),
      });

      const res = await handler(
        makeJsonRequest(
          "https://www.buholex.com/api/workspace/conversations",
          "POST",
          { projectId: VALID_PROJECT_A1 },
          { origin: "https://malicious-attacker.com" }
        )
      );
      expect(res.status).toBe(403);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("origin_not_allowed");
    });

    it("C. rechaza métodos no permitidos con HTTP 405", async () => {
      const collectionHandler = createWorkspaceConversationsCollectionHandler({
        getSession: async () => createAuthenticatedSession(),
      });
      const resPut = await collectionHandler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "PUT", {})
      );
      expect(resPut.status).toBe(405);

      const detailHandler = createWorkspaceConversationDetailHandler({
        getSession: async () => createAuthenticatedSession(),
      });
      const resPostDetail = await detailHandler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations/" + VALID_CONVERSATION_A1, "POST", {}),
        { params: { conversationId: VALID_CONVERSATION_A1 } }
      );
      expect(resPostDetail.status).toBe(405);
    });

    it("D. rechaza Content-Type no soportado en POST con HTTP 415", async () => {
      const handler = createWorkspaceConversationsCollectionHandler({
        getSession: async () => createAuthenticatedSession(),
      });
      const res = await handler(
        makeJsonRequest(
          "https://www.buholex.com/api/workspace/conversations",
          "POST",
          "projectId=123",
          { "content-type": "text/plain" }
        )
      );
      expect(res.status).toBe(415);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("unsupported_media_type");
    });

    it("E. rechaza JSON malformado con HTTP 400", async () => {
      const handler = createWorkspaceConversationsCollectionHandler(defaultMockDeps);
      const res = await handler(
        new Request("https://www.buholex.com/api/workspace/conversations", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://www.buholex.com",
          },
          body: "{ invalid json ...",
        })
      );
      expect(res.status).toBe(400);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("malformed_json");
    });

    it("F. rechaza cuerpo superior al límite de 16 KB con HTTP 413", async () => {
      const handler = createWorkspaceConversationsCollectionHandler({
        ...defaultMockDeps,
        maxBodyBytes: 100,
      });
      const res = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          projectId: VALID_PROJECT_A1,
          padding: "x".repeat(200),
        })
      );
      expect(res.status).toBe(413);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("payload_too_large");
    });

    it("G. rechaza intento de suplantar subjectId y propiedades desconocidas con HTTP 400", async () => {
      const handler = createWorkspaceConversationsCollectionHandler(defaultMockDeps);

      // 1. subjectId en POST proyecto
      const resPostProjSubject = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          projectId: VALID_PROJECT_A1,
          subjectId: VALID_SUBJECT_B,
        })
      );
      expect(resPostProjSubject.status).toBe(400);
      const bodyPostProjSubject = await parseResponseBody(resPostProjSubject);
      expect(bodyPostProjSubject.ok).toBe(false);
      expect(bodyPostProjSubject.error?.code).toBe("invalid_input");

      // 2. subjectId en POST general
      const resPostGenSubject = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          scopeKind: "general",
          subjectId: VALID_SUBJECT_B,
        })
      );
      expect(resPostGenSubject.status).toBe(400);
      const bodyPostGenSubject = await parseResponseBody(resPostGenSubject);
      expect(bodyPostGenSubject.ok).toBe(false);
      expect(bodyPostGenSubject.error?.code).toBe("invalid_input");

      // 3. subjectId en GET colecciones (search params)
      const resGetSubject = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations?scopeKind=general&subjectId=${VALID_SUBJECT_B}`,
          "GET"
        )
      );
      expect(resGetSubject.status).toBe(400);
      const bodyGetSubject = await parseResponseBody(resGetSubject);
      expect(bodyGetSubject.ok).toBe(false);
      expect(bodyGetSubject.error?.code).toBe("invalid_input");

      // 4. Propiedades desconocidas en POST general (.strict validation)
      const resUnknownGeneral = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          scopeKind: "general",
          unknownAttribute: "malicious_payload",
        })
      );
      expect(resUnknownGeneral.status).toBe(400);
      const bodyUnknownGeneral = await parseResponseBody(resUnknownGeneral);
      expect(bodyUnknownGeneral.ok).toBe(false);
      expect(bodyUnknownGeneral.error?.code).toBe("invalid_input");

      // 5. Propiedades desconocidas en POST proyecto (.strict validation)
      const resUnknownProject = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          projectId: VALID_PROJECT_A1,
          unknownAttribute: "malicious_payload",
        })
      );
      expect(resUnknownProject.status).toBe(400);
      const bodyUnknownProject = await parseResponseBody(resUnknownProject);
      expect(bodyUnknownProject.ok).toBe(false);
      expect(bodyUnknownProject.error?.code).toBe("invalid_input");
    });

    it("H. rechaza projectId no UUID con HTTP 400", async () => {
      const handler = createWorkspaceConversationsCollectionHandler(defaultMockDeps);

      const resPost = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          projectId: "not-a-valid-uuid",
        })
      );
      expect(resPost.status).toBe(400);

      const resGet = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations?projectId=not-a-uuid", "GET")
      );
      expect(resGet.status).toBe(400);
    });

    it("I. rechaza conversationId no UUID en detalle y mensajes con HTTP 400", async () => {
      const detailHandler = createWorkspaceConversationDetailHandler(defaultMockDeps);
      const resDetail = await detailHandler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations/invalid-id", "GET"),
        { params: { conversationId: "invalid-id" } }
      );
      expect(resDetail.status).toBe(400);

      const messagesHandler = createWorkspaceConversationMessagesHandler(defaultMockDeps);
      const resMessages = await messagesHandler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations/invalid-id/messages", "GET"),
        { params: { conversationId: "invalid-id" } }
      );
      expect(resMessages.status).toBe(400);
    });

    it("J. codificación y decodificación de cursores deterministas de conversación", () => {
      const sample = { u: "2026-10-30T12:00:00.000Z", id: VALID_CONVERSATION_A1 };
      const encoded = encodeConversationsCursor(sample);
      expect(typeof encoded).toBe("string");
      const decoded = decodeConversationsCursor(encoded);
      expect(decoded).not.toBeNull();
      expect(decoded?.u).toBe(sample.u);
      expect(decoded?.id).toBe(sample.id);

      // Malformed cursors return null
      expect(decodeConversationsCursor("invalid-base64-???")).toBeNull();
      expect(decodeConversationsCursor(Buffer.from("{ invalid json", "utf8").toString("base64url"))).toBeNull();
      expect(decodeConversationsCursor(Buffer.from(JSON.stringify({ u: "not-a-date", id: "123" }), "utf8").toString("base64url"))).toBeNull();
      expect(decodeConversationsCursor(Buffer.from(JSON.stringify({ u: "2026-10-30T12:00:00.000Z", id: "not-a-uuid" }), "utf8").toString("base64url"))).toBeNull();
      expect(decodeConversationsCursor("a".repeat(513))).toBeNull();
    });

    it("K. rechaza cursor inválido en listado con HTTP 400 invalid_input", async () => {
      const mockService: WorkspaceConversationManagementService = {
        async createConversation() {
          return { kind: "project_not_found" };
        },
        async listConversations(_subId, _projId, options) {
          if (options.cursor === "bad-cursor") {
            return { kind: "invalid_cursor" };
          }
          return { kind: "success", items: [], nextCursor: null, hasMore: false };
        },
        async getConversation() {
          return { kind: "conversation_not_found" };
        },
        async listMessages() {
          return { kind: "conversation_not_found" };
        },
        async archiveConversation() {
          return { kind: "conversation_not_found" };
        },
        async requestConversationDeletion() {
          return { kind: "conversation_not_found" };
        },
      };

      const handler = createWorkspaceConversationsCollectionHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          managementService: mockService,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations?projectId=${VALID_PROJECT_A1}&cursor=bad-cursor`,
          "GET"
        )
      );
      expect(res.status).toBe(400);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("invalid_input");
    });

    it("L. rechaza combinaciones de ámbito contradictorias en POST con HTTP 400 invalid_input", async () => {
      const handler = createWorkspaceConversationsCollectionHandler(defaultMockDeps);

      // GENERAL con projectId no nulo
      const resGenWithProj = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          scopeKind: "general",
          projectId: VALID_PROJECT_A1,
        })
      );
      expect(resGenWithProj.status).toBe(400);
      const bodyGenWithProj = await parseResponseBody(resGenWithProj);
      expect(bodyGenWithProj.ok).toBe(false);
      expect(bodyGenWithProj.error?.code).toBe("invalid_input");

      // PROJECT sin projectId
      const resProjNoId = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          scopeKind: "project",
        })
      );
      expect(resProjNoId.status).toBe(400);
      const bodyProjNoId = await parseResponseBody(resProjNoId);
      expect(bodyProjNoId.ok).toBe(false);
      expect(bodyProjNoId.error?.code).toBe("invalid_input");

      // PROJECT con projectId null
      const resProjNullId = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          scopeKind: "project",
          projectId: null,
        })
      );
      expect(resProjNullId.status).toBe(400);

      // Objeto vacío sin ámbito ni projectId
      const resEmpty = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {})
      );
      expect(resEmpty.status).toBe(400);

      // scopeKind inválido
      const resInvalidScope = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          scopeKind: "arbitrary_scope",
        })
      );
      expect(resInvalidScope.status).toBe(400);
    });

    it("M. rechaza combinaciones de ámbito contradictorias en GET con HTTP 400 invalid_input", async () => {
      const handler = createWorkspaceConversationsCollectionHandler(defaultMockDeps);

      // GENERAL con projectId en consulta
      const resGenWithProj = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations?scopeKind=general&projectId=${VALID_PROJECT_A1}`,
          "GET"
        )
      );
      expect(resGenWithProj.status).toBe(400);
      const bodyGenWithProj = await parseResponseBody(resGenWithProj);
      expect(bodyGenWithProj.ok).toBe(false);
      expect(bodyGenWithProj.error?.code).toBe("invalid_input");

      // PROJECT sin projectId en consulta
      const resProjNoId = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations?scopeKind=project", "GET")
      );
      expect(resProjNoId.status).toBe(400);
      const bodyProjNoId = await parseResponseBody(resProjNoId);
      expect(bodyProjNoId.ok).toBe(false);
      expect(bodyProjNoId.error?.code).toBe("invalid_input");

      // Consulta sin ámbito ni projectId (no debe hacer listado global ciego)
      const resEmpty = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "GET")
      );
      expect(resEmpty.status).toBe(400);
      const bodyEmpty = await parseResponseBody(resEmpty);
      expect(bodyEmpty.ok).toBe(false);
      expect(bodyEmpty.error?.code).toBe("invalid_input");

      // scopeKind inválido
      const resInvalidScope = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations?scopeKind=invalid_scope", "GET")
      );
      expect(resInvalidScope.status).toBe(400);
    });

    it("N. permite creación de conversación de ámbito general en POST con HTTP 201", async () => {
      const handler = createWorkspaceConversationsCollectionHandler(defaultMockDeps);

      // Con scopeKind: "general"
      const res1 = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          scopeKind: "general",
        })
      );
      expect(res1.status).toBe(201);
      const body1 = await parseResponseBody(res1);
      expect(body1.ok).toBe(true);
      expect(body1.data?.conversation?.scopeKind).toBe("general");
      expect(body1.data?.conversation?.projectId).toBeNull();

      // Con scopeKind: "general" y projectId: null
      const res2 = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
          scopeKind: "general",
          projectId: null,
        })
      );
      expect(res2.status).toBe(201);
      const body2 = await parseResponseBody(res2);
      expect(body2.ok).toBe(true);
      expect(body2.data?.conversation?.scopeKind).toBe("general");
      expect(body2.data?.conversation?.projectId).toBeNull();
    });

    it("O. permite listado de conversaciones de ámbito general en GET con HTTP 200", async () => {
      const handler = createWorkspaceConversationsCollectionHandler(defaultMockDeps);

      const res = await handler(
        makeJsonRequest("https://www.buholex.com/api/workspace/conversations?scopeKind=general", "GET")
      );
      expect(res.status).toBe(200);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.data?.items)).toBe(true);
      expect(body.data?.items?.length).toBe(1);
    });
  });

  describe("IB. Saneamiento y Validación Estricta de Type Guards de Respuesta (EVII-04-REVIEW-03)", () => {
    it("valida respuestas HTTP genéricas con isHttpResponseBody y rechaza malformadas", () => {
      // 1. Acepta respuesta exitosa válida con conversación de ámbito general
      const validGeneralSuccess = {
        ok: true,
        data: {
          conversation: {
            id: "11111111-1111-4111-8111-111111111111",
            scopeKind: "general",
            projectId: null,
            lastTurnSequence: 0,
            lifecycleStatus: "active",
            createdAt: "2026-10-30T10:00:00.000Z",
            updatedAt: "2026-10-30T10:00:00.000Z",
          },
        },
      };
      expect(isHttpResponseBody(validGeneralSuccess)).toBe(true);

      // 2. Acepta respuesta exitosa válida con conversación de proyecto
      const validProjectSuccess = {
        ok: true,
        data: {
          conversation: {
            id: "11111111-1111-4111-8111-111111111111",
            scopeKind: "project",
            projectId: "22222222-2222-4222-8222-222222222222",
            lastTurnSequence: 1,
            lifecycleStatus: "active",
            createdAt: "2026-10-30T10:00:00.000Z",
            updatedAt: "2026-10-30T10:00:00.000Z",
          },
        },
      };
      expect(isHttpResponseBody(validProjectSuccess)).toBe(true);

      // 3. Acepta respuesta de error válida
      const validError = {
        ok: false,
        error: {
          code: "unauthorized",
          message: "No autorizado",
        },
      };
      expect(isHttpResponseBody(validError)).toBe(true);

      // 4. Rechaza cuando 'ok' no es booleano
      expect(isHttpResponseBody({ ok: "true" })).toBe(false);
      expect(isHttpResponseBody({ ok: 1 })).toBe(false);
      expect(isHttpResponseBody({ ok: null })).toBe(false);

      // 5. Rechaza cuando ok=false pero falta error o código de error es vacío
      expect(isHttpResponseBody({ ok: false })).toBe(false);
      expect(isHttpResponseBody({ ok: false, error: { code: "", message: "err" } })).toBe(false);

      // 6. Rechaza cuando ok=false pero incluye data
      expect(
        isHttpResponseBody({
          ok: false,
          data: validGeneralSuccess.data,
          error: { code: "invalid_input", message: "Error" },
        })
      ).toBe(false);

      // 7. Rechaza cuando ok=true pero incluye error
      expect(
        isHttpResponseBody({
          ok: true,
          error: { code: "some_error", message: "Msg" },
        })
      ).toBe(false);

      // 8. Rechaza conversación contradictoria: general con projectId
      expect(
        isHttpResponseBody({
          ok: true,
          data: {
            conversation: {
              ...validGeneralSuccess.data.conversation,
              projectId: "22222222-2222-4222-8222-222222222222",
            },
          },
        })
      ).toBe(false);

      // 9. Rechaza conversación contradictoria: project con projectId nulo
      expect(
        isHttpResponseBody({
          ok: true,
          data: {
            conversation: {
              ...validProjectSuccess.data.conversation,
              projectId: null,
            },
          },
        })
      ).toBe(false);

      // 10. Rechaza identificador no UUID o lifecycleStatus inválido
      expect(
        isHttpResponseBody({
          ok: true,
          data: {
            conversation: {
              ...validGeneralSuccess.data.conversation,
              id: "not-a-uuid",
            },
          },
        })
      ).toBe(false);

      expect(
        isHttpResponseBody({
          ok: true,
          data: {
            conversation: {
              ...validGeneralSuccess.data.conversation,
              lifecycleStatus: "unknown_status",
            },
          },
        })
      ).toBe(false);
    });

    it("valida listado de conversaciones con isHttpConversationListResponseBody y rechaza malformadas", () => {
      // 1. Acepta listado válido con ítems de ámbito general y de proyecto
      const validList = {
        ok: true,
        data: {
          items: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              scopeKind: "general",
              projectId: null,
              lastTurnSequence: 0,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
            {
              id: "22222222-2222-4222-8222-222222222222",
              scopeKind: "project",
              projectId: "33333333-3333-4333-8333-333333333333",
              lastTurnSequence: 1,
              lifecycleStatus: "archived",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          ],
          nextCursor: "cursor_base64_example",
          hasMore: true,
        },
      };
      expect(isHttpConversationListResponseBody(validList)).toBe(true);

      // 2. Rechaza cuando ok=true pero falta data
      expect(isHttpConversationListResponseBody({ ok: true })).toBe(false);

      // 3. Rechaza cuando items no es un arreglo
      expect(
        isHttpConversationListResponseBody({
          ok: true,
          data: {
            items: "not-an-array",
            nextCursor: null,
            hasMore: false,
          },
        })
      ).toBe(false);

      // 4. Rechaza cuando un ítem tiene scope general con projectId no nulo
      expect(
        isHttpConversationListResponseBody({
          ok: true,
          data: {
            items: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                scopeKind: "general",
                projectId: "22222222-2222-4222-8222-222222222222",
                lastTurnSequence: 0,
                lifecycleStatus: "active",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T10:00:00.000Z",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      ).toBe(false);

      // 5. Rechaza cuando hasMore falta o no es booleano
      expect(
        isHttpConversationListResponseBody({
          ok: true,
          data: {
            items: [],
            nextCursor: null,
          },
        })
      ).toBe(false);

      // 6. Rechaza cuando nextCursor no es string ni null (ej. número en conversaciones)
      expect(
        isHttpConversationListResponseBody({
          ok: true,
          data: {
            items: [],
            nextCursor: 12345,
            hasMore: false,
          },
        })
      ).toBe(false);
    });

    it("valida listado de mensajes con isHttpMessagesListResponseBody y rechaza malformadas", () => {
      // 1. Acepta listado válido de mensajes (user y assistant)
      const validMessages = {
        ok: true,
        data: {
          items: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              turnSequence: 1,
              messageRole: "user",
              content: "¿Cuál es el plazo?",
              createdAt: "2026-10-30T10:00:00.000Z",
            },
            {
              id: "22222222-2222-4222-8222-222222222222",
              turnSequence: 2,
              messageRole: "assistant",
              content: "El plazo es de 10 días.",
              response: {
                assistantText: "El plazo es de 10 días.",
                citations: [],
              },
              createdAt: "2026-10-30T10:00:05.000Z",
            },
          ],
          nextCursor: 2,
          hasMore: false,
        },
      };
      expect(isHttpMessagesListResponseBody(validMessages)).toBe(true);

      // 2. Rechaza cuando ok=true pero falta data
      expect(isHttpMessagesListResponseBody({ ok: true })).toBe(false);

      // 3. Rechaza mensaje con rol desconocido
      expect(
        isHttpMessagesListResponseBody({
          ok: true,
          data: {
            items: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                turnSequence: 1,
                messageRole: "system",
                content: "System prompt",
                createdAt: "2026-10-30T10:00:00.000Z",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      ).toBe(false);

      // 4. Rechaza turnSequence no positivo
      expect(
        isHttpMessagesListResponseBody({
          ok: true,
          data: {
            items: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                turnSequence: 0,
                messageRole: "user",
                content: "Test",
                createdAt: "2026-10-30T10:00:00.000Z",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        })
      ).toBe(false);

      // 5. Rechaza cuando nextCursor es string en mensajes (debe ser número positivo o null)
      expect(
        isHttpMessagesListResponseBody({
          ok: true,
          data: {
            items: [],
            nextCursor: "string_cursor",
            hasMore: false,
          },
        })
      ).toBe(false);
    });

    it("parseConversationsListResponse y parseMessagesListResponse lanzan error ante respuestas malformadas", async () => {
      // Objeto malformado sin 'data'
      const malformedResponse1 = new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
      await expect(parseConversationsListResponse(malformedResponse1)).rejects.toThrow(
        /Invalid conversations list response JSON/i
      );

      // Objeto malformado con items corruptos en mensajes
      const malformedResponse2 = new Response(
        JSON.stringify({
          ok: true,
          data: {
            items: [{ messageRole: "invalid_role" }],
            nextCursor: null,
            hasMore: false,
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      );
      await expect(parseMessagesListResponse(malformedResponse2)).rejects.toThrow(
        /Invalid messages list response JSON/i
      );
    });
  });

  describe("IC. Guardia de Proyecto Padre en PostgresWorkspaceConversationManagementService (EVII-04-PRIVACY-03-PHASE-A1)", () => {
    const SUBJECT_A = "11111111-1111-4111-8111-111111111111";
    const SUBJECT_B = "22222222-2222-4222-8222-222222222222";
    const testEncKey = Buffer.from(
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "hex"
    );
    const testKeyVer = "key_v1";

    interface InMemoryProjectRow {
      readonly id: string;
      readonly subjectId: string;
      readonly lifecycleStatus: string;
    }

    interface InMemoryConversationRow {
      readonly id: string;
      readonly subjectId: string;
      readonly projectId: string | null;
      readonly scopeKind: string;
      readonly lastTurnSequence: number;
      readonly lifecycleStatus: string;
      readonly createdAt: Date;
      readonly updatedAt: Date;
    }

    interface InMemoryMessageRow {
      readonly id: string;
      readonly subjectId: string;
      readonly conversationId: string;
      readonly turnSequence: number;
      readonly messageRole: "user" | "assistant";
      readonly lifecycleStatus: string;
      readonly keyVersion: string;
      readonly algorithm: string;
      readonly nonce: string;
      readonly ciphertext: string;
      readonly authTag: string;
      readonly createdAt: Date;
    }

    function createInMemoryManagementService(state: {
      readonly projects: readonly InMemoryProjectRow[];
      readonly conversations: readonly InMemoryConversationRow[];
      readonly messages: readonly InMemoryMessageRow[];
      readonly queryLog?: string[];
    }) {
      const mockDb = drizzle.mock({ schema });

      const executeQuery = (
        query: string,
        params: readonly unknown[]
      ): { readonly objects: unknown[]; readonly values: unknown[][] } => {
        state.queryLog?.push(query);
        const normalized = query.replace(/\s+/g, " ").trim().toLowerCase();

        if (normalized.startsWith("set local role")) {
          return { objects: [], values: [] };
        }

        // getConversation select on workspace_private.conversations
        if (
          normalized.includes('from "workspace_private"."conversations"') &&
          normalized.includes('"last_turn_sequence"')
        ) {
          const idParam = String(params[0] ?? "");
          const subjectParam = String(params[1] ?? "");
          const statusParam = String(params[2] ?? "");
          const matched = state.conversations.filter(
            (c) =>
              c.id === idParam &&
              c.subjectId === subjectParam &&
              c.lifecycleStatus === statusParam
          );
          return {
            objects: matched,
            values: matched.map((c) => [
              c.id,
              c.projectId,
              c.scopeKind,
              c.lastTurnSequence,
              c.lifecycleStatus,
              c.createdAt,
              c.updatedAt,
            ]),
          };
        }

        // listMessages select on workspace_private.conversations
        if (
          normalized.includes('from "workspace_private"."conversations"') &&
          !normalized.includes('"last_turn_sequence"')
        ) {
          const idParam = String(params[0] ?? "");
          const subjectParam = String(params[1] ?? "");
          const statusParam = String(params[2] ?? "");
          const matched = state.conversations.filter(
            (c) =>
              c.id === idParam &&
              c.subjectId === subjectParam &&
              c.lifecycleStatus === statusParam
          );
          return {
            objects: matched,
            values: matched.map((c) => [c.id, c.scopeKind, c.projectId]),
          };
        }

        // Parent project guard select on workspace_private.projects
        if (normalized.includes('from "workspace_private"."projects"')) {
          const projIdParam = String(params[0] ?? "");
          const subjectParam = String(params[1] ?? "");
          const statusParam = String(params[2] ?? "");
          const matched = state.projects.filter(
            (p) =>
              p.id === projIdParam &&
              p.subjectId === subjectParam &&
              p.lifecycleStatus === statusParam
          );
          return {
            objects: matched,
            values: matched.map((p) => [p.id]),
          };
        }

        // listMessages select on workspace_private.messages
        if (normalized.includes('from "workspace_private"."messages"')) {
          const convIdParam = String(params[0] ?? "");
          const subjectParam = String(params[1] ?? "");
          const statusParam = String(params[2] ?? "");
          const matched = state.messages
            .filter(
              (m) =>
                m.conversationId === convIdParam &&
                m.subjectId === subjectParam &&
                m.lifecycleStatus === statusParam
            )
            .sort((a, b) => a.turnSequence - b.turnSequence);
          return {
            objects: matched,
            values: matched.map((m) => [
              m.id,
              m.turnSequence,
              m.messageRole,
              m.keyVersion,
              m.algorithm,
              m.nonce,
              m.ciphertext,
              m.authTag,
              m.createdAt,
            ]),
          };
        }

        return { objects: [], values: [] };
      };

      for (const [key, val] of Object.entries(mockDb)) {
        if (key === "$client" && typeof val === "object" && val !== null) {
          Reflect.set(
            val,
            "begin",
            async <T>(cb: (txClient: object) => Promise<T>): Promise<T> => cb(val)
          );
          Reflect.set(
            val,
            "unsafe",
            (query: string, params: readonly unknown[] = []) => {
              const res = executeQuery(query, params);
              return Object.assign(Promise.resolve(res.objects), {
                values: () => Promise.resolve(res.values),
              });
            }
          );
        }
      }

      return new PostgresWorkspaceConversationManagementService({
        db: mockDb,
        config: {
          encryptionKey: testEncKey,
          encryptionKeyVersion: testKeyVer,
        },
      });
    }

    it("1, 2, 3, 4 y 9: getConversation y listMessages exigen proyecto padre activo para scope_kind = project, permiten general sin proyecto y aíslan entre sujetos", async () => {
      const projActiveId = "22222222-2222-4222-8222-222222222201";
      const projArchivedId = "22222222-2222-4222-8222-222222222202";
      const projDeletedId = "22222222-2222-4222-8222-222222222203";
      const projSubjectBId = "22222222-2222-4222-8222-222222222204";

      const convUnderActiveProj = "33333333-3333-4333-8333-333333333301";
      const convUnderArchivedProj = "33333333-3333-4333-8333-333333333302";
      const convUnderDeletedProj = "33333333-3333-4333-8333-333333333303";
      const convGeneral = "33333333-3333-4333-8333-333333333304";
      const convSubjectB = "33333333-3333-4333-8333-333333333305";
      const convMismatchedProjOwner = "33333333-3333-4333-8333-333333333306";

      const now = new Date("2026-10-30T12:00:00.000Z");

      const makeEncryptedUserMsg = (
        msgId: string,
        subjectId: string,
        conversationId: string,
        plaintext: string
      ): InMemoryMessageRow => {
        const env = encryptWorkspaceMessagePayload({
          plaintext,
          key: testEncKey,
          keyVersion: testKeyVer,
          aad: {
            subjectId,
            conversationId,
            turnSequence: 1,
            messageRole: "user",
          },
        });
        return {
          id: msgId,
          subjectId,
          conversationId,
          turnSequence: 1,
          messageRole: "user",
          lifecycleStatus: "active",
          keyVersion: testKeyVer,
          algorithm: env.algorithm,
          nonce: env.nonce,
          ciphertext: env.ciphertext,
          authTag: env.authTag,
          createdAt: now,
        };
      };

      const queryLog: string[] = [];
      const service = createInMemoryManagementService({
        projects: [
          { id: projActiveId, subjectId: SUBJECT_A, lifecycleStatus: "active" },
          { id: projArchivedId, subjectId: SUBJECT_A, lifecycleStatus: "archived" },
          { id: projDeletedId, subjectId: SUBJECT_A, lifecycleStatus: "deleted" },
          { id: projSubjectBId, subjectId: SUBJECT_B, lifecycleStatus: "active" },
        ],
        conversations: [
          {
            id: convUnderActiveProj,
            subjectId: SUBJECT_A,
            projectId: projActiveId,
            scopeKind: "project",
            lastTurnSequence: 1,
            lifecycleStatus: "active",
            createdAt: now,
            updatedAt: now,
          },
          {
            id: convUnderArchivedProj,
            subjectId: SUBJECT_A,
            projectId: projArchivedId,
            scopeKind: "project",
            lastTurnSequence: 1,
            lifecycleStatus: "active",
            createdAt: now,
            updatedAt: now,
          },
          {
            id: convUnderDeletedProj,
            subjectId: SUBJECT_A,
            projectId: projDeletedId,
            scopeKind: "project",
            lastTurnSequence: 1,
            lifecycleStatus: "active",
            createdAt: now,
            updatedAt: now,
          },
          {
            id: convGeneral,
            subjectId: SUBJECT_A,
            projectId: null,
            scopeKind: "general",
            lastTurnSequence: 1,
            lifecycleStatus: "active",
            createdAt: now,
            updatedAt: now,
          },
          {
            id: convSubjectB,
            subjectId: SUBJECT_B,
            projectId: projSubjectBId,
            scopeKind: "project",
            lastTurnSequence: 1,
            lifecycleStatus: "active",
            createdAt: now,
            updatedAt: now,
          },
          {
            id: convMismatchedProjOwner,
            subjectId: SUBJECT_A,
            projectId: projSubjectBId,
            scopeKind: "project",
            lastTurnSequence: 1,
            lifecycleStatus: "active",
            createdAt: now,
            updatedAt: now,
          },
        ],
        messages: [
          makeEncryptedUserMsg(
            "44444444-4444-4444-8444-444444444401",
            SUBJECT_A,
            convUnderActiveProj,
            "Mensaje bajo proyecto activo"
          ),
          makeEncryptedUserMsg(
            "44444444-4444-4444-8444-444444444402",
            SUBJECT_A,
            convUnderArchivedProj,
            "Mensaje bajo proyecto archivado"
          ),
          makeEncryptedUserMsg(
            "44444444-4444-4444-8444-444444444403",
            SUBJECT_A,
            convUnderDeletedProj,
            "Mensaje bajo proyecto eliminado"
          ),
          makeEncryptedUserMsg(
            "44444444-4444-4444-8444-444444444404",
            SUBJECT_A,
            convGeneral,
            "Mensaje en conversación general"
          ),
        ],
        queryLog,
      });

      // 1. Proyecto activo + conversación activa -> permitido
      const getActiveRes = await service.getConversation(SUBJECT_A, convUnderActiveProj);
      expect(getActiveRes.kind).toBe("success");
      if (getActiveRes.kind === "success") {
        expect(getActiveRes.conversation.id).toBe(convUnderActiveProj);
        expect(getActiveRes.conversation.scopeKind).toBe("project");
        expect(getActiveRes.conversation.projectId).toBe(projActiveId);
      }

      const listActiveMsgs = await service.listMessages(SUBJECT_A, convUnderActiveProj, {
        limit: 20,
        direction: "asc",
      });
      expect(listActiveMsgs.kind).toBe("success");
      if (listActiveMsgs.kind === "success") {
        expect(listActiveMsgs.items).toHaveLength(1);
        expect(listActiveMsgs.items[0]?.content).toBe("Mensaje bajo proyecto activo");
      }

      // 2. Proyecto archivado + conversación con estado activo -> rechazado (conversation_not_found, sin leer mensajes)
      queryLog.length = 0;
      const getArchivedProjRes = await service.getConversation(
        SUBJECT_A,
        convUnderArchivedProj
      );
      expect(getArchivedProjRes).toEqual({ kind: "conversation_not_found" });

      const listArchivedProjMsgs = await service.listMessages(
        SUBJECT_A,
        convUnderArchivedProj,
        { limit: 20, direction: "asc" }
      );
      expect(listArchivedProjMsgs).toEqual({ kind: "conversation_not_found" });
      expect(
        queryLog.some((q) => q.toLowerCase().includes('from "workspace_private"."messages"'))
      ).toBe(false);

      // 3. Proyecto deleted + conversación con estado activo -> rechazado (conversation_not_found, sin leer mensajes)
      queryLog.length = 0;
      const getDeletedProjRes = await service.getConversation(
        SUBJECT_A,
        convUnderDeletedProj
      );
      expect(getDeletedProjRes).toEqual({ kind: "conversation_not_found" });

      const listDeletedProjMsgs = await service.listMessages(
        SUBJECT_A,
        convUnderDeletedProj,
        { limit: 20, direction: "asc" }
      );
      expect(listDeletedProjMsgs).toEqual({ kind: "conversation_not_found" });
      expect(
        queryLog.some((q) => q.toLowerCase().includes('from "workspace_private"."messages"'))
      ).toBe(false);

      // 4. Conversación general sin proyecto -> permitida sin consultar workspace_private.projects
      queryLog.length = 0;
      const getGeneralRes = await service.getConversation(SUBJECT_A, convGeneral);
      expect(getGeneralRes.kind).toBe("success");
      if (getGeneralRes.kind === "success") {
        expect(getGeneralRes.conversation.scopeKind).toBe("general");
        expect(getGeneralRes.conversation.projectId).toBeNull();
      }
      const listGeneralMsgs = await service.listMessages(SUBJECT_A, convGeneral, {
        limit: 20,
        direction: "asc",
      });
      expect(listGeneralMsgs.kind).toBe("success");
      if (listGeneralMsgs.kind === "success") {
        expect(listGeneralMsgs.items).toHaveLength(1);
        expect(listGeneralMsgs.items[0]?.content).toBe("Mensaje en conversación general");
      }
      expect(
        queryLog.some((q) => q.toLowerCase().includes('from "workspace_private"."projects"'))
      ).toBe(false);

      // 9. Sujeto A intentando acceder a conversación o proyecto de Sujeto B -> rechazado sin filtrar existencia
      expect(await service.getConversation(SUBJECT_A, convSubjectB)).toEqual({
        kind: "conversation_not_found",
      });
      expect(
        await service.listMessages(SUBJECT_A, convSubjectB, {
          limit: 20,
          direction: "asc",
        })
      ).toEqual({ kind: "conversation_not_found" });

      expect(await service.getConversation(SUBJECT_A, convMismatchedProjOwner)).toEqual({
        kind: "conversation_not_found",
      });
      expect(
        await service.listMessages(SUBJECT_A, convMismatchedProjOwner, {
          limit: 20,
          direction: "asc",
        })
      ).toEqual({ kind: "conversation_not_found" });
    });
  });

  // =========================================================================
  // ID. RESILIENCIA CONCURRENTE Y GESTIÓN SEGURA DE PROMESAS (EVII-04-PRIVACY-03-PHASE-A2.3-S1-P2-C2)
  // =========================================================================
  describe("ID. Resiliencia Concurrente y Gestión Segura de Promesas (C2-01 / C2-02)", () => {
    it("1. Fallo de adquisición del lock: propaga inmediatamente el error y drena tareas sin colgar el test", async () => {
      const scope = new ConcurrencyTestScope();
      const lockAcquired = scope.createSignal();
      const releaseLock = scope.createSignal();
      let taskCompleted = false;

      const simulatedLockError = new Error("Simulated lock acquisition failure (e.g. 42501)");

      const testRun = scope.runWithCleanup(async () => {
        scope.trackTask(
          (async () => {
            try {
              throw simulatedLockError;
            } catch (err) {
              lockAcquired.reject(err);
              throw err;
            } finally {
              taskCompleted = true;
            }
          })()
        );

        await lockAcquired.wait;
        await releaseLock.wait;
      });

      await expect(testRun).rejects.toThrow("Simulated lock acquisition failure (e.g. 42501)");
      expect(taskCompleted).toBe(true);
    });

    it("2. Fallo de una aserción después de adquirir el lock: libera señales en finally y preserva la AssertionError", async () => {
      const scope = new ConcurrencyTestScope();
      const lockAcquired = scope.createSignal();
      const releaseLock = scope.createSignal();
      let blockerReleased = false;

      const testRun = scope.runWithCleanup(async () => {
        scope.trackTask(
          (async () => {
            lockAcquired.resolve();
            await releaseLock.wait;
            blockerReleased = true;
          })()
        );

        await lockAcquired.wait;
        expect("valor_actual").toBe("valor_esperado_distinto");
      });

      await expect(testRun).rejects.toThrow();
      expect(blockerReleased).toBe(true);
    });

    it("3. Rechazo de la transacción auxiliar: observa el rechazo y previene unhandled rejection", async () => {
      const scope = new ConcurrencyTestScope();
      const lockAcquired = scope.createSignal();
      const releaseLock = scope.createSignal();
      let cleanupFinished = false;

      const auxError = new Error("Auxiliary connection terminated abruptly");

      const testRun = scope.runWithCleanup(async () => {
        scope.trackTask(
          (async () => {
            lockAcquired.resolve();
            await releaseLock.wait;
            cleanupFinished = true;
            throw auxError;
          })()
        );

        await lockAcquired.wait;
        releaseLock.resolve();
      });

      await expect(testRun).rejects.toThrow("Auxiliary connection terminated abruptly");
      expect(cleanupFinished).toBe(true);
    });

    it("4. Fallo de la mutación concurrente: captura y propaga el error sin dejar tareas auxiliares pendientes", async () => {
      const scope = new ConcurrencyTestScope();
      const lockAcquired = scope.createSignal();
      const releaseLock = scope.createSignal();
      let holderUnblocked = false;

      const mutateError = new Error("Concurrent mutation failed with DB constraint");

      const testRun = scope.runWithCleanup(async () => {
        scope.trackTask(
          (async () => {
            lockAcquired.resolve();
            await releaseLock.wait;
            holderUnblocked = true;
          })()
        );

        await lockAcquired.wait;

        scope.trackTask(
          (async () => {
            throw mutateError;
          })()
        );

        throw mutateError;
      });

      await expect(testRun).rejects.toThrow("Concurrent mutation failed with DB constraint");
      expect(holderUnblocked).toBe(true);
    });

    it("5. Finalización y recolección de tareas iniciadas ante múltiples fallos: preserva causas primarias y secundarias", async () => {
      const scope = new ConcurrencyTestScope();
      const task1Finished = { val: false };
      const task2Finished = { val: false };

      const primary = new Error("Primary assertion failed");
      const secondary = new Error("Secondary background cleanup error");

      const testRun = scope.runWithCleanup(async () => {
        scope.trackTask(
          (async () => {
            try {
              throw secondary;
            } finally {
              task1Finished.val = true;
            }
          })()
        );

        scope.trackTask(
          (async () => {
            task2Finished.val = true;
          })()
        );

        throw primary;
      });

      let caughtError: unknown = null;
      try {
        await testRun;
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(AggregateError);
      const agg = caughtError as AggregateError;
      expect(agg.errors).toContain(primary);
      expect(agg.errors).toContain(secondary);
      expect(task1Finished.val).toBe(true);
      expect(task2Finished.val).toBe(true);
    });

    it("6. Rechazo de begin() antes de invocar callback: propaga el error a la señal de adquisición, desbloquea await y ejecuta finally sin tareas pendientes", async () => {
      const scope = new ConcurrencyTestScope();
      // 1. Creación de una señal de adquisición y de liberación
      const lockAcquiredSig = scope.createSignal();
      const releaseLockSig = scope.createSignal();

      let callbackInvoked = false;
      let finallyExecuted = false;
      const beginRejectionError = new Error(
        "Connection pool error before transaction callback invocation"
      );

      // Simulación del contrato de runnerSql.begin() cuando rechaza antes de invocar el callback
      const mockRunnerSql = {
        begin: async <T>(
          ..._args: [(tx: unknown) => Promise<T>] | unknown[]
        ): Promise<T> => {
          void _args;
          throw beginRejectionError;
        },
      };

      const testRun = scope.runWithCleanup(async () => {
        try {
          // 2. Registro de la promesa que representa begin()
          // 3. Rechazo de begin() antes de invocar cualquier callback
          const holderPromise = scope.trackTask(
            mockRunnerSql.begin(async () => {
              callbackInvoked = true;
              try {
                lockAcquiredSig.resolve();
              } catch (err) {
                lockAcquiredSig.reject(err);
                throw err;
              }
              await releaseLockSig.wait;
            })
          );

          // 4. Propagación del rechazo hacia la señal
          holderPromise.catch((err) => {
            lockAcquiredSig.reject(err);
          });

          // 5. Salida del await pendiente
          await lockAcquiredSig.wait;

          // Flujo posterior que no debe ejecutarse al haber fallado la adquisición
          await releaseLockSig.wait;
          await holderPromise;
        } finally {
          // 6. Ejecución del bloque finally
          finallyExecuted = true;
        }
      });

      // 9. Preservación del error primario
      let caughtError: unknown = null;
      try {
        await testRun;
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBe(beginRejectionError);
      // 3. Callback no fue invocado
      expect(callbackInvoked).toBe(false);
      // 6. Finally ejecutado
      expect(finallyExecuted).toBe(true);
      // 7. Liberación de señales de limpieza
      expect(releaseLockSig.isSettled()).toBe(true);
      // 8 & 10. Recolección de tareas y ausencia de tareas pendientes
      expect(lockAcquiredSig.isSettled()).toBe(true);
    });
  });

  // =========================================================================
  // IE. TRANSPORTE HTTP DE CICLO DE VIDA DE CONVERSACIONES (EVII-04-PRIVACY-03-PHASE-A2.3-S2-I1)
  // =========================================================================
  describe("IE. Transporte HTTP de Ciclo de Vida de Conversaciones (EVII-04-PRIVACY-03-PHASE-A2.3-S2-I1)", () => {
    it("1. PATCH archive exitoso", async () => {
      const mockService: WorkspaceConversationManagementService = {
        ...defaultMockService,
        async archiveConversation(subId, convId) {
          if (subId === VALID_SUBJECT_A && convId === VALID_CONVERSATION_A1) {
            return {
              kind: "success",
              conversation: {
                id: VALID_CONVERSATION_A1,
                projectId: VALID_PROJECT_A1,
                scopeKind: "project",
                lastTurnSequence: 0,
                lifecycleStatus: "archived",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T12:00:00.000Z",
              },
            };
          }
          return { kind: "conversation_not_found" };
        },
      };

      const handler = createWorkspaceConversationDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          managementService: mockService,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res.status).toBe(200);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(true);
      expect(body.data?.conversation?.id).toBe(VALID_CONVERSATION_A1);
      expect(body.data?.conversation?.lifecycleStatus).toBe("archived");
    });

    it("2. PATCH request_deletion exitoso", async () => {
      const mockService: WorkspaceConversationManagementService = {
        ...defaultMockService,
        async requestConversationDeletion(subId, convId) {
          if (subId === VALID_SUBJECT_A && convId === VALID_CONVERSATION_A1) {
            return {
              kind: "success",
              conversation: {
                id: VALID_CONVERSATION_A1,
                projectId: VALID_PROJECT_A1,
                scopeKind: "project",
                lastTurnSequence: 0,
                lifecycleStatus: "deletion_requested",
                createdAt: "2026-10-30T10:00:00.000Z",
                updatedAt: "2026-10-30T12:00:00.000Z",
              },
            };
          }
          return { kind: "conversation_not_found" };
        },
      };

      const handler = createWorkspaceConversationDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          managementService: mockService,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "request_deletion" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res.status).toBe(200);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(true);
      expect(body.data?.conversation?.id).toBe(VALID_CONVERSATION_A1);
      expect(body.data?.conversation?.lifecycleStatus).toBe("deletion_requested");
    });

    it("3. Repetición idempotente", async () => {
      let callCount = 0;
      const mockService: WorkspaceConversationManagementService = {
        ...defaultMockService,
        async archiveConversation(subId, convId) {
          callCount++;
          return {
            kind: "success",
            conversation: {
              id: convId,
              projectId: VALID_PROJECT_A1,
              scopeKind: "project",
              lastTurnSequence: 0,
              lifecycleStatus: "archived",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T12:00:00.000Z",
            },
          };
        },
      };

      const handler = createWorkspaceConversationDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          managementService: mockService,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res1 = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res1.status).toBe(200);

      const res2 = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res2.status).toBe(200);
      expect(callCount).toBe(2);
    });

    it("4. Transición inválida → 409", async () => {
      const mockService: WorkspaceConversationManagementService = {
        ...defaultMockService,
        async archiveConversation() {
          return {
            kind: "invalid_lifecycle_transition",
            currentStatus: "deletion_requested",
            targetAction: "archive",
          };
        },
      };

      const handler = createWorkspaceConversationDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          managementService: mockService,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res.status).toBe(409);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("invalid_lifecycle_transition");
      expect(body.error?.message).toBe("Transición de ciclo de vida no permitida.");
    });

    it("5. Recurso deleted → 404 (no 409)", async () => {
      const mockService: WorkspaceConversationManagementService = {
        ...defaultMockService,
        async archiveConversation() {
          return { kind: "conversation_not_found" };
        },
        async requestConversationDeletion() {
          return { kind: "conversation_not_found" };
        },
      };

      const handler = createWorkspaceConversationDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          managementService: mockService,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const resArchive = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(resArchive.status).toBe(404);
      const bodyArchive = await parseResponseBody(resArchive);
      expect(bodyArchive.ok).toBe(false);
      expect(bodyArchive.error?.code).toBe("conversation_not_found");

      const resDel = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "request_deletion" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(resDel.status).toBe(404);
      const bodyDel = await parseResponseBody(resDel);
      expect(bodyDel.ok).toBe(false);
      expect(bodyDel.error?.code).toBe("conversation_not_found");
    });

    it("6. Recurso ajeno o inexistente → 404", async () => {
      const handler = createWorkspaceConversationDetailHandler(defaultMockDeps);
      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res.status).toBe(404);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("conversation_not_found");
    });

    it("7. Proyecto padre inactivo → 404", async () => {
      // Cuando el dominio detecta que el proyecto padre está inactivo, devuelve conversation_not_found
      const mockService: WorkspaceConversationManagementService = {
        ...defaultMockService,
        async archiveConversation() {
          return { kind: "conversation_not_found" };
        },
      };

      const handler = createWorkspaceConversationDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          managementService: mockService,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res.status).toBe(404);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("conversation_not_found");
    });

    it("8. Acción desconocida → 400", async () => {
      const handler = createWorkspaceConversationDetailHandler(defaultMockDeps);
      for (const badAction of ["restore", "delete", "purge", "unknown_action", ""]) {
        const res = await handler(
          makeJsonRequest(
            `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
            "PATCH",
            { action: badAction }
          ),
          { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
        );
        expect(res.status).toBe(400);
        const body = await parseResponseBody(res);
        expect(body.ok).toBe(false);
        expect(body.error?.code).toBe("invalid_input");
      }
    });

    it("9. Campos adicionales → 400", async () => {
      const handler = createWorkspaceConversationDetailHandler(defaultMockDeps);
      const forbiddenPayloads = [
        { action: "archive", name: "nuevo nombre" },
        { action: "archive", description: "desc" },
        { action: "archive", subjectId: "99999999-9999-4999-8999-999999999999" },
        { action: "archive", lifecycleStatus: "deleted" },
        { action: "archive", id: VALID_CONVERSATION_A1 },
        { action: "request_deletion", createdAt: "2026-10-30T10:00:00Z" },
        { action: "request_deletion", updatedAt: "2026-10-30T10:00:00Z" },
        { action: "archive", extraProp: 123 },
      ];

      for (const payload of forbiddenPayloads) {
        const res = await handler(
          makeJsonRequest(
            `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
            "PATCH",
            payload
          ),
          { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
        );
        expect(res.status).toBe(400);
        const body = await parseResponseBody(res);
        expect(body.ok).toBe(false);
        expect(body.error?.code).toBe("invalid_input");
      }
    });

    it("10. UUID inválido → 400", async () => {
      const handler = createWorkspaceConversationDetailHandler(defaultMockDeps);
      const res = await handler(
        makeJsonRequest(
          "https://www.buholex.com/api/workspace/conversations/invalid-not-uuid",
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ conversationId: "invalid-not-uuid" }) }
      );
      expect(res.status).toBe(400);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("invalid_input");
      expect(body.error?.message).toContain("UUID");
    });

    it("11. Sin autenticación → 401", async () => {
      const handler = createWorkspaceConversationDetailHandler({
        getSession: async () => null,
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res.status).toBe(401);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("authentication_required");
    });

    it("12. Origen rechazado → 403", async () => {
      const handler = createWorkspaceConversationDetailHandler(defaultMockDeps);
      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "archive" },
          { origin: "https://hostile-site.com" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res.status).toBe(403);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("origin_not_allowed");
    });

    it("13. Content-Type inválido → 415", async () => {
      const handler = createWorkspaceConversationDetailHandler(defaultMockDeps);

      const resText = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          JSON.stringify({ action: "archive" }),
          { "content-type": "text/plain" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(resText.status).toBe(415);
      const bodyText = await parseResponseBody(resText);
      expect(bodyText.ok).toBe(false);
      expect(bodyText.error?.code).toBe("unsupported_media_type");

      const resMissing = await handler(
        new Request(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          {
            method: "PATCH",
            headers: { origin: "https://www.buholex.com" },
            body: JSON.stringify({ action: "archive" }),
          }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(resMissing.status).toBe(415);
    });

    it("14. Body superior al límite → 413", async () => {
      const handler = createWorkspaceConversationDetailHandler({
        ...defaultMockDeps,
        maxBodyBytes: 128,
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          JSON.stringify({ action: "archive", padding: "x".repeat(300) })
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res.status).toBe(413);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("payload_too_large");
    });

    it("15. DELETE no permitido → 405", async () => {
      const handler = createWorkspaceConversationDetailHandler(defaultMockDeps);
      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "DELETE"
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res.status).toBe(405);
      expect(res.headers.get("Allow")).toBe("GET, PATCH");
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(false);
      expect(body.error?.code).toBe("method_not_allowed");
    });

    it("16. GET preexistente preservado", async () => {
      let getCalled = false;
      const mockService: WorkspaceConversationManagementService = {
        ...defaultMockService,
        async getConversation(subId, convId) {
          getCalled = true;
          return {
            kind: "success",
            conversation: {
              id: convId,
              projectId: VALID_PROJECT_A1,
              scopeKind: "project",
              lastTurnSequence: 0,
              lifecycleStatus: "active",
              createdAt: "2026-10-30T10:00:00.000Z",
              updatedAt: "2026-10-30T10:00:00.000Z",
            },
          };
        },
      };

      const handler = createWorkspaceConversationDetailHandler({
        getSession: async () => createAuthenticatedSession(),
        runtimeFactory: () => ({
          managementService: mockService,
          subjectRepository: createMockSubjectRepository(),
        }),
      });

      const res = await handler(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "GET"
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(res.status).toBe(200);
      expect(getCalled).toBe(true);
      const body = await parseResponseBody(res);
      expect(body.ok).toBe(true);
      expect(body.data?.conversation?.id).toBe(VALID_CONVERSATION_A1);
    });

    it("17. Exportes reales de la ruta de conversaciones (GET, PATCH, sin DELETE)", async () => {
      expect(typeof conversationRoute.GET).toBe("function");
      expect(typeof conversationRoute.PATCH).toBe("function");
      expect("DELETE" in conversationRoute).toBe(false);

      const unauthRes = await conversationRoute.PATCH(
        makeJsonRequest(
          `https://www.buholex.com/api/workspace/conversations/${VALID_CONVERSATION_A1}`,
          "PATCH",
          { action: "archive" }
        ),
        { params: Promise.resolve({ conversationId: VALID_CONVERSATION_A1 }) }
      );
      expect(unauthRes.status).toBe(401);
    });
  });

  // =========================================================================
  // II. PRUEBAS FÍSICAS SOBRE POSTGRESQL 17 DOCKER (VERIFIED_ON_REAL_POSTGRESQL)
  // =========================================================================
  describe("II. Pruebas Físicas PostgreSQL 17 (VERIFIED_ON_REAL_POSTGRESQL)", () => {
    const isTestDbConfigured =
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL) &&
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL) &&
      process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true";

    const WORKSPACE_CONVERSATION_MIGRATION_CHAIN_FILES = [
      "0010_optimal_doctor_strange.sql",
      "0041_hermes_control_schema.sql",
      "0042_hermes_control_lease_lock_privilege.sql",
      "0043_supabase_auth_provider_support.sql",
      "0044_operator_authorization_runtime.sql",
      "0045_workspace_private_foundation.sql",
      "0046_workspace_private_messages.sql",
      "0047_workspace_messages_operation_binding.sql",
      "0048_workspace_cross_schema_coordinator.sql",
      "0049_workspace_conversational_operations.sql",
      "0050_provider_daily_usage_workspace_conversation.sql",
      "0051_analysis_operations_dispatch_consumption.sql",
      "0052_workspace_coordinator_lease_finalization.sql",
      "0053_workspace_project_metadata.sql",
      "0054_workspace_lifecycle_states.sql",
      "0055_analysis_operations_resolution_mode.sql",
    ] as const;

    const WORKSPACE_CANONICAL_LOCK_NAMESPACE = "jurisprudence_harness" as const;
    const WORKSPACE_CANONICAL_LOCK_KEYS = [
      "authorization",
      "hermes_control",
      "workspace_cluster_roles",
      "workspace_private",
    ] as const;

    it.skipIf(!isTestDbConfigured)(
      "ejecuta operaciones físicas de gestión de conversaciones y recuperación de mensajes sobre PostgreSQL 17",
      async () => {
        const rawRunnerUrl = process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL;
        const rawAdminUrl = process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL;
        if (!rawRunnerUrl || !rawAdminUrl) return;

        const runnerUrl = new URL(rawRunnerUrl);
        const adminUrl = new URL(rawAdminUrl);

        const adminReserved = postgres(adminUrl.toString(), {
          max: 1,
          idle_timeout: 20,
          connect_timeout: 10,
        });
        const runnerSql = postgres(runnerUrl.toString(), {
          max: 10,
          idle_timeout: 20,
          connect_timeout: 10,
        });

        const migrationsDir = join(process.cwd(), "database", "migrations");

        try {
          for (const lockKey of WORKSPACE_CANONICAL_LOCK_KEYS) {
            await adminReserved`
              SELECT pg_advisory_lock(
                hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
                hashtext(${lockKey})
              )
            `;
          }

          // Initial cleanup to guarantee clean slate
          await adminReserved.unsafe(`
            DROP SCHEMA IF EXISTS workspace_private CASCADE;
            DROP SCHEMA IF EXISTS hermes_control CASCADE;
            DROP SCHEMA IF EXISTS "authorization" CASCADE;
          `);
          const rolesToReset = [
            "workspace_coordinator_login",
            "workspace_coordinator_runtime",
            "workspace_private_login",
            "workspace_private_runtime",
            "hermes_control_login",
            "hermes_control_runtime",
            "operator_authorization_runtime",
            "complaints_authorization_login",
            "complaints_authorization_runtime",
          ];
          for (const r of rolesToReset) {
            try {
              await adminReserved.unsafe(`DROP OWNED BY "${r}"`);
              await adminReserved.unsafe(`DROP ROLE IF EXISTS "${r}"`);
            } catch {
              // Best effort
            }
          }

          for (const fileName of WORKSPACE_CONVERSATION_MIGRATION_CHAIN_FILES) {
            const sqlContent = readFileSync(join(migrationsDir, fileName), "utf8");
            await adminReserved.unsafe(sqlContent);
          }

          const runnerRoleName = runnerUrl.username;
          if (runnerRoleName) {
            await adminReserved.unsafe(`
              GRANT workspace_coordinator_runtime TO "${runnerRoleName}";
              GRANT workspace_private_runtime TO "${runnerRoleName}";
              GRANT hermes_control_runtime TO "${runnerRoleName}";
            `);
          }

          // Setup Seed Subjects A and B in hermes_control.subject_identities
          const physSubA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
          const physSubB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
          await adminReserved`
            INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
            VALUES
              (${physSubA}, 'auth0', 'auth0|user_phys_a'),
              (${physSubB}, 'auth0', 'auth0|user_phys_b')
          `;

          // Setup Projects: Project A1 & A2 (owned by Subject A), Project B1 (owned by Subject B)
          const physProjA1 = "11111111-1111-4111-8111-111111111111";
          const physProjA2 = "22222222-2222-4222-8222-222222222222";
          const physProjB1 = "33333333-3333-4333-8333-333333333333";
          await adminReserved`
            INSERT INTO workspace_private.projects (id, subject_id, lifecycle_status)
            VALUES
              (${physProjA1}, ${physSubA}, 'active'),
              (${physProjA2}, ${physSubA}, 'active'),
              (${physProjB1}, ${physSubB}, 'active')
          `;

          const testKey = Buffer.from(
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "hex"
          );
          const testKeyVersion = "key_v1";

          const runnerDb = drizzle(runnerSql, { schema });

          const physicalManagementRuntime = createWorkspaceConversationManagementRuntime({
            workspacePrivateDb: runnerDb,
            hermesDb: runnerDb,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            fingerprintSecret: "test_super_secret_fingerprint_key_at_least_32_bytes",
            tokenSecret: "test_super_secret_token_key_at_least_32_bytes_length",
            limits: {
              concurrencyLimit: 5,
              dailyProviderCallLimit: 50,
              leaseTtlSeconds: 75,
            },
          });

          const createPhysicalHandlerBundle = (subProviderId: string) => {
            const deps = {
              getSession: async () => createAuthenticatedSession("auth0", subProviderId),
              runtimeFactory: () => physicalManagementRuntime,
            };
            return {
              collectionHandler: createWorkspaceConversationsCollectionHandler(deps),
              detailHandler: createWorkspaceConversationDetailHandler(deps),
              messagesHandler: createWorkspaceConversationMessagesHandler(deps),
            };
          };

          const bundleA = createPhysicalHandlerBundle("auth0|user_phys_a");
          const bundleB = createPhysicalHandlerBundle("auth0|user_phys_b");

          // -----------------------------------------------------------------
          // VERIFICACIÓN 1 & 2: Creación autenticada de conversación bajo proyecto propio
          // -----------------------------------------------------------------
          const resCreateA1 = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: physProjA1,
            })
          );
          expect(resCreateA1.status).toBe(201);
          const bodyCreateA1 = await parseResponseBody(resCreateA1);
          expect(bodyCreateA1.ok).toBe(true);
          expect(bodyCreateA1.data?.conversation?.projectId).toBe(physProjA1);
          expect(bodyCreateA1.data?.conversation?.scopeKind).toBe("project");
          expect(bodyCreateA1.data?.conversation?.lastTurnSequence).toBe(0);
          expect(bodyCreateA1.data?.conversation?.lifecycleStatus).toBe("active");
          const rawConvId = bodyCreateA1.data?.conversation?.id;
          expect(rawConvId).toBeDefined();
          if (!rawConvId) throw new Error("Expected conversation id to be created");
          const createdConvIdA1: string = rawConvId;

          // Physical DB verification of created row
          const dbConvs = await adminReserved`
            SELECT id, subject_id, project_id, scope_kind, last_turn_sequence, lifecycle_status
            FROM workspace_private.conversations
            WHERE id = ${createdConvIdA1}
          `;
          expect(dbConvs.length).toBe(1);
          expect(dbConvs[0]?.subject_id).toBe(physSubA);
          expect(dbConvs[0]?.project_id).toBe(physProjA1);

          // -----------------------------------------------------------------
          // VERIFICACIÓN 3 & 4: Rechazo de proyecto ajeno y proyecto inexistente
          // -----------------------------------------------------------------
          // Subject A attempts to create in Subject B's project (alien) -> 404
          const resAlienProj = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: physProjB1,
            })
          );
          expect(resAlienProj.status).toBe(404);
          const bodyAlienProj = await parseResponseBody(resAlienProj);
          expect(bodyAlienProj.ok).toBe(false);
          expect(bodyAlienProj.error?.code).toBe("project_not_found");

          // Subject A attempts to create in random UUID (nonexistent) -> 404
          const randomUuid = "99999999-9999-4999-8999-999999999999";
          const resNonexistentProj = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: randomUuid,
            })
          );
          expect(resNonexistentProj.status).toBe(404);

          // -----------------------------------------------------------------
          // VERIFICACIÓN 5, 7 & 8: Listado owner-scoped y aislamiento entre proyectos y sujetos
          // -----------------------------------------------------------------
          // Create second conversation in Project A1, and one in Project A2
          const resCreateA2 = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: physProjA1,
            })
          );
          expect(resCreateA2.status).toBe(201);
          const bodyCreateA2 = await parseResponseBody(resCreateA2);
          const rawConvIdA2 = bodyCreateA2.data?.conversation?.id;
          expect(rawConvIdA2).toBeDefined();
          if (!rawConvIdA2) throw new Error("Expected conversation id A2 to be created");
          const createdConvIdA2: string = rawConvIdA2;

          const resCreateProjA2Conv = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: physProjA2,
            })
          );
          expect(resCreateProjA2Conv.status).toBe(201);

          // List conversations in Project A1
          const resListA1 = await bundleA.collectionHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations?projectId=${physProjA1}`, "GET")
          );
          expect(resListA1.status).toBe(200);
          const listA1Parsed = await parseConversationsListResponse(resListA1);
          expect(listA1Parsed.ok).toBe(true);
          expect(listA1Parsed.data?.items?.length).toBe(2);
          const listedItems = listA1Parsed.data?.items ?? [];
          const listedIds = listedItems.map((item) => item.id);
          expect(listedIds).toContain(createdConvIdA1);
          expect(listedIds).toContain(createdConvIdA2);

          // Subject B attempts to list Project A1 conversations -> 404 project_not_found
          const resListAlien = await bundleB.collectionHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations?projectId=${physProjA1}`, "GET")
          );
          expect(resListAlien.status).toBe(404);

          // -----------------------------------------------------------------
          // VERIFICACIÓN 9 & 10: Paginación estable y ordenamiento determinista
          // -----------------------------------------------------------------
          // Query with limit=1
          const resPage1 = await bundleA.collectionHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations?projectId=${physProjA1}&limit=1`, "GET")
          );
          expect(resPage1.status).toBe(200);
          const page1Parsed = await parseConversationsListResponse(resPage1);
          expect(page1Parsed.data?.items?.length).toBe(1);
          expect(page1Parsed.data?.hasMore).toBe(true);
          const cursor1 = page1Parsed.data?.nextCursor;
          expect(typeof cursor1).toBe("string");

          // Query page 2 with cursor
          const resPage2 = await bundleA.collectionHandler(
            makeJsonRequest(
              `https://www.buholex.com/api/workspace/conversations?projectId=${physProjA1}&limit=1&cursor=${cursor1}`,
              "GET"
            )
          );
          expect(resPage2.status).toBe(200);
          const page2Parsed = await parseConversationsListResponse(resPage2);
          expect(page2Parsed.data?.items?.length).toBe(1);
          const page1Items = page1Parsed.data?.items ?? [];
          const page2Items = page2Parsed.data?.items ?? [];
          const item1Id = page1Items[0]?.id;
          const item2Id = page2Items[0]?.id;
          expect(item1Id).not.toBe(item2Id); // No duplicates
          expect(page2Parsed.data?.hasMore).toBe(false);

          // -----------------------------------------------------------------
          // VERIFICACIÓN 6 & 18: Detalle owner-scoped y 404 para conversación ajena
          // -----------------------------------------------------------------
          // Subject A gets detail of own conversation
          const resDetailA = await bundleA.detailHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdConvIdA1}`, "GET"),
            { params: { conversationId: createdConvIdA1 as string } }
          );
          expect(resDetailA.status).toBe(200);
          const bodyDetailA = await parseResponseBody(resDetailA);
          expect(bodyDetailA.data?.conversation?.id).toBe(createdConvIdA1);
          expect(bodyDetailA.data?.conversation?.projectId).toBe(physProjA1);

          // Subject B attempts to get Subject A's conversation -> 404
          const resDetailAlien = await bundleB.detailHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdConvIdA1}`, "GET"),
            { params: { conversationId: createdConvIdA1 as string } }
          );
          expect(resDetailAlien.status).toBe(404);
          const bodyDetailAlien = await parseResponseBody(resDetailAlien);
          expect(bodyDetailAlien.error?.code).toBe("conversation_not_found");

          // Nonexistent conversation -> 404
          const resDetailNonexistent = await bundleA.detailHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${randomUuid}`, "GET"),
            { params: { conversationId: randomUuid } }
          );
          expect(resDetailNonexistent.status).toBe(404);

          // -----------------------------------------------------------------
          // VERIFICACIÓN 11, 12, 13 & 14: Historial de mensajes, descifrado AES-256-GCM, Envelope V1 y Legacy
          // -----------------------------------------------------------------
          // Turn 1: User message (plaintext)
          const userText = "¿Cuál es el plazo de prescripción laboral en el Perú?";
          const encryptedUser = encryptWorkspaceMessagePayload({
            plaintext: userText,
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: physSubA,
              conversationId: createdConvIdA1 as string,
              turnSequence: 1,
              messageRole: "user",
            },
          });

          // Turn 2: Assistant structured envelope V1
          const assistantEnvelopeContent: WorkspaceAssistantResponseContent = {
            assistantText: "El plazo de prescripción laboral de derechos individuales es de cuatro años.",
            providerModel: {
              provider: "hermes-simulated",
              model: "hermes-simulated-v1",
            },
            citations: [
              {
                title: "Ley N° 27321",
                excerpt: "Las acciones por derechos derivados de la relación laboral prescriben a los 4 años.",
              },
            ],
            usage: {
              promptTokens: 25,
              completionTokens: 35,
              totalTokens: 60,
            },
          };
          const serializedEnvelope = serializeWorkspaceAssistantEnvelope(assistantEnvelopeContent);
          const encryptedAssistant = encryptWorkspaceMessagePayload({
            plaintext: serializedEnvelope,
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: physSubA,
              conversationId: createdConvIdA1 as string,
              turnSequence: 2,
              messageRole: "assistant",
            },
          });

          // Turn 3: Assistant legacy plaintext (without envelope format marker)
          const legacyText = "Respuesta textual histórica legacy sin envelope.";
          const encryptedLegacy = encryptWorkspaceMessagePayload({
            plaintext: legacyText,
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: physSubA,
              conversationId: createdConvIdA1 as string,
              turnSequence: 3,
              messageRole: "assistant",
            },
          });

          // Insert the 3 messages into workspace_private.messages
          await adminReserved`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag
            ) VALUES
              (
                gen_random_uuid(), ${physSubA}, ${createdConvIdA1}, 1, 'user',
                'active', ${encryptedUser.keyVersion}, 'aes-256-gcm',
                ${encryptedUser.nonce}, ${encryptedUser.ciphertext}, ${encryptedUser.authTag}
              ),
              (
                gen_random_uuid(), ${physSubA}, ${createdConvIdA1}, 2, 'assistant',
                'active', ${encryptedAssistant.keyVersion}, 'aes-256-gcm',
                ${encryptedAssistant.nonce}, ${encryptedAssistant.ciphertext}, ${encryptedAssistant.authTag}
              ),
              (
                gen_random_uuid(), ${physSubA}, ${createdConvIdA1}, 3, 'assistant',
                'active', ${encryptedLegacy.keyVersion}, 'aes-256-gcm',
                ${encryptedLegacy.nonce}, ${encryptedLegacy.ciphertext}, ${encryptedLegacy.authTag}
              )
          `;

          // Fetch messages via HTTP API
          const resMessages = await bundleA.messagesHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdConvIdA1}/messages`, "GET"),
            { params: { conversationId: createdConvIdA1 as string } }
          );
          expect(resMessages.status).toBe(200);
          const messagesParsed = await parseMessagesListResponse(resMessages);
          expect(messagesParsed.ok).toBe(true);
          expect(messagesParsed.data?.items?.length).toBe(3);

          const items = messagesParsed.data?.items ?? [];
          const item0 = items[0];
          const item1 = items[1];
          const item2 = items[2];
          expect(item0).toBeDefined();
          expect(item1).toBeDefined();
          expect(item2).toBeDefined();
          if (!item0 || !item1 || !item2) throw new Error("Expected 3 items");

          // Turn 1 (User)
          expect(item0.turnSequence).toBe(1);
          expect(item0.messageRole).toBe("user");
          expect(item0.content).toBe(userText);
          expect("ciphertext" in item0).toBe(false);
          expect("nonce" in item0).toBe(false);

          // Turn 2 (Assistant V1)
          expect(item1.turnSequence).toBe(2);
          expect(item1.messageRole).toBe("assistant");
          expect(item1.content).toContain("cuatro años");
          if (item1.messageRole === "assistant") {
            expect(item1.response).toBeDefined();
            expect(item1.response.citations[0]?.title).toBe("Ley N° 27321");
            expect(item1.response.usage?.totalTokens).toBe(60);
          }

          // Turn 3 (Assistant Legacy)
          expect(item2.turnSequence).toBe(3);
          expect(item2.messageRole).toBe("assistant");
          expect(item2.content).toBe(legacyText);
          if (item2.messageRole === "assistant") {
            expect(item2.response.citations).toEqual([]);
          }

          // -----------------------------------------------------------------
          // VERIFICACIÓN 15: Rechazo de ciphertext manipulado
          // -----------------------------------------------------------------
          const tamperedMessageId = "77777777-7777-4777-8777-777777777777";
          const resCreateTamperedConv = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              projectId: physProjA1,
            })
          );
          const rawTamperedId = (await parseResponseBody(resCreateTamperedConv)).data?.conversation?.id;
          expect(rawTamperedId).toBeDefined();
          if (!rawTamperedId) throw new Error("Expected tampered conversation id");
          const tamperedConvId: string = rawTamperedId;

          // Insert tampered message
          await adminReserved`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag
            ) VALUES (
              ${tamperedMessageId}, ${physSubA}, ${tamperedConvId}, 1, 'user',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${encryptedUser.nonce}, 'corrupted_ciphertext_tampered_payload', ${encryptedUser.authTag}
            )
          `;

          const resTampered = await bundleA.messagesHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${tamperedConvId}/messages`, "GET"),
            { params: { conversationId: tamperedConvId as string } }
          );
          expect(resTampered.status).toBe(500);
          const bodyTampered = await parseResponseBody(resTampered);
          expect(bodyTampered.error?.code).toBe("message_decryption_failed");

          // -----------------------------------------------------------------
          // VERIFICACIÓN 16: Rechazo de AAD incorrecto
          // -----------------------------------------------------------------
          expect(() => {
            decryptWorkspaceMessagePayload({
              envelope: encryptedUser,
              key: testKey,
              aad: {
                subjectId: physSubB, // wrong subject
                conversationId: createdConvIdA1 as string,
                turnSequence: 1,
                messageRole: "user",
              },
            });
          }).toThrow();

          // -----------------------------------------------------------------
          // VERIFICACIÓN 17: Rechazo de versión desconocida
          // -----------------------------------------------------------------
          const resUnknownKeyVersion = await physicalManagementRuntime.managementService.listMessages(
            physSubA,
            createdConvIdA1,
            { limit: 10, direction: "asc" }
          );
          // With configured key version it succeeds
          expect(resUnknownKeyVersion.kind).toBe("success");

          const mismatchService = new PostgresWorkspaceConversationManagementService({
            db: runnerDb,
            config: {
              encryptionKey: testKey,
              encryptionKeyVersion: "unknown_v99",
            },
          });
          const resMismatch = await mismatchService.listMessages(
            physSubA,
            createdConvIdA1 as string,
            { limit: 10, direction: "asc" }
          );
          expect(resMismatch.kind).toBe("decryption_failed");
          if (resMismatch.kind === "decryption_failed") {
            expect(resMismatch.reason).toContain("unsupported_key_version");
          }

          // -----------------------------------------------------------------
          // VERIFICACIÓN FIX-01.1: Diagnóstico de rol efectivo en Postgres
          // -----------------------------------------------------------------
          if ("getCurrentRoleDiagnostics" in physicalManagementRuntime.managementService) {
            const diag = await (
              physicalManagementRuntime.managementService as PostgresWorkspaceConversationManagementService
            ).getCurrentRoleDiagnostics();
            expect(diag.currentUser).toBe("workspace_private_runtime");
            expect(diag.currentRole).toBe("workspace_private_runtime");
            expect(diag.currentUser).not.toBe("postgres");
            expect(diag.currentUser).not.toBe("test_runner");
          }

          // -----------------------------------------------------------------
          // VERIFICACIÓN FIX-01.2: Aislamiento de privilegios - Fallo al consultar hermes_control
          // -----------------------------------------------------------------
          let deniedHermesAccess = false;
          try {
            await withWorkspacePrivateRole(runnerDb, async (tx) => {
              await tx.execute(sql`SELECT count(*) FROM hermes_control.analysis_operations`);
            });
          } catch (err: unknown) {
            deniedHermesAccess = true;
            const errorObj = err as {
              cause?: { code?: string; message?: string };
              code?: string;
              message?: string;
            };
            const code = errorObj.cause?.code ?? errorObj.code;
            const message = errorObj.cause?.message ?? errorObj.message ?? "";
            expect(code === "42501" || /permission denied/i.test(message)).toBe(true);
          }
          expect(deniedHermesAccess).toBe(true);

          // -----------------------------------------------------------------
          // VERIFICACIÓN FIX-01.3: Lazy initialization de managementService en 3F
          // -----------------------------------------------------------------
          let lazyDbInvoked = false;
          const conversationRuntime = createWorkspaceConversationRuntime({
            coordinatorDb: runnerDb,
            hermesDb: runnerDb,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            fingerprintSecret: "test_super_secret_fingerprint_key_at_least_32_bytes",
            tokenSecret: "test_super_secret_token_key_at_least_32_bytes_length",
            limits: {
              concurrencyLimit: 5,
              dailyProviderCallLimit: 50,
              leaseTtlSeconds: 75,
            },
            getWorkspacePrivateDatabase: () => {
              lazyDbInvoked = true;
              return runnerDb;
            },
          });

          // Orchestrator and subjectRepository do not trigger private DB connection
          expect(lazyDbInvoked).toBe(false);
          expect(conversationRuntime.orchestrator).toBeDefined();
          expect(conversationRuntime.subjectRepository).toBeDefined();
          expect(lazyDbInvoked).toBe(false);

          // Accessing managementService triggers resolution
          const lazyManagementService = conversationRuntime.managementService;
          expect(lazyDbInvoked).toBe(true);
          expect(lazyManagementService).toBeDefined();

          // -----------------------------------------------------------------
          // VERIFICACIÓN 21 & 22: Sin exposición de secretos y sin plaintext persistido
          // -----------------------------------------------------------------
          // Verify no plaintext in DB
          const dbMsgRows = await adminReserved`
            SELECT ciphertext FROM workspace_private.messages WHERE conversation_id = ${createdConvIdA1}
          `;
          for (const row of dbMsgRows) {
            const rawCiphertext = String(row?.ciphertext);
            expect(rawCiphertext).not.toContain("plazo de prescripción");
            expect(rawCiphertext).not.toContain("Ley N° 27321");
          }

          // Verify no secrets in HTTP response
          const serializedResponse = JSON.stringify(messagesParsed);
          expect(serializedResponse).not.toContain("0123456789abcdef");
          expect(serializedResponse).not.toContain("test_super_secret");

          // -----------------------------------------------------------------
          // VERIFICACIÓN 23 & 24: Cero reserva de cuota y cero despacho en operaciones de lectura
          // -----------------------------------------------------------------
          const opCount = await adminReserved`
            SELECT count(*) FROM hermes_control.analysis_operations
          `;
          expect(Number(opCount[0]?.count)).toBe(0);

          const quotaRows = await adminReserved`
            SELECT count(*) FROM hermes_control.subject_quota_usage
          `;
          expect(Number(quotaRows[0]?.count)).toBe(0);

          // -----------------------------------------------------------------
          // VERIFICACIÓN 25: Conversaciones de ámbito GENERAL en PostgreSQL Físico
          // -----------------------------------------------------------------
          // 1. Creación autenticada de conversación general (sin projectId)
          const resCreateGen1 = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              scopeKind: "general",
            })
          );
          expect(resCreateGen1.status).toBe(201);
          const bodyCreateGen1 = await parseResponseBody(resCreateGen1);
          expect(bodyCreateGen1.ok).toBe(true);
          expect(bodyCreateGen1.data?.conversation?.scopeKind).toBe("general");
          expect(bodyCreateGen1.data?.conversation?.projectId).toBeNull();
          expect(bodyCreateGen1.data?.conversation?.lastTurnSequence).toBe(0);
          expect(bodyCreateGen1.data?.conversation?.lifecycleStatus).toBe("active");
          const createdGenConvId1 = bodyCreateGen1.data?.conversation?.id;
          expect(createdGenConvId1).toBeDefined();
          if (!createdGenConvId1) throw new Error("Expected general conversation 1 id");

          // Verificación física directa en tabla workspace_private.conversations
          const dbGenConvs1 = await adminReserved`
            SELECT id, subject_id, project_id, scope_kind, last_turn_sequence, lifecycle_status
            FROM workspace_private.conversations
            WHERE id = ${createdGenConvId1}
          `;
          expect(dbGenConvs1.length).toBe(1);
          expect(dbGenConvs1[0]?.subject_id).toBe(physSubA);
          expect(dbGenConvs1[0]?.project_id).toBeNull();
          expect(dbGenConvs1[0]?.scope_kind).toBe("general");
          expect(dbGenConvs1[0]?.last_turn_sequence).toBe(0);
          expect(dbGenConvs1[0]?.lifecycle_status).toBe("active");

          // 2. Creación con scopeKind: "general", projectId: null
          const resCreateGen2 = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations", "POST", {
              scopeKind: "general",
              projectId: null,
            })
          );
          expect(resCreateGen2.status).toBe(201);
          const bodyCreateGen2 = await parseResponseBody(resCreateGen2);
          const createdGenConvId2 = bodyCreateGen2.data?.conversation?.id;
          expect(createdGenConvId2).toBeDefined();
          if (!createdGenConvId2) throw new Error("Expected general conversation 2 id");

          // 3. Recuperación de detalle por ID para conversación general
          const resDetailGen = await bundleA.detailHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdGenConvId1}`, "GET"),
            { params: { conversationId: createdGenConvId1 } }
          );
          expect(resDetailGen.status).toBe(200);
          const bodyDetailGen = await parseResponseBody(resDetailGen);
          expect(bodyDetailGen.data?.conversation?.id).toBe(createdGenConvId1);
          expect(bodyDetailGen.data?.conversation?.scopeKind).toBe("general");
          expect(bodyDetailGen.data?.conversation?.projectId).toBeNull();

          // Aislamiento cross-subject: Sujeto B intenta acceder a conversación general de Sujeto A -> 404
          const resAlienGenDetail = await bundleB.detailHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdGenConvId1}`, "GET"),
            { params: { conversationId: createdGenConvId1 } }
          );
          expect(resAlienGenDetail.status).toBe(404);
          const bodyAlienGenDetail = await parseResponseBody(resAlienGenDetail);
          expect(bodyAlienGenDetail.error?.code).toBe("conversation_not_found");

          // 4. Listado owner-scoped de conversaciones generales (scopeKind=general)
          const resListGen = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations?scopeKind=general", "GET")
          );
          expect(resListGen.status).toBe(200);
          const listGenParsed = await parseConversationsListResponse(resListGen);
          expect(listGenParsed.ok).toBe(true);
          const genItems = listGenParsed.data?.items ?? [];
          const genIds = genItems.map((it) => it.id);
          expect(genIds).toContain(createdGenConvId1);
          expect(genIds).toContain(createdGenConvId2);
          for (const item of genItems) {
            expect(item.scopeKind).toBe("general");
            expect(item.projectId).toBeNull();
          }

          // Aislamiento cross-scope: La lista general NO debe incluir conversaciones de proyecto
          expect(genIds).not.toContain(createdConvIdA1);
          expect(genIds).not.toContain(createdConvIdA2);

          // Aislamiento cross-scope inverso: La lista de proyecto NO debe incluir conversaciones generales
          const resListProjCheck = await bundleA.collectionHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations?projectId=${physProjA1}`, "GET")
          );
          expect(resListProjCheck.status).toBe(200);
          const listProjParsed = await parseConversationsListResponse(resListProjCheck);
          const projCheckItems = listProjParsed.data?.items ?? [];
          const projCheckIds = projCheckItems.map((it) => it.id);
          expect(projCheckIds).toContain(createdConvIdA1);
          expect(projCheckIds).not.toContain(createdGenConvId1);
          expect(projCheckIds).not.toContain(createdGenConvId2);

          // Aislamiento cross-subject en listado general: Sujeto B no ve las conversaciones generales de Sujeto A
          const resListGenB = await bundleB.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations?scopeKind=general", "GET")
          );
          expect(resListGenB.status).toBe(200);
          const listGenBParsed = await parseConversationsListResponse(resListGenB);
          const genBItems = listGenBParsed.data?.items ?? [];
          const genBIds = genBItems.map((it) => it.id);
          expect(genBIds).not.toContain(createdGenConvId1);
          expect(genBIds).not.toContain(createdGenConvId2);

          // 5. Paginación keyset en conversaciones generales
          const resPageGen1 = await bundleA.collectionHandler(
            makeJsonRequest("https://www.buholex.com/api/workspace/conversations?scopeKind=general&limit=1", "GET")
          );
          expect(resPageGen1.status).toBe(200);
          const pageGen1Parsed = await parseConversationsListResponse(resPageGen1);
          expect(pageGen1Parsed.data?.items?.length).toBe(1);
          expect(pageGen1Parsed.data?.hasMore).toBe(true);
          const cursorGen1 = pageGen1Parsed.data?.nextCursor;
          expect(typeof cursorGen1).toBe("string");

          const resPageGen2 = await bundleA.collectionHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations?scopeKind=general&limit=1&cursor=${cursorGen1}`, "GET")
          );
          expect(resPageGen2.status).toBe(200);
          const pageGen2Parsed = await parseConversationsListResponse(resPageGen2);
          expect(pageGen2Parsed.data?.items?.length).toBe(1);
          const pageGen1Id = pageGen1Parsed.data?.items?.[0]?.id;
          const pageGen2Id = pageGen2Parsed.data?.items?.[0]?.id;
          expect(pageGen1Id).not.toBe(pageGen2Id);

          // 6. Mensajes y cifrado AES-256-GCM en conversación general
          const genUserText = "¿Qué es una casación?";
          const encryptedGenUser = encryptWorkspaceMessagePayload({
            plaintext: genUserText,
            key: testKey,
            keyVersion: testKeyVersion,
            aad: {
              subjectId: physSubA,
              conversationId: createdGenConvId1,
              turnSequence: 1,
              messageRole: "user",
            },
          });

          await adminReserved`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role,
              lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag
            ) VALUES (
              gen_random_uuid(), ${physSubA}, ${createdGenConvId1}, 1, 'user',
              'active', ${testKeyVersion}, 'aes-256-gcm',
              ${encryptedGenUser.nonce}, ${encryptedGenUser.ciphertext}, ${encryptedGenUser.authTag}
            )
          `;

          await adminReserved`
            UPDATE workspace_private.conversations
            SET last_turn_sequence = 1
            WHERE id = ${createdGenConvId1}
          `;

          const resGenMessages = await bundleA.messagesHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdGenConvId1}/messages`, "GET"),
            { params: { conversationId: createdGenConvId1 } }
          );
          expect(resGenMessages.status).toBe(200);
          const genMessagesParsed = await parseMessagesListResponse(resGenMessages);
          expect(genMessagesParsed.ok).toBe(true);
          const genMessageItems = genMessagesParsed.data?.items ?? [];
          expect(genMessageItems.length).toBe(1);
          expect(genMessageItems[0]?.content).toBe(genUserText);
          expect(genMessageItems[0]?.turnSequence).toBe(1);

          // Aislamiento cross-subject en mensajes de conversación general
          const resAlienGenMessages = await bundleB.messagesHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdGenConvId1}/messages`, "GET"),
            { params: { conversationId: createdGenConvId1 } }
          );
          expect(resAlienGenMessages.status).toBe(404);
          const bodyAlienGenMessages = await parseResponseBody(resAlienGenMessages);
          expect(bodyAlienGenMessages.error?.code).toBe("conversation_not_found");

          // -----------------------------------------------------------------
          // 7. Ejecución física completa TX1 -> TX2 -> TX3 en conversación GENERAL
          // Exclusivamente con SimulatedWorkspaceConversationProvider (sin OpenAI ni NVIDIA)
          // -----------------------------------------------------------------
          const entitlementNow = new Date();
          const pStart = new Date(entitlementNow.getTime() - 86400000).toISOString();
          const pEnd = new Date(entitlementNow.getTime() + 86400000 * 29).toISOString();
          await adminReserved`
            INSERT INTO hermes_control.subject_entitlements (
              subject_id, plan_tier, status, monthly_quota, period_start, period_end
            ) VALUES (
              ${physSubA}, 'pro', 'active', 50, ${pStart}, ${pEnd}
            )
          `;

          const orchestratorTurnResult =
            await conversationRuntime.orchestrator.processConversationMessage(
              physSubA,
              {
                conversationId: createdGenConvId1,
                messageText: "¿Cuál es el plazo de prescripción civil ordinario?",
                idempotencyKey: "idem_general_phys_orchestrator_1",
              }
            );

          expect(orchestratorTurnResult.kind).toBe("completed_success");
          if (orchestratorTurnResult.kind !== "completed_success") {
            throw new Error(`Expected completed_success, got: ${orchestratorTurnResult.kind}`);
          }
          expect(orchestratorTurnResult.isReplay).toBe(false);
          expect(orchestratorTurnResult.userTurnSequence).toBe(2);
          expect(orchestratorTurnResult.assistantTurnSequence).toBe(3);
          expect(orchestratorTurnResult.quotaStatus).toBe("committed");
          expect(orchestratorTurnResult.response.technicalMetadata?.simulated).toBe(true);

          // Verificación de persistencia física e invariantes tras TX1 -> TX2 -> TX3
          const dbGenConvAfterTurn = await adminReserved`
            SELECT id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status
            FROM workspace_private.conversations
            WHERE id = ${createdGenConvId1}
          `;
          expect(dbGenConvAfterTurn.length).toBe(1);
          expect(dbGenConvAfterTurn[0]?.scope_kind).toBe("general");
          expect(dbGenConvAfterTurn[0]?.project_id).toBeNull();
          expect(dbGenConvAfterTurn[0]?.last_turn_sequence).toBe(3);
          expect(dbGenConvAfterTurn[0]?.lifecycle_status).toBe("active");

          // Verificación de operaciones de análisis registradas en hermes_control
          const dbOps = await adminReserved`
            SELECT count(*) FROM hermes_control.analysis_operations
            WHERE id = ${orchestratorTurnResult.operationId}
          `;
          expect(Number(dbOps[0]?.count)).toBe(1);

          // Verificación de recuperación y descifrado HTTP post TX1/TX2/TX3
          const resGenMessagesPostTx = await bundleA.messagesHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdGenConvId1}/messages`, "GET"),
            { params: { conversationId: createdGenConvId1 } }
          );
          expect(resGenMessagesPostTx.status).toBe(200);
          const genMessagesPostTxParsed = await parseMessagesListResponse(resGenMessagesPostTx);
          expect(genMessagesPostTxParsed.ok).toBe(true);
          const postTxItems = genMessagesPostTxParsed.data?.items ?? [];
          expect(postTxItems.length).toBe(3);
          expect(postTxItems[0]?.turnSequence).toBe(1);
          expect(postTxItems[0]?.messageRole).toBe("user");
          expect(postTxItems[0]?.content).toBe(genUserText);
          expect(postTxItems[1]?.turnSequence).toBe(2);
          expect(postTxItems[1]?.messageRole).toBe("user");
          expect(postTxItems[1]?.content).toBe("¿Cuál es el plazo de prescripción civil ordinario?");
          expect(postTxItems[2]?.turnSequence).toBe(3);
          expect(postTxItems[2]?.messageRole).toBe("assistant");

          // EVII-04-PRIVACY-03-PHASE-A1: Verificación física de guardia de proyecto padre (archived y deleted)
          await adminReserved`
            UPDATE workspace_private.projects
            SET lifecycle_status = 'archived'
            WHERE id = ${physProjA1}
          `;

          const resConvUnderArchivedProj = await bundleA.detailHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdConvIdA1}`, "GET"),
            { params: { conversationId: createdConvIdA1 } }
          );
          expect(resConvUnderArchivedProj.status).toBe(404);
          expect((await parseResponseBody(resConvUnderArchivedProj)).error?.code).toBe(
            "conversation_not_found"
          );

          const resMsgsUnderArchivedProj = await bundleA.messagesHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdConvIdA1}/messages`, "GET"),
            { params: { conversationId: createdConvIdA1 } }
          );
          expect(resMsgsUnderArchivedProj.status).toBe(404);
          expect((await parseResponseBody(resMsgsUnderArchivedProj)).error?.code).toBe(
            "conversation_not_found"
          );

          await adminReserved`
            UPDATE workspace_private.projects
            SET lifecycle_status = 'deleted'
            WHERE id = ${physProjA1}
          `;

          const resConvUnderDeletedProj = await bundleA.detailHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdConvIdA1}`, "GET"),
            { params: { conversationId: createdConvIdA1 } }
          );
          expect(resConvUnderDeletedProj.status).toBe(404);
          expect((await parseResponseBody(resConvUnderDeletedProj)).error?.code).toBe(
            "conversation_not_found"
          );

          const resMsgsUnderDeletedProj = await bundleA.messagesHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdConvIdA1}/messages`, "GET"),
            { params: { conversationId: createdConvIdA1 } }
          );
          expect(resMsgsUnderDeletedProj.status).toBe(404);
          expect((await parseResponseBody(resMsgsUnderDeletedProj)).error?.code).toBe(
            "conversation_not_found"
          );

          // Conversación general continúa accesible independientemente del estado de proyectos
          const resGenStillAccessible = await bundleA.detailHandler(
            makeJsonRequest(`https://www.buholex.com/api/workspace/conversations/${createdGenConvId1}`, "GET"),
            { params: { conversationId: createdGenConvId1 } }
          );
          expect(resGenStillAccessible.status).toBe(200);
        } finally {
          try {
            await adminReserved.unsafe(`
              DROP SCHEMA IF EXISTS workspace_private CASCADE;
              DROP SCHEMA IF EXISTS hermes_control CASCADE;
              DROP SCHEMA IF EXISTS "authorization" CASCADE;
            `);
            const rolesToDrop = [
              "workspace_coordinator_login",
              "workspace_coordinator_runtime",
              "workspace_private_login",
              "workspace_private_runtime",
              "hermes_control_login",
              "hermes_control_runtime",
              "operator_authorization_runtime",
              "complaints_authorization_login",
              "complaints_authorization_runtime",
            ];
            for (const r of rolesToDrop) {
              try {
                await adminReserved.unsafe(`DROP OWNED BY "${r}"`);
                await adminReserved.unsafe(`DROP ROLE IF EXISTS "${r}"`);
              } catch {
                // Best effort
              }
            }
          } catch {
            // Best effort
          }

          for (const lockKey of WORKSPACE_CANONICAL_LOCK_KEYS) {
            try {
              await adminReserved`
                SELECT pg_advisory_unlock(
                  hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
                  hashtext(${lockKey})
                )
              `;
            } catch {
              // Best effort unlock
            }
          }

          await runnerSql.end({ timeout: 1 });
          await adminReserved.end({ timeout: 1 });
        }
      }
    );

    it.skipIf(!isTestDbConfigured)(
      "ejecuta pruebas físicas C-01 a C-12 y concurrencia de ciclo de vida de conversaciones sobre PostgreSQL 17",
      async () => {
        await withAppliedWorkspaceConversationMigrations(
          async (adminReserved, runnerSql) => {
            const physSubA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
            const physSubB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
            await adminReserved`
              INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
              VALUES
                (${physSubA}, 'auth0', 'auth0|user_phys_a'),
                (${physSubB}, 'auth0', 'auth0|user_phys_b')
            `;

            const runnerDb = drizzle(runnerSql, { schema });
            const testKey = Buffer.alloc(32, 7);
            const testKeyVersion = "key_v1";

            const convService = new PostgresWorkspaceConversationManagementService({
              db: runnerDb,
              config: {
                encryptionKey: testKey,
                encryptionKeyVersion: testKeyVersion,
              },
            });
            const projectService = new PostgresWorkspaceProjectManagementService({
              db: runnerDb,
            });

            interface ConversationRow {
              readonly id: string;
              readonly subject_id: string;
              readonly scope_kind: string;
              readonly project_id: string | null;
              readonly lifecycle_status: string;
              readonly archived_at: Date | null;
              readonly deletion_requested_at: Date | null;
              readonly deleted_at: Date | null;
              readonly updated_at: Date;
            }

            interface MessageRow {
              readonly id: string;
              readonly conversation_id: string;
              readonly lifecycle_status: string;
              readonly updated_at: Date;
            }

            // C-01: active -> archived en conversación general
            const c01Create = await convService.createConversation(physSubA, {
              scopeKind: "general",
              projectId: null,
            });
            expect(c01Create.kind).toBe("success");
            if (c01Create.kind !== "success") throw new Error("Expected C-01 create to succeed");
            const c01Id = c01Create.conversation.id;

            const c01ArchiveRes = await convService.archiveConversation(physSubA, c01Id);
            expect(c01ArchiveRes.kind).toBe("success");
            if (c01ArchiveRes.kind !== "success") throw new Error("Expected C-01 archive to succeed");
            expect(c01ArchiveRes.conversation.lifecycleStatus).toBe("archived");

            const [c01Row] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, subject_id, scope_kind, project_id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${c01Id}
            `;
            expect(c01Row?.lifecycle_status).toBe("archived");
            expect(c01Row?.archived_at).not.toBeNull();
            expect(c01Row?.deletion_requested_at).toBeNull();
            expect(c01Row?.deleted_at).toBeNull();

            // C-02: active -> deletion_requested en conversación general
            const c02Create = await convService.createConversation(physSubA, {
              scopeKind: "general",
              projectId: null,
            });
            expect(c02Create.kind).toBe("success");
            if (c02Create.kind !== "success") throw new Error("Expected C-02 create to succeed");
            const c02Id = c02Create.conversation.id;

            const c02DelRes = await convService.requestConversationDeletion(physSubA, c02Id);
            expect(c02DelRes.kind).toBe("success");
            if (c02DelRes.kind !== "success") throw new Error("Expected C-02 request deletion to succeed");
            expect(c02DelRes.conversation.lifecycleStatus).toBe("deletion_requested");

            const [c02Row] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, subject_id, scope_kind, project_id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${c02Id}
            `;
            expect(c02Row?.lifecycle_status).toBe("deletion_requested");
            expect(c02Row?.deletion_requested_at).not.toBeNull();
            expect(c02Row?.archived_at).toBeNull();
            expect(c02Row?.deleted_at).toBeNull();

            // C-03: archived -> deletion_requested
            const c03Create = await convService.createConversation(physSubA, {
              scopeKind: "general",
              projectId: null,
            });
            expect(c03Create.kind).toBe("success");
            if (c03Create.kind !== "success") throw new Error("Expected C-03 create to succeed");
            const c03Id = c03Create.conversation.id;

            await convService.archiveConversation(physSubA, c03Id);
            const [c03RowArchived] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, subject_id, scope_kind, project_id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${c03Id}
            `;
            const originalConvArchivedAt = c03RowArchived?.archived_at?.toISOString();

            const c03DelRes = await convService.requestConversationDeletion(physSubA, c03Id);
            expect(c03DelRes.kind).toBe("success");
            if (c03DelRes.kind !== "success") throw new Error("Expected C-03 request deletion to succeed");
            expect(c03DelRes.conversation.lifecycleStatus).toBe("deletion_requested");

            const [c03RowAfter] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, subject_id, scope_kind, project_id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${c03Id}
            `;
            expect(c03RowAfter?.lifecycle_status).toBe("deletion_requested");
            expect(c03RowAfter?.archived_at?.toISOString()).toBe(originalConvArchivedAt);
            expect(c03RowAfter?.deletion_requested_at).not.toBeNull();

            // C-04: archive y request_deletion repetidos sin modificar timestamps
            const [c04RowBefore] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, subject_id, scope_kind, project_id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${c01Id}
            `;
            const c04ArchivedAtBefore = c04RowBefore?.archived_at?.toISOString();
            const c04UpdatedAtBefore = c04RowBefore?.updated_at?.toISOString();

            const c04IdempotentRes = await convService.archiveConversation(physSubA, c01Id);
            expect(c04IdempotentRes.kind).toBe("success");

            const [c04RowAfter] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, subject_id, scope_kind, project_id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${c01Id}
            `;
            expect(c04RowAfter?.archived_at?.toISOString()).toBe(c04ArchivedAtBefore);
            expect(c04RowAfter?.updated_at?.toISOString()).toBe(c04UpdatedAtBefore);

            // C-05: transiciones prohibidas
            const c05InvalidRes = await convService.archiveConversation(physSubA, c02Id);
            expect(c05InvalidRes.kind).toBe("invalid_lifecycle_transition");

            // deleted conversation
            const c05DeletedCreate = await convService.createConversation(physSubA, {
              scopeKind: "general",
              projectId: null,
            });
            if (c05DeletedCreate.kind !== "success") throw new Error("Failed create");
            const c05DeletedId = c05DeletedCreate.conversation.id;

            await adminReserved`
              UPDATE workspace_private.conversations
              SET lifecycle_status = 'deleted', deleted_at = now()
              WHERE id = ${c05DeletedId}
            `;

            const c05DeletedArchive = await convService.archiveConversation(physSubA, c05DeletedId);
            expect(c05DeletedArchive.kind).toBe("conversation_not_found");

            const c05DeletedDel = await convService.requestConversationDeletion(physSubA, c05DeletedId);
            expect(c05DeletedDel.kind).toBe("conversation_not_found");

            // C-06: acceso de sujeto ajeno
            const c06AlienArchive = await convService.archiveConversation(physSubB, c01Id);
            expect(c06AlienArchive.kind).toBe("conversation_not_found");

            const c06AlienDel = await convService.requestConversationDeletion(physSubB, c01Id);
            expect(c06AlienDel.kind).toBe("conversation_not_found");

            // C-07: conversación vinculada a proyecto activo
            const pActiveCreate = await projectService.createProject(physSubA, {
              name: "Active Parent Project",
            });
            if (pActiveCreate.kind !== "success") throw new Error("Failed project create");
            const pActiveId = pActiveCreate.project.id;

            const c07Create = await convService.createConversation(physSubA, {
              scopeKind: "project",
              projectId: pActiveId,
            });
            if (c07Create.kind !== "success") throw new Error("Failed child conv create");
            const c07Id = c07Create.conversation.id;

            const c07ArchiveRes = await convService.archiveConversation(physSubA, c07Id);
            expect(c07ArchiveRes.kind).toBe("success");
            if (c07ArchiveRes.kind !== "success") throw new Error("Expected C-07 archive to succeed");
            expect(c07ArchiveRes.conversation.lifecycleStatus).toBe("archived");

            // C-08: conversación vinculada a proyecto archived
            const pArchivedCreate = await projectService.createProject(physSubA, {
              name: "Project to be Archived",
            });
            if (pArchivedCreate.kind !== "success") throw new Error("Failed project create");
            const pArchivedId = pArchivedCreate.project.id;

            const c08Create = await convService.createConversation(physSubA, {
              scopeKind: "project",
              projectId: pArchivedId,
            });
            if (c08Create.kind !== "success") throw new Error("Failed child conv create");
            const c08Id = c08Create.conversation.id;

            // Archive parent project
            await projectService.archiveProject(physSubA, pArchivedId);

            const c08ArchiveAttempt = await convService.archiveConversation(physSubA, c08Id);
            expect(c08ArchiveAttempt.kind).toBe("conversation_not_found");

            const c08DelAttempt = await convService.requestConversationDeletion(physSubA, c08Id);
            expect(c08DelAttempt.kind).toBe("conversation_not_found");

            // C-09: conversación vinculada a proyecto deletion_requested
            const pDelReqCreate = await projectService.createProject(physSubA, {
              name: "Project to be Deletion Requested",
            });
            if (pDelReqCreate.kind !== "success") throw new Error("Failed project create");
            const pDelReqId = pDelReqCreate.project.id;

            const c09Create = await convService.createConversation(physSubA, {
              scopeKind: "project",
              projectId: pDelReqId,
            });
            if (c09Create.kind !== "success") throw new Error("Failed child conv create");
            const c09Id = c09Create.conversation.id;

            await projectService.requestProjectDeletion(physSubA, pDelReqId);

            const c09ArchiveAttempt = await convService.archiveConversation(physSubA, c09Id);
            expect(c09ArchiveAttempt.kind).toBe("conversation_not_found");

            // C-10: proyecto padre inactivo bloquea mutación sin alterar fila
            const [c08RowAfter] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, subject_id, scope_kind, project_id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${c08Id}
            `;
            expect(c08RowAfter?.lifecycle_status).toBe("active");
            expect(c08RowAfter?.archived_at).toBeNull();

            // C-11: conservación de estados individuales de conversaciones hijas cuando se modifica el proyecto
            const p11Create = await projectService.createProject(physSubA, {
              name: "P11 Project",
            });
            if (p11Create.kind !== "success") throw new Error("Failed create");
            const p11Id = p11Create.project.id;

            const c11ActiveCreate = await convService.createConversation(physSubA, {
              scopeKind: "project",
              projectId: p11Id,
            });
            if (c11ActiveCreate.kind !== "success") throw new Error("Failed create");
            const c11ActiveId = c11ActiveCreate.conversation.id;

            const c11ArchivedCreate = await convService.createConversation(physSubA, {
              scopeKind: "project",
              projectId: p11Id,
            });
            if (c11ArchivedCreate.kind !== "success") throw new Error("Failed create");
            const c11ArchivedId = c11ArchivedCreate.conversation.id;
            await convService.archiveConversation(physSubA, c11ArchivedId);

            const [c11ActRowBefore] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, subject_id, scope_kind, project_id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${c11ActiveId}
            `;
            const [c11ArcRowBefore] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, subject_id, scope_kind, project_id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${c11ArchivedId}
            `;

            // Mutate parent project
            await projectService.archiveProject(physSubA, p11Id);

            const [c11ActRowAfter] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, subject_id, scope_kind, project_id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${c11ActiveId}
            `;
            const [c11ArcRowAfter] = await adminReserved<readonly ConversationRow[]>`
              SELECT id, subject_id, scope_kind, project_id, lifecycle_status, archived_at, deletion_requested_at, deleted_at, updated_at
              FROM workspace_private.conversations WHERE id = ${c11ArchivedId}
            `;

            expect(c11ActRowAfter?.lifecycle_status).toBe("active");
            expect(c11ActRowAfter?.updated_at?.toISOString()).toBe(c11ActRowBefore?.updated_at?.toISOString());
            expect(c11ArcRowAfter?.lifecycle_status).toBe("archived");
            expect(c11ArcRowAfter?.updated_at?.toISOString()).toBe(c11ArcRowBefore?.updated_at?.toISOString());

            // C-12: ausencia de modificaciones en mensajes y recursos ajenos
            const c12Create = await convService.createConversation(physSubA, {
              scopeKind: "general",
              projectId: null,
            });
            if (c12Create.kind !== "success") throw new Error("Failed create");
            const c12Id = c12Create.conversation.id;

            const encryptedPayload = encryptWorkspaceMessagePayload({
              plaintext: "Mensaje confidencial de prueba",
              key: testKey,
              keyVersion: testKeyVersion,
              aad: {
                subjectId: physSubA,
                conversationId: c12Id,
                turnSequence: 1,
                messageRole: "user",
              },
            });

            const msgId = "44444444-4444-4444-8444-444444444444";
            await adminReserved`
              INSERT INTO workspace_private.messages (
                id, subject_id, conversation_id, turn_sequence, message_role,
                lifecycle_status, key_version, algorithm, nonce, ciphertext, auth_tag,
                created_at, updated_at
              ) VALUES (
                ${msgId}, ${physSubA}, ${c12Id}, 1, 'user',
                'active', ${testKeyVersion}, 'aes-256-gcm',
                ${encryptedPayload.nonce}, ${encryptedPayload.ciphertext}, ${encryptedPayload.authTag},
                now(), now()
              )
            `;

            const [msgBefore] = await adminReserved<readonly MessageRow[]>`
              SELECT id, conversation_id, lifecycle_status, updated_at
              FROM workspace_private.messages WHERE id = ${msgId}
            `;

            await convService.archiveConversation(physSubA, c12Id);
            await convService.requestConversationDeletion(physSubA, c12Id);

            const [msgAfter] = await adminReserved<readonly MessageRow[]>`
              SELECT id, conversation_id, lifecycle_status, updated_at
              FROM workspace_private.messages WHERE id = ${msgId}
            `;

            expect(msgAfter?.lifecycle_status).toBe("active");
            expect(msgAfter?.updated_at?.toISOString()).toBe(msgBefore?.updated_at?.toISOString());

            // CONCURRENCIA REAL:
            // Scenario 1: Dos solicitudes de archive concurrentes sobre la misma conversación
            const cConc1 = await convService.createConversation(physSubA, {
              scopeKind: "general",
              projectId: null,
            });
            if (cConc1.kind !== "success") throw new Error("Failed create");
            const cConc1Id = cConc1.conversation.id;

            const scope1 = new ConcurrencyTestScope();
            await scope1.runWithCleanup(async () => {
              const [conc1Res1, conc1Res2] = await Promise.all([
                scope1.trackTask(convService.archiveConversation(physSubA, cConc1Id)),
                scope1.trackTask(convService.archiveConversation(physSubA, cConc1Id)),
              ]);
              expect(conc1Res1.kind).toBe("success");
              expect(conc1Res2.kind).toBe("success");
            });

            // Scenario 2: Archive concurrente con request_deletion sobre la misma conversación
            const cConc2 = await convService.createConversation(physSubA, {
              scopeKind: "general",
              projectId: null,
            });
            if (cConc2.kind !== "success") throw new Error("Failed create");
            const cConc2Id = cConc2.conversation.id;

            const scope2 = new ConcurrencyTestScope();
            await scope2.runWithCleanup(async () => {
              const [conc2Archive, conc2Del] = await Promise.all([
                scope2.trackTask(convService.archiveConversation(physSubA, cConc2Id)),
                scope2.trackTask(convService.requestConversationDeletion(physSubA, cConc2Id)),
              ]);
              expect(conc2Del.kind).toBe("success");
              if (conc2Archive.kind !== "success") {
                expect(conc2Archive.kind).toBe("invalid_lifecycle_transition");
              }
            });

            // Scenario 3: Mutación de conversación mientras otra transacción mantiene bloqueado su proyecto padre
            const pConc3 = await projectService.createProject(physSubA, {
              name: "P Conc 3",
            });
            if (pConc3.kind !== "success") throw new Error("Failed create");
            const pConc3Id = pConc3.project.id;

            const cConc3 = await convService.createConversation(physSubA, {
              scopeKind: "project",
              projectId: pConc3Id,
            });
            if (cConc3.kind !== "success") throw new Error("Failed create");
            const cConc3Id = cConc3.conversation.id;

            const scope3 = new ConcurrencyTestScope();
            await scope3.runWithCleanup(async () => {
              const lockAcquiredSig = scope3.createSignal();
              const releaseLockSig = scope3.createSignal();

              const holderPromise = scope3.trackTask(
                runnerSql.begin(async (tx) => {
                  try {
                    await tx`SET LOCAL ROLE workspace_private_runtime`;
                    await tx`SELECT id FROM workspace_private.projects WHERE id = ${pConc3Id} FOR UPDATE`;
                    lockAcquiredSig.resolve();
                  } catch (err) {
                    lockAcquiredSig.reject(err);
                    throw err;
                  }
                  await releaseLockSig.wait;
                })
              );
              holderPromise.catch((err) => {
                lockAcquiredSig.reject(err);
              });

              await lockAcquiredSig.wait;

              let convMutateStarted = false;
              let convMutateFinished = false;

              const convArchivePromise = scope3.trackTask(
                (async () => {
                  convMutateStarted = true;
                  const res = await convService.archiveConversation(physSubA, cConc3Id);
                  convMutateFinished = true;
                  return res;
                })()
              );

              // Allow event loop ticks to confirm the conversation mutation is waiting
              await new Promise((resolve) => setTimeout(resolve, 50));
              expect(convMutateStarted).toBe(true);
              expect(convMutateFinished).toBe(false);

              // Release project lock
              releaseLockSig.resolve();
              await holderPromise;

              const conc3Res = await convArchivePromise;
              expect(convMutateFinished).toBe(true);
              expect(conc3Res.kind).toBe("success");
            });

            // Scenario 4: Mutación de proyecto mientras otra transacción mantiene bloqueada una conversación hija
            const pConc4 = await projectService.createProject(physSubA, {
              name: "P Conc 4",
            });
            if (pConc4.kind !== "success") throw new Error("Failed create");
            const pConc4Id = pConc4.project.id;

            const cConc4 = await convService.createConversation(physSubA, {
              scopeKind: "project",
              projectId: pConc4Id,
            });
            if (cConc4.kind !== "success") throw new Error("Failed create");
            const cConc4Id = cConc4.conversation.id;

            const scope4 = new ConcurrencyTestScope();
            await scope4.runWithCleanup(async () => {
              const convLockAcquiredSig = scope4.createSignal();
              const releaseConvLockSig = scope4.createSignal();

              const convHolderPromise = scope4.trackTask(
                runnerSql.begin(async (tx) => {
                  try {
                    await tx`SET LOCAL ROLE workspace_private_runtime`;
                    await tx`SELECT id FROM workspace_private.conversations WHERE id = ${cConc4Id} FOR UPDATE`;
                    convLockAcquiredSig.resolve();
                  } catch (err) {
                    convLockAcquiredSig.reject(err);
                    throw err;
                  }
                  await releaseConvLockSig.wait;
                })
              );
              convHolderPromise.catch((err) => {
                convLockAcquiredSig.reject(err);
              });

              await convLockAcquiredSig.wait;

              // Project mutation does NOT lock conversation, so it succeeds immediately without waiting
              const pConc4Res = await projectService.archiveProject(physSubA, pConc4Id);
              expect(pConc4Res.kind).toBe("success");

              releaseConvLockSig.resolve();
              await convHolderPromise;
            });

            // Scenario 5: Simulación TX1 (lock conversation, read project) concurrente con mutación de proyecto
            const pConc5 = await projectService.createProject(physSubA, {
              name: "P Conc 5",
            });
            if (pConc5.kind !== "success") throw new Error("Failed create");
            const pConc5Id = pConc5.project.id;

            const cConc5 = await convService.createConversation(physSubA, {
              scopeKind: "project",
              projectId: pConc5Id,
            });
            if (cConc5.kind !== "success") throw new Error("Failed create");
            const cConc5Id = cConc5.conversation.id;

            const scope5 = new ConcurrencyTestScope();
            await scope5.runWithCleanup(async () => {
              const tx1LockAcquired = scope5.createSignal();
              const tx1Release = scope5.createSignal();

              const tx1SimulationPromise = scope5.trackTask(
                runnerSql.begin(async (tx) => {
                  try {
                    await tx`SET LOCAL ROLE workspace_private_runtime`;
                    // TX1 locks conversation FOR UPDATE, reads project
                    await tx`SELECT id FROM workspace_private.conversations WHERE id = ${cConc5Id} FOR UPDATE`;
                    await tx`SELECT lifecycle_status FROM workspace_private.projects WHERE id = ${pConc5Id}`;
                    tx1LockAcquired.resolve();
                  } catch (err) {
                    tx1LockAcquired.reject(err);
                    throw err;
                  }
                  await tx1Release.wait;
                })
              );
              tx1SimulationPromise.catch((err) => {
                tx1LockAcquired.reject(err);
              });

              await tx1LockAcquired.wait;

              // Concurrent project mutation acquires project FOR UPDATE
              const pConc5Res = await projectService.archiveProject(physSubA, pConc5Id);
              expect(pConc5Res.kind).toBe("success");

              tx1Release.resolve();
              await tx1SimulationPromise;
            });
          },
          {
            migrationFiles: [
              "0010_optimal_doctor_strange.sql",
              "0041_hermes_control_schema.sql",
              "0042_hermes_control_lease_lock_privilege.sql",
              "0043_supabase_auth_provider_support.sql",
              "0044_operator_authorization_runtime.sql",
              "0045_workspace_private_foundation.sql",
              "0046_workspace_private_messages.sql",
              "0047_workspace_messages_operation_binding.sql",
              "0048_workspace_cross_schema_coordinator.sql",
              "0049_workspace_conversational_operations.sql",
              "0050_provider_daily_usage_workspace_conversation.sql",
              "0051_analysis_operations_dispatch_consumption.sql",
              "0052_workspace_coordinator_lease_finalization.sql",
              "0053_workspace_project_metadata.sql",
              "0054_workspace_lifecycle_states.sql",
              "0055_analysis_operations_resolution_mode.sql",
            ],
          }
        );
      }
    );
  });
});
