import { PAPER_PUBLIC_OFFER } from '@/components/paper-public-offer';
import type { WebEdition } from '@/edition-types';

export const EDITION_ROUTES: WebEdition['EDITION_ROUTES'] = [];

export const EDITION_PUBLIC_ROUTES: WebEdition['EDITION_PUBLIC_ROUTES'] = [];

export const EDITION_DESKTOP_NAV: WebEdition['EDITION_DESKTOP_NAV'] = [];

export const EDITION_SETTINGS_ENTRIES: WebEdition['EDITION_SETTINGS_ENTRIES'] =
  [];

export const bootEdition: WebEdition['bootEdition'] = () => {};

export const EditionMounts: WebEdition['EditionMounts'] = null;

export const EDITION_BIND_CHECK_ROWS: WebEdition['EDITION_BIND_CHECK_ROWS'] =
  [];

export const ExchangeManageBanner: WebEdition['ExchangeManageBanner'] = null;

export const EDITION_BIND_CLAIM: WebEdition['EDITION_BIND_CLAIM'] = null;

export const ExchangeManageExtraRows: WebEdition['ExchangeManageExtraRows'] =
  null;

export const EDITION_SERVICE_LINKS: WebEdition['EDITION_SERVICE_LINKS'] = null;

export const PaperLiveOffer: WebEdition['PaperLiveOffer'] = PAPER_PUBLIC_OFFER;
