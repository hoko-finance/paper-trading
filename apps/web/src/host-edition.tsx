import type { ExchangeId } from '@hoko/schemas';
import type { ComponentType, ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { PaperAnalyticsTab } from '@/components/paper-analytics';
import { PaperBanner } from '@/components/paper-banner';
import { PaperEnsureGate } from '@/components/paper-ensure-gate';
import { PaperEntryButton } from '@/components/paper-entry-button';
import { PaperLiveCta, PaperLoginLiveHint } from '@/components/paper-live-cta';
import { PaperProductSwitcher } from '@/components/paper-product-switcher';
import {
  PaperEquityBlock,
  PaperWalletCard,
  PaperWalletSummary,
} from '@/components/paper-wallet-summary';
import {
  bootEdition,
  EDITION_DESKTOP_NAV,
  EDITION_PUBLIC_ROUTES,
  EDITION_ROUTES,
  EDITION_SETTINGS_ENTRIES,
  EditionMounts,
} from '@/edition';
import type { WebEdition } from '@/edition-types';
import { currentLang, t } from '@/i18n';
import { applyPaperDocument } from '@/lib/host-document';
import type { NotificationChannelSetting } from '@/lib/notifications';
import { useNoResetBoundaries, usePaperResetBoundaries } from '@/lib/paper-api';
import { IS_PAPER_HOST, PAPER_ENTRY_ENABLED } from '@/lib/paper-mode';
import { PAPER_SHORT_NAME } from '@/lib/pwa-manifest';

export interface HostSurface {
  paper: boolean;
  binding: boolean;
  pushChannels: boolean;
  marketDataKeys: boolean;
  hiddenPaths: ReadonlySet<string>;
  navPaths: ReadonlySet<string> | null;
  perpsOnly: boolean;
  onboardingTasks: boolean;
  TopLeftBrand: ComponentType | null;
  DashboardTop: ComponentType | null;
  LoginFooter: ComponentType | null;
  notificationRows: (
    rows: readonly NotificationChannelSetting[],
  ) => readonly NotificationChannelSetting[];
  editionRoutes: WebEdition['EDITION_ROUTES'];
  editionPublicRoutes: WebEdition['EDITION_PUBLIC_ROUTES'];
  editionDesktopNav: WebEdition['EDITION_DESKTOP_NAV'];
  editionSettingsEntries: WebEdition['EDITION_SETTINGS_ENTRIES'];
  bootEdition: WebEdition['bootEdition'];
  EditionMounts: WebEdition['EditionMounts'];
  BootGate: ComponentType<{ children: ReactNode }> | null;
  Banner: ComponentType | null;
  AssetsSummary: ComponentType | null;
  AssetsExtraTab: {
    key: string;
    label: () => string;
    Component: ComponentType;
  } | null;
  useResetBoundaries: () => readonly number[];
  DashboardEquity: ComponentType | null;
  DashboardWallet: ComponentType<{ className?: string }> | null;
  PerpsVenueExtra: ComponentType<{
    exchange: ExchangeId | undefined;
    symbol: string;
  }> | null;
}

export const PAPER_HIDDEN_PATHS = [
  '/api-binding',
  '/exchange-api',
  '/register/:exchange',
  '/deposit',
  '/copy-trading',
] as const;

export const PAPER_NAV_PATHS = [
  '/',
  '/markets',
  '/options',
  '/perps',
  '/assets',
  '/settings',
] as const;

type EditionPart = Pick<
  WebEdition,
  | 'EDITION_ROUTES'
  | 'EDITION_PUBLIC_ROUTES'
  | 'EDITION_DESKTOP_NAV'
  | 'EDITION_SETTINGS_ENTRIES'
  | 'bootEdition'
  | 'EditionMounts'
>;

const ACTIVE_EDITION: EditionPart = {
  EDITION_ROUTES,
  EDITION_PUBLIC_ROUTES,
  EDITION_DESKTOP_NAV,
  EDITION_SETTINGS_ENTRIES,
  bootEdition,
  EditionMounts,
};

const TO_PERPS = <Navigate to='/perps' replace />;

function bootPaperDocument(): void {
  document.documentElement.setAttribute('data-paper-host', '');
  applyPaperDocument(document, {
    title: t('paper-document-title'),
    shortName: PAPER_SHORT_NAME,
    lang: currentLang(),
  });
}

export function hostSurface(
  paper: boolean,
  edition: EditionPart = ACTIVE_EDITION,
  paperEntry: boolean = PAPER_ENTRY_ENABLED,
): HostSurface {
  if (!paper) {
    return {
      paper,
      binding: true,
      pushChannels: true,
      marketDataKeys: true,
      hiddenPaths: new Set(),
      navPaths: null,
      perpsOnly: false,
      onboardingTasks: true,
      TopLeftBrand: null,
      DashboardTop: null,
      LoginFooter: null,
      notificationRows: (rows) => rows,
      editionRoutes: edition.EDITION_ROUTES,
      editionPublicRoutes: edition.EDITION_PUBLIC_ROUTES,
      editionDesktopNav: edition.EDITION_DESKTOP_NAV,
      editionSettingsEntries: edition.EDITION_SETTINGS_ENTRIES,
      bootEdition: edition.bootEdition,
      EditionMounts: edition.EditionMounts,
      BootGate: null,
      Banner: null,
      AssetsSummary: null,
      AssetsExtraTab: null,
      useResetBoundaries: useNoResetBoundaries,
      DashboardEquity: null,
      DashboardWallet: null,
      PerpsVenueExtra: paperEntry ? PaperEntryButton : null,
    };
  }
  return {
    paper,
    binding: false,
    pushChannels: false,
    marketDataKeys: false,
    hiddenPaths: new Set([
      ...PAPER_HIDDEN_PATHS,
      ...edition.EDITION_ROUTES.map((r) => r.path),
    ]),
    navPaths: new Set(PAPER_NAV_PATHS),
    perpsOnly: false,
    onboardingTasks: false,
    TopLeftBrand: PaperProductSwitcher,
    DashboardTop: PaperLiveCta,
    LoginFooter: PaperLoginLiveHint,
    notificationRows: paperNotificationRows,
    editionRoutes: edition.EDITION_ROUTES.map((r) => ({
      path: r.path,
      element: TO_PERPS,
    })),
    editionPublicRoutes: [],
    editionDesktopNav: [],
    editionSettingsEntries: [],
    bootEdition: bootPaperDocument,
    EditionMounts: null,
    BootGate: PaperEnsureGate,
    Banner: PaperBanner,
    AssetsSummary: PaperWalletSummary,
    AssetsExtraTab: {
      key: 'paper-analytics',
      label: () => t('paper-analytics-tab'),
      Component: PaperAnalyticsTab,
    },
    useResetBoundaries: usePaperResetBoundaries,
    DashboardEquity: PaperEquityBlock,
    DashboardWallet: PaperWalletCard,
    PerpsVenueExtra: null,
  };
}

export const HOST: HostSurface = hostSurface(IS_PAPER_HOST);

export function paperNotificationRows(
  rows: readonly NotificationChannelSetting[],
): readonly NotificationChannelSetting[] {
  return rows.filter((r) => r.id !== 'account');
}

export function hostNavFilter(
  host: HostSurface = HOST,
): (item: { to: string }) => boolean {
  return (item) =>
    !host.hiddenPaths.has(item.to) &&
    (host.navPaths === null || host.navPaths.has(item.to));
}

export function hostRouteElement(
  path: string,
  element: ReactNode,
  host: HostSurface = HOST,
): ReactNode {
  return host.hiddenPaths.has(path) ? TO_PERPS : element;
}
