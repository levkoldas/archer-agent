import { getAddress, type Hex } from "viem";
import { z } from "zod";
import {
  TOKEN_LAUNCH_CHAIN_ID,
  TOKEN_LAUNCH_INITIAL_TICK,
  TOKEN_LAUNCH_LP_FEE,
  TOKEN_LAUNCH_MIN_TICK,
  TOKEN_LAUNCH_TICK_SPACING,
  TOKEN_LAUNCH_TOTAL_SUPPLY_RAW,
} from "./constants.js";

const deploymentComponentSchema = z
  .object({ address: z.string(), codeHash: z.string().regex(/^0x[0-9a-f]{64}$/) })
  .transform(({ address, codeHash }) => ({ address: getAddress(address), codeHash: codeHash as Hex }));

const transactionHashSchema = z.custom<Hex>(
  (value) => typeof value === "string" && /^0x[0-9a-f]{64}$/.test(value),
  "Expected a lowercase transaction hash",
);

const deploymentVariantSchema = z.object({
  strategy: z.string().transform((value) => getAddress(value)),
  feeSplitter: z.string().transform((value) => getAddress(value)),
  beneficiaryVault: z.string().transform((value) => getAddress(value)),
  creatorFeesEnabled: z.boolean(),
  creatorFeeNativeBps: z.number().int().min(0).max(10_000),
  creatorFeeTokenBps: z.number().int().min(0).max(10_000),
});

const requiredComponents = [
  "beneficiaryVault",
  "compoundingClaimRecipient",
  "creatorFeesOffFeeSplitter",
  "creatorFeesOffStrategy",
  "creatorFeesOnFeeSplitter",
  "creatorFeesOnStrategy",
  "launcher",
  "permit2",
  "poolManager",
  "positionManager",
  "quoter",
  "uerc20Factory",
] as const;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export type TokenLaunchStrategyVariant = "creator_fees_off" | "creator_fees_on";

export const tokenLaunchDeploymentSchema = z
  .object({
    schemaVersion: z.literal(1),
    registryId: z.string().min(1),
    chainId: z.literal(TOKEN_LAUNCH_CHAIN_ID),
    sdk: z.object({
      package: z.literal("@uniswap/liquidity-launcher-sdk"),
      version: z.literal("1.13.0"),
      gitCommit: z.string().regex(/^[0-9a-f]{40}$/),
      integrity: z.string().startsWith("sha512-"),
      reviewedAt: z.string().datetime(),
    }),
    uerc20FactorySource: z.object({
      version: z.literal("v2.0.0"),
      gitCommit: z.string().regex(/^[0-9a-f]{40}$/),
      license: z.literal("MIT"),
    }),
    launcherCommit: z.string().regex(/^[0-9a-f]{40}$/),
    snapshot: z.object({ blockNumber: z.string().regex(/^\d+$/), blockHash: z.string().regex(/^0x[0-9a-f]{64}$/) }),
    constants: z.object({
      totalSupplyRaw: z.literal(TOKEN_LAUNCH_TOTAL_SUPPLY_RAW),
      lpFee: z.literal(TOKEN_LAUNCH_LP_FEE),
      tickSpacing: z.literal(TOKEN_LAUNCH_TICK_SPACING),
      minLaunchTick: z.literal(TOKEN_LAUNCH_MIN_TICK),
      initialTick: z.literal(TOKEN_LAUNCH_INITIAL_TICK),
    }),
    historicalTickSpacings: z.array(z.number().int().positive()).readonly(),
    deploymentBlocks: z.record(z.string(), z.string().regex(/^\d+$/)),
    deploymentTransactions: z.record(z.string(), transactionHashSchema.nullable()),
    components: z.record(z.string(), deploymentComponentSchema),
    variants: z.object({ creatorFeesOff: deploymentVariantSchema, creatorFeesOn: deploymentVariantSchema }),
  })
  .superRefine((deployment, context) => {
    for (const componentName of requiredComponents) {
      if (!Object.hasOwn(deployment.components, componentName)) {
        context.addIssue({ code: "custom", message: "Missing required component", path: ["components", componentName] });
      }
    }
    for (const componentName of Object.keys(deployment.components)) {
      for (const field of ["deploymentBlocks", "deploymentTransactions"] as const) {
        if (!Object.hasOwn(deployment[field], componentName)) {
          context.addIssue({ code: "custom", message: `Missing ${field} entry`, path: [field, componentName] });
        }
      }
    }
    for (const field of ["deploymentBlocks", "deploymentTransactions"] as const) {
      for (const componentName of Object.keys(deployment[field])) {
        if (!Object.hasOwn(deployment.components, componentName)) {
          context.addIssue({ code: "custom", message: `Unknown component in ${field}`, path: [field, componentName] });
        }
      }
    }
    const componentAddresses = Object.values(deployment.components).map((component) => component.address.toLowerCase());
    if (componentAddresses.some((address) => address === ZERO_ADDRESS)) {
      context.addIssue({ code: "custom", message: "Deployment components must not be the zero address", path: ["components"] });
    }
    if (new Set(componentAddresses).size !== componentAddresses.length) {
      context.addIssue({ code: "custom", message: "Deployment component addresses must be distinct", path: ["components"] });
    }
    const component = (name: (typeof requiredComponents)[number]) => deployment.components[name]?.address.toLowerCase();
    const off = deployment.variants.creatorFeesOff;
    const on = deployment.variants.creatorFeesOn;
    if (
      off.strategy.toLowerCase() !== component("creatorFeesOffStrategy") ||
      off.feeSplitter.toLowerCase() !== component("creatorFeesOffFeeSplitter") ||
      off.beneficiaryVault.toLowerCase() !== ZERO_ADDRESS ||
      off.creatorFeesEnabled ||
      off.creatorFeeNativeBps !== 0 ||
      off.creatorFeeTokenBps !== 0
    ) {
      context.addIssue({ code: "custom", message: "Creator-fees-off variant does not match its reviewed components", path: ["variants", "creatorFeesOff"] });
    }
    if (
      on.strategy.toLowerCase() !== component("creatorFeesOnStrategy") ||
      on.feeSplitter.toLowerCase() !== component("creatorFeesOnFeeSplitter") ||
      on.beneficiaryVault.toLowerCase() !== component("beneficiaryVault") ||
      !on.creatorFeesEnabled ||
      on.creatorFeeNativeBps !== 4_000 ||
      on.creatorFeeTokenBps !== 0
    ) {
      context.addIssue({ code: "custom", message: "Creator-fees-on variant does not match its reviewed components", path: ["variants", "creatorFeesOn"] });
    }
    const disabledBeneficiary = component("compoundingClaimRecipient");
    const forbiddenBeneficiaries = new Set([
      ZERO_ADDRESS,
      component("launcher"),
      component("beneficiaryVault"),
      off.strategy.toLowerCase(),
      off.feeSplitter.toLowerCase(),
    ]);
    if (!disabledBeneficiary || forbiddenBeneficiaries.has(disabledBeneficiary)) {
      context.addIssue({ code: "custom", message: "Disabled creator-fee beneficiary is unsafe", path: ["components", "compoundingClaimRecipient"] });
    }
  });

export type TokenLaunchDeployment = z.infer<typeof tokenLaunchDeploymentSchema>;

export const TOKEN_LAUNCH_DEPLOYMENT = tokenLaunchDeploymentSchema.parse({
  schemaVersion: 1,
  registryId: "uniswap-instant-launch-4663-2026-08-05",
  chainId: 4663,
  sdk: {
    package: "@uniswap/liquidity-launcher-sdk",
    version: "1.13.0",
    gitCommit: "35c4e35aca9e22169ce17d7106e7fc5f27ccd03d",
    integrity: "sha512-kMDEd3Px4jWueho0xy23AdJWKeGKsnGVHdzm3+ePyAtyGoARrAQwHy/rIbdXZHLfJc1Q9/NbTVO/7p5G43ptXA==",
    reviewedAt: "2026-09-02T08:20:46.239Z",
  },
  uerc20FactorySource: {
    version: "v2.0.0",
    gitCommit: "de5bacd215f6aae50e524297c18fcf78b69b6312",
    license: "MIT",
  },
  launcherCommit: "dd8769cd45c0e9450e928513ee129b0af74f7f32",
  snapshot: {
    blockNumber: "52427655",
    blockHash: "0x705b05f6180ed10a17c27ae1a0e73f1808bbfe120ca635f20fd60de09bc55cba",
  },
  constants: {
    totalSupplyRaw: TOKEN_LAUNCH_TOTAL_SUPPLY_RAW,
    lpFee: TOKEN_LAUNCH_LP_FEE,
    tickSpacing: TOKEN_LAUNCH_TICK_SPACING,
    minLaunchTick: TOKEN_LAUNCH_MIN_TICK,
    initialTick: TOKEN_LAUNCH_INITIAL_TICK,
  },
  historicalTickSpacings: [25, 60],
  deploymentBlocks: {
    beneficiaryVault: "28519876",
    compoundingClaimRecipient: "28519897",
    creatorFeesOffFeeSplitter: "28519939",
    creatorFeesOffStrategy: "28519981",
    creatorFeesOnFeeSplitter: "28519918",
    creatorFeesOnStrategy: "28519960",
    launcher: "28519835",
    permit2: "0",
    poolManager: "9070",
    positionManager: "9073",
    quoter: "9074",
    uerc20Factory: "4516017",
  },
  deploymentTransactions: {
    beneficiaryVault: "0x3f69bc106e72f99dbda62a93ca9427a1a6a329de7981f799e2c2ec8168248bf8",
    compoundingClaimRecipient: "0xb5fa8297aa0ce8ebba296db7ee84599035f61606cd62037e98b94ea3c16b20e3",
    creatorFeesOffFeeSplitter: "0x0cc4266a8d5dca50b3b64f4aa59b308693fc16f5f8c7443ecd2c6d4cfbcf2bd4",
    creatorFeesOffStrategy: "0x9f5bb8ca16a35d9a472e77bd8a18df887325af1d57f2f25c280e7cb3ce1c7389",
    creatorFeesOnFeeSplitter: "0xe78f52eaff3b455e26667cac1bc57a98201de68a7bb23f8be0df11e1972353bb",
    creatorFeesOnStrategy: "0xb03ef43e611195705821dee524c8b8ef5f6078342b3562b209aea34f5dbe8d2a",
    launcher: "0xbf68c51ed936a2a33fa3450ccf245bad1df199a15392bfd754935ba4d6728ccc",
    permit2: null,
    poolManager: "0x4fb28d4935866f462582c6c931c6f2705e55f5be5eb178c7d8d9329a95c44c41",
    positionManager: "0x228c18ada6cb46b4fbcc18f4ec1519953415393e256fa8349aafbd5a2db037c8",
    quoter: "0x6bf436d72a17f87284ddcab43094689bd320dfb39b535213b9a0b669fabc4ab4",
    uerc20Factory: "0x98ef78b13adbda6077f62627a2d4c36c628eb0e100a6e9beffae60d5127a07ff",
  },
  components: {
    beneficiaryVault: { address: "0xd35E9CA72F64C7F93BE30fad67524323396B36D7", codeHash: "0x725412bf002214373afc095b0b9e4c756b1d12ac37d5c7dfe1667db4385403b6" },
    compoundingClaimRecipient: { address: "0xf9526Dd3361fe0ba6b7a99533ed471D3E808E99a", codeHash: "0xb9b1a32990c06baedf12b01208967d6a8373afbf99b684ea81b07c7b99e5dbe9" },
    creatorFeesOffFeeSplitter: { address: "0x222D6d4f1ce59b0d48D5505114eC8Addc90A4359", codeHash: "0x8238e5106b3a895514083110d1f3b4e51be61148604f35113719af56ae325f42" },
    creatorFeesOffStrategy: { address: "0xAD44D55E7f8337C3cE113fBb591486E85be104b2", codeHash: "0x6944058fa8339bcf018c4a2ddc043d378b47516f8756db34202bdc6cf93a9a8e" },
    creatorFeesOnFeeSplitter: { address: "0xeFF166AAf189323c58dc27eD1206EB2C37FaACDf", codeHash: "0x8238e5106b3a895514083110d1f3b4e51be61148604f35113719af56ae325f42" },
    creatorFeesOnStrategy: { address: "0x23f8209572b4a1C2AD88A42749E830791Fb027f1", codeHash: "0x29df27cf43533e9b3708dcd2a2c0fd17a1a8796407e7d39375f47e5c809cffca" },
    launcher: { address: "0x0000FffFBE8efE702c8703aE3477FF5dE3d319C0", codeHash: "0x4a586d925c9d59ece13ce2239ebd7dea9ee725f9d33c6667e0fd16ae8d977d80" },
    permit2: { address: "0x000000000022D473030F116dDEE9F6B43aC78BA3", codeHash: "0x5208783f52488f7d3493e5e38311ab707c1d75457fe472a19b0b4d57d66a7fca" },
    poolManager: { address: "0x8366a39CC670B4001A1121B8F6A443A643e40951", codeHash: "0xbd3881180b547f5fe817545743cfb4343e96b1bc6640dcd70c106b0066e95626" },
    positionManager: { address: "0x58daec3116aae6D93017bAAea7749052E8a04fA7", codeHash: "0xc873e135dc9aaec88489cfbad146b4cb49d6a32e0d80326377784b7ba17670b2" },
    quoter: { address: "0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94", codeHash: "0xd707b1da8cb165e5ea35a3b4450d971eb562ec171e23492aa117036b78a868f6" },
    uerc20Factory: { address: "0x000000e200088D55C39a11F609E5F667729ad49b", codeHash: "0x9f042af1533641f048ced56b55898d9e87b2ccb0ec6854292e2cd8ea733e6aeb" },
  },
  variants: {
    creatorFeesOff: {
      strategy: "0xAD44D55E7f8337C3cE113fBb591486E85be104b2",
      feeSplitter: "0x222D6d4f1ce59b0d48D5505114eC8Addc90A4359",
      beneficiaryVault: "0x0000000000000000000000000000000000000000",
      creatorFeesEnabled: false,
      creatorFeeNativeBps: 0,
      creatorFeeTokenBps: 0,
    },
    creatorFeesOn: {
      strategy: "0x23f8209572b4a1C2AD88A42749E830791Fb027f1",
      feeSplitter: "0xeFF166AAf189323c58dc27eD1206EB2C37FaACDf",
      beneficiaryVault: "0xd35E9CA72F64C7F93BE30fad67524323396B36D7",
      creatorFeesEnabled: true,
      creatorFeeNativeBps: 4_000,
      creatorFeeTokenBps: 0,
    },
  },
});

export function tokenLaunchComponent(name: keyof typeof TOKEN_LAUNCH_DEPLOYMENT.components) {
  const component = TOKEN_LAUNCH_DEPLOYMENT.components[name];
  if (!component) throw new Error(`Missing token-launch deployment component: ${name}`);
  return component;
}

export function tokenLaunchDeploymentVariant(creatorFeesEnabled: boolean) {
  return creatorFeesEnabled
    ? TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOn
    : TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOff;
}

export function tokenLaunchStrategyVariant(creatorFeesEnabled: boolean): TokenLaunchStrategyVariant {
  return creatorFeesEnabled ? "creator_fees_on" : "creator_fees_off";
}

export function tokenLaunchExpectedFeeSplits(creatorFeesEnabled: boolean) {
  const variant = tokenLaunchDeploymentVariant(creatorFeesEnabled);
  const compoundingRecipient = tokenLaunchComponent("compoundingClaimRecipient").address;
  if (!creatorFeesEnabled) {
    return [{ recipient: compoundingRecipient, nativeBps: 10_000, tokenBps: 10_000, useCallback: true }];
  }
  return [
    {
      recipient: variant.beneficiaryVault,
      nativeBps: variant.creatorFeeNativeBps,
      tokenBps: variant.creatorFeeTokenBps,
      useCallback: true,
    },
    {
      recipient: compoundingRecipient,
      nativeBps: 10_000 - variant.creatorFeeNativeBps,
      tokenBps: 10_000 - variant.creatorFeeTokenBps,
      useCallback: true,
    },
  ];
}
