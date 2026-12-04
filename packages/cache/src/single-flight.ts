import { serialize } from "node:v8";
import { randomUUID } from "node:crypto";

export class ReadOverloadError extends Error { constructor() { super("External read capacity exceeded; retry shortly"); this.name = "ReadOverloadError"; } }
export class ReadDeadlineError extends Error { constructor() { super("External read deadline exceeded"); this.name = "ReadDeadlineError"; } }

export const asReadError = (error: unknown): Error => error instanceof Error ? error : new Error("External read aborted or failed", { cause: error });

export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(asReadError(signal.reason)); };
    const cleanup = () => signal.removeEventListener("abort", abort);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(asReadError(error)); });
  });
}
export const delay = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal.aborted) { reject(asReadError(signal.reason)); return; }
  const cleanup = () => signal.removeEventListener("abort", abort);
  const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
  const abort = () => { clearTimeout(timer); cleanup(); reject(asReadError(signal.reason)); };
  signal.addEventListener("abort", abort, { once: true });
});

type Flight = { promise: Promise<unknown>; controller: AbortController; subscribers: number };
export class SingleFlight {
  private readonly flights = new Map<string, Flight>();
  private subscribers = 0;
  stats() { return { activeFlights: this.flights.size, subscribers: this.subscribers }; }
  has(key: string): boolean { return this.flights.has(key); }
  run<T>(key: string, timeoutMs: number, loader: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal, join = true): Promise<T> {
    signal?.throwIfAborted();
    const identity = join ? key : randomUUID();
    let flight = this.flights.get(identity);
    if (this.subscribers >= 2048 || (flight?.subscribers ?? 0) >= 32 || (!flight && this.flights.size >= 256)) return Promise.reject(new ReadOverloadError());
    if (!flight) {
      const controller = new AbortController();
      const evict = () => {
        if (this.flights.get(identity) === flight) this.flights.delete(identity);
      };
      controller.signal.addEventListener("abort", evict, { once: true });
      const timer = setTimeout(() => controller.abort(new ReadDeadlineError()), timeoutMs);
      flight = { controller, subscribers: 0, promise: Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return abortable(loader(controller.signal), controller.signal);
      }).finally(() => {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", evict);
        evict();
      }) };
      this.flights.set(identity, flight);
    }
    const owned = flight;
    owned.subscribers++; this.subscribers++;
    return (signal ? abortable(owned.promise as Promise<T>, signal) : owned.promise as Promise<T>).finally(() => {
      owned.subscribers--; this.subscribers--;
      if (owned.subscribers === 0) owned.controller.abort(new Error("No read subscribers remain"));
    });
  }
}

/** Successful DTO observations belong to one explicit run/phase; never a global value tier. */
export class ReadMemo {
  private readonly entries = new Map<string, Promise<unknown>>();
  private bytes = 0;
  private readonly controller = new AbortController();
  private readonly flights = new SingleFlight();
  read<T>(key: string, loader: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    this.controller.signal.throwIfAborted();
    signal?.throwIfAborted();
    let pending = this.entries.get(key);
    if (!pending) {
      if (this.entries.size >= 256) return Promise.reject(new ReadOverloadError());
      pending = this.flights.run(key, 30_000, loader, this.controller.signal).then(value => {
        this.controller.signal.throwIfAborted();
        const size = serialize(value).byteLength;
        // Large DTOs can be shared in flight without retaining their bodies.
        if (this.bytes + size > 16 * 1024 * 1024) this.entries.delete(key);
        else this.bytes += size;
        return value;
      }).catch(error => { this.entries.delete(key); throw error; });
      this.entries.set(key, pending);
    }
    // The memo owns the load. A single collector may stop waiting without
    // taking the observation away from other collectors in the same run.
    return (signal ? abortable(pending, signal) : pending).then(value => structuredClone(value) as T);
  }
  clear(): void { this.controller.abort(new Error("Read phase ended")); this.entries.clear(); this.bytes = 0; }
}

/** Process concurrency guard; queue and each operation have finite budgets. */
export class OriginLimiter {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  constructor(private readonly limit = 8) {}
  stats() { return { activeOrigins: this.active, originWaiters: this.waiters.length }; }
  async run<T>(signal: AbortSignal, loader: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (this.active >= this.limit) {
      if (this.waiters.length >= 256) throw new ReadOverloadError();
      let wake!: () => void;
      const waiting = new Promise<void>(resolve => { wake = resolve; this.waiters.push(wake); });
      try { await abortable(waiting, signal); } catch (error) {
        const index = this.waiters.indexOf(wake);
        if (index >= 0) this.waiters.splice(index, 1);
        else this.release();
        throw error;
      }
    } else this.active++;
    try { signal.throwIfAborted(); return await loader(); } finally { this.release(); }
  }
  private release(): void { const next = this.waiters.shift(); if (next) next(); else this.active--; }
}
