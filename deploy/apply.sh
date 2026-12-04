#!/usr/bin/env bash
# Runs from a private uploaded candidate, with no dependency on the local SSH
# process once started. All mutations of shared rollout state are serialized.
set -euo pipefail
umask 077

root=/srv/robinhood-agent
stage=$1
pg_major=$2
if [[ ! "$stage" =~ ^/srv/robinhood-agent/\.incoming\.[[:alnum:]]{8}$ || -L "$stage" || ! -d "$stage" ]]; then
  echo "Invalid deployment stage: $stage" >&2
  exit 66
fi
if [[ "$pg_major" != 18 && "$pg_major" != 19 ]]; then
  echo "Invalid PostgreSQL cluster major: $pg_major" >&2
  exit 69
fi

web_unit=robinhood-agent-web.service
a2a_unit=robinhood-agent-a2a.service
all_worker=robinhood-agent-worker.service
split_workers=(robinhood-agent-worker-{critical,market,research,analysis}.service)
app_units=("$web_unit" "$a2a_unit" "$all_worker" "${split_workers[@]}")
valkey_units=(valkey-queue.service valkey-cache.service)
previously_running=()
phase=staging

cleanup() {
  local status=$?
  if (( status != 0 )); then
    case "$phase" in
      stopping)
        if (( ${#previously_running[@]} )); then
          echo 'Stop failed before password or schema changes; restarting the previously running units.' >&2
          if ! systemctl start "${previously_running[@]}"; then
            echo 'Could not recover the previous services; inspect their systemd status.' >&2
          fi
        fi
        ;;
      migrating|activating)
        echo 'Deployment failed after database changes may have begun. Do not start the old release without checking database compatibility and credentials.' >&2
        ;;
      activated)
        echo 'Activation completed but rollout did not pass verification. Inspect the new services and the prior application at .previous (if this was not the first deploy).' >&2
        ;;
    esac
  fi
  if [[ "$phase" == activating && -e "$stage/retired" ]]; then
    echo "Retaining $stage because release rotation was interrupted." >&2
  else
    rm -rf -- "$stage"
  fi
  return "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

exec 9>/run/lock/robinhood-agent-deploy.lock
if ! flock -n 9; then
  echo 'Another deployment is applying on this host.' >&2
  exit 75
fi

previous=$root/.previous
current=$root/app
candidate=$stage/app
for directory in "$current" "$previous"; do
  if [[ -L "$directory" || ( -e "$directory" && ! -d "$directory" ) ]]; then
    echo "Invalid deployment directory: $directory" >&2
    exit 66
  fi
done
if [[ ! -e "$current" && -e "$previous" ]]; then
  echo "Found $previous without $current; resolve the interrupted release rotation before deploying." >&2
  exit 66
fi

test -f "$candidate/web/apps/web/server.js"
test -f "$candidate/worker/apps/worker/dist/index.js"
test -f "$candidate/a2a-gateway/apps/a2a-gateway/dist/index.js"
test -f "$candidate/worker/packages/db/dist/migrate.js"
chown root:robinhood-agent "$stage"
chmod 0750 "$stage"
chown root:robinhood-agent "$stage/app.env"
chmod 0640 "$stage/app.env"

install -d -o robinhood-agent -g robinhood-agent -m 0750 /var/lib/robinhood-agent /var/lib/robinhood-agent/tmp /var/lib/robinhood-agent/next-cache
install -d -o root -g robinhood-agent -m 0750 /etc/robinhood-agent
install -d -o root -g root -m 0755 /etc/systemd/system/caddy.service.d
install -d -o root -g valkey -m 0750 /etc/valkey
install -d -o valkey -g valkey -m 0750 /var/lib/valkey-queue /var/lib/valkey-cache
install -d -o caddy -g caddy -m 0750 /var/log/caddy
caddy_access_log=/var/log/caddy/robinhood-agent-access.json
if [[ -L "$caddy_access_log" || ( -e "$caddy_access_log" && ! -f "$caddy_access_log" ) ]]; then
  echo "Refusing non-regular Caddy access log: $caddy_access_log" >&2
  exit 66
fi
if [[ -e "$caddy_access_log" ]]; then
  chown caddy:caddy "$caddy_access_log"
  chmod 0640 "$caddy_access_log"
else
  install -o caddy -g caddy -m 0640 /dev/null "$caddy_access_log"
fi

rm -rf -- "$candidate/web/apps/web/.next/cache"
ln -s /var/lib/robinhood-agent/next-cache "$candidate/web/apps/web/.next/cache"
chown -h robinhood-agent:robinhood-agent "$candidate/web/apps/web/.next/cache"

pg_sql() {
  sudo -u postgres psql --cluster "$pg_major/main" -X -v ON_ERROR_STOP=1 "$@"
}

printf '==> validating staged infrastructure configuration and bootstrapping PostgreSQL\n'
unit_files=("${app_units[@]/#/$stage/}" "${valkey_units[@]/#/$stage/}")
systemd-analyze verify "${unit_files[@]}"
# Treat the generated EnvironmentFile as data, not root shell code. Feed the
# validated Caddyfile through stdin without making staged configs world-readable.
origin_hosts="$(/usr/local/bin/node --input-type=module - "$stage/caddy.env" "$stage/Caddyfile" <<'CADDY_VALIDATE'
import { spawnSync } from 'node:child_process';
import { openSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
const [envFile, configFile] = process.argv.slice(2);
const env = parseEnv(readFileSync(envFile, 'utf8'));
const hosts = [env.SITE_DOMAIN, env.APP_DOMAIN, env.A2A_PUBLIC_DOMAIN, env.A2A_GRPC_DOMAIN];
if (hosts.some((host) => !host)) throw new Error('Missing Caddy origin hostname');
const result = spawnSync('runuser', ['-u', 'caddy', '--', '/usr/bin/caddy', 'validate', '--config', '-', '--adapter', 'caddyfile'], {
  env: { ...process.env, ...env },
  stdio: [openSync(configFile, 'r'), 2, 2],
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(hosts.join(' '));
CADDY_VALIDATE
)"
read -r site_domain app_domain a2a_public_domain a2a_grpc_domain <<< "$origin_hosts"

current_preload="$(pg_sql -Atqc 'SHOW shared_preload_libraries')"
if ! printf '%s\n' "$current_preload" | tr ',' '\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | grep -Fxq pg_stat_statements; then
  if [[ -n "$current_preload" ]]; then
    echo "PostgreSQL shared_preload_libraries already contains other libraries: $current_preload" >&2
    echo "Add pg_stat_statements without removing the existing entries, restart PostgreSQL $pg_major/main, then deploy again." >&2
    exit 69
  fi
  pg_sql -c "ALTER SYSTEM SET shared_preload_libraries = 'pg_stat_statements';"
  pg_sql -c "ALTER SYSTEM SET compute_query_id = 'on';"
  pg_ctlcluster "$pg_major" main restart
elif [[ "$(pg_sql -Atqc 'SHOW compute_query_id')" != on ]]; then
  pg_sql -c "ALTER SYSTEM SET compute_query_id = 'on';"
  pg_sql -c 'SELECT pg_reload_conf();' >/dev/null
fi
pg_isready -q -h 127.0.0.1 -p 5432
pg_sql -Atqc 'SHOW shared_preload_libraries' | tr ',' '\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | grep -Fxq pg_stat_statements
[[ "$(pg_sql -Atqc 'SHOW compute_query_id')" == on ]]
pg_sql -f - < "$stage/bootstrap.sql"

# Preserve an operator's selected role topology, but stop every loaded app unit,
# including units in RestartSec (ActiveState=activating), before migration.
loaded_units="$(systemctl list-units --all --no-legend --plain "${app_units[@]}")"
enabled_units="$(systemctl list-unit-files --no-legend "${split_workers[@]}")"
stop_units=()
while read -r unit load active _; do
  [[ "$load" == loaded ]] || continue
  stop_units+=("$unit")
  case "$active" in
    active|activating|reloading) previously_running+=("$unit") ;;
  esac
done <<< "$loaded_units"
workers=()
for unit in "${split_workers[@]}"; do
  if [[ " ${previously_running[*]} " == *" $unit "* ]] ||
     awk -v unit="$unit" '$1 == unit && ($2 == "enabled" || $2 == "enabled-runtime") { found=1 } END { exit !found }' <<< "$enabled_units"; then
    workers+=("$unit")
  fi
done
if (( ${#workers[@]} == 0 )); then
  workers=("$all_worker")
fi
start_units=("$web_unit" "$a2a_unit" "${workers[@]}")

printf '==> stopping application services for migration and activation\n'
stop_to_ready_started=$SECONDS
phase=stopping
if (( ${#stop_units[@]} )); then
  systemctl stop "${stop_units[@]}"
fi

# After this point even a failed attempt may have committed new credentials or
# schema. Never automatically restart the previous release.
phase=migrating
printf '==> synchronizing PostgreSQL role passwords\n'
pg_sql -d postgres --single-transaction -f - < "$stage/role-passwords.sql"

printf '==> applying migrations against staged runtime\n'
/usr/local/bin/node --env-file="$stage/migrate.env" \
  -e 'const value = process.env.DATABASE_URL; if (!value) process.exit(64); process.stdout.write(`${value}\n`);' \
  | sudo -u robinhood-agent /bin/bash -c '
      set -euo pipefail
      IFS= read -r DATABASE_URL
      test -n "$DATABASE_URL"
      export HOME=/srv/robinhood-agent ROBINHOOD_AGENT_PROCESS=migration DATABASE_URL
      exec /usr/local/bin/node --env-file="$1/app.env" "$1/app/worker/packages/db/dist/migrate.js"
    ' bash "$stage"
pg_sql -f - < "$stage/runtime-grants.sql"

phase=activating
printf '==> activating staged application\n'
# renameSync cannot silently fall back to a recursive copy across filesystems.
# Retire the older rollback tree only once the new tree is installed; if a
# rename fails, restore the initial names before reporting the failure.
/usr/local/bin/node --input-type=module - "$candidate" "$current" "$previous" "$stage/retired" <<'ACTIVATE_RELEASE'
import { existsSync, renameSync } from 'node:fs';
const [candidate, current, previous, retired] = process.argv.slice(2);
let retiredOlder = false;
let movedCurrent = false;
try {
  if (existsSync(previous)) {
    renameSync(previous, retired);
    retiredOlder = true;
  }
  if (existsSync(current)) {
    renameSync(current, previous);
    movedCurrent = true;
  }
  renameSync(candidate, current);
} catch (error) {
  try {
    if (movedCurrent) renameSync(previous, current);
    if (retiredOlder) renameSync(retired, previous);
  } catch (restoreError) {
    throw new AggregateError([error, restoreError], 'Release activation and filesystem restoration both failed');
  }
  throw error;
}
ACTIVATE_RELEASE
phase=activated

printf '==> installing configuration and starting services\n'
# Checksummed local rsync preserves the existing files when they are already
# identical. Compare restart decisions to what was *applied*, not just copied:
# a retry must recover if the previous attempt failed between copy and reload.
# Invalidate the receipt before replacing configuration, so a retry that
# reverts to the old contents cannot mistake a partial application for success.
state_dir=$root/.applied-infra
install -d -o root -g root -m 0700 "$state_dir"
record_desired() {
  local service=$1
  shift
  sha256sum -- "$@" | cut -d ' ' -f 1 > "$stage/$service.applied"
  if ! cmp -s "$stage/$service.applied" "$state_dir/$service.applied"; then
    rm -f -- "$state_dir/$service.applied"
  fi
}
record_desired systemd "${unit_files[@]}" "$stage/caddy-robinhood-agent.conf"
record_desired valkey "${valkey_units[@]/#/$stage/}" "$stage/"{queue.conf,cache.conf,queue.acl,cache.acl}
record_desired caddy "$stage/"{caddy-robinhood-agent.conf,Caddyfile,caddy.env}

install_config() {
  local owner=$1 mode=$2 destination=$3
  shift 3
  rsync -a --no-times --checksum --chown="$owner" --chmod="F$mode" -- "$@" "$destination"
}
install_config root:robinhood-agent 640 /etc/robinhood-agent/ "$stage/"{app.env,worker.env,providers.json}
install_config root:root 600 /etc/robinhood-agent/migrate.env "$stage/migrate.env"
install_config root:root 644 /etc/systemd/system/ "${unit_files[@]}"
install_config root:root 644 /etc/systemd/system/caddy.service.d/robinhood-agent.conf "$stage/caddy-robinhood-agent.conf"
install_config root:valkey 640 /etc/valkey/ "$stage/"{queue.conf,cache.conf,queue.acl,cache.acl}
install_config root:root 644 /etc/caddy/Caddyfile "$stage/Caddyfile"
install_config root:root 640 /etc/robinhood-agent/caddy.env "$stage/caddy.env"

if [[ ! -f "$state_dir/systemd.applied" ]]; then
  systemctl daemon-reload
  mv -T -- "$stage/systemd.applied" "$state_dir/systemd.applied"
fi

# The distro single-instance service conflicts with the queue on port 6379.
if systemctl cat valkey-server.service >/dev/null 2>&1; then
  systemctl disable --no-reload --now valkey-server.service >/dev/null
fi
systemctl enable --no-reload "${valkey_units[@]}" >/dev/null
if [[ -f "$state_dir/valkey.applied" ]]; then
  systemctl start "${valkey_units[@]}"
else
  systemctl restart "${valkey_units[@]}"
  mv -T -- "$stage/valkey.applied" "$state_dir/valkey.applied"
fi

if [[ "${workers[0]}" != "$all_worker" ]]; then
  systemctl disable --no-reload "$all_worker" >/dev/null
fi
systemctl enable --no-reload caddy.service "${start_units[@]}" >/dev/null
for unit in caddy.service "${start_units[@]}"; do
  if systemctl is-failed --quiet "$unit"; then
    systemctl reset-failed "$unit"
  fi
done
systemctl start "${start_units[@]}"

probe_status() {
  local expected=$1 actual
  shift
  if ! actual="$(curl --noproxy '*' --silent --show-error --connect-timeout 2 --max-time 5 \
    --output /dev/null --write-out '%{http_code}' "$@")"; then
    return 1
  fi
  if [[ "$actual" != "$expected" ]]; then
    echo "Expected HTTP $expected, got $actual (${*: -1})." >&2
    return 1
  fi
}

wait_for_http() {
  local deadline=$((SECONDS + 65))
  until probe_status "$@"; do
    if (( SECONDS >= deadline )); then return 1; fi
    sleep 2
  done
}

report_unit() {
  local unit=$1
  systemctl --no-pager --full status "$unit" >&2 || true
  journalctl --no-pager -n 80 -u "$unit" >&2 || true
}

if ! wait_for_http 200 http://127.0.0.1:3001/health/ready; then
  echo 'A2A gateway readiness check failed.' >&2
  report_unit "$a2a_unit"
  exit 1
fi
probe_status 401 -X POST -H 'content-type: application/json' -H 'a2a-version: 1.0' \
  -d '{"jsonrpc":"2.0","id":1,"method":"GetTask","params":{"id":"00000000-0000-0000-0000-000000000000"}}' \
  http://127.0.0.1:3001/a2a/v1/jsonrpc
if ! wait_for_http 200 http://127.0.0.1:3000/api/health/ready; then
  echo 'Web readiness check failed.' >&2
  report_unit "$web_unit"
  exit 1
fi

if ! systemctl is-active --quiet caddy.service; then
  systemctl start caddy.service
elif [[ ! -f "$state_dir/caddy.applied" ]]; then
  systemctl reload caddy.service
fi

# Check every configured public name directly against the origin, bypassing
# proxy settings and DNS. Checking the gateway's Agent Card on its gRPC host
# also exercises Caddy's A2A HTTP routing (not the gRPC request path).
edge_gateway_hosts=("$a2a_public_domain")
if [[ "$a2a_grpc_domain" != "$a2a_public_domain" ]]; then
  edge_gateway_hosts+=("$a2a_grpc_domain")
fi
for domain in "$site_domain" "$app_domain"; do
  if ! wait_for_http 200 --resolve "$domain:443:127.0.0.1" "https://$domain/api/health/ready"; then
    echo "Origin HTTPS readiness check failed for $domain." >&2
    report_unit caddy.service
    exit 1
  fi
done
for domain in "${edge_gateway_hosts[@]}"; do
  if ! wait_for_http 200 --resolve "$domain:443:127.0.0.1" "https://$domain/.well-known/agent-card.json"; then
    echo "Origin A2A Agent Card check failed for $domain." >&2
    report_unit caddy.service
    exit 1
  fi
done
mv -T -- "$stage/caddy.applied" "$state_dir/caddy.applied"

# Check systemd after the potentially slow TLS wait, not before it.
for unit in caddy.service "${valkey_units[@]}" "${start_units[@]}"; do
  if ! systemctl is-active --quiet "$unit"; then
    echo "Required service is not active: $unit" >&2
    report_unit "$unit"
    exit 1
  fi
done

printf '==> stop-to-verified-ready window: %ss\nDeployment complete.\n' "$((SECONDS - stop_to_ready_started))"
