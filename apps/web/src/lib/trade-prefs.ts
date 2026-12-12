import {
  ALERT_SOUND_DEFAULT,
  DRAFT_RISK_ACCOUNT_BALANCE_DEFAULT,
  DRAFT_RISK_COST_PCT_DEFAULT,
  DRAFT_RISK_ENABLED_DEFAULT,
  DRAFT_RISK_INCLUDE_FEES_DEFAULT,
  DRAFT_RISK_LOSS_AMOUNT_DECIMALS,
  DRAFT_RISK_LOSS_AMOUNT_DEFAULT,
  DRAFT_RISK_LOSS_FILL_DEFAULT,
  DRAFT_RISK_MODE_DEFAULT,
  DRAFT_RISK_REWARD_RISK_DECIMALS,
  DRAFT_RISK_REWARD_RISK_DEFAULT,
  DRAFT_RISK_RISK_PCT_DECIMALS,
  DRAFT_RISK_RISK_PCT_DEFAULT,
  type DraftRiskLossFill,
  type DraftRiskMode,
  type DraftRiskPrefs,
  draftRiskAccountBalance,
  draftRiskCostPct,
  draftRiskLossAmount,
  draftRiskRewardRisk,
  draftRiskRiskPct,
  FILL_SOUND_DEFAULT,
  SLIPPAGE_PCT_DECIMALS,
  SLIPPAGE_PCT_DEFAULT,
  SLIPPAGE_PCT_MAX,
  SLIPPAGE_PCT_MIN,
  SOUND_IN_SILENT_MODE_DEFAULT,
  TPSL_SOUND_DEFAULT,
  TRADE_PREFS_KEY,
  type TradePrefsDoc,
  tradePrefsDoc,
} from '@hoko/schemas';
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { useAuth } from '@/lib/auth';
import {
  browserStore,
  type KeyValueStore,
  type RemoteChartStore,
  scopedStore,
} from '@/lib/vela/chart-persistence';
import { sharedRemoteChartStore } from '@/lib/vela/chart-remote';

export const EMPTY_TRADE_PREFS: TradePrefsDoc = {};

export function resolveTradePrefs(raw: unknown): TradePrefsDoc {
  const parsed = tradePrefsDoc.safeParse(raw);
  return parsed.success ? parsed.data : EMPTY_TRADE_PREFS;
}

export function slippagePctOf(doc: TradePrefsDoc): number {
  return doc.slippagePct ?? SLIPPAGE_PCT_DEFAULT;
}

export function fillSoundOf(doc: TradePrefsDoc): boolean {
  return doc.fillSound ?? FILL_SOUND_DEFAULT;
}

export function alertSoundOf(doc: TradePrefsDoc): boolean {
  return doc.alertSound ?? ALERT_SOUND_DEFAULT;
}

export function tpslSoundOf(doc: TradePrefsDoc): boolean {
  return doc.tpslSound ?? TPSL_SOUND_DEFAULT;
}

export function soundInSilentModeOf(doc: TradePrefsDoc): boolean {
  return doc.soundInSilentMode ?? SOUND_IN_SILENT_MODE_DEFAULT;
}

export function parseSlippagePct(text: string): number | undefined {
  const s = text.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return undefined;
  const decimals = s.split('.')[1]?.length ?? 0;
  if (decimals > SLIPPAGE_PCT_DECIMALS) return undefined;
  const v = Number(s);
  return v >= SLIPPAGE_PCT_MIN && v <= SLIPPAGE_PCT_MAX ? v : undefined;
}

export type ResolvedDraftRisk = {
  enabled: boolean;
  mode: DraftRiskMode;
  lossAmount: number;
  costPct: number;
  rewardRisk: number;
  includeFees: boolean;
};

export function draftRiskOf(doc: TradePrefsDoc): ResolvedDraftRisk {
  const d = doc.draftRisk;
  return {
    enabled: d?.enabled ?? DRAFT_RISK_ENABLED_DEFAULT,
    mode: d?.mode ?? DRAFT_RISK_MODE_DEFAULT,
    lossAmount: d?.lossAmount ?? DRAFT_RISK_LOSS_AMOUNT_DEFAULT,
    costPct: d?.costPct ?? DRAFT_RISK_COST_PCT_DEFAULT,
    rewardRisk: d?.rewardRisk ?? DRAFT_RISK_REWARD_RISK_DEFAULT,
    includeFees: d?.includeFees ?? DRAFT_RISK_INCLUDE_FEES_DEFAULT,
  };
}

function parseTyped(
  text: string,
  decimals: number,
  schema: { safeParse: (v: unknown) => { success: boolean } },
): number | undefined {
  const s = text.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return undefined;
  if ((s.split('.')[1]?.length ?? 0) > decimals) return undefined;
  const v = Number(s);
  return schema.safeParse(v).success ? v : undefined;
}

export function parseDraftRiskLossAmount(text: string): number | undefined {
  return parseTyped(text, DRAFT_RISK_LOSS_AMOUNT_DECIMALS, draftRiskLossAmount);
}

export function parseDraftRiskCostPct(text: string): number | undefined {
  return parseTyped(text, 0, draftRiskCostPct);
}

export function parseDraftRiskRewardRisk(text: string): number | undefined {
  return parseTyped(text, DRAFT_RISK_REWARD_RISK_DECIMALS, draftRiskRewardRisk);
}

export type ResolvedLossFill = {
  fill: DraftRiskLossFill;
  accountBalance: number;
  riskPct: number;
};

export function lossFillOf(doc: TradePrefsDoc): ResolvedLossFill {
  const d = doc.draftRisk;
  return {
    fill: d?.lossFill ?? DRAFT_RISK_LOSS_FILL_DEFAULT,
    accountBalance: d?.accountBalance ?? DRAFT_RISK_ACCOUNT_BALANCE_DEFAULT,
    riskPct: d?.riskPct ?? DRAFT_RISK_RISK_PCT_DEFAULT,
  };
}

export function lossAmountFromBalance(
  accountBalance: number,
  riskPct: number,
): number | undefined {
  const tenths = Math.round(riskPct * 10);
  const cents = Math.floor((accountBalance * tenths) / 10);
  return cents >= 1 ? cents / 100 : undefined;
}

export function riskPctOfEquity(
  lossAmount: number,
  equity: number | undefined,
): number | undefined {
  if (equity === undefined || !Number.isFinite(equity) || equity <= 0)
    return undefined;
  return (lossAmount / equity) * 100;
}

export function parseDraftRiskAccountBalance(text: string): number | undefined {
  return parseTyped(text, 0, draftRiskAccountBalance);
}

export function parseDraftRiskRiskPct(text: string): number | undefined {
  return parseTyped(text, DRAFT_RISK_RISK_PCT_DECIMALS, draftRiskRiskPct);
}

export function updateManualLoss(patch: {
  accountBalance?: number;
  riskPct?: number;
}): boolean {
  const cur = lossFillOf(useTradePrefsStore.getState().doc);
  const accountBalance = patch.accountBalance ?? cur.accountBalance;
  const riskPct = patch.riskPct ?? cur.riskPct;
  const lossAmount = lossAmountFromBalance(accountBalance, riskPct);
  if (lossAmount === undefined) return false;
  updateDraftRisk({ accountBalance, riskPct, lossAmount });
  return true;
}

export function setLossFill(fill: DraftRiskLossFill): void {
  if (fill === 'actual') {
    updateDraftRisk({ lossFill: fill });
    return;
  }
  const cur = lossFillOf(useTradePrefsStore.getState().doc);
  const lossAmount = lossAmountFromBalance(cur.accountBalance, cur.riskPct);
  updateDraftRisk({
    lossFill: fill,
    accountBalance: cur.accountBalance,
    riskPct: cur.riskPct,
    ...(lossAmount !== undefined ? { lossAmount } : {}),
  });
}

export function updateDraftRisk(patch: DraftRiskPrefs): void {
  updateTradePrefs((doc) => ({
    ...doc,
    draftRisk: { ...doc.draftRisk, ...patch },
  }));
}

const useTradePrefsStore = create<{ doc: TradePrefsDoc }>(() => ({
  doc: EMPTY_TRADE_PREFS,
}));

let channel: {
  cache: KeyValueStore | null;
  remote: RemoteChartStore | null;
  touched: boolean;
} | null = null;

export function useSlippagePct(): number {
  return useTradePrefsStore((s) => slippagePctOf(s.doc));
}

export function slippagePctNow(): number {
  return slippagePctOf(useTradePrefsStore.getState().doc);
}

export function useFillSound(): boolean {
  return useTradePrefsStore((s) => fillSoundOf(s.doc));
}

export function fillSoundNow(): boolean {
  return fillSoundOf(useTradePrefsStore.getState().doc);
}

export function useAlertSound(): boolean {
  return useTradePrefsStore((s) => alertSoundOf(s.doc));
}

export function alertSoundNow(): boolean {
  return alertSoundOf(useTradePrefsStore.getState().doc);
}

export function useTpslSound(): boolean {
  return useTradePrefsStore((s) => tpslSoundOf(s.doc));
}

export function tpslSoundNow(): boolean {
  return tpslSoundOf(useTradePrefsStore.getState().doc);
}

export function useSoundInSilentMode(): boolean {
  return useTradePrefsStore((s) => soundInSilentModeOf(s.doc));
}

export function soundInSilentModeNow(): boolean {
  return soundInSilentModeOf(useTradePrefsStore.getState().doc);
}

export function useDraftRisk(): ResolvedDraftRisk {
  const stored = useTradePrefsStore((s) => s.doc.draftRisk);
  return useMemo(() => draftRiskOf({ draftRisk: stored }), [stored]);
}

export function draftRiskNow(): ResolvedDraftRisk {
  return draftRiskOf(useTradePrefsStore.getState().doc);
}

export function useLossFill(): ResolvedLossFill {
  const stored = useTradePrefsStore((s) => s.doc.draftRisk);
  return useMemo(() => lossFillOf({ draftRisk: stored }), [stored]);
}

export function lossFillNow(): ResolvedLossFill {
  return lossFillOf(useTradePrefsStore.getState().doc);
}

export function updateTradePrefs(
  next: (doc: TradePrefsDoc) => TradePrefsDoc,
): void {
  const doc = next(useTradePrefsStore.getState().doc);
  useTradePrefsStore.setState({ doc });
  if (!channel) return;
  channel.touched = true;
  writeCache(channel.cache, doc);
  channel.remote?.write(TRADE_PREFS_KEY, doc);
  channel.remote?.flush();
}

function readCache(cache: KeyValueStore | null): TradePrefsDoc {
  try {
    const raw = cache?.getItem(TRADE_PREFS_KEY);
    return raw == null ? EMPTY_TRADE_PREFS : resolveTradePrefs(JSON.parse(raw));
  } catch {
    return EMPTY_TRADE_PREFS;
  }
}

function writeCache(cache: KeyValueStore | null, doc: TradePrefsDoc): void {
  try {
    cache?.setItem(TRADE_PREFS_KEY, JSON.stringify(doc));
  } catch {}
}

export async function pullTradePrefs(
  remote: RemoteChartStore,
  local: TradePrefsDoc,
  stillWanted: () => boolean,
): Promise<TradePrefsDoc | undefined> {
  if (remote.pending(TRADE_PREFS_KEY)) {
    remote.write(TRADE_PREFS_KEY, local);
    remote.flush();
    return undefined;
  }
  let got: Map<string, unknown>;
  try {
    got = await remote.read([TRADE_PREFS_KEY]);
  } catch {
    return undefined;
  }
  if (!stillWanted() || remote.pending(TRADE_PREFS_KEY)) return undefined;
  if (got.has(TRADE_PREFS_KEY)) {
    return resolveTradePrefs(got.get(TRADE_PREFS_KEY));
  }
  if (Object.keys(local).length > 0) {
    remote.write(TRADE_PREFS_KEY, local);
    remote.flush();
  }
  return undefined;
}

export function useTradePrefsSync(): void {
  const { ready, authenticated, did } = useAuth();
  const scope = did ?? 'local';
  const online = ready && authenticated;
  useEffect(() => {
    const raw = browserStore();
    const cache = raw ? scopedStore(raw, scope) : null;
    const remote = online ? sharedRemoteChartStore(scope, cache) : null;
    const mine = { cache, remote, touched: false };
    channel = mine;
    const local = readCache(cache);
    useTradePrefsStore.setState({ doc: local });
    if (remote) {
      void pullTradePrefs(
        remote,
        local,
        () => channel === mine && !mine.touched,
      ).then((doc) => {
        if (!doc || channel !== mine || mine.touched) return;
        writeCache(cache, doc);
        useTradePrefsStore.setState({ doc });
      });
    }
    return () => {
      if (channel === mine) channel = null;
    };
  }, [scope, online]);
}
