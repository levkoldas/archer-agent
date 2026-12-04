import { MCP_POLICY_REVISION } from "@robinhood-agent/config";
import type { McpCatalogEntry } from "./catalog.js";
import type { McpToolDefinition, McpToolRisk } from "./schemas.js";

const READ_NAME =
  /^(?:get|list|search|find|read|fetch|lookup|describe|inspect|query|retrieve|resolve|check|view|show|calculate|estimate)/i;
const MUTATING_INPUT_KEY =
  /(?:privateKey|seed|signature|signedTransaction|transaction|tx|calldata|recipient|destination|amount|quantity|notional|side|order|write|mutation|broadcast|approval)/i;
const MUTATION_TEXT =
  /\b(?:create|creates|creating|update|updates|updating|delete|deletes|deleting|remove|removes|removing|archive|archives|archiving|write|writes|writing|execute|executes|executing|run|runs|running|submit|submits|submitting|place|places|placing|cancel|cancels|canceling|cancelling|replace|replaces|replacing|modify|modifies|modifying|set|sets|setting|send|sends|sending|transfer|transfers|transferring|swap|swaps|swapping|bridge|bridges|bridging|approve|approves|approving|sign|signs|signing|broadcast|broadcasts|broadcasting|deposit|deposits|depositing|withdraw|withdraws|withdrawing|stake|stakes|staking|unstake|unstakes|unstaking|mint|mints|minting|burn|burns|burning|deploy|deploys|deploying|refresh|refreshes|refreshing|trigger|triggers|triggering|publish|publishes|publishing|upload|uploads|uploading|patch|post|put|order|orders|ordering|trade|trades|trading)\b/i;

/**
 * Structured policy classification (C-08). The decision is conservative
 * EVIDENCE, never proof of absence of side effects. UI language must say
 * "policy-classified as read-like", not "guaranteed read-only".
 */
export type ToolPolicyDecision = {
  permission: "blocked" | "allow_read";
  risk: McpToolRisk;
  reason: string;
  confidence: number;
  evidence: string[];
  policyRevision: string;
  reviewedBlock: boolean;
};

function schemaKeys(value: unknown, keys: string[] = [], depth = 0): string[] {
  if (depth > 8 || !value || typeof value !== "object") return keys;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    keys.push(key);
    schemaKeys(child, keys, depth + 1);
  }
  return keys;
}

function annotationDenies(tool: McpToolDefinition): boolean {
  const annotations = tool.annotations ?? {};
  return annotations["readOnlyHint"] === false || annotations["destructiveHint"] === true;
}

function containsUnsafeReference(value: unknown, depth = 0): boolean {
  if (depth > 32 || !value || typeof value !== "object") return depth > 32;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (
      (key === "$ref" || key === "$dynamicRef" || key === "$recursiveRef") &&
      (typeof child !== "string" || !child.startsWith("#"))
    ) {
      return true;
    }
    if (containsUnsafeReference(child, depth + 1)) return true;
  }
  return false;
}

function containsMutationText(value: unknown, depth = 0): boolean {
  if (depth > 32) return true;
  if (typeof value === "string") return MUTATION_TEXT.test(value);
  if (Array.isArray(value)) return value.some((child) => containsMutationText(child, depth + 1));
  if (!value || typeof value !== "object") return false;
  return Object.values(value as Record<string, unknown>).some((child) => containsMutationText(child, depth + 1));
}

function toolTextIndicatesMutation(tool: McpToolDefinition): boolean {
  const text = `${tool.name} ${tool.title ?? ""} ${tool.description ?? ""}`
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ");
  return MUTATION_TEXT.test(text);
}

function blocked(reason: string, evidence: string[], policyRevision: string, reviewedBlock: boolean): ToolPolicyDecision {
  return {
    permission: "blocked",
    risk: "blocked",
    reason,
    confidence: 0.95,
    evidence,
    policyRevision,
    reviewedBlock,
  };
}

function allowed(
  reason: string,
  evidence: string[],
  policyRevision: string,
  confidence = 0.7,
): ToolPolicyDecision {
  return {
    permission: "allow_read",
    risk: "read",
    reason,
    confidence,
    evidence,
    policyRevision,
    reviewedBlock: false,
  };
}

export function evaluateToolPolicy(tool: McpToolDefinition, catalog?: McpCatalogEntry): ToolPolicyDecision {
  const policyRevision = catalog ? `${MCP_POLICY_REVISION}:${catalog.revision}` : MCP_POLICY_REVISION;
  const reviewedBlock = Boolean(catalog?.blockedTools[tool.name]);
  if (containsUnsafeReference(tool.inputSchema) || containsUnsafeReference(tool.outputSchema)) {
    return blocked(
      "Only bounded local JSON Schema references are supported.",
      ["external_schema_reference"],
      policyRevision,
      reviewedBlock,
    );
  }
  if (tool.execution?.taskSupport === "required") {
    return blocked(
      "Task-required MCP tools are not supported by Archer's synchronous read-only runtime.",
      ["task_required_execution"],
      policyRevision,
      reviewedBlock,
    );
  }
  if (annotationDenies(tool)) {
    return blocked(
      "Server annotations indicate mutation or destructive behavior.",
      ["server_annotation_read_only_hint_false", "server_annotation_destructive_hint_true"],
      policyRevision,
      reviewedBlock,
    );
  }
  if (schemaKeys(tool.inputSchema).some((key) => MUTATING_INPUT_KEY.test(key))) {
    return blocked(
      "Input schema contains transaction or mutation fields.",
      ["mutation_input_field"],
      policyRevision,
      reviewedBlock,
    );
  }
  if (catalog) {
    if (!catalog.allowedTools.includes(tool.name)) {
      return blocked(
        catalog.blockedTools[tool.name] ?? "Tool is not in the source-controlled reviewed allowlist.",
        ["catalog_allowlist_miss"],
        policyRevision,
        reviewedBlock,
      );
    }
    return allowed(
      "Tool matches the source-controlled reviewed read allowlist.",
      ["catalog_allowlist_match"],
      policyRevision,
      0.9,
    );
  }
  if (
    toolTextIndicatesMutation(tool) ||
    containsMutationText(tool.inputSchema) ||
    containsMutationText(tool.outputSchema) ||
    containsMutationText(tool.annotations)
  ) {
    return blocked(
      "Tool name or description indicates an action or mutation.",
      ["mutation_name_or_description", "mutation_schema_text"],
      policyRevision,
      reviewedBlock,
    );
  }
  if (!READ_NAME.test(tool.name) || !tool.description || tool.description.trim().length < 12) {
    return blocked(
      "Custom tools require an unambiguous read-like name and meaningful read-only description.",
      ["custom_read_name_miss", "custom_read_description_miss"],
      policyRevision,
      reviewedBlock,
    );
  }
  return allowed(
    "Tool passed Archer's conservative custom read-only policy; explicit user approval is still required.",
    ["custom_read_name_match", "custom_read_description_match", "no_mutation_signal"],
    policyRevision,
    0.7,
  );
}
