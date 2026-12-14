import {
  ArrowDownUp,
  CandlestickChart,
  Grid2x2,
  LayoutGrid,
  User,
  Wallet,
} from 'lucide-react';
import { HOST, type HostSurface, hostNavFilter } from '@/host-edition';
import { t } from '@/i18n';
import { MARKETS_PATH } from '@/lib/markets/nav';

export function desktopNav(host: HostSurface = HOST) {
  return [
    { to: '/', label: t('shell-dashboard'), end: true, icon: LayoutGrid },
    { to: MARKETS_PATH, label: t('markets-nav'), end: true, icon: Grid2x2 },
    {
      to: '/options',
      label: t('shell-options'),
      end: false,
      icon: CandlestickChart,
    },
    {
      to: '/perps',
      label: t('shell-nav-perps'),
      end: true,
      icon: ArrowDownUp,
    },
    { to: '/assets', label: t('shell-assets'), end: true, icon: Wallet },
    ...host.editionDesktopNav,
  ].filter(hostNavFilter(host));
}

export function mobileTabs(host: HostSurface = HOST) {
  return [
    { to: '/', label: t('shell-dashboard'), icon: LayoutGrid, end: true },
    {
      to: '/options',
      label: t('shell-options'),
      icon: CandlestickChart,
      end: false,
    },
    {
      to: '/perps',
      label: t('shell-nav-perps'),
      icon: ArrowDownUp,
      end: true,
    },
    { to: '/assets', label: t('shell-assets'), icon: Wallet, end: true },
    { to: '/settings', label: t('shell-account'), icon: User, end: false },
  ].filter(hostNavFilter(host));
}
