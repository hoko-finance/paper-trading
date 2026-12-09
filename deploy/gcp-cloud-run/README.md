# Hoko Paper Trading on Google Cloud Run

English | [中文](README.zh.md)

Runs the prebuilt images in your own Google Cloud project:

```
Internet -> Cloud Run service "hoko-paper" (1 instance, CPU always allocated)
              gateway (ingress, port 80) + api sidecar on localhost
            Cloud Run worker pool "hoko-paper-engine" (exactly 1 instance)
         -> Cloud SQL for PostgreSQL 18, Memorystore (Valkey / Redis, noeviction)
            through Direct VPC egress; secrets in Secret Manager
```

The Elastic License 2.0 lets you run it for yourself or your organization;
it does not let you offer it to others as a hosted service.

## Login: privy is required

On Cloud Run the app is on the internet, so it always runs with
`HOKO_AUTH_MODE=privy`: `local` (no login) refuses every request that does not
come from localhost. Create a [Privy](https://privy.io) app and add the
origin users will open (the `run.app` URL or your mapped domain) to its
allowed origins. Cloud Run serves HTTPS, which Privy's embedded wallet needs.

## Why these pieces

- **gateway + api in one service**: Cloud Run's containers in an instance
  share localhost, so the api listens on `127.0.0.1:3001` only and the gateway
  proxies `/api` there, as in the Docker Compose setup. `--scaling 1` keeps
  exactly one instance (the api has per-process state that assumes one),
  `--no-cpu-throttling` keeps WebSockets and timers alive between requests,
  `--timeout 3600` lets WebSockets live an hour before reconnecting.
- **The engine in a worker pool**: it serves no requests (market data
  streams, timers, the matching loop) and must run exactly once (no leader
  election). Worker pools are Cloud Run's resource for that: no ingress, a
  fixed instance count (`--instances 1`). A Cloud Run *service* would need an
  HTTP port and request-driven scaling, which the engine has neither of.
- **Migrations**: the api and the engine both run with
  `HOKO_MIGRATE_ON_START=1`; migrations take a Postgres advisory lock, so
  whichever starts first migrates and the other waits and finds nothing to do.
- **Images**: Cloud Run pulls from Artifact Registry. `deploy.sh` creates a
  remote repository (`--mode remote-repository`, upstream `https://ghcr.io`)
  that proxies and caches `ghcr.io/hoko-finance/paper-trading-*`.

### Limits to know

- Cloud Run health checks are HTTP, gRPC or TCP; there is no exec probe, so
  the engine's liveness check (`hoko-server engine-health`) cannot be wired
  in. A crashed engine is restarted; a stuck one is not. If that matters, run
  the engine on GKE Autopilot with `deploy/k8s` (its liveness probe uses the
  check), or on a small Compute Engine VM.
- Cloud Run restarts instances from time to time (updates, maintenance): the
  open pages reconnect their live connection once.

## Set up

1. **Network**: a VPC with a subnet in your region for Direct VPC egress.
2. **Cloud SQL for PostgreSQL 18** with a private IP on that VPC (private
   services access), a database `hoko` and a user `hoko`.
3. **Memorystore** (Valkey 8, or Redis) on the same VPC, with
   `maxmemory-policy` set to `noeviction` (the keys are locks and queues, not
   a cache).
4. **Secrets** in Secret Manager (names are what `deploy.sh` expects):

   | Secret | Value |
   | --- | --- |
   | `hoko-database-url` | `postgres://hoko:PASSWORD@PRIVATE_IP:5432/hoko` (add `?sslmode=require` if the instance enforces TLS) |
   | `hoko-redis-url` | `redis://PRIVATE_IP:6379`, or `rediss://` with in-transit encryption |
   | `hoko-master-key` | `openssl rand -base64 32`; keep a copy, the data is unreadable without it |
   | `hoko-privy-app-secret` | from Privy |
   | `hoko-privy-verification-key` | Privy dashboard -> Settings -> Basics (PEM) |

   Grant the Compute Engine default service account (or the one you deploy
   with) `roles/secretmanager.secretAccessor` on them.
5. **Deploy**:

   ```bash
   export PROJECT=my-project REGION=asia-northeast1
   export NETWORK=default SUBNET=default
   export PRIVY_APP_ID=... PUBLIC_ORIGIN=https://paper.example.com
   ./deploy.sh
   ```

6. Map your domain to the service (or use its `run.app` URL as
   `PUBLIC_ORIGIN`), and open it.

## Update, pin a version

```bash
HOKO_VERSION=0.5.0 ./deploy.sh     # or 0.5, sha-<7 chars>, latest
```

Both images always share the tag. The api and the engine migrate the database
on start.
