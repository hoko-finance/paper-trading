import { z } from 'zod';

export const DEFAULT_BROKER_CODES = {
  okx: '3ff944e01c2bBCDE',
  bitget: 'eer21',
  deribit: '',
} as const;

export type BrokerCodeExchange = keyof typeof DEFAULT_BROKER_CODES;

export const OKX_BROKER_CODE_RE = /^[A-Za-z0-9]{1,16}$/;

export function brokerCodeEnv(exchange: BrokerCodeExchange) {
  return z
    .preprocess(
      (v) => (typeof v === 'string' ? v.trim() || undefined : v),
      z.string().default(DEFAULT_BROKER_CODES[exchange]),
    )
    .refine((v) => exchange !== 'okx' || OKX_BROKER_CODE_RE.test(v), {
      message: 'OKX broker code 必须是 1-16 位字母数字（会原样进下单的 tag）',
    });
}
