import type { Address, Hex } from "viem";

export const TOKEN_LAUNCH_CHAIN_ID = 4663 as const;
export const TOKEN_LAUNCH_DECIMALS = 18 as const;
export const TOKEN_LAUNCH_TOTAL_SUPPLY = 1_000_000_000n;
export const TOKEN_LAUNCH_TOTAL_SUPPLY_RAW = 1_000_000_000_000_000_000_000_000_000n;
export const TOKEN_LAUNCH_LP_FEE = 2_500 as const;
export const TOKEN_LAUNCH_TICK_SPACING = 25 as const;
export const TOKEN_LAUNCH_MIN_TICK = -160_100 as const;
export const TOKEN_LAUNCH_INITIAL_TICK = 198_050 as const;
export const TOKEN_LAUNCH_APPROVAL_TTL_SECONDS = 600 as const;
export const TOKEN_LAUNCH_SIMULATION_TTL_SECONDS = 120 as const;
export const TOKEN_LAUNCH_SIMULATION_MAX_BLOCKS = 20n;
export const TOKEN_LAUNCH_NATIVE_CURRENCY = "0x0000000000000000000000000000000000000000" as Address;
export const TOKEN_LAUNCH_CREATE2_DEPLOYER = "0x4e59b44847b379578588920cA78FbF26c0B4956C" as Address;
export const TOKEN_LAUNCH_HOOKS = TOKEN_LAUNCH_NATIVE_CURRENCY;
export const TOKEN_LAUNCH_EMPTY_BYTES = "0x" as const satisfies Hex;
export const TOKEN_LAUNCH_PROTOCOL = "uniswap_instant_launch" as const;
export const TOKEN_LAUNCH_SDK_VERSION = "2.2.0" as const;
