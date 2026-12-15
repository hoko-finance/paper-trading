# Hoko Paper Trading

Practice crypto **perpetual futures and options** trading with virtual funds,
against the **live order books** of OKX, Bitget and Deribit. Orders never
reach an exchange: Hoko matches them itself, walking the real book for market
orders and filling resting limits only when the real best price crosses them.

- One paper wallet per user: 10,000 USDT plus 10 BTC and 100 ETH per round;
  reset any time to start a new round. Past rounds stay for review.
- Perpetuals on OKX / Bitget price feeds: cross and isolated margin, one-way
  positions, take-profit / stop-loss (staged, trailing, breakeven), plan
  orders, funding, liquidation.
- Options on OKX / Deribit price feeds, buyer side only, coin-margined
  (BTC / ETH), settled at the exchange's published delivery price at expiry.
- Charts, trade notes, per-round analytics (equity curve, drawdown, cost
  breakdown). Installable PWA, English and Chinese.

This edition contains **no live trading code**: no exchange API keys, no
request signing, no order placement on an exchange. It only reads public
market data.

The Markets page can also chart US stocks, ETFs, forex, futures and indices.
That part is optional and uses **your own** market-data key (Alpaca or
Massive, both have a free tier): add it under Settings › Market data
sources. The key is stored encrypted in your deployment's database, is sent
only to that vendor, and the data is shown to you alone. Alpaca's key is a
brokerage account key — use a paper-account key there.

Hoko Paper Trading is **source-available**, not open source: the code is
public under the [Elastic License 2.0](LICENSE), which restricts offering it
as a service to others (see below).

English | [中文](README.zh.md)

**Ideas, questions and bug reports are all welcome** —
[open an issue](https://github.com/hoko-finance/paper-trading/issues/new/choose)
(see [Feedback and ideas](#feedback-and-ideas)).

## Run it with Docker

Requirements: Docker with Compose v2. Images are published for
`linux/amd64` and `linux/arm64` (Apple silicon, Raspberry Pi 4/5, Graviton).

### Quick start (prebuilt images)

No source code and no build: download two files, fill in two secrets, start.

```bash
mkdir hoko-paper && cd hoko-paper
curl -fsSLo docker-compose.yml https://github.com/hoko-finance/paper-trading/releases/latest/download/docker-compose.yml
curl -fsSLo .env https://github.com/hoko-finance/paper-trading/releases/latest/download/env.example
```

Fill in the database password and the encryption key in `.env` (once; keep
them, see below):

```bash
sed -i.bak \
  -e "s|^POSTGRES_PASSWORD=$|POSTGRES_PASSWORD=$(openssl rand -hex 16)|" \
  -e "s|^HOKO_MASTER_KEY=$|HOKO_MASTER_KEY=$(openssl rand -base64 32)|" \
  .env && rm .env.bak
```

```bash
docker compose up -d
```

Then open <http://localhost:8080> (`HOKO_PORT` in `.env`). The first start
runs the database migrations before the api comes up.

#### Update, pin a version, roll back

```bash
docker compose pull && docker compose up -d
```

`HOKO_VERSION` in `.env` picks the image tag: `latest` (default), a version
such as `0.5.0` or `0.5`, or `sha-<7 chars>` for one exact build. Set it and
run the same two commands to pin or roll back. An update restarts the app:
a few seconds without service.

### Kubernetes

Kustomize manifests for the same images are in
[`deploy/k8s/`](deploy/k8s/README.md): one overlay for managed PostgreSQL /
Redis, one with both in the cluster for trying it out.

### Cloud platforms

Guides for the same images, in your own account (login is always `privy`
there, see [Login and exposure](#login-and-exposure)):
[Railway](deploy/railway/README.md),
[AWS ECS / Fargate](deploy/aws-ecs/README.md) (Terraform),
[Google Cloud Run](deploy/gcp-cloud-run/README.md).

### Build from source (advanced)

For changing the code, or updating without any interruption. Requires Git
as well.

```bash
git clone https://github.com/hoko-finance/paper-trading.git hoko-paper && cd hoko-paper
./update.sh
```

The first run creates `.env` (with a generated database password and
encryption key), builds the images and starts everything. Then open
<http://localhost:8080>. An install started from the prebuilt images can
switch to this at any time: put its `.env` in the clone; the data volumes
are the same.

```bash
./update.sh            # git pull, rebuild, rolling restart
./update.sh --no-pull  # rebuild what is checked out
```

The app keeps serving during an update: images are built while the old
version runs, the new frontend is published as a new release, and api /
engine start in the other slot (blue / green) before the old slot stops.
Open pages reconnect their live connection once.

The exception is an update that changes the gateway itself: its settings
(`HOKO_AUTH_MODE`, `HOKO_PRIVY_APP_ID`, `HOKO_BIND`, `HOKO_PORT`) or its nginx
configuration in a new version. The gateway is then recreated, and the app is
unreachable for a few seconds until the new slot is up.

### Everyday commands

```bash
docker compose ps
docker compose logs -f api engine              # prebuilt images
docker compose logs -f api-blue engine-blue    # from source (or the -green slot after an update)
docker compose down                            # stop (data stays in volumes)
```

PostgreSQL and Redis data live in the `hoko-paper_pgdata` and
`hoko-paper_redisdata` volumes. Keep `.env`: `HOKO_MASTER_KEY` and
`POSTGRES_PASSWORD` are needed to read that data again.

### Login and exposure

- **`HOKO_AUTH_MODE=local`** (default): no login, one local user. The app is bound
  to `127.0.0.1` only. Anyone who can reach it is that user, so do not
  expose it.
- **`HOKO_AUTH_MODE=privy`**: real user accounts through [Privy](https://privy.io).
  Use it whenever someone else can reach the app (for example through a
  Cloudflare Tunnel or a reverse proxy). Fill in the `HOKO_PRIVY_*` keys in
  `.env`, set `HOKO_TRUST_PROXY=1`, serve the app over **HTTPS** (Privy's embedded
  wallet refuses plain http except on `localhost`), and add that HTTPS origin
  to the Privy app's allowed origins and set it as `HOKO_PUBLIC_ORIGIN`. Then run
  `docker compose up -d` (prebuilt images) or `./update.sh --no-pull` (from
  source).

Running it on a server, in Kubernetes or on a cloud container platform for
other people to reach therefore always means `privy` over HTTPS: `local` only
accepts requests from the machine it runs on, and it is the only mode where
nobody logs in.

#### "Paper trading accounts unavailable right now" behind a tunnel or proxy

The page loads, but this message appears where the paper wallet should be.
The app is still in `local` mode. In that mode the api answers **403** to every
request that does not come from this machine:

- the `Host` or `Origin` is not `localhost` / `127.0.0.1` (behind a tunnel it
  is your public domain), or
- an `X-Forwarded-For`, `X-Real-IP`, `CF-Connecting-IP` or `Forwarded` header
  names an outside address (Cloudflare Tunnel and most reverse proxies add
  them).

The first request to fail is the one that sets up the paper accounts, and the
page reports that as the message above. To confirm, look for 403s in the
gateway log:

```bash
docker compose logs gateway | grep '" 403 '
```

The `reason` field in the body of those 403 responses (browser devtools →
Network, e.g. `POST /api/paper/ensure`) names the check that failed.

Fix: switch to `HOKO_AUTH_MODE=privy` as described above. Do not work around
the check by rewriting `Host` or stripping the forwarding headers at the
tunnel or proxy: `local` has no login, so everyone who finds the URL would
share your account.

## Feedback and ideas

This project grows with the people using it, and issues are the easiest way to
take part — you don't need to have found a bug.
[Open an issue](https://github.com/hoko-finance/paper-trading/issues/new/choose)
and pick one of:

- **💡 Idea or suggestion** — a feature you miss, something that could be
  easier, a market or exchange you'd like to practice on, a better way to
  review your trades. Rough, one-line ideas are welcome; we'll work out the
  details together in the issue.
- **🐛 Bug report** — something broken, wrong numbers, a confusing error.
- **❓ Question or feedback** — how something works, why it behaves the way it
  does, or simply what you like and what gets in your way.

English or Chinese, both are fine. Before opening one, a quick search of
[existing issues](https://github.com/hoko-finance/paper-trading/issues) helps —
adding a 👍 or your use case to an existing one counts too. Security problems
go through [SECURITY.md](SECURITY.md), not public issues.

## Architecture

```
apps/
  web       React 19 + Vite + Tailwind, PWA — the trading UI
  api       Hono on Bun — REST + WebSocket for the UI, auth, order entry
  engine    long-running Bun process — matching of resting orders and
            triggers, take-profit / stop-loss, funding, liquidation, expiry
packages/   shared code: paper matching rules, paper storage, public market
            data adapters, schemas, database, take-profit / stop-loss domain
            logic, risk math, UI
docker/     images and the nginx gateway used by docker-compose.yml
```

Data lives in PostgreSQL 18 and Redis 8. Market data comes from the
exchanges' public APIs (and, if you add a key, from Alpaca / Massive with
that key); nothing is sent to Hoko.

## Development

Requirements: [Bun](https://bun.sh) (version in `package.json` →
`packageManager`).

```bash
bun install
bun run typecheck && bun test && bun run lint
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request and
[AGENTS.md](AGENTS.md) for the codebase conventions. This repository is
exported from Hoko's upstream repository; accepted pull requests are applied
upstream and come back with the next export.

## License in brief

This summary is for convenience only; the [LICENSE](LICENSE) file is what
applies.

- **Free to use for yourself.** Run it, study it, and modify it for your own
  use or your organization's internal use, at no cost.
- **Your changes stay yours.** You do not have to publish your modifications.
- **No hosting it for others.** You may not provide the software to third
  parties as a hosted or managed service — paid or free.
- Keep the license and copyright notices, and mark files you modified if you
  redistribute the code.

## Trademarks

The name **Hoko** and the Hoko logo are **not** covered by the Elastic
License 2.0 or by any other license in this repository. Do not use them to
name or brand your fork, product or service.

## Third-party notices

The charting library [Vela](https://velacharts.dev) (`@luxalgo/vela`, by
LuxAlgo) is licensed under the Apache License 2.0. Its LICENSE and NOTICE
ship in [`apps/web/public/licenses/vela/`](apps/web/public/licenses/vela/)
and are served by the web app at `/licenses/vela/`. The NOTICE requires a
visible Vela attribution on every screen that shows a chart: keep the
built-in mark, or replace it with an equivalent one on the same screen.

## Disclaimer

Paper trading results do not predict live results: fills are simulated
against public order books that your orders never touch, and queue position,
latency and market impact are not modeled. Provided as is, without warranty
(see [LICENSE](LICENSE)).
