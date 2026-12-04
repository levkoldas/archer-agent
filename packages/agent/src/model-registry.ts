import type { LanguageModel } from "ai";
import {
  implicitModelFor,
  providerProfileFor,
  requireModelCapabilities,
  resolveConfiguredModel,
} from "@robinhood-agent/config";
import type { ResolvedModel } from "@robinhood-agent/config";
import type { ProviderFile } from "@robinhood-agent/config";
import { buildProviderRegistry, languageModelFor, type ProviderRegistry } from "./provider-config.js";

export type { ResolvedModel } from "@robinhood-agent/config";

let registryCache: { file: ProviderFile; registries: Map<string, ProviderRegistry> } | undefined;

type ModelCapabilityRequirements = {
  toolCalling?: boolean;
  structuredOutputs?: boolean;
  minContextWindow?: number;
};

function getProviderRegistry(file: ProviderFile, providerId: string): ProviderRegistry {
  if (!registryCache || registryCache.file !== file) {
    registryCache = { file, registries: new Map() };
  }
  const cached = registryCache.registries.get(providerId);
  if (cached) return cached;
  const registry = buildProviderRegistry(file, [providerId]);
  registryCache.registries.set(providerId, registry);
  return registry;
}

/**
 * Resolve and construct the single configured LLM model (§8). Throws at
 * construction time so a misconfigured LLM_MODEL never reaches the agent loop.
 */
export function languageModelForConfigured(
  file: ProviderFile,
  required: ModelCapabilityRequirements = {},
): { resolved: ResolvedModel; model: LanguageModel } {
  const resolved = resolveConfiguredModel(file);
  requireModelCapabilities(resolved, required);
  return {
    resolved,
    model: languageModelFor(resolved, getProviderRegistry(file, resolved.providerId)),
  };
}

/** Resolve an already-persisted run selection without consulting mutable aliases. */
export function languageModelForSelection(
  selection: { providerId: string; modelAlias: string; upstreamModelId?: string | null },
  file: ProviderFile,
  required: ModelCapabilityRequirements = {},
): { resolved: ResolvedModel; model: LanguageModel } {
  const profile = providerProfileFor(selection.providerId, file);
  const configuredModel = profile.models[selection.modelAlias] ?? implicitModelFor(selection.modelAlias);
  if (selection.upstreamModelId && configuredModel.upstreamModelId !== selection.upstreamModelId) {
    throw new Error(`Pinned model ${selection.providerId}:${selection.modelAlias} changed after the run was created`);
  }
  const resolved: ResolvedModel = {
    providerId: selection.providerId,
    modelAlias: selection.modelAlias,
    profile,
    model: configuredModel,
  };
  requireModelCapabilities(resolved, required);
  return {
    resolved,
    model: languageModelFor(resolved, getProviderRegistry(file, resolved.providerId)),
  };
}

/**
 * Validate the single configured model against every capability the
 * application requires (agent tool calling, structured summaries and
 * automation parsing). Call this during deployment and readiness so operator
 * configuration errors cannot first surface as failed customer requests or
 * background jobs.
 */
export function validateModelRegistry(file: ProviderFile): void {
  languageModelForConfigured(file, { toolCalling: true, structuredOutputs: true });
}

/** Single provider/model boundary for request and worker runtimes. Persisted
 * selections use `selection`, which validates the pinned upstream ID without
 * re-resolving a mutable alias after a side-effect boundary. */
export class ModelRegistryService {
  constructor(private readonly file: ProviderFile) {}

  configured(required: ModelCapabilityRequirements = {}): { resolved: ResolvedModel; model: LanguageModel } {
    return languageModelForConfigured(this.file, required);
  }

  selection(
    selection: { providerId: string; modelAlias: string; upstreamModelId?: string | null },
    required: ModelCapabilityRequirements = {},
  ): { resolved: ResolvedModel; model: LanguageModel } {
    return languageModelForSelection(selection, this.file, required);
  }

  validate(): void {
    validateModelRegistry(this.file);
  }
}
