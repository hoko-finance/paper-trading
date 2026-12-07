import { canCancelAttachedPositionTpsl } from '@hoko/schemas';
import { t } from '@/i18n';
import { fmtLegShare, type ProtectionLegRef } from '@/lib/chart-overlays';
import {
  attachedPartnerOf,
  breakevenCarried,
  type ExistingLeg,
  type QtyGrid,
} from '@/lib/perp-protection-set';
import {
  type PositionCtx,
  type PositionRuleDraft,
  ruleQty,
} from '@/lib/position-tpsl-rules';

export type LegCancelPlan =
  | {
      kind: 'ok';
      removed: string[];
      drafts: PositionRuleDraft[];
      breakeven: boolean;
      pair: boolean;
      leavesNoStopLoss: boolean;
      breakevenDropped: boolean;
    }
  | { kind: 'not_found' }
  | { kind: 'blocked' };

export function existingIdOf(
  existing: Readonly<Record<string, ExistingLeg>>,
  leg: ProtectionLegRef,
): string | undefined {
  return Object.entries(existing).find(([, e]) => {
    if (e.side !== leg.side) return false;
    const o = e.origin;
    return o.carrier === 'exchange'
      ? leg.carrier === 'exchange' && o.orderId === leg.id
      : o.carrier === 'plan'
        ? leg.carrier === 'plan' && o.planOrderId === leg.id
        : leg.carrier === 'platform' && o.conditionalId === leg.id;
  })?.[0];
}

export function legCancellable(
  leg: ProtectionLegRef,
  exchange: string,
): boolean {
  return leg.carrier !== 'exchange' || canCancelAttachedPositionTpsl(exchange);
}

export function planLegCancel(args: {
  seed: {
    drafts: readonly PositionRuleDraft[];
    existing: Readonly<Record<string, ExistingLeg>>;
  };
  leg: ProtectionLegRef;
  exchange: string;
  breakevenOn: boolean;
  tpFilled: boolean;
  ctx: PositionCtx;
  grid: QtyGrid;
}): LegCancelPlan {
  if (!legCancellable(args.leg, args.exchange)) return { kind: 'blocked' };
  const id = existingIdOf(args.seed.existing, args.leg);
  if (id === undefined) return { kind: 'not_found' };
  const partner = attachedPartnerOf(args.seed.existing, id, args.exchange);
  const removed = partner ? [id, partner] : [id];
  const drafts = args.seed.drafts.filter((d) => !removed.includes(d.id));
  const was = breakevenCarried(
    args.breakevenOn,
    args.seed.drafts,
    args.ctx,
    args.grid,
    args.tpFilled,
  );
  const leavesNoStopLoss =
    args.seed.drafts.some((d) => removed.includes(d.id) && d.side === 'sl') &&
    !drafts.some((d) => d.side === 'sl');
  const breakeven =
    !leavesNoStopLoss &&
    breakevenCarried(
      args.breakevenOn,
      drafts,
      args.ctx,
      args.grid,
      args.tpFilled,
    );
  return {
    kind: 'ok',
    removed,
    drafts,
    breakeven,
    pair: partner !== undefined,
    leavesNoStopLoss,
    breakevenDropped: was && !breakeven,
  };
}

export function cancelCoverageNotes(args: {
  before: readonly PositionRuleDraft[];
  plan: Pick<Extract<LegCancelPlan, { kind: 'ok' }>, 'removed' | 'drafts'>;
  ctx: PositionCtx;
}): string[] {
  const { before, plan, ctx } = args;
  const touched = new Set(
    before.filter((d) => plan.removed.includes(d.id)).map((d) => d.side),
  );
  const notes: string[] = [];
  for (const side of ['tp', 'sl'] as const) {
    if (!touched.has(side)) continue;
    const rest = plan.drafts.filter((d) => d.side === side);
    if (rest.length === 0) {
      notes.push(
        t(
          side === 'tp'
            ? 'perp-chart-tpsl-left-no-tp'
            : 'perp-chart-tpsl-left-no-sl',
        ),
      );
      continue;
    }
    const share = uncoveredShare(rest, ctx);
    if (share === undefined) continue;
    notes.push(
      t(
        side === 'tp'
          ? 'perp-chart-tpsl-left-unprotected-tp'
          : 'perp-chart-tpsl-left-unprotected-sl',
        { pct: fmtLegShare(share) },
      ),
    );
  }
  return notes;
}

function uncoveredShare(
  rest: readonly PositionRuleDraft[],
  ctx: PositionCtx,
): number | undefined {
  if (!(ctx.qty > 0)) return undefined;
  let covered = 0;
  for (const d of rest) {
    const q = ruleQty(ctx, d);
    if (!(q > 0)) return undefined;
    covered += q;
  }
  const share = Math.round((1 - covered / ctx.qty) * 1e9) / 1e9;
  return fmtLegShare(share) === fmtLegShare(0) || share <= 0
    ? undefined
    : share;
}

export function cancelToastText(notes: readonly string[]): string {
  return [t('perp-protection-updated'), ...notes].join(
    t('perp-chart-tpsl-note-sep'),
  );
}
