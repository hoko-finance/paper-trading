import { z } from 'zod';
import { DEFAULT_EDITION } from './edition';

export const HOKO_EDITIONS = ['oss', 'cloud'] as const;
export type HokoEdition = (typeof HOKO_EDITIONS)[number];

export function hokoEditionEnv() {
  return z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.enum(HOKO_EDITIONS).default(DEFAULT_EDITION),
  );
}
