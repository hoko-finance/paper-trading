import { describe, expect, test } from 'bun:test';
import {
  OPTION_LIMIT_OFFSET_PREFILL,
  OPTION_NEW_RULE_DEFAULTS,
} from '@hoko/schemas';
import { optionNewRuleInit } from '../../lib/option-custom-rules';
import { newRule, patchRuleDraft } from '../../lib/position-tpsl-rules';
import { newFormRule, patchFormRule } from './template-form-v3-sheet';

describe('option new-rule defaults (#1631)', () => {
  test('the table', () => {
    expect(OPTION_NEW_RULE_DEFAULTS).toEqual({
      tp: {
        fixed: { exec: 'limit', offsetPct: '2' },
        trailing: { exec: 'market', offsetPct: '' },
      },
      sl: {
        fixed: { exec: 'market', offsetPct: '' },
        trailing: { exec: 'market', offsetPct: '' },
      },
    });
    expect(OPTION_LIMIT_OFFSET_PREFILL).toBe('2');
  });

  test('Custom + protection set: "+ 止盈" = limit + 2%, "+ 止损" = market, source premium', () => {
    const init = optionNewRuleInit([]);
    const card = (side: 'tp' | 'sl', kind: 'fixed' | 'trailing') =>
      newRule(side, kind, init(side, kind));
    const pick = (r: ReturnType<typeof card>) => [r.src, r.exec, r.limit];
    expect(pick(card('tp', 'fixed'))).toEqual(['premium', 'limit', '2']);
    expect(pick(card('sl', 'fixed'))).toEqual(['premium', 'market', '']);
    expect(pick(card('tp', 'trailing'))).toEqual(['premium', 'market', '']);
    expect(pick(card('sl', 'trailing'))).toEqual(['premium', 'market', '']);
    const joined = optionNewRuleInit([
      newRule('tp', 'fixed', { src: 'underlying' }),
    ]);
    expect(newRule('sl', 'fixed', joined('sl', 'fixed')).src).toBe(
      'underlying',
    );
  });

  test('option strategy form: "+ 止盈" = limit + 2%, "+ 止损" = market', () => {
    const pick = (r: ReturnType<typeof newFormRule>) => [r.exec, r.offsetPct];
    expect(pick(newFormRule('option', 'tp', 'fixed'))).toEqual(['limit', '2']);
    expect(pick(newFormRule('option', 'sl', 'fixed'))).toEqual(['market', '']);
    expect(pick(newFormRule('option', 'tp', 'trailing'))).toEqual([
      'market',
      '',
    ]);
    expect(pick(newFormRule('perp', 'tp', 'fixed'))).toEqual(['limit', '']);
  });

  test('switching a stop to limit prefills 2% (cards and strategy form); a typed value stays', () => {
    const sl = newRule('sl', 'fixed', { exec: 'market', src: 'premium' });
    expect(patchRuleDraft(sl, { exec: 'limit' }, '2').limit).toBe('2');
    expect(
      patchRuleDraft({ ...sl, limit: '1.5' }, { exec: 'limit' }, '2').limit,
    ).toBe('1.5');
    expect(patchRuleDraft(sl, { exec: 'limit' }).limit).toBe('');
    const lim = { ...sl, exec: 'limit' as const, limit: '3' };
    expect(patchRuleDraft(lim, { limit: '' }, '2').limit).toBe('');

    const formSl = newFormRule('option', 'sl', 'fixed');
    expect(patchFormRule('option', formSl, { exec: 'limit' }).offsetPct).toBe(
      '2',
    );
    expect(
      patchFormRule('perp', newFormRule('perp', 'sl', 'fixed'), {
        exec: 'limit',
      }).offsetPct,
    ).toBe('');
  });
});
