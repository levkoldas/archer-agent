import { Client, SdkHttpError, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { ToolSchema } from "@modelcontextprotocol/core";
import { getEnv, MCP_LIMITS } from "@robinhood-agent/config";
import { invalidateDiscoveryCache } from "./discovery-cache.js";
import { McpError, classifyMcpError, type McpErrorPhase } from "./errors.js";
import type { McpConnectionRow } from "./repository.js";
import { mcpToolDefinitionSchema, type McpToolDefinition } from "./schemas.js";
import { createMcpProtocolFetch } from "./transport.js";
import type { McpServerSnapshot } from "./session.js";

function definitionBytes(value: unknown, depth = 0): number {
  if (depth > 32) throw new McpError("mcp_tool_schema_invalid", { status: 422 });
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) definitionBytes(child, depth + 1);
  }
  if (depth !== 0) return 0;
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new McpError("mcp_tool_schema_invalid", { status: 422 });
  const bytes = Buffer.byteLength(serialized);
  if (bytes > MCP_LIMITS.toolDefinitionBytes) throw new McpError("mcp_tool_schema_invalid", { status: 422 });
  return bytes;
}

const NON_PROPERTY_SUBSCHEMAS = [
  "items", "prefixItems", "contains", "additionalProperties", "unevaluatedProperties",
  "unevaluatedItems", "propertyNames", "oneOf", "anyOf", "allOf", "not", "if", "then", "else",
];
const SUBSCHEMA_MAPS = ["patternProperties", "dependentSchemas", "$defs", "definitions"];

// Explicit SDK requests return an unfiltered page. Keep the modern
// Streamable HTTP rule that tools with invalid parameter header declarations
// must not be exposed, even when Archer, rather than the SDK, walks the pages.
function hasValidMirroredHeaders(inputSchema: Record<string, unknown>): boolean {
  const names = new Set<string>();
  function visit(value: unknown, position: "root" | "property" | "unreachable"): boolean {
    if (!value || typeof value !== "object") return true;
    const schema = value as Record<string, unknown>;
    if (Object.hasOwn(schema, "x-mcp-header")) {
      const header = schema["x-mcp-header"];
      const type = schema["type"];
      if (
        position !== "property" ||
        typeof header !== "string" ||
        !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(header) ||
        (type !== "string" && type !== "integer" && type !== "boolean")
      ) return false;
      const name = header.toLowerCase();
      if (names.has(name)) return false;
      names.add(name);
    }
    const properties = schema["properties"];
    if (properties && typeof properties === "object") {
      for (const child of Object.values(properties)) {
        if (!visit(child, position === "unreachable" ? "unreachable" : "property")) return false;
      }
    }
    for (const key of NON_PROPERTY_SUBSCHEMAS) {
      const child = schema[key];
      if (Array.isArray(child) ? !child.every((item) => visit(item, "unreachable")) : !visit(child, "unreachable")) {
        return false;
      }
    }
    for (const key of SUBSCHEMA_MAPS) {
      const child = schema[key];
      if (child && typeof child === "object" && !Object.values(child).every((item) => visit(item, "unreachable"))) {
        return false;
      }
    }
    return true;
  }
  return visit(inputSchema, "root");
}

/** Generic MCP over one guarded transport and the SDK's native version negotiation. */
export class McpStreamableClient {
  readonly #client: Client;
  readonly #transport: StreamableHTTPClientTransport;
  readonly #connectionId: string;
  #discoveryRevision = 0;
  #invalidating: Promise<void> | undefined;

  private constructor(client: Client, transport: StreamableHTTPClientTransport, connectionId: string) {
    this.#client = client;
    this.#transport = transport;
    this.#connectionId = connectionId;
    client.setNotificationHandler("notifications/tools/list_changed", () => this.#invalidateDiscovery());
  }

  static async connect(
    connection: McpConnectionRow,
    headers: Record<string, string>,
    abortSignal?: AbortSignal,
  ): Promise<McpStreamableClient> {
    const env = getEnv();
    const initializationTimeout = AbortSignal.timeout(env.MCP_INITIALIZATION_TIMEOUT_MS);
    const initializationSignal = abortSignal
      ? AbortSignal.any([abortSignal, initializationTimeout])
      : initializationTimeout;
    let initializing = true;
    const config = {
      endpointOrigin: connection.endpointOrigin,
      maxResponseBytes: env.MCP_RAW_RESPONSE_MAX_BYTES,
      maxSseEventBytes: env.MCP_RAW_RESPONSE_MAX_BYTES,
    };
    const initializeFetch = createMcpProtocolFetch({ ...config, timeoutMs: env.MCP_INITIALIZATION_TIMEOUT_MS });
    const protocolFetch = createMcpProtocolFetch({ ...config, timeoutMs: env.MCP_TOOL_TIMEOUT_MS });
    const transport = new StreamableHTTPClientTransport(new URL(connection.endpointUrl), {
      requestInit: { headers },
      fetch(input, init) {
        if (!initializing) return protocolFetch(input, init);
        const request = new Request(input, init);
        // The SDK can open its existing inbound event channel while connecting.
        // That channel must not inherit the handshake's abort signal.
        if (request.method === "GET") return protocolFetch(request);
        return initializeFetch(request, { signal: AbortSignal.any([request.signal, initializationSignal]) });
      },
    });
    const client = new Client({ name: "archer-agent", version: "1.0.0" }, {
      enforceStrictCapabilities: false,
      versionNegotiation: { mode: "auto" },
      inputRequired: { autoFulfill: false },
    });
    const connected = new McpStreamableClient(client, transport, connection.id);
    try {
      await client.connect(transport, { signal: initializationSignal, timeout: env.MCP_INITIALIZATION_TIMEOUT_MS });
      initializationSignal.throwIfAborted();
      return connected;
    } catch (error) {
      await connected.close().catch(() => process.emitWarning("MCP transport cleanup failed after initialization"));
      throw error;
    } finally {
      initializing = false;
    }
  }

  get snapshot(): McpServerSnapshot {
    const version = this.#client.getNegotiatedProtocolVersion();
    const serverVersion = this.#client.getServerVersion();
    const capabilities = this.#client.getServerCapabilities();
    const snapshot: McpServerSnapshot = {
      serverInfo: serverVersion ?? {},
      capabilities: capabilities ?? {},
    };
    if (serverVersion?.name !== undefined) snapshot.name = serverVersion.name;
    if (serverVersion?.version !== undefined) snapshot.version = serverVersion.version;
    if (version !== undefined) snapshot.protocolVersion = version;
    return snapshot;
  }

  get discoveryRevision(): number {
    return this.#discoveryRevision;
  }

  async waitForDiscoveryInvalidation(): Promise<void> {
    await this.#invalidating;
  }

  #invalidateDiscovery(): void {
    this.#discoveryRevision += 1;
    this.#invalidating ??= this.#flushDiscoveryInvalidations();
  }

  async #flushDiscoveryInvalidations(): Promise<void> {
    let revision: number;
    do {
      revision = this.#discoveryRevision;
      await invalidateDiscoveryCache(this.#connectionId);
    } while (revision !== this.#discoveryRevision);
    this.#invalidating = undefined;
  }

  #requestFailure(error: unknown, phase: McpErrorPhase): McpError {
    if (error instanceof SdkHttpError && error.status === 404 && this.#transport.sessionId !== undefined) {
      // Streamable HTTP distinguishes an expired assigned session from a
      // missing endpoint. Never replay the failed operation.
      this.#invalidateDiscovery();
      return new McpError("mcp_server_unavailable", { status: 502, httpStatus: 404, phase, cause: error });
    }
    return classifyMcpError(error, { phase });
  }

  async listTools(signal: AbortSignal): Promise<McpToolDefinition[]> {
    signal.throwIfAborted();
    if (!this.#client.getServerCapabilities()?.tools) return [];
    const env = getEnv();
    const modern = this.#client.getProtocolEra() === "modern";
    const definitions: McpToolDefinition[] = [];
    const seenNames = new Set<string>();
    const seenCursors = new Set<string>();
    let pages = 0;
    let count = 0;
    let bytes = 0;
    let cursor: string | undefined;
    try {
      do {
        if (++pages > env.MCP_MAX_DISCOVERED_TOOLS + 1) {
          throw new McpError("mcp_tool_discovery_failed", { status: 502, phase: "tool_discovery" });
        }
        const page = await this.#client.request(
          { method: "tools/list", ...(cursor !== undefined ? { params: { cursor } } : {}) },
          { signal, timeout: env.MCP_INITIALIZATION_TIMEOUT_MS },
        );
        count += page.tools.length;
        if (count > env.MCP_MAX_DISCOVERED_TOOLS) throw new McpError("mcp_tool_limit", { status: 422 });
        for (const raw of page.tools) {
          bytes += definitionBytes(raw);
          if (bytes > env.MCP_RAW_RESPONSE_MAX_BYTES) {
            throw new McpError("mcp_response_too_large", { status: 502 });
          }
          if (modern && !hasValidMirroredHeaders(raw.inputSchema)) continue;
          const parsed = mcpToolDefinitionSchema.safeParse(raw);
          if (!parsed.success || seenNames.has(parsed.data.name)) {
            throw new McpError("mcp_tool_schema_invalid", { status: 502 });
          }
          seenNames.add(parsed.data.name);
          definitions.push(parsed.data);
        }
        cursor = page.nextCursor;
        if (cursor !== undefined) {
          if (seenCursors.has(cursor)) {
            throw new McpError("mcp_tool_discovery_failed", { status: 502, phase: "tool_discovery" });
          }
          seenCursors.add(cursor);
        }
      } while (cursor !== undefined);
      signal.throwIfAborted();
      return definitions;
    } catch (error) {
      throw this.#requestFailure(error, "tool_discovery");
    }
  }

  async callTool(definition: McpToolDefinition, input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const timeout = getEnv().MCP_TOOL_TIMEOUT_MS;
    const deadline = AbortSignal.timeout(timeout);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const toolDefinition = ToolSchema.safeParse({
      name: definition.name,
      inputSchema: definition.inputSchema,
      outputSchema: definition.outputSchema,
    });
    if (!toolDefinition.success) throw new McpError("mcp_tool_schema_invalid", { status: 422, cause: toolDefinition.error });
    try {
      return await this.#client.callTool(
        { name: definition.name, arguments: input },
        { signal: requestSignal, timeout, toolDefinition: toolDefinition.data },
      );
    } catch (error) {
      throw this.#requestFailure(error, "tool_execution");
    }
  }

  async close(): Promise<void> {
    try {
      await this.#client.close();
    } finally {
      await this.#invalidating;
    }
  }
}
