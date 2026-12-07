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

export function describeFiring(f: FiredPriceAlert): FiringText {
  const level = fmtPrice(f.level);
  const line = f.alert.target.kind === 'line';
  const what =
    f.direction === 'up'
      ? t(line ? 'price-alert-crossed-up-line' : 'price-alert-crossed-up', {
          level,
        })
      : t(line ? 'price-alert-crossed-down-line' : 'price-alert-crossed-down', {
          level,
        });
  const out: FiringText = {
    title: t('price-alert-fired-title', { symbol: f.alert.symbol }),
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
