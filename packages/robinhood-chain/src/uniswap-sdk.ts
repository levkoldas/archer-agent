/**
 * Node runtime bridge for the official Uniswap SDKs.
 *
 * The installed SDK releases publish `import` and `require` conditions, but
 * their ESM output contains extensionless relative specifiers that Node 24
 * cannot resolve. Selecting the packages' CommonJS condition keeps the
 * official SDK implementation while remaining executable in the worker.
 */
import { createRequire } from "node:module";
import type * as SdkCore from "@uniswap/sdk-core";
import type * as V2Sdk from "@uniswap/v2-sdk";
import type * as V3Sdk from "@uniswap/v3-sdk";
import type * as V4Sdk from "@uniswap/v4-sdk";

const load = createRequire(import.meta.url);
const sdkCore = load("@uniswap/sdk-core") as typeof SdkCore;
const v2Sdk = load("@uniswap/v2-sdk") as typeof V2Sdk;
const v3Sdk = load("@uniswap/v3-sdk") as typeof V3Sdk;
const v4Sdk = load("@uniswap/v4-sdk") as typeof V4Sdk;

export const CurrencyAmount = sdkCore.CurrencyAmount;
export const Token = sdkCore.Token;
export const Pair = v2Sdk.Pair;
export const FeeAmount = v3Sdk.FeeAmount;
export const NonfungiblePositionManager = v3Sdk.NonfungiblePositionManager;
export const V3Pool = v3Sdk.Pool;
export const Position = v3Sdk.Position;
export const encodeSqrtRatioX96 = v3Sdk.encodeSqrtRatioX96;
export const nearestUsableTick = v3Sdk.nearestUsableTick;
export const V4Pool = v4Sdk.Pool;

export type UniswapBigintIsh = SdkCore.BigintIsh;
export type UniswapToken = SdkCore.Token;
export type V3TickDataProvider = V3Sdk.TickDataProvider;
export type V4PoolKey = V4Sdk.PoolKey;
