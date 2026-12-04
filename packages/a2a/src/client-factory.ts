import type { AgentCard } from "@a2a-js/sdk";
import {
  ClientFactory,
  JsonRpcTransportFactory,
  RestTransportFactory,
  type Client as ClientType,
  type ClientFactoryOptions,
} from "@a2a-js/sdk/client";
import { getEnv } from "@robinhood-agent/config";
import { buildOutboundHeaders, createSameOriginProtocolFetch, validateUrlForEgress } from "@robinhood-agent/remote-security";
import { A2aError } from "./errors.js";
import { A2A_OUTBOUND_BINDING_SCHEMA, A2A_PROTOCOL_VERSION, type OutboundA2aBinding } from "./constants.js";

/** Use only the reviewed interface; never let the SDK choose another endpoint from an Agent Card. */
export async function createA2aClient(input: {
  interfaceUrl: string;
  interfaceOrigin: string;
  binding: OutboundA2aBinding;
  tenant: string | null;
  label: string;
  headers: Record<string, string>;
  onHttpErrorStatus?: (status: number) => void;
}): Promise<ClientType> {
  const binding = A2A_OUTBOUND_BINDING_SCHEMA.safeParse(input.binding);
  if (!binding.success) throw new A2aError("a2a_interface_unsupported");
  const validated = await validateUrlForEgress(input.interfaceUrl);
  if (validated.origin !== input.interfaceOrigin) throw new A2aError("a2a_interface_unsupported");
  const env = getEnv();
  const protocolFetch = createSameOriginProtocolFetch({
    origin: input.interfaceOrigin,
    allowSameOriginRedirects: 0,
    timeoutMs: env.MCP_TOOL_TIMEOUT_MS,
    maxResponseBytes: env.MCP_RAW_RESPONSE_MAX_BYTES,
  });
  const credentials = buildOutboundHeaders(input.headers, { allowAuthorization: true });
  const authenticatedFetch: typeof fetch = async (inputValue, init) => {
    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(credentials)) headers.set(name, value);
    const response = await protocolFetch(inputValue, { ...init, headers });
    if (!response.ok) input.onHttpErrorStatus?.(response.status);
    return response;
  };
  const jsonRpc = binding.data === "jsonrpc";
  const transports: ClientFactoryOptions["transports"] = [jsonRpc
    ? new JsonRpcTransportFactory({ fetchImpl: authenticatedFetch })
    : new RestTransportFactory({ fetchImpl: authenticatedFetch })];
  const card: AgentCard = {
    name: input.label,
    description: "",
    version: "",
    provider: undefined,
    supportedInterfaces: [{
      url: input.interfaceUrl,
      protocolBinding: jsonRpc ? "JSONRPC" : "HTTP+JSON",
      tenant: input.tenant ?? "",
      protocolVersion: A2A_PROTOCOL_VERSION,
    }],
    capabilities: { streaming: false, pushNotifications: false, extensions: [], extendedAgentCard: false },
    securitySchemes: {},
    securityRequirements: [],
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    skills: [],
    signatures: [],
  };
  return new ClientFactory({ transports, clientConfig: {} }).createFromAgentCard(card);
}

