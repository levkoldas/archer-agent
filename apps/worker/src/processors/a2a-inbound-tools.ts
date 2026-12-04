import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { EquityResearchDbRepository } from "@robinhood-agent/db";

/**
 * Deterministic read tools for inbound equity research skills. Other skills
 * do not construct this repository or expose these tools to the model.
 */
export function buildInboundA2aTools(): ToolSet {
  const repository = new EquityResearchDbRepository();
  return {
    research_security_overview: tool({
      description:
        "Search the local equity research index for a company by ticker or name and return its identity overview with metrics. Read-only public data.",
      inputSchema: z.object({ reference: z.string().trim().min(1).max(64) }).strict(),
      execute: async ({ reference }) => {
        const security = await repository.getSecurity(reference);
        if (!security) return { found: false, reference };
        // The security is already resolved; skip the internal re-resolution.
        const metrics = await repository.listMetricsForSecurity(security);
        return { found: true, security, metrics: metrics.slice(0, 30) };
      },
    }),
    research_company_metrics: tool({
      description:
        "Return derived metrics for a resolved security id. Read-only public data; never a recommendation.",
      inputSchema: z.object({ securityId: z.string().trim().min(1).max(128) }).strict(),
      execute: async ({ securityId }) => {
        const metrics = await repository.listMetrics(securityId);
        return { securityId, metrics: metrics.slice(0, 60) };
      },
    }),
    research_company_filings: tool({
      description: "List SEC filings for a resolved security id. Read-only public data.",
      inputSchema: z.object({ securityId: z.string().trim().min(1).max(128), limit: z.number().int().min(1).max(20).default(10) }).strict(),
      execute: async ({ securityId, limit }) => {
        const { items } = await repository.listFilings(securityId, { limit });
        return { securityId, filings: items.map((filing) => ({ accession: filing.accessionNumber, form: filing.form, filedAt: filing.filedDate, title: filing.title })) };
      },
    }),
    research_company_events: tool({
      description: "List corporate events for a resolved security id. Read-only public data.",
      inputSchema: z.object({ securityId: z.string().trim().min(1).max(128) }).strict(),
      execute: async ({ securityId }) => {
        const events = await repository.listEvents(securityId, 20);
        return { securityId, events };
      },
    }),
    research_company_peers: tool({
      description: "List peer companies for a resolved security id. Read-only public data.",
      inputSchema: z.object({ securityId: z.string().trim().min(1).max(128) }).strict(),
      execute: async ({ securityId }) => {
        const peers = await repository.listPeers(securityId, 20);
        return { securityId, peers };
      },
    }),
  };
}
