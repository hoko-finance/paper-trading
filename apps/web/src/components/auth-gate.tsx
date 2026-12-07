import { LEGAL_TERMS_VERSION } from '@hoko/schemas';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import { LanguageSwitch } from '@/components/language-toggle';
import { LegalConsentCheckbox } from '@/components/legal-consent';
import { LegalRedirect } from '@/components/legal-redirect';
import { useSyncLanguage } from '@/hooks/use-sync-language';
import { HOST, hostRouteElement } from '@/host-edition';
import { t } from '@/i18n';
import { mayHavePrivySession, useAuth, useSessionStore } from '@/lib/auth';
import {
  readAcceptedTerms,
  useAcceptLegalConsent,
  useLegalConsent,
} from '@/lib/legal';
import { consentState } from '@/lib/legal-consent-state';
import { releasePushOnLogout } from '@/lib/notifications';
import { BRAND } from '@/lib/product-brand';
import { LoginPage } from '@/pages/login';
import { RegisterRedirectPage } from '@/pages/register-redirect';

export function AuthGate({ children }: { children: React.ReactNode }) {
  const { enabled, ready, authenticated, logout } = useAuth();
  const expired = useSessionStore((s) => s.expired);
  const clearExpired = useSessionStore((s) => s.clearExpired);
  const queryClient = useQueryClient();
  const [likelySignedOut] = useState(() => !mayHavePrivySession());

  const [readyTimedOut, setReadyTimedOut] = useState(false);
  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setReadyTimedOut(true), 15_000);
    return () => clearTimeout(timer);
  }, [ready]);

  useEffect(() => {
    if (!enabled || !expired || !authenticated) return;
    void logout()
      .catch(() => {})
      .finally(() => queryClient.clear());
  }, [enabled, expired, authenticated, logout, queryClient]);

  const wasAuthenticated = useRef(authenticated);
  useEffect(() => {
    const justLoggedIn = authenticated && !wasAuthenticated.current;
    wasAuthenticated.current = authenticated;
    if (justLoggedIn) clearExpired();
  }, [authenticated, clearExpired]);

  if (!ready) {
    if (readyTimedOut) return <AuthInitTimeoutScreen />;
    if (enabled && likelySignedOut) return <SignedOutRoutes />;
    return <FullScreenHint text={t('shell-loading')} />;
  }

  if (expired && authenticated) {
    return <SessionExpiredScreen enabled={enabled} />;
  }

  if (enabled && !authenticated) return <SignedOutRoutes />;

  return <ConsentGate>{children}</ConsentGate>;
}

function SignedOutRoutes() {
  return (
    <Routes>
      {HOST.editionPublicRoutes.map((r) => (
        <Route key={r.path} path={r.path} element={r.element} />
      ))}
      <Route
        path='/register/:exchange'
        element={hostRouteElement(
          '/register/:exchange',
          <RegisterRedirectPage />,
        )}
      />
      <Route path='/legal/:doc' element={<LegalRedirect />} />
      <Route path='*' element={<LoginPage />} />
    </Routes>
  );
}

function ConsentGate({ children }: { children: React.ReactNode }) {
  useSyncLanguage();
  const { logout, enabled } = useAuth();
  const { data, isPending, isError } = useLegalConsent();
  const accept = useAcceptLegalConsent();
  const { mutate: acceptConsent } = accept;
  const [checked, setChecked] = useState(false);

  const state = data ? consentState(data, readAcceptedTerms()) : null;
  const settled = state === 'settled';
  const preAccepted = state === 'pre_accepted';

  const autoSubmitted = useRef(false);
  useEffect(() => {
    if (!preAccepted || autoSubmitted.current) return;
    autoSubmitted.current = true;
    acceptConsent(LEGAL_TERMS_VERSION);
  }, [preAccepted, acceptConsent]);

  if (isPending) return <FullScreenHint text={t('shell-loading')} />;
  if (isError || !data) return <>{children}</>;
  if (settled) return <>{children}</>;
  if (preAccepted && !accept.isError)
    return <FullScreenHint text={t('shell-loading')} />;

  return (
    <div className='relative flex min-h-dvh items-center justify-center px-6 pt-[calc(3rem+env(safe-area-inset-top))] pb-[calc(3rem+env(safe-area-inset-bottom))]'>
      <div className='absolute top-[calc(1rem+env(safe-area-inset-top))] right-4'>
        <LanguageSwitch />
      </div>
      <div className='w-full max-w-100 text-center'>
        <img
          src={BRAND.logo}
          alt='Hoko'
          className='mx-auto mb-5 size-13 rounded-xl'
        />
        <h1 className='mb-2.5 font-bold text-[20px]'>
          {data.acceptedVersion
            ? t('auth-terms-have-updated')
            : t('auth-before-start-please-accept-terms')}
        </h1>
        <p className='mb-6 text-[13px] text-muted-foreground leading-[1.7]'>
          {data.acceptedVersion
            ? t('auth-terms-disclaimer-privacy-have-changed')
            : t('auth-trading-carries-substantial-risk-please-read')}
        </p>
        <LegalConsentCheckbox
          checked={checked}
          onChange={setChecked}
          className='mb-5 rounded-lg border border-input bg-card px-3.5 py-3'
        />
        {accept.isError ? (
          <p className='mb-3 text-destructive text-xs'>
            {t('auth-submission-failed-please-try-again')}
          </p>
        ) : null}
        <button
          type='button'
          disabled={!checked || accept.isPending}
          onClick={() => accept.mutate(data.currentVersion)}
          className='mb-3 w-full rounded-[10px] bg-primary py-4 font-bold text-[16px] text-primary-foreground transition-[filter,opacity] hover:brightness-108 disabled:cursor-not-allowed disabled:opacity-45'
        >
          {accept.isPending ? t('auth-submitting') : t('auth-accept-continue')}
        </button>
        {enabled ? (
          <button
            type='button'
            onClick={() => void releasePushOnLogout().then(() => logout())}
            className='text-muted-foreground text-xs hover:text-foreground'
          >
            {t('shell-log-out')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function SessionExpiredScreen({ enabled }: { enabled: boolean }) {
  if (enabled)
    return <FullScreenHint text={t('auth-session-expired-signing-out')} />;
  return (
    <div className='relative flex min-h-dvh items-center justify-center px-6 pt-[calc(3rem+env(safe-area-inset-top))] pb-[calc(3rem+env(safe-area-inset-bottom))]'>
      <div className='absolute top-[calc(1rem+env(safe-area-inset-top))] right-4'>
        <LanguageSwitch />
      </div>
      <div className='w-full max-w-100 text-center'>
        <img
          src={BRAND.logo}
          alt='Hoko'
          className='mx-auto mb-5 size-13 rounded-xl'
        />
        <h1 className='mb-2.5 font-bold text-[20px]'>
          {t('auth-session-expired')}
        </h1>
        <p className='mb-6 text-[13px] text-muted-foreground leading-[1.7]'>
          {t('auth-server-no-longer-accepts-these-credentials')}
        </p>
        <button
          type='button'
          onClick={() => location.reload()}
          className='w-full rounded-[10px] bg-primary py-4 font-bold text-[16px] text-primary-foreground transition-[filter] hover:brightness-108'
        >
          {t('auth-reload')}
        </button>
      </div>
    </div>
  );
}

function AuthInitTimeoutScreen() {
  return (
    <div className='relative flex min-h-dvh items-center justify-center px-6 pt-[calc(3rem+env(safe-area-inset-top))] pb-[calc(3rem+env(safe-area-inset-bottom))]'>
      <div className='absolute top-[calc(1rem+env(safe-area-inset-top))] right-4'>
        <LanguageSwitch />
      </div>
      <div className='w-full max-w-100 text-center'>
        <img
          src={BRAND.logo}
          alt='Hoko'
          className='mx-auto mb-5 size-13 rounded-xl'
        />
        <h1 className='mb-2.5 font-bold text-[20px]'>
          {t('auth-loading-timed-out')}
        </h1>
        <p className='mb-6 text-[13px] text-muted-foreground leading-[1.7]'>
          {t('auth-sign-service-taking-too-long-become')}
        </p>
        <button
          type='button'
          onClick={() => location.reload()}
          className='w-full rounded-[10px] bg-primary py-4 font-bold text-[16px] text-primary-foreground transition-[filter] hover:brightness-108'
        >
          {t('auth-reload')}
        </button>
      </div>
    </div>
  );
}

function FullScreenHint({ text }: { text: string }) {
  return (
    <div className='flex min-h-dvh items-center justify-center text-muted-foreground text-sm'>
      {text}
    </div>
  );
}
