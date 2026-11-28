import "server-only";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import {
  getWorkspaceCoordinatorDatabase,
  getHermesControlDatabase,
  getWorkspacePrivateDatabase,
} from "@/database/client";
import {
  readWorkspaceCoordinatorDatabaseConfig,
  readHermesControlDatabaseConfig,
  readWorkspacePrivateDatabaseConfig,
} from "@/database/config";
import {
  withHermesControlRole,
  withWorkspacePrivateRole,
  type HermesControlTransaction,
  type WorkspaceCoordinatorRoleDatabaseScope,
  type WorkspacePrivateRoleDatabaseScope,
  type WorkspacePrivateTransaction,
} from "@/database/roles";
import {
  PostgresWorkspaceCrossSchemaCoordinator,
  type WorkspaceCrossSchemaTransactionCoordinator,
} from "./workspace-cross-schema-coordinator";
import { PostgresWorkspaceTx1Service } from "./workspace-tx1-service";
import { PostgresWorkspaceTx2Service } from "./workspace-tx2-service";
import { PostgresWorkspaceTx3Service } from "./workspace-tx3-service";
import { PostgresWorkspaceConversationOrchestrator } from "./workspace-conversation-orchestrator";
import {
  SimulatedWorkspaceConversationProvider,
  type SimulatedWorkspaceConversationProviderOptions,
} from "./simulated-workspace-conversation-provider";
import type { WorkspaceConversationProviderPort } from "./workspace-tx2-types";
import {
  OpenAIWorkspaceConversationAdapter,
  isOpenAIWorkspaceConversationAdapter,
} from "./adapters/openai-workspace-conversation-adapter";
import {
  readOpenAIWorkspaceConversationConfig,
  type OpenAIWorkspaceConversationConfig,
} from "./adapters/openai-workspace-conversation-config";
import {
  PostgresHermesSubjectRepository,
  type HermesSubjectRepository,
  type HermesControlRoleRunner,
} from "@/lib/hermes/control/hermes-subject-repository";
import {
  PostgresHermesProviderBoundaryCoordinator,
  type HermesProviderBoundaryLimits,
} from "@/lib/hermes/control/hermes-provider-boundary-coordinator";
import { PostgresHermesQuotaCoordinator } from "@/lib/hermes/control/hermes-quota-coordinator";
import {
  readWorkspaceConversationConfig,
  readWorkspaceConversationManagementConfig,
  resolveWorkspaceConversationProviderPolicy,
  parseWorkspaceConversationKillSwitch,
  WorkspaceConversationConfigError,
  type WorkspaceConversationConfig,
} from "./workspace-conversation-config";
import type {
  WorkspaceConversationContextLimits,
  WorkspaceConversationOrchestratorResult,
} from "./workspace-conversation-orchestrator-types";
import {
  PostgresWorkspaceConversationManagementService,
  type WorkspaceConversationManagementService,
  type WorkspacePrivateRoleRunner,
} from "./workspace-conversation-management-service";
import type { JurisprudencePublicEvidencePort } from "@/types/jurisprudence-evidence";

export interface WorkspaceConversationOrchestratorPort {
  processConversationMessage(
    subjectId: string,
    rawInput: unknown
  ): Promise<WorkspaceConversationOrchestratorResult>;
}

export interface WorkspaceConversationRuntime {
  readonly orchestrator: WorkspaceConversationOrchestratorPort;
  readonly subjectRepository: HermesSubjectRepository;
  readonly simulatedProvider: SimulatedWorkspaceConversationProvider;
  readonly providerPort?: WorkspaceConversationProviderPort | undefined;
  readonly openaiAdapter?: OpenAIWorkspaceConversationAdapter | undefined;
  readonly managementService?: WorkspaceConversationManagementService | undefined;
  readonly evidencePort?: JurisprudencePublicEvidencePort | undefined;
}

export interface WorkspaceConversationManagementRuntime {
  readonly managementService: WorkspaceConversationManagementService;
  readonly subjectRepository: HermesSubjectRepository;
}

export interface WorkspaceConversationRuntimeDependencies {
  readonly coordinatorDb?: WorkspaceCoordinatorRoleDatabaseScope | undefined;
  readonly hermesDb?: PostgresJsDatabase<typeof schema> | undefined;
  readonly workspacePrivateDb?: WorkspacePrivateRoleDatabaseScope | undefined;
  readonly getCoordinatorDatabase?: (() => WorkspaceCoordinatorRoleDatabaseScope) | undefined;
  readonly getHermesControlDatabase?: (() => PostgresJsDatabase<typeof schema>) | undefined;
  readonly getWorkspacePrivateDatabase?: (() => WorkspacePrivateRoleDatabaseScope) | undefined;
  readonly workspacePrivateRoleRunner?: WorkspacePrivateRoleRunner | undefined;
  readonly coordinator?: WorkspaceCrossSchemaTransactionCoordinator | undefined;
  readonly tx1Service?: PostgresWorkspaceTx1Service | undefined;
  readonly tx2Service?: PostgresWorkspaceTx2Service | undefined;
  readonly tx3Service?: PostgresWorkspaceTx3Service | undefined;
  readonly orchestrator?: WorkspaceConversationOrchestratorPort | undefined;
  readonly subjectRepository?: HermesSubjectRepository | undefined;
  readonly simulatedProvider?: SimulatedWorkspaceConversationProvider | undefined;
  readonly providerPort?: WorkspaceConversationProviderPort | undefined;
  readonly openaiAdapter?: OpenAIWorkspaceConversationAdapter | undefined;
  readonly openaiConfig?: OpenAIWorkspaceConversationConfig | undefined;
  readonly managementService?: WorkspaceConversationManagementService | undefined;
  readonly providerOptions?: SimulatedWorkspaceConversationProviderOptions | undefined;
  readonly config?: WorkspaceConversationConfig | undefined;
  readonly encryptionKey?: Buffer | undefined;
  readonly encryptionKeyVersion?: string | undefined;
  readonly fingerprintSecret?: string | undefined;
  readonly tokenSecret?: string | undefined;
  readonly limits?: HermesProviderBoundaryLimits | undefined;
  readonly contextLimits?: WorkspaceConversationContextLimits | undefined;
  readonly now?: (() => Date) | undefined;
  readonly env?: Partial<NodeJS.ProcessEnv> | undefined;
  readonly evidencePort?: JurisprudencePublicEvidencePort | undefined;
  readonly evidenceAdapter?: JurisprudencePublicEvidencePort | undefined;
}

export function createWorkspaceConversationRuntime(
  dependencies: WorkspaceConversationRuntimeDependencies = {}
): WorkspaceConversationRuntime {
  const env = dependencies.env ?? process.env;

  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const appEnv = env.APP_ENV?.trim().toLowerCase();
  const vercelEnv = env.VERCEL_ENV?.trim().toLowerCase();

  const isDeployedPublic =
    nodeEnv === "production" ||
    appEnv === "production" ||
    appEnv === "staging" ||
    appEnv === "preview" ||
    vercelEnv === "production" ||
    vercelEnv === "preview";

  if (isDeployedPublic) {
    if (dependencies.simulatedProvider || dependencies.providerOptions) {
      throw new WorkspaceConversationConfigError(
        "simulated_provider_prohibited_in_deployed_environment: Simulated provider injection is strictly forbidden in production and staging environments"
      );
    }
    if (dependencies.providerPort) {
      throw new WorkspaceConversationConfigError(
        "provider_port_injection_prohibited_in_deployed_environment: External providerPort injection is strictly forbidden in deployed production and staging environments. Closed composition required."
      );
    }
    if (dependencies.openaiAdapter) {
      throw new WorkspaceConversationConfigError(
        "openai_adapter_injection_prohibited_in_deployed_environment: External openaiAdapter injection is strictly forbidden in deployed production and staging environments. Closed composition required."
      );
    }
    if (dependencies.openaiConfig) {
      throw new WorkspaceConversationConfigError(
        "openai_config_injection_prohibited_in_deployed_environment: External openaiConfig injection is strictly forbidden in deployed production and staging environments. Authoritative environment configuration required."
      );
    }
    if (dependencies.orchestrator || dependencies.tx2Service) {
      throw new WorkspaceConversationConfigError(
        "internal_service_injection_prohibited_in_deployed_environment: Direct orchestrator or tx2Service injection is forbidden in production and staging environments"
      );
    }
    resolveWorkspaceConversationProviderPolicy(env);
  }

  const isTestIsolatedInjection =
    (nodeEnv === "test" || appEnv === "test") &&
    Boolean(
      dependencies.orchestrator ||
      dependencies.simulatedProvider ||
      dependencies.tx2Service
    );

  resolveWorkspaceConversationProviderPolicy(env, { isTestIsolatedInjection });

  // 1. Resolve configuration (or read from environment)
  let config: WorkspaceConversationConfig | undefined = dependencies.config;
  if (!config) {
    if (
      dependencies.encryptionKey &&
      dependencies.encryptionKeyVersion &&
      dependencies.fingerprintSecret &&
      dependencies.tokenSecret &&
      dependencies.limits
    ) {
      const policy = resolveWorkspaceConversationProviderPolicy(env, { isTestIsolatedInjection });
      const killSwitch = parseWorkspaceConversationKillSwitch(
        env.WORKSPACE_CONVERSATION_KILL_SWITCH
      );
      config = {
        encryptionKey: dependencies.encryptionKey,
        encryptionKeyVersion: dependencies.encryptionKeyVersion,
        fingerprintSecret: dependencies.fingerprintSecret,
        tokenSecret: dependencies.tokenSecret,
        limits: dependencies.limits,
        providerKind: policy.providerKind,
        killSwitch,
      };
    } else {
      config = readWorkspaceConversationConfig(env, { isTestIsolatedInjection });
    }
  }

  const resolvedConfig = config;
  const encryptionKey = dependencies.encryptionKey ?? resolvedConfig.encryptionKey;
  const encryptionKeyVersion =
    dependencies.encryptionKeyVersion ?? resolvedConfig.encryptionKeyVersion;
  const fingerprintSecret =
    dependencies.fingerprintSecret ?? resolvedConfig.fingerprintSecret;
  const tokenSecret = dependencies.tokenSecret ?? resolvedConfig.tokenSecret;
  const limits = dependencies.limits ?? resolvedConfig.limits;
  const now = dependencies.now;

  // 2. Resolve Coordinator DB and Coordinator
  const coordinatorDb =
    dependencies.coordinatorDb ??
    (dependencies.getCoordinatorDatabase
      ? dependencies.getCoordinatorDatabase()
      : getWorkspaceCoordinatorDatabase(
        readWorkspaceCoordinatorDatabaseConfig(env)
      ));
  let coordinator = dependencies.coordinator;
  if (!coordinator) {
    coordinator = new PostgresWorkspaceCrossSchemaCoordinator(coordinatorDb);
  }

  // 3. Resolve Hermes DB and Role Runner for Hermes Control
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

  // 4. Resolve Hermes Subject Repository
  const subjectRepository =
    dependencies.subjectRepository ??
    new PostgresHermesSubjectRepository({ roleRunner: getRoleRunner() });

  // 5. Build or resolve Orchestrator
  let orchestrator = dependencies.orchestrator;
  let simulatedProvider = dependencies.simulatedProvider;
  let openaiAdapter = dependencies.openaiAdapter;
  let providerPort = dependencies.providerPort;

  // Fail-closed physical runtime activation gate
  const enableEvidenceRequested =
    env.WORKSPACE_CONVERSATION_ENABLE_EVIDENCE !== undefined &&
    env.WORKSPACE_CONVERSATION_ENABLE_EVIDENCE.trim().toLowerCase() === "true";

  if (enableEvidenceRequested) {
    throw new WorkspaceConversationConfigError(
      "jurisprudence_evidence_activation_blocked: Evidence bridge runtime activation is blocked pending physical database timeout and pool acquisition governance"
    );
  }

  const evidencePort = dependencies.evidencePort ?? dependencies.evidenceAdapter;

  if (!orchestrator) {
    const tx1Service =
      dependencies.tx1Service ??
      new PostgresWorkspaceTx1Service({
        coordinator,
        encryptionKey,
        encryptionKeyVersion,
        fingerprintSecret,
        ...(now !== undefined ? { now } : {}),
      });

    if (!simulatedProvider) {
      simulatedProvider = new SimulatedWorkspaceConversationProvider(
        dependencies.providerOptions
      );
    }

    if (!providerPort) {
      if (resolvedConfig.providerKind === "openai") {
        if (!openaiAdapter) {
          const openAiConfig =
            dependencies.openaiConfig ??
            readOpenAIWorkspaceConversationConfig(env);
          openaiAdapter = new OpenAIWorkspaceConversationAdapter(openAiConfig);
        }
        providerPort = openaiAdapter;
      } else {
        providerPort = simulatedProvider;
      }
    } else if (
      (isOpenAIWorkspaceConversationAdapter(providerPort) ||
        providerPort instanceof OpenAIWorkspaceConversationAdapter) &&
      !openaiAdapter
    ) {
      openaiAdapter = providerPort as OpenAIWorkspaceConversationAdapter;
    } else if (
      providerPort instanceof SimulatedWorkspaceConversationProvider &&
      !dependencies.simulatedProvider
    ) {
      simulatedProvider = providerPort;
    }

    if (isDeployedPublic) {
      const isAuthorizedInstance =
        isOpenAIWorkspaceConversationAdapter(providerPort) ||
        providerPort instanceof OpenAIWorkspaceConversationAdapter;
      if (!isAuthorizedInstance) {
        throw new WorkspaceConversationConfigError(
          "unauthorized_tx2_provider_instance_in_deployed_environment: TX2 must strictly use an authorized OpenAIWorkspaceConversationAdapter in deployed environments"
        );
      }
    }

    let tx2Service = dependencies.tx2Service;
    if (!tx2Service) {
      const roleRunner = getRoleRunner();
      const boundaryCoordinator = new PostgresHermesProviderBoundaryCoordinator({
        roleRunner,
        ...(now !== undefined ? { now } : {}),
      });
      const quotaCoordinator = new PostgresHermesQuotaCoordinator({
        roleRunner,
        ...(now !== undefined ? { now } : {}),
      });

      tx2Service = new PostgresWorkspaceTx2Service({
        coordinator,
        roleRunner,
        boundaryCoordinator,
        quotaCoordinator,
        providerPort,
        limits,
        tokenSecret,
        ...(now !== undefined ? { now } : {}),
      });
    }

    const tx3Service =
      dependencies.tx3Service ??
      new PostgresWorkspaceTx3Service({
        coordinator,
        encryptionKey,
        encryptionKeyVersion,
        tokenSecret,
        ...(now !== undefined ? { now } : {}),
      });

    orchestrator = new PostgresWorkspaceConversationOrchestrator({
      tx1Service,
      tx2Service,
      tx3Service,
      coordinator,
      encryptionKey,
      encryptionKeyVersion,
      isKillSwitchActive: () => resolvedConfig.killSwitch,
      ...(evidencePort !== undefined ? { evidencePort } : {}),
      ...(dependencies.contextLimits !== undefined
        ? { contextLimits: dependencies.contextLimits }
        : {}),
      ...(now !== undefined ? { now } : {}),
    });
  } else if (!simulatedProvider) {
    simulatedProvider = new SimulatedWorkspaceConversationProvider(
      dependencies.providerOptions
    );
  }

  let memoizedManagementService: WorkspaceConversationManagementService | undefined =
    dependencies.managementService;

  const resolveManagementService = (): WorkspaceConversationManagementService => {
    if (!memoizedManagementService) {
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
        roleRunner = async <T>(
          callback: (tx: WorkspacePrivateTransaction) => Promise<T>
        ): Promise<T> => {
          return withWorkspacePrivateRole(privateDb, callback);
        };
      }
      memoizedManagementService =
        new PostgresWorkspaceConversationManagementService({
          roleRunner,
          config: {
            encryptionKey,
            encryptionKeyVersion,
          },
        });
    }
    return memoizedManagementService;
  };

  return {
    orchestrator,
    subjectRepository,
    simulatedProvider,
    ...(providerPort !== undefined ? { providerPort } : {}),
    ...(openaiAdapter !== undefined ? { openaiAdapter } : {}),
    ...(evidencePort !== undefined ? { evidencePort } : {}),
    get managementService(): WorkspaceConversationManagementService {
      return resolveManagementService();
    },
  };
}

export function createWorkspaceConversationManagementRuntime(
  dependencies: WorkspaceConversationRuntimeDependencies = {}
): WorkspaceConversationManagementRuntime {
  const env = dependencies.env ?? process.env;

  let encryptionKey = dependencies.encryptionKey;
  let encryptionKeyVersion = dependencies.encryptionKeyVersion;

  if (!encryptionKey || !encryptionKeyVersion) {
    if (dependencies.config) {
      encryptionKey = dependencies.config.encryptionKey;
      encryptionKeyVersion = dependencies.config.encryptionKeyVersion;
    } else {
      const mgmtConfig = readWorkspaceConversationManagementConfig(env);
      encryptionKey = mgmtConfig.encryptionKey;
      encryptionKeyVersion = mgmtConfig.encryptionKeyVersion;
    }
  }

  let managementService = dependencies.managementService;
  if (!managementService) {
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
      roleRunner = async <T>(
        callback: (tx: WorkspacePrivateTransaction) => Promise<T>
      ): Promise<T> => {
        return withWorkspacePrivateRole(privateDb, callback);
      };
    }

    managementService = new PostgresWorkspaceConversationManagementService({
      roleRunner,
      config: {
        encryptionKey,
        encryptionKeyVersion,
      },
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
    managementService,
    subjectRepository,
  };
}
