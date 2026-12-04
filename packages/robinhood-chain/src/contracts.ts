/**
 * Canonical Robinhood Chain assets and protocol deployments. These are
 * Robinhood/official-protocol addresses, not guessed aggregator routers.
 * Provider-specific spenders must always come from the live quote/approval
 * response and are deliberately not hard-coded here.
 */
import { getAddress } from "viem";

export const ROBINHOOD_CHAIN_WETH = getAddress("0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73");
export const ROBINHOOD_CHAIN_USDG = getAddress("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
