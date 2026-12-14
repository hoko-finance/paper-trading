import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import { PAPER_ONLY_BUILD } from '@hoko/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, within } from '@testing-library/react';
import { Wallet } from 'lucide-react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { setupDom } from './test/dom';

mock.module('./lib/privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));
mock.module('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({
    needRefresh: [false, () => {}],
    offlineReady: [false, () => {}],
    updateServiceWorker: async () => {},
  }),
}));
Object.assign(globalThis, {
  __POSTHOG_TOKEN__: '',
  __POSTHOG_HOST__: '',
  __TELEMETRY_DISABLED__: '1',
});

const { hostSurface, PAPER_NAV_PATHS } = await import('./host-edition');
const { desktopNav, mobileTabs } = await import('./shell-nav');
const { productBrand, BRAND, PAPER_ICON } = await import('./lib/product-brand');
const { LIVE_ORIGIN, liveBindingUrl, perpsUrl } = await import(
  './lib/paper-mode'
);
const { PaperProductSwitcher, productSwitcherItems } = await import(
  './components/paper-product-switcher'
);
const {
  PaperLiveCta,
  PaperAnalyticsLiveCta,
  PaperLoginLiveHint,
  PAPER_LIVE_CTA_MIN_TRADES,
} = await import('./components/paper-live-cta');
const { LoginPage } = await import('./pages/login');
const { dashboardEntries, hostOpportunities } = await import(
  './pages/dashboard'
);
const { NotificationCategoryList } = await import(
  './components/notification-settings'
);
const {
  chartMarkLine,
  mountWatermarkBrand,
  setDemoWatermark,
  WATERMARK_BRAND,
} = await import('./lib/vela/watermark');
const { DEFAULT_PERP_CHART_LAYERS } = await import('./stores/ui');
const { PaperModeTag } = await import('./components/status-bar');
const { LegalConsentCheckbox } = await import('./components/legal-consent');
const { NOTIFICATION_SETTINGS } = await import('./lib/notifications');
const { languageRowDesc } = await import('./pages/settings');
const { t } = await import('./i18n');
const { TooltipProvider } = await import('@hoko/ui');

setupDom();

const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = Object.assign(
    async () =>
      new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    { preconnect: realFetch.preconnect },
  ) as unknown as typeof globalThis.fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

function wrap(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter>{node}</MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

const HostedPage = () => null;
const FAKE_EDITION = {
  EDITION_ROUTES: [{ path: '/hosted-extra', element: <HostedPage /> }],
  EDITION_PUBLIC_ROUTES: [],
  EDITION_DESKTOP_NAV: [
    { to: '/hosted-extra', label: 'Hosted', end: true, icon: Wallet },
  ],
  EDITION_SETTINGS_ENTRIES: [],
  bootEdition: mock(() => {}),
  EditionMounts: null,
};

const live = hostSurface(false, FAKE_EDITION);
const paper = hostSurface(true, FAKE_EDITION);
const liveBrand = productBrand(false, t);
const paperBrand = productBrand(true, t);

describe('brand', () => {
  test.skipIf(PAPER_ONLY_BUILD)(
    'live: exactly the strings and marks the terminal always had',
    () => {
      expect(liveBrand).toEqual({
        paper: false,
        name: 'Hoko Terminal',
        shortName: 'Hoko Terminal',
        logo: '/logo.svg',
        appIcon: '/pwa-192.png',
        chartMark: null,
        loginTagline: [
          'auth-trade-through-own-exchange-account-funds',
          'auth-sign-connect-api-set-up-tp',
        ],
        installTitle: 'shell-add-hoko-terminal-home-screen',
        installOpenFromHome: 'shell-go-home-screen-open-hoko-terminal',
        installGuideDesc: 'shell-open-from-home-screen-icon-full',
        installHintIos: 'shell-opens-full-screen-receives-fill-liquidation',
      });
      expect(BRAND).toBe(liveBrand);
      expect(WATERMARK_BRAND).toBe('Hoko Terminal');
    },
  );

  test('paper: Hoko Paper Trading, short name Hoko Terminal, paper icons', () => {
    expect(paperBrand.name).toBe(t('paper-brand-name'));
    expect(paperBrand.shortName).toBe('Hoko Terminal');
    expect(paperBrand.logo).toBe(PAPER_ICON.svg);
    expect(paperBrand.appIcon).toBe(PAPER_ICON.pwa192);
    expect(paperBrand.chartMark).toBe('paper-chart-watermark');
    expect(t(paperBrand.installOpenFromHome)).toContain(paperBrand.shortName);
    for (const key of [
      ...paperBrand.loginTagline,
      paperBrand.installTitle,
      paperBrand.installGuideDesc,
      paperBrand.installHintIos,
    ]) {
      expect(t(key)).not.toContain('Hoko Terminal');
      expect(t(key).toLowerCase()).not.toContain('push');
      expect(t(key)).not.toContain('Telegram');
    }
  });

  test('every paper icon the head and manifest point at is generated', async () => {
    const files = [
      ...Object.values(PAPER_ICON),
      '/paper-pwa-512.png',
      '/paper-pwa-maskable-512.png',
    ];
    for (const f of files) {
      const file = Bun.file(new URL(`../public${f}`, import.meta.url));
      expect(await file.exists()).toBe(true);
    }
  });
});

describe('document head', () => {
  function seedHead() {
    document.head.innerHTML = `
      <title>Hoko Terminal | Your one-stop Option and Futures trading platform</title>
      <link rel="icon" type="image/svg+xml" href="/icon.svg" />
      <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />
      <meta name="apple-mobile-web-app-title" content="Hoko Terminal" />
      <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      <link rel="manifest" href="/manifest.webmanifest" />`;
    document.title =
      'Hoko Terminal | Your one-stop Option and Futures trading platform';
  }
  const attr = (sel: string, name: string) =>
    document.head.querySelector(sel)?.getAttribute(name);

  test('live: the boot hook is the edition’s own — index.html untouched', () => {
    seedHead();
    expect(live.bootEdition).toBe(FAKE_EDITION.bootEdition);
    live.bootEdition();
    expect(document.title).toStartWith('Hoko Terminal |');
    expect(attr('link[rel="manifest"]', 'href')).toBe('/manifest.webmanifest');
    expect(attr('link[type="image/svg+xml"]', 'href')).toBe('/icon.svg');
    expect(attr('link[rel="apple-touch-icon"]', 'href')).toBe(
      '/apple-touch-icon.png',
    );
  });

  test('paper: title, favicons, iOS icon and title, manifest swapped', () => {
    seedHead();
    paper.bootEdition();
    expect(document.title).toBe(t('paper-document-title'));
    expect(attr('link[type="image/svg+xml"]', 'href')).toBe(PAPER_ICON.svg);
    expect(attr('link[type="image/png"]', 'href')).toBe(PAPER_ICON.favicon32);
    expect(attr('link[rel="apple-touch-icon"]', 'href')).toBe(
      PAPER_ICON.appleTouch,
    );
    expect(attr('meta[name="apple-mobile-web-app-title"]', 'content')).toBe(
      'Hoko Terminal',
    );
    expect(attr('link[rel="manifest"]', 'href')).toBe(
      '/manifest-paper.webmanifest',
    );
    document.documentElement.removeAttribute('data-paper-host');
  });
});

describe('nav', () => {
  const paths = (items: { to: string }[]) => items.map((i) => i.to);

  test('live: unchanged, edition entries included', () => {
    expect(paths(desktopNav(live))).toEqual([
      '/',
      '/markets',
      '/options',
      '/perps',
      '/assets',
      '/hosted-extra',
    ]);
    expect(paths(mobileTabs(live))).toEqual([
      '/',
      '/options',
      '/perps',
      '/assets',
      '/settings',
    ]);
    expect(desktopNav(live).map((i) => i.label)).toEqual([
      t('shell-dashboard'),
      t('markets-nav'),
      t('shell-options'),
      t('shell-nav-perps'),
      t('shell-assets'),
      'Hosted',
    ]);
  });

  test('paper: 工作台 / 行情 / 期权 / 合约 / 资产 only (+ 账户 tab on phones)', () => {
    expect(paths(desktopNav(paper))).toEqual([
      '/',
      '/markets',
      '/options',
      '/perps',
      '/assets',
    ]);
    expect(paths(mobileTabs(paper))).toEqual([
      '/',
      '/options',
      '/perps',
      '/assets',
      '/settings',
    ]);
    expect([...PAPER_NAV_PATHS]).toEqual([
      '/',
      '/markets',
      '/options',
      '/perps',
      '/assets',
      '/settings',
    ]);
    expect(paper.hiddenPaths.has('/copy-trading')).toBe(true);
  });
});

describe('dashboard', () => {
  test('live: the same entries, the checklist, no top card', () => {
    expect(dashboardEntries(live).map((e) => [e.to, e.label])).toEqual([
      ['/options', t('misc-options-buy-call')],
      ['/options', t('misc-options-buy-put')],
      ['/perps', t('misc-perps-long-short')],
    ]);
    expect(live.onboardingTasks).toBe(true);
    expect(live.perpsOnly).toBe(false);
    expect(live.DashboardTop).toBeNull();
    const ideas = [
      { kind: 'option_steady' },
      { kind: 'funding_turned_negative' },
    ];
    expect(hostOpportunities(ideas, live)).toEqual(ideas);
  });

  test('paper: options and perps (epic #1997) — no copy trading, no checklist', () => {
    expect(dashboardEntries(paper).map((e) => e.to)).toEqual([
      '/options',
      '/options',
      '/perps',
    ]);
    expect(paper.onboardingTasks).toBe(false);
    expect(paper.perpsOnly).toBe(false);
    expect(paper.DashboardTop).toBe(PaperLiveCta);
    const ideas = [
      { kind: 'option_steady' },
      { kind: 'funding_turned_negative' },
    ];
    expect(hostOpportunities(ideas, paper)).toEqual(ideas);
  });
});

describe('top-left', () => {
  test('live keeps its logo link; paper gets the switcher', () => {
    expect(live.TopLeftBrand).toBeNull();
    expect(paper.TopLeftBrand).toBe(PaperProductSwitcher);
  });

  test('switcher: Terminal on the same market, paper current', () => {
    const items = productSwitcherItems(paperBrand, {
      exchange: 'bitget',
      symbol: 'ETH-USDT-PERP',
    });
    expect(items.map((i) => [i.key, i.name, i.href, i.current])).toEqual([
      [
        'terminal',
        'Hoko Terminal',
        perpsUrl(LIVE_ORIGIN, { exchange: 'bitget', symbol: 'ETH-USDT-PERP' }),
        false,
      ],
      ['paper', t('paper-brand-name'), '/', true],
    ]);
    expect(items[0]?.href).toStartWith(`${LIVE_ORIGIN}/perps?ex=bitget`);
  });

  test('switcher trigger shows the paper name and logo', () => {
    const { container } = render(
      wrap(<PaperProductSwitcher brand={paperBrand} />),
    );
    const button = within(container).getByRole('button', {
      name: t('paper-switcher-label'),
    });
    expect(button.textContent).toBe(t('paper-brand-name'));
    expect(button.querySelector('img')?.getAttribute('src')).toBe(
      PAPER_ICON.svg,
    );
  });
});

describe('ways to Hoko Terminal', () => {
  test('dashboard card links to the live binding wizard', () => {
    const { container } = render(wrap(<PaperLiveCta />));
    const link = within(container).getByRole('link');
    expect(link.getAttribute('href')).toBe(liveBindingUrl());
    expect(liveBindingUrl()).toBe(`${LIVE_ORIGIN}/api-binding`);
    expect(container.textContent).toContain(t('paper-live-cta-title'));
    expect(container.textContent).toContain(t('paper-live-cta-desc'));
  });

  test(`analysis prompt only from ${PAPER_LIVE_CTA_MIN_TRADES} closed trades`, () => {
    expect(PAPER_LIVE_CTA_MIN_TRADES).toBe(10);
    const below = render(
      wrap(
        <PaperAnalyticsLiveCta closedTrades={PAPER_LIVE_CTA_MIN_TRADES - 1} />,
      ),
    );
    expect(below.container.textContent).toBe('');
    below.unmount();
    const { container } = render(
      wrap(<PaperAnalyticsLiveCta closedTrades={PAPER_LIVE_CTA_MIN_TRADES} />),
    );
    expect(container.textContent).toContain(
      t('paper-analytics-live-cta-desc', { count: PAPER_LIVE_CTA_MIN_TRADES }),
    );
    expect(within(container).getByRole('link').getAttribute('href')).toBe(
      liveBindingUrl(),
    );
  });

  test('login: live page as before, paper page branded with the footer', () => {
    expect(live.LoginFooter).toBeNull();
    expect(paper.LoginFooter).toBe(PaperLoginLiveHint);

    const liveView = render(
      wrap(<LoginPage brand={liveBrand} Footer={null} />),
    );
    const l = within(liveView.container);
    expect(l.getByRole('heading').textContent).toBe('Hoko Terminal');
    expect(l.getByAltText('Hoko').getAttribute('src')).toBe('/logo.svg');
    expect(liveView.container.textContent).toContain(
      t('auth-trade-through-own-exchange-account-funds'),
    );
    expect(
      liveView.container.querySelector('[data-paper-login-live-hint]'),
    ).toBeNull();
    liveView.unmount();

    const paperView = render(
      wrap(<LoginPage brand={paperBrand} Footer={PaperLoginLiveHint} />),
    );
    const p = within(paperView.container);
    expect(p.getByRole('heading').textContent).toBe(t('paper-brand-name'));
    expect(p.getByAltText('Hoko').getAttribute('src')).toBe(PAPER_ICON.svg);
    expect(paperView.container.textContent).toContain(
      t('paper-login-tagline-1'),
    );
    expect(paperView.container.textContent).not.toContain(
      t('auth-trade-through-own-exchange-account-funds'),
    );
    const hint = p.getByRole('link', { name: t('paper-go-to-terminal') });
    expect(hint.getAttribute('href')).toBe(LIVE_ORIGIN);
  });
});

describe('notification settings', () => {
  test('push / Telegram cards: live only', () => {
    expect(live.pushChannels).toBe(true);
    expect(paper.pushChannels).toBe(false);
  });

  test('live: every category row, labels as defined', () => {
    expect(live.notificationRows(NOTIFICATION_SETTINGS)).toBe(
      NOTIFICATION_SETTINGS,
    );
  });

  test('paper: no account-problem row; expiry as on live (options trade on paper, epic #1997)', () => {
    const rows = paper.notificationRows(NOTIFICATION_SETTINGS);
    expect(rows.map((r) => r.id)).toEqual([
      'fill',
      'tpsl',
      'expiry',
      'liq',
      'price',
    ]);
    for (const r of rows)
      expect(r).toBe(
        NOTIFICATION_SETTINGS.find(
          (x) => x.id === r.id,
        ) as (typeof rows)[number],
      );
  });

  test('settings page: language line and the connected-exchanges line', () => {
    expect(languageRowDesc(live)).toBe(
      'shell-used-interface-push-notifications',
    );
    expect(languageRowDesc(paper)).toBe('paper-language-desc');
    expect(t(languageRowDesc(paper)).toLowerCase()).not.toContain('push');
    expect(live.binding).toBe(true);
    expect(paper.binding).toBe(false);
  });

  test('live: push channel term on the category rows', () => {
    const { container } = render(
      wrap(
        <NotificationCategoryList
          pushChannels
          rows={live.notificationRows(NOTIFICATION_SETTINGS)}
        />,
      ),
    );
    expect(
      within(container).getAllByRole('button', {
        name: t('misc-label-desc', {
          label: t('misc-push'),
          desc: t('misc-system-push-which-arrives-app-closed'),
        }),
      }).length,
    ).toBeGreaterThan(0);
  });

  test('paper: in-app only, nothing names Telegram or push', () => {
    const { container } = render(
      wrap(
        <NotificationCategoryList
          pushChannels={false}
          rows={paper.notificationRows(NOTIFICATION_SETTINGS)}
        />,
      ),
    );
    expect(container.textContent).not.toContain('Telegram');
    expect(container.textContent).not.toContain(t('misc-push'));
    expect(container.textContent).not.toContain(
      t('notify-account-problems-api-key-invalid-ip'),
    );
    expect(container.textContent).toContain(
      t('notify-expiry-alerts-option-expiry-order-lifetime'),
    );
    expect(
      within(container).getAllByRole('button', {
        name: t('misc-label-desc', {
          label: t('misc-app'),
          desc: t('misc-recorded-notification-center-every-category-recorded'),
        }),
      }).length,
    ).toBeGreaterThan(0);
    for (const b of within(container).queryAllByRole('button'))
      expect(b.getAttribute('aria-label') ?? '').not.toContain('Telegram');
  });

  test('both hosts: channel tags never wrap, the description does', () => {
    for (const [pushChannels, host] of [
      [true, live],
      [false, paper],
    ] as const) {
      const { container } = render(
        wrap(
          <NotificationCategoryList
            pushChannels={pushChannels}
            rows={host.notificationRows(NOTIFICATION_SETTINGS)}
          />,
        ),
      );
      const tags = [...container.querySelectorAll('[data-channel-tag]')];
      expect(tags.length).toBe(
        host.notificationRows(NOTIFICATION_SETTINGS).length,
      );
      for (const tag of tags) {
        expect(tag.className.split(' ')).toContain('whitespace-nowrap');
        const right = tag.parentElement as HTMLElement;
        expect(right.className.split(' ')).toContain('shrink-0');
        const label = right.previousElementSibling as HTMLElement;
        expect(label.className.split(' ')).toContain('min-w-0');
      }
      const exception = container.querySelector('[data-quiet-exception]');
      expect(exception?.textContent).toBe(
        t('misc-liquidation-broken-stop-alerts-excepted'),
      );
      expect(exception?.parentElement?.className).toBe('min-w-0');
      container.remove();
    }
  });

  test('English "{channel} only", not "only {channel}"', () => {
    const { container } = render(
      wrap(
        <NotificationCategoryList
          pushChannels={false}
          rows={paper.notificationRows(NOTIFICATION_SETTINGS)}
        />,
      ),
    );
    const tag = container.querySelector('[data-channel-tag]');
    expect(tag?.textContent).toBe(`${t('misc-app')} only`);
  });
});

describe('login consent sentence (#1930)', () => {
  test.skipIf(PAPER_ONLY_BUILD)(
    'paper host leaves options out; live unchanged',
    () => {
      const liveBox = render(
        wrap(<LegalConsentCheckbox checked={false} onChange={() => {}} />),
      );
      expect(liveBox.container.textContent).toContain(
        'digital-asset and options trading',
      );
      liveBox.unmount();
      const paperBox = render(
        wrap(
          <LegalConsentCheckbox checked={false} onChange={() => {}} paper />,
        ),
      );
      expect(paperBox.container.textContent).toContain(
        'high risks of digital-asset trading',
      );
      expect(paperBox.container.textContent).not.toContain('options');
    },
  );
});

describe('status bar', () => {
  test('paper: 「（paper模式）」 fixed after the connection status', () => {
    const box = render(<PaperModeTag paper />);
    expect(box.container.textContent).toBe(t('paper-statusbar-mode'));
  });

  test('live: nothing', () => {
    const box = render(<PaperModeTag paper={false} />);
    expect(box.container.textContent).toBe('');
  });
});

describe('chart watermark', () => {
  test('live: the demo line, only when the page asks', () => {
    expect(chartMarkLine(false, liveBrand)).toEqual({
      text: 'shell-demo',
      on: false,
    });
    expect(chartMarkLine(true, liveBrand)).toEqual({
      text: 'shell-demo',
      on: true,
    });
  });

  test('paper: 「模拟交易」 on by default, demo account or not', () => {
    for (const demo of [false, true])
      expect(chartMarkLine(demo, paperBrand)).toEqual({
        text: 'paper-chart-watermark',
        on: true,
      });
    expect(t('paper-chart-watermark')).toBe('Paper Trading');
  });

  test('paper: the chart setting turns 「模拟交易」 off', () => {
    expect(DEFAULT_PERP_CHART_LAYERS.paperWatermark).toBe(true);
    for (const demo of [false, true])
      expect(chartMarkLine(demo, paperBrand, false)).toEqual({
        text: 'paper-chart-watermark',
        on: false,
      });
  });

  test('live: the paper setting never touches the demo line', () => {
    expect(chartMarkLine(true, liveBrand, false)).toEqual({
      text: 'shell-demo',
      on: true,
    });
  });

  test('basic chart: the line is mounted with the host text and shown', () => {
    const box = document.createElement('div');
    box.innerHTML =
      '<div class="vela-watermark"><span>BTC-USDT-PERP · 15m</span></div>';
    const line = chartMarkLine(false, paperBrand);
    expect(mountWatermarkBrand(box, undefined, 'OKX', t(line.text))).toBe(true);
    setDemoWatermark(box, line.on);
    expect(box.querySelector('.hoko-watermark-demo')?.textContent).toBe(
      'Paper Trading',
    );
    expect(box.getAttribute('data-demo-watermark')).toBe('on');
    expect(
      box.querySelector('.hoko-watermark-demo')?.hasAttribute('data-long'),
    ).toBe(true);
  });

  test('basic chart, live: the demo line mounted hidden, as before', () => {
    const box = document.createElement('div');
    box.innerHTML =
      '<div class="vela-watermark"><span>BTC-USDT-PERP · 15m</span></div>';
    const line = chartMarkLine(false, liveBrand);
    mountWatermarkBrand(box, undefined, 'OKX', t(line.text));
    setDemoWatermark(box, line.on);
    const demo = box.querySelector('.hoko-watermark-demo');
    expect(demo?.textContent).toBe(t('shell-demo'));
    expect(demo?.hasAttribute('data-long')).toBe(false);
    expect(box.hasAttribute('data-demo-watermark')).toBe(false);
  });
});
