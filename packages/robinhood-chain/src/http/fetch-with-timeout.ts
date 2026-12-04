/**
 * Shared outbound fetch with a bounded timeout for external provider clients
 * (Uniswap Trading API, bridge APIs). Providers previously used bare `fetch`,
 * which can hang a quote fan-out until undici's ~300s default header timeout.
 * Timeouts keep a stuck provider from stalling the whole
 * `quoteSwaps`/`quoteBridge` request.
 */
export async function fetchWithTimeout(
  url: string | URL | Request,
  init: RequestInit = {},
  timeoutMs = 10_000,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
  return fetch(url, { ...init, signal });
}
