import { getEnv, MCP_LIMITS } from "@robinhood-agent/config";
import { endpointPathHash, endpointUrlHash, RemoteBoundaryError, resolvePinnedAddresses } from "@robinhood-agent/remote-security";
import { McpError } from "./errors.js";

// Browser redirects can contain OAuth state and PKCE challenges. Do not
// apply the server-to-server query policy to those authorization URLs.
const CREDENTIAL_QUERY_KEY =
  /(?:token|api[-_]?key|apikey|key|credential|authorization|auth|bearer|password|secret|signature)/i;
export type ValidatedEndpoint = {
  url: URL;
  origin: string;
  endpointUrlHash: string;
  pathHash: string;
  addresses: readonly string[];
};

export async function validateRemoteUrl(value: string | URL): Promise<ValidatedEndpoint> {
  const env = getEnv();
  const raw = value.toString();
  if (raw.length > MCP_LIMITS.endpointUrlLength) throw new McpError("mcp_url_not_allowed");
  let url: URL;
  try {
    url = new URL(raw);
  } catch (error) {
    throw new McpError("mcp_url_not_allowed", { cause: error });
  }
  if ((env.NODE_ENV === "production" && url.protocol !== "https:") || !["https:", "http:"].includes(url.protocol)) {
    throw new McpError("mcp_url_not_allowed");
  }
  if (env.NODE_ENV === "production" && url.port && url.port !== "443") throw new McpError("mcp_url_not_allowed");
  if (url.username || url.password || url.hash) throw new McpError("mcp_url_not_allowed");
  for (const key of url.searchParams.keys())
    if (CREDENTIAL_QUERY_KEY.test(key)) throw new McpError("mcp_url_not_allowed");
  let addresses: readonly string[];
  try {
    addresses = await resolvePinnedAddresses(url.hostname);
  } catch (error) {
    if (!(error instanceof RemoteBoundaryError)) throw error;
    const code = error.code === "remote_dns_not_allowed" ? "mcp_dns_not_allowed"
      : error.code === "remote_request_timed_out" ? "mcp_request_timed_out" : "mcp_server_unavailable";
    throw new McpError(code, { status: error.status, cause: error });
  }
  return {
    url,
    origin: url.origin,
    endpointUrlHash: endpointUrlHash(url),
    pathHash: endpointPathHash(url),
    addresses,
  };
}
