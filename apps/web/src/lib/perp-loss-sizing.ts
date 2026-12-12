import {
  PERP_NEW_RULE_DEFAULTS,
  PERP_RULES_DEFAULT_TRIGGER_SOURCE,
  type PerpAdhocTemplateCreate,
  tpslAnchorPrice,
} from '@hoko/schemas';
import { t } from '../i18n';
import { floorToStep } from './grid';
import { triggerFromPct } from './position-tpsl-rules';
import { fmtPrice } from './price-format';

export function costPctStopPrice(args: {
  side: 'buy' | 'sell';
  anchor: number;
  leverage: number;
  costPct: number;
}): number | undefined {
  const { anchor, leverage, costPct } = args;
  if (!(anchor > 0) || !(leverage > 0) || !(costPct > 0)) return undefined;
  const px = Number(
    triggerFromPct(
      { entry: anchor, lev: leverage, qty: 0, long: args.side === 'buy' },
      'roi',
      String(-costPct),
      12,
    ),
  );
  return px > 0 ? px : undefined;
}

export function lossStopDistance(
  price: number,
  leverage: number,
  stopPct: number,
): number {
  const sl = costPctStopPrice({
    side: 'buy',
    anchor: price,
    leverage,
    costPct: stopPct,
  });
  return sl === undefined ? 0 : price - sl;
}

export function lossPerUnit(
  entry: number,
  stop: number,
  feeRate?: number,
): number {
  const move = Math.abs(entry - stop);
  if (!(move > 0)) return 0;
  const f = feeRate !== undefined && feeRate > 0 ? feeRate : 0;
  return move + (entry + stop) * f;
}

function unitLossPerUnit(
  price: number,
  leverage: number,
  stopPct: number,
  feeRate: number | undefined,
): number {
  const d = lossStopDistance(price, leverage, stopPct);
  return d > 0 ? lossPerUnit(price, price + d, feeRate) : 0;
}

export function perpQuantityForLoss(args: {
  loss: number;
  price: number;
  leverage: number;
  stopPct: number;
  feeRate?: number | undefined;
}): number {
  if (!(args.loss > 0)) return 0;
  const per = unitLossPerUnit(
    args.price,
    args.leverage,
    args.stopPct,
    args.feeRate,
  );
  return per > 0 ? args.loss / per : 0;
}

export function perpLossForQuantity(args: {
  quantity: number;
  price: number;
  leverage: number;
  stopPct: number;
  feeRate?: number | undefined;
}): number {
  if (!(args.quantity > 0)) return 0;
  return (
    args.quantity *
    unitLossPerUnit(args.price, args.leverage, args.stopPct, args.feeRate)
  );
}

const STOP_CHANGE_DP = 6;

export function lossStopChangePct(
  stopPct: number,
  leverage: number,
): string | undefined {
  if (!(stopPct > 0) || !(leverage > 0)) return undefined;
  const f = 10 ** STOP_CHANGE_DP;
  const v = Math.floor((stopPct / leverage) * f + 1e-9) / f;
  if (!(v > 0)) return undefined;
  return v.toFixed(STOP_CHANGE_DP).replace(/0+$/, '').replace(/\.$/, '');
}

export function lossTpChangePct(
  stopPct: number,
  leverage: number,
  rewardRisk: number,
): string | undefined {
  const sl = lossStopChangePct(stopPct, leverage);
  if (sl === undefined || !(rewardRisk > 0)) return undefined;
  const f = 10 ** STOP_CHANGE_DP;
  const v = Math.floor(Number(sl) * rewardRisk * f + 1e-6) / f;
  if (!(v > 0)) return undefined;
  return v.toFixed(STOP_CHANGE_DP).replace(/0+$/, '').replace(/\.$/, '');
}

export function lossStopTemplate(
  stopPct: number,
  leverage: number,
  rewardRisk: number,
): PerpAdhocTemplateCreate | undefined {
  const value = lossStopChangePct(stopPct, leverage);
  const tp = lossTpChangePct(stopPct, leverage, rewardRisk);
  if (value === undefined || tp === undefined) return undefined;
  return {
    rules: [
      {
        kind: 'fixed',
        side: 'sl',
        basis: 'change',
        value,
        ratio: '100',
        exec: PERP_NEW_RULE_DEFAULTS.sl.fixed.exec,
      },
      {
        kind: 'fixed',
        side: 'tp',
        basis: 'change',
        value: tp,
        ratio: '100',
        exec: PERP_NEW_RULE_DEFAULTS.tp.fixed.exec,
      },
    ],
    triggerPriceType: PERP_RULES_DEFAULT_TRIGGER_SOURCE,
    tpTriggerPriceType: PERP_NEW_RULE_DEFAULTS.tp.fixed.src,
    slTriggerPriceType: PERP_NEW_RULE_DEFAULTS.sl.fixed.src,
  };
}

export type LossLegsBlock = 'no-leverage' | 'tp-beyond-zero';

export function lossLegsBlock(args: {
  side: 'buy' | 'sell';
  stopPct: number;
  leverage: number;
  rewardRisk: number;
}): LossLegsBlock | undefined {
  const tp = lossTpChangePct(args.stopPct, args.leverage, args.rewardRisk);
  if (tp === undefined) return 'no-leverage';
  if (args.side === 'sell' && Number(tp) >= 100) return 'tp-beyond-zero';
  return undefined;
}

export function lossLegsBlockText(args: {
  side: 'buy' | 'sell';
  stopPct: number;
  leverage: number;
  rewardRisk: number;
}): string | undefined {
  const block = lossLegsBlock(args);
  if (block === undefined) return undefined;
  if (block === 'no-leverage') return t('perp-loss-no-leverage');
  return t('perp-loss-short-tp-beyond-zero-v0-v1-v2-v3', {
    v0: lossTpChangePct(args.stopPct, args.leverage, args.rewardRisk) ?? '',
    v1: `${args.stopPct}%`,
    v2: `${args.leverage}x`,
    v3: args.rewardRisk,
  });
}

export interface LossSideOutline {
  side: 'buy' | 'sell';
  stop: number | undefined;
  movePct: number | undefined;
  tp: number | undefined;
  tpMovePct: number | undefined;
}

export function lossSideOutline(args: {
  side: 'buy' | 'sell';
  price: number;
  leverage: number;
  stopPct: number;
  rewardRisk?: number;
}): LossSideOutline {
  const stop = costPctStopPrice({
    side: args.side,
    anchor: args.price,
    leverage: args.leverage,
    costPct: args.stopPct,
  });
  const rr = args.rewardRisk ?? 0;
  const tp =
    stop === undefined || !(rr > 0)
      ? undefined
      : args.price + (args.price - stop) * rr;
  const move = (px: number | undefined) =>
    px === undefined ? undefined : ((px - args.price) / args.price) * 100;
  return {
    side: args.side,
    stop,
    movePct: move(stop),
    tp: tp !== undefined && tp > 0 ? tp : undefined,
    tpMovePct: tp !== undefined && tp > 0 ? move(tp) : undefined,
  };
}

export function lossMoveText(movePct: number): string {
  return `${movePct > 0 ? '+' : '−'}${Math.abs(movePct).toFixed(2)}%`;
}

export function lossTpslRows(
  o: Pick<LossSideOutline, 'stop' | 'movePct' | 'tp' | 'tpMovePct'>,
  rewardRisk: number,
  tick: string | undefined,
): [string, string][] | undefined {
  if (
    o.stop === undefined ||
    o.movePct === undefined ||
    o.tp === undefined ||
    o.tpMovePct === undefined
  )
    return undefined;
  return [
    [
      t('perp-chart-sl'),
      t('perp-loss-sl-row-v0-v1', {
        v0: fmtPrice(o.stop, tick),
        v1: lossMoveText(o.movePct),
      }),
    ],
    [
      t('perp-chart-tp'),
      t('perp-loss-tp-row-v0-v1-v2', {
        v0: fmtPrice(o.tp, tick),
        v1: lossMoveText(o.tpMovePct),
        v2: rewardRisk,
      }),
    ],
  ];
}

export type OrderStopPlan =
  | { kind: 'loss-stop'; create: PerpAdhocTemplateCreate }
  | { kind: 'blocked' }
  | { kind: 'strategy'; templateId: string | undefined };

export function orderStopPlan(args: {
  unit: string;
  side: 'buy' | 'sell';
  templateId: string | undefined;
  stopPct: number;
  rewardRisk: number;
  leverage: number;
}): OrderStopPlan {
  if (args.unit !== 'loss')
    return { kind: 'strategy', templateId: args.templateId };
  if (lossLegsBlock(args)) return { kind: 'blocked' };
  const create = lossStopTemplate(args.stopPct, args.leverage, args.rewardRisk);
  return create ? { kind: 'loss-stop', create } : { kind: 'blocked' };
}

export interface LossPickLegs {
  anchor: number;
  stop: number;
  tp: number;
  slPct: number;
  create: PerpAdhocTemplateCreate;
}

export interface LossPick extends LossPickLegs {
  quantity: number;
}

interface LossPickOrder {
  side: 'buy' | 'sell';
  kind: 'limit' | 'stop' | 'stop-limit';
  price: number;
  limitPrice?: number;
  markPrice?: number;
  leverage: number;
  stopPct: number;
  rewardRisk: number;
}

export function lossPickLegs(args: LossPickOrder): LossPickLegs | undefined {
  const { side, kind, price } = args;
  if (!(price > 0) || lossLegsBlock(args)) return undefined;
  const anchor =
    kind === 'limit'
      ? tpslAnchorPrice(side, price, Number(args.markPrice) || 0)
      : tpslAnchorPrice(
          side,
          kind === 'stop-limit' ? args.limitPrice : undefined,
          price,
        );
  const create = lossStopTemplate(args.stopPct, args.leverage, args.rewardRisk);
  if (!create || !(anchor > 0)) return undefined;
  const slPct = Number(lossStopChangePct(args.stopPct, args.leverage));
  const tpPct = Number(
    lossTpChangePct(args.stopPct, args.leverage, args.rewardRisk),
  );
  const dir = side === 'buy' ? 1 : -1;
  if (!(slPct > 0)) return undefined;
  return {
    anchor,
    stop: anchor - (dir * anchor * slPct) / 100,
    tp: anchor + (dir * anchor * tpPct) / 100,
    slPct,
    create,
  };
}

export function lossPickPlan(
  args: LossPickOrder & {
    loss: number;
    lotSize: number;
    qtyDp: number;
    feeRate?: number | undefined;
  },
): LossPick | undefined {
  if (!(args.loss > 0)) return undefined;
  const legs = lossPickLegs(args);
  if (!legs) return undefined;
  const per = lossPerUnit(legs.anchor, legs.stop, args.feeRate);
  if (!(per > 0)) return undefined;
  const raw = args.loss / per;
  const quantity =
    args.lotSize > 0 ? floorToStep(raw, args.lotSize, args.qtyDp) : raw;
  return { ...legs, quantity: quantity > 0 ? quantity : 0 };
}

export function lossPickRows(
  legs: LossPickLegs,
  rewardRisk: number,
  tick: string | undefined,
): [string, string][] {
  const move = (px: number) => ((px - legs.anchor) / legs.anchor) * 100;
  return (
    lossTpslRows(
      {
        stop: legs.stop,
        movePct: move(legs.stop),
        tp: legs.tp,
        tpMovePct: move(legs.tp),
      },
      rewardRisk,
      tick,
    ) ?? []
  );
}
