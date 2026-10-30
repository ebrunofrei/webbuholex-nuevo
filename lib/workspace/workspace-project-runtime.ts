import "server-only";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import {
  getWorkspacePrivateDatabase,
  getHermesControlDatabase,
} from "@/database/client";
import {
  readWorkspacePrivateDatabaseConfig,
  readHermesControlDatabaseConfig,
} from "@/database/config";
import {
  withWorkspacePrivateRole,
  withHermesControlRole,
  type WorkspacePrivateRoleDatabaseScope,
  type WorkspacePrivateTransaction,
  type HermesControlTransaction,
} from "@/database/roles";
import {
  PostgresHermesSubjectRepository,
  type HermesSubjectRepository,
  type HermesControlRoleRunner,
} from "@/lib/hermes/control/hermes-subject-repository";
import {
  PostgresWorkspaceProjectManagementService,
  type WorkspaceProjectManagementService,
  type WorkspacePrivateRoleRunner,
} from "./workspace-project-management-service";

export interface WorkspaceProjectManagementRuntime {
  readonly projectService: WorkspaceProjectManagementService;
  readonly subjectRepository: HermesSubjectRepository;
}

export interface WorkspaceProjectRuntimeDependencies {
  readonly hermesDb?: PostgresJsDatabase<typeof schema> | undefined;
  readonly workspacePrivateDb?: WorkspacePrivateRoleDatabaseScope | undefined;
  readonly getHermesControlDatabase?: (() => PostgresJsDatabase<typeof schema>) | undefined;
  readonly getWorkspacePrivateDatabase?: (() => WorkspacePrivateRoleDatabaseScope) | undefined;
  readonly workspacePrivateRoleRunner?: WorkspacePrivateRoleRunner | undefined;
  readonly projectService?: WorkspaceProjectManagementService | undefined;
  readonly subjectRepository?: HermesSubjectRepository | undefined;
}

export function createWorkspaceProjectManagementRuntime(
  dependencies: WorkspaceProjectRuntimeDependencies = {},
  env: NodeJS.ProcessEnv = process.env
): WorkspaceProjectManagementRuntime {
  let projectService = dependencies.projectService;
  if (!projectService) {
    let roleRunner = dependencies.workspacePrivateRoleRunner;
    if (!roleRunner) {
      let privateDb = dependencies.workspacePrivateDb;
      if (!privateDb) {
        if (dependencies.getWorkspacePrivateDatabase) {
          privateDb = dependencies.getWorkspacePrivateDatabase();
        } else {
          privateDb = getWorkspacePrivateDatabase(
            readWorkspacePrivateDatabaseConfig(env)
          );
        }
      }
      const safePrivateDb = privateDb;
      roleRunner = async <T>(
        callback: (tx: WorkspacePrivateTransaction) => Promise<T>
      ): Promise<T> => {
        return withWorkspacePrivateRole(safePrivateDb, callback);
      };
    }

    projectService = new PostgresWorkspaceProjectManagementService({
      roleRunner,
    });
  }

  let memoizedRunner: HermesControlRoleRunner | undefined;
  const getRoleRunner = (): HermesControlRoleRunner => {
    if (!memoizedRunner) {
      const hermesDb =
        dependencies.hermesDb ??
        (dependencies.getHermesControlDatabase
          ? dependencies.getHermesControlDatabase()
          : getHermesControlDatabase(readHermesControlDatabaseConfig(env)));

      memoizedRunner = async <T>(
        callback: (tx: HermesControlTransaction) => Promise<T>
      ): Promise<T> => {
        return withHermesControlRole(hermesDb, callback);
      };
    }
    return memoizedRunner;
  };

  const subjectRepository =
    dependencies.subjectRepository ??
    new PostgresHermesSubjectRepository({
      roleRunner: getRoleRunner(),
    });

  return {
    projectService,
    subjectRepository,
  };
}
