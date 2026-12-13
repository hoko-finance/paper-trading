import { schema } from '@hoko/db';
import {
  breakevenFloorOnGrid,
  breakevenTriggerPrice,
  type ConditionalState,
  type ConditionalTriggerSource,
  groupHeldFloor,
  isBreakevenBackstop,
  isPerpTriggerSource,
  isPremiumAxisSource,
  ladderRungsOf,
  ladderTarget,
  legFavorableUp,
  lotsOpenFeeRate,
  PERP_BREAKEVEN_FEE_BUFFER_PCT,
  perpBreakevenFeePct,
  perpBreakevenHold,
  type TriggerLineSpec,
  type TriggerLineState,
  withHeldFloor,
} from '@hoko/schemas';
import { breakevenLotsOpenRate, closedSoFarForLegs } from '@hoko/tpsl-domain';
import { and, asc, eq, gt, inArray, isNotNull, or, sql } from 'drizzle-orm';
import {
  type AccountRow,
  ownedAccount,
  privateClientFor,
} from '../lib/clients';
import { db } from '../lib/db';
import { errMsg, withTimeout } from '../lib/util';
import type { ConditionalRow } from './executor';
import { marketProfileOf } from './market-profile';

const { conditionalOrders } = schema;

export {
  breakevenFloorOnGrid,
  groupHeldFloor,
  lotsOpenFeeRate,
  PERP_BREAKEVEN_FEE_BUFFER_PCT,
  perpBreakevenFeePct,
  withHeldFloor,
};

export function roleTag(row: { spec: unknown }): string {
  return isBreakevenBackstop(row.spec) ? ' role=backstop' : '';
}

export const BREAKEVEN_SWEEP_BATCH = 500;

export interface SweepCandidate {
  id: string;
  groupId: string | null;
  state: ConditionalState | null;
}

export function nextSweepCursor(
  page: readonly { id: string }[],
  batch: number,
): string | undefined {
  return page.length < batch ? undefined : page[page.length - 1]?.id;
}

const BREAKEVEN_AFTER_TP_KEY = 'breakevenAfterTp' satisfies keyof Extract<
  ConditionalRow['spec'],
  { kind: 'sl' }
>;
const BREAKEVEN_MODE_KEY = 'breakevenMode' satisfies keyof Extract<
  ConditionalRow['spec'],
  { kind: 'sl' }
>;

export function isLadderLeg(row: {
  marketType: string;
  spec: ConditionalRow['spec'];
}): boolean {
  return (
    row.marketType === 'perp' &&
    row.spec.kind === 'sl' &&
    row.spec.breakevenAfterTp === true &&
    row.spec.breakevenMode === 'ladder'
  );
}

export { ladderRungsOf };

export function appliedLadderRung(
  state: { breakevenApplied?: boolean; ladderRungApplied?: number } | null,
): number {
  return state?.ladderRungApplied ?? (state?.breakevenApplied ? 1 : 0);
}

export function dueLadderRung(args: {
  rungs: readonly { price: number; filled: boolean }[];
  anchor: number;
  favorableUp: boolean;
  tpFilledMarker: boolean;
}): number {
  const t = ladderTarget({
    rungs: args.rungs,
    anchor: args.anchor,
    favorableUp: args.favorableUp,
    tick: undefined,
    breakeven: 0,
  });
  return t?.rung ?? (args.tpFilledMarker ? 1 : 0);
}

export const OPTION_FEE_PREMIUM_CAP_PCT: Readonly<Record<string, number>> = {
  okx: 7,
  deribit: 12.5,
};
const OPTION_FEE_PREMIUM_CAP_FALLBACK_PCT = 12.5;
export function optionFeePremiumCapPct(exchange: string): number {
  return (
    OPTION_FEE_PREMIUM_CAP_PCT[exchange] ?? OPTION_FEE_PREMIUM_CAP_FALLBACK_PCT
  );
}

export function optionBreakevenFeePct(args: {
  openRate?: number | undefined;
  capPct: number;
}): number {
  const r = args.openRate;
  const side =
    r !== undefined && Number.isFinite(r) && r > 0 && r < 1
      ? r
      : args.capPct / 100;
  return ((1 + side) / (1 - side) - 1) * 100;
}

export function optionPremiumCcys(symbol: string): readonly string[] {
  const [base, quote] = (symbol.split('-')[0] ?? '').split('_');
  if (!base) return [];
  return quote ? ['USD', 'USDC'] : [base];
}

export function optionBreakevenTrigger(args: {
  anchor: number;
  currentTrigger: number;
  feePct: number;
  price: number | undefined;
}): { price: number; clamped: boolean; provisional: boolean } {
  const full = breakevenTriggerPrice(
    args.anchor,
    args.currentTrigger,
    args.feePct,
  );
  if (args.price !== undefined && args.price > full) {
    return { price: full, clamped: false, provisional: false };
  }
  return {
    price: Math.max(args.anchor, args.currentTrigger),
    clamped: true,
    provisional: args.price === undefined,
  };
}

export function ratchetPreviousFloor(
  spec: TriggerLineSpec,
  state: TriggerLineState,
): number {
  if (spec.trailing) return 0;
  if (state.breakevenFloor !== undefined) {
    const floor = Number(state.breakevenFloor);
    return floor > 0 ? floor : 0;
  }
  return 0;
}

export function breakevenSettled(
  state:
    | { breakevenApplied?: boolean; breakevenProvisional?: boolean }
    | null
    | undefined,
): boolean {
  return (
    state?.breakevenApplied === true && state.breakevenProvisional !== true
  );
}

export type BreakevenLotBasis =
  | { by: 'lot'; lotId: string }
  | { by: 'order'; orderId: string }
  | {
      by: 'position';
      marketType: 'option' | 'perp';
      exchangeAccountId: string;
      symbol: string;
      side: 'long' | 'short';
      marginMode?: 'cross' | 'isolated';
    };

export function breakevenLotBasis(
  row: Pick<
    ConditionalRow,
    'spec' | 'sourceOrderId' | 'exchangeAccountId' | 'symbol' | 'marketType'
  >,
): BreakevenLotBasis | undefined {
  const spec = row.spec;
  if (spec.kind !== 'tp' && spec.kind !== 'sl') return undefined;
  if (spec.baseLotId) return { by: 'lot', lotId: spec.baseLotId };
  if (row.sourceOrderId) return { by: 'order', orderId: row.sourceOrderId };
  const profile = marketProfileOf(row);
  const side = profile.positionLotSide(row);
  if (!side) return undefined;
  return {
    by: 'position',
    marketType: profile.marketType,
    exchangeAccountId: row.exchangeAccountId,
    symbol: row.symbol,
    side,
    ...(spec.marginMode ? { marginMode: spec.marginMode } : {}),
  };
}

const TAKER_FEE_CACHE_MS = 60 * 60_000;
const TAKER_FEE_TIMEOUT_MS = 5_000;

export function isFillAxisSource(source: string | undefined): boolean {
  return (
    isPremiumAxisSource(source) ||
    isPerpTriggerSource(source as ConditionalTriggerSource | undefined)
  );
}

export function breakevenDueGroups(args: {
  pendingSl: readonly {
    groupId: string | null;
    state: ConditionalState | null;
  }[];
  tpRows: readonly { id: string; groupId: string | null }[];
  closedByTp: ReadonlyMap<string, number>;
}): { groupId: string; by: string }[] {
  const out: { groupId: string; by: string }[] = [];
  const done = new Set<string>();
  for (const tp of args.tpRows) {
    if (!tp.groupId || done.has(tp.groupId)) continue;
    if (!((args.closedByTp.get(tp.id) ?? 0) > 0)) continue;
    done.add(tp.groupId);
    out.push({ groupId: tp.groupId, by: tp.id });
  }
  for (const sl of args.pendingSl) {
    if (!sl.groupId || done.has(sl.groupId)) continue;
    if (sl.state?.breakevenTpFilled !== true) continue;
    done.add(sl.groupId);
    out.push({ groupId: sl.groupId, by: 'carried' });
  }
  return out;
}

export function conditionalStateBasis(
  memory: { revision: number; state: ConditionalState } | undefined,
  row: { revision: number; state: ConditionalState | null },
): ConditionalState {
  const base =
    memory && memory.revision === row.revision ? memory.state : row.state;
  return { ...(base ?? {}) };
}

export interface BreakevenLeg {
  row: ConditionalRow;
  state: ConditionalState;
}

export interface BreakevenDeps<T extends BreakevenLeg> {
  accountsFor(ids: string[]): Promise<Map<string, AccountRow>>;
  currentPrice(t: T, account: AccountRow): number | undefined;
  perpTick(
    row: ConditionalRow,
    account: AccountRow,
  ): Promise<number | undefined>;
  isStopping(): boolean;
}

export class BreakevenRatchet<T extends BreakevenLeg> {
  private breakevenSweeping = false;
  private sweepCursor: string | undefined;
  private readonly takerFeeCache = new Map<
    string,
    { rate: number; exp: number }
  >();

  constructor(
    private readonly tracked: ReadonlyMap<string, T>,
    private readonly deps: BreakevenDeps<T>,
  ) {}

  async breakevenSweep(): Promise<void> {
    if (this.breakevenSweeping || this.deps.isStopping()) return;
    this.breakevenSweeping = true;
    try {
      const pendingSl = await this.sweepCandidates(
        this.sweepCursor,
        BREAKEVEN_SWEEP_BATCH,
      );
      this.sweepCursor = nextSweepCursor(pendingSl, BREAKEVEN_SWEEP_BATCH);
      const groupIds = [
        ...new Set(
          pendingSl
            .map((r) => r.groupId)
            .filter((g): g is string => g !== null),
        ),
      ];
      if (groupIds.length === 0) return;

      const tpRows = await db.query.conditionalOrders.findMany({
        where: and(
          inArray(conditionalOrders.groupId, groupIds),
          eq(conditionalOrders.kind, 'tp'),
        ),
        columns: { id: true, groupId: true },
      });
      const closedByTp = await closedSoFarForLegs(
        db,
        tpRows.map((r) => r.id),
      );

      for (const due of breakevenDueGroups({ pendingSl, tpRows, closedByTp })) {
        await this.applyBreakeven(due.groupId, due.by).catch((e) => {
          console.warn(
            `[monitor] breakeven sweep apply failed group=${due.groupId} by=${due.by}: ${errMsg(e)}`,
          );
        });
      }
    } finally {
      this.breakevenSweeping = false;
    }
  }

  async sweepCandidates(
    after: string | undefined,
    limit: number,
  ): Promise<SweepCandidate[]> {
    return db.query.conditionalOrders.findMany({
      where: and(
        inArray(conditionalOrders.marketType, ['option', 'perp']),
        eq(conditionalOrders.kind, 'sl'),
        inArray(conditionalOrders.status, ['pending', 'active']),
        isNotNull(conditionalOrders.groupId),
        sql`${conditionalOrders.spec}->>${sql.raw(`'${BREAKEVEN_AFTER_TP_KEY}'`)} = 'true'`,
        or(
          sql`coalesce(${conditionalOrders.state}->>'breakevenApplied', 'false') <> 'true'`,
          sql`${conditionalOrders.state}->>'breakevenProvisional' = 'true'`,
          sql`${conditionalOrders.spec}->>${sql.raw(`'${BREAKEVEN_MODE_KEY}'`)} = 'ladder'`,
        ),
        ...(after ? [gt(conditionalOrders.id, after)] : []),
      ),
      columns: { id: true, groupId: true, state: true },
      orderBy: asc(conditionalOrders.id),
      limit,
    });
  }

  private async groupLadderRungs(
    groupId: string,
    slRows: readonly { state: ConditionalState | null }[],
  ): Promise<{ price: number; filled: boolean }[]> {
    const tpRows = await db.query.conditionalOrders.findMany({
      where: and(
        eq(conditionalOrders.groupId, groupId),
        eq(conditionalOrders.kind, 'tp'),
      ),
      columns: { id: true, spec: true, state: true },
    });
    const closedByTp = await closedSoFarForLegs(
      db,
      tpRows.map((r) => r.id),
    );
    return ladderRungsOf({
      tpRows,
      closedByTp,
      carried: [...slRows, ...tpRows].map((r) => r.state?.ladderFilledRungs),
    });
  }

  private async perpBreakevenFee(sl: ConditionalRow): Promise<number> {
    const openRate = await this.lotsOpenRate(sl, sl.symbol.split('-')[1] ?? '');
    const closeRate = await this.takerFeeRate(sl);
    const pct = perpBreakevenFeePct({ openRate, closeRate });
    console.log(
      `[audit] breakeven fee sl=${sl.id} open=${openRate ?? 'fallback'} close=${closeRate ?? 'fallback'} roundTripPct=${pct}`,
    );
    return pct;
  }

  private async optionBreakevenFee(sl: ConditionalRow): Promise<number> {
    const openRate = await this.lotsOpenRate(sl, optionPremiumCcys(sl.symbol));
    const capPct = optionFeePremiumCapPct(sl.exchange);
    const pct = optionBreakevenFeePct({ openRate, capPct });
    console.log(
      `[audit] option breakeven fee sl=${sl.id} open=${openRate ?? `fallback(cap ${capPct}%)`} roundTripPct=${pct}`,
    );
    return pct;
  }

  private async lotsOpenRate(
    sl: ConditionalRow,
    ccys: string | readonly string[],
  ): Promise<number | undefined> {
    try {
      const basis = breakevenLotBasis(sl);
      return basis ? await breakevenLotsOpenRate(db, basis, ccys) : undefined;
    } catch (e) {
      console.warn(
        `[monitor] breakeven open fee read failed sl=${sl.id}: ${errMsg(e)}`,
      );
      return undefined;
    }
  }

  private async optionBreakevenMarkPrice(
    sl: ConditionalRow,
  ): Promise<number | undefined> {
    return this.legCurrentPrice(sl);
  }

  private async legCurrentPrice(
    sl: ConditionalRow,
  ): Promise<number | undefined> {
    try {
      const t = this.tracked.get(sl.id);
      if (!t) return undefined;
      const account = ownedAccount(
        (await this.deps.accountsFor([sl.exchangeAccountId])).get(
          sl.exchangeAccountId,
        ),
        sl,
      );
      return account ? this.deps.currentPrice(t, account) : undefined;
    } catch (e) {
      console.warn(
        `[monitor] option breakeven price read failed sl=${sl.id}: ${errMsg(e)}`,
      );
      return undefined;
    }
  }

  async contractTick(row: ConditionalRow): Promise<number | undefined> {
    if (!marketProfileOf(row).reanchorAlignsToContractTick) return undefined;
    const account = (await this.deps.accountsFor([row.exchangeAccountId])).get(
      row.exchangeAccountId,
    );
    return account ? this.deps.perpTick(row, account) : undefined;
  }

  private async takerFeeRate(sl: ConditionalRow): Promise<number | undefined> {
    const key = `${sl.exchangeAccountId}:${sl.symbol}`;
    const hit = this.takerFeeCache.get(key);
    if (hit && hit.exp > Date.now()) return hit.rate;
    let client: ReturnType<typeof privateClientFor> | undefined;
    try {
      const account = ownedAccount(
        (await this.deps.accountsFor([sl.exchangeAccountId])).get(
          sl.exchangeAccountId,
        ),
        sl,
      );
      if (!account) return undefined;
      client = privateClientFor(account);
      if (!client.getTakerFeeRate) return undefined;
      const rate = await withTimeout(
        client.getTakerFeeRate({
          exchange: account.exchange,
          marketType: 'perp',
          symbol: sl.symbol,
        }),
        TAKER_FEE_TIMEOUT_MS,
      );
      if (rate !== undefined) {
        this.takerFeeCache.set(key, {
          rate,
          exp: Date.now() + TAKER_FEE_CACHE_MS,
        });
      }
      return rate;
    } catch (e) {
      console.warn(
        `[monitor] taker fee read failed sl=${sl.id} account=${sl.exchangeAccountId}: ${errMsg(e)}`,
      );
      return undefined;
    } finally {
      await client?.close().catch(() => {});
    }
  }

  async applyBreakeven(groupId: string | null, by: string): Promise<void> {
    if (!groupId) return;
    const slRows = await db.query.conditionalOrders.findMany({
      where: and(
        eq(conditionalOrders.groupId, groupId),
        eq(conditionalOrders.kind, 'sl'),
        inArray(conditionalOrders.status, ['pending', 'active']),
      ),
    });
    const heldRows: { id: string; spec: unknown; state: unknown }[] =
      slRows.map((r) => ({ id: r.id, spec: r.spec, state: r.state }));
    const rungs = slRows.some(isLadderLeg)
      ? await this.groupLadderRungs(groupId, slRows)
      : [];
    const dueRung = (row: {
      marketType: string;
      spec: ConditionalRow['spec'];
      state: ConditionalState | null;
    }): number =>
      isLadderLeg(row) && row.spec.kind === 'sl'
        ? dueLadderRung({
            rungs,
            anchor: Number(row.spec.anchorPremium),
            favorableUp: legFavorableUp(row.spec),
            tpFilledMarker:
              by === 'carried' || row.state?.breakevenTpFilled === true,
          })
        : 0;
    for (const stale of slRows) {
      const spec0 = stale.spec;
      if (spec0.kind !== 'sl' || !spec0.breakevenAfterTp) continue;
      if (spec0.trigger && !isFillAxisSource(spec0.trigger.source)) continue;
      const tracked0 = this.tracked.get(stale.id);
      const basis0 = conditionalStateBasis(
        tracked0 && {
          revision: tracked0.row.revision,
          state: tracked0.state,
        },
        stale,
      );
      if (
        breakevenSettled(basis0) &&
        dueRung(stale) <= appliedLadderRung(basis0)
      ) {
        continue;
      }
      const profile = marketProfileOf(stale);
      const { feePct: fee, crossCheckPrice: optionPrice } =
        await profile.breakevenInputs(
          {
            perpBreakevenFee: (r) => this.perpBreakevenFee(r),
            optionBreakevenFee: (r) => this.optionBreakevenFee(r),
            optionBreakevenMarkPrice: (r) => this.optionBreakevenMarkPrice(r),
          },
          stale,
        );
      const tick = await this.contractTick(stale);
      const favorableUp0 = legFavorableUp(spec0);
      const perpPrice =
        !profile.breakevenClampsToEntry &&
        !spec0.trailing &&
        withHeldFloor(
          ratchetPreviousFloor(spec0, stale.state ?? {}),
          groupHeldFloor(heldRows, favorableUp0),
          favorableUp0,
        ) > 0
          ? await this.legCurrentPrice(stale)
          : undefined;
      const sl = await db.query.conditionalOrders.findFirst({
        where: eq(conditionalOrders.id, stale.id),
      });
      if (!sl || (sl.status !== 'pending' && sl.status !== 'active')) continue;
      const spec = sl.spec;
      if (spec.kind !== 'sl') continue;
      const t = this.tracked.get(sl.id);
      const state = conditionalStateBasis(
        t && { revision: t.row.revision, state: t.state },
        sl,
      );
      const rungDue = dueRung({ ...sl, spec });
      const ladder = rungDue > 0;
      if (breakevenSettled(state) && rungDue <= appliedLadderRung(state))
        continue;
      if (
        state.breakevenProvisional &&
        (profile.breakevenClampsToEntry ? optionPrice : perpPrice) === undefined
      ) {
        continue;
      }
      const anchor = Number(spec.anchorPremium);
      const favorableUp = legFavorableUp(spec);
      const current = spec.trailing
        ? ratchetPreviousFloor(spec, state)
        : withHeldFloor(
            ratchetPreviousFloor(spec, state),
            groupHeldFloor(heldRows, favorableUp),
            favorableUp,
          );
      const option = !profile.breakevenClampsToEntry
        ? undefined
        : optionBreakevenTrigger({
            anchor,
            currentTrigger: current,
            feePct: fee,
            price: optionPrice,
          });
      const ladderAt = ladder
        ? ladderTarget({
            rungs,
            anchor,
            favorableUp,
            tick,
            breakeven: breakevenTriggerPrice(anchor, 0, fee, favorableUp),
          })
        : undefined;
      const next =
        option?.price ??
        (ladderAt && ladderAt.rung >= 2
          ? withHeldFloor(current, ladderAt.line, favorableUp)
          : breakevenTriggerPrice(anchor, current, fee, favorableUp));
      if (option?.clamped) {
        console.log(
          `[audit] option breakeven clamped to entry sl=${sl.id} anchor=${anchor} feePct=${fee} price=${optionPrice ?? 'unknown'}${option.provisional ? ' (provisional, sweep retries)' : ''}`,
        );
      }
      const hold =
        !profile.breakevenClampsToEntry &&
        !spec.trailing &&
        perpBreakevenHold({ current, next, price: perpPrice, favorableUp });
      if (hold) {
        const held = breakevenFloorOnGrid(current, favorableUp, tick);
        if (
          state.breakevenApplied === true &&
          state.breakevenProvisional === true &&
          state.breakevenFloor === held
        ) {
          continue;
        }
        console.log(
          `[audit] breakeven held sl=${sl.id}${roleTag(sl)} by=${by} line ${current} kept, ${next} would cross price=${perpPrice ?? 'unknown'} (provisional, sweep retries)`,
        );
      }
      state.breakevenApplied = true;
      if (ladder && !hold) state.ladderRungApplied = rungDue;
      state.breakevenProvisional =
        hold || option?.provisional ? true : undefined;
      state.breakevenFloor = breakevenFloorOnGrid(
        hold ? current : next,
        favorableUp,
        tick,
      );
      const [bumped] = await db
        .update(conditionalOrders)
        .set({
          state,
          revision: sl.revision + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(conditionalOrders.id, sl.id),
            eq(conditionalOrders.revision, sl.revision),
          ),
        )
        .returning({ revision: conditionalOrders.revision });
      if (!bumped) {
        console.warn(
          `[monitor] breakeven skipped (revision moved) sl=${sl.id} by=${by}`,
        );
        continue;
      }
      if (t) {
        t.state = state;
        t.row = { ...t.row, revision: bumped.revision };
      }
      const held = heldRows.find((r) => r.id === sl.id);
      if (held) held.state = state;
      console.log(
        `[audit] breakeven applied sl=${sl.id}${roleTag(sl)} by=${by}${ladder ? ` rung=${hold ? `${appliedLadderRung(state)} (due ${rungDue}, held)` : rungDue}` : ''} trigger ${current} -> ${hold ? current : next}`,
      );
    }
  }
}
