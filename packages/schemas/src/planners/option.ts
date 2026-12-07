import type { ConditionalSpec } from '../conditional-order';

export type OptionRefSource = 'underlying' | 'spot' | 'perp' | 'perp_mark';

export interface DeferredPlanOutcome {
  specs: ConditionalSpec[];
  skipped: { leg: 'takeProfit' | 'stopLoss'; reason: string }[];
}
