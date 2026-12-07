import {
  type AdverseMove,
  adverseMoveFor,
  crossLiquidationPrice,
  isolatedLiquidationPrice,
  isPaperTriggerSource,
  type ReplayLevel,
} from '@hoko/paper-exchange';
import { type PaperSource, paperInstrumentKey } from '@hoko/paper-venue';
import {
  isPendingTrigger,
  isRestingLimit,
  triggerDirectionOf,
  type WalletView,
} from './decide';

export type ReplayAction = 'fill' | 'trigger' | 'liquidate';

export interface ReplayPlan {
  trade: ReplayLevel[];
  mark: ReplayLevel[];
  actions: Map<string, ReplayAction>;
  adverse: AdverseMove;
}

export function liquidationLevelId(positionId: string): string {
  return `liq:${positionId}`;
}

export function replayPlan(
  view: WalletView,
  source: PaperSource,
  symbol: string,
  currentMarks: ReadonlyMap<string, number>,
): ReplayPlan {
  const plan: ReplayPlan = {
    trade: [],
    mark: [],
    actions: new Map(),
    adverse: 'down',
  };
  const on = <T extends { source: PaperSource; symbol: string }>(x: T) =>
    x.source === source && x.symbol === symbol;

  for (const o of view.orders) {
    if (!on(o)) continue;
    if (isRestingLimit(o)) {
      plan.trade.push({
        id: o.id,
        price: o.price as number,
        direction: o.side === 'buy' ? 'fall' : 'rise',
        kind: 'limit',
      });
      plan.actions.set(o.id, 'fill');
      continue;
    }
    if (!isPendingTrigger(o)) continue;
    const direction = triggerDirectionOf(o);
    const src = o.triggerSource;
    if (!direction || !src || !isPaperTriggerSource(src)) continue;
    (src === 'mark' ? plan.mark : plan.trade).push({
      id: o.id,
      price: o.triggerPrice as number,
      direction,
      kind: 'trigger',
    });
    plan.actions.set(o.id, 'trigger');
  }

  const isolatedMargin = view.positions.reduce(
    (s, p) =>
      s +
      (p.position.marginMode === 'isolated' ? p.position.isolatedMargin : 0),
    0,
  );
  for (const p of view.positions) {
    if (!on(p)) continue;
    plan.adverse = adverseMoveFor(p.position.side);
    const price =
      p.position.marginMode === 'isolated'
        ? isolatedLiquidationPrice(p.position)
        : crossLiquidationPrice({
            position: p.position,
            crossWallet: view.balance - isolatedMargin,
            others: view.positions
              .filter((q) => q.id !== p.id)
              .map((q) => ({
                position: q.position,
                markPrice:
                  currentMarks.get(paperInstrumentKey(q.source, q.symbol)) ??
                  q.position.entryPrice,
              })),
          });
    if (price === null || !(price > 0)) continue;
    const id = liquidationLevelId(p.id);
    plan.mark.push({
      id,
      price,
      direction: p.position.side === 'long' ? 'fall' : 'rise',
      kind: 'trigger',
    });
    plan.actions.set(id, 'liquidate');
  }
  return plan;
}
