import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { getEnv } from "./env.js";

const providerModelSchema = z.object({
  upstreamModelId: z.string().min(1),
  toolCalling: z.boolean().default(false),
  structuredOutputs: z.boolean().default(false),
  reasoning: z.boolean().default(false),
  api: z.enum(["chat-completions", "responses"]).default("chat-completions"),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  inputCostPerMillionUsd: z.string().optional(),
  outputCostPerMillionUsd: z.string().optional(),
  freeTier: z.boolean().default(false),
});
type ProviderModel = z.infer<typeof providerModelSchema>;

const providerBase = {
  apiKeyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/, "apiKeyEnv must be an uppercase environment variable name"),
  models: z.record(z.string().min(1), providerModelSchema),
};

const providerConfigSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("alibaba"), ...providerBase }),
  z.object({ kind: z.literal("google-ai-studio"), ...providerBase }),
  z.object({ kind: z.literal("openrouter"), ...providerBase }),
  z.object({ kind: z.literal("opencode"), ...providerBase }),
  z.object({ kind: z.literal("opencode-go"), ...providerBase }),
  z.object({ kind: z.literal("deepseek"), ...providerBase }),
  z.object({
    kind: z.literal("openai-compatible"),
    name: z.string().min(1),
    baseURL: z.url(),
    headers: z.record(z.string(), z.string()).optional(),
    ...providerBase,
  }),
]);
export type ProviderConfig = z.infer<typeof providerConfigSchema>;

export const providerFileSchema = z.object({
  providers: z.record(z.string().min(1), providerConfigSchema),
});
export type ProviderFile = z.infer<typeof providerFileSchema>;

export type ResolvedModel = {
  providerId: string;
  modelAlias: string;
  profile: ProviderConfig;
  model: ProviderModel;
};

/**
 * Built-in profiles for the fixed provider kinds (§8.1). Any `provider:model`
 * identifier referencing one of these ids works without a providers.json entry;
 * the conventional API-key environment variable is used. Custom
 * openai-compatible providers still require a declared profile because their
 * base URL cannot be inferred.
 */
const BUILT_IN_PROVIDERS: Readonly<Record<string, ProviderConfig>> = Object.freeze({
  alibaba: { kind: "alibaba", apiKeyEnv: "ALIBABA_API_KEY", models: {} },
  "google-ai-studio": { kind: "google-ai-studio", apiKeyEnv: "GEMINI_API_KEY", models: {} },
  openrouter: { kind: "openrouter", apiKeyEnv: "OPENROUTER_API_KEY", models: {} },
  opencode: { kind: "opencode", apiKeyEnv: "OPENCODE_API_KEY", models: {} },
  "opencode-go": { kind: "opencode-go", apiKeyEnv: "OPENCODE_API_KEY", models: {} },
  deepseek: { kind: "deepseek", apiKeyEnv: "DEEPSEEK_API_KEY", models: {} },
});

/** Declared profile, or the built-in fallback for a known provider id. */
export function providerProfileFor(providerId: string, file: ProviderFile): ProviderConfig {
  const declared = file.providers[providerId];
  if (declared) return declared;
  const builtIn = BUILT_IN_PROVIDERS[providerId];
  if (builtIn) return builtIn;
  throw new Error(`Provider ${providerId} is not configured in the provider file`);
}

/**
 * Implicit model entry for a `provider:model` identifier that is not declared
 * in the provider file: the alias itself is the upstream model id, and the
 * model is treated as capable of tool calling and structured outputs so
 * operators can point at any model without maintaining the file.
 */
export function implicitModelFor(modelAlias: string): ProviderModel {
  return {
    upstreamModelId: modelAlias,
    toolCalling: true,
    structuredOutputs: true,
    reasoning: false,
    api: "chat-completions",
    freeTier: false,
  };
}

let cachedFile: ProviderFile | undefined;

/**
 * Load the operator-managed provider file. In production the file is required.
 * During local development an inline PROVIDERS_JSON or the repository example
 * file is accepted so the app can boot without host configuration.
 */
export function loadProviderFile(): ProviderFile {
  if (cachedFile) return cachedFile;
  const env = getEnv();
  const filePath = env.PROVIDER_FILE;
  let raw: string | undefined;
  if (existsSync(filePath)) {
    raw = readFileSync(filePath, "utf8");
  } else if (process.env["PROVIDERS_JSON"]) {
    raw = process.env["PROVIDERS_JSON"];
  } else if (env.NODE_ENV !== "production") {
    const example = new URL("../../../config/providers.example.json", import.meta.url);
    if (existsSync(example.pathname)) raw = readFileSync(example, "utf8");
  }
  if (!raw) {
    throw new Error(
      `Provider configuration file ${filePath} is missing. Create it (see config/providers.example.json) or export PROVIDERS_JSON.`,
    );
  }
  cachedFile = providerFileSchema.parse(JSON.parse(raw));
  return cachedFile;
}

/** Resolve the single configured LLM_MODEL (provider:model form). */
export function resolveConfiguredModel(file: ProviderFile = loadProviderFile()): ResolvedModel {
  const raw = process.env["LLM_MODEL"]?.trim();
  if (!raw) throw new Error("No LLM_MODEL is configured");
  return resolveProviderModel(raw, file);
}

function resolveProviderModel(identifier: string, file: ProviderFile): ResolvedModel {
  const separatorIndex = identifier.indexOf(":");
  const providerId = separatorIndex === -1 ? "" : identifier.slice(0, separatorIndex).trim();
  const modelAlias = separatorIndex === -1 ? "" : identifier.slice(separatorIndex + 1).trim();
  if (!providerId || !modelAlias) {
    throw new Error(`Model identifier ${identifier} must use provider:model form`);
  }
  const profile = providerProfileFor(providerId, file);
  const model = profile.models[modelAlias] ?? implicitModelFor(modelAlias);
  return { providerId, modelAlias, profile, model };
}

export function requireModelCapabilities(
  resolved: ResolvedModel,
  required: { toolCalling?: boolean; structuredOutputs?: boolean; minContextWindow?: number },
): void {
  if (required.toolCalling && !resolved.model.toolCalling) {
    throw new Error(`Model ${resolved.providerId}:${resolved.modelAlias} does not declare tool-calling support`);
  }
  if (required.structuredOutputs && !resolved.model.structuredOutputs) {
    throw new Error(`Model ${resolved.providerId}:${resolved.modelAlias} does not declare structured-output support`);
  }
  if (required.minContextWindow !== undefined) {
    const window = resolved.model.contextWindow;
    if (window !== undefined && window < required.minContextWindow) {
      throw new Error(
        `Model ${resolved.providerId}:${resolved.modelAlias} context window ${window} is below the required ${required.minContextWindow}`,
      );
    }
  }
}
