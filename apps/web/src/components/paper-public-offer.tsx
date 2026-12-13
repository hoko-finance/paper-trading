import type { PaperLiveOffer } from '@/edition-types';
import { t } from '@/i18n';

const MAX_FEE_BACK_PCT = 50;

function CardLine() {
  return t('paper-live-offer-up-to', { pct: MAX_FEE_BACK_PCT });
}

function TipText() {
  return t('paper-back-to-live-offer-tip', { pct: MAX_FEE_BACK_PCT });
}

export const PAPER_PUBLIC_OFFER: PaperLiveOffer | null = { CardLine, TipText };
