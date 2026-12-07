import type { Position, Ticker } from '@hoko/schemas';
import type { LiveEntry } from '@/stores/market';
import { parsePerpSymbol, pnlRatio } from './perp-format';

export const LIVE_MARK_MAX_AGE_MS = 30_000;

export interface PositionPnlView {
  markPrice: string | undefined;
  unrealizedPnl: number;
  ratio: number | undefined;
  live: boolean;
}

type PnlInput = Pick<
  Position,
  | 'ref'
  | 'side'
  | 'quantity'
  | 'entryPrice'
  | 'markPrice'
  | 'unrealizedPnl'
  | 'unrealizedPnlUsd'
  | 'unrealizedPnlRatio'
  | 'marginUsed'
>;

function snapshotView(p: PnlInput): PositionPnlView {
  return {
    markPrice: p.markPrice,
    unrealizedPnl: Number(p.unrealizedPnlUsd ?? p.unrealizedPnl),
    ratio: pnlRatio(p),
    live: false,
  };
}

export function isInversePerp(symbol: string): boolean {
  return parsePerpSymbol(symbol).quote === 'USD';
}

export function livePositionPnl(
  p: PnlInput,
  ticker: LiveEntry<Ticker> | undefined,
  now: number = Date.now(),
): PositionPnlView {
  if (ticker === undefined || now - ticker.at >= LIVE_MARK_MAX_AGE_MS) {
    return snapshotView(p);
  }
  if (isInversePerp(p.ref.symbol)) return snapshotView(p);
  const mark = Number(ticker.data.markPrice ?? '');
  const entry = Number(p.entryPrice);
  const qty = Number(p.quantity);
  if (!(mark > 0) || !(entry > 0) || !(qty > 0)) return snapshotView(p);
  const dir = p.side === 'long' ? 1 : -1;
  const pnl = (mark - entry) * qty * dir;
  const margin = Number(p.marginUsed);
  return {
    markPrice: ticker.data.markPrice,
    unrealizedPnl: pnl,
    ratio: margin > 0 ? pnl / margin : pnlRatio(p),
    live: true,
  };
}
