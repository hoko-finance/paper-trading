import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PAPER_ONLY_BUILD } from '@hoko/schemas';
import {
  envSchema as apiEnvSchema,
  parseDotenv as apiParseDotenv,
} from '../apps/api/src/lib/env';
import {
  envSchema as engineEnvSchema,
  parseDotenv as engineParseDotenv,
} from '../apps/engine/src/lib/env';

const text = readFileSync(
  fileURLToPath(new URL('../.env.example', import.meta.url)),
  'utf8',
);

const DEV = { NODE_ENV: 'development' };

const MUST_FILL = {
  CREDENTIALS_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
};
const withMustFill = (vars: Record<string, string>) => {
  const out = { ...vars };
  for (const [k, v] of Object.entries(MUST_FILL)) if (!out[k]) out[k] = v;
  return out;
};

const apps = [
  { name: 'api', schema: apiEnvSchema, parse: apiParseDotenv },
  { name: 'engine', schema: engineEnvSchema, parse: engineParseDotenv },
] as const;

describe.skipIf(PAPER_ONLY_BUILD)(
  '.env.example copied verbatim to .env passes envSchema',
  () => {
    for (const { name, schema, parse } of apps) {
      test(name, () => {
        const vars = parse(text);
        expect(vars.DATABASE_URL).toBeTruthy();
        const r = schema.safeParse({ ...withMustFill(vars), ...DEV });
        if (!r.success) {
          expect(
            r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
          ).toEqual([]);
        }
        expect(r.success).toBe(true);
      });
    }
  },
);

describe('defaults written in .env.example comments match the schema defaults', () => {
  const commented = [...text.matchAll(/^#\s*([A-Z][A-Z0-9_]*)=(\d+)\s*$/gm)];

  test.skipIf(PAPER_ONLY_BUILD)(
    'finds at least the three WS_MAX_* entries (guards against a regex mismatch passing vacuously)',
    () => {
      const keys = commented.map((m) => m[1]);
      expect(keys).toContain('WS_MAX_CONNECTIONS_PER_IP');
      expect(keys).toContain('WS_MAX_CONNECTIONS_PER_USER');
      expect(keys).toContain('WS_MAX_MD_CHANNELS_PER_USER');
    },
  );

  for (const { name, schema } of apps) {
    test(name, () => {
      const defaults: Record<string, unknown> = schema.parse(DEV);
      for (const [, key, value] of commented) {
        if (!key || !(key in defaults)) continue;
        expect({ key, value: defaults[key] }).toEqual({
          key,
          value: Number(value),
        });
      }
    });
  }
});
