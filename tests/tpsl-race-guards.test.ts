import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import {
  PRE_WRITE_READ_TIMEOUT_MS,
  PUBLIC_REST_TIMEOUT_MS,
} from '@hoko/exchange-adapters';
import { PAPER_ONLY_BUILD } from '@hoko/schemas';
import {
  API_LIB_DIR,
  dirSource,
  ENGINE_CONDITIONAL_DIR,
  functionBody,
} from './helpers/source-scan';

async function read(rel: string): Promise<string> {
  return Bun.file(new URL(`../${rel}`, import.meta.url)).text();
}

const AMEND = 'apps/api/src/lib/tpsl-amend.ts';
const WORKER = 'apps/engine/src/conditional-orders/propagation-worker.ts';
const PROPAGATION = 'packages/tpsl-domain/src/propagation.ts';
const OPTION_ORDER = 'apps/api/src/lib/option-order.ts';

describe('a triggered leg is a conflict state under the lock (attach / propagation)', () => {
  test('the in-lock recheck of the attach recognizes triggered', async () => {
    const src = await read(AMEND);
    const core = src.slice(
      src.indexOf('async function attachCore'),
      src.indexOf('function errMsg'),
    );
    expect(core).toMatch(
      /hasTriggeringLegs\(db, localOrderId\)\)\s*\{\s*return fail\(409, 'tpsl_leg_triggering'\)/,
    );
  });

  test('propagation items probe triggered inside the transaction and record failed (retryable) rather than skipped', async () => {
    const src = await read(PROPAGATION);
    expect(src).toContain("status = 'triggered'");
    expect(src).toContain('tpsl_legs_triggering');
  });
});

describe('entry placement: an uncertain ACK must not resend with a new generation', () => {
  test('the catch branch of the executor persists rejected only on an explicit rejection', () => {
    const src = dirSource(ENGINE_CONDITIONAL_DIR);
    expect(src).toContain("'ack_unknown'");
    expect(src).toContain('keepGeneration');
    expect(
      dirSource(ENGINE_CONDITIONAL_DIR, { stripComments: true }),
    ).not.toContain("set({ status: 'rejected', rejectReason");
    expect(src.split("'ack_unknown'").length - 1).toBeGreaterThanOrEqual(2);
  });

  test('cleanup failure (building protection legs / linking timed_close) is a recoverable failure, not a success', () => {
    const src = dirSource(ENGINE_CONDITIONAL_DIR);
    expect(src).toContain('entry_link_failed');
    expect(src).toContain('placedLocalOrderId');
    expect(
      dirSource(ENGINE_CONDITIONAL_DIR, { stripComments: true }),
    ).not.toContain('afterEntryPlaced');
  });
});

describe('lease fencing of propagation runs', () => {
  test('the UPDATE of the claim checks lease expiry again itself (cannot trust only the candidate row snapshot)', async () => {
    const src = await read(WORKER);
    expect(src.split('leaseExpiresAt,').length - 1).toBeGreaterThanOrEqual(2);
    expect(src).toContain('sql`now()`');
  });

  test('the liveness check at the start of an item transaction must hold a row lock (for share)', async () => {
    const src = await read(PROPAGATION);
    expect(src).toContain('for share');
  });

  test('takeovers are capped (otherwise a crashed run would be taken over automatically forever)', async () => {
    const src = await read(WORKER);
    expect(src).toContain('MAX_TAKEOVERS');
  });
});

describe('lock renewal in batch and child order cancel loops', () => {
  test('tpsl orchestration does not renew per item count', async () => {
    const src = await read(AMEND);
    expect(src).toContain('lockRenewer');
    expect(src).not.toContain('% 5 === 0');
  });

  test('slow calls between renewal points sum to < the minimum remaining lock lifetime after renewal', async () => {
    const src = await read('apps/api/src/lib/perp-protection-set.ts');
    const m = src.match(/const LOCK_TTL_MS = ([\d_]+);/);
    expect(m).not.toBeNull();
    const ttl = Number((m?.[1] ?? '').replaceAll('_', ''));
    expect(ttl).toBeGreaterThan(0);
    const plan = await read('apps/api/src/lib/perp-plan.ts');
    const pm = plan.match(/const PLACE_TIMEOUT_MS = ([\d_]+);/);
    expect(pm).not.toBeNull();
    const place = Number((pm?.[1] ?? '').replaceAll('_', ''));
    const floor = ttl - ttl / 3;

    expect(PUBLIC_REST_TIMEOUT_MS).toBeGreaterThan(0);
    expect(PRE_WRITE_READ_TIMEOUT_MS).toBeGreaterThan(0);
    expect(2 * PUBLIC_REST_TIMEOUT_MS).toBeLessThan(floor);
    expect(PRE_WRITE_READ_TIMEOUT_MS).toBeLessThan(floor);
    expect(place).toBeLessThan(floor);
    expect(PRE_WRITE_READ_TIMEOUT_MS).toBeLessThan(place);
    expect(PUBLIC_REST_TIMEOUT_MS).toBeLessThan(floor);
  });

  test('the race of every private write call is longer than the pre-write read deadline with margin', async () => {
    const WRITE_RACE_MARGIN_MS = 2_000;
    const WRITE_METHODS =
      'placeOrder|amendOrder|cancelOrder|setLeverage|adjustPositionMargin|' +
      'placeConditionalOrder|amendConditionalOrder|cancelConditionalOrder|' +
      'amendAttachedTpsl|amendConditionalAttachedTpsl|amendPositionTpsl|' +
      'cancelPositionTpsl';
    const callRe = new RegExp(`\\.(${WRITE_METHODS})\\??\\.?\\(`, 'g');
    const files = [
      ...(await Array.fromAsync(
        new Bun.Glob('apps/{api,engine}/src/**/*.ts').scan({
          cwd: fileURLToPath(new URL('..', import.meta.url)),
        }),
      )),
    ].filter((f) => !f.endsWith('.test.ts'));

    const argsOf = (src: string, open: number): string => {
      let depth = 0;
      for (let i = open; i < src.length; i++) {
        if (src[i] === '(') depth += 1;
        else if (src[i] === ')' && --depth === 0) {
          return src.slice(open + 1, i);
        }
      }
      return '';
    };
    const lastArg = (args: string): string => {
      let depth = 0;
      let cut = 0;
      for (let i = 0; i < args.length; i++) {
        const c = args[i];
        if (c === '(' || c === '{' || c === '[') depth += 1;
        else if (c === ')' || c === '}' || c === ']') depth -= 1;
        else if (c === ',' && depth === 0 && args.slice(i + 1).trim()) {
          cut = i + 1;
        }
      }
      return args.slice(cut).replace(/,\s*$/, '').trim();
    };

    const sites: { at: string; race: number | undefined }[] = [];
    for (const f of files) {
      const src = await read(f);
      for (const m of src.matchAll(callRe)) {
        const at = m.index ?? 0;
        const lineStart = src.lastIndexOf('\n', at) + 1;
        const line = src.slice(lineStart, src.indexOf('\n', at));
        if (/^\s*(\*|\/\/)/.test(line) || /async \w+\(/.test(line)) continue;
        const where = `${f}:${src.slice(0, at).split('\n').length}`;
        const wt = src.lastIndexOf('withTimeout(', at);
        const open = wt + 'withTimeout'.length;
        const args = wt >= 0 && at - wt < 400 ? argsOf(src, open) : '';
        if (!args || open + args.length < at) {
          sites.push({ at: where, race: undefined });
          continue;
        }
        const raw = lastArg(args);
        const literal = raw.match(/^[\d_]+$/)?.[0];
        const named = literal
          ? undefined
          : src.match(new RegExp(`const ${raw} = ([\\d_]+);`))?.[1];
        const value = literal ?? named;
        sites.push({
          at: `${where} (${raw})`,
          race: value ? Number(value.replaceAll('_', '')) : undefined,
        });
      }
    }
    expect(sites.length).toBeGreaterThan(25);
    const unresolved = sites
      .filter((s) => s.race === undefined)
      .map((s) => s.at);
    expect(unresolved, '这些写调用没有可解析的 race').toEqual([]);
    const tooShort = sites
      .filter(
        (s) =>
          s.race !== undefined &&
          s.race - PRE_WRITE_READ_TIMEOUT_MS < WRITE_RACE_MARGIN_MS,
      )
      .map((s) => `${s.at}=${s.race}`);
    expect(
      tooShort,
      `这些写调用的 race 不比写前预读截止点（${PRE_WRITE_READ_TIMEOUT_MS}ms）长 ${WRITE_RACE_MARGIN_MS}ms`,
    ).toEqual([]);
  });

  test('native pre-submit gate sits right next to the order; platform renews before persisting legs; price fetched once per batch', async () => {
    const fn = functionBody(API_LIB_DIR, 'placePerpPlanOrder');
    const gate = fn.indexOf('opts.beforeSubmit()');
    const submit = fn.indexOf('client.placeConditionalOrder(');
    expect(gate).toBeGreaterThan(-1);
    expect(submit).toBeGreaterThan(gate);
    const between = fn.slice(gate, submit);
    expect(between.split('await ').length - 1).toBeLessThanOrEqual(3);

    const set = await read('apps/api/src/lib/perp-protection-set.ts');
    expect(set).toContain('beforeSubmit: renew');
    const crossedAt = set.indexOf('await firstCrossedLeg(');
    expect(crossedAt).toBeGreaterThan(-1);
    expect(set.slice(crossedAt, crossedAt + 600)).toContain('await renew()');
    const write = functionBody(API_LIB_DIR, 'writePlatformLegs');
    const renewAt = write.indexOf('await args.renew()');
    const insertAt = write.indexOf('await insertTpslLegs(');
    expect(renewAt).toBeGreaterThan(-1);
    expect(insertAt).toBeGreaterThan(renewAt);
    const fcl = functionBody(API_LIB_DIR, 'firstCrossedLeg');
    expect(fcl).not.toContain('await currentRefPrice(');
    expect(fcl).toContain('ticker ??=');
  });
});

describe.skipIf(PAPER_ONLY_BUILD)(
  'the pre-write read deadline does not cover the write (#555 red line)',
  () => {
    for (const [file, fn] of [
      [
        'packages/exchange-adapters/src/adapters/okx/rest-private.ts',
        'postRaw',
      ],
      [
        'packages/exchange-adapters/src/adapters/bitget/rest-private.ts',
        'post',
      ],
    ] as const) {
      test(`${fn} of ${file.split('/').at(-2)}: the fetch signal is only the caller's`, async () => {
        const src = await read(file);
        const start = src.indexOf(`  private async ${fn}<T>(`);
        expect(start).toBeGreaterThan(-1);
        const body = src.slice(start, src.indexOf('\n  }\n', start));
        expect(body).toContain("method: 'POST'");
        expect(body).toMatch(/signal: this\.signal,/);
        expect(body).not.toContain('preWriteReadSignal');
        expect(body).not.toContain('pre.signal');
        expect(body).not.toContain('AbortSignal');
        const gate = body.indexOf('assertPreWriteOpen(');
        expect(gate).toBeGreaterThan(-1);
        expect(gate).toBeLessThan(body.indexOf('await fetch('));
      });
    }
  },
);

describe('opening STP', () => {
  test('fresh order book no longer runs subtractRemnants', async () => {
    const src = await read(OPTION_ORDER);
    expect(src).not.toContain('subtractRemnants(freshAsks');
  });

  test('the limit branch fails closed on clearing completeness', async () => {
    const src = await read(OPTION_ORDER);
    expect(src).toContain('complete: boolean');
    expect(src).toContain('!outcome.complete');
  });
});
