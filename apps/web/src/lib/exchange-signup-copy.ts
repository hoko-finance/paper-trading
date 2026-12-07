import { t } from '@/i18n';
import type { SignupBenefit } from '@/lib/exchange-signup';

export function signupBenefitLabel(
  benefit: SignupBenefit | null,
): string | null {
  if (!benefit) return null;
  return benefit.kind === 'discount'
    ? t('signup-offer-pct-fee-discount', { pct: benefit.rebatePct })
    : t('signup-offer-pct-fee-cashback', { pct: benefit.rebatePct });
}

export function optionSignupCtaLabel(
  name: string,
  benefit: SignupBenefit | null,
): string {
  const label = signupBenefitLabel(benefit);
  return label
    ? t('signup-offer-no-v0-account-sign-up-get', { v0: name, v1: label })
    : t('option-no-v0-account-sign-up', { v0: name });
}
