import { t } from '@/i18n';
import { IS_PAPER_HOST } from '@/lib/paper-mode';

export function tradeEnvLabel(simulated: boolean | undefined): string {
  if (IS_PAPER_HOST) return t('paper-entry');
  return simulated ? t('shell-demo') : t('perp-quick-live');
}

export function tradeEnvSuffix(
  simulated: boolean | undefined,
  paper: boolean = IS_PAPER_HOST,
): string {
  if (paper) return t('paper-confirm-suffix');
  return simulated ? t('perp-demo') : '';
}
