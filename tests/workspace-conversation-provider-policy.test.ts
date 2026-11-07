import { describe, expect, it } from "vitest";
import {
  readWorkspaceConversationConfig,
  readWorkspaceConversationManagementConfig,
  resolveWorkspaceConversationProviderPolicy,
  resolveWorkspaceDeploymentEnvironment,
  isWorkspaceConversationConfigured,
  WorkspaceConversationConfigError,
  MANDATORY_WORKSPACE_DATABASE_URL_KEYS,
  validateSimulatedLoopbackDatabaseUrls,
} from "@/lib/workspace/workspace-conversation-config";
import {
  createWorkspaceConversationRuntime,
  createWorkspaceConversationManagementRuntime,
} from "@/lib/workspace/workspace-conversation-runtime";
import {
  SimulatedWorkspaceConversationProvider,
  SIMULATED_WORKSPACE_RESPONSE_MARKER,
} from "@/lib/workspace/simulated-workspace-conversation-provider";
import { workspaceAssistantResponseContentSchema } from "@/lib/workspace/workspace-tx3-types";
import type { WorkspacePrivateRoleRunner } from "@/lib/workspace/workspace-conversation-management-service";

const VALID_KEY_HEX =
  "331d55a7c2954c05b255d871d709c7b357f09f1395aec2f085ba3f29919c8fb3";
const VALID_SECRET =
  "6909b24ba1614e3bcbac0fcb1f994e5de03b5f51bded55100f69b61f0ad28118";

function createBaseEnv(
  overrides: Record<string, string | undefined> = {}
): Record<string, string | undefined> {
  return {
    WORKSPACE_MESSAGE_ENCRYPTION_KEY: VALID_KEY_HEX,
    WORKSPACE_MESSAGE_KEY_VERSION: "v1",
    WORKSPACE_FINGERPRINT_SECRET: VALID_SECRET,
    WORKSPACE_TOKEN_SECRET: VALID_SECRET,
    DATABASE_WORKSPACE_COORDINATOR_URL:
      "postgresql://workspace_coordinator_login:secret@127.0.0.1:54335/misharudev_workspace_dev",
    DATABASE_HERMES_CONTROL_URL:
      "postgresql://hermes_control_login:secret@127.0.0.1:54335/misharudev_workspace_dev",
    DATABASE_WORKSPACE_PRIVATE_URL:
      "postgresql://workspace_private_login:secret@127.0.0.1:54335/misharudev_workspace_dev",
    ...overrides,
  };
}

describe("EVII-04-LOCAL-WORKSPACE-CONVERSATIONS-D6-B2-FIX: Hardened Provider Policy Suite", () => {
  // -------------------------------------------------------------------------
  // SECTION III: URL HARDENING & MANDATORY LOOPBACK CONNECTIONS
  // -------------------------------------------------------------------------

  it("1. missing DATABASE_WORKSPACE_COORDINATOR_URL fails closed in simulated local development", () => {
    const env = createBaseEnv({
      NODE_ENV: "development",
      WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      DATABASE_WORKSPACE_COORDINATOR_URL: undefined,
    });

    expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
      WorkspaceConversationConfigError
    );
    expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
      /missing_required_database_url.*DATABASE_WORKSPACE_COORDINATOR_URL/
    );
  });

  it("2. missing DATABASE_HERMES_CONTROL_URL fails closed in simulated local development", () => {
    const env = createBaseEnv({
      NODE_ENV: "development",
      WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      DATABASE_HERMES_CONTROL_URL: undefined,
    });

    expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
      WorkspaceConversationConfigError
    );
    expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
      /missing_required_database_url.*DATABASE_HERMES_CONTROL_URL/
    );
  });

  it("3. missing DATABASE_WORKSPACE_PRIVATE_URL fails closed in simulated local development", () => {
    const env = createBaseEnv({
      NODE_ENV: "development",
      WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      DATABASE_WORKSPACE_PRIVATE_URL: undefined,
    });

    expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
      WorkspaceConversationConfigError
    );
    expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
      /missing_required_database_url.*DATABASE_WORKSPACE_PRIVATE_URL/
    );
  });

  it("4. empty or whitespace database URL is strictly rejected", () => {
    for (const key of MANDATORY_WORKSPACE_DATABASE_URL_KEYS) {
      const env = createBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        [key]: "   ",
      });

      expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
        WorkspaceConversationConfigError
      );
      expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
        new RegExp(`missing_required_database_url.*${key}`)
      );
    }
  });

  it("5. malformed database connection string fails closed without exposing credentials", () => {
    const env = createBaseEnv({
      NODE_ENV: "development",
      WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      DATABASE_HERMES_CONTROL_URL: "invalid_not_a_url_string",
    });

    expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
      WorkspaceConversationConfigError
    );
    expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
      /malformed_database_url.*DATABASE_HERMES_CONTROL_URL/
    );
    expect(() => resolveWorkspaceConversationProviderPolicy(env)).not.toThrow(
      /secret/
    );
  });

  it("6. database URL with disallowed protocol fails closed", () => {
    const disallowedProtocols = [
      "mysql://user:pass@127.0.0.1:3306/db",
      "http://127.0.0.1:5432/db",
      "https://127.0.0.1:5432/db",
      "mongodb://127.0.0.1:27017/db",
      "sqlite://127.0.0.1/db",
    ];

    for (const badUrl of disallowedProtocols) {
      const env = createBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        DATABASE_WORKSPACE_COORDINATOR_URL: badUrl,
      });

      expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
        WorkspaceConversationConfigError
      );
      expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
        /invalid_database_url_protocol.*must use postgres: or postgresql: protocol/
      );
    }
  });

  it("7. two loopback connections and one remote connection strictly fails closed", () => {
    const env = createBaseEnv({
      NODE_ENV: "development",
      WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      DATABASE_WORKSPACE_COORDINATOR_URL:
        "postgresql://coordinator:secret@127.0.0.1:54335/db",
      DATABASE_HERMES_CONTROL_URL:
        "postgresql://hermes:secret@localhost:54335/db",
      DATABASE_WORKSPACE_PRIVATE_URL:
        "postgresql://private_login:secret@aws-0-sa-east-1.pooler.supabase.com:5432/remote_db",
    });

    expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
      WorkspaceConversationConfigError
    );
    expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
      /simulated_provider_requires_local_loopback.*DATABASE_WORKSPACE_PRIVATE_URL.*host is not a local loopback interface/
    );
    // Credentials and full URL must never be leaked:
    expect(() => resolveWorkspaceConversationProviderPolicy(env)).not.toThrow(
      /secret/
    );
    expect(() => resolveWorkspaceConversationProviderPolicy(env)).not.toThrow(
      /remote_db/
    );
  });

  it("8. all three loopback connections valid: succeeds and authorizes simulated local provider", () => {
    const env = createBaseEnv({
      NODE_ENV: "development",
      WORKSPACE_CONVERSATION_PROVIDER: "simulated",
    });

    const policy = resolveWorkspaceConversationProviderPolicy(env);
    expect(policy.environment).toBe("development");
    expect(policy.providerKind).toBe("simulated");

    const config = readWorkspaceConversationConfig(env);
    expect(config.providerKind).toBe("simulated");
    expect(isWorkspaceConversationConfigured(env)).toBe(true);

    const runtime = createWorkspaceConversationRuntime({ env });
    expect(runtime.simulatedProvider).toBeInstanceOf(
      SimulatedWorkspaceConversationProvider
    );
  });

  it("9. IPv4 127.0.0.1 is recognized across all three database connections", () => {
    const env = createBaseEnv({
      NODE_ENV: "development",
      WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      DATABASE_WORKSPACE_COORDINATOR_URL:
        "postgresql://coord:pass@127.0.0.1:54335/dev_db",
      DATABASE_HERMES_CONTROL_URL:
        "postgresql://hermes:pass@127.0.0.1:54335/dev_db",
      DATABASE_WORKSPACE_PRIVATE_URL:
        "postgresql://priv:pass@127.0.0.1:54335/dev_db",
    });

    expect(() => validateSimulatedLoopbackDatabaseUrls(env)).not.toThrow();
    const policy = resolveWorkspaceConversationProviderPolicy(env);
    expect(policy.environment).toBe("development");
    expect(policy.providerKind).toBe("simulated");
  });

  it("10. host localhost is recognized across all three database connections", () => {
    const env = createBaseEnv({
      NODE_ENV: "development",
      WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      DATABASE_WORKSPACE_COORDINATOR_URL:
        "postgresql://coord:pass@localhost:54335/dev_db",
      DATABASE_HERMES_CONTROL_URL:
        "postgresql://hermes:pass@localhost:54335/dev_db",
      DATABASE_WORKSPACE_PRIVATE_URL:
        "postgresql://priv:pass@localhost:54335/dev_db",
    });

    expect(() => validateSimulatedLoopbackDatabaseUrls(env)).not.toThrow();
    const policy = resolveWorkspaceConversationProviderPolicy(env);
    expect(policy.environment).toBe("development");
    expect(policy.providerKind).toBe("simulated");
  });

  it("11. IPv6 ::1 (bracketed [::1]) is recognized across all three database connections", () => {
    const env = createBaseEnv({
      NODE_ENV: "development",
      WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      DATABASE_WORKSPACE_COORDINATOR_URL:
        "postgresql://coord:pass@[::1]:54335/dev_db",
      DATABASE_HERMES_CONTROL_URL:
        "postgresql://hermes:pass@[::1]:54335/dev_db",
      DATABASE_WORKSPACE_PRIVATE_URL:
        "postgresql://priv:pass@[::1]:54335/dev_db",
    });

    expect(() => validateSimulatedLoopbackDatabaseUrls(env)).not.toThrow();
    const policy = resolveWorkspaceConversationProviderPolicy(env);
    expect(policy.environment).toBe("development");
    expect(policy.providerKind).toBe("simulated");
  });

  // -------------------------------------------------------------------------
  // SECTION IV: POSITIVE ENVIRONMENT RECOGNITION & FAIL-CLOSED GATES
  // -------------------------------------------------------------------------

  it("12. absent or unknown NODE_ENV fails closed immediately", () => {
    const missingNodeEnv = createBaseEnv({
      NODE_ENV: undefined,
      WORKSPACE_CONVERSATION_PROVIDER: "simulated",
    });

    expect(() => resolveWorkspaceDeploymentEnvironment(missingNodeEnv)).toThrow(
      WorkspaceConversationConfigError
    );
    expect(() => resolveWorkspaceDeploymentEnvironment(missingNodeEnv)).toThrow(
      /unrecognized_deployment_environment/
    );
    expect(() => resolveWorkspaceConversationProviderPolicy(missingNodeEnv)).toThrow(
      WorkspaceConversationConfigError
    );

    const unknownNodeEnv = createBaseEnv({
      NODE_ENV: "sandbox_dev",
      WORKSPACE_CONVERSATION_PROVIDER: "simulated",
    });

    expect(() => resolveWorkspaceDeploymentEnvironment(unknownNodeEnv)).toThrow(
      WorkspaceConversationConfigError
    );
    expect(() => resolveWorkspaceDeploymentEnvironment(unknownNodeEnv)).toThrow(
      /unknown_environment_configuration.*unrecognized NODE_ENV 'sandbox_dev'/
    );
    expect(() => resolveWorkspaceConversationProviderPolicy(unknownNodeEnv)).toThrow(
      WorkspaceConversationConfigError
    );
  });

  it("13. unknown APP_ENV fails closed immediately", () => {
    const unknownAppEnvs = ["qa", "custom", "staging_preview", "preproduction"];

    for (const badAppEnv of unknownAppEnvs) {
      const env = createBaseEnv({
        NODE_ENV: "development",
        APP_ENV: badAppEnv,
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      });

      expect(() => resolveWorkspaceDeploymentEnvironment(env)).toThrow(
        WorkspaceConversationConfigError
      );
      expect(() => resolveWorkspaceDeploymentEnvironment(env)).toThrow(
        new RegExp(`unknown_environment_configuration.*unrecognized APP_ENV '${badAppEnv}'`)
      );
      expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
        WorkspaceConversationConfigError
      );
    }
  });

  it("14. contradictory cloud and deployment markers strictly fail closed", () => {
    const contradictoryCases = [
      {
        name: "NODE_ENV=development with VERCEL=1",
        env: createBaseEnv({
          NODE_ENV: "development",
          WORKSPACE_CONVERSATION_PROVIDER: "simulated",
          VERCEL: "1",
        }),
      },
      {
        name: "NODE_ENV=development with VERCEL_ENV=production",
        env: createBaseEnv({
          NODE_ENV: "development",
          WORKSPACE_CONVERSATION_PROVIDER: "simulated",
          VERCEL_ENV: "production",
        }),
      },
      {
        name: "NODE_ENV=development with VERCEL_ENV=preview",
        env: createBaseEnv({
          NODE_ENV: "development",
          WORKSPACE_CONVERSATION_PROVIDER: "simulated",
          VERCEL_ENV: "preview",
        }),
      },
      {
        name: "NODE_ENV=development with AWS_LAMBDA_FUNCTION_NAME",
        env: createBaseEnv({
          NODE_ENV: "development",
          WORKSPACE_CONVERSATION_PROVIDER: "simulated",
          AWS_LAMBDA_FUNCTION_NAME: "hermes-workspace-function",
        }),
      },
      {
        name: "APP_ENV=production with NODE_ENV=development",
        env: createBaseEnv({
          APP_ENV: "production",
          NODE_ENV: "development",
        }),
      },
      {
        name: "APP_ENV=staging with NODE_ENV=production",
        env: createBaseEnv({
          APP_ENV: "staging",
          NODE_ENV: "production",
        }),
      },
      {
        name: "VERCEL_ENV=production with APP_ENV=staging",
        env: createBaseEnv({
          VERCEL_ENV: "production",
          APP_ENV: "staging",
        }),
      },
    ];

    for (const testCase of contradictoryCases) {
      expect(
        () => resolveWorkspaceConversationProviderPolicy(testCase.env),
        `Failed for ${testCase.name}`
      ).toThrow(WorkspaceConversationConfigError);
    }
  });

  it("15. NODE_ENV=production with simulated provider selection strictly fails closed", () => {
    const prodSimulatedEnvs = [
      createBaseEnv({
        NODE_ENV: "production",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      }),
      createBaseEnv({
        APP_ENV: "production",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      }),
      createBaseEnv({
        VERCEL_ENV: "production",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      }),
    ];

    for (const env of prodSimulatedEnvs) {
      expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
        WorkspaceConversationConfigError
      );
      expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
        /simulated_provider_prohibited_in_production/
      );
      expect(() => createWorkspaceConversationRuntime({ env })).toThrow(
        WorkspaceConversationConfigError
      );
    }
  });

  it("16. VERCEL_ENV=preview (staging) with simulated provider selection strictly fails closed", () => {
    const stagingSimulatedEnvs = [
      createBaseEnv({
        VERCEL_ENV: "preview",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      }),
      createBaseEnv({
        APP_ENV: "staging",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      }),
    ];

    for (const env of stagingSimulatedEnvs) {
      expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
        WorkspaceConversationConfigError
      );
      expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
        /simulated_provider_prohibited_in_staging/
      );
      expect(() => createWorkspaceConversationRuntime({ env })).toThrow(
        WorkspaceConversationConfigError
      );
    }
  });

  it("17. isolated test dependency injection functions strictly in test mode and cannot breach deployed runtime", () => {
    const testEnv = createBaseEnv({
      NODE_ENV: "test",
    });

    const customProvider = new SimulatedWorkspaceConversationProvider({
      responseText: "Respuesta de test unitario aislado",
    });

    const runtime = createWorkspaceConversationRuntime({
      env: testEnv,
      simulatedProvider: customProvider,
    });

    expect(runtime.simulatedProvider).toBe(customProvider);

    // Attempting to inject the simulated provider in production must be aggressively rejected:
    const prodEnv = createBaseEnv({
      NODE_ENV: "production",
    });

    expect(() =>
      createWorkspaceConversationRuntime({
        env: prodEnv,
        simulatedProvider: customProvider,
      })
    ).toThrow(
      /Simulated provider injection is strictly forbidden in production and staging environments/
    );

    // Attempting to inject in staging must also be rejected:
    const stagingEnv = createBaseEnv({
      APP_ENV: "staging",
    });

    expect(() =>
      createWorkspaceConversationRuntime({
        env: stagingEnv,
        simulatedProvider: customProvider,
      })
    ).toThrow(
      /Simulated provider injection is strictly forbidden in production and staging environments/
    );
  });

  it("18. simulated provider strictly preserves the visible marker and technical metadata", async () => {
    const provider = new SimulatedWorkspaceConversationProvider();

    const outcome = await provider.dispatchWorkspaceConversation({
      operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      subjectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      payload: {
        operation: {
          operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          subjectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          conversationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          turnSequence: 1,
        },
        history: [],
        currentMessage: {
          role: "user",
          content: "¿Cuáles son los requisitos de una medida cautelar?",
          turnSequence: 1,
        },
        config: {},
        metadata: {
          feature: "workspace_conversation",
          totalHistoryTurns: 0,
          contextCharacters: 0,
          truncated: false,
        },
      },
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      const parsed = workspaceAssistantResponseContentSchema.parse(
        outcome.rawResponse
      );
      expect(parsed.assistantText).toContain(
        SIMULATED_WORKSPACE_RESPONSE_MARKER
      );
      expect(parsed.assistantText).toBe(
        `${SIMULATED_WORKSPACE_RESPONSE_MARKER}\nRespuesta simulada para: ¿Cuáles son los requisitos de una medida cautelar?`
      );
      expect(parsed.providerModel?.provider).toBe("hermes-simulated");
      expect(parsed.providerModel?.model).toBe("hermes-simulated-v1");
      expect(parsed.technicalMetadata).toEqual({
        simulated: true,
        dispatchIndex: 1,
      });
      expect(parsed.usage).toEqual({
        promptTokens: 120,
        completionTokens: 85,
        totalTokens: 205,
      });
    }
  });

  // -------------------------------------------------------------------------
  // DECOUPLING & BOUNDARY GUARDS
  // -------------------------------------------------------------------------

  it("19. workspace conversation management runtime remains decoupled from provider presence", () => {
    const prodEnvWithoutProvider = createBaseEnv({
      NODE_ENV: "production",
      WORKSPACE_CONVERSATION_PROVIDER: undefined,
    });

    // Conversational runtime fails closed:
    expect(() =>
      createWorkspaceConversationRuntime({ env: prodEnvWithoutProvider })
    ).toThrow(WorkspaceConversationConfigError);

    // Management runtime succeeds:
    const mgmtConfig = readWorkspaceConversationManagementConfig(
      prodEnvWithoutProvider
    );
    expect(mgmtConfig.encryptionKey.length).toBe(32);
    expect(mgmtConfig.encryptionKeyVersion).toBe("v1");

    const uninvokedRoleRunner: WorkspacePrivateRoleRunner = async (): Promise<never> => {
      throw new Error(
        "unexpected_database_access_during_decoupled_initialization"
      );
    };

    const mgmtRuntime = createWorkspaceConversationManagementRuntime({
      env: prodEnvWithoutProvider,
      workspacePrivateRoleRunner: uninvokedRoleRunner,
      subjectRepository: {
        resolveOrCreateSubject: async () => ({
          kind: "resolved",
          subjectId: "2109c33a-629d-47d2-a4e7-a6e3f8a60bf6",
        }),
      },
    });

    expect(mgmtRuntime.managementService).toBeDefined();
    expect(mgmtRuntime.subjectRepository).toBeDefined();
  });
});
