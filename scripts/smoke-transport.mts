/**
 * End-to-end transport smoke test against a public Streamable HTTP MCP server
 * (CoinGecko, no auth). Exercises: guarded URL/DNS validation, the official
 * MCP SDK Streamable HTTP transport, the AI SDK MCP client over the custom
 * transport, protocol negotiation, and tools/list.
 */
import { createMCPClient } from "../node_modules/.pnpm/@ai-sdk+mcp@2.0.34_zod@4.4.3/node_modules/@ai-sdk/mcp/dist/index.js";
import { createArcherStreamableHttpTransport, validateRemoteUrl } from "../packages/mcp/dist/internal.js";

const endpointValue = "https://mcp.api.coingecko.com/mcp";
const validated = await validateRemoteUrl(endpointValue);
console.log("validated origin:", validated.origin, "path:", validated.url.pathname);

const transport = createArcherStreamableHttpTransport({
  endpoint: validated.url.href,
  endpointOrigin: validated.origin,
  allowSameOriginRedirects: 1,
  initializationTimeoutMs: 20_000,
  timeoutMs: 20_000,
});

const client = await createMCPClient({
  clientName: "archer-agent-transport-smoke",
  version: "0.0.1",
  transport,
  initializationOptions: { signal: AbortSignal.timeout(20_000) },
  maxRetries: 0,
  onUncaughtError(error) {
    console.log("uncaught error:", error instanceof Error ? error.message : String(error));
  },
});

console.log("server name:", client.serverInfo.name);
console.log("server version:", client.serverInfo.version);
console.log("negotiated protocol:", client.initializeResult.protocolVersion);
console.log("capabilities:", JSON.stringify(client.initializeResult.capabilities));

const listed = await client.listTools({ options: { signal: AbortSignal.timeout(20_000) } });
console.log("tools listed:", listed.tools.length);
console.log("first tool:", listed.tools[0]?.name);

await client.close();
console.log("TRANSPORT SMOKE PASSED");
