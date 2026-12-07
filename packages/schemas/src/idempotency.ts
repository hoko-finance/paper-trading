import { effectiveTtlMinutes, type ProOrderRequest } from './option-match';

function normalizeDecimal(v: string): string {
  const m = /^\s*([+-]?)(\d*)(?:\.(\d*))?\s*$/.exec(v);
  if (!m || (!m[2] && !m[3])) return v;
  const int = (m[2] ?? '').replace(/^0+/, '');
  const frac = (m[3] ?? '').replace(/0+$/, '');
  if (!int && !frac) return '0';
  return `${m[1] === '-' ? '-' : ''}${int || '0'}${frac ? `.${frac}` : ''}`;
}

const DECIMAL_KEYS = new Set([
  'customPrice',
  'quantity',
  'price',
  'triggerPrice',
]);

export function canonicalJson(value: unknown, key?: string): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') {
    return JSON.stringify(
      key && DECIMAL_KEYS.has(key) ? normalizeDecimal(value) : value,
    );
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v, k)}`)
    .join(',')}}`;
}

export function effectiveProOrderRequest(
  req: ProOrderRequest,
): Record<string, unknown> {
  const entry = req.entryTrigger;
  return {
    exchange: req.exchange,
    accountId: req.accountId,
    underlying: req.underlying,
    settle: req.settle,
    expiryTs: req.expiryTs,
    symbol: req.symbol,
    quantity: req.quantity,
    orderType: req.orderType ?? 'limit',
    timeInForce: entry ? undefined : (req.timeInForce ?? 'gtc'),
    priceOption: req.priceOption,
    customPrice: req.customPrice,
    ttlMinutes: effectiveTtlMinutes(req),
    templateId: req.templateId,
    closeAt: req.closeAt,
    cancelConflicts: req.cancelConflicts ?? false,
    entryTrigger: entry
      ? {
          source: entry.source,
          price: entry.price,
          execution: entry.execution ?? 'limit',
        }
      : undefined,
  };
}

export function proOrderDigestInput(req: ProOrderRequest): string {
  return canonicalJson(effectiveProOrderRequest(req));
}

export function perpOrderDigestInput(req: {
  exchange: string;
  accountId?: string | undefined;
  symbol: string;
  side: string;
  type: string;
  price?: string;
  quantity: string;
  timeInForce?: string;
  marginMode: string;
  leverage?: number;
  reduceOnly?: boolean;
  templateId?: string;
  ttlMinutes?: number;
}): string {
  return canonicalJson({
    kind: 'perp.order',
    exchange: req.exchange,
    accountId: req.accountId,
    symbol: req.symbol,
    side: req.side,
    type: req.type,
    price: req.type === 'limit' ? req.price : undefined,
    quantity: req.quantity,
    timeInForce: req.type === 'limit' ? (req.timeInForce ?? 'gtc') : undefined,
    marginMode: req.marginMode,
    leverage: req.leverage,
    reduceOnly: req.reduceOnly ?? false,
    templateId: req.templateId,
    ttlMinutes: req.type === 'limit' ? req.ttlMinutes : undefined,
  });
}

export function perpPlanOrderDigestInput(req: {
  exchange: string;
  accountId?: string | undefined;
  symbol: string;
  side: string;
  quantity: string;
  triggerPrice: string;
  triggerSource: string;
  execution: string;
  price?: string;
  marginMode: string;
  leverage?: number;
  reduceOnly?: boolean;
  templateId?: string;
}): string {
  return canonicalJson({
    kind: 'perp.plan',
    exchange: req.exchange,
    accountId: req.accountId,
    symbol: req.symbol,
    side: req.side,
    quantity: req.quantity,
    triggerPrice: req.triggerPrice,
    triggerSource: req.triggerSource,
    execution: req.execution,
    price: req.execution === 'limit' ? req.price : undefined,
    marginMode: req.marginMode,
    leverage: req.leverage,
    reduceOnly: req.reduceOnly ?? false,
    templateId: req.templateId,
  });
}

export function perpCloseDigestInput(req: {
  exchange: string;
  accountId?: string | undefined;
  symbol: string;
  positionSide?: string;
  marginMode?: string;
  execution: string;
  price?: string;
  quantity?: string;
}): string {
  return canonicalJson({
    kind: 'perp.close',
    exchange: req.exchange,
    accountId: req.accountId,
    symbol: req.symbol,
    positionSide: req.positionSide,
    marginMode: req.marginMode,
    execution: req.execution,
    price: req.execution === 'limit' ? req.price : undefined,
    quantity: req.quantity ?? null,
  });
}

export function perpTrailOrderDigestInput(req: {
  exchange: string;
  accountId?: string | undefined;
  symbol: string;
  kind?: string;
  positionSide?: string;
  marginMode?: string;
  quantity?: string;
  triggerSource: string;
  activationPrice?: string;
  hardStopPrice?: string;
  callback: { type: string; value: string };
  execution: string;
  limitOffsetPct?: string;
  limitOffsetAbs?: string;
}): string {
  return canonicalJson({
    kind: 'perp.trail',
    exchange: req.exchange,
    accountId: req.accountId,
    symbol: req.symbol,
    legKind: req.kind,
    positionSide: req.positionSide,
    marginMode: req.marginMode,
    quantity: req.quantity,
    triggerSource: req.triggerSource,
    activationPrice: req.activationPrice,
    hardStopPrice: req.hardStopPrice,
    callback: { type: req.callback.type, value: req.callback.value },
    execution: req.execution,
    limitOffsetPct: req.execution === 'limit' ? req.limitOffsetPct : undefined,
    limitOffsetAbs: req.execution === 'limit' ? req.limitOffsetAbs : undefined,
  });
}
