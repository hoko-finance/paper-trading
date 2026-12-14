# AGENTS.md

Conventions for anyone — human or coding agent — changing this repository.
Read it before your first change; reviewers hold pull requests to it.
`CLAUDE.md` only imports this file, so there is a single copy.

Hoko Paper Trading simulates crypto perpetual futures and options trading
with virtual funds against the live public order books of OKX, Bitget and
Deribit. See [README.md](README.md) for what it does and how to run it, and
[CONTRIBUTING.md](CONTRIBUTING.md) for the pull request process.

## Tech stack

| Area | Choice | Notes |
| --- | --- | --- |
| Runtime | **Bun** | All server processes and scripts run with `bun run`, not node/tsx |
| Workspaces | **Bun workspaces** (`bun.lock`) | `apps/*`, `packages/*`, `tests`; internal deps use `workspace:*` |
| Language | **TypeScript** | `strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`, `noEmit` everywhere |
| Validation / types | **Zod 4** | One definition = runtime validation + type + OpenAPI docs |
| Database | **PostgreSQL 18** + **Drizzle ORM** + drizzle-zod | Dedicated pg schema `hoko`; migrations in `packages/db/drizzle` |
| Cache / bus | **Redis 8** + ioredis | Rate limits, distributed locks, market-data fan-out, leader election |
| Style | **Biome** (`biome.jsonc`) | Single quotes, 2 spaces, width 80, organized imports, zero warnings |
| Tests | **bun test** | Unit tests next to the code; cross-app tests in the root `tests/` |
| Error reporting | PostHog (optional) | `packages/telemetry`; off when not configured |

Versions are whatever the `package.json` files say. React, TypeScript and Zod
are pinned once in the root `workspaces.catalog`; sub-packages use
`"catalog:"` — do not pin those versions in a sub-package.

## Layout

```
apps/
  web      Trading UI: React 19 + Vite + Tailwind 4 + shadcn/ui, PWA
  api      Hono on Bun: REST/OpenAPI, auth, order entry, WebSocket for the UI
  engine   Long-running Bun process: public market-data pool, paper matching of
           resting orders and triggers, take-profit / stop-loss, funding,
           liquidation, option expiry
packages/
  schemas            Shared Zod schemas (single source of validation, types, API docs)
  exchange-adapters  Public market data of OKX / Bitget / Deribit (no private clients)
  db                 Drizzle schema, migrations, client (postgres.js)
  credential-crypto  Envelope encryption of the paper accounts' sealed credentials
  tpsl-domain        Take-profit / stop-loss domain logic shared by api and engine
  position-risk      Position and risk calculations (pure)
  paper-exchange     Paper trading rules / matching / margin (pure; api and engine only)
  paper-venue        Paper trading storage: paper_* tables, wallet lock, instance identity (api and engine only)
  notifications      Telegram (Bot API) and Web Push
  telemetry          Error reporting, console capture, redaction of secrets
  ui                 Shared UI components (shadcn style: Radix + CVA + tailwind-merge)
  avatars            Placeholder avatar generation
tests/               Cross-app contract and race-condition tests
docker/              Images and nginx gateway for docker-compose.yml
```

## Security boundaries (hard rules)

- **This edition never trades on an exchange.** It contains no exchange
  private clients (no API keys, no request signing, no order placement);
  `api` and `engine` always run as the paper deployment, matching orders
  themselves against public market data. Do not add live trading code here.
- **`web` never touches secrets.** Only `VITE_`-prefixed variables reach the
  web build. Anything you add with a `VITE_` prefix is public.
- `credential-crypto` may be imported only by `api` and `engine`; `web` and
  the pure shared packages cannot import the exchange adapters or the
  database. These boundaries are enforced by `noRestrictedImports` in
  `biome.jsonc` — do not loosen them to make an import work.
- Unsafe configurations fail closed: the API server refuses to start rather
  than silently degrade (for example a missing `CREDENTIALS_MASTER_KEY` in
  production, or `AUTH_MODE=local` on a non-loopback `HOST`). Keep new checks
  in that style.
- The database carries an identity stamp (`paper`); api and engine refuse to
  start on a database without it. The `migrate` service of
  `docker-compose.yml` stamps a fresh database once
  (`bun apps/api/scripts/paper/check-instance.ts --stamp paper`). Redis must
  run with `appendonly yes` (leverage settings live only there).

## Development

```bash
bun install
docker compose up -d postgres redis   # or your own PostgreSQL 18 + Redis 8
```

Point `DATABASE_URL` / `REDIS_URL` in the process environment at them, then
`bun run db:migrate`, stamp the database (see above) and run
`bun run dev:api`, `bun run dev:engine`, `bun run dev:web`. This build always runs as the paper deployment.
The Docker stack (`./update.sh`) is the supported way to run it.

Must pass before every pull request:

```bash
bun run typecheck && bun test && bun run lint
```

- `typecheck` covers every workspace, including the root `tests/`.
- Tests that need PostgreSQL/Redis skip with a warning when they are not
  reachable; `REQUIRE_TEST_INFRA=1 bun test` turns that into a failure.
- `lint` is Biome; the pre-commit hook (installed by `bun install`) runs it on
  staged files.

## Conventions

- **Read the exchange's official API documentation before writing market-data
  code** — request parameters, response fields, rate limits and error codes.
  Do not build parameters from memory. Cite the documentation section in the
  pull request.
- **Logic shared by apps lives in `packages/`.** Take-profit / stop-loss,
  risk calculations and the exchange adapters are separate packages precisely
  so that `api` and `engine` never carry two copies.
- **Shared schemas in `packages/schemas`.** Define a shape once with Zod and
  derive types from it.
- **Migrations** are generated with `bun run db:generate`; never hand-edit
  files in `packages/db/drizzle`. Migrations are additive so that the
  previous release keeps working against the new schema; a migration that
  rewrites a whole table needs a maintenance window and must say so in the
  pull request.
- **Database connections are a budget.** Every long-running process has a
  pool size; the quotas and the reasoning live in `packages/db/src/client.ts`
  and a test guards the total. A new long-running process must take its share
  from that budget.
- **Icons have one source**: `apps/web/public/logo.svg`. All generated icons
  come from `bun run icons:gen`; do not edit the generated files.
- `apps/web/src/lib/vela/` contains compiled output (`.js` + `.d.ts`).
- **Charts: Vela open-source core only** (`@luxalgo/vela`, Apache-2.0).
  `@luxalgo/vela-pinets` is AGPL-3.0 and must never be added; paid Vela Pro
  packages are not part of this repository. Vela's bundled market-data
  providers (`@luxalgo/vela/providers/*`, Apache-2.0 like the rest of the
  core; the browser reads the exchange's public API directly) feed only the
  view-only Markets page's extra venues (`apps/web/src/lib/markets/venues.ts`);
  trading charts read candles from our own API
  (`apps/web/src/lib/vela/provider.js`) so they show the price of the venue
  and environment the order goes to. The version is pinned exactly and
  `apps/web/public/licenses/vela/` must match the installed LICENSE / NOTICE;
  never hide the Vela attribution mark without an equivalent visible
  attribution on the same screen. `tests/vela-license.test.ts` enforces all of
  this.
