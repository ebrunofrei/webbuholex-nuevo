// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  mutateWorkspaceProjectLifecycleSchema,
} from "@/lib/schemas/workspace-project-management";
import {
  mutateWorkspaceConversationLifecycleSchema,
} from "@/lib/schemas/workspace-conversation-management";
import { PostgresWorkspaceProjectManagementService } from "@/lib/workspace/workspace-project-management-service";
import { PostgresWorkspaceConversationManagementService } from "@/lib/workspace/workspace-conversation-management-service";
import {
  workspaceProjects,
  workspaceConversations,
} from "@/database/schema/workspace-private";
import type { WorkspacePrivateTransaction } from "@/database/roles";

const SUBJECT_A = "11111111-1111-4111-8111-111111111111";
const SUBJECT_B = "22222222-2222-4222-8222-222222222222";
const PROJECT_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONVERSATION_GEN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CONVERSATION_PROJ = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const DUMMY_KEY = Buffer.alloc(32, 7);

interface QueryHandlerArgs {
  readonly fields?: unknown;
  readonly whereClause?: unknown;
  readonly lockMode?: string;
  readonly limit?: number;
  readonly setValues?: Record<string, unknown>;
  readonly returningFields?: unknown;
}

describe("EVII-04-PRIVACY-03-PHASE-A2.3-S1: Contratos Zod de Ciclo de Vida", () => {
  describe("mutateWorkspaceProjectLifecycleSchema", () => {
    it("acepta action: 'archive'", () => {
      const parsed = mutateWorkspaceProjectLifecycleSchema.safeParse({ action: "archive" });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.action).toBe("archive");
      }
    });

    it("acepta action: 'request_deletion'", () => {
      const parsed = mutateWorkspaceProjectLifecycleSchema.safeParse({ action: "request_deletion" });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.action).toBe("request_deletion");
      }
    });

    it("rechaza acciones no reconocidas o valores inválidos", () => {
      expect(mutateWorkspaceProjectLifecycleSchema.safeParse({ action: "delete" }).success).toBe(false);
      expect(mutateWorkspaceProjectLifecycleSchema.safeParse({ action: "restore" }).success).toBe(false);
      expect(mutateWorkspaceProjectLifecycleSchema.safeParse({ action: "active" }).success).toBe(false);
      expect(mutateWorkspaceProjectLifecycleSchema.safeParse({}).success).toBe(false);
    });

    it("rechaza propiedades adicionales (.strict())", () => {
      const parsed = mutateWorkspaceProjectLifecycleSchema.safeParse({
        action: "archive",
        extraField: "malicious_injection",
      });
      expect(parsed.success).toBe(false);
    });
  });

  describe("mutateWorkspaceConversationLifecycleSchema", () => {
    it("acepta action: 'archive'", () => {
      const parsed = mutateWorkspaceConversationLifecycleSchema.safeParse({ action: "archive" });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.action).toBe("archive");
      }
    });

    it("acepta action: 'request_deletion'", () => {
      const parsed = mutateWorkspaceConversationLifecycleSchema.safeParse({ action: "request_deletion" });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.action).toBe("request_deletion");
      }
    });

    it("rechaza acciones no reconocidas o valores inválidos", () => {
      expect(mutateWorkspaceConversationLifecycleSchema.safeParse({ action: "purge" }).success).toBe(false);
      expect(mutateWorkspaceConversationLifecycleSchema.safeParse({ action: "" }).success).toBe(false);
    });

    it("rechaza propiedades adicionales (.strict())", () => {
      const parsed = mutateWorkspaceConversationLifecycleSchema.safeParse({
        action: "request_deletion",
        cascade: true,
      });
      expect(parsed.success).toBe(false);
    });
  });
});

describe("EVII-04-PRIVACY-03-PHASE-A2.3-S1: Servicio de Dominio de Proyectos (Simulated Tx)", () => {
  function createProjectServiceWithMockTx(
    queryHandler: (table: unknown, op: string, args: QueryHandlerArgs) => unknown
  ) {
    const mockTx = {
      select: vi.fn((fields: unknown) => ({
        from: vi.fn((table: unknown) => ({
          where: vi.fn((whereClause: unknown) => ({
            for: vi.fn((lockMode: string) => queryHandler(table, "select_for_update", { fields, whereClause, lockMode })),
            limit: vi.fn((n: number) => queryHandler(table, "select_limit", { fields, whereClause, limit: n })),
          })),
        })),
      })),
      update: vi.fn((table: unknown) => ({
        set: vi.fn((setValues: Record<string, unknown>) => ({
          where: vi.fn((whereClause: unknown) => ({
            returning: vi.fn((returningFields: unknown) =>
              queryHandler(table, "update", { setValues, whereClause, returningFields })
            ),
          })),
        })),
      })),
      delete: vi.fn(() => {
        throw new Error("VIOLATION: DELETE method must NEVER be called!");
      }),
    } as unknown as WorkspacePrivateTransaction;

    const roleRunner = async <T>(cb: (tx: WorkspacePrivateTransaction) => Promise<T>): Promise<T> => {
      return cb(mockTx);
    };

    const service = new PostgresWorkspaceProjectManagementService({ roleRunner });
    return { service, mockTx };
  }

  // 1. Transiciones permitidas
  it("1. Permite transición de active -> archived asignando timestamps de PostgreSQL", async () => {
    let updateCalled = false;
    const { service, mockTx } = createProjectServiceWithMockTx((_table, op, args) => {
      if (op === "select_for_update") {
        return [
          {
            id: PROJECT_1,
            name: "Proyecto Activo",
            description: "Desc",
            lifecycleStatus: "active",
            archivedAt: null,
            deletionRequestedAt: null,
            deletedAt: null,
            createdAt: new Date("2026-10-01T10:00:00Z"),
            updatedAt: new Date("2026-10-01T10:00:00Z"),
          },
        ];
      }
      if (op === "update") {
        updateCalled = true;
        expect(args.setValues?.lifecycleStatus).toBe("archived");
        expect(args.setValues?.deletionRequestedAt).toBeNull();
        return [
          {
            id: PROJECT_1,
            name: "Proyecto Activo",
            description: "Desc",
            lifecycleStatus: "archived",
            createdAt: new Date("2026-10-01T10:00:00Z"),
            updatedAt: new Date("2026-11-05T12:00:00Z"),
          },
        ];
      }
      return [];
    });

    const res = await service.archiveProject(SUBJECT_A, PROJECT_1);
    expect(res.kind).toBe("success");
    if (res.kind === "success") {
      expect(res.project.lifecycleStatus).toBe("archived");
    }
    expect(updateCalled).toBe(true);
    expect(mockTx.delete).not.toHaveBeenCalled();
  });

  it("2. Permite transición de active -> deletion_requested asignando timestamps", async () => {
    let updateCalled = false;
    const { service } = createProjectServiceWithMockTx((_table, op, args) => {
      if (op === "select_for_update") {
        return [
          {
            id: PROJECT_1,
            name: "Proyecto Activo",
            description: null,
            lifecycleStatus: "active",
            archivedAt: null,
            deletionRequestedAt: null,
            deletedAt: null,
            createdAt: new Date("2026-10-01T10:00:00Z"),
            updatedAt: new Date("2026-10-01T10:00:00Z"),
          },
        ];
      }
      if (op === "update") {
        updateCalled = true;
        expect(args.setValues?.lifecycleStatus).toBe("deletion_requested");
        return [
          {
            id: PROJECT_1,
            name: "Proyecto Activo",
            description: null,
            lifecycleStatus: "deletion_requested",
            createdAt: new Date("2026-10-01T10:00:00Z"),
            updatedAt: new Date("2026-11-05T12:00:00Z"),
          },
        ];
      }
      return [];
    });

    const res = await service.requestProjectDeletion(SUBJECT_A, PROJECT_1);
    expect(res.kind).toBe("success");
    if (res.kind === "success") {
      expect(res.project.lifecycleStatus).toBe("deletion_requested");
    }
    expect(updateCalled).toBe(true);
  });

  it("3. Permite transición de archived -> deletion_requested preservando archivedAt histórico", async () => {
    const historicalArchivedAt = new Date("2026-10-15T08:00:00Z");
    let updateCalled = false;
    const { service } = createProjectServiceWithMockTx((_table, op, args) => {
      if (op === "select_for_update") {
        return [
          {
            id: PROJECT_1,
            name: "Proyecto Archivado",
            description: null,
            lifecycleStatus: "archived",
            archivedAt: historicalArchivedAt,
            deletionRequestedAt: null,
            deletedAt: null,
            createdAt: new Date("2026-10-01T10:00:00Z"),
            updatedAt: historicalArchivedAt,
          },
        ];
      }
      if (op === "update") {
        updateCalled = true;
        expect(args.setValues?.lifecycleStatus).toBe("deletion_requested");
        expect(args.setValues?.archivedAt).toBe(historicalArchivedAt);
        return [
          {
            id: PROJECT_1,
            name: "Proyecto Archivado",
            description: null,
            lifecycleStatus: "deletion_requested",
            createdAt: new Date("2026-10-01T10:00:00Z"),
            updatedAt: new Date("2026-11-05T12:00:00Z"),
          },
        ];
      }
      return [];
    });

    const res = await service.requestProjectDeletion(SUBJECT_A, PROJECT_1);
    expect(res.kind).toBe("success");
    if (res.kind === "success") {
      expect(res.project.lifecycleStatus).toBe("deletion_requested");
    }
    expect(updateCalled).toBe(true);
  });

  // 2. Transiciones prohibidas
  it("4. Prohíbe transición de deletion_requested -> archive retornando invalid_lifecycle_transition", async () => {
    const { service, mockTx } = createProjectServiceWithMockTx((_table, op) => {
      if (op === "select_for_update") {
        return [
          {
            id: PROJECT_1,
            name: "Proyecto en Borrado",
            description: null,
            lifecycleStatus: "deletion_requested",
            archivedAt: null,
            deletionRequestedAt: new Date("2026-10-20T10:00:00Z"),
            deletedAt: null,
            createdAt: new Date("2026-10-01T10:00:00Z"),
            updatedAt: new Date("2026-10-20T10:00:00Z"),
          },
        ];
      }
      return [];
    });

    const res = await service.archiveProject(SUBJECT_A, PROJECT_1);
    expect(res.kind).toBe("invalid_lifecycle_transition");
    if (res.kind === "invalid_lifecycle_transition") {
      expect(res.currentStatus).toBe("deletion_requested");
      expect(res.targetAction).toBe("archive");
    }
    expect(mockTx.update).not.toHaveBeenCalled();
  });

  // 3. Idempotencia estricta y preservación de timestamps
  it("5. Repetición archived -> archive es idempotente y no ejecuta UPDATE en base de datos", async () => {
    const origUpdated = new Date("2026-10-15T08:00:00Z");
    const { service, mockTx } = createProjectServiceWithMockTx((_table, op) => {
      if (op === "select_for_update") {
        return [
          {
            id: PROJECT_1,
            name: "Proyecto Ya Archivado",
            description: null,
            lifecycleStatus: "archived",
            archivedAt: origUpdated,
            deletionRequestedAt: null,
            deletedAt: null,
            createdAt: new Date("2026-10-01T10:00:00Z"),
            updatedAt: origUpdated,
          },
        ];
      }
      return [];
    });

    const res = await service.archiveProject(SUBJECT_A, PROJECT_1);
    expect(res.kind).toBe("success");
    if (res.kind === "success") {
      expect(res.project.lifecycleStatus).toBe("archived");
      expect(res.project.updatedAt).toBe(origUpdated.toISOString());
    }
    expect(mockTx.update).not.toHaveBeenCalled();
  });

  it("6. Repetición deletion_requested -> request_deletion es idempotente y no ejecuta UPDATE", async () => {
    const origDeletedRequestedAt = new Date("2026-10-25T11:00:00Z");
    const { service, mockTx } = createProjectServiceWithMockTx((_table, op) => {
      if (op === "select_for_update") {
        return [
          {
            id: PROJECT_1,
            name: "Proyecto Ya Solicitado",
            description: null,
            lifecycleStatus: "deletion_requested",
            archivedAt: null,
            deletionRequestedAt: origDeletedRequestedAt,
            deletedAt: null,
            createdAt: new Date("2026-10-01T10:00:00Z"),
            updatedAt: origDeletedRequestedAt,
          },
        ];
      }
      return [];
    });

    const res = await service.requestProjectDeletion(SUBJECT_A, PROJECT_1);
    expect(res.kind).toBe("success");
    if (res.kind === "success") {
      expect(res.project.lifecycleStatus).toBe("deletion_requested");
      expect(res.project.updatedAt).toBe(origDeletedRequestedAt.toISOString());
    }
    expect(mockTx.update).not.toHaveBeenCalled();
  });

  // 5. Ownership y 6. Recurso inexistente o ajeno
  it("7. Recurso inexistente o ajeno devuelve project_not_found sin filtrar existencia", async () => {
    const { service, mockTx } = createProjectServiceWithMockTx(() => []);

    const resArchive = await service.archiveProject(SUBJECT_A, PROJECT_1);
    expect(resArchive.kind).toBe("project_not_found");

    const resDelete = await service.requestProjectDeletion(SUBJECT_B, PROJECT_1);
    expect(resDelete.kind).toBe("project_not_found");

    expect(mockTx.update).not.toHaveBeenCalled();
  });

  // 7. Estado deleted
  it("8. Proyecto en estado 'deleted' es irrecuperable y devuelve project_not_found", async () => {
    const { service, mockTx } = createProjectServiceWithMockTx((_table, op) => {
      if (op === "select_for_update") {
        return [
          {
            id: PROJECT_1,
            name: "Proyecto Eliminado Físico/Lógico",
            description: null,
            lifecycleStatus: "deleted",
            archivedAt: null,
            deletionRequestedAt: null,
            deletedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ];
      }
      return [];
    });

    const res = await service.archiveProject(SUBJECT_A, PROJECT_1);
    expect(res.kind).toBe("project_not_found");
    expect(mockTx.update).not.toHaveBeenCalled();
  });
});

describe("EVII-04-PRIVACY-03-PHASE-A2.3-S1: Servicio de Dominio de Conversaciones (Simulated Tx)", () => {
  function createConvServiceWithMockTx(
    queryHandler: (table: unknown, op: string, args: QueryHandlerArgs) => unknown
  ) {
    const executionLog: string[] = [];
    const mockTx = {
      select: vi.fn((fields: unknown) => ({
        from: vi.fn((table: unknown) => {
          const tableName = table === workspaceProjects ? "projects" : "conversations";
          return {
            where: vi.fn((whereClause: unknown) => ({
              limit: vi.fn((n: number) => {
                executionLog.push(`${tableName}:select_limit`);
                return queryHandler(table, "select_limit", { fields, whereClause, limit: n });
              }),
              for: vi.fn((lockMode: string) => {
                executionLog.push(`${tableName}:for_${lockMode}`);
                return queryHandler(table, "select_for_update", { fields, whereClause, lockMode });
              }),
            })),
          };
        }),
      })),
      update: vi.fn((table: unknown) => {
        const tableName = table === workspaceProjects ? "projects" : "conversations";
        return {
          set: vi.fn((setValues: Record<string, unknown>) => ({
            where: vi.fn((whereClause: unknown) => ({
              returning: vi.fn((returningFields: unknown) => {
                executionLog.push(`${tableName}:update`);
                return queryHandler(table, "update", { setValues, whereClause, returningFields });
              }),
            })),
          })),
        };
      }),
      delete: vi.fn(() => {
        throw new Error("VIOLATION: DELETE method must NEVER be called!");
      }),
    } as unknown as WorkspacePrivateTransaction;

    const roleRunner = async <T>(cb: (tx: WorkspacePrivateTransaction) => Promise<T>): Promise<T> => {
      return cb(mockTx);
    };

    const service = new PostgresWorkspaceConversationManagementService({
      roleRunner,
      config: {
        encryptionKey: DUMMY_KEY,
        encryptionKeyVersion: "key_v1",
      },
    });

    return { service, mockTx, executionLog };
  }

  // 8. Conversaciones Generales
  it("9. Permite archivar conversación general (scope_kind = 'general') bloqueando solo su fila", async () => {
    const { service, mockTx, executionLog } = createConvServiceWithMockTx((table, op) => {
      if (table === workspaceConversations && op === "select_limit") {
        return [
          {
            id: CONVERSATION_GEN,
            scopeKind: "general",
            projectId: null,
          },
        ];
      }
      if (table === workspaceConversations && op === "select_for_update") {
        return [
          {
            id: CONVERSATION_GEN,
            scopeKind: "general",
            projectId: null,
            lastTurnSequence: 2,
            lifecycleStatus: "active",
            archivedAt: null,
            deletionRequestedAt: null,
            deletedAt: null,
            createdAt: new Date("2026-10-10T10:00:00Z"),
            updatedAt: new Date("2026-10-10T10:00:00Z"),
          },
        ];
      }
      if (table === workspaceConversations && op === "update") {
        return [
          {
            id: CONVERSATION_GEN,
            scopeKind: "general",
            projectId: null,
            lastTurnSequence: 2,
            lifecycleStatus: "archived",
            createdAt: new Date("2026-10-10T10:00:00Z"),
            updatedAt: new Date("2026-11-05T12:00:00Z"),
          },
        ];
      }
      return [];
    });

    const res = await service.archiveConversation(SUBJECT_A, CONVERSATION_GEN);
    expect(res.kind).toBe("success");
    if (res.kind === "success") {
      expect(res.conversation.lifecycleStatus).toBe("archived");
      expect(res.conversation.scopeKind).toBe("general");
    }
    expect(executionLog.some((e) => e.startsWith("projects:"))).toBe(false);
    expect(mockTx.delete).not.toHaveBeenCalled();
  });

  // 9. Conversaciones vinculadas a proyectos y 14. Restricciones de concurrencia
  it("10. Para conversación con proyecto, bloquea primero projects FOR UPDATE y luego conversations FOR UPDATE", async () => {
    const { service, executionLog } = createConvServiceWithMockTx((table, op) => {
      if (table === workspaceConversations && op === "select_limit") {
        return [{ id: CONVERSATION_PROJ, scopeKind: "project", projectId: PROJECT_1 }];
      }
      if (table === workspaceProjects && op === "select_for_update") {
        return [{ id: PROJECT_1, lifecycleStatus: "active" }];
      }
      if (table === workspaceConversations && op === "select_for_update") {
        return [
          {
            id: CONVERSATION_PROJ,
            scopeKind: "project",
            projectId: PROJECT_1,
            lastTurnSequence: 4,
            lifecycleStatus: "active",
            archivedAt: null,
            deletionRequestedAt: null,
            deletedAt: null,
            createdAt: new Date("2026-10-10T10:00:00Z"),
            updatedAt: new Date("2026-10-10T10:00:00Z"),
          },
        ];
      }
      if (table === workspaceConversations && op === "update") {
        return [
          {
            id: CONVERSATION_PROJ,
            scopeKind: "project",
            projectId: PROJECT_1,
            lastTurnSequence: 4,
            lifecycleStatus: "archived",
            createdAt: new Date("2026-10-10T10:00:00Z"),
            updatedAt: new Date("2026-11-05T12:00:00Z"),
          },
        ];
      }
      return [];
    });

    const res = await service.archiveConversation(SUBJECT_A, CONVERSATION_PROJ);
    expect(res.kind).toBe("success");

    expect(executionLog).toEqual([
      "conversations:select_limit",
      "projects:for_update",
      "conversations:for_update",
      "conversations:update",
    ]);
  });

  // 10. Proyecto padre inactivo
  it("11. Si el proyecto padre está inactivo ('archived'), rechaza mutación con conversation_not_found sin tocar la conversación", async () => {
    const { service, mockTx, executionLog } = createConvServiceWithMockTx((table, op) => {
      if (table === workspaceConversations && op === "select_limit") {
        return [{ id: CONVERSATION_PROJ, scopeKind: "project", projectId: PROJECT_1 }];
      }
      if (table === workspaceProjects && op === "select_for_update") {
        return [{ id: PROJECT_1, lifecycleStatus: "archived" }];
      }
      return [];
    });

    const res = await service.archiveConversation(SUBJECT_A, CONVERSATION_PROJ);
    expect(res.kind).toBe("conversation_not_found");

    expect(executionLog).toEqual([
      "conversations:select_limit",
      "projects:for_update",
    ]);
    expect(mockTx.update).not.toHaveBeenCalled();
    expect(mockTx.delete).not.toHaveBeenCalled();
  });

  it("12. Si el proyecto padre está en 'deletion_requested', rechaza mutación con conversation_not_found", async () => {
    const { service, mockTx, executionLog } = createConvServiceWithMockTx((table, op) => {
      if (table === workspaceConversations && op === "select_limit") {
        return [{ id: CONVERSATION_PROJ, scopeKind: "project", projectId: PROJECT_1 }];
      }
      if (table === workspaceProjects && op === "select_for_update") {
        return [{ id: PROJECT_1, lifecycleStatus: "deletion_requested" }];
      }
      return [];
    });

    const res = await service.requestConversationDeletion(SUBJECT_A, CONVERSATION_PROJ);
    expect(res.kind).toBe("conversation_not_found");
    expect(executionLog).toEqual([
      "conversations:select_limit",
      "projects:for_update",
    ]);
    expect(mockTx.update).not.toHaveBeenCalled();
  });

  // 11. Ausencia de cascada física y 12. Ausencia de DELETE
  it("13. Transición de conversación a deletion_requested no muta proyecto padre ni ejecuta DELETE", async () => {
    const { service, mockTx, executionLog } = createConvServiceWithMockTx((table, op, args) => {
      if (table === workspaceConversations && op === "select_limit") {
        return [{ id: CONVERSATION_PROJ, scopeKind: "project", projectId: PROJECT_1 }];
      }
      if (table === workspaceProjects && op === "select_for_update") {
        return [{ id: PROJECT_1, lifecycleStatus: "active" }];
      }
      if (table === workspaceConversations && op === "select_for_update") {
        return [
          {
            id: CONVERSATION_PROJ,
            scopeKind: "project",
            projectId: PROJECT_1,
            lastTurnSequence: 1,
            lifecycleStatus: "active",
            archivedAt: null,
            deletionRequestedAt: null,
            deletedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ];
      }
      if (table === workspaceConversations && op === "update") {
        expect(table).toBe(workspaceConversations);
        expect(args.setValues?.lifecycleStatus).toBe("deletion_requested");
        return [
          {
            id: CONVERSATION_PROJ,
            scopeKind: "project",
            projectId: PROJECT_1,
            lastTurnSequence: 1,
            lifecycleStatus: "deletion_requested",
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ];
      }
      return [];
    });

    const res = await service.requestConversationDeletion(SUBJECT_A, CONVERSATION_PROJ);
    expect(res.kind).toBe("success");
    expect(executionLog.filter((e) => e === "projects:update")).toHaveLength(0);
    expect(mockTx.delete).not.toHaveBeenCalled();
  });

  // 13. Resolución de errores de dominio
  it("14. Transición inválida deletion_requested -> archive en conversación devuelve invalid_lifecycle_transition", async () => {
    const { service, mockTx } = createConvServiceWithMockTx((table, op) => {
      if (table === workspaceConversations && op === "select_limit") {
        return [{ id: CONVERSATION_GEN, scopeKind: "general", projectId: null }];
      }
      if (table === workspaceConversations && op === "select_for_update") {
        return [
          {
            id: CONVERSATION_GEN,
            scopeKind: "general",
            projectId: null,
            lastTurnSequence: 0,
            lifecycleStatus: "deletion_requested",
            archivedAt: null,
            deletionRequestedAt: new Date(),
            deletedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ];
      }
      return [];
    });

    const res = await service.archiveConversation(SUBJECT_A, CONVERSATION_GEN);
    expect(res.kind).toBe("invalid_lifecycle_transition");
    if (res.kind === "invalid_lifecycle_transition") {
      expect(res.currentStatus).toBe("deletion_requested");
      expect(res.targetAction).toBe("archive");
    }
    expect(mockTx.update).not.toHaveBeenCalled();
  });
});
