import { LEGAL_TERMS_VERSION } from '@hoko/schemas';
import { AlertTriangle, Mail } from 'lucide-react';
import { type ComponentType, useEffect, useState } from 'react';
import { LanguageSwitch } from '@/components/language-toggle';
import { LegalConsentCheckbox } from '@/components/legal-consent';
import { HOST } from '@/host-edition';
import { t } from '@/i18n';
import { useAuth, useSessionStore } from '@/lib/auth';
import { rememberAcceptedTerms } from '@/lib/legal';
import { BRAND, type ProductBrand } from '@/lib/product-brand';

export function LoginPage({
  brand = BRAND,
  Footer = HOST.LoginFooter,
}: {
  brand?: ProductBrand;
  Footer?: ComponentType | null;
} = {}) {
  const { login, ready } = useAuth();
  const expired = useSessionStore((s) => s.expired);
  const [accepted, setAccepted] = useState(false);
  const [loginQueued, setLoginQueued] = useState(false);
  useEffect(() => {
    if (!ready || !loginQueued) return;
    setLoginQueued(false);
    login();
  }, [ready, loginQueued, login]);

  const onLogin = () => {
    if (!accepted) return;
    rememberAcceptedTerms(LEGAL_TERMS_VERSION);
    if (ready) login();
    else setLoginQueued(true);
  };

  return (
    <div className='relative flex min-h-dvh items-center justify-center px-6 pt-[calc(3rem+env(safe-area-inset-top))] pb-[calc(3rem+env(safe-area-inset-bottom))]'>
      <div className='absolute top-[calc(1rem+env(safe-area-inset-top))] right-4'>
        <LanguageSwitch />
      </div>
      <div className='w-full max-w-100'>
        <div className='mb-8 text-center'>
          <img
            src={brand.logo}
            alt='Hoko'
            className='mx-auto mb-5 size-13 rounded-xl'
          />
          <h1 className='mb-2.5 font-bold text-[24px] tracking-[0.02em]'>
            {brand.name}
          </h1>
          <p className='text-[14px] text-muted-foreground leading-[1.7]'>
            {t(brand.loginTagline[0])}
            <br />
            {t(brand.loginTagline[1])}
          </p>
        </div>

        {expired ? (
          <div className='mb-5 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-3 text-warning text-xs leading-[1.7]'>
            <AlertTriangle size={14} className='mt-0.5 shrink-0' />
            <span>{t('auth-session-has-expired-idle-too-long')}</span>
          </div>
        ) : null}

        <LegalConsentCheckbox
          checked={accepted}
          onChange={setAccepted}
          className='mb-5 rounded-lg border border-input bg-card px-3.5 py-3'
        />

        <button
          type='button'
          onClick={onLogin}
          disabled={!accepted || loginQueued}
          className='mb-3 flex w-full items-center justify-center gap-2 rounded-[10px] bg-primary py-4 font-bold text-[16px] text-primary-foreground transition-[filter,opacity] hover:brightness-108 disabled:cursor-not-allowed disabled:opacity-45'
        >
          <Mail size={17} />
          {loginQueued ? t('shell-loading') : t('auth-log-sign-up')}
        </button>
        <p className='text-center text-faint text-xs leading-[1.7]'>
          {accepted
            ? t('auth-sign-email-code-google-account')
            : t('auth-please-read-accept-terms-above-first')}
        </p>
        {Footer && <Footer />}
      </div>
    </div>
  );
}
