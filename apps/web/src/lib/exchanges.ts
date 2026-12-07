import {
  type AccountLimits,
  DEFAULT_MAX_ACCOUNTS_PER_EXCHANGE,
  DEFAULT_MAX_ACCOUNTS_PER_USER,
  MULTI_ACCOUNTS_PER_EXCHANGE,
} from '@hoko/schemas';

const DEFAULT_LIMITS: AccountLimits = {
  perExchange: DEFAULT_MAX_ACCOUNTS_PER_EXCHANGE,
  perUser: DEFAULT_MAX_ACCOUNTS_PER_USER,
};

import { t } from '@/i18n';

export const EXCHANGES = [
  {
    id: 'okx',
    logo: '/images/logos/okx-black-and-white.svg',
    name: 'OKX',
    desc: t('shell-spot-perps-options-us-stocks'),
    needPassphrase: true,
    supportsSimulated: true,
  },
  {
    id: 'bitget',
    logo: '/images/logos/bitget.svg',
    name: 'Bitget',
    desc: t('shell-spot-perps-options-us-stocks'),
    needPassphrase: true,
    supportsSimulated: true,
  },
  {
    id: 'deribit',
    logo: '/images/logos/deribit.svg',
    name: 'Deribit',
    desc: t('shell-spot-options'),
    needPassphrase: false,
    supportsSimulated: true,
  },
] as const;

export type ExchangeMeta = (typeof EXCHANGES)[number];

export function exchangeName(id: string): string {
  return EXCHANGES.find((e) => e.id === id)?.name ?? id;
}

export function bindEntryLabel(
  boundExchanges: readonly string[],
  limits: AccountLimits = DEFAULT_LIMITS,
  multi: boolean = MULTI_ACCOUNTS_PER_EXCHANGE,
): string {
  return canBindMore(boundExchanges, limits, multi)
    ? t('shell-connect-another-exchange-api')
    : t('shell-manage-exchange-apis');
}

export function canBindMore(
  boundExchanges: readonly string[],
  limits: AccountLimits = DEFAULT_LIMITS,
  multi: boolean = MULTI_ACCOUNTS_PER_EXCHANGE,
): boolean {
  const known = boundExchanges.filter((id) =>
    EXCHANGES.some((e) => e.id === id),
  );
  if (!multi) {
    const bound = new Set(known);
    return EXCHANGES.some((e) => !bound.has(e.id));
  }
  if (boundExchanges.length >= limits.perUser) return false;
  return EXCHANGES.some(
    (e) => !exchangeFull(boundExchanges, e.id, limits, multi),
  );
}

export function exchangeFull(
  boundExchanges: readonly string[],
  exchange: string,
  limits: AccountLimits = DEFAULT_LIMITS,
  multi: boolean = MULTI_ACCOUNTS_PER_EXCHANGE,
): boolean {
  const here = boundExchanges.filter((id) => id === exchange).length;
  if (!multi) return here > 0;
  return here >= limits.perExchange || boundExchanges.length >= limits.perUser;
}
