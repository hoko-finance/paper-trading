import {
  breakevenBackstopKeptBy,
  breakevenBackstopNeeded,
} from '@hoko/schemas';
import { t } from '../i18n';

export function backstopArmedPrice(
  price: string | undefined,
): string | undefined {
  return price !== undefined && Number(price) > 0 ? price : undefined;
}

export function armedLineOf(
  views: readonly { trigger?: { price?: string | undefined } | undefined }[],
): string | undefined {
  for (const v of views) {
    const at = backstopArmedPrice(v.trigger?.price);
    if (at) return at;
  }
  return undefined;
}

export function backstopPlanned(p: {
  breakeven: boolean;
  hasTakeProfit: boolean;
  stopCoverPct: number;
}): boolean {
  return breakevenBackstopNeeded({
    breakevenAfterTp: p.breakeven,
    hasTakeProfit: p.hasTakeProfit,
    stopCoverPct: p.stopCoverPct,
  });
}

export function ruleListBackstopPlanned(
  rules: readonly {
    side: 'tp' | 'sl';
    kind: string;
    ratio?: string;
  }[],
): boolean {
  const closing = rules.filter((r) => r.kind !== 'breakeven');
  return backstopPlanned({
    breakeven: rules.some((r) => r.kind === 'breakeven'),
    hasTakeProfit: closing.some((r) => r.side === 'tp'),
    stopCoverPct: closing
      .filter((r) => r.side === 'sl')
      .reduce((n, r) => {
        const v = Number(r.ratio);
        return n + (Number.isFinite(v) ? v : 0);
      }, 0),
  });
}

export function stopUncoveredText(p: {
  cover: number;
  left: number;
  backstop: boolean;
}): string {
  if (p.backstop && !(p.cover > 0)) {
    return t('tpsl-breakeven-no-stop-until-first-tp');
  }
  return p.backstop
    ? t('tpsl-stop-loss-uncovered-until-first-tp', { left: p.left })
    : t('tpsl-stop-loss-covers-only-cover-remaining', {
        cover: p.cover,
        left: p.left,
      });
}

export function backstopStateText(armedPriceText: string | undefined): string {
  return armedPriceText ?? t('tpsl-breakeven-backstop-dormant');
}

export function backstopFate(p: {
  backstops: readonly unknown[];
  armedAt: string | undefined;
  breakeven: boolean;
  hasTakeProfit: boolean;
  tpFilled: boolean;
  stopPcts: readonly number[];
  stopRemoved: boolean;
  writesLegs: boolean;
}):
  | { action: 'kept'; armedAt?: string }
  | { action: 'canceled' }
  | {
      action: 'placed';
      armsNow: boolean;
    }
  | undefined {
  const needed = backstopPlanned({
    breakeven: p.breakeven,
    hasTakeProfit: p.hasTakeProfit || p.tpFilled,
    stopCoverPct: p.stopPcts.reduce((n, x) => n + x, 0),
  });
  if (!p.backstops.length) {
    return needed ? { action: 'placed', armsNow: p.tpFilled } : undefined;
  }
  const kept =
    needed ||
    breakevenBackstopKeptBy({
      stops: p.stopPcts.map((x) => ({
        breakevenAfterTp: p.breakeven,
        ratioPct: String(x),
      })),
      stopRemoved: p.stopRemoved,
      breakevenOff: p.writesLegs && !p.breakeven,
      retired: () => !p.armedAt && !p.tpFilled && !p.hasTakeProfit,
    });
  return kept
    ? { action: 'kept', ...(p.armedAt ? { armedAt: p.armedAt } : {}) }
    : { action: 'canceled' };
}
