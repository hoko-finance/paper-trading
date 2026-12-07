import { cn } from '@hoko/ui';
import { Hint } from '@/components/hint';
import { InfoTip } from '@/components/stat-row';
import { t } from '@/i18n';
import {
  backstopArmedPrice,
  backstopStateText,
} from '@/lib/breakeven-backstop';
import { breakevenFloorExplain } from '@/lib/breakeven-floor-hint';
import { fmtPrice } from '@/lib/price-format';

type NoteLeg = { leg: 'takeProfit' | 'stopLoss'; triggerPrice: string };
type PlatformLeg = NoteLeg & {
  trailing?: boolean;
  effectiveTriggerPrice?: string;
  breakevenFloorPrice?: string;
};
export function fixedLegNoteText(
  leg: PlatformLeg,
  tick: string | undefined,
): { text: string; tip?: string } {
  if (!leg.effectiveTriggerPrice) {
    return { text: fmtPrice(leg.triggerPrice, tick) };
  }
  const floor = fmtPrice(leg.effectiveTriggerPrice, tick);
  const governs =
    leg.breakevenFloorPrice !== undefined &&
    leg.effectiveTriggerPrice === leg.breakevenFloorPrice &&
    leg.triggerPrice !== leg.breakevenFloorPrice;
  return {
    text: t('tpsl-floor-break-even-floor', { floor }),
    tip: governs
      ? breakevenFloorExplain(floor, fmtPrice(leg.triggerPrice, tick))
      : breakevenFloorExplain(floor),
  };
}

type BackstopLeg = { effectiveTriggerPrice?: string | undefined };

export function TpslNote({
  legs,
  platformLegs,
  planLegs,
  tick,
  className,
  emphasizeMissing = false,
  nested = false,
  awaitingCount = 0,
  backstops,
}: {
  legs: NoteLeg[] | undefined;
  platformLegs?: PlatformLeg[] | undefined;
  backstops?: BackstopLeg[] | undefined;
  planLegs?: NoteLeg[] | undefined;
  tick?: string | undefined;
  className?: string;
  nested?: boolean;
  emphasizeMissing?: boolean;
  awaitingCount?: number;
}) {
  const platform = platformLegs ?? [];
  const plan = planLegs ?? [];
  if (!legs && platform.length === 0 && plan.length === 0) return null;
  if ((legs?.length ?? 0) === 0 && platform.length === 0 && plan.length === 0) {
    return (
      <Hint
        nested={nested}
        text={t('tpsl-position-has-no-tp-sl-resting')}
        className={cn(
          'font-normal text-[10px]',
          emphasizeMissing ? 'text-warning' : 'text-faint',
          className,
        )}
      >
        {t('tpsl-no-tp-sl-set')}
        {awaitingCount > 0
          ? t('tpsl-count-more-take-effect-once-their', {
              count: awaitingCount,
            })
          : ''}
      </Hint>
    );
  }
  const floorTips: string[] = [];
  const price = (source: PlatformLeg[], leg: 'takeProfit' | 'stopLoss') => {
    const found = source.filter((l) => l.leg === leg);
    if (found.length === 0) return '—';
    if (found.length === 1) {
      const only = found[0];
      if (!only) return '—';
      const floor = only.effectiveTriggerPrice
        ? fmtPrice(only.effectiveTriggerPrice, tick)
        : undefined;
      if (only.trailing) {
        return t('tpsl-trailing-activates-v0-v1', {
          v0: fmtPrice(only.triggerPrice, tick),
          v1: floor ? t('tpsl-break-even-floor-floor', { floor }) : '',
        });
      }
      const fixed = fixedLegNoteText(only, tick);
      if (fixed.tip) floorTips.push(fixed.tip);
      return fixed.text;
    }
    const prices = found
      .map((l) =>
        Number(
          !l.trailing && l.effectiveTriggerPrice
            ? l.effectiveTriggerPrice
            : l.triggerPrice,
        ),
      )
      .sort((a, b) => a - b);
    const lo = prices[0];
    const hi = prices[prices.length - 1];
    const trailingMark = found.some((l) => l.trailing)
      ? t('tpsl-includes-trailing')
      : '';
    return t('tpsl-length-step-v1-v2-trailingmark', {
      length: found.length,
      v1: fmtPrice(String(lo), tick),
      v2: fmtPrice(String(hi), tick),
      trailingMark,
    });
  };
  const segments: string[] = [];
  if (legs?.length) {
    segments.push(
      t('tpsl-tp-v0-sl-v1', {
        v0: price(legs, 'takeProfit'),
        v1: price(legs, 'stopLoss'),
      }),
    );
  }
  if (platform.length) {
    segments.push(
      t('tpsl-hoko-tp-v0-sl-v1', {
        v0: price(platform, 'takeProfit'),
        v1: price(platform, 'stopLoss'),
      }),
    );
  }
  if (plan.length) {
    segments.push(
      t('tpsl-trigger-order-tp-v0-sl-v1', {
        v0: price(plan, 'takeProfit'),
        v1: price(plan, 'stopLoss'),
      }),
    );
  }
  for (const b of backstops ?? []) {
    const armed = backstopArmedPrice(b.effectiveTriggerPrice);
    segments.push(
      `${t('tpsl-breakeven-backstop')} ${backstopStateText(
        armed === undefined ? undefined : fmtPrice(armed, tick),
      )}`,
    );
  }
  if (awaitingCount > 0) {
    segments.push(
      t('tpsl-count-more-take-effect-once-their-orders', {
        count: awaitingCount,
      }),
    );
  }
  const title = platform.length
    ? t('tpsl-hoko-part-monitored-fired-hoko-none')
    : plan.length
      ? t('tpsl-trigger-order-part-rests-exchange-amend')
      : undefined;
  return (
    <span
      className={cn('font-normal text-[10px] text-faint', className)}
      {...(title ? { title } : {})}
    >
      {segments.join(' · ')}
      {floorTips.length ? (
        <InfoTip
          nested={nested}
          className='ml-0.5'
          text={
            <span className='flex flex-col gap-1'>
              {floorTips.map((tip) => (
                <span key={tip}>{tip}</span>
              ))}
            </span>
          }
        />
      ) : null}
    </span>
  );
}
