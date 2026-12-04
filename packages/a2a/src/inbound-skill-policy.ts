import type { ToolGroup } from "@robinhood-agent/agent";
import { PUBLIC_A2A_SKILL_IDS, type PublicA2aSkillId } from "./constants.js";

/**
 * Inbound skill-specific tool exposure (§16.5): an inbound A2A task never
 * receives the full interactive Archer surface. This is the main control
 * preventing A2A from becoming a route into user side effects.
 */
const inboundSkillPolicies: Record<PublicA2aSkillId, readonly ToolGroup[]> = {
  "market-research": ["equity_research_read"],
  "asset-explanation": [],
  "research-comparison": ["equity_research_read"],
  "archer-capabilities": [],
};

function isPublicSkillId(value: string): value is PublicA2aSkillId {
  return (PUBLIC_A2A_SKILL_IDS as readonly string[]).includes(value);
}

export function inboundPolicyForSkill(skillId: string): readonly ToolGroup[] | undefined {
  return isPublicSkillId(skillId) ? inboundSkillPolicies[skillId] : undefined;
}
