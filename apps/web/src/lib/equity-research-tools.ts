import "server-only";

import type { ToolSet } from "ai";
import { buildEquityResearchReadTools, type EquityResearchGateway } from "@robinhood-agent/agent";
import { enqueueEquityResearchBrief } from "@robinhood-agent/queue";
import { equityResearchBriefs, equityResearchReads } from "./equity-research";
import { consumeOrThrow, equityResearchBriefLimiter } from "./rate-limit";

export function buildEquityResearchTools(context: {
  userId: string;
  modelSelection: { providerId: string; modelAlias: string; upstreamModelId: string };
}): ToolSet {
  const gateway: EquityResearchGateway = {
    universe: (input) => equityResearchReads.universe(input),
    overview: (securityId) => equityResearchReads.overview(securityId, context.userId),
    financials: (securityId, input) => equityResearchReads.financials(securityId, input),
    metrics: (securityId) => equityResearchReads.metrics(securityId),
    filings: (securityId, input) => equityResearchReads.filings(securityId, input),
    filingExcerpts: (securityId, input) => equityResearchReads.filingExcerpts(securityId, input),
    events: (securityId, limit) => equityResearchReads.events(securityId, limit),
    compare: (input) => equityResearchReads.compare(input),
    screen: (input) => equityResearchReads.screen(input),
    peers: (securityId, limit) => equityResearchReads.peers(securityId, limit),
    sources: (securityId) => equityResearchReads.sources(securityId),
    requestBrief: async (securityId, kind) => {
      if (kind === "deterministic") {
        return equityResearchBriefs.deterministicBrief(context.userId, securityId);
      }
      return equityResearchBriefs.queueGeneratedBrief({
        userId: context.userId,
        reference: securityId,
        provider: context.modelSelection.providerId,
        modelAlias: context.modelSelection.modelAlias,
        modelId: context.modelSelection.upstreamModelId,
        authorizeEnqueue: () => consumeOrThrow(equityResearchBriefLimiter, context.userId),
        enqueue: enqueueEquityResearchBrief,
      });
    },
  };
  return buildEquityResearchReadTools(gateway);
}
