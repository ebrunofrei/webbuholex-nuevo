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
  parseWorkspaceConversationKillSwitch,
  WorkspaceConversationConfigError,
} from "@/lib/workspace/workspace-conversation-config";

const VALID_KEY_HEX =
  "331d55a7c2954c05b255d871d709c7b357f09f1395aec2f085ba3f29919c8fb3";
const VALID_SECRET =
  "6909b24ba1614e3bcbac0fcb1f994e5de03b5f51bded55100f69b61f0ad28118";

function createValidBaseEnv(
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
});
