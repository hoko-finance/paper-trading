import { NormalizedError } from '@hoko/exchange-adapters';
import type { InstrumentRef, OptionUnderlying } from '@hoko/schemas';
import { exchangeId, optionUnderlying, ticker } from '@hoko/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { isFundingTurnedNegative } from '../lib/funding-signal';
import { cached, getPublicClient, optionChainCacheKey } from '../lib/market';
import { runNoviceMatch } from '../lib/option-match';
import { publicRateLimit } from '../middleware/rate-limit';

const tickerSymbol = z
  .string()
  .max(24)
  .regex(/^[A-Z0-9]+-[A-Z0-9]+(-PERP)?$/);

const marketDataRateLimit = publicRateLimit({ windowMs: 60_000, max: 240 });

function toRef(
  exchange: z.infer<typeof exchangeId>,
  symbol: string,
): InstrumentRef {
  return {
    exchange,
    marketType: symbol.endsWith('-PERP') ? 'perp' : 'spot',
    symbol,
  };
}

const tickersRoute = createRoute({
  method: 'get',
  path: '/tickers',
  middleware: [marketDataRateLimit] as const,
  request: {
    query: z.object({
      exchange: exchangeId,
      symbols: z.string(),
    }),
  },
  responses: {
    200: {
      description:
        '逐 symbol 的 ticker；单个 symbol 上游失败只返回该项的 error，不影响其余（前端该格显示 —）',
      content: {
        'application/json': {
          schema: z.array(
            z.object({
              symbol: z.string(),
              ticker: ticker.optional(),
              error: z.string().optional(),
            }),
          ),
        },
      },
    },
    400: {
      description: 'symbols 为空或格式不合法',
      content: {
        'application/json': { schema: z.object({ error: z.string() }) },
      },
    },
  },
});

const MAX_SYMBOLS = 20;

const optionSteadyItem = z.object({
  kind: z.literal('option_steady'),
  underlying: optionUnderlying,
  direction: z.enum(['up', 'down']),
  days: z.number(),
  expiryTs: z.number(),
  change24hPct: z.number(),
  breakevenMovePct: z.number(),
  impliedExpectedMovePct: z.number().optional(),
});

const fundingTurnedNegativeItem = z.object({
  kind: z.literal('funding_turned_negative'),
  underlying: optionUnderlying,
  symbol: z.string(),
  rate: z.string(),
  lastSettledRate: z.string(),
  nextFundingTs: z.number(),
  intervalHours: z.number(),
});

const opportunityItem = z.discriminatedUnion('kind', [
  optionSteadyItem,
  fundingTurnedNegativeItem,
]);
export type OpportunityItem = z.infer<typeof opportunityItem>;
type OpportunityKind = OpportunityItem['kind'];

const LEGACY_OPPORTUNITY_KINDS: ReadonlySet<OpportunityKind> = new Set([
  'option_steady',
]);

const opportunitiesRoute = createRoute({
  method: 'get',
  path: '/opportunities',
  middleware: [marketDataRateLimit] as const,
  request: {
    query: z.object({
      kinds: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description:
        '今日机会列表；逐标的容错，单个标的扫描失败（上游不可用/无合格候选）只是不出现在列表里，空数组 = 今日无机会',
      content: {
        'application/json': { schema: z.array(opportunityItem) },
      },
    },
  },
});

const OPP_UNDERLYINGS: OptionUnderlying[] = ['BTC', 'ETH'];
const TODAY_MIN_LEAD_MS = 4 * 3_600_000;
const DAY_MS = 86_400_000;
const NOMINAL_BUDGET_USD = '10000';

async function scanOptionSteady(
  underlying: OptionUnderlying,
): Promise<z.infer<typeof optionSteadyItem> | null> {
  const client = getPublicClient('okx');
  const perpSymbol = `${underlying}-USDT-PERP`;
  const t = await cached(`ticker:okx:${perpSymbol}`, 3_000, () =>
    client.getTicker(toRef('okx', perpSymbol)),
  );
  const change24hPct = Number(t.change24hPct);
  if (!Number.isFinite(change24hPct)) return null;
  if (change24hPct === 0) return null;
  const direction = change24hPct > 0 ? 'up' : 'down';

  const expiries = await cached(
    `opt:expiries:okx:${underlying}:coin`,
    60_000,
    () => client.getOptionExpiries(underlying, 'coin'),
  );
  const now = Date.now();
  const startOfDay = (ts: number) => Math.floor(ts / DAY_MS) * DAY_MS;
  const today0 = startOfDay(now);
  const days = (ts: number) => Math.round((startOfDay(ts) - today0) / DAY_MS);
  const expiryTs =
    expiries.find((ts) => days(ts) >= 1) ??
    expiries.find((ts) => days(ts) === 0 && ts - now >= TODAY_MIN_LEAD_MS);
  if (expiryTs === undefined) return null;

  const chain = await cached(
    optionChainCacheKey('okx', false, underlying, 'coin', expiryTs),
    3_000,
    () => client.getOptionChain(underlying, expiryTs, 'coin'),
  );
  const comp = runNoviceMatch(chain, {
    exchange: 'okx',
    underlying,
    settle: 'coin',
    direction,
    expiryTs,
    tier: 'steady',
    budget: NOMINAL_BUDGET_USD,
    budgetCcy: 'usd',
  });
  const card = comp.cards[0];
  if (!card) return null;
  return {
    kind: 'option_steady',
    underlying,
    direction,
    days: days(expiryTs),
    expiryTs,
    change24hPct,
    breakevenMovePct: Number(card.breakevenMovePct),
    impliedExpectedMovePct:
      comp.impliedExpectedMovePct !== undefined
        ? Number(comp.impliedExpectedMovePct.toFixed(4))
        : undefined,
  };
}

async function scanFundingTurnedNegative(
  underlying: OptionUnderlying,
): Promise<z.infer<typeof fundingTurnedNegativeItem> | null> {
  const symbol = `${underlying}-USDT-PERP`;
  const f = await getPublicClient('okx').getFundingRate(toRef('okx', symbol));
  if (!isFundingTurnedNegative(f) || f.lastSettledRate === undefined) {
    return null;
  }
  return {
    kind: 'funding_turned_negative',
    underlying,
    symbol,
    rate: f.rate,
    lastSettledRate: f.lastSettledRate,
    nextFundingTs: f.nextFundingTs,
    intervalHours: f.intervalHours,
  };
}

const router = new OpenAPIHono();

export const marketsRoutes = router
  .openapi(tickersRoute, async (c) => {
    const { exchange, symbols } = c.req.valid('query');
    const wanted = [
      ...new Set(
        symbols
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];
    if (wanted.length === 0 || wanted.length > MAX_SYMBOLS) {
      return c.json(
        { error: `symbols must contain 1..${MAX_SYMBOLS} entries` },
        400,
      );
    }
    const invalid = wanted.filter((s) => !tickerSymbol.safeParse(s).success);
    if (invalid.length > 0) {
      return c.json({ error: `invalid symbols: ${invalid.join(',')}` }, 400);
    }

    const items = await Promise.all(
      wanted.map(async (symbol) => {
        try {
          const t = await cached(`ticker:${exchange}:${symbol}`, 3_000, () =>
            getPublicClient(exchange).getTicker(toRef(exchange, symbol)),
          );
          return { symbol, ticker: t };
        } catch (e) {
          return {
            symbol,
            error:
              e instanceof NormalizedError
                ? e.message
                : 'exchange upstream error',
          };
        }
      }),
    );
    return c.json(items, 200);
  })
  .openapi(opportunitiesRoute, async (c) => {
    const items = await cached('opportunities:okx:coin', 30_000, async () => {
      const scanned = await Promise.all(
        OPP_UNDERLYINGS.flatMap((u) => [
          scanOptionSteady(u).catch(() => null),
          scanFundingTurnedNegative(u).catch(() => null),
        ]),
      );
      return scanned.filter((x): x is OpportunityItem => x !== null);
    });
    const { kinds } = c.req.valid('query');
    const accepted: ReadonlySet<string> =
      kinds === undefined
        ? LEGACY_OPPORTUNITY_KINDS
        : new Set(kinds.split(',').map((k) => k.trim()));
    return c.json(
      items.filter((o) => accepted.has(o.kind)),
      200,
    );
  });
