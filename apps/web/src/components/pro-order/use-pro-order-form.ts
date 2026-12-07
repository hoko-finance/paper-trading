import type {
  EntryTriggerSource,
  Order,
  ProOrderRequest,
  ProTimeInForce,
} from '@hoko/schemas';
import {
  CONDITIONAL_LIMIT_TTL_MINUTES,
  MARKET_LIMIT_DEFAULT_TTL_MINUTES,
} from '@hoko/schemas';
import { useMemo, useState } from 'react';
import { useZonedInputValue } from '@/hooks/use-zoned-input-value';
import type { MessageKey } from '@/i18n';
import { IS_PAPER_HOST } from '@/lib/paper-mode';
import { type TtlUnit, ttlToMinutes } from '@/lib/ttl';
import type { ProOrderTab } from './order-type-tabs';

export const PRICE_MODES = [
  'ask',
  'bid',
  'mark',
  'custom',
] as const satisfies readonly NonNullable<ProOrderRequest['priceOption']>[];
export type PriceMode = (typeof PRICE_MODES)[number];
export const PRICE_MODE_LABEL = {
  ask: 'order-best-ask',
  bid: 'order-best-bid',
  mark: 'order-mark-price',
  custom: 'order-custom',
} as const satisfies Record<PriceMode, MessageKey>;

export const PLAN_PRICE_MODES = [
  'ask',
  'bid',
  'mark',
] as const satisfies readonly PriceMode[];
export type PlanPriceMode = (typeof PLAN_PRICE_MODES)[number];

export function priceTakenAtTrigger(form: {
  isPlan: boolean;
  priceMode: PriceMode;
}): boolean {
  return form.isPlan && form.priceMode !== 'custom';
}

export const PRICE_INPUT_RE = /^\d*(\.\d{0,6})?$/;

export const normDecimal = (s: string) => {
  const trimmed = s.trim();
  if (!trimmed.includes('.')) return trimmed;
  return trimmed.replace(/0+$/, '').replace(/\.$/, '');
};

const DEFAULT_PRICE_MODE: PriceMode = 'ask';
const DEFAULT_TIF: Exclude<ProTimeInForce, 'gtc'> = 'postOnly';
const DEFAULT_TRIGGER_SOURCE: EntryTriggerSource = IS_PAPER_HOST
  ? 'premium'
  : 'index';

export function useProOrderForm(opts?: { onSwitchTab?: () => void }) {
  const [tab, setTab] = useState<ProOrderTab>('limit');
  const [priceMode, setPriceMode] = useState<PriceMode>(DEFAULT_PRICE_MODE);
  const [customPrice, setCustomPrice] = useState('');
  const [timeInForce, setTimeInForce] =
    useState<Exclude<ProTimeInForce, 'gtc'>>(DEFAULT_TIF);
  const [triggerSource, setTriggerSource] = useState<EntryTriggerSource>(
    DEFAULT_TRIGGER_SOURCE,
  );
  const [triggerPrice, setTriggerPrice] = useState('');
  const [closeAt, setCloseAt] = useZonedInputValue();
  const [ttlInput, setTtlInput] = useState('');
  const [ttlUnit, setTtlUnit] = useState<TtlUnit>('min');
  const [noTtl, setNoTtl] = useState(false);
  const [cancelConflicts, setCancelConflicts] = useState(false);

  const isMarket = tab === 'market';
  const isPlan = tab === 'plan';
  const isAdvanced = tab === 'advanced';
  const usesPriceOption = !isMarket;
  const usesTtl = !(isAdvanced && timeInForce !== 'postOnly');
  const usesCloseAt = !isPlan;

  const explicitTtl = usesTtl ? ttlToMinutes(ttlInput, ttlUnit) : undefined;
  const isMarketLimitPath = isMarket;
  const defaultTtlMinutes = isMarketLimitPath
    ? MARKET_LIMIT_DEFAULT_TTL_MINUTES
    : isPlan
      ? CONDITIONAL_LIMIT_TTL_MINUTES
      : undefined;
  const explicitNoTtl =
    usesTtl &&
    defaultTtlMinutes !== undefined &&
    noTtl &&
    explicitTtl === undefined;
  const effectiveTtlForDisplay = explicitNoTtl
    ? undefined
    : (explicitTtl ?? defaultTtlMinutes);

  const switchTab = (next: ProOrderTab) => {
    if (next === tab) return;
    setPriceMode(DEFAULT_PRICE_MODE);
    setCustomPrice('');
    setTimeInForce(DEFAULT_TIF);
    setTriggerSource(DEFAULT_TRIGGER_SOURCE);
    setTriggerPrice('');
    setCloseAt('');
    setTtlInput('');
    setTtlUnit('min');
    setNoTtl(false);
    setCancelConflicts(false);
    setTab(next);
    opts?.onSwitchTab?.();
  };

  const buildRequest = (ctx: {
    exchange: ProOrderRequest['exchange'];
    underlying: ProOrderRequest['underlying'];
    settle: ProOrderRequest['settle'];
    expiryTs: number;
    symbol: string;
    quantity: string;
    templateId?: string;
    closeAtTs?: number;
  }): ProOrderRequest => {
    return {
      exchange: ctx.exchange,
      underlying: ctx.underlying,
      settle: ctx.settle,
      expiryTs: ctx.expiryTs,
      symbol: ctx.symbol,
      quantity: ctx.quantity,
      orderType: isMarket ? 'market' : 'limit',
      ...(usesPriceOption
        ? {
            priceOption: priceMode,
            ...(priceMode === 'custom'
              ? { customPrice: normDecimal(customPrice) }
              : {}),
          }
        : {}),
      ...(isAdvanced ? { timeInForce } : {}),
      ...(usesTtl
        ? explicitTtl !== undefined
          ? { ttlMinutes: explicitTtl }
          : explicitNoTtl
            ? { ttlMinutes: null }
            : {}
        : {}),
      ...(ctx.templateId ? { templateId: ctx.templateId } : {}),
      ...(isPlan && Number(triggerPrice) > 0
        ? {
            entryTrigger: {
              source: triggerSource,
              price: normDecimal(triggerPrice),
              execution: 'limit' as const,
            },
          }
        : {}),
      ...(usesCloseAt && ctx.closeAtTs !== undefined
        ? { closeAt: ctx.closeAtTs }
        : {}),
      ...(cancelConflicts ? { cancelConflicts: true } : {}),
    };
  };

  return {
    tab,
    switchTab,
    isMarket,
    isPlan,
    isAdvanced,
    usesPriceOption,
    usesTtl,
    usesCloseAt,
    priceMode,
    setPriceMode,
    customPrice,
    setCustomPrice,
    timeInForce,
    setTimeInForce,
    triggerSource,
    setTriggerSource,
    triggerPrice,
    setTriggerPrice,
    closeAt,
    setCloseAt,
    ttlInput,
    setTtlInput,
    ttlUnit,
    setTtlUnit,
    noTtl,
    setNoTtl,
    isMarketLimitPath,
    defaultTtlMinutes,
    explicitTtl,
    explicitNoTtl,
    effectiveTtlForDisplay,
    cancelConflicts,
    setCancelConflicts,
    buildRequest,
  };
}

export function useSelfCrossOrders(
  openOrders: Order[] | undefined,
  symbol: string | undefined,
  buyPrice: number,
): Order[] {
  return useMemo(() => {
    if (!openOrders || !symbol || !(buyPrice > 0)) return [];
    return openOrders.filter(
      (o) =>
        o.ref.symbol === symbol &&
        o.side === 'sell' &&
        o.price !== undefined &&
        Number(o.price) <= buyPrice,
    );
  }, [openOrders, symbol, buyPrice]);
}
