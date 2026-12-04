import { randomUUID } from "node:crypto";
import { z } from "zod";
import { cacheKeys, type ReadIdentity } from "./key.js";
import {
  envelopeSchema,
  type CacheCodec,
  type CacheOutcome,
  type ProviderObservation,
  type ReadResult,
} from "./observation.js";
import { cachePolicySchema, type CachePolicy, type ReadMode } from "./policy.js";
import { PUBLISH_SCRIPT, READ_SCRIPT } from "./redis-scripts.js";
import {
  abortable,
  delay,
  OriginLimiter,
  ReadDeadlineError,
  ReadOverloadError,
  SingleFlight,
} from "./single-flight.js";

export type RedisPort = {
  readonly status: string;
  call(command: "DELEX", key: string, condition: "IFEQ", value: string): Promise<unknown>;
  eval(script: string, numberOfKeys: number, ...args: (string | number)[]): Promise<unknown>;
  set(key: string, value: string, px: "PX", milliseconds: number, nx: "NX"): Promise<unknown>;
};
export type OriginValue<T> = {
  payload: T;
  sourceAsOf?: string | null;
  originObservedAt?: string;
  freshUntil?: string;
  persist?: boolean;
  sourceBlock?: ProviderObservation<T>["sourceBlock"];
};
export type ReadOptions<T> = {
  identity: ReadIdentity;
  policy: CachePolicy;
  codec: CacheCodec<T>;
  loader: (signal: AbortSignal) => Promise<OriginValue<T>>;
  mode?: ReadMode;
  signal?: AbortSignal;
  isolated?: boolean;
  mutation?: boolean;
};
const CACHE_GRACE_MS = 1_000;
const LEASE_GRACE_MS = 500;

export class ReadCache {
  private readonly flights = new SingleFlight();
  private readonly origins: OriginLimiter;
  constructor(
    private readonly options: {
      redis: () => RedisPort | undefined;
      now?: () => number;
      log?: (event: {
        policy: string;
        provider: string;
        outcome: CacheOutcome;
        durationMs: number;
        ageMs?: number;
        bytes?: number;
        originMs?: number;
        cacheWaitMs?: number;
      }) => void;
      concurrency?: number;
    },
  ) {
    this.origins = new OriginLimiter(options.concurrency);
  }

  async read<T>(input: ReadOptions<T>): Promise<ReadResult<T>> {
    input.signal?.throwIfAborted();
    const policy = cachePolicySchema.parse(input.policy);
    const keys = cacheKeys(input.identity, policy);
    const timeoutMs = policy.originTimeoutMs + CACHE_GRACE_MS;
    const reusable = policy.freshForMs > 0 && (input.mode ?? "normal") === "normal" && !input.mutation && !input.isolated;
    const start = performance.now();
    const joined = reusable && this.flights.has(keys.digest);
    const result = await this.flights
      .run(
        keys.digest,
        timeoutMs,
        (signal) => this.load({ ...input, policy }, keys, reusable, this.now() + timeoutMs, signal),
        input.signal,
        reusable,
      )
      .catch((error: unknown) => {
        if (error instanceof ReadOverloadError) {
          try {
            this.options.log?.({
              policy: policy.id,
              provider: input.identity.provider,
              outcome: "overload",
              durationMs: performance.now() - start,
            });
          } catch {
            /* Optional telemetry. */
          }
        }
        throw error;
      });
    try {
      this.options.log?.({
        policy: policy.id,
        provider: input.identity.provider,
        outcome: joined ? "local_join" : result.cacheOutcome,
        durationMs: performance.now() - start,
        ageMs: this.now() - Date.parse(result.observation.originObservedAt),
      });
    } catch {
      /* Optional diagnostics never change the read. */
    }
    // Codec boundaries restore domain types and prevent shared mutable DTOs.
    return {
      ...result,
      observation: {
        ...result.observation,
        ...(result.observation.sourceBlock ? { sourceBlock: { ...result.observation.sourceBlock } } : {}),
        payload: input.codec.decode(structuredClone(input.codec.encode(result.observation.payload))),
      },
    };
  }
  stats() {
    return { ...this.flights.stats(), ...this.origins.stats() };
  }
  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private async load<T>(
    input: ReadOptions<T>,
    keys: ReturnType<typeof cacheKeys>,
    reusable: boolean,
    deadline: number,
    signal: AbortSignal,
  ): Promise<ReadResult<T>> {
    const { policy, codec } = input;
    let owner = "";
    const started = performance.now();
    let cacheBudget = 200;
    let cacheWaitMs = 0;
    let originMs = 0;
    let redis: RedisPort | undefined;
    let leaseCache: RedisPort | undefined;
    let ownsLease = false;
    const emit = (outcome: CacheOutcome, bytes?: number) => {
      try {
        this.options.log?.({
          policy: policy.id,
          provider: input.identity.provider,
          outcome,
          durationMs: performance.now() - started,
          cacheWaitMs,
          originMs,
          ...(bytes === undefined ? {} : { bytes }),
        });
      } catch {
        /* Optional telemetry. */
      }
    };
    if (reusable) {
      try {
        const cache = this.options.redis();
        if (cache?.status === "ready") redis = cache;
      } catch {
        /* Optional cache; proceed through the origin limiter. */
      }
      if (!redis) emit("cache_unavailable");
    }
    const releaseLease = () => {
      const cache = leaseCache;
      leaseCache = undefined;
      ownsLease = false;
      // An aborted or timed-out SET may already have reached Valkey. Use the same
      // connection and token, independent of the cancelled read's command budget.
      if (cache?.status === "ready") {
        void cache.call("DELEX", keys.lease, "IFEQ", owner).catch(() => emit("cache_unavailable"));
      }
    };
    const command = async (operation: (cache: RedisPort) => Promise<unknown>): Promise<unknown> => {
      signal.throwIfAborted();
      if (!redis || cacheBudget <= 0) return undefined;
      const before = performance.now();
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(new ReadDeadlineError()), Math.min(150, cacheBudget));
      try {
        return await abortable(operation(redis), AbortSignal.any([signal, timeout.signal]));
      } catch {
        signal.throwIfAborted();
        emit("cache_unavailable");
        redis = undefined;
        releaseLease();
        return undefined;
      } finally {
        clearTimeout(timer);
        const elapsed = performance.now() - before;
        cacheBudget -= elapsed;
        cacheWaitMs += elapsed;
      }
    };
    const read = async (): Promise<ProviderObservation<T> | undefined> => {
      const before = performance.now();
      const response = await command((cache) => cache.eval(READ_SCRIPT, 1, keys.value));
      if (!Array.isArray(response) || typeof response[0] !== "string") return undefined;
      const bytes = response[0];
      try {
        if (Buffer.byteLength(bytes) > policy.maxBytes) throw new Error("Oversized cache entry");
        const envelope = envelopeSchema.parse(JSON.parse(bytes));
        const observation = envelope.observation;
        const now = this.now();
        const requestAt = Date.parse(observation.originRequestStartedAt),
          observedAt = Date.parse(observation.originObservedAt);
        const freshUntil = Date.parse(observation.freshUntil);
        const ttl = Number(response[1]);
        if (
          envelope.keyDigest !== keys.digest ||
          envelope.policyVersion !== policy.version ||
          requestAt > observedAt ||
          observedAt > now + 1000 ||
          freshUntil < observedAt ||
          freshUntil > observedAt + policy.freshForMs ||
          !Number.isFinite(ttl) ||
          ttl <= 0 ||
          Math.abs(freshUntil - now - ttl) > 2000
        )
          throw new Error("Invalid cache envelope");
        if (now >= freshUntil || ttl <= performance.now() - before) return undefined;
        return { ...observation, payload: codec.decode(observation.payload) };
      } catch {
        emit("rejected_schema");
        await command((cache) => cache.call("DELEX", keys.value, "IFEQ", bytes));
        return undefined;
      }
    };
    signal.addEventListener("abort", releaseLease, { once: true });
    try {
      if (redis) {
        const hit = await read();
        if (hit) return { observation: hit, cacheOutcome: "fresh_hit" };
        owner = randomUUID();
        let pollMs = 25;
        while (redis && cacheBudget > 0) {
          const acquired = await command((cache) => {
            leaseCache = cache;
            // Cover the remaining whole flight, including an origin-slot wait.
            const remaining = policy.originTimeoutMs + CACHE_GRACE_MS - (performance.now() - started);
            return cache.set(keys.lease, owner, "PX", Math.max(1, Math.ceil(remaining + LEASE_GRACE_MS)), "NX");
          });
          if (acquired === "OK") {
            ownsLease = true;
            const hit = await read();
            if (hit) return { observation: hit, cacheOutcome: "fresh_hit" };
            if (cacheBudget <= 0) releaseLease();
            break;
          }
          if (acquired === null) leaseCache = undefined;
          if (!redis) break;
          emit("lease_wait");
          const waitStarted = performance.now();
          await delay(Math.min(250, pollMs + Math.random() * 50), signal);
          cacheWaitMs += performance.now() - waitStarted;
          // Polling is deliberate bounded follower waiting, with a separate command allowance.
          cacheBudget = 200;
          const hit = await read();
          if (hit) return { observation: hit, cacheOutcome: "lease_wait" };
          pollMs = Math.min(200, pollMs * 2);
        }
      }
      let originStartedAt = 0;
      const timeout = new AbortController();
      const originSignal = AbortSignal.any([signal, timeout.signal]);
      const pending = this.origins.run(signal, async () => {
        originStartedAt = this.now();
        emit("origin_call");
        const before = performance.now();
        const timer = setTimeout(() => timeout.abort(new ReadDeadlineError()), policy.originTimeoutMs);
        try {
          return await input.loader(originSignal);
        } finally {
          clearTimeout(timer);
          originMs = performance.now() - before;
        }
      });
      // Enforce the origin deadline even when an SDK ignores cancellation.
      // The physical operation still counts against the limiter until settled.
      const value = await abortable(pending, originSignal);
      originSignal.throwIfAborted();
      emit("origin_success");
      signal.throwIfAborted();
      const encoded = codec.encode(value.payload);
      const payload = codec.decode(encoded);
      const observedAt = value.originObservedAt === undefined ? this.now() : Date.parse(value.originObservedAt);
      if (!Number.isFinite(observedAt) || observedAt > this.now() + 1000)
        throw new Error("Invalid provider observation time");
      const freshUntil = Math.min(
        observedAt + policy.freshForMs,
        value.freshUntil === undefined ? Infinity : Date.parse(value.freshUntil),
      );
      const observation: ProviderObservation<T> = {
        originRequestStartedAt: new Date(Math.min(originStartedAt, observedAt)).toISOString(),
        originObservedAt: new Date(observedAt).toISOString(),
        sourceAsOf: value.sourceAsOf ?? null,
        freshUntil: new Date(freshUntil).toISOString(),
        payload,
        ...(value.sourceBlock ? { sourceBlock: value.sourceBlock } : {}),
      };
      if (redis && ownsLease && value.persist !== false && freshUntil > this.now()) {
        try {
          const envelope = envelopeSchema.parse({
            schemaVersion: 2,
            policyVersion: policy.version,
            keyDigest: keys.digest,
            kind: "success",
            observation: { ...observation, payload: z.json().parse(encoded) },
          });
          const bytes = JSON.stringify(envelope);
          const size = Buffer.byteLength(bytes);
          if (size <= policy.maxBytes) {
            const published = await command((cache) =>
              cache.eval(
                PUBLISH_SCRIPT,
                2,
                keys.value,
                keys.lease,
                owner,
                bytes,
                freshUntil,
                Math.min(deadline, freshUntil),
              ),
            );
            // A definitive result means the script removed our lease or no longer owns it.
            if (published === 0 || published === 1) leaseCache = undefined;
            if (published === 0) emit("lease_lost");
          } else emit("skipped_oversize", size);
        } catch {
          signal.throwIfAborted();
          emit("rejected_schema");
        }
      }
      return {
        observation,
        cacheOutcome: input.mutation
          ? "bypass_mutation"
          : input.mode === "strict"
            ? "bypass_strict"
            : input.mode === "sample"
              ? "bypass_sample"
              : input.isolated
                ? "bypass_isolated"
                : reusable
                  ? "miss"
                  : "bypass_policy",
      };
    } catch (error) {
      if (signal.aborted) throw error;
      const cause = error instanceof Error && error.cause ? error.cause : error;
      if (cause instanceof z.ZodError)
        emit(cause.issues.some((issue) => issue.code === "custom") ? "rejected_semantic" : "rejected_schema");
      const reason = error && typeof error === "object" && "reason" in error ? error.reason : undefined;
      const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
      emit(
        (error instanceof Error && error.name === "RateLimitWaitError") ||
          reason === "provider_rate_limited" ||
          status === 429
          ? "rate_limit_error"
          : "origin_error",
      );
      throw error;
    } finally {
      signal.removeEventListener("abort", releaseLease);
      releaseLease();
    }
  }
}
