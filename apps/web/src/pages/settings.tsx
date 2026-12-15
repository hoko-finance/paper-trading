import Avatars from '@hoko/avatars';
import { cn, Popover, PopoverContent, PopoverTrigger } from '@hoko/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  BellRing,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  KeyRound,
  Languages,
  LogOut,
  Scale,
  Shield,
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiKeysSection } from '@/components/api-keys-section';
import { ChartColorsRow } from '@/components/chart-colors-row';
import { ConnectedAppsSection } from '@/components/connected-apps-section';
import { MarketDataSection } from '@/components/market-data-section';
import { breadcrumbState } from '@/components/page-breadcrumb';
import { TimeZoneList } from '@/components/time-zone-list';
import type { EditionSettingsEntry } from '@/edition-types';
import { HOST, type HostSurface } from '@/host-edition';
import {
  LANG_LABEL,
  LANGS,
  type Lang,
  type MessageKey,
  setLang,
  t,
  useLang,
} from '@/i18n';
import { useAuth } from '@/lib/auth';
import { useBoundExchangeCount } from '@/lib/exchange-accounts';
import { LEGAL_URLS } from '@/lib/legal';
import { useMarketsAccess } from '@/lib/markets/access';
import { timeZoneChoiceLabel } from '@/lib/time-zone-options';
import { useSetUserLanguage } from '@/lib/user-preferences';
import { useDisplayTimeZoneChoice } from '@/stores/display-prefs';

const ENTRIES: readonly EditionSettingsEntry[] = [
  ...(HOST.binding
    ? [
        {
          to: '/exchange-api',
          label: t('shell-exchange-api'),
          desc: t('shell-connect-disconnect-permission-checks'),
          icon: KeyRound,
        },
      ]
    : []),
  {
    to: '/sl-tp-templates',
    label: t('shell-tp-sl-strategies'),
    desc: t('shell-create-edit-set-default'),
    icon: Shield,
  },
  {
    to: '/notifications/settings',
    label: t('shell-notification-settings'),
    desc: HOST.pushChannels
      ? t('shell-push-permission-telegram-categories-quiet-hours')
      : t('paper-notification-settings-desc'),
    icon: BellRing,
  },
  ...HOST.editionSettingsEntries,
];

export function SettingsPage() {
  const boundCount = useBoundExchangeCount();
  const { enabled, label, logout } = useAuth();
  const queryClient = useQueryClient();
  return (
    <section className='mx-auto max-w-180 px-4 py-6 md:px-6'>
      <div className='mb-5 flex items-center gap-3'>
        <div className='flex size-12 items-center justify-center rounded-full bg-secondary'>
          <Avatars style='shape' value={label ?? ''} />
        </div>
        <div className='min-w-0'>
          <div className='truncate font-semibold text-lg'>
            {label ?? t('shell-not-signed')}
          </div>
          {HOST.binding && (
            <div className='text-muted-foreground text-xs'>
              {boundCount > 0
                ? t('shell-connected-exchanges-count', { count: boundCount })
                : t('shell-no-exchange-api-connected-yet')}
            </div>
          )}
        </div>
      </div>
      <div className='overflow-hidden rounded-xl border border-input bg-card'>
        {ENTRIES.map((e, i) => (
          <Link
            key={e.to}
            to={e.to}
            state={breadcrumbState({
              label: t('shell-settings'),
              to: '/settings',
            })}
            className={cn(
              'flex min-h-11 items-center gap-3 px-4 py-3.5 hover:bg-secondary/50',
              i > 0 && 'border-border border-t',
              e.mobileOnly && 'md:hidden',
            )}
          >
            <e.icon size={17} className='text-primary' />
            <div className='flex-1'>
              <div className='font-medium text-sm'>{e.label}</div>
              <div className='text-faint text-xs'>{e.desc}</div>
            </div>
            <ChevronRight size={15} className='text-faint' />
          </Link>
        ))}
        <ChartColorsRow />
        <TimeZoneRow />
        <LanguageRow />
        <LegalRow />
      </div>
      <ApiKeysSection />
      <ConnectedAppsSection />
      <MarketDataKeys />
      {enabled ? (
        <div className='mt-4 md:flex md:justify-end'>
          <button
            type='button'
            onClick={() => void logout().then(() => queryClient.clear())}
            className='flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-input bg-card text-destructive text-sm hover:bg-secondary/50 md:min-h-0 md:w-auto md:rounded-none md:border-0 md:bg-transparent md:px-1 md:text-xs md:hover:bg-transparent md:hover:brightness-115'
          >
            <LogOut size={15} className='md:size-3.5' />
            {t('shell-log-out')}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function MarketDataKeys() {
  const access = useMarketsAccess({ enabled: HOST.marketDataKeys });
  return HOST.marketDataKeys && access === true ? <MarketDataSection /> : null;
}

function TimeZoneRow() {
  const tz = useDisplayTimeZoneChoice();
  const [open, setOpen] = useState(false);
  return (
    <div className='flex min-h-11 items-center gap-3 border-border border-t px-4 py-3.5'>
      <Clock size={17} className='text-primary' />
      <div className='min-w-0 flex-1'>
        <div className='font-medium text-sm'>{t('shell-time-zone')}</div>
        <div className='text-faint text-xs'>{t('shell-time-zone-desc')}</div>
      </div>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type='button'
            className='inline-flex min-h-7 pointer-coarse:min-h-9 max-w-44 shrink-0 items-center gap-1 rounded-lg border border-input bg-background px-2.5 text-xs hover:text-foreground'
          >
            <span className='truncate'>{timeZoneChoiceLabel(tz)}</span>
            <ChevronDown size={13} className='shrink-0 text-faint' />
          </button>
        </PopoverTrigger>
        <PopoverContent align='end' collisionPadding={12} className='w-64 p-0'>
          <TimeZoneList onPicked={() => setOpen(false)} />
        </PopoverContent>
      </Popover>
    </div>
  );
}

export function languageRowDesc(host: HostSurface = HOST): MessageKey {
  return host.pushChannels
    ? 'shell-used-interface-push-notifications'
    : 'paper-language-desc';
}

function LanguageRow() {
  const lang = useLang();
  const save = useSetUserLanguage();
  const choose = (next: Lang) => {
    if (next === lang || save.isPending) return;
    save.mutate(next, { onSuccess: () => setLang(next) });
  };
  return (
    <div className='flex min-h-11 items-center gap-3 border-border border-t px-4 py-3.5'>
      <Languages size={17} className='text-primary' />
      <div className='flex-1'>
        <div className='font-medium text-sm'>{t('shell-language')}</div>
        <div className='text-faint text-xs'>
          {save.isError ? (
            <span className='text-destructive'>{save.error.message}</span>
          ) : (
            t(languageRowDesc())
          )}
        </div>
      </div>
      <div className='inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-input bg-background p-0.5'>
        {LANGS.map((l) => (
          <button
            key={l}
            type='button'
            aria-pressed={l === lang}
            disabled={save.isPending}
            onClick={() => choose(l)}
            className={cn(
              'min-h-7 pointer-coarse:min-h-9 rounded-[6px] px-2.5 text-xs transition-colors disabled:opacity-50',
              l === lang
                ? 'bg-secondary font-semibold text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {LANG_LABEL[l]}
          </button>
        ))}
      </div>
    </div>
  );
}

function LegalRow() {
  const [open, setOpen] = useState(false);
  const items = [
    { href: LEGAL_URLS.terms, label: t('shell-terms-service') },
    { href: LEGAL_URLS.disclaimer, label: t('shell-risk-disclaimer') },
    { href: LEGAL_URLS.privacy, label: t('shell-privacy-policy') },
  ];
  return (
    <div className='border-border border-t'>
      <button
        type='button'
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className='flex min-h-11 w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-secondary/50'
      >
        <Scale size={17} className='text-primary' />
        <div className='flex-1'>
          <div className='font-medium text-sm'>{t('shell-legal')}</div>
          <div className='text-faint text-xs'>
            {t('shell-platform-terms-policies')}
          </div>
        </div>
        <ChevronRight
          size={15}
          className={cn('text-faint transition-transform', open && 'rotate-90')}
        />
      </button>
      {open ? (
        <div className='border-border border-t bg-secondary/30'>
          {items.map((it, i) => (
            <a
              key={it.href}
              href={it.href}
              target='_blank'
              rel='noreferrer noopener'
              className={cn(
                'flex min-h-11 items-center gap-1.5 py-3 pr-4 pl-10 text-muted-foreground text-sm hover:bg-secondary/50 hover:text-foreground',
                i > 0 && 'border-border border-t',
              )}
            >
              {it.label}
              <ExternalLink size={13} className='text-faint' />
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}
