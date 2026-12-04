"use client";
import { useSyncExternalStore } from "react";
const receipts = new WeakMap<object, { monotonic: number; server: number }>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let tick = 0;
let calibrated = false;
let serverClock: { monotonic: number; server: number } | undefined;
function notify() { tick++; for (const listener of listeners) listener(); }
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) { timer = setInterval(notify, 1000); window.addEventListener("focus", notify); document.addEventListener("visibilitychange", notify); }
  return () => { listeners.delete(listener); if (!listeners.size) { clearInterval(timer); timer = undefined; window.removeEventListener("focus", notify); document.removeEventListener("visibilitychange", notify); } };
}
export function useObservationTick() { return useSyncExternalStore(subscribe, () => tick, () => 0); }
export function recordReceipt(value: unknown, date: string | null) {
  if (value && typeof value === "object") {
    calibrated ||= date !== null && Number.isFinite(Date.parse(date));
    const monotonic = performance.now();
    const previous = serverClock ? serverClock.server + Math.max(0, monotonic - serverClock.monotonic) : 0;
    const server = Math.max(previous, date && Number.isFinite(Date.parse(date)) ? Date.parse(date) + 1000 : Date.now());
    serverClock = { monotonic, server }; receipts.set(value, serverClock);
  }
}
/** Hydration's dataUpdatedAt comes from the server QueryClient, not the browser clock. */
export function ensureObservationReceipt(value: unknown, serverUpdatedAt: number) {
  if (value && typeof value === "object" && !receipts.has(value) && Number.isFinite(serverUpdatedAt) && serverUpdatedAt > 0) {
    const monotonic = performance.now();
    const previous = serverClock ? serverClock.server + Math.max(0, monotonic - serverClock.monotonic) : 0;
    const receipt = { monotonic, server: Math.max(previous, serverUpdatedAt) };
    serverClock = receipt; receipts.set(value, receipt);
  }
}
export function observationNow(value: unknown) {
  if (!value || typeof value !== "object") return Date.now();
  let receipt = receipts.get(value);
  if (!receipt) { receipt = { monotonic: performance.now(), server: Date.now() }; receipts.set(value, receipt); }
  const now = performance.now();
  return Math.max(receipt.server + Math.max(0, now - receipt.monotonic), serverClock ? serverClock.server + Math.max(0, now - serverClock.monotonic) : 0);
}
export function remainingFreshness(value: unknown) {
  if (!calibrated || !value || typeof value !== "object" || !("freshUntil" in value) || typeof value.freshUntil !== "string") return 0;
  return Math.max(0, Date.parse(value.freshUntil) - observationNow(value));
}
/** Re-age copied display DTOs; cached observations retain their original timestamps. */
export function ageFinancialData<T>(value: T, now = observationNow(value)): T {
  if (Array.isArray(value)) { const result = (value as unknown[]).map(item => ageFinancialData(item, now)); receipts.set(result, { monotonic: performance.now(), server: now }); return result as T; }
  if (!value || typeof value !== "object") return value;
  const row: Record<string, unknown> = Object.fromEntries((Object.entries(value) as [string, unknown][]).map(([key, item]) => [key, ageFinancialData(item, now)]));
  const observed = typeof row["observedAt"] === "string" ? Date.parse(row["observedAt"]) : typeof row["asOf"] === "string" ? Date.parse(row["asOf"]) : NaN;
  if (Number.isFinite(observed)) {
    const age = Math.max(0, (now - observed) / 1000);
    const freshness = row["freshness"];
    if (freshness && typeof freshness === "object" && "observedAgeSeconds" in freshness) {
      const quote = row["quote"];
      const generatedAt = quote && typeof quote === "object" && "generatedAt" in quote ? quote.generatedAt : null;
      const sourceAge = typeof generatedAt === "string" ? (now - Date.parse(generatedAt)) / 1000 : NaN;
      row["freshness"] = {
        ...freshness,
        observedAgeSeconds: Math.max(Number(freshness.observedAgeSeconds) || 0, age),
        status: "status" in freshness && freshness.status === "fresh" && calibrated && age < 45 && sourceAge < 45 ? "fresh" : "stale",
      };
    }
    if ("ageSeconds" in row) row["ageSeconds"] = Math.max(Number(row["ageSeconds"]) || 0, age);
    if (row["health"] === "healthy" || row["health"] === "halted") {
      const generatedAt = row["sourceGeneratedAt"];
      const sourceAge = typeof generatedAt === "string" ? (now - Date.parse(generatedAt)) / 1000 : NaN;
      if (!calibrated || age >= 45 || ("sourceGeneratedAt" in row && !(sourceAge < 45))) row["health"] = "stale";
    }
    if ((row["status"] === "healthy" || row["status"] === "ready" || row["status"] === "active") && (!calibrated || age >= 180)) row["status"] = "stale";
  }
  receipts.set(row, { monotonic: performance.now(), server: now });
  return row as T;
}
