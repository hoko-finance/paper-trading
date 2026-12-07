import { t } from '@/i18n';
import type { MarketEnv } from '@/lib/market-live';
import { FRESH_MS } from '@/stores/market';

export type WsStatus = 'connecting' | 'connected' | 'disconnected';
export type ConnectionTone = 'up' | 'warning' | 'down';

export const STALE_AFTER_MS = Math.max(
  FRESH_MS.ticker,
  FRESH_MS.option,
  FRESH_MS.book,
);

export function fmtElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return t('shell-feed-duration-sec', { n: sec });
  const min = Math.floor(sec / 60);
  if (min < 60) return t('shell-feed-duration-min', { n: min });
  return t('shell-feed-duration-hour', { n: Math.floor(min / 60) });
}

export interface MarketConnectionInput {
  status: WsStatus;
  downSince: number;
  connectedAt: number | undefined;
  lastPushAt: number | undefined;
  subscribed: number;
  now: number;
}

export interface MarketConnectionView {
  tone: ConnectionTone;
  label: string;
  detail?: string;
}

export function lastPushText(
  lastPushAt: number | undefined,
  now: number,
): string {
  return lastPushAt === undefined
    ? t('shell-feed-no-updates-yet')
    : t('shell-feed-last-update-ago', { dur: fmtElapsed(now - lastPushAt) });
}

export function marketConnectionView(
  input: MarketConnectionInput,
): MarketConnectionView {
  const { status, downSince, connectedAt, lastPushAt, subscribed, now } = input;
  const everConnected = connectedAt !== undefined;
  if (status === 'disconnected') {
    return {
      tone: 'down',
      label: t('shell-feed-disconnected-for', {
        dur: fmtElapsed(now - downSince),
      }),
      ...(lastPushAt !== undefined
        ? { detail: lastPushText(lastPushAt, now) }
        : {}),
    };
  }
  if (status === 'connecting') {
    return everConnected
      ? {
          tone: 'warning',
          label: t('shell-feed-reconnecting'),
          detail: t('shell-feed-disconnected-for', {
            dur: fmtElapsed(now - downSince),
          }),
        }
      : { tone: 'warning', label: t('shell-feed-connecting') };
  }
  const since = Math.max(lastPushAt ?? 0, connectedAt ?? 0);
  if (subscribed > 0 && now - since > STALE_AFTER_MS) {
    return {
      tone: 'warning',
      label: t('shell-feed-connected'),
      detail: lastPushText(lastPushAt, now),
    };
  }
  return { tone: 'up', label: t('shell-feed-connected') };
}

export interface FeedRow {
  exchange: string;
  env: MarketEnv;
  lastAt?: number;
}

export function groupFeeds(
  channels: readonly string[],
  channelAt: Readonly<Record<string, number>>,
): FeedRow[] {
  const rows = new Map<string, FeedRow>();
  for (const c of channels) {
    const [md, , exchange, env] = c.split(':');
    if (md !== 'md' || !exchange || (env !== 'live' && env !== 'demo')) {
      continue;
    }
    const key = `${exchange}:${env}`;
    const row = rows.get(key) ?? { exchange, env };
    const at = channelAt[c];
    if (at !== undefined && (row.lastAt === undefined || at > row.lastAt)) {
      row.lastAt = at;
    }
    rows.set(key, row);
  }
  return [...rows.values()].sort(
    (a, b) =>
      a.exchange.localeCompare(b.exchange) ||
      (a.env === b.env ? 0 : a.env === 'live' ? -1 : 1),
  );
}
