#!/bin/sh
# Entrypoint of the gateway image (docker/Dockerfile, target `gateway`):
# nginx serving the frontend baked into the image and proxying /api to the
# api. Everything deployment-specific comes from the environment, so one
# image runs in any login mode, behind any port, on any platform.
#
#   (no argument)   check the settings, prepare the config, run nginx
#   publish-web     copy the baked frontend into the /srv/web volume as a new
#                   release and exit (update.sh: publish while the running
#                   gateway keeps serving)
#
# Environment:
#   HOKO_AUTH_MODE      local (default) | privy
#   HOKO_PRIVY_APP_ID   required with privy, must be empty with local
#   HOKO_API_UPSTREAM   host:port of the api; default: 127.0.0.1:3001 with
#                       127.0.0.1:3002 as backup (the two update.sh slots on
#                       this container's network)
#   HOKO_WEB_RELEASES   1 = serve from the /srv/web volume, publishing the
#                       baked frontend into it first (keeps older releases
#                       for clients holding an older index.html); unset =
#                       serve the baked frontend directly
set -eu

baked=/opt/hoko/web
web=/srv/web
state=/etc/nginx/hoko-state

fail() {
  echo "gateway: $*" >&2
  exit 1
}

publish_web() {
  id=$(date -u +%Y%m%d%H%M%S)
  mkdir -p "$web/releases"
  rm -rf "$web/releases/$id.tmp"
  cp -a "$baked" "$web/releases/$id.tmp"
  mv "$web/releases/$id.tmp" "$web/releases/$id"
  # One rename: the gateway never serves a half-copied build
  ln -sfn "releases/$id" "$web/current.next"
  mv -Tf "$web/current.next" "$web/current"
  ls -1d "$web"/releases/* | sort | head -n -3 | xargs -r rm -rf
  echo "gateway: web release $id published"
}

if [ "${1:-}" = publish-web ]; then
  publish_web
  exit 0
fi
if [ "$#" -gt 0 ]; then
  exec "$@"
fi

mode=${HOKO_AUTH_MODE:-local}
app_id=${HOKO_PRIVY_APP_ID:-}
case "$mode" in
  local)
    # Same pairing the api enforces: a frontend asking for a login in front
    # of an api that verifies nobody, or the other way round, is refused
    [ -z "$app_id" ] ||
      fail 'HOKO_AUTH_MODE=local must not have HOKO_PRIVY_APP_ID set (use privy, or clear the key)'
    ;;
  privy)
    [ -n "$app_id" ] || fail 'HOKO_AUTH_MODE=privy needs HOKO_PRIVY_APP_ID'
    ;;
  *) fail "HOKO_AUTH_MODE must be local or privy, got '$mode'" ;;
esac
# Written into a script served to every visitor: allow only the characters a
# Privy App ID has, instead of escaping
case "$app_id" in
  *[!A-Za-z0-9_-]*) fail 'HOKO_PRIVY_APP_ID has unexpected characters' ;;
esac
# Optional: the Markets page's logos come from Brandfetch with it, from our
# own icons without (apps/web/src/lib/symbol-logo.ts). Public by design: it
# is part of every logo URL. Same character rule, same reason
brandfetch_id=${HOKO_BRANDFETCH_CLIENT_ID:-}
case "$brandfetch_id" in
  *[!A-Za-z0-9_-]*) fail 'HOKO_BRANDFETCH_CLIENT_ID has unexpected characters' ;;
esac

mkdir -p "$state"
ln -sf "/etc/nginx/conf.d/forwarding/$mode.conf" "$state/forwarding.conf"
# Kept when present: update.sh rewrites it to switch slots, and that choice
# must survive a gateway restart
if [ ! -s "$state/upstream.conf" ]; then
  if [ -n "${HOKO_API_UPSTREAM:-}" ]; then
    # A host name (a compose service, a k8s Service) is looked up at run
    # time with `resolve`: a plain `server api:3001` makes nginx refuse to
    # start while that name does not resolve yet (api not up, DNS not
    # ready), and would pin the address it saw at start forever after
    ns=$(awk '/^nameserver/ { print $2; exit }' /etc/resolv.conf)
    [ -n "$ns" ] || fail 'no nameserver in /etc/resolv.conf for HOKO_API_UPSTREAM'
    case "$ns" in *:*) ns="[$ns]" ;; esac
    printf 'resolver %s valid=10s;\nserver %s resolve;\n' \
      "$ns" "$HOKO_API_UPSTREAM" > "$state/upstream.conf"
  else
    printf 'server 127.0.0.1:3001;\nserver 127.0.0.1:3002 backup;\n' \
      > "$state/upstream.conf"
  fi
fi
# apps/web/src/lib/runtime-config.ts; served with no-store (default.conf)
printf 'window.__HOKO_CONFIG__ = { privyAppId: "%s", brandfetchClientId: "%s" };\n' \
  "$app_id" "$brandfetch_id" > "$state/config.js"

if [ "${HOKO_WEB_RELEASES:-}" = 1 ]; then
  publish_web
else
  mkdir -p "$web"
  ln -sfn "$baked" "$web/current"
fi

exec nginx -g 'daemon off;'
