import { RateLimiterRedis, RateLimiterRes } from "rate-limiter-flexible";
import { CACHE_NAMESPACES, getEnv } from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";
import { getCacheRedis } from "@robinhood-agent/queue";
import { DomainError, RateLimited } from "@robinhood-agent/shared";

const log = createLogger({ component: "web-rate-limit" });

/**
 * Distributed rate limits on the ephemeral Valkey instance (§15.7). Limits
 * apply by both user and IP where listed. Quota rejections are HTTP 429;
 * store failures fail closed with HTTP 503.
 */
function limiter(key: string, points: number, durationSeconds: number, blockSeconds?: number): RateLimiterRedis {
  return new RateLimiterRedis({
    storeClient: getCacheRedis(),
    keyPrefix: `${CACHE_NAMESPACES.rate}${key}`,
    points,
    duration: durationSeconds,
    ...(blockSeconds ? { blockDuration: blockSeconds } : {}),
  });
}

export const authAttemptLimiter = limiter("auth", 10, 60, 60);
export const authSecurityMutationLimiter = limiter("auth-security", 12, 300, 300);
export const agentRequestLimiter = limiter("agent", 30, 60, 30);
export const guestAgentRequestLimiter = limiter("guest-agent", 12, 60, 60);
export const holderAgentRequestLimiter = limiter("holder-agent", 60, 60, 30);
export const connectCallbackLimiter = limiter("robinhood-connect", 5, 300, 300);
export const mcpConnectionMutationLimiter = limiter("mcp-connection", 20, 300, 300);
export const approvalDecisionLimiter = limiter("approval", 20, 60, 30);
export const marketDataLimiter = limiter("market-data", 60, 60, 30);
export const automationMutationLimiter = limiter("automation", 15, 60, 30);
export const equityResearchBriefLimiter = limiter(
  "equity-research-brief",
  getEnv().EQUITY_RESEARCH_BRIEF_RATE_LIMIT_PER_DAY,
  86_400,
  300,
);
export const equityResearchDocumentRequestLimiter = limiter("equity-research-document-request", 20, 86_400, 300);
export const tokenMediaUploadLimiter = limiter(
  "token-media-upload",
  getEnv().TOKEN_MEDIA_MAX_UPLOADS_PER_HOUR,
  3_600,
  300,
);

export async function consumeOrThrow(limiterInstance: RateLimiterRedis, key: string): Promise<void> {
  try {
    await limiterInstance.consume(key);
  } catch (error) {
    if (error instanceof RateLimiterRes && Number.isFinite(error.msBeforeNext) && error.msBeforeNext >= 0) {
      throw new RateLimited(Math.max(1, Math.ceil(error.msBeforeNext / 1000)));
    }
    log.warn({ err: error }, "Request limiter unavailable");
    throw new DomainError("external_dependency_unavailable", "Request limiter unavailable", 503);
  }
}

export const tokenAnalysisReadLimiter = limiter("token-analysis-read", 180, 60);
export const tokenAnalysisMutationLimiter = limiter("token-analysis-mutation", 20, 60);
export const tokenAnalysisExportLimiter = limiter("token-analysis-export", 10, 60);
