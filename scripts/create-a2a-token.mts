#!/usr/bin/env node
/**
 * Issue an inbound A2A service API token (§9.3 of the A2A implementation
 * spec). Operator tooling only — NOT a test package. Creates (or reuses) an
 * a2a_principals row of kind `service_token` and one a2a_service_tokens row,
 * then prints the bearer token exactly once.
 *
 * The token is `archer_a2a_<public-id>_<secret>`; only a keyed digest
 * (sha256(<token row id> + "\0" + <secret>)) is ever stored, matching the
 * gateway verifier in apps/a2a-gateway/src/auth-middleware.ts.
 *
 * Usage (local development, standard wrapper):
 *   node scripts/run-local.mjs migrate -- tsx scripts/create-a2a-token.mts \
 *     --subject <caller-id> [options]
 *
 * Usage (production VPS — the script ships inside every deployment artifact
 * under worker/scripts/ and runs with only the maintenance DATABASE_URL):
 *   sudo /usr/local/bin/node --env-file=/etc/robinhood-agent/migrate.env \
 *     /srv/robinhood-agent/app/worker/scripts/create-a2a-token.mts \
 *     --subject <caller-id> [options]
 *
 * Options:
 *   --subject <id>          Stable caller id (required; becomes the principal
 *                           subject, e.g. "partner-alice-gateway").
 *   --tenant <id>           Tenant id (default: "default").
 *   --description <text>    Token description (default: derived from subject).
 *   --operations <list>     Comma-separated a2a operation scopes to grant
 *                           (default: all operation scopes).
 *   --skills <list>         Comma-separated a2a:skill:<id> scopes to grant
 *                           (default: all public research skills; pass an
 *                           empty value --skills= to grant none).
 *   --expires-in-days <n>   Token expiry in whole days (default: never).
 *   --public-id <id>        Optional explicit public id, 16-64 chars of
 *                           [A-Za-z0-9_-] (default: random 24 chars).
 *   --secret <secret>       Optional explicit secret, 43-128 chars of
 *                           [A-Za-z0-9_-] (default: random 48 chars).
 *   --no-reuse-principal    Always create a new principal row instead of
 *                           reusing the one keyed by (subject, tenant).
 *   --help                  Show this help.
 *
 * Re-running for the same --subject reuses the principal, re-activates it,
 * and applies the new principal-wide ceiling. Existing tokens can use only
 * scopes present in both that ceiling and their originally issued scopes.
 * Each run always creates a new token.
 */
import { createHash, randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import pg from "pg";

const { Pool } = pg;

// Canonical scope lists (mirror packages/a2a/src/constants.ts).
const OPERATION_SCOPES = [
  "a2a:message:send",
  "a2a:message:stream",
  "a2a:task:read",
  "a2a:task:list",
  "a2a:task:cancel",
  "a2a:task:subscribe",
  "a2a:push:manage",
  "a2a:card:extended",
] as const;

const SKILL_SCOPES = [
  "a2a:skill:market-research",
  "a2a:skill:asset-explanation",
  "a2a:skill:research-comparison",
] as const;

const TOKEN_PREFIX = "archer_a2a_";
// Must match the gateway verifier regex (apps/a2a-gateway/src/auth-middleware.ts).
const PUBLIC_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{43,128}$/;
const OPERATION_SCOPE_RE = /^a2a:[A-Za-z0-9:_-]+$/;
const SKILL_SCOPE_RE = /^a2a:skill:[A-Za-z0-9:_-]+$/;
// Non-OIDC principals use a stable sentinel so the unique tuple
// (kind, issuer, subject, tenant_id) is never NULL.
const SENTINEL_ISSUER = "archer-a2a";

function fail(message: string): never {
  console.error(`error: ${message}`);
  process.exit(64);
}

function randomId(length: number): string {
  return randomBytes(Math.ceil((length * 3) / 4))
    .toString("base64url")
    .slice(0, length);
}

function splitList(value: string | undefined): string[] {
  if (value === undefined) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function usage(): void {
  console.log(`Usage: tsx scripts/create-a2a-token.mts --subject <caller-id> [options]

Creates (or reuses) an A2A service-token principal and issues one bearer
token: ${TOKEN_PREFIX}<public-id>_<secret>. The secret is printed exactly once.

Options:
  --subject <id>          Stable caller id (required)
  --tenant <id>           Tenant id (default: "default")
  --description <text>    Token description
  --operations <list>     Comma-separated a2a operation scopes (default: all)
  --skills <list>         Comma-separated a2a:skill:<id> scopes (default: all;
                          --skills= grants none)
  --expires-in-days <n>   Token expiry in whole days (default: never)
  --public-id <id>        16-64 chars of [A-Za-z0-9_-] (default: random)
  --secret <secret>       43-128 chars of [A-Za-z0-9_-] (default: random)
  --no-reuse-principal    Always create a new principal row
  --help                  Show this help

Local:   node scripts/run-local.mjs migrate -- tsx scripts/create-a2a-token.mts --subject <id>
VPS:     sudo /usr/local/bin/node --env-file=/etc/robinhood-agent/migrate.env \\
           /srv/robinhood-agent/app/worker/scripts/create-a2a-token.mts --subject <id>`);
}

async function main(): Promise<void> {
  // pnpm run forwards a `--` separator (e.g. `pnpm a2a:token -- --subject <id>`),
  // which parseArgs treats as the terminator. Drop a single leading `--` so the
  // real flags parse.
  let argv = process.argv.slice(2);
  if (argv[0] === "--") argv = argv.slice(1);
  const { values } = parseArgs({
    args: argv,
    options: {
      subject: { type: "string" },
      tenant: { type: "string", default: "default" },
      description: { type: "string" },
      operations: { type: "string" },
      skills: { type: "string" },
      "expires-in-days": { type: "string" },
      "public-id": { type: "string" },
      secret: { type: "string" },
      "no-reuse-principal": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    usage();
    process.exit(0);
  }

  const subject = values.subject?.trim() ?? "";
  if (!subject) fail("--subject is required (the stable caller id)");
  if (subject.length > 128) fail("--subject must be at most 128 characters");
  const tenant = values.tenant.trim() || "default";
  if (tenant.length > 128) fail("--tenant must be at most 128 characters");

  const operationScopes = splitList(values.operations);
  const grantedOperations =
    operationScopes.length > 0 ? operationScopes : [...OPERATION_SCOPES];
  for (const scope of grantedOperations) {
    if (!OPERATION_SCOPE_RE.test(scope)) {
      fail(`invalid operation scope: ${scope} (must match ${OPERATION_SCOPE_RE})`);
    }
  }

  const skillScopes = splitList(values.skills);
  const grantedSkills = values.skills === undefined ? [...SKILL_SCOPES] : skillScopes;
  for (const scope of grantedSkills) {
    if (!SKILL_SCOPE_RE.test(scope)) {
      fail(`invalid skill scope: ${scope} (must match ${SKILL_SCOPE_RE})`);
    }
  }

  let expiresAt: Date | null = null;
  if (values["expires-in-days"] !== undefined) {
    const days = Number(values["expires-in-days"]);
    if (!Number.isInteger(days) || days < 1) fail("--expires-in-days must be a positive whole number of days");
    expiresAt = new Date(Date.now() + days * 86_400_000);
  }

  const publicId = values["public-id"]?.trim() ?? randomId(24);
  if (!PUBLIC_ID_RE.test(publicId)) {
    fail(`--public-id must match ${PUBLIC_ID_RE}`);
  }
  const secret = values.secret?.trim() ?? randomId(48);
  if (!SECRET_RE.test(secret)) {
    fail(`--secret must match ${SECRET_RE}`);
  }

  const description = values.description?.trim() ?? `A2A service token for ${subject} (${tenant})`;

  const databaseUrl = process.env["DATABASE_URL"];
  if (!databaseUrl) {
    fail(
      "DATABASE_URL is required. Local: run through `node scripts/run-local.mjs migrate -- ...`. " +
        "VPS: use `sudo node --env-file=/etc/robinhood-agent/migrate.env ...`.",
    );
  }

  const scopePolicy = {
    operations: grantedOperations,
    skills: grantedSkills,
  };
  const scopesJson = [...grantedOperations, ...grantedSkills];

  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  let reusedPrincipal = false;
  let principalId = "";
  let tokenId = "";
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Reuse the principal keyed by (service_token, subject, tenant) unless
      // the operator explicitly asked for a fresh row.
      const existing = await client.query(
        `SELECT id FROM a2a_principals
         WHERE kind = 'service_token' AND subject = $1 AND tenant_id = $2
         LIMIT 1`,
        [subject, tenant],
      );
      if (existing.rowCount === 1 && existing.rows[0] && !values["no-reuse-principal"]) {
        reusedPrincipal = true;
        principalId = existing.rows[0].id as string;
        await client.query(
          `UPDATE a2a_principals
           SET scope_policy = $1::jsonb, status = 'active', revision = revision + 1, updated_at = now()
           WHERE id = $2`,
          [JSON.stringify(scopePolicy), principalId],
        );
      } else {
        const inserted = await client.query(
          `INSERT INTO a2a_principals (kind, issuer, subject, tenant_id, status, scope_policy, revision)
           VALUES ('service_token', $1, $2, $3, 'active', $4::jsonb, 1)
           RETURNING id`,
          [SENTINEL_ISSUER, subject, tenant, JSON.stringify(scopePolicy)],
        );
        principalId = inserted.rows[0]!.id as string;
      }

      // Insert with a placeholder digest, then fill in the real digest once the
      // DB-generated row id is known (the digest is keyed on the row id).
      const insertedToken = await client.query(
        `INSERT INTO a2a_service_tokens
           (public_id, principal_id, token_prefix, secret_digest, scopes, description, expires_at)
         VALUES ($1, $2, $3, 'pending', $4::jsonb, $5, $6)
         RETURNING id`,
        [publicId, principalId, `${TOKEN_PREFIX}${publicId}_`, JSON.stringify(scopesJson), description, expiresAt],
      );
      tokenId = insertedToken.rows[0]!.id as string;
      const digest = createHash("sha256").update(`${tokenId}\u0000${secret}`).digest("hex");
      await client.query(`UPDATE a2a_service_tokens SET secret_digest = $1 WHERE id = $2`, [digest, tokenId]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    fail(`database operation failed: ${detail}`);
  } finally {
    await pool.end().catch(() => undefined);
  }

  const scopesLabel =
    grantedSkills.length > 0
      ? `operations=[${grantedOperations.join(", ")}] skills=[${grantedSkills.join(", ")}]`
      : `operations=[${grantedOperations.join(", ")}] skills=none`;

  console.log("A2A service token created");
  console.log(`  principal:   ${principalId}${reusedPrincipal ? " (reused)" : ""}`);
  console.log(`  subject:     ${subject}`);
  console.log(`  tenant:      ${tenant}`);
  console.log(`  token id:    ${tokenId}`);
  console.log(`  expires:     ${expiresAt ? expiresAt.toISOString() : "never"}`);
  console.log(`  scopes:      ${scopesLabel}`);
  console.log(`  token:       ${TOKEN_PREFIX}${publicId}_${secret}`);
  console.log("");
  console.log("The secret is shown once and cannot be retrieved again; store it securely.");
}

main().catch((error: unknown) => {
  console.error("error:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
