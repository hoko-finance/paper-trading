import type { TpslSkippedStage } from '@hoko/schemas';
import { type MessageKey, t } from '@/i18n';

const SKIPPED_STAGE_TEXT = {
  takeProfit: {
    price_crossed: 'tpsl-take-profit-tier-v0-trigger-already-crossed',
    invalid_price: 'tpsl-take-profit-tier-v0-trigger-invalid',
  },
  stopLoss: {
    price_crossed: 'tpsl-stop-loss-tier-v0-trigger-already-crossed',
    invalid_price: 'tpsl-stop-loss-tier-v0-trigger-invalid',
  },
} as const satisfies Record<
  TpslSkippedStage['leg'],
  Record<TpslSkippedStage['reason'], MessageKey>
>;

export function skippedStageText(s: TpslSkippedStage): string {
  return t(SKIPPED_STAGE_TEXT[s.leg][s.reason], { v0: s.stage });
}
