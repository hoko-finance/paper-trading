import { describe, expect, test } from 'bun:test';
import type { TpslRule } from '@hoko/schemas';
import { optionRulesOfLegs } from '../../../../packages/schemas/src/planners/legs-testkit';
import { planOptionTpsl } from './tpsl-attach';

const ENTRY = '0.02';

const rule = (over: Partial<TpslRule>): TpslRule => ({
  triggerType: 'market_trigger',
  execution: 'market',
  ...over,
});

const planOf = (
  legs: { takeProfit?: TpslRule; stopLoss?: TpslRule },
  entry: string,
  breakevenAfterTp = false,
) =>
  planOptionTpsl(
    {
      breakevenAfterTp: false,
      optionRules: optionRulesOfLegs({ ...legs, breakevenAfterTp }),
    },
    entry,
  );

describe('planOptionTpsl', () => {
  test('limit + premium single-shot legs → native_attach_unsupported (no exchange attaches option TP/SL)', () => {
    const plan = planOf(
      {
        takeProfit: rule({ value: '30', execution: 'limit' }),
        stopLoss: rule({ value: '20', execution: 'limit' }),
      },
      ENTRY,
    );
    expect(plan).toEqual({
      deferred: [
        { leg: 'takeProfit', reason: 'native_attach_unsupported' },
        { leg: 'stopLoss', reason: 'native_attach_unsupported' },
      ],
    });
    expect(
      planOf({ takeProfit: rule({ value: '30', execution: 'limit' }) }, ENTRY)
        .deferred,
    ).toEqual([{ leg: 'takeProfit', reason: 'native_attach_unsupported' }]);
  });

  test('shapes with their own reason: cross-contract trigger source / premium_last / staged / trailing / SL ≥100%', () => {
    const plan = planOf(
      {
        takeProfit: rule({
          value: '30',
          triggerPriceSource: 'spot',
        }),
        stopLoss: rule({ value: '100' }),
      },
      ENTRY,
    );
    expect(plan.deferred).toEqual([
      { leg: 'takeProfit', reason: 'cross_instrument_source' },
      { leg: 'stopLoss', reason: 'sl_beyond_max_loss' },
    ]);

    const last = planOf(
      {
        takeProfit: rule({
          value: '30',
          execution: 'limit',
          triggerPriceSource: 'premium_last',
        }),
      },
      ENTRY,
    );
    expect(last.deferred).toEqual([
      { leg: 'takeProfit', reason: 'premium_last_source' },
    ]);

    const staged = planOf(
      {
        takeProfit: rule({
          execution: 'staged',
          stages: [
            { value: '20', ratio: '50' },
            { value: '40', ratio: '50' },
          ],
        }),
        stopLoss: rule({
          execution: 'trailing',
          value: '10',
          trailingOffset: '5',
        }),
      },
      ENTRY,
    );
    expect(staged.deferred.map((d) => d.reason)).toEqual([
      'staged_execution',
      'trailing_execution',
    ]);
  });

  test('non-positive premium / trigger value → throws (upper layer returns template_invalid)', () => {
    expect(() => planOf({ takeProfit: rule({ value: '30' }) }, '0')).toThrow();
    expect(() => planOf({ takeProfit: rule({ value: '0' }) }, ENTRY)).toThrow();
  });

  test('market execution → market_execution', () => {
    const plan = planOf(
      {
        takeProfit: rule({ value: '30' }),
        stopLoss: rule({ value: '20' }),
      },
      ENTRY,
    );
    expect(plan.deferred).toEqual([
      { leg: 'takeProfit', reason: 'market_execution' },
      { leg: 'stopLoss', reason: 'market_execution' },
    ]);
  });

  test('breakevenAfterTp → breakeven_requires_platform for legs without their own reason', () => {
    const plan = planOf(
      {
        takeProfit: rule({ value: '30', execution: 'limit' }),
        stopLoss: rule({ value: '20', execution: 'limit' }),
      },
      ENTRY,
      true,
    );
    expect(plan.deferred).toEqual([
      { leg: 'takeProfit', reason: 'breakeven_requires_platform' },
      { leg: 'stopLoss', reason: 'breakeven_requires_platform' },
    ]);

    const mixed = planOf(
      {
        takeProfit: rule({ value: '30', execution: 'limit' }),
        stopLoss: rule({
          execution: 'trailing',
          value: '10',
          trailingOffset: '5',
        }),
      },
      ENTRY,
      true,
    );
    expect(mixed.deferred).toEqual([
      { leg: 'takeProfit', reason: 'breakeven_requires_platform' },
      { leg: 'stopLoss', reason: 'trailing_execution' },
    ]);
  });

  test('carrier exclusivity: TP limit + SL market → TP reports carrier_exclusive', () => {
    const plan = planOf(
      {
        takeProfit: rule({ value: '20', execution: 'limit' }),
        stopLoss: rule({ value: '10' }),
      },
      '0.05',
    );
    expect(plan.deferred).toEqual([
      { leg: 'takeProfit', reason: 'carrier_exclusive' },
      { leg: 'stopLoss', reason: 'market_execution' },
    ]);
  });

  test('premium + limit + triggerPrice → absolute_trigger_price, no throw', () => {
    const plan = planOf(
      {
        takeProfit: rule({ execution: 'limit', triggerPrice: '0.03' }),
        stopLoss: rule({ value: '20', execution: 'limit' }),
      },
      ENTRY,
    );
    expect(plan.deferred).toEqual([
      { leg: 'takeProfit', reason: 'absolute_trigger_price' },
      { leg: 'stopLoss', reason: 'carrier_exclusive' },
    ]);
  });
});

describe('attachCore: current-state attribution on attach', () => {
  test('every attach rewrites currentTemplate (not only when the first snapshot is created)', async () => {
    const src = await Bun.file(
      new URL('./tpsl-amend.ts', import.meta.url),
    ).text();
    const fn = src.slice(
      src.indexOf('async function attachCore'),
      src.indexOf('function errMsg'),
    );
    expect(fn.length).toBeGreaterThan(0);
    const attributionAt = fn.indexOf('const attribution = {');
    const snapshotAt = fn.indexOf('const snapshot: OrderTpslSnapshot');
    expect(attributionAt).toBeGreaterThan(-1);
    expect(attributionAt).toBeLessThan(snapshotAt);
    const after = fn.slice(snapshotAt);
    expect(after).toContain('attributionPatchSql(attribution, amendment)');
    expect(after.match(/\.\.\.attribution/g)?.length).toBe(1);
  });

  test('custom attach clears the attribution columns (same basis as rebinding); only template attach writes template_id', async () => {
    const src = await Bun.file(
      new URL('./tpsl-amend.ts', import.meta.url),
    ).text();
    const fn = src.slice(
      src.indexOf('async function attachCore'),
      src.indexOf('function errMsg'),
    );
    expect(fn).toContain('templateId: template ? template.id : null');
    expect(fn).toContain('templateVersion: template ? template.version : null');
    expect(fn).toContain('template: rules,');
    expect(fn).not.toMatch(/deferred = \[[\s\S]{0,80}template\.takeProfit/);
  });
});

describe('attachCore: switching back to a template must clear currentRules', () => {
  test('written explicitly (not a "delete if present" branch)', async () => {
    const src = await Bun.file(
      new URL('./tpsl-amend.ts', import.meta.url),
    ).text();
    const attach = src.slice(
      src.indexOf('async function attachCore'),
      src.indexOf('function errMsg'),
    );
    expect(attach).toContain('currentRules: template ? undefined : rules');
  });
});
