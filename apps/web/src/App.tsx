import Avatars from '@hoko/avatars';
import {
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@hoko/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Bell, Moon, Pin, Sun, User } from 'lucide-react';
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  BrowserRouter,
  Link,
  Navigate,
  NavLink,
  Route,
  Routes,
  useMatch,
  useNavigate,
} from 'react-router-dom';
import { ToastContainer } from 'react-toastify';
import { AuthGate } from '@/components/auth-gate';
import { BindExchangeEmpty } from '@/components/bind-exchange-empty';
import {
  ClotheslineNav,
  type ClotheslineTool,
  TopBarPin,
  useTopBarAutoHide,
} from '@/components/clothesline-nav';
import { ErrorBoundary } from '@/components/error-boundary';
import { LegalRedirect } from '@/components/legal-redirect';
import { PriceAlertRuntime } from '@/components/price-alert-runtime';
import { PriceAlertToastContainer } from '@/components/price-alert-toasts';
import { InstallHint, PwaUpdatePrompt } from '@/components/pwa-prompts';
import { StatusBar } from '@/components/status-bar';
import { useApplyLang } from '@/hooks/use-lang';
import { useMarketWs } from '@/hooks/use-market-ws';
import { useStandaloneViewportFix } from '@/hooks/use-standalone-viewport';
import { useApplyTheme } from '@/hooks/use-theme';
import { useApplyUpDownColors } from '@/hooks/use-up-down-colors';
import { HOST, hostRouteElement } from '@/host-edition';
import { joinList, t } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { useConfirmPrefsSync } from '@/lib/confirm-prefs';
import {
  EQUITY_ERROR_LABEL,
  useAccountLimits,
  useExchangeAccounts,
  useExchangeConnectionStatus,
  usePortfolio,
} from '@/lib/exchange-accounts';
import { bindEntryLabel, exchangeName } from '@/lib/exchanges';
import { LEGAL_URLS } from '@/lib/legal';
import { LoadErrorProvider } from '@/lib/load-errors';
import { MARKETS_PATH, useMarketsNavShown } from '@/lib/markets/nav';
import { useUnreadNotificationCount } from '@/lib/notification-feed';
import {
  releasePushOnLogout,
  useSyncNotificationPreferences,
} from '@/lib/notifications';
import { setSoundFailureReporter, useSoundUnlock } from '@/lib/sounds';
import {
  identifyUser,
  resetTelemetryIdentity,
  trackBlocker,
} from '@/lib/telemetry';
import { useTpslSoundEvents } from '@/lib/tpsl-sound';
import { useTradePrefsSync } from '@/lib/trade-prefs';
import { RegisterRedirectPage } from '@/pages/register-redirect';
import { desktopNav, mobileTabs } from '@/shell-nav';
import { useChartColorsSync } from '@/stores/chart-colors';
import {
  useDisplayPrefsSync,
  useDisplayTimeZoneChoice,
} from '@/stores/display-prefs';
import { useOptionsNavPath, useUiStore } from '@/stores/ui';

const DashboardPage = lazy(() =>
  import('@/pages/dashboard').then((m) => ({ default: m.DashboardPage })),
);
const OptionsNovicePage = lazy(() =>
  import('@/pages/options-novice').then((m) => ({
    default: m.OptionsNovicePage,
  })),
);
const OptionsProPage = lazy(() =>
  import('@/pages/options-pro').then((m) => ({ default: m.OptionsProPage })),
);
const MarketsPage = lazy(() =>
  import('@/pages/markets').then((m) => ({ default: m.MarketsPage })),
);
const PerpsPage = lazy(() =>
  import('@/pages/perps').then((m) => ({ default: m.PerpsPage })),
);
const AssetsPage = lazy(() =>
  import('@/pages/assets').then((m) => ({ default: m.AssetsPage })),
);
const CopyTradingPage = lazy(() =>
  import('@/pages/copy-trading').then((m) => ({ default: m.CopyTradingPage })),
);
const SlTpTemplatesPage = lazy(() =>
  import('@/pages/sl-tp-templates').then((m) => ({
    default: m.SlTpTemplatesPage,
  })),
);
const ApiBindingPage = lazy(() =>
  import('@/pages/api-binding').then((m) => ({ default: m.ApiBindingPage })),
);
const ExchangeManagePage = lazy(() =>
  import('@/pages/exchange-manage').then((m) => ({
    default: m.ExchangeManagePage,
  })),
);
const DepositPage = lazy(() =>
  import('@/pages/deposit').then((m) => ({ default: m.DepositPage })),
);
const LearnPage = lazy(() =>
  import('@/pages/learn').then((m) => ({ default: m.LearnPage })),
);
const NotificationsPage = lazy(() =>
  import('@/pages/notifications').then((m) => ({
    default: m.NotificationsPage,
  })),
);
const NotificationSettingsPage = lazy(() =>
  import('@/pages/notification-settings').then((m) => ({
    default: m.NotificationSettingsPage,
  })),
);
const SettingsPage = lazy(() =>
  import('@/pages/settings').then((m) => ({ default: m.SettingsPage })),
);
const OAuthConsentPage = lazy(() =>
  import('@/pages/oauth-consent').then((m) => ({
    default: m.OAuthConsentPage,
  })),
);

function RouteFallback() {
  return (
    <div className='flex min-h-[50vh] items-center justify-center text-muted-foreground text-sm'>
      {t('shell-loading')}
    </div>
  );
}

const DESKTOP_NAV = desktopNav();
const MOBILE_TABS = mobileTabs();

function RequireBinding({ children }: { children: React.ReactNode }) {
  const { data: accounts, isPending, isError, refetch } = useExchangeAccounts();
  if (isPending) {
    return (
      <div className='animate-pulse py-24 text-center text-faint text-sm'>
        {t('shell-loading')}
      </div>
    );
  }
  if (isError) {
    return (
      <div className='py-24 text-center text-sm text-warning'>
        {t('shell-failed-load-account-information')}{' '}
        <button
          type='button'
          onClick={() => refetch()}
          className='font-semibold underline underline-offset-2'
        >
          {t('shell-retry')}
        </button>
      </div>
    );
  }
  if (!accounts?.length) {
    return <BindExchangeEmpty />;
  }
  return <>{children}</>;
}

function ThemeToggle() {
  const { theme, setTheme } = useUiStore();
  const isDark = theme === 'dark';
  const label = isDark
    ? t('shell-switch-light-mode')
    : t('shell-switch-dark-mode');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type='button'
          aria-label={label}
          onClick={() => setTheme(isDark ? 'light' : 'dark')}
          className='tap-area flex size-7.5 items-center justify-center rounded-md border border-input text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground'
        >
          {isDark ? <Moon size={14} /> : <Sun size={14} />}
        </button>
      </TooltipTrigger>
      <TooltipContent side='bottom'>{label}</TooltipContent>
    </Tooltip>
  );
}

const CONNECTION_DOT = {
  faint: 'bg-faint',
  up: 'bg-success',
  warning: 'bg-warning',
  down: 'bg-destructive',
} as const;

function connectionText(
  count: number,
  failedCount: number,
  gapCount: number,
): string {
  if (failedCount === 0)
    return gapCount
      ? t('shell-count-connected-ip-allowlist-incomplete', { count })
      : t('shell-connected-exchanges-count', { count });
  return count === 1
    ? t('shell-1-exchange-connected-connection-failing')
    : t('shell-count-connected-failedcount-failing', { count, failedCount });
}

function connectionFallbackText(
  level: 1 | 2,
  count: number,
  failedCount: number,
): string {
  if (level === 2) return String(failedCount === 0 ? count : failedCount);
  return failedCount === 0
    ? t('shell-connected-count-short', { count })
    : t('shell-failing-count-short', { failedCount });
}

function useFitLevel(text: string) {
  const ref = useRef<HTMLSpanElement>(null);
  const [level, setLevel] = useState<0 | 1 | 2>(0);
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    const onResize = () => {
      setLevel(0);
      setEpoch((n) => n + 1);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: text signals "measure again"
  useLayoutEffect(() => {
    setLevel(0);
  }, [text]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: epoch / text signal "measure again"
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || level === 2) return;
    if (el.scrollWidth > el.clientWidth + 0.5) setLevel(level === 0 ? 1 : 2);
  }, [level, epoch, text]);
  return { ref, level };
}

function fmtUsd(v: string | undefined): string {
  if (v === undefined) return '—';
  return `$${Number(v).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function useBoundAccountRows() {
  const { data: accounts } = useExchangeAccounts();
  const { data: portfolio } = usePortfolio();
  const equityById = new Map(
    (portfolio?.accounts ?? []).map((a) => [a.accountId, a]),
  );
  return (accounts ?? []).map((a) => {
    const equity = equityById.get(a.id);
    return {
      id: a.id,
      exchange: a.exchange,
      simulated: a.simulated,
      apiKeyMasked: a.apiKeyMasked,
      equityUsd: equity?.equityUsd,
      equityError: equity?.equityError,
    };
  });
}

function BindExchangeCta() {
  return (
    <Link
      to='/exchange-api'
      className='flex items-center gap-1.5 rounded-md border border-input bg-card px-2.5 py-1.25 font-medium text-primary text-xs transition-colors hover:border-primary hover:brightness-108'
    >
      <span className={cn('size-1.5 rounded-full', CONNECTION_DOT.faint)} />
      {t('shell-connect-exchange')}
    </Link>
  );
}

function ConnectionPill() {
  const { count, failedCount, whitelistGaps, tone } =
    useExchangeConnectionStatus();
  const rows = useBoundAccountRows();
  const accountLimits = useAccountLimits();
  const fullText = connectionText(count, failedCount, whitelistGaps.length);
  const fit = useFitLevel(fullText);
  if (count === 0) return <BindExchangeCta />;
  const pill = (
    <Link
      to='/exchange-api'
      {...(fit.level > 0 ? { 'aria-label': fullText } : {})}
      className='flex min-w-0 items-center gap-1.5 rounded-md border border-input bg-card px-2.5 py-1.25 text-xs transition-colors hover:border-primary'
    >
      <span
        className={cn('size-1.5 shrink-0 rounded-full', CONNECTION_DOT[tone])}
      />
      <span
        ref={fit.ref}
        className={cn(
          'whitespace-nowrap text-muted-foreground',
          fit.level === 2 ? 'shrink-0' : 'min-w-0 overflow-hidden',
        )}
      >
        {fit.level === 0
          ? fullText
          : connectionFallbackText(fit.level, count, failedCount)}
      </span>
    </Link>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>{pill}</TooltipTrigger>
      <TooltipContent
        side='bottom'
        align='end'
        collisionPadding={12}
        className='max-w-80'
      >
        <div className='flex flex-col gap-1'>
          {rows.map((r) => (
            <div key={r.id} className='flex items-center gap-2'>
              <span className='font-medium'>{exchangeName(r.exchange)}</span>
              {r.simulated && (
                <span className='text-warning'>{t('shell-demo')}</span>
              )}
              {r.apiKeyMasked && (
                <span className='font-mono text-muted-foreground'>
                  {r.apiKeyMasked}
                </span>
              )}
              <span className='ml-auto whitespace-nowrap font-mono'>
                {r.equityError ? (
                  <span className='text-warning'>
                    {EQUITY_ERROR_LABEL[r.equityError]}
                  </span>
                ) : (
                  fmtUsd(r.equityUsd)
                )}
              </span>
            </div>
          ))}
        </div>
        {whitelistGaps.length > 0 && (
          <div className='mt-2 border-border border-t pt-2'>
            {whitelistGaps.map((g) => (
              <div key={g.exchange}>
                {t('shell-exchange-ip-allowlist-missing-ips', {
                  exchange: exchangeName(g.exchange),
                  ips: joinList(g.missing),
                })}
              </div>
            ))}
            <div className='mt-1 text-muted-foreground'>
              {t('shell-take-profit-stop-loss-trigger-orders')}
            </div>
          </div>
        )}
        <div className='mt-2 border-border border-t pt-2'>
          <Link
            to='/exchange-api'
            className='-mx-1.5 block rounded-md px-2.5 py-1.5 text-center text-primary transition-colors hover:bg-accent'
          >
            {bindEntryLabel(
              rows.map((r) => r.exchange),
              accountLimits,
            )}
          </Link>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function TopBar() {
  const navigate = useNavigate();
  const optionsPath = useOptionsNavPath();
  const autoHide = useTopBarAutoHide();
  const { hidden } = autoHide;
  const [justHid, setJustHid] = useState(false);
  useEffect(() => {
    if (autoHide.forced) setJustHid(true);
  }, [autoHide.forced]);
  const marketsShown = useMarketsNavShown();
  const navItems = DESKTOP_NAV.filter(
    (item) => marketsShown || item.to !== MARKETS_PATH,
  ).map((item) =>
    item.to === '/options' ? { ...item, to: optionsPath } : item,
  );
  return (
    <>
      <TopBarRow
        navItems={navItems}
        autoHide={autoHide.enabled}
        hidden={hidden}
        onOpenNotifications={() => navigate('/notifications')}
      />
      {autoHide.mode === 'desktop' && !hidden && (
        <TopBarPin
          onHide={() => {
            setJustHid(true);
            autoHide.setHidden(true);
          }}
        />
      )}
      {hidden && (
        <TopBarClothesline
          items={navItems}
          showHint={justHid}
          touch={autoHide.mode === 'ipad'}
          onPin={() => autoHide.setHidden(false)}
        />
      )}
    </>
  );
}

function TopBarClothesline({
  items,
  showHint,
  touch,
  onPin,
}: {
  items: typeof DESKTOP_NAV;
  showHint: boolean;
  touch: boolean;
  onPin: () => void;
}) {
  const unread = useUnreadNotificationCount();
  const { theme, setTheme } = useUiStore();
  const isDark = theme === 'dark';
  const tools: ClotheslineTool[] = [
    {
      key: 'notifications',
      label: t('shell-notifications'),
      icon: Bell,
      to: '/notifications',
      dot: (unread.data ?? 0) > 0,
    },
    {
      key: 'theme',
      label: isDark
        ? t('shell-switch-light-mode')
        : t('shell-switch-dark-mode'),
      icon: isDark ? Moon : Sun,
      onSelect: () => setTheme(isDark ? 'light' : 'dark'),
    },
    { key: 'account', label: t('shell-account'), icon: User, to: '/settings' },
    { key: 'pin', label: t('shell-pin-top-bar'), icon: Pin, onSelect: onPin },
  ];
  return (
    <ClotheslineNav
      items={items}
      tools={tools}
      showHint={showHint}
      touch={touch}
    />
  );
}

function TopBarRow({
  navItems,
  autoHide,
  hidden,
  onOpenNotifications,
}: {
  navItems: typeof DESKTOP_NAV;
  autoHide: boolean;
  hidden: boolean;
  onOpenNotifications: () => void;
}) {
  return (
    <header
      data-app-header=''
      className={cn(
        'sticky top-0 z-40 border-border border-b bg-background pt-[env(safe-area-inset-top)]',
        autoHide &&
          'grid transition-[grid-template-rows] duration-300 ease-out',
        autoHide && (hidden ? 'grid-rows-[0fr] border-b-0' : 'grid-rows-[1fr]'),
      )}
    >
      <div className={cn(autoHide && 'min-h-0 overflow-hidden')} inert={hidden}>
        <div className='mx-auto flex h-(--topbar-h) max-w-360 items-center gap-7 px-4 md:h-14 md:px-6'>
          {HostTopLeftBrand ? (
            <HostTopLeftBrand />
          ) : (
            <NavLink to='/' className='flex items-center gap-2 py-2.5'>
              <img
                src='/logo.svg'
                alt='Hoko'
                className='size-5.5 rounded-[5px]'
              />
              <span className='font-bold tracking-[0.04em]'>Hoko Terminal</span>
            </NavLink>
          )}
          <nav className='hidden gap-5.5 text-muted-foreground text-sm md:flex'>
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    'border-b-2 py-4',
                    isActive
                      ? 'border-primary font-semibold text-foreground'
                      : 'border-transparent hover:text-foreground',
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className='ml-auto flex min-w-0 items-center gap-3'>
            <NotificationBell onOpen={onOpenNotifications} />
            <ThemeToggle />
            {HOST.binding && (
              <div className='hidden min-w-0 md:block'>
                <ConnectionPill />
              </div>
            )}
            <AccountMenu />
          </div>
        </div>
        {HostBanner && <HostBanner />}
      </div>
    </header>
  );
}

function NotificationBell({ onOpen }: { onOpen: () => void }) {
  const unread = useUnreadNotificationCount();
  const count = unread.data ?? 0;
  return (
    <button
      type='button'
      aria-label={
        count > 0
          ? t('shell-notifications-count-unread', { count })
          : t('shell-notifications')
      }
      onClick={onOpen}
      className='tap-area text-muted-foreground hover:text-foreground'
    >
      <Bell size={16} />
      {count > 0 ? (
        <span className='absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-destructive' />
      ) : null}
    </button>
  );
}

function AccountMenu() {
  const { enabled, label, logout } = useAuth();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type='button'
          aria-label={t('shell-account-menu')}
          className='tap-area size-7.5 rounded-full bg-secondary transition-[filter] hover:brightness-115'
        >
          <Avatars style='shape' size={28} value={label ?? ''} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align='end'
        className='w-56 p-1.5'
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus({
            preventScroll: true,
          });
        }}
      >
        <div className='px-2.5 pt-1.5 pb-2'>
          <div className='truncate font-medium text-xs'>
            {label ?? t('shell-not-signed')}
          </div>
          <div className='text-[11px] text-faint'>
            {enabled
              ? t('shell-signed')
              : t('shell-local-development-sign-disabled')}
          </div>
        </div>
        <div className='my-1 h-px bg-border' />
        <MenuItem onClick={() => setOpen(false)} to='/settings'>
          {t('shell-account-settings')}
        </MenuItem>
        <MenuItem onClick={() => setOpen(false)} to='/sl-tp-templates'>
          {t('shell-manage-tp-sl-strategies')}
        </MenuItem>
        <MenuExternalItem
          onClick={() => setOpen(false)}
          href={LEGAL_URLS.terms}
        >
          {t('shell-terms-service-disclaimer')}
        </MenuExternalItem>
        <MenuExternalItem
          onClick={() => setOpen(false)}
          href={LEGAL_URLS.privacy}
        >
          {t('shell-privacy-policy')}
        </MenuExternalItem>
        {enabled ? (
          <button
            type='button'
            onClick={() => {
              setOpen(false);
              void releasePushOnLogout()
                .then(() => logout())
                .then(() => queryClient.clear());
            }}
            className='w-full rounded-md px-2.5 py-2 text-left text-destructive text-xs hover:bg-accent'
          >
            {t('shell-log-out')}
          </button>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function MenuItem({
  to,
  onClick,
  children,
}: {
  to: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <NavLink
      to={to}
      onClick={onClick}
      className='block rounded-md px-2.5 py-2 text-xs hover:bg-accent'
    >
      {children}
    </NavLink>
  );
}

function MenuExternalItem({
  href,
  onClick,
  children,
}: {
  href: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      target='_blank'
      rel='noreferrer noopener'
      onClick={onClick}
      className='block rounded-md px-2.5 py-2 text-xs hover:bg-accent'
    >
      {children}
    </a>
  );
}

function BottomTabs() {
  const optionsPath = useOptionsNavPath();
  return (
    <nav className='fixed inset-x-0 bottom-0 z-40 flex border-border border-t bg-background pt-1.5 pr-[max(0.5rem,env(safe-area-inset-right))] pb-[var(--tabbar-inset)] pl-[max(0.5rem,env(safe-area-inset-left))] md:hidden'>
      {MOBILE_TABS.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to === '/options' ? optionsPath : tab.to}
          end={tab.end}
          className={({ isActive }) =>
            cn(
              'flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 text-[10px]',
              isActive ? 'text-primary' : 'text-faint',
            )
          }
        >
          <tab.icon size={18} />
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(
    () => window.matchMedia('(max-width: 767px)').matches,
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isMobile;
}

const HostBanner = HOST.Banner;
const HostTopLeftBrand = HOST.TopLeftBrand;
const EditionMounts = HOST.EditionMounts;

function HostBootGate({ children }: { children: React.ReactNode }) {
  const Gate = HOST.BootGate;
  return Gate ? <Gate>{children}</Gate> : children;
}

function StandaloneRoutes({ children }: { children: React.ReactNode }) {
  const consent = useMatch('/oauth/consent');
  if (!consent) return <HostBootGate>{children}</HostBootGate>;
  return (
    <Suspense fallback={<RouteFallback />}>
      <OAuthConsentPage />
    </Suspense>
  );
}

function Layout({ children }: { children: React.ReactNode }) {
  useMarketWs();
  useSyncNotificationPreferences();
  const theme = useUiStore((s) => s.theme);
  const isMobile = useIsMobile();
  const toastPosition = isMobile ? 'top-center' : 'top-right';
  const appToasts = useRef<HTMLDivElement>(null);
  return (
    <div className='min-h-dvh'>
      <TopBar />
      <main className='pb-[calc(var(--tabbar-h)+0.75rem+var(--bottom-prompt-space))] md:pb-(--statusbar-h)'>
        <LoadErrorProvider>{children}</LoadErrorProvider>
      </main>
      <BottomTabs />
      <StatusBar />
      <InstallHint />
      {EditionMounts && <EditionMounts />}
      <PriceAlertRuntime />
      <div ref={appToasts} className='contents'>
        <ToastContainer
          position={toastPosition}
          autoClose={4000}
          limit={isMobile ? 2 : 4}
          newestOnTop
          closeOnClick
          pauseOnFocusLoss={false}
          theme={theme}
        />
      </div>
      <PriceAlertToastContainer
        appToasts={appToasts}
        position={toastPosition}
        theme={theme}
      />
    </div>
  );
}

function useTelemetryIdentity(): void {
  const { authenticated, did } = useAuth();
  useEffect(() => {
    if (authenticated && did) identifyUser(did);
    else if (!authenticated) resetTelemetryIdentity();
  }, [authenticated, did]);
}

setSoundFailureReporter((r) => trackBlocker('sound_play_failed', { ...r }));

export function App() {
  useApplyTheme();
  useApplyLang();
  useStandaloneViewportFix();
  useTelemetryIdentity();
  useConfirmPrefsSync();
  useTradePrefsSync();
  useChartColorsSync();
  useApplyUpDownColors();
  useDisplayPrefsSync();
  useDisplayTimeZoneChoice();
  useSoundUnlock();
  useTpslSoundEvents(useAuth().authenticated);
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <PwaUpdatePrompt />
        <AuthGate>
          <StandaloneRoutes>
            <Layout>
              <Suspense fallback={<RouteFallback />}>
                <Routes>
                  <Route
                    path='/'
                    element={
                      <RequireBinding>
                        <DashboardPage />
                      </RequireBinding>
                    }
                  />
                  <Route
                    path='/options'
                    element={hostRouteElement(
                      '/options',
                      <OptionsNovicePage />,
                    )}
                  />
                  <Route
                    path='/options/pro'
                    element={hostRouteElement(
                      '/options/pro',
                      <OptionsProPage />,
                    )}
                  />
                  <Route
                    path='/perps'
                    element={
                      <RequireBinding>
                        <PerpsPage />
                      </RequireBinding>
                    }
                  />
                  <Route
                    path='/assets'
                    element={
                      <RequireBinding>
                        <AssetsPage />
                      </RequireBinding>
                    }
                  />
                  <Route
                    path='/positions'
                    element={<Navigate to='/assets' replace />}
                  />
                  <Route
                    path='/copy-trading'
                    element={hostRouteElement(
                      '/copy-trading',
                      <RequireBinding>
                        <CopyTradingPage />
                      </RequireBinding>,
                    )}
                  />
                  <Route
                    path='/sl-tp-templates'
                    element={<SlTpTemplatesPage />}
                  />
                  <Route
                    path='/api-binding'
                    element={hostRouteElement(
                      '/api-binding',
                      <ApiBindingPage />,
                    )}
                  />
                  <Route
                    path='/register/:exchange'
                    element={hostRouteElement(
                      '/register/:exchange',
                      <RegisterRedirectPage />,
                    )}
                  />
                  <Route
                    path='/exchange-api'
                    element={hostRouteElement(
                      '/exchange-api',
                      <ExchangeManagePage />,
                    )}
                  />
                  <Route
                    path='/deposit'
                    element={hostRouteElement('/deposit', <DepositPage />)}
                  />
                  <Route path='/learn' element={<LearnPage />} />
                  <Route path={MARKETS_PATH} element={<MarketsPage />} />
                  <Route
                    path='/notifications'
                    element={<NotificationsPage />}
                  />
                  <Route
                    path='/notifications/settings'
                    element={<NotificationSettingsPage />}
                  />
                  <Route path='/settings' element={<SettingsPage />} />
                  <Route path='/legal/:doc' element={<LegalRedirect />} />
                  {HOST.editionRoutes.map((r) => (
                    <Route key={r.path} path={r.path} element={r.element} />
                  ))}
                </Routes>
              </Suspense>
            </Layout>
          </StandaloneRoutes>
        </AuthGate>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
