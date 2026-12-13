import type { ConditionalSpec, ConditionalTrigger } from './conditional-order';
import { isPerpTriggerSource } from './conditional-order';
import { isPremiumAxisSource } from './option-source';
import {
  legEffectiveTriggerPrice,
  type TriggerLineSpec,
  type TriggerLineState,
} from './trailing-line';

export const BREAKEVEN_BACKSTOP_ROLE = 'breakevenBackstop' as const;

export function isBreakevenBackstop(spec: unknown): boolean {
  return (
    (spec as { role?: unknown } | null | undefined)?.role ===
    BREAKEVEN_BACKSTOP_ROLE
  );
}

const FULL_COVERAGE_TOLERANCE_PCT = 1e-6;

export function breakevenBackstopNeeded(p: {
  breakevenAfterTp: boolean;
  hasTakeProfit: boolean;
  stopCoverPct: number;
}): boolean {
  return (
    p.breakevenAfterTp &&
    p.hasTakeProfit &&
    p.stopCoverPct >= 0 &&
    p.stopCoverPct < 100 - FULL_COVERAGE_TOLERANCE_PCT
  );
}

type LegSpec = Extract<ConditionalSpec, { kind: 'tp' | 'sl' }>;
type SlSpec = Extract<ConditionalSpec, { kind: 'sl' }>;

export function breakevenBackstopSpec(
  specs: readonly ConditionalSpec[],
  opts: {
    tpFilled?: boolean;
    breakeven?: boolean;
    ladder?: boolean;
    source?: ConditionalTrigger['source'];
  } = {},
): SlSpec | undefined {
  const legs = specs.filter(
    (s): s is LegSpec =>
      (s.kind === 'tp' || s.kind === 'sl') && !isBreakevenBackstop(s),
  );
  const stops = legs.filter((s): s is SlSpec => s.kind === 'sl');
  const template: LegSpec | undefined = stops.length
    ? stops.find((s) => s.breakevenAfterTp === true)
    : opts.breakeven === true
      ? legs.find((s) => s.kind === 'tp')
      : undefined;
  if (
    !template ||
    !breakevenBackstopNeeded({
      breakevenAfterTp: true,
      hasTakeProfit:
        opts.tpFilled === true || legs.some((s) => s.kind === 'tp'),
      stopCoverPct: stops.reduce((n, s) => n + Number(s.ratioPct), 0),
    })
  )
    return undefined;

  const source =
    template.kind === 'tp' && opts.source !== undefined
      ? opts.source
      : template.trigger?.source;
  const keepSource =
    source !== undefined &&
    (isPerpTriggerSource(source) || isPremiumAxisSource(source));
  const direction =
    template.positionSide === 'short'
      ? ('risesTo' as const)
      : ('fallsTo' as const);
  return {
    kind: 'sl',
    role: BREAKEVEN_BACKSTOP_ROLE,
    trigger: {
      source: keepSource ? source : 'premium',
      direction,
      ...(keepSource &&
      source === template.trigger?.source &&
      template.trigger?.refPrice !== undefined
        ? { refPrice: template.trigger.refPrice }
        : { refPrice: template.anchorPremium }),
    },
    execution: { type: 'market' },
    ratioPct: '100',
    anchorPremium: template.anchorPremium,
    ...(template.positionSide !== undefined
      ? { positionSide: template.positionSide }
      : {}),
    ...(template.marginMode !== undefined
      ? { marginMode: template.marginMode }
      : {}),
    ...(template.baseQty !== undefined ? { baseQty: template.baseQty } : {}),
    ...(template.baseManualClosed !== undefined
      ? { baseManualClosed: template.baseManualClosed }
      : {}),
    ...(template.baseLotId !== undefined
      ? { baseLotId: template.baseLotId }
      : {}),
    breakevenAfterTp: true,
    ...((
      template.kind === 'sl'
        ? template.breakevenMode === 'ladder'
        : opts.ladder === true
    )
      ? { breakevenMode: 'ladder' as const }
      : {}),
  };
}

export function breakevenBackstopRebased(
  backstop: ConditionalSpec,
  groupUserSpecs: readonly ConditionalSpec[],
): ConditionalSpec {
  if (backstop.kind !== 'sl') return backstop;
  const template = groupUserSpecs.find(
    (s): s is LegSpec =>
      (s.kind === 'tp' || s.kind === 'sl') &&
      !isBreakevenBackstop(s) &&
      s.baseQty !== undefined,
  );
  if (!template) return backstop;
  const {
    baseQty: _q,
    baseManualClosed: _m,
    baseLotId: _l,
    ...rest
  } = backstop;
  return {
    ...rest,
    baseQty: template.baseQty,
    ...(template.baseManualClosed !== undefined
      ? { baseManualClosed: template.baseManualClosed }
      : {}),
    ...(template.baseLotId !== undefined
      ? { baseLotId: template.baseLotId }
      : {}),
  };
}

export function withBreakevenBackstop(
  specs: readonly ConditionalSpec[],
  opts: {
    breakeven?: boolean;
    ladder?: boolean;
    source?: ConditionalTrigger['source'];
  } = {},
): ConditionalSpec[] {
  const user = specs.filter((s) => !isBreakevenBackstop(s));
  const prior = specs.find(
    (s): s is SlSpec => s.kind === 'sl' && isBreakevenBackstop(s),
  );
  const source = opts.source ?? prior?.trigger?.source;
  const backstop = breakevenBackstopSpec(user, {
    breakeven: opts.breakeven ?? prior !== undefined,
    ladder: opts.ladder ?? prior?.breakevenMode === 'ladder',
    ...(source !== undefined ? { source } : {}),
  });
  return backstop ? [...user, backstop] : user;
}

export function breakevenBackstopArmed(
  spec: TriggerLineSpec,
  state: TriggerLineState | null | undefined,
): boolean {
  const line = legEffectiveTriggerPrice(spec, state);
  return line !== undefined && Number(line) > 0;
}

export interface BackstopLegFacts {
  spec: TriggerLineSpec;
  state:
    | (TriggerLineState & { breakevenTpFilled?: boolean | undefined })
    | null
    | undefined;
}

export function breakevenBackstopRetired(args: {
  backstop: BackstopLegFacts;
  tpLive: boolean;
  tpChildInFlight: boolean;
  tpClosed: number;
}): boolean {
  const { spec, state } = args.backstop;
  if (breakevenBackstopArmed(spec, state)) return false;
  if (state?.breakevenTpFilled === true) return false;
  if (args.tpLive || args.tpChildInFlight) return false;
  return !(args.tpClosed > 0);
}

export function breakevenBackstopKept(args: {
  userSpecs: readonly ConditionalSpec[];
  backstop: BackstopLegFacts;
  stopRemoved?: boolean;
  breakevenOff?: boolean;
  tpLive: boolean;
  tpChildInFlight: boolean;
  tpClosed: number;
}): boolean {
  const stops = args.userSpecs.filter(
    (s): s is SlSpec => s.kind === 'sl' && !isBreakevenBackstop(s),
  );
  return breakevenBackstopKeptBy({
    stops,
    stopRemoved: args.stopRemoved === true,
    breakevenOff: args.breakevenOff === true,
    retired: () => breakevenBackstopRetired(args),
  });
}

export function breakevenBackstopKeptBy(args: {
  stops: readonly {
    breakevenAfterTp?: boolean | undefined;
    ratioPct: string;
  }[];
  stopRemoved: boolean;
  breakevenOff?: boolean;
  retired: () => boolean;
}): boolean {
  const { stops } = args;
  if (stops.length && !stops.some((s) => s.breakevenAfterTp === true)) {
    return false;
  }
  if (!stops.length && (args.stopRemoved || args.breakevenOff === true)) {
    return false;
  }
  const cover = stops.reduce((n, s) => n + Number(s.ratioPct), 0);
  if (stops.length && cover >= 100 - FULL_COVERAGE_TOLERANCE_PCT) return false;
  return !args.retired();
}

export function breakevenOnBy(args: {
  platformStops: readonly { breakevenAfterTp?: boolean | undefined }[];
  backstopLive: boolean;
}): boolean {
  if (args.platformStops.some((s) => s.breakevenAfterTp === true)) return true;
  if (args.platformStops.length) return false;
  return args.backstopLive;
}
