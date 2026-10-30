import { and, eq, or, lt, gt, desc, asc, sql } from "drizzle-orm";
import {
  workspaceProjects,
  workspaceConversations,
  workspaceMessages,
} from "@/database/schema/workspace-private";
import {
  withWorkspacePrivateRole,
  type WorkspacePrivateTransaction,
  type WorkspacePrivateRoleDatabaseScope,
} from "@/database/roles";
import {
  decryptWorkspaceMessagePayload,
  WorkspaceEncryptionError,
} from "@/lib/security/workspace-message-encryption";
import {
  parsePersistedAssistantPayload,
  WorkspaceAssistantPayloadParsingError,
} from "./workspace-conversation-orchestrator-types";
import {
  encodeConversationsCursor,
  decodeConversationsCursor,
  type WorkspaceConversationSummary,
  type WorkspaceConversationDetail,
  type DecryptedWorkspaceMessage,
  type DecryptedWorkspaceUserMessage,
  type DecryptedWorkspaceAssistantMessage,
} from "@/lib/schemas/workspace-conversation-management";

export interface WorkspaceConversationManagementServiceConfig {
  readonly encryptionKey: Buffer;
  readonly encryptionKeyVersion: string;
}

export type WorkspacePrivateRoleRunner = <T>(
  callback: (tx: WorkspacePrivateTransaction) => Promise<T>
) => Promise<T>;

export interface PostgresWorkspaceConversationManagementServiceDependencies {
  readonly roleRunner?: WorkspacePrivateRoleRunner | undefined;
  readonly db?: WorkspacePrivateRoleDatabaseScope | undefined;
  readonly config: WorkspaceConversationManagementServiceConfig;
}

export interface WorkspaceConversationManagementService {
  createConversation(
    subjectId: string,
    projectId: string
  ): Promise<
    | { readonly kind: "success"; readonly conversation: WorkspaceConversationSummary }
    | { readonly kind: "project_not_found" }
  >;

  listConversations(
    subjectId: string,
    projectId: string,
    options: { readonly limit: number; readonly cursor?: string | undefined }
  ): Promise<
    | {
        readonly kind: "success";
        readonly items: readonly WorkspaceConversationSummary[];
        readonly nextCursor: string | null;
        readonly hasMore: boolean;
      }
    | { readonly kind: "project_not_found" }
    | { readonly kind: "invalid_cursor" }
  >;

  getConversation(
    subjectId: string,
    conversationId: string
  ): Promise<
    | { readonly kind: "success"; readonly conversation: WorkspaceConversationDetail }
    | { readonly kind: "conversation_not_found" }
  >;

  listMessages(
    subjectId: string,
    conversationId: string,
    options: {
      readonly limit: number;
      readonly cursor?: number | undefined;
      readonly direction: "asc" | "desc";
    }
  ): Promise<
    | {
        readonly kind: "success";
        readonly items: readonly DecryptedWorkspaceMessage[];
        readonly nextCursor: number | null;
        readonly hasMore: boolean;
      }
    | { readonly kind: "conversation_not_found" }
    | { readonly kind: "decryption_failed"; readonly reason: string }
  >;

  getCurrentRoleDiagnostics?(): Promise<{
    readonly currentUser: string;
    readonly currentRole: string;
    readonly sessionUser: string;
  }>;
}

export class PostgresWorkspaceConversationManagementService
  implements WorkspaceConversationManagementService
{
  private readonly roleRunner: WorkspacePrivateRoleRunner;
  private readonly config: WorkspaceConversationManagementServiceConfig;

  constructor(
    deps: PostgresWorkspaceConversationManagementServiceDependencies
  ) {
    this.config = deps.config;
    if (deps.roleRunner) {
      this.roleRunner = deps.roleRunner;
    } else if (deps.db) {
      const db = deps.db;
      this.roleRunner = async <T>(
        callback: (tx: WorkspacePrivateTransaction) => Promise<T>
      ): Promise<T> => {
        return withWorkspacePrivateRole(db, callback);
      };
    } else {
      throw new Error(
        "PostgresWorkspaceConversationManagementService requires either roleRunner or db"
      );
    }
  }

  async createConversation(
    subjectId: string,
    projectId: string
  ): Promise<
    | { readonly kind: "success"; readonly conversation: WorkspaceConversationSummary }
    | { readonly kind: "project_not_found" }
  > {
    return await this.roleRunner(async (tx) => {
      // 1. Authoritative verification: Project must exist and belong to the subject
      const projectRows = await tx
        .select({ id: workspaceProjects.id })
        .from(workspaceProjects)
        .where(
          and(
            eq(workspaceProjects.id, projectId),
            eq(workspaceProjects.subjectId, subjectId),
            eq(workspaceProjects.lifecycleStatus, "active")
          )
        )
        .limit(1);

      if (projectRows.length === 0) {
        return { kind: "project_not_found" };
      }

      // 2. Insert new conversation
      const insertedRows = await tx
        .insert(workspaceConversations)
        .values({
          subjectId,
          projectId,
          scopeKind: "project",
          lastTurnSequence: 0,
          lifecycleStatus: "active",
        })
        .returning({
          id: workspaceConversations.id,
          projectId: workspaceConversations.projectId,
          scopeKind: workspaceConversations.scopeKind,
          lastTurnSequence: workspaceConversations.lastTurnSequence,
          lifecycleStatus: workspaceConversations.lifecycleStatus,
          createdAt: workspaceConversations.createdAt,
          updatedAt: workspaceConversations.updatedAt,
        });

      const row = insertedRows[0];
      if (!row || !row.projectId) {
        throw new Error("unexpected_empty_inserted_conversation");
      }

      return {
        kind: "success",
        conversation: {
          id: row.id,
          projectId: row.projectId,
          scopeKind: "project",
          lastTurnSequence: row.lastTurnSequence,
          lifecycleStatus: row.lifecycleStatus as "active",
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        },
      };
    });
  }

  async listConversations(
    subjectId: string,
    projectId: string,
    options: { readonly limit: number; readonly cursor?: string | undefined }
  ): Promise<
    | {
        readonly kind: "success";
        readonly items: readonly WorkspaceConversationSummary[];
        readonly nextCursor: string | null;
        readonly hasMore: boolean;
      }
    | { readonly kind: "project_not_found" }
    | { readonly kind: "invalid_cursor" }
  > {
    return await this.roleRunner(async (tx) => {
      // 1. Authoritative ownership verification of the project
      const projectRows = await tx
        .select({ id: workspaceProjects.id })
        .from(workspaceProjects)
        .where(
          and(
            eq(workspaceProjects.id, projectId),
            eq(workspaceProjects.subjectId, subjectId),
            eq(workspaceProjects.lifecycleStatus, "active")
          )
        )
        .limit(1);

      if (projectRows.length === 0) {
        return { kind: "project_not_found" };
      }

      // 2. Handle optional cursor
      let cursorCondition = undefined;
      if (options.cursor) {
        const decoded = decodeConversationsCursor(options.cursor);
        if (!decoded) {
          return { kind: "invalid_cursor" };
        }
        const cursorDate = new Date(decoded.u);
        cursorCondition = or(
          lt(workspaceConversations.updatedAt, cursorDate),
          and(
            eq(workspaceConversations.updatedAt, cursorDate),
            lt(workspaceConversations.id, decoded.id)
          )
        );
      }

      // 3. Query conversations with keyset pagination
      const baseWhere = and(
        eq(workspaceConversations.subjectId, subjectId),
        eq(workspaceConversations.projectId, projectId),
        eq(workspaceConversations.lifecycleStatus, "active"),
        cursorCondition
      );

      const rows = await tx
        .select({
          id: workspaceConversations.id,
          projectId: workspaceConversations.projectId,
          scopeKind: workspaceConversations.scopeKind,
          lastTurnSequence: workspaceConversations.lastTurnSequence,
          lifecycleStatus: workspaceConversations.lifecycleStatus,
          createdAt: workspaceConversations.createdAt,
          updatedAt: workspaceConversations.updatedAt,
        })
        .from(workspaceConversations)
        .where(baseWhere)
        .orderBy(
          desc(workspaceConversations.updatedAt),
          desc(workspaceConversations.id)
        )
        .limit(options.limit + 1);

      const hasMore = rows.length > options.limit;
      const targetRows = hasMore ? rows.slice(0, options.limit) : rows;

      const items: WorkspaceConversationSummary[] = targetRows.map((r) => ({
        id: r.id,
        projectId: r.projectId ?? projectId,
        scopeKind: "project",
        lastTurnSequence: r.lastTurnSequence,
        lifecycleStatus: r.lifecycleStatus as "active" | "archived" | "deleted",
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }));

      let nextCursor: string | null = null;
      if (hasMore && targetRows.length > 0) {
        const last = targetRows[targetRows.length - 1];
        if (last) {
          nextCursor = encodeConversationsCursor({
            u: last.updatedAt.toISOString(),
            id: last.id,
          });
        }
      }

      return {
        kind: "success",
        items,
        nextCursor,
        hasMore,
      };
    });
  }

  async getConversation(
    subjectId: string,
    conversationId: string
  ): Promise<
    | { readonly kind: "success"; readonly conversation: WorkspaceConversationDetail }
    | { readonly kind: "conversation_not_found" }
  > {
    return await this.roleRunner(async (tx) => {
      const rows = await tx
        .select({
          id: workspaceConversations.id,
          projectId: workspaceConversations.projectId,
          scopeKind: workspaceConversations.scopeKind,
          lastTurnSequence: workspaceConversations.lastTurnSequence,
          lifecycleStatus: workspaceConversations.lifecycleStatus,
          createdAt: workspaceConversations.createdAt,
          updatedAt: workspaceConversations.updatedAt,
        })
        .from(workspaceConversations)
        .where(
          and(
            eq(workspaceConversations.id, conversationId),
            eq(workspaceConversations.subjectId, subjectId),
            eq(workspaceConversations.lifecycleStatus, "active")
          )
        )
        .limit(1);

      const row = rows[0];
      if (!row) {
        return { kind: "conversation_not_found" };
      }

      return {
        kind: "success",
        conversation: {
          id: row.id,
          projectId: row.projectId,
          scopeKind: row.scopeKind as "project" | "general",
          lastTurnSequence: row.lastTurnSequence,
          lifecycleStatus: row.lifecycleStatus as "active" | "archived" | "deleted",
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        },
      };
    });
  }

  async listMessages(
    subjectId: string,
    conversationId: string,
    options: {
      readonly limit: number;
      readonly cursor?: number | undefined;
      readonly direction: "asc" | "desc";
    }
  ): Promise<
    | {
        readonly kind: "success";
        readonly items: readonly DecryptedWorkspaceMessage[];
        readonly nextCursor: number | null;
        readonly hasMore: boolean;
      }
    | { readonly kind: "conversation_not_found" }
    | { readonly kind: "decryption_failed"; readonly reason: string }
  > {
    return await this.roleRunner(async (tx) => {
      // 1. Authoritative verification: Conversation must exist and belong to the subject
      const convRows = await tx
        .select({ id: workspaceConversations.id })
        .from(workspaceConversations)
        .where(
          and(
            eq(workspaceConversations.id, conversationId),
            eq(workspaceConversations.subjectId, subjectId),
            eq(workspaceConversations.lifecycleStatus, "active")
          )
        )
        .limit(1);

      if (convRows.length === 0) {
        return { kind: "conversation_not_found" };
      }

      // 2. Cursor condition based on turn_sequence
      let cursorCondition = undefined;
      if (options.cursor !== undefined) {
        if (options.direction === "asc") {
          cursorCondition = gt(workspaceMessages.turnSequence, options.cursor);
        } else {
          cursorCondition = lt(workspaceMessages.turnSequence, options.cursor);
        }
      }

      const orderExpr =
        options.direction === "asc"
          ? asc(workspaceMessages.turnSequence)
          : desc(workspaceMessages.turnSequence);

      const rows = await tx
        .select({
          id: workspaceMessages.id,
          turnSequence: workspaceMessages.turnSequence,
          messageRole: workspaceMessages.messageRole,
          keyVersion: workspaceMessages.keyVersion,
          algorithm: workspaceMessages.algorithm,
          nonce: workspaceMessages.nonce,
          ciphertext: workspaceMessages.ciphertext,
          authTag: workspaceMessages.authTag,
          createdAt: workspaceMessages.createdAt,
        })
        .from(workspaceMessages)
        .where(
          and(
            eq(workspaceMessages.conversationId, conversationId),
            eq(workspaceMessages.subjectId, subjectId),
            eq(workspaceMessages.lifecycleStatus, "active"),
            cursorCondition
          )
        )
        .orderBy(orderExpr)
        .limit(options.limit + 1);

      const hasMore = rows.length > options.limit;
      const targetRows = hasMore ? rows.slice(0, options.limit) : rows;

      const items: DecryptedWorkspaceMessage[] = [];

      for (const r of targetRows) {
        if (r.keyVersion !== this.config.encryptionKeyVersion) {
          return {
            kind: "decryption_failed",
            reason: `unsupported_key_version:${r.keyVersion}`,
          };
        }

        let decryptedText: string;
        try {
          decryptedText = decryptWorkspaceMessagePayload({
            envelope: {
              keyVersion: r.keyVersion,
              algorithm: r.algorithm,
              nonce: r.nonce,
              ciphertext: r.ciphertext,
              authTag: r.authTag,
            },
            key: this.config.encryptionKey,
            aad: {
              subjectId,
              conversationId,
              turnSequence: r.turnSequence,
              messageRole: r.messageRole,
            },
          });
        } catch (err: unknown) {
          return {
            kind: "decryption_failed",
            reason:
              err instanceof WorkspaceEncryptionError
                ? `decryption_error:${err.code}`
                : "decryption_failed",
          };
        }

        if (r.messageRole === "assistant") {
          let assistantResponse;
          try {
            assistantResponse = parsePersistedAssistantPayload(decryptedText);
          } catch (err: unknown) {
            if (err instanceof WorkspaceAssistantPayloadParsingError) {
              return {
                kind: "decryption_failed",
                reason: `envelope_parse_error:${err.code}`,
              };
            }
            return {
              kind: "decryption_failed",
              reason: "assistant_payload_parse_failed",
            };
          }

          const assistantMsg: DecryptedWorkspaceAssistantMessage = {
            id: r.id,
            turnSequence: r.turnSequence,
            messageRole: "assistant",
            content: assistantResponse.assistantText,
            response: assistantResponse,
            createdAt: r.createdAt.toISOString(),
          };
          items.push(assistantMsg);
        } else {
          const userMsg: DecryptedWorkspaceUserMessage = {
            id: r.id,
            turnSequence: r.turnSequence,
            messageRole: "user",
            content: decryptedText,
            createdAt: r.createdAt.toISOString(),
          };
          items.push(userMsg);
        }
      }

      let nextCursor: number | null = null;
      if (hasMore && targetRows.length > 0) {
        const last = targetRows[targetRows.length - 1];
        if (last) {
          nextCursor = last.turnSequence;
        }
      }

      return {
        kind: "success",
        items,
        nextCursor,
        hasMore,
      };
    });
  }

  async getCurrentRoleDiagnostics(): Promise<{
    readonly currentUser: string;
    readonly currentRole: string;
    readonly sessionUser: string;
  }> {
    return await this.roleRunner(async (tx) => {
      const res = await tx.execute(
        sql`SELECT current_user, current_role, session_user`
      );
      const row = (res as Array<Record<string, unknown>>)[0];
      return {
        currentUser: String(row?.current_user ?? ""),
        currentRole: String(row?.current_role ?? ""),
        sessionUser: String(row?.session_user ?? ""),
      };
    });
  }
}
