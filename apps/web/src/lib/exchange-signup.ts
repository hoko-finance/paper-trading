import { z } from 'zod';

export const SIGNUP_EXCHANGE_IDS = ['okx', 'bitget', 'deribit'] as const;
export type SignupExchangeId = (typeof SIGNUP_EXCHANGE_IDS)[number];

export type SignupBenefitKind = 'cashback' | 'discount';

export interface SignupBenefit {
  rebatePct: number;
  kind: SignupBenefitKind;
}

export interface ExchangeSignup {
  name: string;
  url: string;
  benefit: SignupBenefit | null;
}

export const DEFAULT_EXCHANGE_SIGNUPS: Record<
  SignupExchangeId,
  ExchangeSignup
> = {
  okx: {
    name: 'OKX',
    url: 'https://www.hnrvqbxkptm.org/join/HOKOMAX',
    benefit: { rebatePct: 40, kind: 'cashback' },
  },
  bitget: {
    name: 'Bitget',
    url: 'https://partner.bitget.com/bg/HOKOMAX',
    benefit: { rebatePct: 50, kind: 'cashback' },
  },
  deribit: {
    name: 'Deribit',
    url: 'https://www.deribit.com/?reg=20889.1611&q=home',
    benefit: { rebatePct: 10, kind: 'discount' },
  },
};

const overrideSchema = z.strictObject({
  url: z.url({ protocol: /^https$/ }),
  rebatePct: z.number().gt(0).max(100).optional(),
  kind: z.enum(['cashback', 'discount']).optional(),
});

const configSchema = z.strictObject({
  okx: overrideSchema.optional(),
  bitget: overrideSchema.optional(),
  deribit: overrideSchema.optional(),
});
export type ExchangeSignupConfig = z.infer<typeof configSchema>;

export function parseExchangeSignupConfig(raw: string): ExchangeSignupConfig {
  const text = raw.trim();
  if (text === '') return {};
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `EXCHANGE_SIGNUP_LINKS 不是合法 JSON：${(err as Error).message}`,
    );
  }
  const parsed = configSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `EXCHANGE_SIGNUP_LINKS 配置非法：${z.prettifyError(parsed.error)}`,
    );
  }
  return parsed.data;
}

export function resolveExchangeSignups(
  config: ExchangeSignupConfig,
): Record<SignupExchangeId, ExchangeSignup> {
  const out = { ...DEFAULT_EXCHANGE_SIGNUPS };
  for (const id of SIGNUP_EXCHANGE_IDS) {
    const o = config[id];
    if (!o) continue;
    const base = DEFAULT_EXCHANGE_SIGNUPS[id];
    out[id] = {
      name: base.name,
      url: o.url,
      benefit:
        o.rebatePct === undefined
          ? null
          : {
              rebatePct: o.rebatePct,
              kind: o.kind ?? base.benefit?.kind ?? 'cashback',
            },
    };
  }
  return out;
}

export function maxSignupRebatePct(
  signups: Record<SignupExchangeId, ExchangeSignup>,
): number | null {
  const pcts = SIGNUP_EXCHANGE_IDS.flatMap((id) => {
    const b = signups[id].benefit;
    return b ? [b.rebatePct] : [];
  });
  return pcts.length > 0 ? Math.max(...pcts) : null;
}

declare const __EXCHANGE_SIGNUP_LINKS__: string | undefined;

export const EXCHANGE_SIGNUPS = resolveExchangeSignups(
  parseExchangeSignupConfig(
    typeof __EXCHANGE_SIGNUP_LINKS__ === 'string'
      ? __EXCHANGE_SIGNUP_LINKS__
      : '',
  ),
);

export const MAX_SIGNUP_REBATE_PCT = maxSignupRebatePct(EXCHANGE_SIGNUPS);
