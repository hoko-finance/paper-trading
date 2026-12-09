#!/usr/bin/env bash
# Deploys Hoko Paper Trading to Google Cloud Run (deploy/gcp-cloud-run/README.md):
#
#   service     hoko-paper          gateway (public, HTTPS) + api sidecar, 1 instance
#   worker pool hoko-paper-engine   the engine, exactly 1 instance
#
# Run it again to update (e.g. with a new HOKO_VERSION). Settings come from
# the environment; secrets from Secret Manager (README, step 3).
set -euo pipefail

: "${PROJECT:?set PROJECT (Google Cloud project id)}"
: "${REGION:?set REGION, e.g. asia-northeast1}"
: "${NETWORK:?set NETWORK (VPC reaching Cloud SQL and Memorystore)}"
: "${SUBNET:?set SUBNET (in REGION, for Direct VPC egress)}"
: "${PRIVY_APP_ID:?set PRIVY_APP_ID}"
: "${PUBLIC_ORIGIN:?set PUBLIC_ORIGIN, the https:// origin users open}"
HOKO_VERSION=${HOKO_VERSION:-latest}
# Artifact Registry remote repository in front of ghcr.io (created below)
AR_REPO=${AR_REPO:-ghcr}
SERVICE=${SERVICE:-hoko-paper}
ENGINE=${ENGINE:-hoko-paper-engine}

gc() { gcloud --project "$PROJECT" "$@"; }

if ! gc artifacts repositories describe "$AR_REPO" --location "$REGION" >/dev/null 2>&1; then
  echo "==> creating Artifact Registry remote repository $AR_REPO -> https://ghcr.io"
  gc artifacts repositories create "$AR_REPO" --location "$REGION" \
    --repository-format docker --mode remote-repository \
    --remote-docker-repo https://ghcr.io
fi
registry="$REGION-docker.pkg.dev/$PROJECT/$AR_REPO/hoko-finance"
server_image="$registry/paper-trading-server:$HOKO_VERSION"
gateway_image="$registry/paper-trading-gateway:$HOKO_VERSION"

# Shared by the api and the engine. Login is always privy: on Cloud Run the
# app is on the internet, and local mode refuses anything but localhost.
# HOKO_MIGRATE_ON_START: both migrate before starting, under a Postgres
# advisory lock, so there is no separate migration step to order.
server_env="HOKO_AUTH_MODE=privy,HOKO_PRIVY_APP_ID=$PRIVY_APP_ID,HOKO_TRUST_PROXY=1"
server_env="$server_env,HOKO_PUBLIC_ORIGIN=$PUBLIC_ORIGIN,HOKO_MIGRATE_ON_START=1"
server_secrets="DATABASE_URL=hoko-database-url:latest,REDIS_URL=hoko-redis-url:latest"
server_secrets="$server_secrets,HOKO_MASTER_KEY=hoko-master-key:latest"
server_secrets="$server_secrets,HOKO_PRIVY_APP_SECRET=hoko-privy-app-secret:latest"
server_secrets="$server_secrets,HOKO_PRIVY_VERIFICATION_KEY=hoko-privy-verification-key:latest"

echo "==> service $SERVICE (gateway + api, $HOKO_VERSION)"
# --scaling 1: exactly one instance (the api keeps per-process state that
#   assumes a single instance); --no-cpu-throttling: the api keeps
#   WebSockets and timers between requests; --timeout 3600: WebSocket
#   lifetime; private-ranges-only: Cloud SQL / Memorystore through the VPC,
#   the exchanges' public market data straight out.
# The api is a sidecar on the instance's localhost (HOST=127.0.0.1), as in
# the Compose setup; the gateway is the ingress container on port 80.
gc run deploy "$SERVICE" --region "$REGION" \
  --scaling 1 --no-cpu-throttling --timeout 3600 \
  --execution-environment gen2 \
  --network "$NETWORK" --subnet "$SUBNET" --vpc-egress private-ranges-only \
  --allow-unauthenticated \
  --container gateway --image "$gateway_image" --port 80 \
  --set-env-vars "HOKO_AUTH_MODE=privy,HOKO_PRIVY_APP_ID=$PRIVY_APP_ID" \
  --container api --image "$server_image" --args api \
  --cpu 1 --memory 1Gi \
  --set-env-vars "$server_env,HOST=127.0.0.1,PORT=3001" \
  --set-secrets "$server_secrets"

echo "==> worker pool $ENGINE (engine, $HOKO_VERSION)"
# --instances 1: the engine has no leader election; two would both act on
# the same orders. Never raise it.
gc run worker-pools deploy "$ENGINE" --region "$REGION" \
  --image "$server_image" --args engine \
  --instances 1 --cpu 1 --memory 1Gi \
  --network "$NETWORK" --subnet "$SUBNET" --vpc-egress private-ranges-only \
  --set-env-vars "$server_env" \
  --set-secrets "$server_secrets"

url=$(gc run services describe "$SERVICE" --region "$REGION" --format 'value(status.url)')
echo "==> done: $url (map your domain, then open $PUBLIC_ORIGIN)"
