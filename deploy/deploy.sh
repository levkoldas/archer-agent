#!/usr/bin/env bash
# Build locally and transfer one isolated candidate. Only the VPS apply phase
# can change the live release, and it holds the host's deployment lock.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -f deploy/deploy.env ]]; then
  # deploy/deploy.env is intentionally simple shell syntax for SSH settings only.
  # shellcheck disable=SC1091
  source deploy/deploy.env
fi

: "${DEPLOY_TARGET:?set DEPLOY_TARGET (for example ubuntu@203.0.113.10) in deploy/deploy.env or the environment}"
DEPLOY_PORT="${DEPLOY_PORT:-22}"
if [[ ! "$DEPLOY_PORT" =~ ^[0-9]{1,5}$ ]] || (( 10#$DEPLOY_PORT < 1 || 10#$DEPLOY_PORT > 65535 )); then
  echo "DEPLOY_PORT must be an integer from 1 to 65535." >&2
  exit 64
fi
DEPLOY_PORT=$((10#$DEPLOY_PORT))

for command in node pnpm ssh rsync mktemp rm flock; do
  command -v "$command" >/dev/null 2>&1 || { echo "Missing local command: $command" >&2; exit 64; }
done

# The build and packaging commands share workspace outputs. Lock the checkout
# itself, not .deploy, which the build replaces.
exec {LOCAL_LOCK}<"$ROOT"
if ! flock -n "$LOCAL_LOCK"; then
  echo "Another deployment is using this checkout." >&2
  exit 75
fi

for file in deploy/app.env deploy/worker.env deploy/migrate.env config/providers.json; do
  [[ -f "$file" ]] || { echo "Missing local deploy configuration: $file" >&2; exit 64; }
done

umask 077
SSH_CONTROL_DIR="$(mktemp -d /tmp/robinhood-agent-deploy-ssh.XXXXXX)"
SSH_CONTROL_PATH="$SSH_CONTROL_DIR/%C"
SSH_OPTIONS=(-p "$DEPLOY_PORT" -o ControlMaster=auto -o ControlPersist=600 -o "ControlPath=$SSH_CONTROL_PATH")
RSYNC_SSH="ssh -p $DEPLOY_PORT -o ControlMaster=auto -o ControlPersist=600 -o ControlPath=$SSH_CONTROL_PATH"
DEPLOY_STARTED_AT=$SECONDS
REMOTE_STAGE=
APPLY_SUBMITTED=0

remote() {
  # Do not let a persistent SSH master inherit the checkout lock.
  ssh "${SSH_OPTIONS[@]}" -- "$DEPLOY_TARGET" "$@" {LOCAL_LOCK}<&-
}

stage_rsync() {
  local server_command=$1
  shift
  rsync "--rsync-path=$server_command" -e "$RSYNC_SSH" "$@" {LOCAL_LOCK}<&-
}

cleanup() {
  local status=$?
  if [[ -n "$REMOTE_STAGE" ]] && (( APPLY_SUBMITTED == 0 )); then
    if ! remote "sudo rm -rf -- $REMOTE_STAGE"; then
      echo "Could not remove unused remote stage $REMOTE_STAGE." >&2
    fi
  fi
  ssh "${SSH_OPTIONS[@]}" -O exit -- "$DEPLOY_TARGET" >/dev/null 2>&1 || true
  rm -rf -- "$SSH_CONTROL_DIR"
  if (( status == 0 )); then
    echo "==> total deploy time: $((SECONDS - DEPLOY_STARTED_AT))s"
  fi
  return "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

LOCAL_NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [[ "$LOCAL_NODE_MAJOR" != 24 ]]; then
  echo "Local Node.js 24 is required; found $(node --version)." >&2
  exit 64
fi
LOCAL_PNPM_MAJOR="$(pnpm --version | cut -d. -f1)"
if [[ "$LOCAL_PNPM_MAJOR" != 11 ]]; then
  echo "Local pnpm 11 is required; found pnpm $(pnpm --version)." >&2
  exit 64
fi

LOCAL_OS="$(uname -s)"
LOCAL_ARCH="$(uname -m)"
if [[ "$LOCAL_OS" != Linux ]]; then
  echo "Local builds must run on Linux because production node_modules can contain platform-specific binaries." >&2
  echo "Use Linux/WSL/VM matching the VPS architecture; local OS is ${LOCAL_OS}." >&2
  exit 65
fi

printf '==> checking VPS prerequisites\n'
REMOTE_PREREQUISITES="$(remote 'bash -se' <<'REMOTE_CHECK'
set -euo pipefail
for command in sudo rsync curl flock sha256sum systemctl systemd-analyze runuser caddy psql pg_isready pg_ctlcluster pg_lsclusters; do
  command -v "$command" >/dev/null 2>&1 || { echo "Missing VPS command: $command" >&2; exit 64; }
done
test -x /usr/local/bin/node || { echo "Missing /usr/local/bin/node on VPS." >&2; exit 64; }
major=$(/usr/local/bin/node -p 'process.versions.node.split(".")[0]')
[[ "$major" == 24 ]] || { echo "VPS /usr/local/bin/node must be Node 24." >&2; exit 64; }
test -x /usr/bin/valkey-server || { echo "Missing /usr/bin/valkey-server on VPS." >&2; exit 64; }
valkey_version=$(/usr/bin/valkey-server --version)
if [[ ! "$valkey_version" =~ ^Valkey\ server\ v=([0-9]+)\.([0-9]+)\.([0-9]+)[[:space:]] ]] ||
   (( BASH_REMATCH[1] < 9 ||
      (BASH_REMATCH[1] == 9 && (BASH_REMATCH[2] < 2 || (BASH_REMATCH[2] == 2 && BASH_REMATCH[3] < 1))) )); then
  echo "Valkey 9.2.1 or newer is required; found: $valkey_version" >&2
  exit 69
fi
id valkey >/dev/null 2>&1 || { echo "Missing valkey service account on VPS." >&2; exit 64; }
id caddy >/dev/null 2>&1 || { echo "Missing caddy service account on VPS." >&2; exit 64; }
sudo -n true || { echo "DEPLOY_TARGET must have passwordless sudo." >&2; exit 77; }
pg_major="$(pg_lsclusters --no-header |
  awk '($1 == "18" || $1 == "19") && $2 == "main" && $3 == "5432" && $4 == "online" { print $1 }')"
if [[ "$pg_major" != 18 && "$pg_major" != 19 ]]; then
  echo "PostgreSQL 19/main (or 18/main) must be online on port 5432." >&2
  exit 69
fi
pg_isready -q -h 127.0.0.1 -p 5432 || {
  echo "PostgreSQL $pg_major/main is not accepting TCP connections on 127.0.0.1:5432." >&2
  exit 69
}
printf '%s %s\n' "$(uname -m)" "$pg_major"
REMOTE_CHECK
)"
read -r REMOTE_ARCH REMOTE_PG_MAJOR <<<"$REMOTE_PREREQUISITES"
if [[ "$REMOTE_PG_MAJOR" != 18 && "$REMOTE_PG_MAJOR" != 19 ]]; then
  echo "Unexpected PostgreSQL cluster from VPS preflight." >&2
  exit 69
fi
if [[ "$LOCAL_ARCH" != "$REMOTE_ARCH" ]]; then
  echo "Local/VPS architecture mismatch: local=${LOCAL_ARCH}, VPS=${REMOTE_ARCH}." >&2
  exit 65
fi

printf '==> synchronizing local dependencies with lockfile\n'
pnpm install --frozen-lockfile --prefer-offline

printf '==> building and packaging locally\n'
node deploy/build.mjs
node deploy/render-db-passwords.mjs > "$SSH_CONTROL_DIR/role-passwords.sql"

printf '==> allocating an isolated VPS stage\n'
staged_path="$(remote 'sudo flock -n -E 75 /run/lock/robinhood-agent-deploy.lock bash -se' <<'REMOTE_PREPARE'
set -euo pipefail
root=/srv/robinhood-agent
for path in "$root" "$root/app" "$root/.previous"; do
  if [[ -L "$path" ]]; then
    echo "Refusing symlinked deployment path: $path" >&2
    exit 66
  fi
done
if ! id robinhood-agent >/dev/null 2>&1; then
  useradd --system --home-dir "$root" --shell /usr/sbin/nologin robinhood-agent
fi
install -d -o root -g robinhood-agent -m 0750 "$root"
mktemp -d "$root/.incoming.XXXXXXXX"
REMOTE_PREPARE
)"
if [[ ! "$staged_path" =~ ^/srv/robinhood-agent/\.incoming\.[[:alnum:]]{8}$ ]]; then
  echo 'Unexpected staging path from VPS.' >&2
  exit 66
fi
REMOTE_STAGE="$staged_path"

printf '==> staging built application while current services remain online\n'
# A fresh stage cannot mutate an inode shared with the live release. Hold a
# shared host lock while using app as a link source so it cannot move mid-copy.
stage_rsync 'sudo flock -s -n -E 75 /run/lock/robinhood-agent-deploy.lock rsync' \
  -az --checksum --no-times --stats --link-dest=/srv/robinhood-agent/app \
  --chown=robinhood-agent:robinhood-agent .deploy/app/ "$DEPLOY_TARGET:$REMOTE_STAGE/app/"

printf '==> staging service configuration\n'
stage_rsync 'sudo rsync' -a --chown=root:root --chmod=F600 \
  deploy/app.env deploy/worker.env deploy/migrate.env config/providers.json \
  ops/systemd/robinhood-agent-*.service ops/systemd/valkey-*.service ops/systemd/caddy-robinhood-agent.conf \
  ops/valkey/queue.conf ops/valkey/cache.conf .deploy/valkey/queue.acl .deploy/valkey/cache.acl \
  ops/caddy/Caddyfile .deploy/caddy.env ops/postgresql/bootstrap.sql ops/postgresql/runtime-grants.sql \
  deploy/apply.sh "$SSH_CONTROL_DIR/role-passwords.sql" "$DEPLOY_TARGET:$REMOTE_STAGE/"

# The remote process now owns cleanup, including when the client disconnects
# during a still-running apply. Never remove that stage from a second session.
APPLY_SUBMITTED=1
remote "sudo bash $REMOTE_STAGE/apply.sh $REMOTE_STAGE $REMOTE_PG_MAJOR" || {
  status=$?
  echo "Remote apply did not report success. Check the host before restarting services or removing $REMOTE_STAGE." >&2
  exit "$status"
}
