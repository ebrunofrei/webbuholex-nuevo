import { z } from "zod";
import type { WorkspaceAssistantResponseContent } from "@/lib/workspace/workspace-conversation-orchestrator-types";
import type {
  WorkspaceConversationScopeContract,
  WorkspaceLifecycleStatus,
} from "@/database/schema/workspace-private";

export const createWorkspaceConversationSchema = z
  .union([
    z
      .object({
        scopeKind: z.literal("general"),
        projectId: z.null().optional(),
      })
      .strict(),
    z
      .object({
        scopeKind: z.literal("project").optional(),
        projectId: z.string().uuid("El identificador de proyecto debe ser un UUID válido."),
      })
      .strict(),
  ])
  .transform((val): WorkspaceConversationScopeContract => {
    if (val.scopeKind === "general") {
      return {
        scopeKind: "general",
        projectId: null,
      };
    }
    return {
      scopeKind: "project",
      projectId: val.projectId,
    };
  });

export type CreateWorkspaceConversationInput = z.input<
  typeof createWorkspaceConversationSchema
>;

export type CreateWorkspaceConversationResolved = z.output<
  typeof createWorkspaceConversationSchema
>;

export type ListWorkspaceConversationsQuery =
  | {
      readonly scopeKind: "general";
      readonly projectId: null;
      readonly limit: number;
      readonly cursor?: string | undefined;
    }
  | {
      readonly scopeKind: "project";
      readonly projectId: string;
      readonly limit: number;
      readonly cursor?: string | undefined;
    };

export const listWorkspaceConversationsQuerySchema = z
  .union([
    z.object({
      scopeKind: z.literal("general"),
      projectId: z.undefined().optional(),
      limit: z.coerce.number().int().min(1).max(50).default(20),
      cursor: z.string().trim().min(1).optional(),
    }),
    z.object({
      scopeKind: z.literal("project").optional(),
      projectId: z.string().uuid("El identificador de proyecto debe ser un UUID válido."),
      limit: z.coerce.number().int().min(1).max(50).default(20),
      cursor: z.string().trim().min(1).optional(),
    }),
  ])
  .transform((val): ListWorkspaceConversationsQuery => {
    if (val.scopeKind === "general") {
      return {
        scopeKind: "general",
        projectId: null,
        limit: val.limit,
        cursor: val.cursor,
      };
    }
    return {
      scopeKind: "project",
      projectId: val.projectId,
      limit: val.limit,
      cursor: val.cursor,
    };
  });

export const listWorkspaceMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.coerce.number().int().positive().optional(),
  direction: z.enum(["asc", "desc"]).default("asc"),
});

export type ListWorkspaceMessagesQuery = z.infer<
  typeof listWorkspaceMessagesQuerySchema
>;

/**
 * Strict schema for decoded conversation pagination cursor.
 *
 * NOTE ON IMMUTABILITY & SNAPSHOTS (EVII-01B.3G-FIX-01):
 * - `updatedAt` is a mutable timestamp updated on new message turns or conversation lifecycle changes.
 * - In V1, keyset pagination against mutable `updatedAt` provides deterministic traversal,
 *   preventing turn-ordering loops under standard pagination, but does NOT guarantee an
 *   immutable transaction snapshot across separate HTTP requests if a conversation on a
 *   previously viewed page is subsequently updated.
 * - Full multi-page snapshot isolation across HTTP requests is intentionally deferred beyond V1.
 */
export const workspaceConversationsCursorPayloadSchema = z.object({
  u: z.string().datetime({ message: "La fecha del cursor debe ser un ISO timestamp válido." }),
  id: z.string().uuid({ message: "El identificador del cursor debe ser un UUID válido." }),
});

export type WorkspaceConversationsCursorPayload = z.infer<
  typeof workspaceConversationsCursorPayloadSchema
>;

export const MAX_CONVERSATIONS_CURSOR_STRING_LENGTH = 512 as const;

export function encodeConversationsCursor(
  payload: WorkspaceConversationsCursorPayload
): string {
  const jsonStr = JSON.stringify({ u: payload.u, id: payload.id });
  return Buffer.from(jsonStr, "utf8").toString("base64url");
}

export function decodeConversationsCursor(
  cursor: string
): WorkspaceConversationsCursorPayload | null {
  if (
    typeof cursor !== "string" ||
    cursor.length === 0 ||
    cursor.length > MAX_CONVERSATIONS_CURSOR_STRING_LENGTH
  ) {
    return null;
  }
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    if (raw.length === 0 || raw.length > MAX_CONVERSATIONS_CURSOR_STRING_LENGTH) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    const result = workspaceConversationsCursorPayloadSchema.safeParse(parsed);
    if (!result.success) {
      return null;
    }
    return result.data;
  } catch {
    return null;
  }
}

export type WorkspaceConversationSummary =
  | {
      readonly id: string;
      readonly projectId: null;
      readonly scopeKind: "general";
      readonly lastTurnSequence: number;
      readonly lifecycleStatus: WorkspaceLifecycleStatus;
      readonly createdAt: string;
      readonly updatedAt: string;
    }
  | {
      readonly id: string;
      readonly projectId: string;
      readonly scopeKind: "project";
      readonly lastTurnSequence: number;
      readonly lifecycleStatus: WorkspaceLifecycleStatus;
      readonly createdAt: string;
      readonly updatedAt: string;
    };

export type WorkspaceConversationDetail =
  | {
      readonly id: string;
      readonly projectId: null;
      readonly scopeKind: "general";
      readonly lastTurnSequence: number;
      readonly lifecycleStatus: WorkspaceLifecycleStatus;
      readonly createdAt: string;
      readonly updatedAt: string;
    }
  | {
      readonly id: string;
      readonly projectId: string;
      readonly scopeKind: "project";
      readonly lastTurnSequence: number;
      readonly lifecycleStatus: WorkspaceLifecycleStatus;
      readonly createdAt: string;
      readonly updatedAt: string;
    };

export interface DecryptedWorkspaceUserMessage {
  readonly id: string;
  readonly turnSequence: number;
  readonly messageRole: "user";
  readonly content: string;
  readonly createdAt: string;
}

export interface DecryptedWorkspaceAssistantMessage {
  readonly id: string;
  readonly turnSequence: number;
  readonly messageRole: "assistant";
  readonly content: string;
  readonly response: WorkspaceAssistantResponseContent;
  readonly createdAt: string;
}

export type DecryptedWorkspaceMessage =
  | DecryptedWorkspaceUserMessage
  | DecryptedWorkspaceAssistantMessage;

export const mutateWorkspaceConversationLifecycleSchema = z
  .object({
    action: z.enum(["archive", "request_deletion"]),
  })
  .strict();

export type MutateWorkspaceConversationLifecycleInput = z.infer<
  typeof mutateWorkspaceConversationLifecycleSchema
>;

export type MutateWorkspaceConversationLifecycleResult =
  | { readonly kind: "success"; readonly conversation: WorkspaceConversationDetail }
  | { readonly kind: "conversation_not_found" }
  | {
      readonly kind: "invalid_lifecycle_transition";
      readonly currentStatus: WorkspaceLifecycleStatus;
      readonly targetAction: MutateWorkspaceConversationLifecycleInput["action"];
    };
