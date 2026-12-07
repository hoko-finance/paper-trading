import { t } from '@/i18n';
import { fmtPrice } from '@/lib/price-format';
import type { FiredPriceAlert } from './runtime';

export interface FiringText {
  title: string;
  what: string;
  now: string;
  note?: string;
  late?: string;
}

function fmtSaved(decimal: string): string {
  const d = decimal.split('.')[1]?.length ?? 0;
  return fmtPrice(Number(decimal), d > 0 ? `0.${'0'.repeat(d - 1)}1` : '1');
}

function whatOf(f: FiredPriceAlert): string {
  const level = fmtPrice(f.level);
  const target = f.alert.target;
  const line = target.kind === 'line';
  if (target.kind === 'channel') {
    const bounds = {
      lower: fmtSaved(target.lower),
      upper: fmtSaved(target.upper),
    };
    const key = (
      {
        enterChannel: 'price-alert-fired-enter-channel',
        exitChannel: 'price-alert-fired-exit-channel',
        insideChannel: 'price-alert-fired-inside-channel',
        outsideChannel: 'price-alert-fired-outside-channel',
      } as const
    )[f.alert.condition as 'enterChannel'];
    if (key) return t(key, bounds);
  }
  if (f.alert.condition === 'above')
    return t(
      line ? 'price-alert-fired-above-line' : 'price-alert-fired-above',
      {
        level,
      },
    );
  if (f.alert.condition === 'below')
    return t(
      line ? 'price-alert-fired-below-line' : 'price-alert-fired-below',
      {
        level,
      },
    );
  return f.direction === 'up'
    ? t(line ? 'price-alert-crossed-up-line' : 'price-alert-crossed-up', {
        level,
      })
    : t(line ? 'price-alert-crossed-down-line' : 'price-alert-crossed-down', {
        level,
      });
}

export function describeFiring(f: FiredPriceAlert): FiringText {
  const what = whatOf(f);
  const out: FiringText = {
    title:
      f.alert.name ?? t('price-alert-fired-title', { symbol: f.alert.symbol }),
    what,
    now: t('price-alert-now', { price: fmtPrice(f.price) }),
  };
  if (f.alert.note) out.note = f.alert.note;
  if (f.late) out.late = t('price-alert-late');
  return out;
}

export function firingBody(text: FiringText): string {
  return [`${text.what} · ${text.now}`, text.note, text.late]
    .filter(Boolean)
    .join('\n');
}
