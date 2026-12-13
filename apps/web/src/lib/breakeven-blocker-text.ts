import type { BreakevenBlocker, LadderBlocker } from '@hoko/schemas';
import { t } from '@/i18n';

export const BREAKEVEN_BLOCKER_TEXT: Record<BreakevenBlocker, string> = {
  no_take_profit: t('tpsl-break-even-needs-take-profit-first'),
  tp_closes_all: t('tpsl-break-even-tp-closes-all-add'),
};

export const LADDER_BLOCKER_TEXT: Record<LadderBlocker, string> = {
  ladder_tp_not_fixed: t('tpsl-ladder-tp-not-fixed'),
  ladder_too_few_rungs: t('tpsl-ladder-too-few-rungs'),
};
