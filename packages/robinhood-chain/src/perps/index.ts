/**
 * Perpetuals adapters (§28–§30). This module is the perps surface for the
 * package; the package-root index re-exports only the symbols it needs.
 * Do NOT re-export package-root symbols from here.
 */
export {
  BasePerpsAdapter,
  type LighterAccountRef,
  type PerpAccountState,
  type PerpApiKeyRecord,
  type PerpApiKeyRegistration,
  type PerpExecutionState,
  type PerpFill,
  type PerpMarket,
  type PerpOrderBookLevel,
  type PerpOrderInput,
  type PerpOrderQuote,
  type PerpStreamHandles,
  type PerpsCapabilities,
} from "./adapter.js";
export { lighterAdapter } from "./lighter.js";
export { arcusAdapter } from "./arcus.js";
