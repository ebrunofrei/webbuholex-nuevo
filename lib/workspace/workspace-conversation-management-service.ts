import { and, eq, or, lt, gt, desc, asc, isNull, sql } from "drizzle-orm";
import {
  workspaceProjects,
  workspaceConversations,
  workspaceMessages,
  isWorkspaceLifecycleStatus,
  type WorkspaceConversationScopeContract,
  type WorkspaceLifecycleStatus,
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
  type MutateWorkspaceConversationLifecycleResult,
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
    scope: WorkspaceConversationScopeContract | string
  ): Promise<
    | { readonly kind: "success"; readonly conversation: WorkspaceConversationSummary }
    | { readonly kind: "project_not_found" }
  >;

  listConversations(
    subjectId: string,
    scope: WorkspaceConversationScopeContract | string,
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

  archiveConversation(
    subjectId: string,
    conversationId: string
  ): Promise<MutateWorkspaceConversationLifecycleResult>;

  requestConversationDeletion(
    subjectId: string,
    conversationId: string
  ): Promise<MutateWorkspaceConversationLifecycleResult>;

  getCurrentRoleDiagnostics?(): Promise<{
    readonly currentUser: string;
    readonly currentRole: string;
    readonly sessionUser: string;
  }>;
}

export class PostgresWorkspaceConversationManagementService
  implements WorkspaceConversationManagementService {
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
    scopeOrProjectId: WorkspaceConversationScopeContract | string
  ): Promise<
    | { readonly kind: "success"; readonly conversation: WorkspaceConversationSummary }
    | { readonly kind: "project_not_found" }
  > {
    const scope: WorkspaceConversationScopeContract =
      typeof scopeOrProjectId === "string"
        ? { scopeKind: "project", projectId: scopeOrProjectId }
        : scopeOrProjectId;

    if (scope.scopeKind === "general") {
      return await this.roleRunner(async (tx) => {
        const insertedRows = await tx
          .insert(workspaceConversations)
          .values({
            subjectId,
            projectId: null,
            scopeKind: "general",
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
        if (!row) {
          throw new Error("unexpected_empty_inserted_conversation");
        }

        if (!isWorkspaceLifecycleStatus(row.lifecycleStatus)) {
          throw new Error(
            `Database invariant violation: invalid lifecycle_status '${String(row.lifecycleStatus)}' on conversation ${row.id}`
          );
        }

        if (row.projectId !== null) {
          throw new Error(
            `Database invariant violation: general conversation ${row.id} persisted with non-null project_id`
          );
        }

        return {
          kind: "success",
          conversation: {
            id: row.id,
            projectId: null,
            scopeKind: "general",
            lastTurnSequence: row.lastTurnSequence,
            lifecycleStatus: row.lifecycleStatus,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
          },
        };
      });
    }

    const projectId = scope.projectId;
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

      if (!isWorkspaceLifecycleStatus(row.lifecycleStatus)) {
        throw new Error(
          `Database invariant violation: invalid lifecycle_status '${String(row.lifecycleStatus)}' on conversation ${row.id}`
        );
      }

      return {
        kind: "success",
        conversation: {
          id: row.id,
          projectId: row.projectId,
          scopeKind: "project",
          lastTurnSequence: row.lastTurnSequence,
          lifecycleStatus: row.lifecycleStatus,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        },
      };
    });
  }

  async listConversations(
    subjectId: string,
    scopeOrProjectId: WorkspaceConversationScopeContract | string,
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
    const scope: WorkspaceConversationScopeContract =
      typeof scopeOrProjectId === "string"
        ? { scopeKind: "project", projectId: scopeOrProjectId }
        : scopeOrProjectId;

    const limit = options.limit;
    const cursor = options.cursor;

    // 1. Shared cursor decoding and keyset predicate
    let cursorCondition = undefined;
    if (cursor) {
      const decoded = decodeConversationsCursor(cursor);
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

    return await this.roleRunner(async (tx) => {
      // 2. Scope-specific authorization and predicate
      let scopePredicate;
      if (scope.scopeKind === "project") {
        const projectRows = await tx
          .select({ id: workspaceProjects.id })
          .from(workspaceProjects)
          .where(
            and(
              eq(workspaceProjects.id, scope.projectId),
              eq(workspaceProjects.subjectId, subjectId),
              eq(workspaceProjects.lifecycleStatus, "active")
            )
          )
          .limit(1);

        if (projectRows.length === 0) {
          return { kind: "project_not_found" };
        }

        scopePredicate = and(
          eq(workspaceConversations.scopeKind, "project"),
          eq(workspaceConversations.projectId, scope.projectId)
        );
      } else {
        scopePredicate = and(
          eq(workspaceConversations.scopeKind, "general"),
          isNull(workspaceConversations.projectId)
        );
      }

      // 3. Shared query execution with keyset pagination
      const baseWhere = and(
        eq(workspaceConversations.subjectId, subjectId),
        eq(workspaceConversations.lifecycleStatus, "active"),
        scopePredicate,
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
        .limit(limit + 1);

      const hasMore = rows.length > limit;
      const targetRows = hasMore ? rows.slice(0, limit) : rows;

      // 4. Shared serialization with strict database invariant verification
      const items: WorkspaceConversationSummary[] = targetRows.map((r) => {
        if (!isWorkspaceLifecycleStatus(r.lifecycleStatus)) {
          throw new Error(
            `Database invariant violation: invalid lifecycle_status '${String(r.lifecycleStatus)}' on conversation ${r.id}`
          );
        }

        if (r.scopeKind === "general") {
          if (r.projectId !== null) {
            throw new Error(
              `Database invariant violation: general conversation ${r.id} has non-null project_id`
            );
          }
          return {
            id: r.id,
            scopeKind: "general",
            projectId: null,
            lastTurnSequence: r.lastTurnSequence,
            lifecycleStatus: r.lifecycleStatus,
            createdAt: r.createdAt.toISOString(),
            updatedAt: r.updatedAt.toISOString(),
          };
        }

        if (r.scopeKind === "project") {
          if (!r.projectId) {
            throw new Error(
              `Database invariant violation: project conversation ${r.id} has null project_id`
            );
          }
          return {
            id: r.id,
            scopeKind: "project",
            projectId: r.projectId,
            lastTurnSequence: r.lastTurnSequence,
            lifecycleStatus: r.lifecycleStatus,
            createdAt: r.createdAt.toISOString(),
            updatedAt: r.updatedAt.toISOString(),
          };
        }

        throw new Error(
          `Database invariant violation: invalid scope_kind '${String(r.scopeKind)}' on conversation ${r.id}`
        );
      });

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

      if (!isWorkspaceLifecycleStatus(row.lifecycleStatus)) {
        throw new Error(
          `Database invariant violation: invalid lifecycle_status '${String(row.lifecycleStatus)}' on conversation ${row.id}`
        );
      }

      if (row.scopeKind === "general") {
        if (row.projectId !== null) {
          throw new Error(
            `Database invariant violation: general conversation ${row.id} has non-null project_id`
          );
        }
        return {
          kind: "success",
          conversation: {
            id: row.id,
            scopeKind: "general",
            projectId: null,
            lastTurnSequence: row.lastTurnSequence,
            lifecycleStatus: row.lifecycleStatus,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
          },
        };
      }

      if (row.scopeKind === "project") {
        if (!row.projectId) {
          throw new Error(
            `Database invariant violation: project conversation ${row.id} has null project_id`
          );
        }
        const projRows = await tx
          .select({ id: workspaceProjects.id })
          .from(workspaceProjects)
          .where(
            and(
              eq(workspaceProjects.id, row.projectId),
              eq(workspaceProjects.subjectId, subjectId),
              eq(workspaceProjects.lifecycleStatus, "active")
            )
          )
          .limit(1);

        if (projRows.length === 0) {
          return { kind: "conversation_not_found" };
        }

        return {
          kind: "success",
          conversation: {
            id: row.id,
            scopeKind: "project",
            projectId: row.projectId,
            lastTurnSequence: row.lastTurnSequence,
            lifecycleStatus: row.lifecycleStatus,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
          },
        };
      }

      throw new Error(
        `Database invariant violation: invalid scope_kind '${String(row.scopeKind)}' on conversation ${row.id}`
      );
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
      // 1. Authoritative verification: Conversation must exist, be active, belong to the subject,
      // and when scope_kind = 'project', its parent project must belong to the subject and be active.
      const convRows = await tx
        .select({
          id: workspaceConversations.id,
          scopeKind: workspaceConversations.scopeKind,
          projectId: workspaceConversations.projectId,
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

      const convRow = convRows[0];
      if (!convRow) {
        return { kind: "conversation_not_found" };
      }

      if (convRow.scopeKind === "general") {
        if (convRow.projectId !== null) {
          throw new Error(
            `Database invariant violation: general conversation ${convRow.id} has non-null project_id`
          );
        }
      } else if (convRow.scopeKind === "project") {
        if (!convRow.projectId) {
          throw new Error(
            `Database invariant violation: project conversation ${convRow.id} has null project_id`
          );
        }
        const projRows = await tx
          .select({ id: workspaceProjects.id })
          .from(workspaceProjects)
          .where(
            and(
              eq(workspaceProjects.id, convRow.projectId),
              eq(workspaceProjects.subjectId, subjectId),
              eq(workspaceProjects.lifecycleStatus, "active")
            )
          )
          .limit(1);

        if (projRows.length === 0) {
          return { kind: "conversation_not_found" };
        }
      } else {
        throw new Error(
          `Database invariant violation: invalid scope_kind '${String(convRow.scopeKind)}' on conversation ${convRow.id}`
        );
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

  async archiveConversation(
    subjectId: string,
    conversationId: string
  ): Promise<MutateWorkspaceConversationLifecycleResult> {
    return this.#mutateConversationLifecycle(subjectId, conversationId, "archive");
  }

  async requestConversationDeletion(
    subjectId: string,
    conversationId: string
  ): Promise<MutateWorkspaceConversationLifecycleResult> {
    return this.#mutateConversationLifecycle(subjectId, conversationId, "request_deletion");
  }

  async #mutateConversationLifecycle(
    subjectId: string,
    conversationId: string,
    action: "archive" | "request_deletion"
  ): Promise<MutateWorkspaceConversationLifecycleResult> {
    return await this.roleRunner(async (tx) => {
      const convSnapshot = await tx
        .select({
          id: workspaceConversations.id,
          scopeKind: workspaceConversations.scopeKind,
          projectId: workspaceConversations.projectId,
        })
        .from(workspaceConversations)
        .where(
          and(
            eq(workspaceConversations.id, conversationId),
            eq(workspaceConversations.subjectId, subjectId)
          )
        )
        .limit(1);

      const convLink = convSnapshot[0];
      if (!convLink) {
        return { kind: "conversation_not_found" };
      }

      if (convLink.scopeKind === "project") {
        if (!convLink.projectId) {
          throw new Error(
            `Database invariant violation: project conversation ${convLink.id} has null project_id`
          );
        }

        const projRows = await tx
          .select({
            id: workspaceProjects.id,
            lifecycleStatus: workspaceProjects.lifecycleStatus,
          })
          .from(workspaceProjects)
          .where(
            and(
              eq(workspaceProjects.id, convLink.projectId),
              eq(workspaceProjects.subjectId, subjectId)
            )
          )
          .for("update");

        const parentProject = projRows[0];
        if (!parentProject || parentProject.lifecycleStatus !== "active") {
          return { kind: "conversation_not_found" };
        }
      }

      const convRows = await tx
        .select({
          id: workspaceConversations.id,
          scopeKind: workspaceConversations.scopeKind,
          projectId: workspaceConversations.projectId,
          lastTurnSequence: workspaceConversations.lastTurnSequence,
          lifecycleStatus: workspaceConversations.lifecycleStatus,
          archivedAt: workspaceConversations.archivedAt,
          deletionRequestedAt: workspaceConversations.deletionRequestedAt,
          deletedAt: workspaceConversations.deletedAt,
          createdAt: workspaceConversations.createdAt,
          updatedAt: workspaceConversations.updatedAt,
        })
        .from(workspaceConversations)
        .where(
          and(
            eq(workspaceConversations.id, conversationId),
            eq(workspaceConversations.subjectId, subjectId)
          )
        )
        .for("update");

      const conv = convRows[0];
      if (!conv) {
        return { kind: "conversation_not_found" };
      }

      if (
        conv.scopeKind !== convLink.scopeKind ||
        conv.projectId !== convLink.projectId
      ) {
        return { kind: "conversation_not_found" };
      }

      if (conv.scopeKind === "general" && conv.projectId !== null) {
        throw new Error(
          `Database invariant violation: general conversation ${conv.id} has non-null project_id`
        );
      }

      const currentStatus = isWorkspaceLifecycleStatus(conv.lifecycleStatus)
        ? conv.lifecycleStatus
        : "active";

      if (currentStatus === "deleted") {
        return { kind: "conversation_not_found" };
      }

      const targetStatus =
        action === "archive" ? "archived" : "deletion_requested";

      if (currentStatus === targetStatus) {
        return {
          kind: "success",
          conversation: this.#formatConversationDetail(conv, currentStatus),
        };
      }

      if (currentStatus === "deletion_requested" && action === "archive") {
        return {
          kind: "invalid_lifecycle_transition",
          currentStatus,
          targetAction: action,
        };
      }

      const updatedRows = await tx
        .update(workspaceConversations)
        .set({
          lifecycleStatus: targetStatus,
          archivedAt:
            action === "archive" ? sql`now()` : conv.archivedAt,
          deletionRequestedAt:
            action === "request_deletion" ? sql`now()` : null,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(workspaceConversations.id, conversationId),
            eq(workspaceConversations.subjectId, subjectId)
          )
        )
        .returning({
          id: workspaceConversations.id,
          scopeKind: workspaceConversations.scopeKind,
          projectId: workspaceConversations.projectId,
          lastTurnSequence: workspaceConversations.lastTurnSequence,
          lifecycleStatus: workspaceConversations.lifecycleStatus,
          createdAt: workspaceConversations.createdAt,
          updatedAt: workspaceConversations.updatedAt,
        });

      const updated = updatedRows[0];
      if (!updated) {
        throw new Error("Failed to update workspace conversation lifecycle status");
      }

      return {
        kind: "success",
        conversation: this.#formatConversationDetail(updated, targetStatus),
      };
    });
  }

  #formatConversationDetail(
    row: {
      id: string;
      scopeKind: unknown;
      projectId: string | null;
      lastTurnSequence: number;
      createdAt: Date;
      updatedAt: Date;
    },
    lifecycleStatus: WorkspaceLifecycleStatus
  ): WorkspaceConversationDetail {
    if (row.scopeKind === "general") {
      return {
        id: row.id,
        scopeKind: "general",
        projectId: null,
        lastTurnSequence: row.lastTurnSequence,
        lifecycleStatus,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    }
    return {
      id: row.id,
      scopeKind: "project",
      projectId: row.projectId!,
      lastTurnSequence: row.lastTurnSequence,
      lifecycleStatus,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
