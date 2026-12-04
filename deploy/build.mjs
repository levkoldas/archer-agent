#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readFile, readlink, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const buildStartedAt = Date.now();
const baseProcessEnv = { ...process.env };
const appEnvPath = path.join(root, "deploy", "app.env");
const workerEnvPath = path.join(root, "deploy", "worker.env");
const migrateEnvPath = path.join(root, "deploy", "migrate.env");
const providersPath = path.join(root, "config", "providers.json");
const outputRoot = path.join(root, ".deploy");
const appOutput = path.join(outputRoot, "app");
const runtimeOutput = path.join(appOutput, "runtime");

// Never leave a previous deployment artifact looking current after any failed preflight/build.
await rm(outputRoot, { recursive: true, force: true });

await requireFile(appEnvPath, "deploy/app.env (copy deploy/app.env.example and fill in production values)");
await requireFile(workerEnvPath, "deploy/worker.env (copy deploy/worker.env.example and fill in the worker database URL)");
await requireFile(migrateEnvPath, "deploy/migrate.env (copy deploy/migrate.env.example and fill in the maintenance database URL)");
await requireFile(providersPath, "config/providers.json (copy config/providers.example.json and fill in production values)");

const providerJson = await readFile(providersPath, "utf8");
const providerConfig = JSON.parse(providerJson);

const productionEnv = parseEnv(await readFile(appEnvPath, "utf8"));
const workerEnv = parseEnv(await readFile(workerEnvPath, "utf8"));
const migrateEnv = parseEnv(await readFile(migrateEnvPath, "utf8"));
Object.assign(process.env, productionEnv, {
  NODE_ENV: "production",
  PROVIDERS_JSON: providerJson,
});

const appOrigin = productionEnv.APP_ORIGIN;
const acmeEmail = productionEnv.ACME_EMAIL;
if (!appOrigin) throw new Error("APP_ORIGIN is required in deploy/app.env");
if (!acmeEmail) throw new Error("ACME_EMAIL is required in deploy/app.env so the Caddy config can be applied");

const origin = requireHttpsOrigin(appOrigin, "APP_ORIGIN");
const siteOrigin = requireHttpsOrigin(productionEnv.SITE_ORIGIN?.trim() || deriveSiteOrigin(origin), "SITE_ORIGIN");
if (siteOrigin.hostname === origin.hostname) {
  throw new Error("APP_ORIGIN and SITE_ORIGIN must use different hosts in production");
}
const a2aPublicOrigin = requireHttpsOrigin(productionEnv.A2A_PUBLIC_ORIGIN?.trim() || origin.href, "A2A_PUBLIC_ORIGIN");
const defaultGrpcHost = `a2a.${origin.hostname.replace(/^app\./u, "")}`;
const a2aGrpcOrigin = requireHttpsOrigin(
  productionEnv.A2A_GRPC_PUBLIC_URL?.trim() || `https://${defaultGrpcHost}`,
  "A2A_GRPC_PUBLIC_URL",
);
for (const [key, expected] of Object.entries({
  HOSTNAME: "127.0.0.1",
  PORT: "3000",
  A2A_HTTP_HOST: "127.0.0.1",
  A2A_HTTP_PORT: "3001",
  A2A_GRPC_HOST: "127.0.0.1",
  A2A_GRPC_PORT: "3002",
})) {
  if (productionEnv[key] !== undefined && productionEnv[key] !== expected) {
    throw new Error(`${key} in deploy/app.env must be ${expected} to match the production Caddy upstream`);
  }
}
if (productionEnv.NODE_ENV !== "production") {
  throw new Error("NODE_ENV in deploy/app.env must be production");
}
if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/iu.test(acmeEmail)) {
  throw new Error("ACME_EMAIL in deploy/app.env must be a valid email address");
}
if (productionEnv.PROVIDER_FILE !== "/etc/robinhood-agent/providers.json") {
  throw new Error("PROVIDER_FILE in deploy/app.env must be /etc/robinhood-agent/providers.json");
}
validateProductionSmtp(productionEnv);
const expectedCallback = new URL("/api/robinhood/callback", origin).href;
if (productionEnv.ROBINHOOD_OAUTH_CALLBACK_URL && productionEnv.ROBINHOOD_OAUTH_CALLBACK_URL !== expectedCallback) {
  throw new Error(`ROBINHOOD_OAUTH_CALLBACK_URL must be ${expectedCallback}`);
}
validateSecret("BETTER_AUTH_SECRET_CURRENT", productionEnv.BETTER_AUTH_SECRET_CURRENT, 32);
if (productionEnv.BETTER_AUTH_SECRET_PREVIOUS) {
  validateSecret("BETTER_AUTH_SECRET_PREVIOUS", productionEnv.BETTER_AUTH_SECRET_PREVIOUS, 32);
}
validateJweKeys(productionEnv);
validateA2aSigningKeys(productionEnv);

validateDatabaseUrl(productionEnv.DATABASE_URL, "robinhood_agent_web", "deploy/app.env");
validateDatabaseUrl(workerEnv.DATABASE_URL, "robinhood_agent_worker", "deploy/worker.env");
validateDatabaseUrl(migrateEnv.DATABASE_URL, "robinhood_agent_maint", "deploy/migrate.env");
validateOnlyKeys(workerEnv, ["DATABASE_URL"], "deploy/worker.env");
validateOnlyKeys(migrateEnv, ["DATABASE_URL"], "deploy/migrate.env");

const queueAcl = renderValkeyAcl(productionEnv.VALKEY_QUEUE_URL, {
  label: "VALKEY_QUEUE_URL",
  port: "6379",
  keyPattern: "rhaq:*",
});
const cacheAcl = renderValkeyAcl(productionEnv.VALKEY_CACHE_URL, {
  label: "VALKEY_CACHE_URL",
  port: "6380",
  keyPattern: "rhac:*",
});

await cleanBuildOutputs();
run("pnpm", ["-r", "--if-present", "build"]);
await validateCompiledConfig();
// Builds already type-check their packages. The video app has no build script.
await runParallel([
  ["pnpm", ["-r", "--if-present", "lint"]],
  ["pnpm", ["--filter", "@robinhood-agent/social-videos", "typecheck"]],
  ["pnpm", ["--filter", "@robinhood-agent/db", "db:check"]],
]);

await mkdir(appOutput, { recursive: true });

const standalone = path.join(root, "apps", "web", ".next", "standalone");
await requireDirectory(standalone, "apps/web/.next/standalone (pnpm build did not produce the Next.js standalone output)");
await requireFile(path.join(standalone, "apps", "web", "server.js"), "standalone Next server entrypoint");
await requireDirectory(
  path.join(standalone, "apps", "web", ".next", "static"),
  "standalone Next static assets (apps/web postbuild did not complete)",
);
await requireDirectory(
  path.join(standalone, "apps", "web", "public"),
  "standalone public assets (apps/web postbuild did not complete)",
);
const webOutput = path.join(appOutput, "web");
await cp(standalone, webOutput, {
  recursive: true,
  dereference: false,
  // Next standalone contains pnpm symlinks. Without verbatimSymlinks, Node's
  // fs.cp resolves relative link targets against the local checkout and writes
  // absolute build-host paths into the deployment artifact. Those links break
  // as soon as the artifact is copied to the VPS.
  verbatimSymlinks: true,
});
await repairPnpmHoistSymlinks(webOutput);
await validatePortableSymlinks(webOutput);
await validateStandaloneRuntime(webOutput);

// Worker and A2A are deployed from one shared production workspace. They use
// the same internal packages and most of the same third-party dependencies;
// installing two independent production trees doubled both packaging work and
// transfer size without adding isolation (systemd already provides process
// isolation). Build one portable runtime and let each service execute its own
// entrypoint from that tree.
await mkdir(path.join(runtimeOutput, "apps", "worker"), { recursive: true });
await mkdir(path.join(runtimeOutput, "apps", "a2a-gateway"), { recursive: true });
await cp(path.join(root, "package.json"), path.join(runtimeOutput, "package.json"));
await cp(path.join(root, "pnpm-lock.yaml"), path.join(runtimeOutput, "pnpm-lock.yaml"));
await cp(path.join(root, "pnpm-workspace.yaml"), path.join(runtimeOutput, "pnpm-workspace.yaml"));

for (const appName of ["worker", "a2a-gateway"]) {
  const source = path.join(root, "apps", appName);
  const target = path.join(runtimeOutput, "apps", appName);
  await cp(path.join(source, "package.json"), path.join(target, "package.json"));
  await cp(path.join(source, "dist"), path.join(target, "dist"), { recursive: true });
  await requireFile(path.join(target, "dist", "index.js"), `built ${appName} entrypoint`);
}

const packageRoot = path.join(root, "packages");
const workspacePackages = new Map();
for (const directoryName of await readdir(packageRoot)) {
  const source = path.join(packageRoot, directoryName);
  if (!(await isDirectory(source))) continue;
  const manifest = JSON.parse(await readFile(path.join(source, "package.json"), "utf8"));
  workspacePackages.set(manifest.name, { directoryName, source, manifest });
}

// Include only the transitive internal runtime dependency closure of worker +
// A2A. This prevents an unrelated workspace package from silently inflating
// the server artifact and its production install.
const runtimeWorkspacePackages = new Set();
const pendingWorkspacePackages = [];
for (const appName of ["worker", "a2a-gateway"]) {
  const manifest = JSON.parse(await readFile(path.join(root, "apps", appName, "package.json"), "utf8"));
  pendingWorkspacePackages.push(...internalWorkspaceDependencies(manifest));
}
while (pendingWorkspacePackages.length > 0) {
  const packageName = pendingWorkspacePackages.pop();
  if (runtimeWorkspacePackages.has(packageName)) continue;
  const workspacePackage = workspacePackages.get(packageName);
  if (!workspacePackage) {
    throw new Error(`Missing internal runtime workspace package ${packageName}`);
  }
  runtimeWorkspacePackages.add(packageName);
  pendingWorkspacePackages.push(...internalWorkspaceDependencies(workspacePackage.manifest));
}

for (const packageName of [...runtimeWorkspacePackages].sort()) {
  const { directoryName, source } = workspacePackages.get(packageName);
  const target = path.join(runtimeOutput, "packages", directoryName);
  await mkdir(target, { recursive: true });
  await cp(path.join(source, "package.json"), path.join(target, "package.json"));
  await cp(path.join(source, "dist"), path.join(target, "dist"), { recursive: true });

  if (directoryName === "db") {
    await cp(path.join(source, "drizzle"), path.join(target, "drizzle"), { recursive: true });
  }
}

await requireFile(path.join(runtimeOutput, "packages", "db", "dist", "migrate.js"), "built migration entrypoint");
await requireDirectory(path.join(runtimeOutput, "packages", "db", "drizzle"), "packaged Drizzle migrations");

// Install production dependencies once for both runtime processes. The VPS
// receives this complete workspace and never runs pnpm. The root frozen install
// already populated pnpm's content-addressable store, so packaging is fully
// offline and cannot spend a second registry round-trip here.
run(
  "pnpm",
  ["install", "--prod", "--frozen-lockfile", "--offline"],
  runtimeOutput,
  dependencyInstallEnv(),
);
await requireDirectory(path.join(runtimeOutput, "node_modules"), "shared production node_modules");

// Keep the service-facing paths stable while sharing the physical runtime.
// This makes the packaging optimization deployment-compatible with an older
// release if activation fails before the new application directory is swapped.
await symlink("runtime", path.join(appOutput, "worker"), "dir");
await symlink("runtime", path.join(appOutput, "a2a-gateway"), "dir");

// Operator tooling: ship the A2A service-token issuer inside the shared runtime tree so
// inbound credentials can be created on the VPS with only the maintenance
// DATABASE_URL (pg resolves from the shared runtime's production node_modules; Node 24
// runs the .mts via native type stripping).
const tokenScript = path.join(root, "scripts", "create-a2a-token.mts");
await requireFile(tokenScript, "scripts/create-a2a-token.mts");
await mkdir(path.join(runtimeOutput, "scripts"), { recursive: true });
await cp(tokenScript, path.join(runtimeOutput, "scripts", "create-a2a-token.mts"));

const hosts = {
  APP_DOMAIN: origin.hostname,
  SITE_DOMAIN: siteOrigin.hostname,
  A2A_PUBLIC_DOMAIN: a2aPublicOrigin.hostname,
  A2A_GRPC_DOMAIN: a2aGrpcOrigin.hostname,
};
const caddySites = [...new Set(Object.values(hosts))].join(", ");
await writeFile(
  path.join(outputRoot, "caddy.env"),
  `CADDY_SITES=${JSON.stringify(caddySites)}\nACME_EMAIL=${acmeEmail}\n${Object.entries(hosts).map(([name, host]) => `${name}=${host}\n`).join("")}`,
  { mode: 0o600 },
);
await mkdir(path.join(outputRoot, "valkey"), { recursive: true });
await writeFile(path.join(outputRoot, "valkey", "queue.acl"), queueAcl, { mode: 0o600 });
await writeFile(path.join(outputRoot, "valkey", "cache.acl"), cacheAcl, { mode: 0o600 });

console.log(
  `Deployment artifact ready at ${appOutput} in ${((Date.now() - buildStartedAt) / 1000).toFixed(1)}s`,
);

async function runParallel(commands) {
  console.log(`\n==> running ${commands.length} validation commands in parallel`);
  const results = await Promise.all(
    commands.map(([command, args]) =>
      new Promise((resolve) => {
        const startedAt = Date.now();
        console.log(`==> ${command} ${args.join(" ")}`);
        const child = spawn(command, args, { cwd: root, env: process.env, stdio: "inherit" });
        child.once("error", (error) =>
          resolve({ command, args, error, code: null, signal: null, startedAt, finishedAt: Date.now() }),
        );
        child.once("exit", (code, signal) =>
          resolve({ command, args, error: null, code, signal, startedAt, finishedAt: Date.now() }),
        );
      }),
    ),
  );

  let exitCode = 0;
  for (const result of results) {
    const elapsedSeconds = ((result.finishedAt - result.startedAt) / 1000).toFixed(1);
    if (result.error) {
      console.error(`==> ${result.command} failed after ${elapsedSeconds}s: ${result.error.message}`);
      exitCode ||= 1;
    } else if (result.code !== 0) {
      console.error(
        result.signal
          ? `==> ${result.command} terminated by ${result.signal} after ${elapsedSeconds}s`
          : `==> ${result.command} exited with status ${result.code ?? "unknown"} after ${elapsedSeconds}s`,
      );
      exitCode ||= result.code ?? 1;
    } else {
      console.log(`==> ${result.command} completed in ${elapsedSeconds}s`);
    }
  }
  if (exitCode !== 0) process.exit(exitCode);
}

function run(command, args, cwd = root, env = process.env) {
  console.log(`\n==> ${command} ${args.join(" ")}`);
  const startedAt = Date.now();
  const result = spawnSync(command, args, {
    cwd,
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  console.log(`==> completed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
}

function internalWorkspaceDependencies(manifest) {
  return Object.keys(manifest.dependencies ?? {}).filter((name) => name.startsWith("@robinhood-agent/"));
}

function dependencyInstallEnv() {
  return { ...baseProcessEnv, NODE_ENV: "production" };
}

function validateDatabaseUrl(raw, expectedUser, source) {
  if (!raw) throw new Error(`${source} must define DATABASE_URL`);
  const url = new URL(raw);
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new Error(`${source} DATABASE_URL must use postgresql://`);
  }
  if (url.username !== expectedUser) {
    throw new Error(`${source} DATABASE_URL must use PostgreSQL role ${expectedUser}`);
  }
  if (!isLoopback(url.hostname) || (url.port && url.port !== "5432") || url.pathname !== "/robinhood_agent") {
    throw new Error(`${source} DATABASE_URL must target robinhood_agent on local PostgreSQL port 5432`);
  }
  const password = decodeURIComponent(url.password);
  if (password.length < 16 || /[\u0000-\u001f\u007f]/u.test(password) || isPlaceholder(password)) {
    throw new Error(`${source} DATABASE_URL password must be a real secret of at least 16 characters`);
  }
}

function renderValkeyAcl(raw, { label, port, keyPattern }) {
  if (!raw) throw new Error(`${label} is required in deploy/app.env`);
  const url = new URL(raw);
  if (url.protocol !== "redis:") throw new Error(`${label} must use redis:// for the loopback Valkey instance`);
  if (!isLoopback(url.hostname) || (url.port || "6379") !== port || (url.pathname !== "/0" && url.pathname !== "/")) {
    throw new Error(`${label} must target local Valkey port ${port}, database 0`);
  }
  const username = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  if (!/^[A-Za-z0-9._-]+$/u.test(username)) {
    throw new Error(`${label} username may contain only letters, numbers, dot, underscore, and hyphen`);
  }
  if (password.length < 24 || /[\u0000-\u001f\u007f]/u.test(password) || isPlaceholder(password)) {
    throw new Error(`${label} password must be a real secret with at least 24 non-control characters`);
  }
  const passwordHash = createHash("sha256").update(password, "utf8").digest("hex");
  return [
    "user default off",
    `user ${username} on #${passwordHash} ~${keyPattern} &${keyPattern} +@all -ACL -CONFIG -DEBUG -FLUSHALL -FLUSHDB -SAVE -BGSAVE -SHUTDOWN -MODULE -REPLICAOF -SLAVEOF -MONITOR`,
    "",
  ].join("\n");
}

function validateSecret(name, value, minimumLength) {
  if (!value || value.length < minimumLength || isPlaceholder(value)) {
    throw new Error(`${name} must be a real secret of at least ${minimumLength} characters`);
  }
}

function validateJweKeys(env) {
  const activeKid = env.TOKEN_JWE_ACTIVE_KID;
  if (!activeKid || !/^[A-Za-z0-9-]+$/u.test(activeKid)) {
    throw new Error("TOKEN_JWE_ACTIVE_KID may contain only letters, numbers, and hyphens");
  }
  const activeKeyName = `TOKEN_JWE_KEY_${activeKid.replaceAll("-", "_")}`;
  if (!env[activeKeyName]) {
    throw new Error(`${activeKeyName} must be present for TOKEN_JWE_ACTIVE_KID=${activeKid}`);
  }
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith("TOKEN_JWE_KEY_") || !value) continue;
    if (!/^[A-Za-z0-9_-]{43}$/u.test(value) || Buffer.from(value, "base64url").byteLength !== 32 || isPlaceholder(value)) {
      throw new Error(`${name} must be an unpadded base64url value encoding exactly 32 random bytes`);
    }
  }
}

function validateA2aSigningKeys(env) {
  const configured = env.A2A_AGENT_CARD_SIGNING_ACTIVE_KID;
  if (!configured) return;
  const kids = configured.split(",").map((kid) => kid.trim()).filter(Boolean);
  const keyNames = new Set();
  for (const kid of kids) {
    if (!/^[A-Za-z0-9_-]+$/u.test(kid)) {
      throw new Error("A2A_AGENT_CARD_SIGNING_ACTIVE_KID entries may contain only letters, numbers, underscores, and hyphens");
    }
    const keyName = `A2A_AGENT_CARD_SIGNING_KEY_${kid.replaceAll("-", "_")}`;
    if (keyNames.has(keyName)) throw new Error(`A2A signing key ids collide after environment normalization: ${kid}`);
    keyNames.add(keyName);
    const encoded = env[keyName];
    if (!encoded) throw new Error(`${keyName} must be present for active A2A signing kid ${kid}`);
    let jwk;
    try {
      jwk = JSON.parse(encoded);
    } catch {
      throw new Error(`${keyName} must contain a JSON Web Key`);
    }
    if (jwk?.kty !== "EC" || jwk?.crv !== "P-256" || typeof jwk?.x !== "string" || typeof jwk?.y !== "string" || typeof jwk?.d !== "string") {
      throw new Error(`${keyName} must contain a private P-256 JSON Web Key`);
    }
  }
}

function validateOnlyKeys(env, allowedKeys, source) {
  const allowed = new Set(allowedKeys);
  const unexpected = Object.keys(env).filter((key) => !allowed.has(key));
  if (unexpected.length > 0) {
    throw new Error(`${source} may only contain ${allowedKeys.join(", ")}; unexpected: ${unexpected.join(", ")}`);
  }
}

function isPlaceholder(value) {
  const normalized = value.toLowerCase();
  return normalized.includes("change-me") || normalized.includes("replace-with") || normalized === "replace-me";
}

function isLoopback(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
}

function validateProductionSmtp(env) {
  if (env.SMTP_HOST?.trim().toLowerCase() !== "smtp.resend.com") return;

  const port = env.SMTP_PORT?.trim();
  const secure = env.SMTP_SECURE?.trim();
  if (port !== "2465" && port !== "2587") {
    throw new Error(
      "SMTP_PORT in deploy/app.env must use Resend's DigitalOcean-safe alternate port 2465 or 2587",
    );
  }
  if (port === "2465" && secure !== "true") {
    throw new Error("SMTP_SECURE in deploy/app.env must be true when SMTP_PORT=2465");
  }
  if (port === "2587" && secure !== "false") {
    throw new Error("SMTP_SECURE in deploy/app.env must be false when SMTP_PORT=2587");
  }
}

function requireHttpsOrigin(raw, name) {
  const origin = new URL(raw);
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.port ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(origin.hostname)
  ) {
    throw new Error(`Production ${name} must be a bare https:// DNS origin on the default HTTPS port`);
  }
  return origin;
}

function deriveSiteOrigin(appOrigin) {
  const site = new URL(appOrigin.origin);
  if (site.hostname.startsWith("app.")) {
    site.hostname = site.hostname.slice("app.".length);
  }
  return site.href;
}

async function validateCompiledConfig() {
  const configModule = await import(pathToFileURL(path.join(root, "packages", "config", "dist", "index.js")).href);
  configModule.envSchema.parse(productionEnv);
  const parsedProviderConfig = configModule.providerFileSchema.parse(providerConfig);
  const agentModule = await import(pathToFileURL(path.join(root, "packages", "agent", "dist", "index.js")).href);
  agentModule.validateModelRegistry(parsedProviderConfig);
}

async function cleanBuildOutputs() {
  // Next cleans its own build outputs under a lock, retaining its compiler
  // cache and an active dev server's files.
  await rm(path.join(root, "apps", "worker", "dist"), { recursive: true, force: true });
  await rm(path.join(root, "apps", "a2a-gateway", "dist"), { recursive: true, force: true });
  for (const name of await readdir(path.join(root, "packages"))) {
    await rm(path.join(root, "packages", name, "dist"), { recursive: true, force: true });
  }
}

async function validateStandaloneRuntime(artifactRoot) {
  const serverEntrypoint = path.join(artifactRoot, "apps", "web", "server.js");
  const artifactRequire = createRequire(pathToFileURL(serverEntrypoint));

  let resolvedNext;
  try {
    // Resolve exactly as the generated standalone server does. In a monorepo,
    // Next may place this under apps/web/node_modules rather than the artifact
    // root's node_modules. A hard-coded root lookup therefore rejects valid
    // standalone layouts.
    resolvedNext = artifactRequire.resolve("next");
  } catch {
    throw new Error("Missing portable standalone Next runtime");
  }

  let physicalNext;
  try {
    physicalNext = await realpath(resolvedNext);
  } catch {
    throw new Error(`Broken standalone Next runtime: ${resolvedNext}`);
  }

  const relativeNext = path.relative(artifactRoot, physicalNext);
  if (
    relativeNext === ".." ||
    relativeNext.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeNext)
  ) {
    throw new Error(
      `Standalone Next runtime resolves outside deployment artifact: ${resolvedNext} -> ${physicalNext}`,
    );
  }

  // Node >=22.12 prefers the module-sync condition from @swc/helpers. Next's
  // Turbopack standalone tracer regressed in 16.3.1 and omitted this ESM file
  // under pnpm layouts, even though the CJS fallback was present. Resolve the
  // same subpath from inside Next so a broken trace fails locally.
  const nextRequire = createRequire(pathToFileURL(physicalNext));
  let resolvedSwcHelper;
  try {
    resolvedSwcHelper = nextRequire.resolve("@swc/helpers/_/_interop_require_default");
  } catch (error) {
    throw new Error(
      "Missing portable standalone @swc/helpers module-sync runtime",
      { cause: error },
    );
  }

  let physicalSwcHelper;
  try {
    physicalSwcHelper = await realpath(resolvedSwcHelper);
  } catch {
    throw new Error(`Broken standalone @swc/helpers runtime: ${resolvedSwcHelper}`);
  }

  const relativeSwcHelper = path.relative(artifactRoot, physicalSwcHelper);
  if (
    relativeSwcHelper === ".." ||
    relativeSwcHelper.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeSwcHelper)
  ) {
    throw new Error(
      `Standalone @swc/helpers runtime resolves outside deployment artifact: ${resolvedSwcHelper} -> ${physicalSwcHelper}`,
    );
  }
}

/**
 * Reconcile pnpm's internal hoist layer inside the standalone artifact.
 * `node_modules/.pnpm/node_modules/<name>` is a directory of symlinks into the
 * real store (`../<name>@<version>/node_modules/<name>`). Next's output tracing
 * copies these hoist links verbatim but only traces the actual package copies
 * its dependency walk resolved — which can be a different version than the one
 * the hoist link points at (e.g. mime-types@2 traced via form-data while the
 * hoist link points at mime-types@3 pulled by express 5). Such links would be
 * broken on the VPS. Re-point each broken hoist link at the first same-named
 * package copy that IS present in the artifact; drop the link when no copy
 * exists (the hoist layer is an internal resolution aid — the standalone
 * server resolves through the traced real paths).
 */
async function repairPnpmHoistSymlinks(artifactRoot) {
  const hoistDir = path.join(artifactRoot, "node_modules", ".pnpm", "node_modules");
  const pnpmStore = path.join(artifactRoot, "node_modules", ".pnpm");
  let repaired = 0;
  let entries;
  try {
    entries = await readdir(hoistDir, { withFileTypes: true });
  } catch {
    return 0; // no hoist layer in this artifact
  }
  for (const entry of entries) {
    if (!entry.isSymbolicLink()) continue;
    const linkPath = path.join(hoistDir, entry.name);
    const target = await readlink(linkPath);
    const resolvedTarget = path.resolve(hoistDir, target);
    try {
      await lstat(resolvedTarget);
      continue; // link is fine
    } catch {
      // broken hoist link — reconcile below
    }
    const candidates = (await readdir(pnpmStore)).filter((dir) => dir.startsWith(`${entry.name}@`));
    if (candidates.length === 0) {
      await rm(linkPath, { force: true });
      repaired += 1;
      continue;
    }
    const replacement = path.join(pnpmStore, candidates[0], "node_modules", entry.name);
    await rm(linkPath, { force: true });
    await symlink(path.relative(hoistDir, replacement), linkPath);
    repaired += 1;
  }
  if (repaired > 0) {
    console.log(`==> reconciled ${repaired} pnpm hoist symlink(s) in the standalone artifact`);
  }
  return repaired;
}

async function validatePortableSymlinks(artifactRoot) {
  const pending = [artifactRoot];
  while (pending.length > 0) {
    const directory = pending.pop();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
        continue;
      }
      if (!entry.isSymbolicLink()) continue;

      // A standalone deployment must not retain absolute links to the build
      // machine, nor relative links that escape the artifact tree.
      const target = await readlink(entryPath);
      if (path.isAbsolute(target)) {
        throw new Error(`Non-portable absolute symlink in standalone artifact: ${entryPath} -> ${target}`);
      }
      const resolvedTarget = path.resolve(path.dirname(entryPath), target);
      const relativeTarget = path.relative(artifactRoot, resolvedTarget);
      if (relativeTarget === ".." || relativeTarget.startsWith(`..${path.sep}`) || path.isAbsolute(relativeTarget)) {
        throw new Error(`Standalone symlink escapes deployment artifact: ${entryPath} -> ${target}`);
      }

      try {
        await lstat(resolvedTarget);
      } catch {
        throw new Error(`Broken symlink in standalone artifact: ${entryPath} -> ${target}`);
      }
    }
  }
}

async function requireFile(file, description) {
  try {
    const info = await stat(file);
    if (info.isFile()) return;
  } catch {
    // handled below
  }
  throw new Error(`Missing ${description}`);
}

async function requireDirectory(directory, description) {
  try {
    const info = await stat(directory);
    if (info.isDirectory()) return;
  } catch {
    // handled below
  }
  throw new Error(`Missing ${description}`);
}
