/**
 * A2A protocol smoke command (§29.2). Operator/deployment smoke only — NOT a
 * test package. Uses the pinned official A2A client SDK and non-production
 * credentials. For a transport-only check, keep task workers stopped so the
 * synthetic task can be inspected and canceled without any provider calls.
 *
 * Usage:
 *   tsx scripts/smoke-a2a.mts --binding rest --base-url https://app.example.com/a2a/v1
 *   tsx scripts/smoke-a2a.mts --all-bindings --base-url ... --grpc-url ... --credential-env A2A_SMOKE_TOKEN
 * Use an https:// host for a TLS gRPC listener, or a loopback host:port for plaintext.
 */
import { randomUUID } from "node:crypto";
import { A2A_VERSION_HEADER, Role, TaskState, canonicalizeAgentCard, verifyAgentCardSignature, type AgentCard } from "@a2a-js/sdk";
import { ClientFactory, JsonRpcTransportFactory, RestTransportFactory } from "@a2a-js/sdk/client";
import { ExtendedAgentCardNotConfiguredError } from "@a2a-js/sdk/errors";
import { credentials } from "@grpc/grpc-js";
import { GrpcTransportFactory } from "@a2a-js/sdk/client/grpc";

const args = parseArgs(process.argv.slice(2));

type Binding = "rest" | "jsonrpc" | "grpc";
const binding = args["--binding"] ?? "rest";
if (binding !== "rest" && binding !== "jsonrpc" && binding !== "grpc") {
  throw new Error("--binding must be rest, jsonrpc, or grpc");
}
const baseUrl = args["--base-url"] ?? "http://127.0.0.1:3001/a2a/v1";
const grpcUrl = args["--grpc-url"] ?? "127.0.0.1:3002";
const credentialEnv = args["--credential-env"] ?? "A2A_SMOKE_TOKEN";
const token = process.env[credentialEnv];

if (!token) {
  console.error(`Missing smoke credential: set ${credentialEnv}`);
  process.exit(2);
}

function parseArgs(argv: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value) continue;
    if (value.startsWith("--")) {
      const next = argv[index + 1];
      if (next && !next.startsWith("--")) {
        result[value] = next;
        index += 1;
      } else {
        result[value] = "true";
      }
    }
  }
  return result;
}

function ok(name: string): void {
  console.log(`  ✓ ${name}`);
}

async function fetchCard(cardUrl: string): Promise<AgentCard> {
  const response = await fetch(cardUrl, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`Agent Card fetch failed: ${response.status}`);
  return (await response.json()) as AgentCard;
}

async function verifyCard(card: AgentCard, cardUrl: string): Promise<void> {
  const canonical = canonicalizeAgentCard(card);
  if (!canonical) throw new Error("Agent Card canonicalization failed");
  if ((card.signatures ?? []).length === 0) {
    console.warn("  ! unsigned card (allowed only for custom non-production smoke)");
    return;
  }
  const jwksUrl = new URL("/.well-known/jwks.json", cardUrl);
  const jwks = (await (await fetch(jwksUrl)).json()) as { keys: Array<{ kid?: string; kty?: string; x?: string; y?: string; crv?: string; alg?: string }> };
  const verifier = verifyAgentCardSignature(async (kid) => {
    const key = jwks.keys.find((candidate) => candidate.kid === kid);
    if (!key) throw new Error(`No JWKS key for kid ${kid}`);
    return key as never;
  });
  await verifier(card);
  ok("Agent Card signature verified against published JWKS");
}

function buildClient(card: AgentCard, binding: Binding) {
  const protocolBinding = binding === "rest" ? "HTTP+JSON" : binding === "grpc" ? "GRPC" : "JSONRPC";
  const selected = card.supportedInterfaces.find((entry) => entry.protocolBinding === protocolBinding && entry.protocolVersion === "1.0");
  if (!selected) throw new Error(`Agent Card does not advertise A2A 1.0 via ${binding}`);
  let url = baseUrl.replace(/\/$/, "");
  let transport;
  if (binding === "grpc") {
    const endpoint = new URL(grpcUrl.includes("://") ? grpcUrl : `http://${grpcUrl}`);
    const secure = endpoint.protocol === "https:";
    if (!secure && (endpoint.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(endpoint.hostname))) {
      throw new Error("Plaintext gRPC smoke endpoints must be loopback addresses");
    }
    if (endpoint.username || endpoint.password || endpoint.pathname !== "/" || endpoint.search || endpoint.hash) {
      throw new Error("The gRPC smoke endpoint must contain only a host and port");
    }
    url = `${endpoint.hostname}:${endpoint.port || (secure ? "443" : "80")}`;
    transport = new GrpcTransportFactory({
      grpcChannelCredentials: secure ? credentials.createSsl() : credentials.createInsecure(),
      grpcCallOptions: { deadline: new Date(Date.now() + 20_000) },
    });
  } else if (binding === "jsonrpc") {
    url += "/jsonrpc";
    transport = new JsonRpcTransportFactory();
  } else {
    transport = new RestTransportFactory();
  }
  const factory = new ClientFactory({ transports: [transport], clientConfig: { polling: true } });
  // Verify the published card first, but send the credential only to targets
  // chosen by the operator, not to URLs advertised by the response.
  return factory.createFromAgentCard({ ...card, supportedInterfaces: [{ ...selected, url }] });
}

async function smokeBinding(selected: Binding): Promise<void> {
  console.log(`\n== binding: ${selected} ==`);
  const cardUrl = new URL("/.well-known/agent-card.json", baseUrl).href;
  const card = await fetchCard(cardUrl);
  ok("Agent Card fetched");
  await verifyCard(card, cardUrl);
  const client = await buildClient(card, selected);

  const options = {
    serviceParameters: { authorization: `Bearer ${token}`, [A2A_VERSION_HEADER]: client.protocolVersion },
    signal: AbortSignal.timeout(20_000),
  };
  const sent = await client.sendMessage({
    tenant: "",
    message: {
      messageId: randomUUID(),
      contextId: randomUUID(),
      taskId: "",
      role: Role.ROLE_USER,
      parts: [
        { content: { $case: "text", value: "What capabilities does Archer expose?" }, filename: "", mediaType: "text/plain" },
      ],
      metadata: {},
      extensions: [],
      referenceTaskIds: [],
    },
    configuration: { acceptedOutputModes: ["text/plain"], taskPushNotificationConfig: undefined, returnImmediately: true },
    metadata: { skillId: "archer-capabilities" },
  }, options);
  if (!("id" in sent) || !sent.id) throw new Error("SendMessage did not return a task");
  ok("SendMessage returned a task");

  const task = await client.getTask({ tenant: "", id: sent.id }, options);
  if (task.id !== sent.id) throw new Error("GetTask did not return the submitted task");
  ok("GetTask returned the submitted task");
  const listed = await client.listTasks({ tenant: "", contextId: task.contextId, status: TaskState.TASK_STATE_UNSPECIFIED, pageToken: "" }, options);
  if (!listed.tasks.some(({ id }) => id === sent.id)) throw new Error("ListTasks did not include the submitted task");
  ok("ListTasks included the submitted task");

  const canceled = await client.cancelTask({ tenant: "", id: sent.id }, options);
  if (canceled.status?.state !== TaskState.TASK_STATE_CANCELED) throw new Error("CancelTask did not persist cancellation");
  ok("CancelTask returned CANCELED");

  try {
    await client.transport.getExtendedAgentCard({}, options);
    ok("GetExtendedAgentCard succeeded (scope granted)");
  } catch (error) {
    if (!(error instanceof ExtendedAgentCardNotConfiguredError)) throw error;
    ok("GetExtendedAgentCard is unavailable to this caller");
  }
}

async function smokeVersionRejection(): Promise<void> {
  console.log("\n== version enforcement ==");
  const response = await fetch(`${baseUrl.replace(/\/$/, "")}/jsonrpc`, {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "0.3" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: randomUUID() } }),
  });
  if (response.status !== 400) throw new Error(`Expected HTTP 400 for unsupported version, got ${response.status}`);
  ok(`unsupported A2A-Version rejected (${response.status})`);
}

async function main(): Promise<void> {
  const bindings: Binding[] =
    args["--all-bindings"] === "true"
      ? ["rest", "jsonrpc", "grpc"]
      : [binding];
  for (const selected of bindings) {
    await smokeBinding(selected);
  }
  await smokeVersionRejection();
  console.log("\nA2A smoke completed.");
}

main().catch((error: unknown) => {
  console.error("A2A smoke failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});

