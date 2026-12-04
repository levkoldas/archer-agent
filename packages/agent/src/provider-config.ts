import { createAlibaba } from "@ai-sdk/alibaba";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createProviderRegistry, type LanguageModel } from "ai";
import { getApiKey, providerProfileFor } from "@robinhood-agent/config";
import type { ResolvedModel } from "@robinhood-agent/config";
import type { ProviderConfig } from "@robinhood-agent/config";
export type ProviderRegistry = ReturnType<typeof createProviderRegistry>;
type RegistryProvider = Parameters<typeof createProviderRegistry>[0][string];

const GOOGLE_AI_STUDIO_OPENAI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
const OPENCODE_ZEN_BASE_URL = "https://opencode.ai/zen/v1";
const OPENCODE_GO_BASE_URL = "https://opencode.ai/zen/go/v1";
const DEEPSEEK_BASE_URL = "https://api.deepseek.com";

/**
 * Provider factory mapping (§8.1). Credentials are always operator-managed
 * environment variables; provider construction is intentionally deferred
 * until a configured model actually needs the provider.
 */
function createProviderForConfig(
  providerId: string,
  profile: ProviderConfig,
): { provider: unknown; providerId: string } {
  const apiKey = getApiKey(profile.apiKeyEnv);
  switch (profile.kind) {
    case "alibaba":
      return { providerId, provider: createAlibaba({ apiKey }) };
    case "google-ai-studio":
      return {
        providerId,
        provider: createOpenAICompatible({
          name: "google-ai-studio",
          baseURL: GOOGLE_AI_STUDIO_OPENAI_BASE_URL,
          apiKey,
          supportsStructuredOutputs: true,
        }),
      };
    case "openrouter":
      return { providerId, provider: createOpenRouter({ apiKey }) };
    case "opencode":
      return {
        providerId,
        provider: createOpenAICompatible({
          name: "opencode",
          baseURL: OPENCODE_ZEN_BASE_URL,
          apiKey,
        }),
      };
    case "opencode-go":
      return {
        providerId,
        provider: createOpenAICompatible({
          name: "opencode-go",
          baseURL: OPENCODE_GO_BASE_URL,
          apiKey,
        }),
      };
    case "deepseek":
      return {
        providerId,
        provider: createOpenAICompatible({
          name: "deepseek",
          baseURL: DEEPSEEK_BASE_URL,
          apiKey,
        }),
      };
    case "openai-compatible":
      return {
        providerId,
        provider: createOpenAICompatible({
          name: profile.name,
          baseURL: profile.baseURL,
          apiKey,
          ...(profile.headers ? { headers: profile.headers } : {}),
        }),
      };
  }
}

export function buildProviderRegistry(
  file: { providers: Record<string, ProviderConfig> },
  providerIds: Iterable<string>,
): ProviderRegistry {
  const providers = Object.fromEntries(
    [...new Set(providerIds)].map((providerId) => {
      const profile = providerProfileFor(providerId, file);
      const created = createProviderForConfig(providerId, profile);
      return [created.providerId, created.provider];
    }),
  ) as Record<string, RegistryProvider>;
  return createProviderRegistry(providers, { separator: ":" });
}

export function languageModelFor(resolved: ResolvedModel, registry: ProviderRegistry): LanguageModel {
  if (
    (resolved.profile.kind === "opencode" || resolved.profile.kind === "opencode-go") &&
    resolved.model.api === "responses"
  ) {
    const isGo = resolved.profile.kind === "opencode-go";
    const provider = createOpenAI({
      name: isGo ? "opencode-go" : "opencode",
      baseURL: isGo ? OPENCODE_GO_BASE_URL : OPENCODE_ZEN_BASE_URL,
      apiKey: getApiKey(resolved.profile.apiKeyEnv),
    });
    return provider.responses(resolved.model.upstreamModelId);
  }

  // Match the compatible adapter's native JSON Schema response format to
  // the model capability verified by the registry.
  const structuredOutputs = resolved.model.structuredOutputs;
  switch (resolved.profile.kind) {
    case "google-ai-studio":
      return createOpenAICompatible({
        name: "google-ai-studio",
        baseURL: GOOGLE_AI_STUDIO_OPENAI_BASE_URL,
        apiKey: getApiKey(resolved.profile.apiKeyEnv),
        supportsStructuredOutputs: structuredOutputs,
      }).languageModel(resolved.model.upstreamModelId);
    case "opencode":
    case "opencode-go":
      return createOpenAICompatible({
        name: resolved.profile.kind,
        baseURL: resolved.profile.kind === "opencode-go" ? OPENCODE_GO_BASE_URL : OPENCODE_ZEN_BASE_URL,
        apiKey: getApiKey(resolved.profile.apiKeyEnv),
        supportsStructuredOutputs: structuredOutputs,
      }).languageModel(resolved.model.upstreamModelId);
    case "deepseek":
      return createOpenAICompatible({
        name: "deepseek",
        baseURL: DEEPSEEK_BASE_URL,
        apiKey: getApiKey(resolved.profile.apiKeyEnv),
        supportsStructuredOutputs: structuredOutputs,
      }).languageModel(resolved.model.upstreamModelId);
    case "openai-compatible":
      return createOpenAICompatible({
        name: resolved.profile.name,
        baseURL: resolved.profile.baseURL,
        apiKey: getApiKey(resolved.profile.apiKeyEnv),
        ...(resolved.profile.headers ? { headers: resolved.profile.headers } : {}),
        supportsStructuredOutputs: structuredOutputs,
      }).languageModel(resolved.model.upstreamModelId);
    case "alibaba":
    case "openrouter":
      break;
  }
  return registry.languageModel(`${resolved.providerId}:${resolved.model.upstreamModelId}`);
}
