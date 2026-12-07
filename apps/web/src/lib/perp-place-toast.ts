import type { PerpOrderResult } from '@hoko/schemas';
import { toast } from 'react-toastify';
import { joinSep, t } from '@/i18n';
import { fmtSize } from '@/lib/perp-format';

export function toastPerpPlaced(
  r: PerpOrderResult,
  {
    side,
    reducing,
    base,
  }: {
    side: 'buy' | 'sell';
    reducing: boolean;
    base: string;
  },
): void {
  const head = t('perp-v0-v1-base-v3', {
    v0: reducing
      ? side === 'buy'
        ? t('perp-close-short')
        : t('perp-close-long')
      : side === 'buy'
        ? t('perp-open-long')
        : t('perp-open-short'),
    v1: fmtSize(r.quantity),
    base,
    v3: r.status === 'filled' ? t('perp-filled') : t('perp-submitted'),
  });
  const missing = r.tpsl?.attached.filter((l) => l.registered === false) ?? [];
  const platform = r.tpsl?.attached.some((l) => l.carrier === 'platform');
  const ttlNote =
    r.ttlMinutes && r.status !== 'filled'
      ? r.ttlMinutes % 60 === 0
        ? t('perp-cancelled-automatically-if-unfilled-after-v0', {
            v0: r.ttlMinutes / 60,
          })
        : t('perp-cancelled-automatically-if-unfilled-after-v0-min', {
            v0: r.ttlMinutes,
          })
      : '';
  if (missing.length) {
    toast.error(
      platform
        ? t('perp-head-but-hoko-side-protection-v1', {
            head,
            v1: missing
              .map((l) =>
                l.leg === 'takeProfit'
                  ? t('perp-take-profit')
                  : t('perp-stop-loss'),
              )
              .join(joinSep()),
          })
        : t('perp-head-but-exchange-did-not-register', {
            head,
            v1: missing
              .map((l) =>
                l.leg === 'takeProfit'
                  ? t('perp-take-profit')
                  : t('perp-stop-loss'),
              )
              .join(joinSep()),
          }),
    );
  } else {
    toast.success(
      `${head}${
        r.tpsl?.attached.length
          ? platform
            ? t('perp-tp-sl-monitored-fired-hoko-once')
            : t('perp-tp-sl-placed-together-order')
          : ''
      }${ttlNote}`,
    );
  }
}
