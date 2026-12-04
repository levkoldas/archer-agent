import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const source = process.argv[2];
if (!source) {
  throw new Error("Usage: node scripts/generate-token-launch-artifacts.mjs <liquidity-launcher checkout>");
}

const contracts = [
  {
    name: "FEE_SPLITTER",
    artifact: "out/FeeSplitter.sol/FeeSplitter.json",
    fallbackArtifact: "out/FeeSplitter.sol/FeeSplitter.0.8.26.json",
  },
  {
    name: "INSTANT_LAUNCH_STRATEGY",
    artifact: "out/InstantLaunchStrategy.sol/InstantLaunchStrategy.json",
  },
];

async function artifactFor(contract) {
  for (const candidate of [contract.artifact, contract.fallbackArtifact].filter(Boolean)) {
    try {
      return JSON.parse(await readFile(path.join(source, candidate), "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  throw new Error(`Missing compiled artifact for ${contract.name}`);
}

const lines = [
  "// Generated from the pinned upstream Uniswap liquidity-launcher checkout.",
  "// Regenerate with scripts/generate-token-launch-artifacts.mjs; do not hand-edit.",
  'import type { Hex } from "viem";',
  "",
  'export const TOKEN_LAUNCH_CONTRACT_SOURCE_COMMIT = "dd8769cd45c0e9450e928513ee129b0af74f7f32" as const;',
  "",
];

for (const contract of contracts) {
  const artifact = await artifactFor(contract);
  const creation = artifact.bytecode.object.startsWith("0x")
    ? artifact.bytecode.object
    : `0x${artifact.bytecode.object}`;
  const runtime = artifact.deployedBytecode.object.startsWith("0x")
    ? artifact.deployedBytecode.object
    : `0x${artifact.deployedBytecode.object}`;
  lines.push(`export const ${contract.name}_CREATION_CODE = ${JSON.stringify(creation)} as Hex;`);
  lines.push(`export const ${contract.name}_RUNTIME_TEMPLATE = ${JSON.stringify(runtime)} as Hex;`);
  lines.push(
    `export const ${contract.name}_IMMUTABLE_REFERENCES = ${JSON.stringify(artifact.deployedBytecode.immutableReferences ?? {})} as const;`,
  );
  lines.push("");
}

await writeFile(
  path.resolve("packages/robinhood-chain/src/token-launch/artifacts.generated.ts"),
  `${lines.join("\n")}\n`,
);
