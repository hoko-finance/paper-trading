import type { PerpLeverageSetting } from '@hoko/exchange-adapters';
import { type PerpTpslRule, perpRulesNeedLeverage } from '@hoko/schemas';

export type TpslLeverageResult =
  | { ok: true; leverage?: number }
  | { ok: false; status: 422 | 502; reason: 'tpsl_leverage_unavailable' };

export async function tpslLeverage(args: {
  rules: readonly PerpTpslRule[] | null | undefined;
  known: number | undefined;
  side: 'long' | 'short';
  read: () => Promise<PerpLeverageSetting | undefined>;
}): Promise<TpslLeverageResult> {
  if (!args.rules || !perpRulesNeedLeverage(args.rules)) return { ok: true };
  if (validLeverage(args.known)) return { ok: true, leverage: args.known };
  let setting: PerpLeverageSetting | undefined;
  try {
    setting = await args.read();
  } catch (e) {
    console.warn(
      `[perp-tpsl-leverage] getLeverage failed: ${e instanceof Error ? e.message : e}`,
    );
    return { ok: false, status: 502, reason: 'tpsl_leverage_unavailable' };
  }
  const lev = args.side === 'long' ? setting?.long : setting?.short;
  return validLeverage(lev)
    ? { ok: true, leverage: lev }
    : { ok: false, status: 422, reason: 'tpsl_leverage_unavailable' };
}

function validLeverage(n: number | undefined): n is number {
  return n !== undefined && Number.isFinite(n) && n > 0;
}
