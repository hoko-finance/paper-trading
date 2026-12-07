import type { TodayPnlView } from '@hoko/schemas';
import { joinSep, t } from '../i18n';
import { fmtSignedUsd } from './perp-format';
import { fmtClock } from './time-format';

export interface TodayPnlDisplay {
  pnlUsd?: string;
  note?: string;
  tip?: string;
}

export function todayPnlDisplay(
  view: TodayPnlView | undefined,
): TodayPnlDisplay {
  if (!view) return {};
  if (view.status === 'no_baseline')
    return { note: t('positions-todays-baseline-not-captured-yet') };
  if (view.status === 'no_live') {
    return { note: t('positions-live-account-unavailable-not-calculated') };
  }
  const time = fmtClock(view.sinceTs);
  const net = view.transfers.known ? Number(view.transfers.netUsd) : undefined;
  const note = !view.transfers.known
    ? t('positions-since-time-todays-deposits-withdrawals-not', { time })
    : net !== undefined && net !== 0
      ? t('positions-since-time-adjusted-amount-net-transfers', {
          time,
          amount: fmtSignedUsd(net),
        })
      : t('positions-since-time', { time });
  const { added, removed, failed } = view.excluded;
  const tips = [
    added > 0
      ? t('positions-added-account-linked-today-not-included', { added })
      : null,
    removed > 0
      ? t('positions-removed-account-unlinked-today-not-included', { removed })
      : null,
    failed > 0
      ? t('positions-missing-account-unavailable-not-included', {
          missing: failed,
        })
      : null,
  ].filter((v): v is string => v !== null);
  return {
    pnlUsd: view.pnlUsd,
    note,
    ...(tips.length ? { tip: tips.join(joinSep()) } : {}),
  };
}
