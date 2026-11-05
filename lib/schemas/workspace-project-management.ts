import { z } from "zod";
import type { WorkspaceLifecycleStatus } from "@/database/schema/workspace-private";

export const createWorkspaceProjectSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "El nombre del proyecto es obligatorio.")
    .max(255, "El nombre del proyecto no puede superar los 255 caracteres."),
  description: z
    .string()
    .trim()
    .max(2000, "La descripción no puede superar los 2000 caracteres.")
    .optional()
    .nullable(),
});

export type CreateWorkspaceProjectInput = z.infer<
  typeof createWorkspaceProjectSchema
>;

export const updateWorkspaceProjectSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "El nombre del proyecto no puede estar vacío.")
      .max(255, "El nombre del proyecto no puede superar los 255 caracteres.")
      .optional(),
    description: z
      .string()
      .trim()
      .max(2000, "La descripción no puede superar los 2000 caracteres.")
      .optional()
      .nullable(),
  })
  .refine(
    (data) => data.name !== undefined || data.description !== undefined,
    {
      message: "Debe proporcionar al menos un campo para actualizar.",
    }
  );

export type UpdateWorkspaceProjectInput = z.infer<
  typeof updateWorkspaceProjectSchema
>;

export const listWorkspaceProjectsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().trim().min(1).optional(),
});

export type ListWorkspaceProjectsQuery = z.infer<
  typeof listWorkspaceProjectsQuerySchema
>;

/**
 * Strict schema for decoded project pagination cursor.
 *
 * NOTE ON IMMUTABILITY & DYNAMIC KEYSET PAGINATION (EVII-01B.3H):
 * - `updatedAt` is a mutable timestamp updated upon project modifications.
 * - In V1, keyset pagination against mutable `updatedAt` with `id` as tiebreaker provides
 *   deterministic traversal without pagination loops, but does NOT guarantee an immutable
 *   snapshot across separate HTTP requests if a project is concurrently modified between page requests.
 * - Full multi-page snapshot isolation across HTTP requests is deferred beyond V1.
 */
export const workspaceProjectsCursorPayloadSchema = z.object({
  u: z.string().datetime({ message: "La fecha del cursor debe ser un ISO timestamp válido." }),
  id: z.string().uuid({ message: "El identificador del cursor debe ser un UUID válido." }),
});

export type WorkspaceProjectsCursorPayload = z.infer<
  typeof workspaceProjectsCursorPayloadSchema
>;

export const MAX_PROJECTS_CURSOR_STRING_LENGTH = 512 as const;

export function encodeProjectsCursor(
  payload: WorkspaceProjectsCursorPayload
): string {
  const jsonStr = JSON.stringify({ u: payload.u, id: payload.id });
  return Buffer.from(jsonStr, "utf8").toString("base64url");
}

export function decodeProjectsCursor(
  cursor: string
): WorkspaceProjectsCursorPayload | null {
  if (
    typeof cursor !== "string" ||
    cursor.length === 0 ||
    cursor.length > MAX_PROJECTS_CURSOR_STRING_LENGTH
  ) {
    return null;
  }
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    if (raw.length === 0 || raw.length > MAX_PROJECTS_CURSOR_STRING_LENGTH) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    const result = workspaceProjectsCursorPayloadSchema.safeParse(parsed);
    if (!result.success) {
      return null;
    }
    return result.data;
  } catch {
    return null;
  }
}

export interface WorkspaceProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly lifecycleStatus: WorkspaceLifecycleStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkspaceProjectDetail {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly lifecycleStatus: WorkspaceLifecycleStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const mutateWorkspaceProjectLifecycleSchema = z
  .object({
    action: z.enum(["archive", "request_deletion"]),
  })
  .strict();

export type MutateWorkspaceProjectLifecycleInput = z.infer<
  typeof mutateWorkspaceProjectLifecycleSchema
>;

export type MutateWorkspaceProjectLifecycleResult =
  | { readonly kind: "success"; readonly project: WorkspaceProjectDetail }
  | { readonly kind: "project_not_found" }
  | {
      readonly kind: "invalid_lifecycle_transition";
      readonly currentStatus: WorkspaceLifecycleStatus;
      readonly targetAction: MutateWorkspaceProjectLifecycleInput["action"];
    };
