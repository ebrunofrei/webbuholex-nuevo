import "server-only";
import { z } from "zod";

export class OpenAIWorkspaceConversationConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenAIWorkspaceConversationConfigError";
  }
}

export interface OpenAIWorkspaceConversationConfig {
  readonly apiKey: string;
  readonly model: string;
  readonly timeoutMs: number;
  readonly maxTokens: number;
  readonly temperature: number;
  readonly systemPrompt: string;
}

export const OPENAI_CHAT_COMPLETIONS_ENDPOINT =
  "https://api.openai.com/v1/chat/completions";

export const DEFAULT_OPENAI_CONVERSATION_TIMEOUT_MS = 30000;
export const MIN_OPENAI_CONVERSATION_TIMEOUT_MS = 1000;
export const MAX_OPENAI_CONVERSATION_TIMEOUT_MS = 120000;

export const DEFAULT_OPENAI_CONVERSATION_MAX_TOKENS = 4096;
export const MIN_OPENAI_CONVERSATION_MAX_TOKENS = 1;
export const MAX_OPENAI_CONVERSATION_MAX_TOKENS = 16384;

export const DEFAULT_OPENAI_CONVERSATION_TEMPERATURE = 0.2;
export const MIN_OPENAI_CONVERSATION_TEMPERATURE = 0.0;
export const MAX_OPENAI_CONVERSATION_TEMPERATURE = 2.0;

export const DEFAULT_MISHARUDEEP_SYSTEM_PROMPT =
  "Eres MisharuDeep, el agente jurídico cognitivo de BúhoLex. " +
  "Tu función es orientar al usuario en consultas jurídicas con rigor, objetividad y apego al marco legal. " +
  "No emites juicios concluyentes ni patrocinio legal sin revisión profesional. " +
  "Cuando existan citas o evidencias proporcionadas, apégate estrictamente a ellas sin fabricar fuentes ni asegurar verificaciones no ejecutadas. " +
  "Si careces de información suficiente, declara explícitamente los límites de tu conocimiento.";

export const SUPPORTED_OPENAI_CHAT_MODELS: ReadonlySet<string> = new Set([
  // GPT-4o Family (Multimodal Flagship & Efficient)
  "gpt-4o",
  "gpt-4o-mini",
  "gpt-4o-2024-08-06",
  "gpt-4o-2024-11-20",
  "chatgpt-4o-latest",
  // GPT-4 Turbo Family
  "gpt-4-turbo",
  "gpt-4-turbo-2024-04-09",
  "gpt-4-0125-preview",
  "gpt-4-1106-preview",
  // GPT-4 Base Family
  "gpt-4",
  "gpt-4-0613",
  // GPT-3.5 Turbo Family
  "gpt-3.5-turbo",
  "gpt-3.5-turbo-0125",
  // Reasoning Family (o1 / o3)
  "o1",
  "o1-2024-12-17",
  "o1-mini",
  "o1-mini-2024-09-12",
  "o1-preview",
  "o3-mini",
  "o3-mini-2025-01-31",
]);

export function isCompatibleChatCompletionModel(model: string): boolean {
  const trimmed = model.trim().toLowerCase();
  if (!trimmed) return false;
  return SUPPORTED_OPENAI_CHAT_MODELS.has(trimmed);
}

export const openAIWorkspaceConversationConfigSchema = z.object({
  apiKey: z.string().trim().min(1, "OPENAI_CONVERSATION_API_KEY_REQUIRED"),
  model: z.string().trim().min(1, "OPENAI_CONVERSATION_MODEL_REQUIRED"),
  timeoutMs: z
    .number()
    .int()
    .min(MIN_OPENAI_CONVERSATION_TIMEOUT_MS)
    .max(MAX_OPENAI_CONVERSATION_TIMEOUT_MS),
  maxTokens: z
    .number()
    .int()
    .min(MIN_OPENAI_CONVERSATION_MAX_TOKENS)
    .max(MAX_OPENAI_CONVERSATION_MAX_TOKENS),
  temperature: z
    .number()
    .min(MIN_OPENAI_CONVERSATION_TEMPERATURE)
    .max(MAX_OPENAI_CONVERSATION_TEMPERATURE),
  systemPrompt: z.string().trim().min(1),
});

export function readOpenAIWorkspaceConversationConfig(
  env: Partial<NodeJS.ProcessEnv> = process.env
): OpenAIWorkspaceConversationConfig {
  const apiKey = env.OPENAI_CONVERSATION_API_KEY?.trim();
  if (!apiKey || apiKey.length === 0) {
    throw new OpenAIWorkspaceConversationConfigError(
      "OPENAI_CONVERSATION_API_KEY is required and must not be empty when using the openai conversation provider"
    );
  }

  const model = env.OPENAI_CONVERSATION_MODEL?.trim();
  if (!model || model.length === 0) {
    throw new OpenAIWorkspaceConversationConfigError(
      "OPENAI_CONVERSATION_MODEL is required and must be explicitly specified (e.g. 'gpt-4o' or 'gpt-4o-mini')"
    );
  }

  if (!isCompatibleChatCompletionModel(model)) {
    throw new OpenAIWorkspaceConversationConfigError(
      `incompatible_model_for_chat_completions: model '${model}' is not a recognized chat completion model`
    );
  }

  let timeoutMs = DEFAULT_OPENAI_CONVERSATION_TIMEOUT_MS;
  const rawTimeout = env.OPENAI_CONVERSATION_TIMEOUT_MS?.trim();
  if (rawTimeout !== undefined && rawTimeout.length > 0) {
    if (!/^\d+$/.test(rawTimeout)) {
      throw new OpenAIWorkspaceConversationConfigError(
        `OPENAI_CONVERSATION_TIMEOUT_MS must be an integer between ${MIN_OPENAI_CONVERSATION_TIMEOUT_MS} and ${MAX_OPENAI_CONVERSATION_TIMEOUT_MS}`
      );
    }
    const parsedTimeout = Number(rawTimeout);
    if (
      !Number.isSafeInteger(parsedTimeout) ||
      parsedTimeout < MIN_OPENAI_CONVERSATION_TIMEOUT_MS ||
      parsedTimeout > MAX_OPENAI_CONVERSATION_TIMEOUT_MS
    ) {
      throw new OpenAIWorkspaceConversationConfigError(
        `OPENAI_CONVERSATION_TIMEOUT_MS must be an integer between ${MIN_OPENAI_CONVERSATION_TIMEOUT_MS} and ${MAX_OPENAI_CONVERSATION_TIMEOUT_MS}`
      );
    }
    timeoutMs = parsedTimeout;
  }

  let maxTokens = DEFAULT_OPENAI_CONVERSATION_MAX_TOKENS;
  const rawMaxTokens = env.OPENAI_CONVERSATION_MAX_TOKENS?.trim();
  if (rawMaxTokens !== undefined && rawMaxTokens.length > 0) {
    if (!/^\d+$/.test(rawMaxTokens)) {
      throw new OpenAIWorkspaceConversationConfigError(
        `OPENAI_CONVERSATION_MAX_TOKENS must be an integer between ${MIN_OPENAI_CONVERSATION_MAX_TOKENS} and ${MAX_OPENAI_CONVERSATION_MAX_TOKENS}`
      );
    }
    const parsedMax = Number(rawMaxTokens);
    if (
      !Number.isSafeInteger(parsedMax) ||
      parsedMax < MIN_OPENAI_CONVERSATION_MAX_TOKENS ||
      parsedMax > MAX_OPENAI_CONVERSATION_MAX_TOKENS
    ) {
      throw new OpenAIWorkspaceConversationConfigError(
        `OPENAI_CONVERSATION_MAX_TOKENS must be an integer between ${MIN_OPENAI_CONVERSATION_MAX_TOKENS} and ${MAX_OPENAI_CONVERSATION_MAX_TOKENS}`
      );
    }
    maxTokens = parsedMax;
  }

  let temperature = DEFAULT_OPENAI_CONVERSATION_TEMPERATURE;
  const rawTemp = env.OPENAI_CONVERSATION_TEMPERATURE?.trim();
  if (rawTemp !== undefined && rawTemp.length > 0) {
    const parsedTemp = Number(rawTemp);
    if (
      isNaN(parsedTemp) ||
      parsedTemp < MIN_OPENAI_CONVERSATION_TEMPERATURE ||
      parsedTemp > MAX_OPENAI_CONVERSATION_TEMPERATURE
    ) {
      throw new OpenAIWorkspaceConversationConfigError(
        `OPENAI_CONVERSATION_TEMPERATURE must be a number between ${MIN_OPENAI_CONVERSATION_TEMPERATURE} and ${MAX_OPENAI_CONVERSATION_TEMPERATURE}`
      );
    }
    temperature = parsedTemp;
  }

  const rawSystemPrompt = env.OPENAI_CONVERSATION_SYSTEM_PROMPT?.trim();
  const systemPrompt =
    rawSystemPrompt && rawSystemPrompt.length > 0
      ? rawSystemPrompt
      : DEFAULT_MISHARUDEEP_SYSTEM_PROMPT;

  const candidate = {
    apiKey,
    model,
    timeoutMs,
    maxTokens,
    temperature,
    systemPrompt,
  };

  const parseResult = openAIWorkspaceConversationConfigSchema.safeParse(candidate);
  if (!parseResult.success) {
    throw new OpenAIWorkspaceConversationConfigError(
      "Invalid OpenAI workspace conversation configuration"
    );
  }

  return parseResult.data;
}
