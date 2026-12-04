/** Arcus reads use the configured provider endpoint. Execution requires an implemented signing interface. */
import { getEnv } from "@robinhood-agent/config";
import { zeroAddress, type Address } from "viem";
import type { ExecutionPlan } from "@robinhood-agent/chain";
import {
  BasePerpsAdapter,
  parseAccountState,
  parseMarketList,
  type PerpAccountState,
  type PerpExecutionState,
  type PerpMarket,
  type PerpOrderInput,
  type PerpOrderQuote,
  type PerpsCapabilities,
} from "./adapter.js";

const EXECUTION_UNAVAILABLE = "Arcus execution is not implemented: an authoritative signing interface is required";

function arcusEndpoint(base: string, path: string): string {
  const trimmed = base.replace(/\/+$/, "");
  return `${trimmed}${path.startsWith("/") ? path : `/${path}`}`;
}

function emptyAccountState(): PerpAccountState {
  return {
    margin: { collateralToken: zeroAddress, balance: "0", available: "0" },
    positions: [],
    orders: [],
  };
}

class ArcusAdapter extends BasePerpsAdapter {
  override readonly provider = "arcus";

  private apiBaseUrl(): string | null {
    const url = getEnv().ARCUS_API_URL;
    return url === undefined ? null : url;
  }

  override capabilities(): Promise<PerpsCapabilities> {
    const configured = this.apiBaseUrl() !== null;
    return Promise.resolve({
      provider: this.provider,
      enabled: configured,
      markets: configured,
      positions: configured,
      // No execution capability exists to advertise.
      orders: false,
      margin: false,
      funding: false,
      liquidation: false,
      status: configured ? "available" : "provider_config_required",
    });
  }

  override async listMarkets(): Promise<PerpMarket[]> {
    const base = this.apiBaseUrl();
    if (base === null) return [];
    try {
      const response = await fetch(arcusEndpoint(base, "/markets"), { signal: AbortSignal.timeout(8000) });
      if (!response.ok) return [];
      const raw: unknown = await response.json();
      return parseMarketList(raw);
    } catch {
      return [];
    }
  }

  override async getAccountState(address: Address): Promise<PerpAccountState> {
    const base = this.apiBaseUrl();
    if (base === null) {
      // No provider endpoint is configured.
      return emptyAccountState();
    }
    try {
      const response = await fetch(arcusEndpoint(base, `/accounts/${address}`), {
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return emptyAccountState();
      const raw: unknown = await response.json();
      return parseAccountState(raw);
    } catch {
      return emptyAccountState();
    }
  }

  override quoteOrder(input: PerpOrderInput): Promise<PerpOrderQuote> {
    throw new Error(`${EXECUTION_UNAVAILABLE} (order ${input.marketId})`);
  }

  override buildOrder(input: PerpOrderInput): Promise<ExecutionPlan> {
    throw new Error(`${EXECUTION_UNAVAILABLE} (order ${input.marketId})`);
  }

  override cancelOrder(orderId: string): Promise<ExecutionPlan> {
    throw new Error(`${EXECUTION_UNAVAILABLE} (orderId=${orderId})`);
  }

  override closePosition(marketId: string, size: string): Promise<ExecutionPlan> {
    throw new Error(`${EXECUTION_UNAVAILABLE} (marketId=${marketId}, size=${size})`);
  }

  override depositMargin(amount: string, token: Address): Promise<ExecutionPlan> {
    throw new Error(`${EXECUTION_UNAVAILABLE} (amount=${amount}, token=${token})`);
  }

  override withdrawMargin(amount: string, token: Address): Promise<ExecutionPlan> {
    throw new Error(`${EXECUTION_UNAVAILABLE} (amount=${amount}, token=${token})`);
  }

  override reconcile(orderId: string): Promise<PerpExecutionState> {
    return Promise.resolve({ orderId, status: "unknown" });
  }
}

export const arcusAdapter = new ArcusAdapter();
