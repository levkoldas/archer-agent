/**
 * Robinhood Chain swap router. The terminal supports only the Uniswap
 * provider family: the Uniswap Trading API (direct EVM swaps and the
 * UniswapX signed-intent route) and direct Uniswap v2/v3/v4 AMM quotes.
 * Quotes are compared using token output only; gas units are never
 * subtracted from output-token base units. Provider failures remain
 * structured so integration/auth errors cannot be misreported as market
 * illiquidity.
 */
import type { ChainNetwork } from "@robinhood-agent/chain";
import type { ExecutionPlan, TypedDataPlan } from "@robinhood-agent/chain";
import type { AmmQuote, UniswapDeploymentConfig } from "./uniswap-amm.js";
import { quoteAllAmm } from "./uniswap-amm.js";
import { uniswapTradingApiClient } from "./uniswap.js";
import {
  SwapProviderError,
  type SwapProviderFailure,
  type SwapProviderName,
  type SwapQuote,
  type SwapRequest,
  type SwapRouterResult,
} from "./types.js";
import { circuitOpenFailure, providerCircuitState } from "../health.js";

interface SwapRouterOptions {
  ammDeployment?: UniswapDeploymentConfig | null;
  includeAmm?: boolean;
  /**
   * When true (and the request is not already gasless), quote the UniswapX
   * signed-intent route alongside the Uniswap Trading API / AMM routes and
   * rank every executable result together. Surfaces that search for "any
   * route" (e.g. Stock Token discovery) use this so intent liquidity is not
   * suppressed merely because the initial call was not marked gasless.
   */
  includeIntentRoutes?: boolean;
}

/**
 * Rank quotes by guaranteed net economics, not raw optimistic output:
 *  1. guaranteed/minimum destination value (minimumBuyAmount) — larger wins;
 *  2. optimistic output only as a tie-break between equal guarantees;
 *  3. gas estimate as a relative cost proxy;
 *  4. approval prerequisite, route complexity and provider as final
 *     tie-breakers. A one-unit output improvement never wins if it costs
 *     materially more gas or has a worse guaranteed minimum.
 */
function compareQuotes(a: SwapQuote, b: SwapQuote): number {
  const guaranteedA = a.minimumBuyAmount ?? a.buyAmount;
  const guaranteedB = b.minimumBuyAmount ?? b.buyAmount;
  if (guaranteedA !== guaranteedB) return guaranteedA > guaranteedB ? -1 : 1;
  if (a.buyAmount !== b.buyAmount) return a.buyAmount > b.buyAmount ? -1 : 1;
  const gasA = a.gasEstimate ?? 0n;
  const gasB = b.gasEstimate ?? 0n;
  if (gasA !== gasB) return gasA < gasB ? -1 : 1;
  if (Boolean(a.approval) !== Boolean(b.approval)) return a.approval ? 1 : -1;
  if (a.protocolPath.length !== b.protocolPath.length) return a.protocolPath.length < b.protocolPath.length ? -1 : 1;
  return a.provider.localeCompare(b.provider);
}

function isTypedDataPlan(plan: ExecutionPlan): plan is TypedDataPlan {
  return plan.type === "typed_data";
}

/** Structured failures for providers whose circuit is open. */
function circuitFailures(providers: string[], failures: SwapProviderFailure[]): void {
  for (const provider of providers) {
    if (providerCircuitState(provider) === "open") failures.push(circuitOpenFailure(provider));
  }
}

function selectQuote(
  quotes: SwapQuote[],
  preferred: SwapProviderName | "best",
): { selected: SwapQuote | null; chosenReason?: string } {
  if (preferred !== "best") {
    const selected = quotes.find((quote) => quote.provider === preferred) ?? null;
    return {
      selected,
      chosenReason: selected ? `preferred provider ${preferred}` : `no ${preferred} quote available`,
    };
  }
  const selected = [...quotes].sort(compareQuotes)[0] ?? null;
  return {
    selected,
    ...(selected
      ? {
          chosenReason:
            "ranked by guaranteed minimum output, then optimistic output, then gas/approval/route complexity",
        }
      : {}),
  };
}

function failure(provider: string, error: unknown): SwapProviderFailure {
  if (error instanceof SwapProviderError) {
    return {
      provider,
      code: error.code,
      message: error.message,
      ...(error.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  const code =
    lower.includes("429") || lower.includes("rate limit")
      ? "rate_limited"
      : lower.includes("401") || lower.includes("403") || lower.includes("unauthorized")
        ? "provider_unauthorized"
        : lower.includes("liquidity") || lower.includes("no route")
          ? "no_liquidity"
          : lower.includes("timeout") || lower.includes("fetch failed") || lower.includes("network")
            ? "provider_unavailable"
            : "provider_api_error";
  return { provider, code, message: message.slice(0, 300) };
}

async function quoteGaslessSwaps(request: SwapRequest): Promise<SwapRouterResult> {
  const failures: SwapProviderFailure[] = [];
  const preferred = request.provider ?? "best";

  circuitFailures(["uniswapx"], failures);
  const uniswap =
    providerCircuitState("uniswapx") === "open"
      ? Promise.resolve<SwapQuote | null>(null)
      : uniswapTradingApiClient.quote({ ...request, gasless: true }).catch((error: unknown) => {
          failures.push(failure("uniswapx", error));
          return null;
        });

  const results = await Promise.all([uniswap]);
  const quotes = results.filter((quote): quote is SwapQuote =>
    Boolean(quote && (quote.approval || (quote.executionPlan && isTypedDataPlan(quote.executionPlan)))),
  );
  const selection = selectQuote(quotes, preferred);
  return { quotes, ...selection, failures };
}

export async function quoteSwaps(
  network: ChainNetwork,
  request: SwapRequest,
  options: SwapRouterOptions = {},
): Promise<SwapRouterResult> {
  if (request.gasless === true) return quoteGaslessSwaps(request);

  const quotes: SwapQuote[] = [];
  const failures: SwapProviderFailure[] = [];
  const preferred = request.provider ?? "best";
  // The UniswapX signed-intent route joins the Uniswap Trading API / AMM
  // ranking only when the caller asked for the full surface with "best"
  // selection; a specific preferred provider keeps its own narrow search
  // semantics.
  const includeIntentRoutes = options.includeIntentRoutes === true && preferred === "best";

  circuitFailures(["uniswap", "uniswap_amm", "uniswapx"], failures);
  const uniswap =
    preferred === "uniswapx" || providerCircuitState("uniswap") === "open"
      ? Promise.resolve<SwapQuote | null>(null)
      : uniswapTradingApiClient.quote({ ...request, gasless: false }).catch((error: unknown) => {
          failures.push(failure("uniswap", error));
          return null;
        });
  const amm =
    preferred === "best" &&
    options.includeAmm !== false &&
    options.ammDeployment &&
    providerCircuitState("uniswap_amm") !== "open"
      ? quoteAllAmm(network, options.ammDeployment, request.sellToken, request.buyToken, request.sellAmount).catch(
          (error: unknown) => {
            failures.push(failure("uniswap_amm", error));
            return [] as AmmQuote[];
          },
        )
      : Promise.resolve<AmmQuote[]>([]);
  const uniswapX =
    includeIntentRoutes && providerCircuitState("uniswapx") !== "open"
      ? uniswapTradingApiClient.quote({ ...request, gasless: true }).catch((error: unknown) => {
          failures.push(failure("uniswapx", error));
          return null;
        })
      : Promise.resolve<SwapQuote | null>(null);

  const [uniswapQuote, ammQuotes, uniswapXQuote] = await Promise.all([uniswap, amm, uniswapX]);
  for (const quote of [uniswapQuote, ...ammQuotes]) {
    if (quote) quotes.push(quote as SwapQuote);
  }
  // The intent quote joins the ranking only when executable now (an approval
  // prerequisite or a signed typed-data plan), mirroring quoteGaslessSwaps.
  if (uniswapXQuote && (uniswapXQuote.approval || (uniswapXQuote.executionPlan && isTypedDataPlan(uniswapXQuote.executionPlan)))) {
    quotes.push(uniswapXQuote);
  }

  const selection = selectQuote(quotes, preferred);
  return { quotes, ...selection, failures };
}
