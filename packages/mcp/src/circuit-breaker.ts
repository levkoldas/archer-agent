import { getEnv } from "@robinhood-agent/config";
import { McpError } from "./errors.js";

/**
 * Per-connection runtime resilience (C-14): bounded concurrency semaphore,
 * token-bucket rate limit, and a circuit breaker keyed by connection id.
 * Authorization still comes from PostgreSQL; a circuit-open result is
 * structured and retryable and never changes approval state.
 */

const SEMAPHORES = new Map<string, Semaphore>();
const CIRCUITS = new Map<string, CircuitState>();
const BUCKETS = new Map<string, TokenBucket>();

type CircuitState = {
  failures: number;
  openUntil: number;
  halfOpenProbes: number;
  halfOpenInFlight: number;
};

class Semaphore {
  readonly #limit: number;
  #active = 0;
  readonly #waiters: Array<() => void> = [];

  constructor(limit: number) {
    this.#limit = limit;
  }

  async acquire(): Promise<() => void> {
    if (this.#active < this.#limit) {
      this.#active += 1;
      return this.#release;
    }
    await new Promise<void>((resolve) => this.#waiters.push(resolve));
    this.#active += 1;
    return this.#release;
  }

  readonly #release = (): void => {
    this.#active -= 1;
    const next = this.#waiters.shift();
    if (next) next();
  };
}

class TokenBucket {
  readonly #capacity: number;
  readonly #refillPerMs: number;
  #tokens: number;
  #lastRefill: number;

  constructor(capacity: number, refillPerMs: number) {
    this.#capacity = capacity;
    this.#refillPerMs = refillPerMs;
    this.#tokens = capacity;
    this.#lastRefill = Date.now();
  }

  take(tokens = 1): boolean {
    const now = Date.now();
    this.#tokens = Math.min(this.#capacity, this.#tokens + (now - this.#lastRefill) * this.#refillPerMs);
    this.#lastRefill = now;
    if (this.#tokens < tokens) return false;
    this.#tokens -= tokens;
    return true;
  }
}

function semaphoreFor(connectionId: string): Semaphore {
  let semaphore = SEMAPHORES.get(connectionId);
  if (!semaphore) {
    semaphore = new Semaphore(getEnv().MCP_MAX_CONCURRENT_CALLS_PER_CONNECTION);
    SEMAPHORES.set(connectionId, semaphore);
  }
  return semaphore;
}

function bucketFor(connectionId: string): TokenBucket {
  let bucket = BUCKETS.get(connectionId);
  if (!bucket) {
    const perMinute = getEnv().MCP_RATE_LIMIT_PER_MINUTE;
    bucket = new TokenBucket(perMinute, perMinute / 60_000);
    BUCKETS.set(connectionId, bucket);
  }
  return bucket;
}

function circuitFor(connectionId: string): CircuitState {
  let circuit = CIRCUITS.get(connectionId);
  if (!circuit) {
    circuit = { failures: 0, openUntil: 0, halfOpenProbes: 0, halfOpenInFlight: 0 };
    CIRCUITS.set(connectionId, circuit);
  }
  return circuit;
}

function isCircuitOpen(connectionId: string): boolean {
  const circuit = circuitFor(connectionId);
  if (circuit.openUntil === 0) return false;
  if (Date.now() >= circuit.openUntil) {
    // Half-open: allow one probe.
    if (circuit.halfOpenInFlight > 0 || circuit.halfOpenProbes >= getEnv().MCP_CIRCUIT_HALF_OPEN_PROBES) {
      return true;
    }
    circuit.halfOpenProbes += 1;
    circuit.halfOpenInFlight += 1;
    return false;
  }
  return true;
}

function recordCircuitSuccess(connectionId: string): void {
  const circuit = circuitFor(connectionId);
  if (circuit.halfOpenInFlight > 0) circuit.halfOpenInFlight -= 1;
  if (circuit.openUntil !== 0 || circuit.failures > 0) {
    circuit.failures = 0;
    circuit.openUntil = 0;
    circuit.halfOpenProbes = 0;
  }
}

function recordCircuitFailure(connectionId: string): void {
  const circuit = circuitFor(connectionId);
  circuit.failures += 1;
  if (circuit.failures >= getEnv().MCP_CIRCUIT_FAILURE_THRESHOLD) {
    circuit.openUntil = Date.now() + getEnv().MCP_CIRCUIT_OPEN_SECONDS * 1_000;
    circuit.failures = 0;
    circuit.halfOpenProbes = 0;
  }
}

export async function withConnectionBudget<T>(
  connectionId: string,
  fn: () => Promise<T>,
): Promise<T> {
  // Self-maintaining: prune only when per-connection state exceeds the bound
  // (cheap no-op otherwise), so no external timer is needed.
  pruneIdleConnectionBudgets();
  if (isCircuitOpen(connectionId)) {
    throw new McpError("mcp_circuit_open", { status: 429 });
  }
  if (!bucketFor(connectionId).take(1)) {
    throw new McpError("mcp_rate_limited", { status: 429 });
  }
  const release = await semaphoreFor(connectionId).acquire();
  try {
    const result = await fn();
    recordCircuitSuccess(connectionId);
    return result;
  } catch (error) {
    recordCircuitFailure(connectionId);
    throw error;
  } finally {
    release();
  }
}

/** Expire idle per-connection state to avoid unbounded process growth. */
function pruneIdleConnectionBudgets(): void {
  if (CIRCUITS.size > 1_000) {
    for (const [id, circuit] of CIRCUITS) {
      if (circuit.openUntil === 0 && circuit.failures === 0 && Math.random() < 0.1) CIRCUITS.delete(id);
    }
  }
  if (BUCKETS.size > 1_000) {
    for (const id of BUCKETS.keys()) {
      if (Math.random() < 0.1) BUCKETS.delete(id);
    }
  }
  if (SEMAPHORES.size > 1_000) {
    for (const id of SEMAPHORES.keys()) {
      if (Math.random() < 0.1) SEMAPHORES.delete(id);
    }
  }
}
