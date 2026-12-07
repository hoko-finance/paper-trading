import { LEGAL_TERMS_VERSION } from '@hoko/schemas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { currentLang, t } from '@/i18n';
import { api, queryInit } from '@/lib/api';

export { LEGAL_TERMS_VERSION };

const LEGAL_LANG = currentLang();

const LEGAL_ORIGIN = 'https://www.hoko.finance';

export const LEGAL_URLS = {
  terms: `${LEGAL_ORIGIN}/legal/terms/?lang=${LEGAL_LANG}`,
  disclaimer: `${LEGAL_ORIGIN}/legal/disclaimer/?lang=${LEGAL_LANG}`,
  privacy: `${LEGAL_ORIGIN}/legal/privacy/?lang=${LEGAL_LANG}`,
} as const;

const ACCEPTED_KEY = 'hoko-terms-accepted';

export function rememberAcceptedTerms(version: string): void {
  try {
    localStorage.setItem(ACCEPTED_KEY, version);
  } catch {}
}

export function readAcceptedTerms(): string | null {
  try {
    return localStorage.getItem(ACCEPTED_KEY);
  } catch {
    return null;
  }
}

export function useLegalConsent() {
  return useQuery({
    queryKey: ['legal-consent'],
    queryFn: async ({ signal }) => {
      const res = await api.onboarding.consent.$get(
        undefined,
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('auth-failed-load-consent-status'));
      return res.json();
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
  });
}

export function useAcceptLegalConsent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (version: string) => {
      const res = await api.onboarding.consent.$post(
        { json: { version } },
        { init: { signal: AbortSignal.timeout(10_000) } },
      );
      if (!res.ok) throw new Error(t('auth-failed-submit-consent'));
      return res.json();
    },
    onSuccess: (data) => {
      rememberAcceptedTerms(data.acceptedVersion ?? LEGAL_TERMS_VERSION);
      queryClient.setQueryData(['legal-consent'], data);
    },
  });
}
