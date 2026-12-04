/**
 * Provider health & circuit breakers (§31.5, §43). A process-lifetime health
 * ledger with per-provider states:
 *   healthy | degraded | rate_limited | temporarily_unavailable |
 *   misconfigured | unsupported
 * tracking latency, last-success time and failure class. Circuit breakers
 * stop a router from repeatedly querying a provider known to be unhealthy,
 * and the LLM receives concise structured failures (provider_circuit_open)
 * instead of opaque exceptions.
 */
type ProviderHealthState =
  | "healthy"
  | "degraded"
  | "rate_limited"
  | "temporarily_unavailable"
  | "misconfigured"
  | "unsupported";

type ProviderFailureClass =
  | "rate_limited"
  | "provider_unauthorized"
  | "provider_unavailable"
  | "timeout"
  | "provider_api_error"
  | "no_liquidity"
  | "unsupported_provider_flow"
  | "unknown";

interface ProviderHealthRecord {
  state: ProviderHealthState;
  latencyMs?: number;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  failureClass?: ProviderFailureClass;
  consecutiveFailures: number;
}

export type CircuitState = "closed" | "open" | "half_open";

const CIRCUIT_OPEN_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 30_000;

const records = new Map<string, ProviderHealthRecord>();

/** Circuit state for a provider. */
export function providerCircuitState(provider: string): CircuitState {
  const record = records.get(provider);
  if (!record || record.consecutiveFailures < CIRCUIT_OPEN_THRESHOLD) return "closed";
  if (record.lastFailureAt) {
    const elapsed = Date.now() - new Date(record.lastFailureAt).getTime();
    if (elapsed > CIRCUIT_COOLDOWN_MS) return "half_open";
  }
  return "open";
}

/** Structured failure for a circuit-open provider. */
export function circuitOpenFailure(provider: string): {
  provider: string;
  code: "provider_circuit_open";
  message: string;
} {
  return {
    provider,
    code: "provider_circuit_open",
    message: `${provider} is temporarily unhealthy; this provider was not queried.`,
  };
}
