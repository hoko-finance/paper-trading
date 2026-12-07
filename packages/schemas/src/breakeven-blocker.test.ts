import { describe, expect, test } from 'bun:test';
import { perpProtectionBreakevenBlocker } from './perp-protection-set';
import { perpRulesBreakevenBlocker } from './rules-check';
import { tpslTemplateUpsert } from './tpsl-template';

const base = {
  name: '保本口径',
  scope: 'perp',
  mode: 'all',
  isDefault: false,
} as const;

type Case = {
  name: string;
  tp: string[];
  sl: boolean;
  ok: boolean;
};

const CASES: Case[] = [
  { name: '一条平 50% + 止损', tp: ['50'], sl: true, ok: true },
  { name: '一条平 100% + 止损', tp: ['100'], sl: true, ok: false },
  { name: '两条各 50% + 止损', tp: ['50', '50'], sl: true, ok: true },
  { name: '两条各 50%、没有止损', tp: ['50', '50'], sl: false, ok: true },
  { name: '一条平 50%、没有止损', tp: ['50'], sl: false, ok: true },
  { name: '一条平 100%、没有止损', tp: ['100'], sl: false, ok: false },
  { name: '没有止盈', tp: [], sl: true, ok: false },
];

function viaRules(c: Case): boolean {
  return tpslTemplateUpsert.safeParse({
    ...base,
    breakevenAfterTp: false,
    triggerPriceType: 'last',
    rules: [
      ...c.tp.map((ratio, i) => ({
        kind: 'fixed',
        side: 'tp',
        basis: 'change',
        value: String(5 * (i + 1)),
        ratio,
        exec: 'market',
      })),
      ...(c.sl
        ? [
            {
              kind: 'fixed',
              side: 'sl',
              basis: 'change',
              value: '5',
              ratio: '100',
              exec: 'market',
            },
          ]
        : []),
      { kind: 'breakeven', side: 'sl' },
    ],
  }).success;
}

function viaSingleLeg(c: Case): boolean {
  return tpslTemplateUpsert.safeParse({
    ...base,
    scope: 'option',
    breakevenAfterTp: false,
    optionRules: [
      ...c.tp.map((ratio, i) => ({
        kind: 'fixed',
        side: 'tp',
        basis: 'change',
        value: String(5 * (i + 1)),
        ratio,
        exec: 'market',
        source: 'premium',
      })),
      ...(c.sl
        ? [
            {
              kind: 'fixed',
              side: 'sl',
              basis: 'change',
              value: '5',
              ratio: '100',
              exec: 'market',
              source: 'premium',
            },
          ]
        : []),
      { kind: 'breakeven', side: 'sl' },
    ],
  }).success;
}

function viaProtectionSet(c: Case): boolean {
  const legs = [
    ...c.tp.map((ratio) => ({
      side: 'tp' as const,
      qty: String((Number(ratio) / 100) * 2),
    })),
    ...(c.sl ? [{ side: 'sl' as const, qty: '2' }] : []),
  ];
  return perpProtectionBreakevenBlocker(legs, '2') === null;
}

describe('breakeven preconditions: all three places agree (#974)', () => {
  test.each(CASES)('$name', (c) => {
    expect(viaRules(c)).toBe(c.ok);
    expect(viaSingleLeg(c)).toBe(c.ok);
    expect(viaProtectionSet(c)).toBe(c.ok);
  });

  test('rule-list wrapper: empty draft ratio counts as 0 (sum is always < 100; missing ratios are caught elsewhere)', () => {
    expect(
      perpRulesBreakevenBlocker([
        { kind: 'fixed', side: 'tp', ratio: '' },
        { kind: 'fixed', side: 'sl', ratio: '100' },
      ]),
    ).toBeNull();
  });
});
