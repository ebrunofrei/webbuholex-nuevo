import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import {
  workspaceProjects,
  isWorkspaceLifecycleStatus,
} from "@/database/schema/workspace-private";
import {
  withWorkspacePrivateRole,
  type WorkspacePrivateRoleDatabaseScope,
  type WorkspacePrivateTransaction,
} from "@/database/roles";
import {
  decodeProjectsCursor,
  encodeProjectsCursor,
  type CreateWorkspaceProjectInput,
  type UpdateWorkspaceProjectInput,
  type WorkspaceProjectDetail,
  type WorkspaceProjectSummary,
  type MutateWorkspaceProjectLifecycleResult,
} from "@/lib/schemas/workspace-project-management";

export type WorkspacePrivateRoleRunner = <T>(
  callback: (tx: WorkspacePrivateTransaction) => Promise<T>
) => Promise<T>;

export interface PostgresWorkspaceProjectManagementServiceDependencies {
  readonly roleRunner?: WorkspacePrivateRoleRunner | undefined;
  readonly db?: WorkspacePrivateRoleDatabaseScope | undefined;
}

export interface WorkspaceProjectManagementService {
  createProject(
    subjectId: string,
    input: CreateWorkspaceProjectInput
  ): Promise<
    | { readonly kind: "success"; readonly project: WorkspaceProjectDetail }
  >;

  listProjects(
    subjectId: string,
    options: { readonly limit: number; readonly cursor?: string | undefined }
  ): Promise<
    | {
        readonly kind: "success";
        readonly items: readonly WorkspaceProjectSummary[];
        readonly nextCursor: string | null;
        readonly hasMore: boolean;
      }
    | { readonly kind: "invalid_cursor" }
  >;

  getProject(
    subjectId: string,
    projectId: string
  ): Promise<
    | { readonly kind: "success"; readonly project: WorkspaceProjectDetail }
    | { readonly kind: "project_not_found" }
  >;

  archiveProject(
    subjectId: string,
    projectId: string
  ): Promise<MutateWorkspaceProjectLifecycleResult>;

  requestProjectDeletion(
    subjectId: string,
    projectId: string
  ): Promise<MutateWorkspaceProjectLifecycleResult>;

  updateProject(
    subjectId: string,
    projectId: string,
    input: UpdateWorkspaceProjectInput
  ): Promise<
    | { readonly kind: "success"; readonly project: WorkspaceProjectDetail }
    | { readonly kind: "project_not_found" }
  >;
}

export class PostgresWorkspaceProjectManagementService
  implements WorkspaceProjectManagementService
{
  private readonly roleRunner: WorkspacePrivateRoleRunner;

  constructor(deps: PostgresWorkspaceProjectManagementServiceDependencies) {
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
        "PostgresWorkspaceProjectManagementService requires either roleRunner or db"
      );
    }
  }

  async createProject(
    subjectId: string,
    input: CreateWorkspaceProjectInput
  ): Promise<
    | { readonly kind: "success"; readonly project: WorkspaceProjectDetail }
  > {
    return await this.roleRunner(async (tx) => {
      const insertedRows = await tx
        .insert(workspaceProjects)
        .values({
          subjectId,
          name: input.name,
          description: input.description ?? null,
          lifecycleStatus: "active",
        })
        .returning({
          id: workspaceProjects.id,
          name: workspaceProjects.name,
          description: workspaceProjects.description,
          lifecycleStatus: workspaceProjects.lifecycleStatus,
          createdAt: workspaceProjects.createdAt,
          updatedAt: workspaceProjects.updatedAt,
        });

      const row = insertedRows[0];
      if (!row) {
        throw new Error("Failed to insert workspace project record");
      }

      const lifecycleStatus = isWorkspaceLifecycleStatus(row.lifecycleStatus)
        ? row.lifecycleStatus
        : "active";

      return {
        kind: "success",
        project: {
          id: row.id,
          name: row.name,
          description: row.description,
          lifecycleStatus,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        },
      };
    });
  }

  async listProjects(
    subjectId: string,
    options: { readonly limit: number; readonly cursor?: string | undefined }
  ): Promise<
    | {
        readonly kind: "success";
        readonly items: readonly WorkspaceProjectSummary[];
        readonly nextCursor: string | null;
        readonly hasMore: boolean;
      }
    | { readonly kind: "invalid_cursor" }
  > {
    return await this.roleRunner(async (tx) => {
      let cursorDate: Date | undefined;
      let cursorId: string | undefined;

      if (options.cursor !== undefined) {
        const decoded = decodeProjectsCursor(options.cursor);
        if (!decoded) {
          return { kind: "invalid_cursor" };
        }
        cursorDate = new Date(decoded.u);
        cursorId = decoded.id;
      }

      const baseConditions = [
        eq(workspaceProjects.subjectId, subjectId),
        eq(workspaceProjects.lifecycleStatus, "active"),
      ];

      if (cursorDate !== undefined && cursorId !== undefined) {
        baseConditions.push(
          or(
            lt(workspaceProjects.updatedAt, cursorDate),
            and(
              eq(workspaceProjects.updatedAt, cursorDate),
              lt(workspaceProjects.id, cursorId)
            )
          )!
        );
      }

      const rows = await tx
        .select({
          id: workspaceProjects.id,
          name: workspaceProjects.name,
          description: workspaceProjects.description,
          lifecycleStatus: workspaceProjects.lifecycleStatus,
          createdAt: workspaceProjects.createdAt,
          updatedAt: workspaceProjects.updatedAt,
        })
        .from(workspaceProjects)
        .where(and(...baseConditions))
        .orderBy(
          desc(workspaceProjects.updatedAt),
          desc(workspaceProjects.id)
        )
        .limit(options.limit + 1);

      const hasMore = rows.length > options.limit;
      const resultRows = hasMore ? rows.slice(0, options.limit) : rows;

      const items: WorkspaceProjectSummary[] = resultRows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        lifecycleStatus: isWorkspaceLifecycleStatus(row.lifecycleStatus)
          ? row.lifecycleStatus
          : "active",
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      }));

      let nextCursor: string | null = null;
      if (hasMore && resultRows.length > 0) {
        const lastRow = resultRows[resultRows.length - 1];
        if (lastRow) {
          nextCursor = encodeProjectsCursor({
            u: lastRow.updatedAt.toISOString(),
            id: lastRow.id,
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

  async getProject(
    subjectId: string,
    projectId: string
  ): Promise<
    | { readonly kind: "success"; readonly project: WorkspaceProjectDetail }
    | { readonly kind: "project_not_found" }
  > {
    return await this.roleRunner(async (tx) => {
      const rows = await tx
        .select({
          id: workspaceProjects.id,
          name: workspaceProjects.name,
          description: workspaceProjects.description,
          lifecycleStatus: workspaceProjects.lifecycleStatus,
          createdAt: workspaceProjects.createdAt,
          updatedAt: workspaceProjects.updatedAt,
        })
        .from(workspaceProjects)
        .where(
          and(
            eq(workspaceProjects.id, projectId),
            eq(workspaceProjects.subjectId, subjectId),
            eq(workspaceProjects.lifecycleStatus, "active")
          )
        )
        .limit(1);

      const row = rows[0];
      if (!row) {
        return { kind: "project_not_found" };
      }

      return {
        kind: "success",
        project: {
          id: row.id,
          name: row.name,
          description: row.description,
          lifecycleStatus: isWorkspaceLifecycleStatus(row.lifecycleStatus)
            ? row.lifecycleStatus
            : "active",
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        },
      };
    });
  }

  async updateProject(
    subjectId: string,
    projectId: string,
    input: UpdateWorkspaceProjectInput
  ): Promise<
    | { readonly kind: "success"; readonly project: WorkspaceProjectDetail }
    | { readonly kind: "project_not_found" }
  > {
    return await this.roleRunner(async (tx) => {
      // 1. Authoritative ownership and active lifecycle verification
      const existing = await tx
        .select({
          id: workspaceProjects.id,
          lifecycleStatus: workspaceProjects.lifecycleStatus,
        })
        .from(workspaceProjects)
        .where(
          and(
            eq(workspaceProjects.id, projectId),
            eq(workspaceProjects.subjectId, subjectId)
          )
        )
        .limit(1);

      const project = existing[0];
      if (!project || project.lifecycleStatus !== "active") {
        return { kind: "project_not_found" };
      }

      // 2. Perform safe partial update
      const updateValues: {
        name?: string;
        description?: string | null;
        updatedAt: Date;
      } = {
        updatedAt: new Date(),
      };

      if (input.name !== undefined) {
        updateValues.name = input.name;
      }
      if (input.description !== undefined) {
        updateValues.description = input.description;
      }

      const updatedRows = await tx
        .update(workspaceProjects)
        .set(updateValues)
        .where(
          and(
            eq(workspaceProjects.id, projectId),
            eq(workspaceProjects.subjectId, subjectId),
            eq(workspaceProjects.lifecycleStatus, "active")
          )
        )
        .returning({
          id: workspaceProjects.id,
          name: workspaceProjects.name,
          description: workspaceProjects.description,
          lifecycleStatus: workspaceProjects.lifecycleStatus,
          createdAt: workspaceProjects.createdAt,
          updatedAt: workspaceProjects.updatedAt,
        });

      const updatedRow = updatedRows[0];
      if (!updatedRow) {
        return { kind: "project_not_found" };
      }

      return {
        kind: "success",
        project: {
          id: updatedRow.id,
          name: updatedRow.name,
          description: updatedRow.description,
          lifecycleStatus: isWorkspaceLifecycleStatus(updatedRow.lifecycleStatus)
            ? updatedRow.lifecycleStatus
            : "active",
          createdAt: updatedRow.createdAt.toISOString(),
          updatedAt: updatedRow.updatedAt.toISOString(),
        },
      };
    });
  }

  async archiveProject(
    subjectId: string,
    projectId: string
  ): Promise<MutateWorkspaceProjectLifecycleResult> {
    return this.#mutateProjectLifecycle(subjectId, projectId, "archive");
  }

  async requestProjectDeletion(
    subjectId: string,
    projectId: string
  ): Promise<MutateWorkspaceProjectLifecycleResult> {
    return this.#mutateProjectLifecycle(subjectId, projectId, "request_deletion");
  }

  async #mutateProjectLifecycle(
    subjectId: string,
    projectId: string,
    action: "archive" | "request_deletion"
  ): Promise<MutateWorkspaceProjectLifecycleResult> {
    return await this.roleRunner(async (tx) => {
      const existing = await tx
        .select({
          id: workspaceProjects.id,
          name: workspaceProjects.name,
          description: workspaceProjects.description,
          lifecycleStatus: workspaceProjects.lifecycleStatus,
          archivedAt: workspaceProjects.archivedAt,
          deletionRequestedAt: workspaceProjects.deletionRequestedAt,
          deletedAt: workspaceProjects.deletedAt,
          createdAt: workspaceProjects.createdAt,
          updatedAt: workspaceProjects.updatedAt,
        })
        .from(workspaceProjects)
        .where(
          and(
            eq(workspaceProjects.id, projectId),
            eq(workspaceProjects.subjectId, subjectId)
          )
        )
        .for("update");

      const project = existing[0];
      if (!project) {
        return { kind: "project_not_found" };
      }

      const currentStatus = isWorkspaceLifecycleStatus(project.lifecycleStatus)
        ? project.lifecycleStatus
        : "active";

      if (currentStatus === "deleted") {
        return { kind: "project_not_found" };
      }

      const targetStatus =
        action === "archive" ? "archived" : "deletion_requested";

      if (currentStatus === targetStatus) {
        return {
          kind: "success",
          project: {
            id: project.id,
            name: project.name,
            description: project.description,
            lifecycleStatus: currentStatus,
            createdAt: project.createdAt.toISOString(),
            updatedAt: project.updatedAt.toISOString(),
          },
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
        .update(workspaceProjects)
        .set({
          lifecycleStatus: targetStatus,
          archivedAt:
            action === "archive" ? sql`now()` : project.archivedAt,
          deletionRequestedAt:
            action === "request_deletion" ? sql`now()` : null,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(workspaceProjects.id, projectId),
            eq(workspaceProjects.subjectId, subjectId)
          )
        )
        .returning({
          id: workspaceProjects.id,
          name: workspaceProjects.name,
          description: workspaceProjects.description,
          lifecycleStatus: workspaceProjects.lifecycleStatus,
          createdAt: workspaceProjects.createdAt,
          updatedAt: workspaceProjects.updatedAt,
        });

      const updated = updatedRows[0];
      if (!updated) {
        throw new Error("Failed to update workspace project lifecycle status");
      }

      return {
        kind: "success",
        project: {
          id: updated.id,
          name: updated.name,
          description: updated.description,
          lifecycleStatus: isWorkspaceLifecycleStatus(updated.lifecycleStatus)
            ? updated.lifecycleStatus
            : targetStatus,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        },
      };
    });
  }
}
