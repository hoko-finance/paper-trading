import { z } from 'zod';
import { apiKeyCheckResult } from './account';
import { timestampMs } from './common';
import { DISPLAY_PREFS_KEY, displayPrefsDoc } from './display-prefs';
import { exchangeId } from './exchange';
import { perpSymbol } from './perp';

export const user = z.object({
  id: z.uuid(),
  privyDid: z.string(),
  email: z.email().optional(),
});
export type User = z.infer<typeof user>;

export const MULTI_ACCOUNTS_PER_EXCHANGE = true;

export const DEFAULT_MAX_ACCOUNTS_PER_EXCHANGE = 5;
export const DEFAULT_MAX_ACCOUNTS_PER_USER = 10;

export const accountLimits = z.object({
  perExchange: z.number().int().positive(),
  perUser: z.number().int().positive(),
});
export type AccountLimits = z.infer<typeof accountLimits>;

export const accountLimitInfo = z.object({
  scope: z.enum(['exchange', 'user']),
  max: z.number().int(),
});
export type AccountLimitInfo = z.infer<typeof accountLimitInfo>;

export const updateExchangeAccountRequest = z.strictObject({
  label: z.string().trim().max(64),
});
export type UpdateExchangeAccountRequest = z.infer<
  typeof updateExchangeAccountRequest
>;

export const bindExchangeAccountRequest = z.object({
  exchange: exchangeId,
  label: z.string().max(64).optional(),
  apiKey: z.string().max(256),
  apiSecret: z.string().max(256),
  passphrase: z.string().max(256).optional(),
  walletAddress: z.string().max(128).optional(),
  simulated: z.boolean().optional(),
  confirmClear: z.boolean().optional(),
});
export type BindExchangeAccountRequest = z.infer<
  typeof bindExchangeAccountRequest
>;

export const exchangeAccountStatus = z.enum(['active', 'invalid', 'unbound']);

export const exchangeAccount = z.object({
  id: z.uuid(),
  exchange: exchangeId,
  label: z.string().optional(),
  status: exchangeAccountStatus,
  simulated: z.boolean(),
  apiKeyMasked: z.string().optional(),
  check: apiKeyCheckResult.optional(),
  authFault: z
    .object({
      code: z.enum(['invalid_key', 'ip_rejected']),
      since: timestampMs,
    })
    .optional(),
});
export type ExchangeAccount = z.infer<typeof exchangeAccount>;

export const USER_LANGS = ['zh', 'en'] as const;
export const userLang = z.enum(USER_LANGS);
export type UserLang = z.infer<typeof userLang>;

export const userPreferences = z.object({
  lang: userLang.nullable(),
});
export type UserPreferences = z.infer<typeof userPreferences>;

export const setUserLanguageRequest = z.object({ lang: userLang });
export type SetUserLanguageRequest = z.infer<typeof setUserLanguageRequest>;

export const WATCHLIST_MAX = 100;

export const WATCHLIST_GROUPS_MAX = 20;
export const WATCHLIST_GROUP_NAME_MAX = 20;

export const WATCHLIST_GROUP_RESERVED_KEYS: readonly string[] = [
  '未分组',
  'ungrouped',
];

export function watchlistGroupNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export type WatchlistGroupNameProblem =
  | 'empty'
  | 'too_long'
  | 'reserved'
  | 'taken';

export function watchlistGroupNameProblem(
  name: string,
  groups: readonly { id: string; name: string }[],
  selfId?: string,
): WatchlistGroupNameProblem | null {
  const trimmed = name.trim();
  if (trimmed === '') return 'empty';
  if ([...trimmed].length > WATCHLIST_GROUP_NAME_MAX) return 'too_long';
  const key = watchlistGroupNameKey(trimmed);
  if (WATCHLIST_GROUP_RESERVED_KEYS.includes(key)) return 'reserved';
  if (
    groups.some((g) => g.id !== selfId && watchlistGroupNameKey(g.name) === key)
  )
    return 'taken';
  return null;
}

const watchlistGroupName = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1).max(WATCHLIST_GROUP_NAME_MAX));

export const perpWatchlist = z.object({
  symbols: z.array(perpSymbol).max(WATCHLIST_MAX),
  items: z
    .array(z.object({ symbol: perpSymbol, groupId: z.uuid().nullable() }))
    .max(WATCHLIST_MAX),
  groups: z
    .array(z.object({ id: z.uuid(), name: z.string() }))
    .max(WATCHLIST_GROUPS_MAX),
});
export type PerpWatchlist = z.infer<typeof perpWatchlist>;
export type WatchlistGroup = PerpWatchlist['groups'][number];

export const setWatchlistItemRequest = z.object({
  symbol: perpSymbol,
  starred: z.boolean(),
  groupId: z.uuid().nullable().optional(),
});
export type SetWatchlistItemRequest = z.infer<typeof setWatchlistItemRequest>;

export const reorderWatchlistRequest = z.object({
  symbols: z
    .array(perpSymbol)
    .max(WATCHLIST_MAX)
    .refine((xs) => new Set(xs).size === xs.length, {
      message: 'duplicate symbols',
    }),
});
export type ReorderWatchlistRequest = z.infer<typeof reorderWatchlistRequest>;

export const watchlistChangedResponse = perpWatchlist.extend({
  error: z.literal('watchlist_changed'),
});

export const createWatchlistGroupRequest = z.object({
  name: watchlistGroupName,
  symbol: perpSymbol.optional(),
});
export type CreateWatchlistGroupRequest = z.infer<
  typeof createWatchlistGroupRequest
>;

export const renameWatchlistGroupRequest = z.object({
  name: watchlistGroupName,
});

export const reorderWatchlistGroupsRequest = z.object({
  ids: z
    .array(z.uuid())
    .max(WATCHLIST_GROUPS_MAX)
    .refine((xs) => new Set(xs).size === xs.length, {
      message: 'duplicate ids',
    }),
});

export const moveWatchlistItemRequest = z.object({
  symbol: perpSymbol,
  groupId: z.uuid().nullable(),
  before: perpSymbol.nullable(),
});
export type MoveWatchlistItemRequest = z.infer<typeof moveWatchlistItemRequest>;
export type WatchlistChangedResponse = z.infer<typeof watchlistChangedResponse>;

const PERP_RE = '[A-Z0-9]+-[A-Z]+-PERP';
const CHART_STATE_KEY_RE = new RegExp(
  `^(?:indicators:v1|layers:v1|markets:v1|prefs:v1|confirm:v1|trade:v1|colors:v1|display:v1|layout:v1|sessions:v1|quicktrade:v1|tv-studies:v1|drawings:v1:(?:${exchangeId.options.join('|')}):(?:live|demo):${PERP_RE}|drawings:v2:(?:live|demo):${PERP_RE}|tv-drawings:v1:(?:live|demo):${PERP_RE})$`,
);
export const chartStateKey = z
  .string()
  .max(128)
  .regex(CHART_STATE_KEY_RE, 'unknown chart state key');
export type ChartStateKey = z.infer<typeof chartStateKey>;

export const CHART_STATES_MAX = 500;
export const CHART_STATE_MAX_BYTES = 256 * 1024;
export const CHART_STATES_GET_MAX = 20;

export const MARKETS_STATE_KEY = 'markets:v1';

export const chartStateValue = z.unknown().refine((v) => {
  if (v === undefined) return false;
  try {
    const json = JSON.stringify(v);
    return (
      json !== undefined &&
      new TextEncoder().encode(json).length <= CHART_STATE_MAX_BYTES
    );
  } catch {
    return false;
  }
}, `must be JSON within ${CHART_STATE_MAX_BYTES} bytes`);

export const CONFIRM_PREFS_KEY = 'confirm:v1';

const confirmActionId = z.string().regex(/^[a-z][a-z-]{0,39}$/);

export const confirmPrefsDoc = z.object({
  confirm: z
    .record(confirmActionId, z.boolean())
    .refine((r) => Object.keys(r).length <= 32, 'too many actions'),
  acked: z.array(confirmActionId).max(32),
});
export type ConfirmPrefsDoc = z.infer<typeof confirmPrefsDoc>;

export const TRADE_PREFS_KEY = 'trade:v1';

export const SLIPPAGE_PCT_DEFAULT = 0.1;
export const SLIPPAGE_PCT_MIN = 0.01;
export const SLIPPAGE_PCT_MAX = 5;
export const SLIPPAGE_PCT_DECIMALS = 2;

export function hasAtMostDecimals(v: number, decimals: number): boolean {
  const scaled = v * 10 ** decimals;
  return Math.abs(scaled - Math.round(scaled)) < 1e-9;
}

export const slippagePct = z
  .number()
  .min(SLIPPAGE_PCT_MIN)
  .max(SLIPPAGE_PCT_MAX)
  .refine(
    (v) => hasAtMostDecimals(v, SLIPPAGE_PCT_DECIMALS),
    `at most ${SLIPPAGE_PCT_DECIMALS} decimals`,
  );

export const FILL_SOUND_DEFAULT = true;

export const ALERT_SOUND_DEFAULT = true;

export const SOUND_IN_SILENT_MODE_DEFAULT = false;

export const TPSL_SOUND_DEFAULT = true;

export const DRAFT_RISK_MODES = ['amount', 'costPct'] as const;
export type DraftRiskMode = (typeof DRAFT_RISK_MODES)[number];
export const DRAFT_RISK_ENABLED_DEFAULT = false;
export const DRAFT_RISK_INCLUDE_FEES_DEFAULT = false;
export const DRAFT_RISK_MODE_DEFAULT: DraftRiskMode = 'amount';
export const DRAFT_RISK_LOSS_AMOUNT_DEFAULT = 100;
export const DRAFT_RISK_LOSS_AMOUNT_DECIMALS = 2;
export const DRAFT_RISK_COST_PCT_DEFAULT = 50;
export const DRAFT_RISK_COST_PCT_MIN = 1;
export const DRAFT_RISK_COST_PCT_MAX = 80;
export const DRAFT_RISK_REWARD_RISK_DEFAULT = 2;
export const DRAFT_RISK_REWARD_RISK_MIN = 1;
export const DRAFT_RISK_REWARD_RISK_MAX = 10;
export const DRAFT_RISK_REWARD_RISK_DECIMALS = 1;

export const draftRiskLossAmount = z
  .number()
  .positive()
  .refine(
    (v) => hasAtMostDecimals(v, DRAFT_RISK_LOSS_AMOUNT_DECIMALS),
    `at most ${DRAFT_RISK_LOSS_AMOUNT_DECIMALS} decimals`,
  );
export const draftRiskCostPct = z
  .number()
  .int()
  .min(DRAFT_RISK_COST_PCT_MIN)
  .max(DRAFT_RISK_COST_PCT_MAX);
export const draftRiskRewardRisk = z
  .number()
  .min(DRAFT_RISK_REWARD_RISK_MIN)
  .max(DRAFT_RISK_REWARD_RISK_MAX)
  .refine(
    (v) => hasAtMostDecimals(v, DRAFT_RISK_REWARD_RISK_DECIMALS),
    `at most ${DRAFT_RISK_REWARD_RISK_DECIMALS} decimal`,
  );

export const DRAFT_RISK_LOSS_FILLS = ['actual', 'manual'] as const;
export type DraftRiskLossFill = (typeof DRAFT_RISK_LOSS_FILLS)[number];
export const DRAFT_RISK_LOSS_FILL_DEFAULT: DraftRiskLossFill = 'actual';
export const DRAFT_RISK_ACCOUNT_BALANCE_DEFAULT = 10_000;
export const DRAFT_RISK_ACCOUNT_BALANCE_MAX = 1e12;
export const DRAFT_RISK_RISK_PCT_DEFAULT = 1;
export const DRAFT_RISK_RISK_PCT_MAX = 100;
export const DRAFT_RISK_RISK_PCT_DECIMALS = 1;

export const draftRiskAccountBalance = z
  .number()
  .int()
  .positive()
  .max(DRAFT_RISK_ACCOUNT_BALANCE_MAX);
export const draftRiskRiskPct = z
  .number()
  .positive()
  .max(DRAFT_RISK_RISK_PCT_MAX)
  .refine(
    (v) => hasAtMostDecimals(v, DRAFT_RISK_RISK_PCT_DECIMALS),
    `at most ${DRAFT_RISK_RISK_PCT_DECIMALS} decimal`,
  );

export const draftRiskPrefs = z.looseObject({
  enabled: z.boolean().optional(),
  mode: z.enum(DRAFT_RISK_MODES).optional(),
  lossAmount: draftRiskLossAmount.optional(),
  costPct: draftRiskCostPct.optional(),
  rewardRisk: draftRiskRewardRisk.optional(),
  lossFill: z.enum(DRAFT_RISK_LOSS_FILLS).optional(),
  accountBalance: draftRiskAccountBalance.optional(),
  riskPct: draftRiskRiskPct.optional(),
  includeFees: z.boolean().optional(),
});
export type DraftRiskPrefs = z.infer<typeof draftRiskPrefs>;

export const tradePrefsDoc = z.looseObject({
  slippagePct: slippagePct.optional(),
  fillSound: z.boolean().optional(),
  alertSound: z.boolean().optional(),
  tpslSound: z.boolean().optional(),
  soundInSilentMode: z.boolean().optional(),
  draftRisk: draftRiskPrefs.optional(),
});
export type TradePrefsDoc = z.infer<typeof tradePrefsDoc>;

export const CHART_COLORS_KEY = 'colors:v1';

export const chartUpDownMode = z.enum(['green-up', 'red-up', 'custom']);
export type ChartUpDownMode = z.infer<typeof chartUpDownMode>;

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i);

export const chartColorsDoc = z.object({
  mode: chartUpDownMode.optional(),
  up: hexColor.optional(),
  down: hexColor.optional(),
  borderUp: hexColor.optional(),
  borderDown: hexColor.optional(),
  wickUp: hexColor.optional(),
  wickDown: hexColor.optional(),
});
export type ChartColorsDoc = z.infer<typeof chartColorsDoc>;

export const CHART_LAYOUT_KEY = 'layout:v1';
export const CHART_CELL_SESSIONS_KEY = 'sessions:v1';

interface ChartLayoutSpec {
  readonly id: string;
  readonly areas: string;
  readonly cols?: readonly number[];
  readonly rows?: readonly number[];
}

const CHART_LAYOUT_TABLE = [
  { id: '1', areas: 'a' },
  { id: '2', areas: 'a b' },
  { id: '2v', areas: 'a / b' },
  { id: '3', areas: 'a b c' },
  { id: '3v', areas: 'a / b / c' },
  { id: '3l', areas: 'a b / a c' },
  { id: '3r', areas: 'a c / b c' },
  { id: '3t', areas: 'a b / c c' },
  { id: '3b', areas: 'a a / b c' },
  { id: '4', areas: 'a b / c d' },
  { id: '4v', areas: 'a / b / c / d' },
  { id: '4h', areas: 'a b c d' },
  { id: '4l', areas: 'a b / a c / a d' },
  { id: '4r', areas: 'a d / b d / c d' },
  { id: '4b', areas: 'a a a / b c d' },
  { id: '4t', areas: 'a b c / d d d' },
  { id: '4cr', areas: 'a b c / a b d' },
  { id: '4cl', areas: 'a c d / b c d' },
  { id: '4rt', areas: 'a b / c c / d d' },
  { id: '5b', areas: 'a a a a / b c d e' },
  { id: '5h', areas: 'a b c d e' },
  { id: '5v', areas: 'a / b / c / d / e' },
  { id: '5l', areas: 'a b / a c / a d / a e' },
  { id: '5r', areas: 'a e / b e / c e / d e' },
  { id: '5tb', areas: 'a a b b / c d d e', cols: [2, 1, 1, 2] },
  { id: '5bt', areas: 'a b b c / d d e e', cols: [2, 1, 1, 2] },
  { id: '5t', areas: 'a b c d / e e e e' },
  { id: '5cr', areas: 'a b c / a b d / a b e' },
  { id: '5cl', areas: 'a d e / b d e / c d e' },
  { id: '6', areas: 'a b c / d e f' },
  { id: '6h', areas: 'a b c d e f' },
  { id: '6v', areas: 'a / b / c / d / e / f' },
  { id: '6g', areas: 'a b / c d / e f' },
  { id: '6b', areas: 'a a b b / c d e f' },
  { id: '6t', areas: 'a b c d / e e f f' },
] as const satisfies readonly ChartLayoutSpec[];

export type ChartLayoutId = (typeof CHART_LAYOUT_TABLE)[number]['id'];

export interface ChartLayoutDef {
  readonly id: ChartLayoutId;
  readonly areas: readonly (readonly string[])[];
  readonly names: readonly string[];
  readonly cols: readonly number[];
  readonly rows: readonly number[];
}

function chartLayoutDefOf(spec: ChartLayoutSpec): ChartLayoutDef {
  const areas = spec.areas.split('/').map((r) => r.trim().split(/\s+/));
  const width = areas[0]?.length ?? 0;
  return {
    id: spec.id as ChartLayoutId,
    areas,
    names: [...new Set(areas.flat())],
    cols: spec.cols ? [...spec.cols] : Array.from({ length: width }, () => 1),
    rows: spec.rows ? [...spec.rows] : areas.map(() => 1),
  };
}

export const CHART_LAYOUTS: readonly ChartLayoutDef[] =
  CHART_LAYOUT_TABLE.map(chartLayoutDefOf);

const LAYOUT_BY_ID: ReadonlyMap<string, ChartLayoutDef> = new Map(
  CHART_LAYOUTS.map((d) => [d.id, d]),
);

export function chartLayoutDef(id: ChartLayoutId): ChartLayoutDef {
  const def = LAYOUT_BY_ID.get(id);
  if (!def) throw new Error(`unknown chart layout "${id}"`);
  return def;
}

export const chartLayoutId = z.enum(
  CHART_LAYOUT_TABLE.map((l) => l.id) as [ChartLayoutId, ...ChartLayoutId[]],
);

export const CHART_LAYOUT_MAIN_CELL = 'main';
const chartLayoutCellId = z.string().regex(/^(?:main|c[1-9][0-9]?)$/);

const chartLayoutTimeframe = z.string().regex(/^[1-9][0-9]{0,3}[mHDWM]$/);

const chartLayoutPriceStyle = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

const chartLayoutIndicator = z.union([
  z.string().min(1).max(64),
  z.object({
    type: z.string().min(1).max(64),
    inputs: z.record(z.string().max(64), z.json()).optional(),
    hidden: z.boolean().optional(),
  }),
]);

export const chartLayoutCell = z.strictObject({
  timeframe: chartLayoutTimeframe,
  priceStyle: chartLayoutPriceStyle,
  indicators: z.array(chartLayoutIndicator).max(32).optional(),
});
export type ChartLayoutCell = z.infer<typeof chartLayoutCell>;

export const chartCellSessionsDoc = z
  .record(chartLayoutCellId, z.enum(['regular', 'eth', 'extended']))
  .refine((r) => !Object.hasOwn(r, CHART_LAYOUT_MAIN_CELL), {
    message: 'the main cell has no session entry',
  })
  .refine((r) => Object.keys(r).length <= 5, 'too many cells');
export type ChartCellSessionsDoc = z.infer<typeof chartCellSessionsDoc>;

export const chartLayoutSyncSwitches = z.strictObject({
  crosshair: z.boolean().optional(),
  dateRange: z.boolean().optional(),
});
export type ChartLayoutSyncSwitches = z.infer<typeof chartLayoutSyncSwitches>;

export const CHART_LAYOUT_SYNC_DEFAULTS: Required<ChartLayoutSyncSwitches> = {
  crosshair: true,
  dateRange: false,
};

const trackWeight = z.number().positive().max(1000);

export const chartLayoutDoc = z
  .strictObject({
    layout: chartLayoutId,
    order: z.array(chartLayoutCellId).min(1).max(6),
    cells: z
      .record(chartLayoutCellId, chartLayoutCell)
      .refine((r) => Object.keys(r).length <= 5, 'too many cells'),
    trackSizes: z
      .strictObject({
        cols: z.array(trackWeight).min(1).max(6).optional(),
        rows: z.array(trackWeight).min(1).max(6).optional(),
      })
      .optional(),
    active: chartLayoutCellId.optional(),
    sync: chartLayoutSyncSwitches.optional(),
  })
  .superRefine((doc, ctx) => {
    const def = chartLayoutDef(doc.layout);
    const issue = (message: string) =>
      ctx.addIssue({ code: 'custom', message });
    if (doc.order.length !== def.names.length) {
      issue('order must hold one cell per slot');
    }
    if (new Set(doc.order).size !== doc.order.length) {
      issue('duplicate cell in order');
    }
    if (!doc.order.includes(CHART_LAYOUT_MAIN_CELL)) {
      issue('order must include the main cell');
    }
    if (Object.hasOwn(doc.cells, CHART_LAYOUT_MAIN_CELL)) {
      issue('the main cell has no cells entry');
    }
    for (const id of doc.order) {
      if (id !== CHART_LAYOUT_MAIN_CELL && !Object.hasOwn(doc.cells, id)) {
        issue(`no settings for cell ${id}`);
      }
    }
    if (doc.active !== undefined && !doc.order.includes(doc.active)) {
      issue('active cell is not in the layout');
    }
    const { cols, rows } = doc.trackSizes ?? {};
    if (cols && cols.length !== def.cols.length) {
      issue('cols do not match layout');
    }
    if (rows && rows.length !== def.rows.length) {
      issue('rows do not match layout');
    }
  });
export type ChartLayoutDoc = z.infer<typeof chartLayoutDoc>;

export const chartStateEntry = z.object({
  key: chartStateKey,
  value: chartStateValue,
  updatedAt: timestampMs,
});
export type ChartStateEntry = z.infer<typeof chartStateEntry>;

export const chartStates = z.object({
  states: z.array(chartStateEntry).max(CHART_STATES_GET_MAX),
});
export type ChartStates = z.infer<typeof chartStates>;

export function parseChartStateKeys(raw: string): ChartStateKey[] | null {
  const keys = [...new Set(raw.split(',').filter((k) => k.length > 0))];
  if (keys.length === 0 || keys.length > CHART_STATES_GET_MAX) return null;
  const parsed = z.array(chartStateKey).safeParse(keys);
  return parsed.success ? parsed.data : null;
}

export const setChartStateRequest = z
  .object({
    key: chartStateKey,
    value: chartStateValue.nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.value === null) return;
    const checked = {
      [CONFIRM_PREFS_KEY]: [confirmPrefsDoc, 'invalid confirm prefs'],
      [TRADE_PREFS_KEY]: [tradePrefsDoc, 'invalid trade prefs'],
      [CHART_COLORS_KEY]: [chartColorsDoc, 'invalid chart colors'],
      [CHART_LAYOUT_KEY]: [chartLayoutDoc, 'invalid chart layout'],
      [CHART_CELL_SESSIONS_KEY]: [
        chartCellSessionsDoc,
        'invalid chart cell sessions',
      ],
      [DISPLAY_PREFS_KEY]: [displayPrefsDoc, 'invalid display prefs'],
    } as const;
    const entry = (checked as Record<string, readonly [z.ZodType, string]>)[
      v.key
    ];
    if (entry && !entry[0].safeParse(v.value).success) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: entry[1] });
    }
  });
export type SetChartStateRequest = z.infer<typeof setChartStateRequest>;

export const setChartStateResponse = z.object({
  key: chartStateKey,
  updatedAt: timestampMs.nullable(),
});
export type SetChartStateResponse = z.infer<typeof setChartStateResponse>;
