import { describe, expect, test } from 'bun:test';
import { PAPER_ONLY_BUILD } from '@hoko/schemas';
import { API_LIB_DIR, functionBody, sliceFrom } from './helpers/source-scan';

describe('amendPerpPlanOrder: direction check decoupled from the tick guard', () => {
  test.skipIf(PAPER_ONLY_BUILD)(
    'refPrice is fetched when "there is a tick or a ledger intent direction", not on tick alone',
    async () => {
      const fn = sliceFrom(
        functionBody(API_LIB_DIR, 'amendPerpPlanOrder'),
        '  // —— 触发价：定向对齐（与下单同一套',
      );
      expect(fn.length).toBeGreaterThan(0);
      expect(fn).toMatch(
        /if \(meta\.tickSize > 0 \|\| amendIntent\?\.triggerDirection\)/,
      );
      expect(fn).toMatch(
        /triggerDirection = aligned > refPrice \? 'risesTo' : 'fallsTo'/,
      );
      expect(fn).toMatch(
        /aligned === refPrice[\s\S]{0,80}trigger_price_at_market/,
      );
      expect(fn).toMatch(
        /const crossed =[\s\S]{0,200}amendIntent\.triggerDirection !== triggerDirection/,
      );
      expect(fn).toMatch(
        /if \(crossed\) return fail\(422, 'trigger_price_crossed'\)/,
      );
    },
  );

  test.skipIf(PAPER_ONLY_BUILD)(
    'a source-only change still rechecks the direction against the new source, without altering the price',
    async () => {
      const fn = sliceFrom(
        functionBody(API_LIB_DIR, 'amendPerpPlanOrder'),
        '  // —— 触发价：定向对齐（与下单同一套',
      );
      expect(fn).toMatch(
        /const triggerPriceToCheck =\s*req\.triggerPrice \?\?\s*\(newTriggerSource !== undefined \? current\.triggerPrice : undefined\)/,
      );
      expect(fn).toMatch(/if \(triggerPriceToCheck !== undefined\) \{/);
      expect(fn).toMatch(/alignTriggerAway\(\s*Number\(triggerPriceToCheck\)/);
      expect(fn).toMatch(
        /\} else if \(crossed\) \{[\s\S]{0,160}return fail\(422, 'trigger_price_crossed'\)/,
      );
      expect(fn).toMatch(
        /if \(req\.triggerPrice !== undefined\) \{[\s\S]{0,200}newTriggerPrice = next/,
      );
    },
  );
});

describe('amendPerpPlanOrder: the snapshot write-back keeps locally backfilled fields', () => {
  test('the patch base is the snapshot row overlaid with live values, not current', async () => {
    const call = sliceFrom(
      functionBody(API_LIB_DIR, 'amendPerpPlanOrder'),
      '    const patchBase = ',
      '[audit] perp plan order amended',
    );
    expect(call.length).toBeGreaterThan(0);
    expect(call).toMatch(
      /const patchBase = snapshot \? \{ \.\.\.snapshot, \.\.\.\(live \?\? \{\}\) \} : current;/,
    );
    expect(call).toMatch(/patchPlanSnapshot\([\s\S]{0,120}\.\.\.patchBase,/);
    expect(call).not.toMatch(/\.\.\.current,/);
  });
});

describe('amendPerpPlanOrderTpsl: local invariants', () => {
  async function fnSource(): Promise<string> {
    return functionBody(API_LIB_DIR, 'amendPerpPlanOrderTpsl');
  }

  test('rejects on insufficient capability instead of degrading to cancel-and-replace', async () => {
    const fn = await fnSource();
    expect(fn).toMatch(
      /capabilities\.conditional\.amendAttachedTpSl[\s\S]{0,120}fail\(422, 'plan_tpsl_amend_not_supported'\)/,
    );
  });

  test('a missing method throws UnsupportedError and is not audited as an unknown outcome', async () => {
    const fn = await fnSource();
    const fallback = fn.slice(
      fn.indexOf('client.amendConditionalAttachedTpsl?.('),
      fn.indexOf('PLACE_TIMEOUT_MS'),
    );
    expect(fallback).toMatch(/Promise\.reject\(\s*new UnsupportedError\(/);
    expect(fallback).not.toMatch(/new Error\(/);
    expect(fn).toMatch(
      /e instanceof UnsupportedError\)\s*\{\s*return fail\(422, 'plan_tpsl_amend_not_supported'\)/,
    );
  });

  test('no amend when the exchange side is unreadable (no fallback to the snapshot)', async () => {
    const fn = await fnSource();
    expect(fn).toMatch(
      /if \(!liveRead\.ok\) return fail\(502, 'plan_order_unverifiable'\)/,
    );
    expect(fn).toMatch(/if \(!live\) return fail\(422, 'order_gone'\)/);
  });

  test('a missing leg is an addition: trigger source follows the other leg, execution is always market', async () => {
    const fn = await fnSource();
    expect(fn).not.toMatch(/tpsl_leg_not_found/);
    expect(fn).toMatch(
      /const newLegSource =\s*tp\?\.source \?\? sl\?\.source \?\? live\.request\.trigger\.source/,
    );
    expect(fn).toMatch(/execution: 'market' as const/);
    expect(fn).toMatch(
      /tpNext !== undefined && \(!tp \|\| !unchanged\(tpNext, tp\.triggerPrice\)\)/,
    );
    expect(fn).toMatch(
      /slNext !== undefined && \(!sl \|\| !unchanged\(slNext, sl\.triggerPrice\)\)/,
    );
  });

  test('no removals (removing a leg means cancel-and-replace)', async () => {
    const fn = await fnSource();
    expect(fn).not.toMatch(/remove/);
  });

  test('direction check uses the anchor of the post-trigger fill price, not the current price', async () => {
    const fn = await fnSource();
    expect(fn).toMatch(/const anchor = tpslAnchorPrice\(/);
    expect(fn).not.toMatch(/currentRefPrice|getTicker/);
    expect(fn).toMatch(
      /Number\(tpNext\) > anchor !== long[\s\S]{0,80}tp_trigger_side_invalid/,
    );
    expect(fn).toMatch(
      /Number\(slNext\) < anchor !== long[\s\S]{0,80}sl_trigger_side_invalid/,
    );
  });

  test('the unnamed leg is sent back whole, only the trigger price overridden', async () => {
    const fn = await fnSource();
    expect(fn).toMatch(
      /leg\s*\?\s*\{ \.\.\.leg, \.\.\.\(next !== undefined \? \{ triggerPrice: next \} : \{\}\) \}/,
    );
    expect(fn).toMatch(/legPayload\(legOf\(tp, tpNext\), tpNext\)/);
    expect(fn).toMatch(/legPayload\(legOf\(sl, slNext\), slNext\)/);
    expect(fn).toMatch(/tpPayload \? \{ takeProfit: tpPayload \} : \{\}/);
    expect(fn).toMatch(/slPayload \? \{ stopLoss: slPayload \} : \{\}/);
  });
});

describe('placePerpPlanOrder: DUPLICATE_CLIENT_ORDER_ID is not a rejection (#568)', () => {
  test('the rejected check explicitly excludes duplicate', async () => {
    const fn = functionBody(API_LIB_DIR, 'placePerpPlanOrder');
    const dupAt = fn.indexOf('const duplicate = isDuplicateClientOrderId(err)');
    const rejectedAt = fn.indexOf('const rejected =');
    expect(dupAt).toBeGreaterThan(-1);
    expect(rejectedAt).toBeGreaterThan(dupAt);
    const rejectedExpr = fn.slice(rejectedAt, fn.indexOf(';', rejectedAt));
    expect(rejectedExpr).toContain('!duplicate &&');
  });
});

describe('amendedPlanIntent: the ledger intent follows the amend (source)', () => {
  test('amendPerpPlanOrder writes the patched intent back to the ledger row', async () => {
    const tail = sliceFrom(
      functionBody(API_LIB_DIR, 'amendPerpPlanOrder'),
      '    const patchBase = ',
      '[audit] perp plan order amended',
    );
    expect(tail).toMatch(/amendedPlanIntent\(amendIntent,/);
    expect(tail).toMatch(
      /\.update\(perpPlanOrderRequests\)[\s\S]{0,80}\.set\(\{ request: nextIntent/,
    );
    expect(tail).not.toMatch(/requestDigest/);
  });
});
