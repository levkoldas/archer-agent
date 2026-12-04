/**
 * Uniswap liquidity functionality (§22): v2 pair creation, v3 NFT position
 * management (add/increase/decrease/collect/remove) and v4 position plans —
 * built with the official Uniswap SDKs, parameterized by verified deployments.
 * V4 hooks are decoded and risk-classified separately; unknown hooks are never
 * autonomously approved.
 */
import { encodeSqrtRatioX96, nearestUsableTick } from "../uniswap-sdk.js";
import type { readErc20Allowance } from "@robinhood-agent/chain";
import { erc20ApprovePlan } from "@robinhood-agent/chain";

const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";

export { WETH, encodeSqrtRatioX96, nearestUsableTick, erc20ApprovePlan };
export type { readErc20Allowance };
