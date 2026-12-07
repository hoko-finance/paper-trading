import {
  type AnalyticsInput,
  type PaperAnalytics,
  paperAnalytics,
} from '@hoko/paper-exchange';
import {
  ensureWallet,
  readEpochFills,
  readEpochLedger,
  readEpochPositions,
  readEpochStopLossOrders,
  readEpochSummaries,
  readEquitySnapshots,
} from '@hoko/paper-venue';
import type { db as apiDb } from '../lib/db';

type Db = typeof apiDb;

export interface PaperEpochLine {
  epoch: number;
  startedAt: number;
  endedAt: number | null;
  startEquity: number;
  endEquity: number;
  current: boolean;
}

export interface PaperAnalyticsResult {
  epochs: PaperEpochLine[];
  analytics: PaperAnalytics;
}

export async function paperEpochAnalytics(
  db: Db,
  userId: string,
  opts: {
    epoch?: number;
    timeZone?: string;
    liveEquity: () => Promise<number>;
    now?: number;
  },
): Promise<PaperAnalyticsResult | null> {
  const wallet = await ensureWallet(db, userId);
  const epoch = opts.epoch ?? wallet.epoch;
  const summaries = await readEpochSummaries(db, wallet.id);
  const line = summaries.find((s) => s.epoch === epoch);
  if (!line || epoch > wallet.epoch) return null;

  const isCurrent = epoch === wallet.epoch;
  const live = isCurrent ? await opts.liveEquity() : undefined;
  const epochs: PaperEpochLine[] = summaries.map((s, i) => {
    const next = summaries[i + 1];
    const current = s.epoch === wallet.epoch;
    return {
      epoch: s.epoch,
      startedAt: s.startedAt.getTime(),
      endedAt: next ? next.startedAt.getTime() : null,
      startEquity: s.startBalance,
      endEquity: current && live !== undefined ? live : s.balance,
      current,
    };
  });

  const [ledger, fills, positions, snapshots, stops] = await Promise.all([
    readEpochLedger(db, wallet.id, epoch),
    readEpochFills(db, wallet.id, epoch),
    readEpochPositions(db, wallet.id, epoch),
    readEquitySnapshots(db, wallet.id, epoch),
    readEpochStopLossOrders(db, wallet.id, epoch),
  ]);

  const input: AnalyticsInput = {
    epoch,
    initialBalance: line.startBalance,
    startTs: line.startedAt.getTime(),
    ledger,
    fills: fills.map((f) => ({
      id: f.id,
      positionId: f.positionId,
      source: f.source,
      symbol: f.symbol,
      side: f.side,
      price: f.price,
      qty: f.qty,
      fee: f.fee,
      refMid: f.refMid,
      ts: f.ts.getTime(),
    })),
    positions: positions.flatMap((p) =>
      p.closeReason === 'expired'
        ? []
        : [
            {
              id: p.id,
              source: p.source,
              symbol: p.symbol,
              side: p.position.side,
              entryPrice: p.position.entryPrice,
              leverage: p.position.leverage,
              openedAt: p.openedAt.getTime(),
              closedAt: p.closedAt?.getTime() ?? null,
              closeReason: p.closeReason,
            },
          ],
    ),
    snapshots: snapshots.map((s) => ({ ts: s.ts, equity: s.equity })),
    stops: stops.flatMap((o) =>
      o.triggerPrice === null
        ? []
        : [
            {
              source: o.source,
              symbol: o.symbol,
              side: o.side,
              triggerPrice: o.triggerPrice,
              quantity: o.quantity,
              activeFrom: o.createdAt.getTime(),
              activeUntil: ['pending', 'open', 'partiallyFilled'].includes(
                o.status,
              )
                ? null
                : o.updatedAt.getTime(),
            },
          ],
    ),
    ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
    ...(live !== undefined
      ? { current: { ts: opts.now ?? Date.now(), equity: live } }
      : {}),
  };
  return { epochs, analytics: paperAnalytics(input) };
}
