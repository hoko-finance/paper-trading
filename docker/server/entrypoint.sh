#!/bin/sh
# Entrypoint of the server image (docker/Dockerfile, target `server`).
#
#   api       the REST / WebSocket api
#   engine    the long-running engine (run exactly ONE: it has no leader
#             election, apps/engine/src/lib/instance-guard.ts)
#   migrate   apply schema migrations under an advisory lock, stamp the
#             database 'paper', exit (any number may run at once)
#   engine-health   liveness probe of the engine in this container: exit 0
#             healthy, 1 not (blocked event loop, or no task completing)
#   anything else is run as given (e.g. `bun …`, `sh`)
#
# With no argument the role comes from HOKO_ROLE (default api): for platforms
# where setting an environment variable is easier than the container's
# arguments (Railway, Render, App Runner).
#
# Settings come from the environment. The plain names the processes read
# (DATABASE_URL, REDIS_URL, CREDENTIALS_MASTER_KEY, AUTH_MODE, PRIVY_*, …)
# win; otherwise the HOKO_-prefixed names of .env.example fill them in, so
# the same .env works with docker run, compose and a cloud console.
#
#   HOKO_MIGRATE_ON_START=1   api / engine migrate before starting (platforms
#                             with no separate migrate step; the lock makes
#                             two of them at once safe)
set -eu

default() {
  # default NAME VALUE: set NAME to VALUE when NAME is unset or empty
  eval "cur=\${$1:-}"
  if [ -z "$cur" ] && [ -n "$2" ]; then
    export "$1=$2"
  fi
}

default CREDENTIALS_MASTER_KEY "${HOKO_MASTER_KEY:-}"
default AUTH_MODE "${HOKO_AUTH_MODE:-local}"
default PRIVY_APP_ID "${HOKO_PRIVY_APP_ID:-}"
default PRIVY_APP_SECRET "${HOKO_PRIVY_APP_SECRET:-}"
default PRIVY_VERIFICATION_KEY "${HOKO_PRIVY_VERIFICATION_KEY:-}"
default TRUST_PROXY "${HOKO_TRUST_PROXY:-}"
default CORS_ORIGINS "${HOKO_PUBLIC_ORIGIN:-}"
# The one public address the remote MCP endpoint and its OAuth sign-in
# announce (resource, issuer). HOKO_PUBLIC_ORIGIN may list several origins
# for CORS (e.g. a domain and a tailnet name); the api refuses a list here,
# so take the first. Empty → the local address the compose file passes
# (HOKO_LOCAL_ORIGIN = http://localhost:<HOKO_PORT>)
first_origin=$(printf '%s' "${HOKO_PUBLIC_ORIGIN:-}" | cut -d, -f1 | tr -d '[:space:]')
default PUBLIC_WEB_ORIGIN "${first_origin:-${HOKO_LOCAL_ORIGIN:-}}"
default NODE_ENV production
default TELEMETRY_DISABLED 1
# Where the engine writes its liveness record and engine-health reads it
default ENGINE_HEALTH_FILE /tmp/hoko-engine-health.json

prepare_schema() {
  if [ "${HOKO_MIGRATE_ON_START:-}" = 1 ]; then
    bun apps/api/scripts/paper/migrate.ts
  else
    # Exit 3 = migrations pending: say so and stop rather than run new code
    # on an old schema
    bun apps/api/scripts/paper/migrate.ts --check
  fi
}

if [ "$#" -eq 0 ]; then
  set -- "${HOKO_ROLE:-api}"
fi

case "${1:-}" in
  migrate)
    cd /app
    exec bun apps/api/scripts/paper/migrate.ts
    ;;
  api)
    cd /app
    prepare_schema
    # local mode only listens on loopback (the api refuses anything else);
    # privy is the mode meant to be reached over a network
    if [ "$AUTH_MODE" = privy ]; then default HOST 0.0.0.0; fi
    cd /app/apps/api
    exec bun run src/index.ts
    ;;
  engine)
    cd /app
    prepare_schema
    cd /app/apps/engine
    exec bun run src/index.ts
    ;;
  engine-health)
    exec bun /app/apps/engine/scripts/health-check.ts
    ;;
  *)
    # In the working directory the caller chose (compose's working_dir)
    exec "$@"
    ;;
esac
