import {
  type ConditionalOrderView,
  ladderNextTarget,
  type PerpPanelPosition,
  perpBreakevenFeePct,
} from '@hoko/schemas';
import { t } from '@/i18n';
import { fmtPrice } from '@/lib/price-format';

export interface LadderPreview {
  rung: number;
  tpPrice: number;
  line: number;
  estimate: boolean;
}

export function ladderPreviewOf(
  p: Pick<PerpPanelPosition, 'side' | 'platformTpsl' | 'platformBackstops'>,
  platformSide: readonly ConditionalOrderView[] | undefined,
  opts: { feeRate?: number | undefined; tick?: string | undefined },
): LadderPreview | undefined {
  if (!platformSide) return undefined;
  const stopIds = new Set(
    (p.platformTpsl ?? [])
      .filter((l) => l.leg === 'stopLoss')
      .map((l) => l.conditionalId),
  );
  const backstopIds = new Set(
    (p.platformBackstops ?? []).map((b) => b.conditionalId),
  );
  const ladder = (v: ConditionalOrderView) =>
    v.breakevenMode === 'ladder' &&
    v.ladderRungs !== undefined &&
    v.ladderAnchorPrice !== undefined &&
    !v.trailing;
  const view =
    platformSide.find((v) => stopIds.has(v.id) && ladder(v)) ??
    platformSide.find((v) => backstopIds.has(v.id) && ladder(v));
  if (!view?.ladderRungs || !view.ladderAnchorPrice) return undefined;
  const anchor = Number(view.ladderAnchorPrice);
  if (!(anchor > 0)) return undefined;
  const favorableUp = p.side === 'long';
  const feePct = perpBreakevenFeePct({
    openRate: opts.feeRate,
    closeRate: opts.feeRate,
  });
  const tick = Number(opts.tick);
  const held = Number(view.trigger?.price ?? 0);
  const next = ladderNextTarget({
    rungs: view.ladderRungs.map((r) => ({
      price: Number(r.price),
      filled: r.filled,
    })),
    anchor,
    favorableUp,
    tick: tick > 0 ? tick : undefined,
    breakeven: anchor * (favorableUp ? 1 + feePct / 100 : 1 - feePct / 100),
    held: held > 0 ? held : 0,
  });
  if (!next) return undefined;
  const line = Number(next.line);
  if (held > 0 && line === held) return undefined;
  return {
    rung: next.rung,
    tpPrice: next.tpPrice,
    line,
    estimate: next.rung === 1,
  };
}

export const LADDER_NEXT_KEY_PREFIX = 'ladder-next:';

export function ladderPreviewText(
  next: LadderPreview,
  tick: string | undefined,
): string {
  const vars = {
    rung: next.rung,
    tp: fmtPrice(next.tpPrice, tick),
    line: fmtPrice(next.line, tick),
  };
  return next.estimate
    ? `${t('perp-chart-info-ladder-next-est-v', vars)} · ${t('perp-chart-ladder-next-est-hint')}`
    : t('perp-chart-info-ladder-next-v', vars);
}
