import { z } from "zod";
import type { WorkspaceAssistantResponseContent } from "@/lib/workspace/workspace-conversation-orchestrator-types";

export const createWorkspaceConversationSchema = z.object({
  projectId: z.string().uuid("El identificador de proyecto debe ser un UUID válido."),
});

export type CreateWorkspaceConversationInput = z.infer<
  typeof createWorkspaceConversationSchema
>;

export const listWorkspaceConversationsQuerySchema = z.object({
  projectId: z.string().uuid("El identificador de proyecto debe ser un UUID válido."),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().trim().min(1).optional(),
});

export type ListWorkspaceConversationsQuery = z.infer<
  typeof listWorkspaceConversationsQuerySchema
>;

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

export interface WorkspaceConversationSummary {
  readonly id: string;
  readonly projectId: string;
  readonly scopeKind: "project";
  readonly lastTurnSequence: number;
  readonly lifecycleStatus: "active" | "archived" | "deleted";
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkspaceConversationDetail {
  readonly id: string;
  readonly projectId: string | null;
  readonly scopeKind: "project" | "general";
  readonly lastTurnSequence: number;
  readonly lifecycleStatus: "active" | "archived" | "deleted";
  readonly createdAt: string;
  readonly updatedAt: string;
}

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
