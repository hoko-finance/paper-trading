import { describe, expect, test } from 'bun:test';
import { syncMarketsFor } from '../apps/web/src/lib/post-mutation-sync';

describe('dispatch by category', () => {
  test('every perp write → pushes perp only', () => {
    for (const key of [
      'perp_order',
      'perp_order_cancel',
      'perp_order_amend',
      'perp_order_chase',
      'perp_order_chase_stop',
      'perp_order_tpsl_amend',
      'perp_position_close',
      'perp_position_reverse',
      'perp_plan_order',
      'perp_plan_order_cancel',
      'perp_plan_order_cancel_group',
      'perp_plan_order_amend',
      'perp_plan_order_amend_group',
      'perp_plan_order_tpsl_amend',
      'perp_position_tpsl',
      'perp_position_tpsl_amend',
      'perp_position_tpsl_cancel',
      'perp_position_tpsl_cancel_all',
      'perp_trail_order',
      'perp_margin',
      'perp_leverage',
      'perp_account_mode',
    ]) {
      expect([key, syncMarketsFor([key])]).toEqual([key, ['perp']]);
    }
  });

  test('every option write (including the post-order TP/SL loop) → pushes option only', () => {
    for (const key of [
      'option_novice_order',
      'option_pro_order',
      'option_order_cancel',
      'option_order_amend',
      'option_position_close',
      'tpsl_position_protection',
    ]) {
      expect([key, syncMarketsFor([key])]).toEqual([key, ['option']]);
    }
  });

  test('platform-side conditional order cancel → pushes both categories', () => {
    expect(syncMarketsFor(['activity_trigger_cancel'])).toEqual([
      'perp',
      'option',
    ]);
    expect(syncMarketsFor(['activity_trigger_cancel_group'])).toEqual([
      'perp',
      'option',
    ]);
  });

  test('amending managed legs (perp platform legs use this hook too) → pushes both categories', () => {
    expect(syncMarketsFor(['tpsl_amend'])).toEqual(['perp', 'option']);
  });
});

describe('writes that do not touch the exchange push nothing', () => {
  test('TP/SL template create/update/delete and set default: they change our own strategy library', () => {
    for (const key of [
      'tpsl_template_create',
      'tpsl_template_update',
      'tpsl_template_delete',
      'tpsl_template_default',
    ]) {
      expect([key, syncMarketsFor([key])]).toEqual([key, []]);
    }
  });

  test('template propagation: nothing has happened on the exchange side yet at acceptance (execution is an async run)', () => {
    expect(syncMarketsFor(['tpsl_propagate'])).toEqual([]);
    expect(syncMarketsFor(['tpsl_propagate_retry'])).toEqual([]);
    expect(syncMarketsFor(['tpsl_propagate_abandon'])).toEqual([]);
  });

  test('unbinding an account: the account is gone, so there is nothing to reconcile', () => {
    expect(syncMarketsFor(['exchange_unbind'])).toEqual([]);
  });
});

describe('no push without a mutationKey', () => {
  test('undefined / empty array / non-string first segment are all empty', () => {
    expect(syncMarketsFor(undefined)).toEqual([]);
    expect(syncMarketsFor([])).toEqual([]);
    expect(syncMarketsFor([{ scope: 'perp' }])).toEqual([]);
    expect(syncMarketsFor('perp_order')).toEqual([]);
  });

  test('unrecognized prefixes push nothing (a new category must be registered explicitly in the check)', () => {
    expect(syncMarketsFor(['copy_trading_follow'])).toEqual([]);
  });
});
