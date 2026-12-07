import { z } from 'zod';

export const LEGAL_TERMS_VERSION = '2026-11-04';

export const legalConsentStatus = z.object({
  acceptedVersion: z.string().nullable(),
  acceptedAt: z.iso.datetime().nullable(),
  currentVersion: z.string(),
});
export type LegalConsentStatus = z.infer<typeof legalConsentStatus>;

export const acceptLegalConsentRequest = z.object({
  version: z.string().min(1).max(32),
});
export type AcceptLegalConsentRequest = z.infer<
  typeof acceptLegalConsentRequest
>;
