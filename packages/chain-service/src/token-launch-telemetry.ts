import { count } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { getCacheRedis } from "@robinhood-agent/queue";
import type { TokenLaunchStatus } from "./token-launch-state.js";

export const tokenLaunchMetricNames = [
  "token_launch_prepare_total",
  "token_launch_policy_denied_total",
  "token_launch_registry_attestation_total",
  "token_launch_simulation_total",
  "token_launch_prepare_duration_seconds",
  "token_launch_wallet_submission_total",
  "token_launch_receipt_duration_seconds",
  "token_launch_receipt_mismatch_total",
  "token_launch_reorg_total",
  "token_launch_status_count",
  "token_launch_rpc_request_total",
  "token_launch_media_upload_total",
] as const;

type MetricName = (typeof tokenLaunchMetricNames)[number];
type Labels = Readonly<Record<string, string>>;
type MetricKind = "counter" | "gauge" | "observation_count" | "observation_sum";
type RpcMethod = "eth_chainId" | "eth_blockNumber" | "eth_getBlockByNumber" | "eth_getCode" | "eth_call" | "eth_getBalance" | "eth_estimateGas" | "eth_getTransactionByHash" | "eth_getTransactionReceipt" | "eth_getTransactionCount";

function field(kind: MetricKind, name: MetricName, labels: Labels): string {
  return JSON.stringify([kind, name, Object.fromEntries(Object.entries(labels).sort(([left], [right]) => left.localeCompare(right)))]);
}

function storageKey(): string {
  return `rhac:metrics:token-launch:${new Date().toISOString().slice(0, 10)}`;
}

async function increment(name: MetricName, labels: Labels, value = 1): Promise<void> {
  const redis = getCacheRedis();
  const key = storageKey();
  await redis.hincrbyfloat(key, field("counter", name, labels), value);
  await redis.expire(key, 90 * 86_400);
}

async function observe(name: MetricName, labels: Labels, value: number): Promise<void> {
  if (!Number.isFinite(value) || value < 0) return;
  const redis = getCacheRedis();
  const key = storageKey();
  await Promise.all([
    redis.hincrbyfloat(key, field("observation_count", name, labels), 1),
    redis.hincrbyfloat(key, field("observation_sum", name, labels), value),
  ]);
  await redis.expire(key, 90 * 86_400);
}

async function gauge(name: MetricName, labels: Labels, value: number): Promise<void> {
  if (!Number.isFinite(value) || value < 0) return;
  const redis = getCacheRedis();
  const key = storageKey();
  await redis.hset(key, field("gauge", name, labels), String(value));
  await redis.expire(key, 90 * 86_400);
}

export const recordTokenLaunchPrepareMetric = (
  result: "success" | "error",
  durationSeconds: number,
  variant: "creator_fees_off" | "creator_fees_on" | "user_selected",
) =>
  Promise.all([
    increment("token_launch_prepare_total", { result, variant }),
    observe("token_launch_prepare_duration_seconds", { variant }, durationSeconds),
  ]).then(() => undefined);

export const recordTokenLaunchPolicyDeniedMetric = (reason: "policy" | "wallet" | "eligibility") =>
  increment("token_launch_policy_denied_total", { reason });

export const recordTokenLaunchAttestationMetric = (result: "success" | "failure", component: "all" | "sdk" | "chain" | "bytecode" | "strategy") =>
  increment("token_launch_registry_attestation_total", { result, component });

export const recordTokenLaunchSimulationMetric = (result: "success" | "failure", errorCode: "none" | "reverted" | "gas" | "balance" | "policy") =>
  increment("token_launch_simulation_total", { result, error_code: errorCode });

export const recordTokenLaunchWalletSubmissionMetric = (result: "submitted" | "ambiguous" | "rejected") =>
  increment("token_launch_wallet_submission_total", { result });

export const recordTokenLaunchReceiptDurationMetric = (durationSeconds: number) =>
  observe("token_launch_receipt_duration_seconds", {}, durationSeconds);

export const recordTokenLaunchReceiptMismatchMetric = (
  reason: "transaction" | "events" | "replacement" | "registry",
) =>
  increment("token_launch_receipt_mismatch_total", { reason });

export const recordTokenLaunchReorgMetric = () => increment("token_launch_reorg_total", {});

export const recordTokenLaunchRpcMetric = (method: RpcMethod, result: "success" | "failure") =>
  increment("token_launch_rpc_request_total", { method, endpoint: "robinhood_chain_primary", result });

export const recordTokenLaunchMediaUploadMetric = (result: "success" | "failure" | "deduplicated", mime: "png" | "jpeg" | "webp" | "unknown") =>
  increment("token_launch_media_upload_total", { result, mime });

export async function refreshTokenLaunchStatusGauges(): Promise<void> {
  const rows = await db.select({ status: schema.tokenLaunch.status, value: count() }).from(schema.tokenLaunch).groupBy(schema.tokenLaunch.status);
  const values = new Map<TokenLaunchStatus, number>(rows.map((row) => [row.status, row.value]));
  await Promise.all(
    schema.tokenLaunchStatusEnum.enumValues.map((status) =>
      gauge("token_launch_status_count", { status }, values.get(status) ?? 0),
    ),
  );
}
