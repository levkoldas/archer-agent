# Archer Agent

Archer Agent is a self-hosted, multi-user platform for market research, Robinhood brokerage, and Robinhood Chain. One deployment can serve many users, each with their own account and workspace. Use it to ask market questions in chat, review filings and holdings, and manage watchlists, scans, and automations.

The model can prepare trade proposals but cannot place or cancel orders directly. Application code enforces policy and reviews the exact order before execution. Wallet transactions require authorization; an ambiguous brokerage submission is reconciled, not resubmitted. This is software, not investment advice or an official Robinhood product.

![Archer Agent landing page showing the order review and approval workflow](assets/readme/frontpage.webp)

## Accounts and workspaces

Users can register with an email address and password and verify their email before signing in. Each account has its own conversation history, settings, and automations. Users can connect their own Robinhood account or wallet when they need those features; the instance does not share one brokerage account or wallet across users.

The operator configures the model provider, email delivery, and infrastructure for the instance. Users do not need to supply their own model API keys. Visitors can also try guest chat without registering; it does not access brokerage accounts, place orders, or save conversation history.

![Guest chat welcome screen with example topics and the message composer](assets/readme/guest-chat.webp)

## Run locally

Use a POSIX shell on Linux or macOS (WSL on Windows). Install [Node.js 24](https://nodejs.org/), [pnpm 11.29.0](https://pnpm.io/installation), [PostgreSQL 18 or later](https://www.postgresql.org/download/) with `pg_trgm` and `pg_stat_statements`, [Valkey 9.2.1 or later](https://valkey.io/topics/installation/), and [Mailpit](https://mailpit.axllent.org/docs/install/). You also need an API key for a model that supports tool calling and structured outputs. A Robinhood account or wallet is not required to start.

### 1. Install and copy the examples

Use a current [Git](https://git-scm.com/downloads) client with SHA-256 repository support. If your system Git cannot clone the repository, install a newer Git and try again.

```sh
git clone https://github.com/levkoldas/archer-agent.git
cd archer-agent
pnpm install --frozen-lockfile

umask 077
cp local/app.env.example local/app.env
cp local/worker.env.example local/worker.env
cp local/migrate.env.example local/migrate.env
cp config/providers.example.json config/providers.json
```

In `local/app.env`, set `BETTER_AUTH_SECRET_CURRENT` to the output of `openssl rand -hex 32`. Set `TOKEN_JWE_KEY_2026_08` to the output of `node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'`. Keep both values private and persistent. Set `OPENCODE_API_KEY` for the example model, or change `LLM_MODEL` to the `provider:model` you want and set the credential named by that provider's `apiKeyEnv`. Set `SEC_EDGAR_USER_AGENT` to identify your instance with a monitored contact before running the research worker.

### 2. Create the database

Start PostgreSQL. The commands below use a Linux installation with a `postgres` system user; on other installations, run `psql` as your cluster administrator instead.

```sh
sudo -u postgres psql -X -d postgres -f - < ops/postgresql/bootstrap.sql
sudo -u postgres psql -X -d postgres \
  -c '\password robinhood_agent_web' \
  -c '\password robinhood_agent_worker' \
  -c '\password robinhood_agent_maint'
```

Use a distinct random password for each role (`openssl rand -hex 32`). Set `DATABASE_URL` in each file: `local/app.env` uses `robinhood_agent_web`, `local/worker.env` uses `robinhood_agent_worker`, and `local/migrate.env` uses `robinhood_agent_maint`. See each example for the URL form. Use TCP to `127.0.0.1:5432` and point all three URLs at `robinhood_agent`. The worker and migration files override only the database URL; there is no repository-root `.env`.

```sh
pnpm --filter '@robinhood-agent/db^...' run --if-present build
pnpm db:migrate
sudo -u postgres psql -X -d postgres -f - < ops/postgresql/runtime-grants.sql
```

### 3. Start the other services

Run the two loopback Valkey instances and Mailpit in separate terminals. These ports and settings match `local/app.env.example`. Keep the queue and the disposable cache on separate instances; logical Valkey databases share the same eviction policy.

```sh
mkdir -p var/valkey/queue var/valkey/cache
valkey-server --bind 127.0.0.1 --protected-mode yes --port 6379 \
  --dir "$PWD/var/valkey/queue" --appendonly yes --maxmemory 128mb --maxmemory-policy noeviction
```

```sh
valkey-server --bind 127.0.0.1 --protected-mode yes --port 6380 \
  --dir "$PWD/var/valkey/cache" --appendonly no --save '' --maxmemory 64mb --maxmemory-policy allkeys-lfu
```

```sh
mailpit --smtp 127.0.0.1:1025 --listen 127.0.0.1:8025
```

### 4. Start Archer

```sh
pnpm dev
```

Open [Archer](http://app.localhost:3000). To create an account, use [Sign up](http://app.localhost:3000/login?mode=signup) and open the verification link in [Mailpit](http://127.0.0.1:8025). The landing site is [localhost:3000](http://localhost:3000). Check [readiness](http://app.localhost:3000/api/health/ready) to verify the database, Valkey, and model configuration; readiness does not submit a model request.

Configure chain RPC, Reown, or brokerage OAuth only for the features you use. Local OAuth callbacks may be rejected by external providers; use a registered HTTPS app origin when required. The optional A2A gateway runs separately with `pnpm dev:a2a` and uses loopback ports 3001 (HTTP) and 3002 (gRPC) by default.

## Project layout and checks

| Path                                   | Purpose                                                                |
| -------------------------------------- | ---------------------------------------------------------------------- |
| `apps/web`                             | Next.js UI, API routes and agent streaming                             |
| `apps/worker`                          | BullMQ jobs, ingestion, email, automations and reconciliation          |
| `apps/a2a-gateway`                     | Agent-to-Agent protocol gateway                                        |
| `packages/`                            | Domain services, model, brokerage, chain, auth, persistence and queues |
| `packages/db/drizzle`                  | PostgreSQL schema migrations and journal                               |
| `local/`, `config/`, `deploy/`, `ops/` | Configuration examples and native host deployment tooling              |

```sh
pnpm typecheck
pnpm lint
pnpm db:check
pnpm build
```

After a build, run `pnpm start:web` and `pnpm start:worker` in separate terminals to use the built artifacts with local configuration. Re-run migrations when the schema changes; it is not part of application startup.

To work on the optional Remotion media workspace, generate its ignored audio assets with `pnpm --filter @robinhood-agent/social-videos audio:bed` before `pnpm video:studio` or `pnpm video:render`.

## Self-host in production

The optional `pnpm deploy` workflow builds on Linux and deploys over SSH to an Ubuntu host on the same CPU architecture. The host needs Node 24, PostgreSQL 18+, Valkey 9.2.1+, Caddy, systemd, `rsync`, and `curl`. The PostgreSQL `main` cluster must be online on port 5432, and the deployment account needs passwordless `sudo` for the apply script. The workflow does not install OS packages or upgrade data directories.

Copy the `.example` files in `deploy/` to their names without `.example` and fill in your own SSH target, HTTPS origins and service credentials. Keep the three database roles separate, configure TLS-capable SMTP and a real SEC contact, and set the two Valkey URLs with distinct ACL passwords. The templates in [`ops/`](ops) specify the system service layout. Back up PostgreSQL, the durable queue, and any configured object stores and encryption keys before deploying. Do not expose PostgreSQL or Valkey to the Internet.

## Third-party notices

See [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) for notices covering bundled third-party material. Those terms are not a license for the rest of this repository.
