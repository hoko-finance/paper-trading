import type { BreakevenBlocker } from '@hoko/schemas';
import { t } from '@/i18n';

export const BREAKEVEN_BLOCKER_TEXT: Record<BreakevenBlocker, string> = {
  no_take_profit: t('tpsl-break-even-needs-take-profit-first'),
  tp_closes_all: t('tpsl-break-even-tp-closes-all-add'),
};
