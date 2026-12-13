import type { ApiKeyCheckResult, ExchangeId } from '@hoko/schemas';
import type { QueryClient } from '@tanstack/react-query';
import type { LucideIcon } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import type { EXCHANGES } from '@/lib/exchanges';

export interface EditionRoute {
  path: string;
  element: ReactNode;
}

export interface EditionNavItem {
  to: string;
  label: string;
  end: boolean;
  icon: LucideIcon;
}

export interface EditionSettingsEntry {
  to: string;
  label: string;
  desc: string;
  icon: LucideIcon;
  mobileOnly?: boolean;
}

export type BindCheckTone = 'ok' | 'warn' | 'down' | 'faint';

export interface BindCheckRow {
  label: string;
  expect: string;
  result: (
    c: ApiKeyCheckResult,
    exchangeId: string,
  ) => { text: string; tone: BindCheckTone };
  available?: (ctx: {
    exchange: (typeof EXCHANGES)[number];
    check: ApiKeyCheckResult | null;
  }) => boolean;
  ResultText?: ComponentType<{ check: ApiKeyCheckResult; exchangeId: string }>;
}

export interface BindKeyGuide {
  intro: string;
  steps: { label: string; text: string; tone?: 'warn' }[];
}

export type BindClaimResult =
  | { ok: true }
  | { ok: false; error: string; egressIps?: string[] };

export interface BindClaimMode {
  optionLabel: string;
  optionDesc: string;
  exchanges: readonly ExchangeId[];
  heading: string;
  keyTitle: string;
  guide: Partial<Record<ExchangeId, BindKeyGuide>>;
  panelTitle: string;
  checkRows: readonly { label: string; expect: string }[];
  idleHint: string;
  checkingHint: string;
  footnote: string;
  submitLabel: string;
  submittingLabel: string;
  submit: (
    payload: {
      exchange: ExchangeId;
      apiKey: string;
      apiSecret: string;
      passphrase: string;
    },
    queryClient: QueryClient,
  ) => Promise<BindClaimResult>;
  errorTitle: (error: string) => string;
  errorText: (error: string) => string;
  successToast: string;
}

export type ExchangeManageExtraRows = ComponentType<{
  exchange: ExchangeId;
  exchangeName: string;
}>;

export interface EditionServiceLinks {
  statusPage: string;
  supportEmail: string;
}

export interface WebEdition {
  EDITION_ROUTES: readonly EditionRoute[];
  EDITION_PUBLIC_ROUTES: readonly EditionRoute[];
  EDITION_DESKTOP_NAV: readonly EditionNavItem[];
  EDITION_SETTINGS_ENTRIES: readonly EditionSettingsEntry[];
  bootEdition: () => void;
  EditionMounts: ComponentType | null;
  EDITION_BIND_CHECK_ROWS: readonly BindCheckRow[];
  ExchangeManageBanner: ComponentType | null;
  EDITION_BIND_CLAIM: BindClaimMode | null;
  ExchangeManageExtraRows: ExchangeManageExtraRows | null;
  EDITION_SERVICE_LINKS: EditionServiceLinks | null;
  PaperLiveOffer: PaperLiveOffer | null;
}

export interface PaperLiveOffer {
  CardLine: ComponentType;
  TipText: ComponentType;
}
