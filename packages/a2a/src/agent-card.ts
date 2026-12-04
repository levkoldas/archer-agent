import type { AgentCard, AgentCapabilities, AgentInterface, AgentSkill} from "@a2a-js/sdk";
import { type SecurityScheme } from "@a2a-js/sdk";
import { getEnv } from "@robinhood-agent/config";
import { A2A_PROTOCOL_VERSION } from "./constants.js";
import type { PublicA2aSkillId } from "./constants.js";

/**
 * Public Archer Agent Card builder (§7). The card is source-controlled through
 * this typed builder, enriched only with deployment-origin configuration. It
 * is never an administrator-editable JSON blob.
 */

const PUBLIC_SKILL_DEFINITIONS: readonly {
  id: PublicA2aSkillId;
  name: string;
  description: string;
  tags: string[];
  examples: string[];
  inputModes: string[];
  outputModes: string[];
}[] = [
  {
    id: "market-research",
    name: "Market Research",
    description:
      "Public market and tokenized-stock research using deterministic market data, equity research, and public chain reads. Never portfolio/account data or trade proposals.",
    tags: ["market", "research", "stock-tokens"],
    examples: ["Compare recent market conditions for major indices.", "Research a public company's fundamentals."],
    inputModes: ["text/plain"],
    outputModes: ["text/plain", "application/json"],
  },
  {
    id: "asset-explanation",
    name: "Asset Explanation",
    description:
      "Explain symbols, tokenized assets, networks, and contracts using public registries and read-only contract data.",
    tags: ["assets", "explain", "networks"],
    examples: ["What is a Stock Token?", "Explain this contract's verified metadata."],
    inputModes: ["text/plain"],
    outputModes: ["text/plain", "application/json"],
  },
  {
    id: "research-comparison",
    name: "Research Comparison",
    description:
      "Compare public companies and assets and produce bounded analysis artifacts using the equity research workspace and public price data.",
    tags: ["compare", "analysis"],
    examples: ["Compare two public companies on revenue and margins."],
    inputModes: ["text/plain"],
    outputModes: ["text/plain", "application/json"],
  },
  {
    id: "archer-capabilities",
    name: "Archer Capabilities",
    description:
      "Explain available Archer capabilities and the human flows required to use them. Never invokes side effects.",
    tags: ["capabilities"],
    examples: ["What can Archer do?"],
    inputModes: ["text/plain"],
    outputModes: ["text/plain"],
  },
];

/** Build the public Agent Card. A2A is native: all three bindings and every
 *  capability are always advertised from actual configured URLs (§7). */
export function buildPublicAgentCard(): AgentCard {
  const env = getEnv();
  const publicOrigin = env.A2A_PUBLIC_ORIGIN;
  const grpcPublicUrl = env.A2A_GRPC_PUBLIC_URL;
  const interfaces: AgentInterface[] = [
    {
      url: new URL("/a2a/v1", publicOrigin).href,
      protocolBinding: "HTTP+JSON",
      tenant: "",
      protocolVersion: A2A_PROTOCOL_VERSION,
    },
    {
      url: new URL("/a2a/v1/jsonrpc", publicOrigin).href,
      protocolBinding: "JSONRPC",
      tenant: "",
      protocolVersion: A2A_PROTOCOL_VERSION,
    },
    {
      url: grpcPublicUrl,
      protocolBinding: "GRPC",
      tenant: "",
      protocolVersion: A2A_PROTOCOL_VERSION,
    },
  ];
  const skills: AgentSkill[] = PUBLIC_SKILL_DEFINITIONS.map((definition) => ({
    id: definition.id,
    name: definition.name,
    description: definition.description,
    tags: definition.tags,
    examples: definition.examples,
    inputModes: definition.inputModes,
    outputModes: definition.outputModes,
    securityRequirements: [],
  }));
  const securitySchemes: Record<string, SecurityScheme> = {
    archerServiceToken: {
      scheme: {
        $case: "httpAuthSecurityScheme",
        value: { description: "Archer service token", scheme: "Bearer", bearerFormat: "Archer service token" },
      },
    },
  };
  const capabilities: AgentCapabilities = {
    streaming: true,
    pushNotifications: true,
    extensions: [{
      uri: new URL("/.well-known/agent-card.json#archer-push-verification-v1", publicOrigin).href,
      description: "Push callbacks must echo the validation challenge in a successful response, as plain text or as a JSON challenge field. HMAC-SHA256 covers the delivery ID, event sequence, timestamp, nonce, and exact UTF-8 body joined by newlines; the signature is lowercase hexadecimal.",
      required: false,
      params: undefined,
    }],
    extendedAgentCard: true,
  };
  const card: AgentCard = {
    name: "Archer Agent",
    description: "A security-bounded market, equity, and Robinhood Chain research agent.",
    supportedInterfaces: interfaces,
    provider: { url: publicOrigin, organization: "Archer" },
    version: "1.0.0",
    capabilities,
    securitySchemes,
    securityRequirements: [{ schemes: { archerServiceToken: { list: [] } } }],
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    skills,
    signatures: [],
  };
  return card;
}

/** Build the authenticated extended Agent Card for one principal (§7.6). */
export function buildExtendedAgentCard(input: {
  principalId: string;
  tenantId: string;
  permittedSkillIds: readonly string[];
}): AgentCard {
  const base = buildPublicAgentCard();
  const permitted = new Set(input.permittedSkillIds);
  return {
    ...base,
    skills: base.skills.filter((skill) => permitted.has(skill.id)),
  };
}
