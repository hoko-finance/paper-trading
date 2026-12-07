import { type MessageKey, t as translate } from '@/i18n';
import { IS_PAPER_HOST } from '@/lib/paper-mode';
import { PAPER_SHORT_NAME } from '@/lib/pwa-manifest';

export interface ProductBrand {
  paper: boolean;
  name: string;
  shortName: string;
  logo: string;
  appIcon: string;
  chartMark: MessageKey | null;
  loginTagline: readonly [MessageKey, MessageKey];
  installTitle: MessageKey;
  installOpenFromHome: MessageKey;
  installGuideDesc: MessageKey;
  installHintIos: MessageKey;
}

const LIVE_BRAND: ProductBrand = {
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
};

export const PAPER_ICON = {
  svg: '/paper-icon.svg',
  favicon32: '/paper-favicon-32.png',
  appleTouch: '/paper-apple-touch-icon.png',
  pwa192: '/paper-pwa-192.png',
} as const;

export function productBrand(
  paper: boolean,
  t: (key: MessageKey) => string,
): ProductBrand {
  if (!paper) return LIVE_BRAND;
  return {
    paper,
    name: t('paper-brand-name'),
    shortName: PAPER_SHORT_NAME,
    logo: PAPER_ICON.svg,
    appIcon: PAPER_ICON.pwa192,
    chartMark: 'paper-chart-watermark',
    loginTagline: ['paper-login-tagline-1', 'paper-login-tagline-2'],
    installTitle: 'paper-install-title',
    installOpenFromHome: 'paper-install-open-from-home',
    installGuideDesc: 'paper-install-guide-desc',
    installHintIos: 'shell-opens-full-screen-like-app-one',
  };
}

export const BRAND: ProductBrand = productBrand(IS_PAPER_HOST, translate);
