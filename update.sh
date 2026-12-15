#!/usr/bin/env bash
# Pulls the latest code, rebuilds and (re)starts Hoko Paper Trading.
#
#   ./update.sh              git pull + rebuild + rolling restart
#   ./update.sh --no-pull    rebuild what is checked out
#
# First run: creates .env (with generated secrets) and starts everything.
# Later runs keep the app serving while they work: the server and gateway
# images are built while the old containers run, then the new frontend is
# published into the web volume as a new release, and api / engine are
# started in the other slot (blue <-> green) before the old slot is stopped.
# Open WebSocket connections reconnect once.
set -euo pipefail
cd "$(dirname "$0")"

pull=1
for arg in "$@"; do
  case "$arg" in
    --no-pull) pull=0 ;;
    -h | --help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

dc() { docker compose "$@"; }
log() { printf '\n==> %s\n' "$*"; }

secret() { head -c 32 /dev/urandom | base64 | tr -d '\n'; }

if [ ! -f .env ]; then
  log 'creating .env from .env.example'
  cp .env.example .env
  chmod 600 .env
fi
# Generated secrets: filled in once when empty (a .env copied and edited by
# hand gets them too), never replaced
if grep -qE '^(POSTGRES_PASSWORD|HOKO_MASTER_KEY)=$' .env; then
  log 'generating secrets in .env'
  pg=$(secret | tr -d '/+=' | cut -c1-32)
  key=$(secret)
  tmp=$(mktemp)
  awk -v pg="$pg" -v key="$key" '
    /^POSTGRES_PASSWORD=$/ { print "POSTGRES_PASSWORD=" pg; next }
    /^HOKO_MASTER_KEY=$/ { print "HOKO_MASTER_KEY=" key; next }
    { print }
  ' .env > "$tmp"
  cat "$tmp" > .env
  rm -f "$tmp"
fi

if [ "$pull" = 1 ]; then
  if git rev-parse --abbrev-ref '@{u}' >/dev/null 2>&1; then
    log 'git pull'
    git pull --ff-only
  else
    log 'no upstream branch to pull from; building what is checked out'
  fi
fi

log 'building images (the running version keeps serving)'
# migrate builds the server image api / engine run too
dc build migrate gateway

running() { [ -n "$(dc --profile green ps -q --status running "$1" 2>/dev/null)" ]; }

# Waits until the api in a slot answers through the gateway's network
wait_api() {
  for _ in $(seq 1 90); do
    if dc exec -T gateway wget -qO- "http://127.0.0.1:$1/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

port_of() { grep -E '^HOKO_PORT=' .env | cut -d= -f2 || true; }

gateway_id() { dc ps -q gateway 2>/dev/null || true; }

# What the running gateway serves with: its nginx configuration and its
# entrypoint. A new gateway image with the same two only brings a new
# frontend, which publish-web delivers without touching the container.
gateway_fingerprint_running() {
  dc exec -T gateway sh -c \
    'cat /usr/local/bin/hoko-gateway; find /etc/nginx/conf.d -type f | sort | xargs cat' \
    2>/dev/null | cksum
}
gateway_fingerprint_built() {
  docker run --rm --entrypoint sh hoko-paper-gateway:latest -c \
    'cat /usr/local/bin/hoko-gateway; find /etc/nginx/conf.d -type f | sort | xargs cat' |
    cksum
}

# Compose's own record of the gateway's definition (environment, ports,
# volumes) against the definition now; differs after HOKO_AUTH_MODE,
# HOKO_PRIVY_APP_ID, HOKO_BRANDFETCH_CLIENT_ID, HOKO_BIND, HOKO_PORT or the
# compose file changed
gateway_definition_changed() {
  running=$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.config-hash" }}' \
    "$(gateway_id)" 2>/dev/null || true)
  [ "$running" != "$(dc config --hash gateway | awk '{ print $2 }')" ]
}

# nginx writes its pid file only once it has started, and `nginx -s reload`
# fails before that ("open() /run/nginx.pid failed"). A gateway that was just
# recreated is in that state for a moment; reloading it straight away is what
# aborted an update halfway, with the old slot already cut off.
reload_gateway() {
  for _ in $(seq 1 30); do
    if dc exec -T gateway test -s /run/nginx.pid 2>/dev/null; then
      dc exec -T gateway nginx -s reload
      return 0
    fi
    sleep 1
  done
  echo 'the gateway did not start; see: docker compose logs gateway' >&2
  return 1
}

if ! running gateway; then
  log 'starting the stack'
  dc up -d
  if ! wait_api 3001; then
    echo 'the api did not come up; see: docker compose logs api-blue' >&2
    exit 1
  fi
  log "ready: http://localhost:$(port_of)"
  exit 0
fi

log 'database migrations'
dc run --rm migrate

# Installs from before the gateway image (2026-12) had a one-shot `web`
# service; its exited container would linger as an orphan forever
project=$(dc config | awk '/^name:/ { print $2; exit }')
docker ps -aq --filter "label=com.docker.compose.project=$project" \
  --filter 'label=com.docker.compose.service=web' | xargs -r docker rm -f >/dev/null

log 'publishing the new frontend'
# Runs the new gateway image against the web volume only (no ports, not the
# running container): the running gateway serves the new release at once
dc run --rm --no-deps gateway publish-web
# The gateway container is replaced only when what it runs with changed: its
# definition in compose, or the nginx configuration / entrypoint in its
# image. The api slots live in the gateway's network namespace, so a
# replaced gateway cuts the running slot off: nothing answers until the new
# slot below is up. Every other update keeps the gateway and only reloads it.
gateway_recreated=0
if gateway_definition_changed ||
  [ "$(gateway_fingerprint_running)" != "$(gateway_fingerprint_built)" ]; then
  log 'the gateway itself changed: recreating it; the app is unreachable until the new api slot is up'
  dc up -d --no-deps --force-recreate gateway
  gateway_recreated=1
fi
reload_gateway

if running api-green; then
  active=green; next=blue; port=3001; old_port=3002
else
  active=blue; next=green; port=3002; old_port=3001
fi
log "starting api / engine in the $next slot"
dc --profile green up -d --no-deps "api-$next" "engine-$next"

log "waiting for api-$next"
if ! wait_api "$port"; then
  echo "api-$next did not become healthy." >&2
  echo "logs: docker compose --profile green logs api-$next" >&2
  if [ "$gateway_recreated" = 1 ]; then
    # The old slot lost its network with the old gateway: leave the new one
    # running for its logs, there is nothing left to fall back to
    echo "the gateway was recreated, so the $active slot is unreachable too;" >&2
    echo "fix the cause and run ./update.sh --no-pull again." >&2
  else
    echo "the $active slot keeps serving." >&2
    dc --profile green stop "api-$next" "engine-$next" || true
  fi
  exit 1
fi

log "switching the gateway to api-$next"
dc exec -T gateway sh -c "printf 'server 127.0.0.1:$port;\\nserver 127.0.0.1:$old_port backup;\\n' > /etc/nginx/hoko-state/upstream.conf"
reload_gateway
# Requests already on the old slot finish; new ones go to the new slot
sleep 5

log "stopping the $active slot"
dc --profile green stop "api-$active" "engine-$active"
dc --profile green rm -f "api-$active" "engine-$active" >/dev/null

log "updated: api / engine now run in the $next slot"
