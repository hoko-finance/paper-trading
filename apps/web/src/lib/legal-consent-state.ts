import type { LegalConsentStatus } from '@hoko/schemas';

export type ConsentState = 'settled' | 'pre_accepted' | 'ask';

export function consentState(
  data: Pick<LegalConsentStatus, 'acceptedVersion' | 'currentVersion'>,
  locallyAccepted: string | null,
): ConsentState {
  if (data.acceptedVersion === data.currentVersion) return 'settled';
  if (locallyAccepted === data.currentVersion) return 'pre_accepted';
  return 'ask';
}
