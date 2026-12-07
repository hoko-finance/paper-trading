import { z } from 'zod';

export const decimal = z
  .string()
  .max(64, 'decimal string too long')
  .regex(/^-?\d+(\.\d+)?$/, 'must be a decimal string');
export type Decimal = z.infer<typeof decimal>;

export const positiveDecimal = decimal.refine((v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0;
}, 'must be a positive finite decimal');

export const timestampMs = z.number().int().nonnegative();

export const historyRangeQuery = {
  fromTs: z.coerce.number().int().nonnegative().optional(),
  toTs: z.coerce.number().int().nonnegative().optional(),
};

export const CONDITIONAL_LIMIT_TTL_MINUTES = 30;
