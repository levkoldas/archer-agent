import { AgentCard } from "@a2a-js/sdk";
import { getEnv } from "@robinhood-agent/config";
import { canonicalizeRemoteUrl, createSameOriginProtocolFetch } from "@robinhood-agent/remote-security";
import { A2aError } from "./errors.js";

/**
 * Agent Card discovery (§15.3): fetch through guarded pinned egress with
 * response/media/depth/byte limits. The official SDK type parses the payload;
 * discovery never follows arbitrary redirects.
 */
export async function discoverAgentCard(cardUrl: string | URL): Promise<AgentCard> {
  const validated = canonicalizeRemoteUrl(cardUrl);
  if (validated.url.search || validated.url.hash) throw new A2aError("a2a_card_discovery_failed");
  const fetchImpl = createSameOriginProtocolFetch({
    origin: validated.origin,
    allowSameOriginRedirects: 0,
    timeoutMs: getEnv().MCP_INITIALIZATION_TIMEOUT_MS,
    maxResponseBytes: getEnv().MCP_RAW_RESPONSE_MAX_BYTES,
  });
  const response = await fetchImpl(validated.url, {
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new A2aError("a2a_card_discovery_failed", { status: 502 });
  }
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType !== "application/json" && mediaType !== "application/a2a+json") {
    await response.body?.cancel().catch(() => undefined);
    throw new A2aError("a2a_card_discovery_failed", { status: 415 });
  }
  try {
    const raw = await response.json();
    const parsed = AgentCard.fromJSON(raw);
    return parsed;
  } catch (error) {
    throw new A2aError("a2a_card_discovery_failed", { status: 502, cause: error });
  }
}
