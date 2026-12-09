# Hoko Paper Trading on Railway

English | [中文](README.zh.md)

[Railway](https://railway.com) runs the prebuilt images as five services in
one project, in your own account. The Elastic License 2.0 allows that (you
run it for yourself or your organization); it does not allow offering it to
others as a hosted service.

| Service | Source | Notes |
| --- | --- | --- |
| `Postgres` | PostgreSQL **18** | Railway's PostgreSQL service at version 18, or the `postgres:18-alpine` image with a volume |
| `Redis` | `redis:8-alpine` | start command below: `noeviction` is required |
| `api` | `ghcr.io/hoko-finance/paper-trading-server` | private only |
| `engine` | `ghcr.io/hoko-finance/paper-trading-server` | **exactly 1 replica**, private only |
| `gateway` | `ghcr.io/hoko-finance/paper-trading-gateway` | the only public service |

<!-- After publishing the template from a working project (Project settings ->
Templates), put its button here:
[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/<template-code>)
-->

## Login: privy is required

On Railway the app is on the internet, so `HOKO_AUTH_MODE` must be `privy`:
`local` has no login, and the api refuses every request that does not come
from localhost. Create an app at [Privy](https://privy.io) first, and add the
gateway's public `https://…up.railway.app` domain (or your custom domain) to
its allowed origins. Railway serves the domain over HTTPS, which Privy's
embedded wallet needs.

## Set up by hand

1. **Postgres**: add a PostgreSQL 18 service: Railway's PostgreSQL service
   if it offers version 18, otherwise the image `postgres:18-alpine` with a
   volume at `/var/lib/postgresql` and `POSTGRES_USER` / `POSTGRES_PASSWORD` /
   `POSTGRES_DB` set (then build `DATABASE_URL` from them in step 4).
2. **Redis**: add a service from the Docker image `redis:8-alpine`, attach a
   volume at `/data`, and set its start command to

   ```
   redis-server --appendonly yes --maxmemory-policy noeviction
   ```

   (Whatever Redis you use must not evict keys: here they are locks and
   queues, not a cache.)
3. **Shared variables** (Project settings -> Shared variables), referenced by
   `api` and `engine`:

   | Variable | Value |
   | --- | --- |
   | `HOKO_MASTER_KEY` | `openssl rand -base64 32`; keep a copy, the data is unreadable without it |
   | `HOKO_AUTH_MODE` | `privy` |
   | `HOKO_PRIVY_APP_ID` | from Privy |
   | `HOKO_PRIVY_APP_SECRET` | from Privy |
   | `HOKO_PRIVY_VERIFICATION_KEY` | Privy dashboard -> Settings -> Basics, one line, newlines as `\n` |

4. **api**: new service from the image `ghcr.io/hoko-finance/paper-trading-server:latest`
   (or a pinned version), no public domain. Variables:

   ```
   HOKO_ROLE=api
   HOKO_MIGRATE_ON_START=1
   HOST=::
   PORT=3001
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   REDIS_URL=${{Redis.REDIS_URL}}        # or redis://${{Redis.RAILWAY_PRIVATE_DOMAIN}}:6379
   HOKO_TRUST_PROXY=1
   HOKO_PUBLIC_ORIGIN=https://${{gateway.RAILWAY_PUBLIC_DOMAIN}}
   ```

   plus references to the five shared variables. `HOST=::` listens on IPv6
   and IPv4: Railway's private network is IPv6-only in older environments.
5. **engine**: same image, no public domain, **replicas 1** (it has no leader
   election: two engines would both act on the same orders). Same variables
   as `api` except `HOKO_ROLE=engine`, and without `HOST` / `PORT`.
   `HOKO_MIGRATE_ON_START=1` on both is safe: migrations take a Postgres
   advisory lock.
6. **gateway**: new service from `ghcr.io/hoko-finance/paper-trading-gateway`
   with the same tag as the other two. Variables:

   ```
   HOKO_AUTH_MODE=privy
   HOKO_PRIVY_APP_ID=${{shared.HOKO_PRIVY_APP_ID}}
   HOKO_API_UPSTREAM=${{api.RAILWAY_PRIVATE_DOMAIN}}:3001
   ```

   Generate a public domain with **target port 80**.
7. Open the gateway's domain and log in.

## Update, pin a version

Use the same tag on `api`, `engine` and `gateway` (`latest`, `0.5.0`, `0.5`,
or `sha-<7 chars>`) and redeploy the three. The api and the engine migrate the
database on start.

## Notes

- The api's health check: `/api/health` on the gateway's domain.
- The engine's liveness: `hoko-server engine-health` inside its container.
  Railway's health checks are HTTP requests, which the engine does not
  serve; set its restart policy to restart on failure.
- Keep `HOKO_MASTER_KEY` and back up the Postgres volume: losing either
  loses the paper accounts.
