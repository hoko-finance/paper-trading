import type { OAuthAuthRequestView } from '@hoko/schemas';
import { Button, buttonVariants, Checkbox, cn } from '@hoko/ui';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  Laptop,
  Link2Off,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { type MessageKey, t } from '@/i18n';
import { LoadErrorLine } from '@/lib/load-errors';
import {
  consentRequestId,
  decideConsent,
  type OAuthRequestGone,
  useOAuthRequest,
} from '@/lib/oauth-consent';
import { BRAND } from '@/lib/product-brand';

export function OAuthConsentPage({
  navigate = (url: string) => window.location.assign(url),
}: {
  navigate?: (url: string) => void;
} = {}) {
  const { search } = useLocation();
  const id = consentRequestId(search);
  const framed = isFramed();
  const request = useOAuthRequest(framed ? null : id);

  if (framed) {
    return (
      <Notice
        icon={<ShieldAlert size={22} className='text-destructive' />}
        title={t('oauth-consent-framed-title')}
        desc={t('oauth-consent-framed-desc')}
        home={false}
      />
    );
  }
  if (id === null) return <GoneNotice reason='missing' />;
  if (request.isPending) {
    return (
      <Shell>
        <Muted>{t('oauth-consent-loading')}</Muted>
      </Shell>
    );
  }
  if (request.isError) {
    return (
      <Shell>
        <div className='text-center'>
          <LoadErrorLine
            label={t('oauth-consent-load-failed')}
            onRetry={() => void request.refetch()}
          />
        </div>
      </Shell>
    );
  }
  if (request.data.kind === 'gone') {
    return <GoneNotice reason={request.data.reason} />;
  }
  return <ConsentForm view={request.data.view} navigate={navigate} />;
}

function isFramed(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function ConsentForm({
  view,
  navigate,
}: {
  view: OAuthAuthRequestView;
  navigate: (url: string) => void;
}) {
  const uid = useId();
  const notesRequested = view.requestedScopes.includes('read:notes');
  const [notes, setNotes] = useState(false);
  const [pending, setPending] = useState<'approve' | 'deny' | null>(null);
  const [gone, setGone] = useState<OAuthRequestGone | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const verifiedHost =
    view.client.kind === 'cimd' && view.client.verified
      ? view.client.clientIdHost
      : null;
  const loopback = view.redirectIsLoopback || view.loopbackOnly;
  const foreignRedirect =
    verifiedHost !== null &&
    !loopback &&
    hostnameOf(view.redirectHost) !== verifiedHost.toLowerCase();

  const decide = async (approve: boolean) => {
    if (pending || leaving) return;
    setPending(approve ? 'approve' : 'deny');
    setError(null);
    const r = await decideConsent(
      view.id,
      approve ? { approve: true, notes } : { approve: false },
    );
    if (r.kind === 'redirect') {
      setLeaving(true);
      navigate(r.redirectTo);
      return;
    }
    setPending(null);
    if (r.kind === 'gone') setGone(r.reason);
    else setError(r.message);
  };

  if (gone) return <GoneNotice reason={gone} />;
  if (leaving) {
    return (
      <Notice
        icon={<ArrowRight size={22} className='text-primary' />}
        title={t('oauth-consent-done', { host: view.redirectHost })}
        desc={t('oauth-consent-done-hint')}
        home={false}
      />
    );
  }

  return (
    <Shell>
      <h1 className='mb-4 text-center font-bold text-lg'>
        {t('oauth-consent-title')}
      </h1>
      <div className='flex flex-col gap-3'>
        <section
          data-testid='oauth-consent-client'
          className='rounded-xl border border-input bg-card px-4 py-3.5'
        >
          {verifiedHost ? (
            <>
              <div className='flex items-center gap-2'>
                <ShieldCheck size={20} className='shrink-0 text-primary' />
                <span
                  data-testid='oauth-consent-client-host'
                  className='min-w-0 break-all font-semibold text-xl leading-tight'
                >
                  {verifiedHost}
                </span>
              </div>
              <div className='mt-1 text-muted-foreground text-sm'>
                {t('oauth-consent-app-wants-access')}
              </div>
              <div className='mt-2 break-words text-faint text-xs leading-relaxed'>
                {t('oauth-consent-self-declared-name', {
                  name: view.client.name,
                })}
                {' · '}
                {t('oauth-consent-verified-by', { host: verifiedHost })}
              </div>
            </>
          ) : (
            <>
              <div className='flex flex-wrap items-center gap-2'>
                <span className='min-w-0 break-words font-semibold text-lg leading-tight'>
                  {view.client.name}
                </span>
                <span
                  data-testid='oauth-consent-unverified'
                  className='inline-flex shrink-0 items-center gap-1 rounded bg-warning/15 px-1.5 py-px font-medium text-[11px] text-warning'
                >
                  <AlertTriangle size={11} />
                  {t('oauth-consent-unverified')}
                </span>
              </div>
              <div className='mt-1 text-muted-foreground text-sm'>
                {t('oauth-consent-app-wants-access')}
              </div>
              <div className='mt-2 text-warning text-xs leading-relaxed'>
                {t('oauth-consent-unverified-desc')}
              </div>
            </>
          )}
        </section>

        <section className='rounded-xl border border-input bg-card px-4 py-3.5'>
          <div className='text-muted-foreground text-xs'>
            {t('oauth-consent-redirect-label')}
          </div>
          <div
            data-testid='oauth-consent-redirect-host'
            className='mt-1 break-all font-medium font-mono text-sm'
          >
            {view.redirectHost}
          </div>
          {foreignRedirect ? (
            <div
              data-testid='oauth-consent-foreign-redirect-warning'
              className='mt-2.5 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-warning text-xs leading-relaxed'
            >
              <AlertTriangle size={14} className='mt-px shrink-0' />
              <span>
                {t('oauth-consent-foreign-redirect-warning', {
                  redirect: view.redirectHost,
                  host: verifiedHost ?? '',
                })}
              </span>
            </div>
          ) : null}
          {loopback ? (
            <div
              data-testid='oauth-consent-loopback-warning'
              className='mt-2.5 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-warning text-xs leading-relaxed'
            >
              <Laptop size={14} className='mt-px shrink-0' />
              <span>{t('oauth-consent-loopback-warning')}</span>
            </div>
          ) : null}
        </section>

        <section className='rounded-xl border border-input bg-card px-4 py-3.5'>
          <div className='mb-2.5 text-muted-foreground text-xs'>
            {t('oauth-consent-scopes-title')}
          </div>
          <div className='flex items-start gap-2.5'>
            <Checkbox id={`${uid}-read`} className='mt-0.5' checked disabled />
            <label htmlFor={`${uid}-read`} className='text-sm leading-snug'>
              {t('oauth-consent-scope-read')}
            </label>
          </div>
          <div className='mt-3 flex items-start gap-2.5'>
            <Checkbox
              id={`${uid}-notes`}
              className='mt-0.5'
              checked={notes}
              disabled={pending !== null}
              onCheckedChange={(v) => setNotes(v === true)}
            />
            <label
              htmlFor={`${uid}-notes`}
              className='flex flex-col gap-0.5 text-sm leading-snug'
            >
              {t('oauth-consent-scope-notes')}
              <span className='text-[11px] text-faint leading-relaxed'>
                {t(
                  notesRequested
                    ? 'oauth-consent-scope-notes-requested'
                    : 'oauth-consent-scope-notes-optional',
                )}
              </span>
            </label>
          </div>
        </section>

        <div className='rounded-lg bg-secondary/40 px-3 py-2 text-muted-foreground text-xs leading-relaxed'>
          {t('oauth-consent-provider-notice')}
        </div>

        {error ? (
          <div role='alert' className='text-center text-destructive text-xs'>
            {error}
          </div>
        ) : null}

        <div className='flex gap-2 pt-1'>
          <Button
            type='button'
            variant='outline'
            className='min-h-11 flex-1 sm:min-h-10'
            disabled={pending !== null}
            onClick={() => void decide(false)}
          >
            {t(
              pending === 'deny'
                ? 'oauth-consent-denying'
                : 'oauth-consent-deny',
            )}
          </Button>
          <Button
            type='button'
            className='min-h-11 flex-1 sm:min-h-10'
            disabled={pending !== null}
            onClick={() => void decide(true)}
          >
            {t(
              pending === 'approve'
                ? 'oauth-consent-allowing'
                : 'oauth-consent-allow',
            )}
          </Button>
        </div>
      </div>
    </Shell>
  );
}

const GONE_COPY = {
  missing: ['oauth-consent-missing-title', 'oauth-consent-not-found-desc'],
  not_found: ['oauth-consent-not-found-title', 'oauth-consent-not-found-desc'],
  request_not_pending: [
    'oauth-consent-handled-title',
    'oauth-consent-handled-desc',
  ],
  request_expired: [
    'oauth-consent-expired-title',
    'oauth-consent-expired-desc',
  ],
} as const satisfies Record<OAuthRequestGone, [MessageKey, MessageKey]>;

function GoneNotice({ reason }: { reason: OAuthRequestGone }) {
  const [title, desc] = GONE_COPY[reason];
  return (
    <Notice
      testId={`oauth-consent-gone-${reason}`}
      icon={
        reason === 'request_expired' ? (
          <Clock size={22} className='text-muted-foreground' />
        ) : (
          <Link2Off size={22} className='text-muted-foreground' />
        )
      }
      title={t(title)}
      desc={t(desc)}
      home
    />
  );
}

function Notice({
  icon,
  title,
  desc,
  home,
  testId,
}: {
  icon: ReactNode;
  title: string;
  desc: string;
  home: boolean;
  testId?: string;
}) {
  return (
    <Shell>
      <div data-testid={testId} className='text-center'>
        <div className='mb-3 flex justify-center'>{icon}</div>
        <h1 className='mb-2 font-bold text-lg'>{title}</h1>
        <p className='text-muted-foreground text-sm leading-relaxed'>{desc}</p>
        {home ? (
          <Link
            to='/'
            className={cn(buttonVariants({ variant: 'outline' }), 'mt-5')}
          >
            {t('oauth-consent-go-home')}
          </Link>
        ) : null}
      </div>
    </Shell>
  );
}

function Muted({ children }: { children: ReactNode }) {
  return (
    <div className='text-center text-muted-foreground text-sm'>{children}</div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className='flex min-h-dvh justify-center px-4 pt-[calc(2.5rem+env(safe-area-inset-top))] pb-[calc(2.5rem+env(safe-area-inset-bottom))] sm:items-center'>
      <div className='w-full max-w-110'>
        <img
          src={BRAND.logo}
          alt='Hoko'
          className='mx-auto mb-4 size-11 rounded-xl'
        />
        {children}
      </div>
    </div>
  );
}

function hostnameOf(hostPort: string): string {
  const h = hostPort.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  const colon = h.lastIndexOf(':');
  return colon === -1 ? h : h.slice(0, colon);
}
