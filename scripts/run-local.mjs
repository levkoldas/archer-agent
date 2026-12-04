import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseEnv } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const profile = process.argv[2];
const separatorIndex = process.argv.indexOf("--");

const profiles = {
  app: ["local/app.env"],
  worker: ["local/app.env", "local/worker.env"],
  migrate: ["local/app.env", "local/migrate.env"],
};

if (!(profile in profiles) || separatorIndex === -1 || separatorIndex === process.argv.length - 1) {
  console.error("Usage: node scripts/run-local.mjs <app|worker|migrate> -- <command> [args...]");
  process.exit(64);
}

const env = { ...process.env };
for (const relativePath of profiles[profile]) {
  const filePath = path.join(root, relativePath);
  let contents;
  try {
    contents = await readFile(filePath, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      console.error(`Missing local configuration: ${relativePath}`);
      console.error(`Copy ${relativePath}.example to ${relativePath} and fill in local values.`);
      process.exit(64);
    }
    throw error;
  }

  const values = parseEnv(contents);
  if (relativePath !== "local/app.env") {
    const unexpected = Object.keys(values).filter((key) => key !== "DATABASE_URL");
    if (unexpected.length > 0) {
      console.error(`${relativePath} may override only DATABASE_URL; found: ${unexpected.join(", ")}`);
      process.exit(64);
    }
  }
  Object.assign(env, values);
}

// Production points PROVIDER_FILE at /etc. Local processes use the same
// operator-managed providers.json shape, but resolve it from the repository.
env.PROVIDER_FILE = path.join(root, "config", "providers.json");
// pnpm changes cwd for filtered apps; resolve shared local data paths here.
env.TOKEN_ANALYSIS_SOURCE_REGISTRY_PATH = path.resolve(root, env.TOKEN_ANALYSIS_SOURCE_REGISTRY_PATH || "config/token-analysis-sources.json");
env.TOKEN_ANALYSIS_OBJECT_STORE_DIRECTORY = path.resolve(root, env.TOKEN_ANALYSIS_OBJECT_STORE_DIRECTORY || "var/token-analysis");
env.EQUITY_RESEARCH_OBJECT_STORE_DIRECTORY = path.resolve(root, env.EQUITY_RESEARCH_OBJECT_STORE_DIRECTORY || "var/equity-research");
if (profile === "migrate") env.ROBINHOOD_AGENT_PROCESS = "migration";

const command = process.argv[separatorIndex + 1];
const args = process.argv.slice(separatorIndex + 2);

// Package builds run Next with NODE_ENV=production; keep the local-only auth bypass
// flag out of compile-time env validation when it is set in local/app.env.
if (args.includes("build")) {
  delete env.LOCAL_DEV_AUTH_BYPASS;
}

const child = spawn(command, args, {
  cwd: process.cwd(),
  env,
  stdio: "inherit",
});

child.on("error", (error) => {
  console.error(`Failed to start ${command}: ${error.message}`);
  process.exitCode = 1;
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exitCode = code ?? 1;
});
