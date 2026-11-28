import { describe, expect, it } from "vitest";
import {
  readOpenAIWorkspaceConversationConfig,
  OpenAIWorkspaceConversationConfigError,
  DEFAULT_OPENAI_CONVERSATION_TIMEOUT_MS,
  DEFAULT_OPENAI_CONVERSATION_MAX_TOKENS,
  DEFAULT_OPENAI_CONVERSATION_TEMPERATURE,
  DEFAULT_MISHARUDEEP_SYSTEM_PROMPT,
  isCompatibleChatCompletionModel,
} from "@/lib/workspace/adapters/openai-workspace-conversation-config";
import {
  readWorkspaceConversationConfig,
  resolveWorkspaceConversationProviderPolicy,
  resolveWorkspaceDeploymentEnvironment,
  parseWorkspaceConversationKillSwitch,
  WorkspaceConversationConfigError,
} from "@/lib/workspace/workspace-conversation-config";
import { createWorkspaceConversationRuntime } from "@/lib/workspace/workspace-conversation-runtime";
import { SimulatedWorkspaceConversationProvider } from "@/lib/workspace/simulated-workspace-conversation-provider";

const VALID_KEY_HEX =
  "331d55a7c2954c05b255d871d709c7b357f09f1395aec2f085ba3f29919c8fb3";
const VALID_SECRET =
  "6909b24ba1614e3bcbac0fcb1f994e5de03b5f51bded55100f69b61f0ad28118";

function createValidBaseEnv(
  overrides: Partial<NodeJS.ProcessEnv> = {}
): Partial<NodeJS.ProcessEnv> {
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

describe("EVII-03-LLM-ADAPTER-02: OpenAI Workspace Conversation Config Suite", () => {
  describe("readOpenAIWorkspaceConversationConfig", () => {
    it("1. throws fail-closed error if OPENAI_CONVERSATION_API_KEY is missing or empty", () => {
      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_MODEL: "gpt-4o",
        })
      ).toThrow(OpenAIWorkspaceConversationConfigError);
      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: "   ",
          OPENAI_CONVERSATION_MODEL: "gpt-4o",
        })
      ).toThrow(/OPENAI_CONVERSATION_API_KEY is required/);
    });

    it("1b. fails closed if OPENAI_API_KEY is present but OPENAI_CONVERSATION_API_KEY is absent (strictly no fallback)", () => {
      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_API_KEY: "sk-general-hermes-key-12345",
          OPENAI_CONVERSATION_MODEL: "gpt-4o",
        })
      ).toThrow(OpenAIWorkspaceConversationConfigError);
      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_API_KEY: "sk-general-hermes-key-12345",
          OPENAI_CONVERSATION_MODEL: "gpt-4o",
        })
      ).toThrow(/OPENAI_CONVERSATION_API_KEY is required/);
    });

    it("2. throws fail-closed error if OPENAI_CONVERSATION_MODEL is missing or empty (no silent default)", () => {
      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
        })
      ).toThrow(OpenAIWorkspaceConversationConfigError);
      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
          OPENAI_CONVERSATION_MODEL: "   ",
        })
      ).toThrow(/OPENAI_CONVERSATION_MODEL is required/);
    });

    it("3. rejects incompatible non-chat models (e.g. embeddings, audio, legacy completions)", () => {
      const incompatibleModels = [
        "text-embedding-3-small",
        "text-embedding-ada-002",
        "whisper-1",
        "tts-1",
        "dall-e-3",
        "davinci-002",
        "babbage-002",
      ];
      for (const model of incompatibleModels) {
        expect(isCompatibleChatCompletionModel(model)).toBe(false);
        expect(() =>
          readOpenAIWorkspaceConversationConfig({
            OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
            OPENAI_CONVERSATION_MODEL: model,
          })
        ).toThrow(/incompatible_model_for_chat_completions/);
      }
    });

    it("3b. rejects unadmitted or unverified models even with gpt prefix (R2-03 bounded policy)", () => {
      const unadmittedModels = [
        "gpt-5",
        "gpt-5-preview",
        "gpt-random-custom",
        "gpt-unknown-variant",
        "gpt-3.5-turbo-instruct",
        "claude-3-opus",
        "gemini-1.5-pro",
      ];
      for (const model of unadmittedModels) {
        expect(isCompatibleChatCompletionModel(model)).toBe(false);
        expect(() =>
          readOpenAIWorkspaceConversationConfig({
            OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
            OPENAI_CONVERSATION_MODEL: model,
          })
        ).toThrow(/incompatible_model_for_chat_completions/);
      }
    });

    it("4. accepts valid chat completion model families", () => {
      const validModels = [
        "gpt-4o",
        "gpt-4o-mini",
        "gpt-4o-2024-08-06",
        "gpt-4-turbo",
        "gpt-3.5-turbo",
        "o1-mini",
        "o1-preview",
        "o3-mini",
        "chatgpt-4o-latest",
      ];
      for (const model of validModels) {
        expect(isCompatibleChatCompletionModel(model)).toBe(true);
        const config = readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
          OPENAI_CONVERSATION_MODEL: model,
        });
        expect(config.model).toBe(model);
      }
    });

    it("5. resolves default parameters when optional env vars are omitted", () => {
      const config = readOpenAIWorkspaceConversationConfig({
        OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o",
      });

      expect(config.timeoutMs).toBe(DEFAULT_OPENAI_CONVERSATION_TIMEOUT_MS);
      expect(config.maxTokens).toBe(DEFAULT_OPENAI_CONVERSATION_MAX_TOKENS);
      expect(config.temperature).toBe(DEFAULT_OPENAI_CONVERSATION_TEMPERATURE);
      expect(config.systemPrompt).toBe(DEFAULT_MISHARUDEEP_SYSTEM_PROMPT);
    });

    it("6. parses custom parameters within valid boundaries", () => {
      const config = readOpenAIWorkspaceConversationConfig({
        OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o-mini",
        OPENAI_CONVERSATION_TIMEOUT_MS: "45000",
        OPENAI_CONVERSATION_MAX_TOKENS: "2048",
        OPENAI_CONVERSATION_TEMPERATURE: "0.5",
        OPENAI_CONVERSATION_SYSTEM_PROMPT: "Custom system prompt for testing",
      });

      expect(config.timeoutMs).toBe(45000);
      expect(config.maxTokens).toBe(2048);
      expect(config.temperature).toBe(0.5);
      expect(config.systemPrompt).toBe("Custom system prompt for testing");
    });

    it("7. throws if timeout is invalid or outside allowed range (1000 to 120000 ms)", () => {
      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
          OPENAI_CONVERSATION_MODEL: "gpt-4o",
          OPENAI_CONVERSATION_TIMEOUT_MS: "500",
        })
      ).toThrow(/OPENAI_CONVERSATION_TIMEOUT_MS/);

      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
          OPENAI_CONVERSATION_MODEL: "gpt-4o",
          OPENAI_CONVERSATION_TIMEOUT_MS: "200000",
        })
      ).toThrow(/OPENAI_CONVERSATION_TIMEOUT_MS/);

      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
          OPENAI_CONVERSATION_MODEL: "gpt-4o",
          OPENAI_CONVERSATION_TIMEOUT_MS: "not_a_number",
        })
      ).toThrow(/OPENAI_CONVERSATION_TIMEOUT_MS/);
    });

    it("8. throws if maxTokens is invalid or outside allowed range (1 to 16384)", () => {
      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
          OPENAI_CONVERSATION_MODEL: "gpt-4o",
          OPENAI_CONVERSATION_MAX_TOKENS: "0",
        })
      ).toThrow(/OPENAI_CONVERSATION_MAX_TOKENS/);

      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
          OPENAI_CONVERSATION_MODEL: "gpt-4o",
          OPENAI_CONVERSATION_MAX_TOKENS: "30000",
        })
      ).toThrow(/OPENAI_CONVERSATION_MAX_TOKENS/);
    });

    it("9. throws if temperature is invalid or outside allowed range (0.0 to 2.0)", () => {
      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
          OPENAI_CONVERSATION_MODEL: "gpt-4o",
          OPENAI_CONVERSATION_TEMPERATURE: "-0.1",
        })
      ).toThrow(/OPENAI_CONVERSATION_TEMPERATURE/);

      expect(() =>
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: "sk-test-secret-key-12345",
          OPENAI_CONVERSATION_MODEL: "gpt-4o",
          OPENAI_CONVERSATION_TEMPERATURE: "2.5",
        })
      ).toThrow(/OPENAI_CONVERSATION_TEMPERATURE/);
    });

    it("10. ensures error messages never leak the actual API key string", () => {
      const secretKey = "sk-super-secret-key-never-leak-99999";
      try {
        readOpenAIWorkspaceConversationConfig({
          OPENAI_CONVERSATION_API_KEY: secretKey,
          OPENAI_CONVERSATION_MODEL: "invalid-audio-model",
        });
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(OpenAIWorkspaceConversationConfigError);
        const message = err instanceof Error ? err.message : "";
        expect(message).not.toContain(secretKey);
      }
    });
  });

  describe("Workspace Conversation Policy with OpenAI Provider", () => {
    it("11. resolves providerKind 'openai' in production when WORKSPACE_CONVERSATION_PROVIDER=openai", () => {
      const env = createValidBaseEnv({
        NODE_ENV: "production",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-prod-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o",
      });

      const policy = resolveWorkspaceConversationProviderPolicy(env);
      expect(policy.environment).toBe("production");
      expect(policy.providerKind).toBe("openai");
    });

    it("12. resolves providerKind 'openai' in staging when WORKSPACE_CONVERSATION_PROVIDER=openai", () => {
      const env = createValidBaseEnv({
        APP_ENV: "staging",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-staging-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o-mini",
      });

      const policy = resolveWorkspaceConversationProviderPolicy(env);
      expect(policy.environment).toBe("staging");
      expect(policy.providerKind).toBe("openai");
    });

    it("13. resolves providerKind 'openai' in development when WORKSPACE_CONVERSATION_PROVIDER=openai", () => {
      const env = createValidBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-dev-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o-mini",
      });

      const policy = resolveWorkspaceConversationProviderPolicy(env);
      expect(policy.environment).toBe("development");
      expect(policy.providerKind).toBe("openai");
    });

    it("14. resolves providerKind 'openai' in test when WORKSPACE_CONVERSATION_PROVIDER=openai", () => {
      const env = createValidBaseEnv({
        NODE_ENV: "test",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-test-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o",
      });

      const policy = resolveWorkspaceConversationProviderPolicy(env);
      expect(policy.environment).toBe("test");
      expect(policy.providerKind).toBe("openai");
    });

    it("15. rejects unknown or unsupported provider name", () => {
      const env = createValidBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "anthropic",
      });

      expect(() => resolveWorkspaceConversationProviderPolicy(env)).toThrow(
        /invalid_workspace_conversation_provider.*anthropic/
      );
    });

    it("16. parses WORKSPACE_CONVERSATION_KILL_SWITCH as boolean true when set to 'true' or '1'", () => {
      const envTrue = createValidBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        WORKSPACE_CONVERSATION_KILL_SWITCH: "true",
      });
      const configTrue = readWorkspaceConversationConfig(envTrue);
      expect(configTrue.killSwitch).toBe(true);

      const env1 = createValidBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        WORKSPACE_CONVERSATION_KILL_SWITCH: "1",
      });
      const config1 = readWorkspaceConversationConfig(env1);
      expect(config1.killSwitch).toBe(true);

      const envFalse = createValidBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        WORKSPACE_CONVERSATION_KILL_SWITCH: "false",
      });
      const configFalse = readWorkspaceConversationConfig(envFalse);
      expect(configFalse.killSwitch).toBe(false);

      const env0 = createValidBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        WORKSPACE_CONVERSATION_KILL_SWITCH: "0",
      });
      const config0 = readWorkspaceConversationConfig(env0);
      expect(config0.killSwitch).toBe(false);

      const envUnset = createValidBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      });
      const configUnset = readWorkspaceConversationConfig(envUnset);
      expect(configUnset.killSwitch).toBe(false);
    });

    it("17. normalizes whitespace and casing in WORKSPACE_CONVERSATION_KILL_SWITCH", () => {
      expect(parseWorkspaceConversationKillSwitch("  TRUE  ")).toBe(true);
      expect(parseWorkspaceConversationKillSwitch("  True  ")).toBe(true);
      expect(parseWorkspaceConversationKillSwitch("  1  ")).toBe(true);
      expect(parseWorkspaceConversationKillSwitch("  FALSE  ")).toBe(false);
      expect(parseWorkspaceConversationKillSwitch("  False  ")).toBe(false);
      expect(parseWorkspaceConversationKillSwitch("  0  ")).toBe(false);
      expect(parseWorkspaceConversationKillSwitch("")).toBe(false);
      expect(parseWorkspaceConversationKillSwitch("   ")).toBe(false);
      expect(parseWorkspaceConversationKillSwitch(undefined)).toBe(false);
    });

    it("18. fails closed with WorkspaceConversationConfigError on unrecognized kill switch values", () => {
      expect(() => parseWorkspaceConversationKillSwitch("disabled")).toThrow(
        WorkspaceConversationConfigError
      );
      expect(() => parseWorkspaceConversationKillSwitch("yes")).toThrow(
        WorkspaceConversationConfigError
      );
      expect(() => parseWorkspaceConversationKillSwitch("on")).toThrow(
        WorkspaceConversationConfigError
      );
      expect(() => parseWorkspaceConversationKillSwitch("active")).toThrow(
        WorkspaceConversationConfigError
      );
      expect(() => parseWorkspaceConversationKillSwitch("2")).toThrow(
        WorkspaceConversationConfigError
      );
      expect(() => parseWorkspaceConversationKillSwitch("no")).toThrow(
        WorkspaceConversationConfigError
      );

      const invalidEnv = createValidBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        WORKSPACE_CONVERSATION_KILL_SWITCH: "disabled",
      });
      expect(() => readWorkspaceConversationConfig(invalidEnv)).toThrow(
        /invalid_kill_switch_value/
      );
    });
  });

  describe("EVII-03-ENV-ISOLATION-P0-FIX-C2: Strict Vercel Preview vs Staging vs Production Positive Identity", () => {
    it("1. Staging Vercel legítimo con NODE_ENV=production (PASS - Scenario B)", () => {
      const stagingEnv = createValidBaseEnv({
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "preview",
        APP_ENV: "staging",
        VERCEL_GIT_COMMIT_REF: "staging",
        WORKSPACE_STAGING_AUTHORIZED: "true",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-staging-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o-mini",
      });

      expect(resolveWorkspaceDeploymentEnvironment(stagingEnv)).toBe("staging");
      const policy = resolveWorkspaceConversationProviderPolicy(stagingEnv);
      expect(policy.environment).toBe("staging");
      expect(policy.providerKind).toBe("openai");

      const config = readWorkspaceConversationConfig(stagingEnv);
      expect(config.providerKind).toBe("openai");
    });

    it("2. Staging con VERCEL=1 y VERCEL_ENV ausente: fails closed (Scenario 2)", () => {
      const missingVercelEnvStaging = createValidBaseEnv({
        NODE_ENV: "production",
        VERCEL: "1",
        // VERCEL_ENV is undefined/missing
        APP_ENV: "staging",
        VERCEL_GIT_COMMIT_REF: "staging",
        WORKSPACE_STAGING_AUTHORIZED: "true",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-staging-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o-mini",
      });

      expect(() =>
        resolveWorkspaceDeploymentEnvironment(missingVercelEnvStaging)
      ).toThrow(/unauthorized_staging_deployment.*requires explicit VERCEL_ENV=preview \(missing VERCEL_ENV/);

      expect(() =>
        resolveWorkspaceConversationProviderPolicy(missingVercelEnvStaging)
      ).toThrow(/unauthorized_staging_deployment/);
    });

    it("3. Staging con VERCEL_ENV=development: fails closed (Scenario 3)", () => {
      const devVercelEnvStaging = createValidBaseEnv({
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "development",
        APP_ENV: "staging",
        VERCEL_GIT_COMMIT_REF: "staging",
        WORKSPACE_STAGING_AUTHORIZED: "true",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-staging-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o-mini",
      });

      expect(() =>
        resolveWorkspaceDeploymentEnvironment(devVercelEnvStaging)
      ).toThrow(/unauthorized_staging_deployment.*VERCEL_ENV=development cannot be authorized as staging/);

      expect(() =>
        resolveWorkspaceConversationProviderPolicy(devVercelEnvStaging)
      ).toThrow(/unauthorized_staging_deployment/);
    });

    it("4. Staging con rama incorrecta y marcador positivo: fails closed (Scenario D / 4)", () => {
      const wrongBranchStagingEnv = createValidBaseEnv({
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "preview",
        APP_ENV: "staging",
        VERCEL_GIT_COMMIT_REF: "feat/unauthorized-branch",
        WORKSPACE_STAGING_AUTHORIZED: "true",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-staging-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o-mini",
      });

      expect(() =>
        resolveWorkspaceDeploymentEnvironment(wrongBranchStagingEnv)
      ).toThrow(/unauthorized_staging_deployment.*requires deployment from designated branch 'staging'/);

      expect(() =>
        resolveWorkspaceConversationProviderPolicy(wrongBranchStagingEnv)
      ).toThrow(/unauthorized_staging_deployment/);
    });

    it("5. Staging con rama correcta pero marcador ausente: fails closed (Scenario C / 5)", () => {
      const unverifiedStagingEnv = createValidBaseEnv({
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "preview",
        APP_ENV: "staging",
        VERCEL_GIT_COMMIT_REF: "staging",
        // WORKSPACE_STAGING_AUTHORIZED is NOT set
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-staging-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o-mini",
      });

      expect(() =>
        resolveWorkspaceDeploymentEnvironment(unverifiedStagingEnv)
      ).toThrow(/unauthorized_staging_deployment.*requires express staging authorization marker/);

      expect(() =>
        resolveWorkspaceConversationProviderPolicy(unverifiedStagingEnv)
      ).toThrow(/unauthorized_staging_deployment/);
    });

    it("6. Production Vercel legítima (VERCEL_ENV=production, APP_ENV=production): valid Production (PASS - Scenario E / 6)", () => {
      const prodEnv = createValidBaseEnv({
        NODE_ENV: "production",
        APP_ENV: "production",
        VERCEL_ENV: "production",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-prod-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o",
      });

      expect(resolveWorkspaceDeploymentEnvironment(prodEnv)).toBe("production");
      const policy = resolveWorkspaceConversationProviderPolicy(prodEnv);
      expect(policy.environment).toBe("production");
      expect(policy.providerKind).toBe("openai");
    });

    it("7. Production declarada mediante APP_ENV=production con identidad Vercel incompleta (VERCEL=1 y VERCEL_ENV ausente): fails closed (Scenario 7)", () => {
      const incompleteVercelProdEnv: Partial<NodeJS.ProcessEnv> = {
        NODE_ENV: "production",
        VERCEL: "1",
        APP_ENV: "production",
        // VERCEL_ENV is undefined/missing
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-prod-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o",
      };

      expect(() =>
        resolveWorkspaceDeploymentEnvironment(incompleteVercelProdEnv)
      ).toThrow(/incomplete_deployment_identity.*VERCEL=1 requires explicit VERCEL_ENV=production/);

      expect(() =>
        resolveWorkspaceConversationProviderPolicy(incompleteVercelProdEnv)
      ).toThrow(/incomplete_deployment_identity/);
    });

    it("8a. Preview con proveedor OpenAI: rechazado (FAIL-CLOSED)", () => {
      const previewOpenAI: Partial<NodeJS.ProcessEnv> = {
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "preview",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-preview-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o",
      };

      expect(resolveWorkspaceDeploymentEnvironment(previewOpenAI)).toBe("preview");
      expect(() => resolveWorkspaceConversationProviderPolicy(previewOpenAI)).toThrow(
        /preview_conversational_provider_blocked.*Real conversational LLM provider is blocked in ordinary preview deployments/
      );
    });

    it("8b. Preview con proveedor simulado: rechazado (FAIL-CLOSED)", () => {
      const previewSimulated: Partial<NodeJS.ProcessEnv> = {
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "preview",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      };

      expect(resolveWorkspaceDeploymentEnvironment(previewSimulated)).toBe("preview");
      expect(() => resolveWorkspaceConversationProviderPolicy(previewSimulated)).toThrow(
        /simulated_provider_prohibited_in_preview.*SimulatedWorkspaceConversationProvider is strictly prohibited in preview deployments/
      );
    });

    it("8c. Preview sin proveedor configurado: rechazado (FAIL-CLOSED)", () => {
      const previewNoProvider: Partial<NodeJS.ProcessEnv> = {
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "preview",
      };

      expect(resolveWorkspaceDeploymentEnvironment(previewNoProvider)).toBe("preview");
      expect(() => resolveWorkspaceConversationProviderPolicy(previewNoProvider)).toThrow(
        /preview_conversational_provider_blocked.*Conversational provider is disabled in ordinary preview deployments/
      );
    });

    it("8d. Preview con proveedor desconocido: rechazado (FAIL-CLOSED)", () => {
      const previewUnknownProvider: Partial<NodeJS.ProcessEnv> = {
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "preview",
        WORKSPACE_CONVERSATION_PROVIDER: "anthropic_claude",
      };

      expect(resolveWorkspaceDeploymentEnvironment(previewUnknownProvider)).toBe("preview");
      expect(() => resolveWorkspaceConversationProviderPolicy(previewUnknownProvider)).toThrow(
        /preview_conversational_provider_blocked.*Conversational provider is disabled in ordinary preview deployments/
      );
    });

    it("8e. Preview con flags de simulación: rechazado (FAIL-CLOSED)", () => {
      const previewSimOverride: Partial<NodeJS.ProcessEnv> = {
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "preview",
        WORKSPACE_CONVERSATION_ENABLE_SIMULATOR: "true",
      };

      expect(resolveWorkspaceDeploymentEnvironment(previewSimOverride)).toBe("preview");
      expect(() => resolveWorkspaceConversationProviderPolicy(previewSimOverride)).toThrow(
        /simulation_override_prohibited_in_preview.*Simulation exception flags are strictly prohibited in preview environments/
      );
    });

    it("8f. Preview ordinario con credenciales OpenAI presentes: bloqueado y nunca invocado (Scenario G / 8)", () => {
      const previewWithInheritedKeys: Partial<NodeJS.ProcessEnv> = {
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "preview",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-inherited-preview-key-99999",
        OPENAI_CONVERSATION_MODEL: "gpt-4o",
      };

      expect(resolveWorkspaceDeploymentEnvironment(previewWithInheritedKeys)).toBe("preview");
      expect(() =>
        resolveWorkspaceConversationProviderPolicy(previewWithInheritedKeys)
      ).toThrow(
        /preview_conversational_provider_blocked.*Real conversational LLM provider is blocked in ordinary preview deployments/
      );

      const fullEnv = createValidBaseEnv(previewWithInheritedKeys);
      expect(() => readWorkspaceConversationConfig(fullEnv)).toThrow(
        /preview_conversational_provider_blocked/
      );
    });

    it("8g. Runtime no construye el adaptador ni ejecuta despacho en Preview (FAIL-CLOSED)", () => {
      const previewRuntimeEnv = createValidBaseEnv({
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "preview",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-inherited-preview-key-99999",
        OPENAI_CONVERSATION_MODEL: "gpt-4o",
      });

      // Attempting to initialize runtime in Preview must throw immediately before constructing adapters
      expect(() =>
        createWorkspaceConversationRuntime({ env: previewRuntimeEnv })
      ).toThrow(
        /preview_conversational_provider_blocked/
      );

      // Even if someone attempts to inject simulatedProvider in Preview, runtime throws
      expect(() =>
        createWorkspaceConversationRuntime({
          env: previewRuntimeEnv,
          simulatedProvider: new SimulatedWorkspaceConversationProvider(),
        })
      ).toThrow(
        /simulated_provider_prohibited_in_deployed_environment/
      );
    });

    it("9. Desarrollo local autorizado con simulated provider (PASS - Scenario H / 9)", () => {
      const devEnv = createValidBaseEnv({
        NODE_ENV: "development",
        APP_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      });

      expect(resolveWorkspaceDeploymentEnvironment(devEnv)).toBe("development");
      const policy = resolveWorkspaceConversationProviderPolicy(devEnv);
      expect(policy.environment).toBe("development");
      expect(policy.providerKind).toBe("simulated");

      const config = readWorkspaceConversationConfig(devEnv);
      expect(config.providerKind).toBe("simulated");
    });

    it("10. Regresión integral: contradicciones, escenarios A, F, I, J y Staging no-Vercel (Scenario 10)", () => {
      // Scenario A: NODE_ENV=production, VERCEL_ENV=preview, APP_ENV absent: resolves to preview and is blocked
      const envScenarioA: Partial<NodeJS.ProcessEnv> = {
        NODE_ENV: "production",
        VERCEL: "1",
        VERCEL_ENV: "preview",
      };
      expect(resolveWorkspaceDeploymentEnvironment(envScenarioA)).toBe("preview");
      expect(() => resolveWorkspaceConversationProviderPolicy(envScenarioA)).toThrow(
        /preview_conversational_provider_blocked/
      );

      // Scenario F: NODE_ENV=production, VERCEL_ENV=production, APP_ENV=staging: contradiction rejected
      const contradictoryProdStaging: Partial<NodeJS.ProcessEnv> = {
        NODE_ENV: "production",
        VERCEL_ENV: "production",
        APP_ENV: "staging",
      };
      expect(() =>
        resolveWorkspaceDeploymentEnvironment(contradictoryProdStaging)
      ).toThrow(/contradictory_environment_configuration.*VERCEL_ENV=production.*APP_ENV=staging/);

      // Scenario I: Cloud development with simulated provider is strictly prohibited
      const cloudVercelEnv = createValidBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        VERCEL: "1",
      });
      expect(() =>
        resolveWorkspaceConversationProviderPolicy(cloudVercelEnv)
      ).toThrow(/simulated_provider_prohibited_in_cloud_environment/);

      const cloudLambdaEnv = createValidBaseEnv({
        NODE_ENV: "development",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
        AWS_LAMBDA_FUNCTION_NAME: "my-lambda-worker",
      });
      expect(() =>
        resolveWorkspaceConversationProviderPolicy(cloudLambdaEnv)
      ).toThrow(/simulated_provider_prohibited_in_cloud_environment/);

      const previewSimulatedEnv = createValidBaseEnv({
        VERCEL_ENV: "preview",
        WORKSPACE_CONVERSATION_PROVIDER: "simulated",
      });
      expect(() =>
        resolveWorkspaceConversationProviderPolicy(previewSimulatedEnv)
      ).toThrow(/simulated_provider_prohibited_in_preview/);

      // Contradictions in Scenario J:
      // APP_ENV=production with NODE_ENV=development
      expect(() =>
        resolveWorkspaceDeploymentEnvironment({
          APP_ENV: "production",
          NODE_ENV: "development" as const,
        })
      ).toThrow(/contradictory_environment_configuration.*APP_ENV=production.*NODE_ENV=development/);

      // APP_ENV=staging with NODE_ENV=development
      expect(() =>
        resolveWorkspaceDeploymentEnvironment({
          APP_ENV: "staging",
          NODE_ENV: "development" as const,
        })
      ).toThrow(/contradictory_environment_configuration.*APP_ENV=staging.*NODE_ENV=development/);

      // VERCEL_ENV=production with APP_ENV=preview
      expect(() =>
        resolveWorkspaceDeploymentEnvironment({
          VERCEL_ENV: "production",
          APP_ENV: "preview",
        })
      ).toThrow(/contradictory_environment_configuration.*VERCEL_ENV=production.*APP_ENV=preview/);

      // VERCEL_ENV=preview with APP_ENV=production
      expect(() =>
        resolveWorkspaceDeploymentEnvironment({
          VERCEL_ENV: "preview",
          APP_ENV: "production",
        })
      ).toThrow(/contradictory_environment_configuration.*VERCEL_ENV=preview.*APP_ENV=production/);

      // VERCEL_ENV=development with APP_ENV=production
      expect(() =>
        resolveWorkspaceDeploymentEnvironment({
          VERCEL_ENV: "development",
          APP_ENV: "production",
        })
      ).toThrow(/contradictory_environment_configuration.*VERCEL_ENV=development.*APP_ENV=production/);

      // VERCEL_ENV=production with NODE_ENV=development
      expect(() =>
        resolveWorkspaceDeploymentEnvironment({
          VERCEL_ENV: "production",
          NODE_ENV: "development" as const,
        })
      ).toThrow(/contradictory_environment_configuration.*VERCEL_ENV=production.*NODE_ENV=development/);

      // WORKSPACE_STAGING_AUTHORIZED=true without APP_ENV=staging
      expect(() =>
        resolveWorkspaceDeploymentEnvironment({
          WORKSPACE_STAGING_AUTHORIZED: "true",
          APP_ENV: "production",
        })
      ).toThrow(/contradictory_environment_configuration.*WORKSPACE_STAGING_AUTHORIZED=true requires APP_ENV=staging/);

      expect(() =>
        resolveWorkspaceDeploymentEnvironment({
          WORKSPACE_STAGING_AUTHORIZED: "true",
          APP_ENV: "development",
        })
      ).toThrow(/contradictory_environment_configuration.*WORKSPACE_STAGING_AUTHORIZED=true requires APP_ENV=staging/);

      // Staging with providerKind=openai in non-Vercel environment
      const nonVercelStaging = createValidBaseEnv({
        APP_ENV: "staging",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-staging-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o-mini",
      });
      expect(resolveWorkspaceDeploymentEnvironment(nonVercelStaging)).toBe("staging");
      expect(resolveWorkspaceConversationProviderPolicy(nonVercelStaging).providerKind).toBe("openai");

      // Non-Vercel production
      const nonVercelProduction = createValidBaseEnv({
        APP_ENV: "production",
        WORKSPACE_CONVERSATION_PROVIDER: "openai",
        OPENAI_CONVERSATION_API_KEY: "sk-prod-key-12345",
        OPENAI_CONVERSATION_MODEL: "gpt-4o",
      });
      expect(resolveWorkspaceDeploymentEnvironment(nonVercelProduction)).toBe("production");
    });
  });
});
