import { describe, expect, test } from 'bun:test';
import {
  isLiveLegStatus,
  LIVE_LEG_STATUSES,
} from '../packages/tpsl-domain/src/amend';
import {
  API_LIB_DIR,
  dirSource,
  ENGINE_CONDITIONAL_DIR,
  functionBody,
} from './helpers/source-scan';

async function read(rel: string): Promise<string> {
  return Bun.file(new URL(`../${rel}`, import.meta.url)).text();
}

function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const POSITION_TPSL = 'apps/api/src/lib/perp-position-tpsl.ts';

describe('the in-flight leg criterion has a single source', () => {
  test('exactly the three in-flight statuses, no more, no fewer', () => {
    expect([...LIVE_LEG_STATUSES]).toEqual(['pending', 'active', 'triggered']);
    expect(isLiveLegStatus('triggered')).toBe(true);
    for (const terminal of ['done', 'canceled', 'failed', 'expired']) {
      expect(
        isLiveLegStatus(terminal),
        `${terminal} 被当成在途 = 拿一条早就死掉的腿冒充活保护`,
      ).toBe(false);
    }
  });

  test.each([
    ['apps/api/src/lib/perp-activity.ts', '面板：仓位行上的保护腿'],
    [`${ENGINE_CONDITIONAL_DIR}/**`, 'engine：巡库与保本扫描'],
  ])('%s no longer keeps its own copy of the triple', async (rel) => {
    const src = rel.endsWith('/**')
      ? dirSource(ENGINE_CONDITIONAL_DIR, { stripComments: true })
      : code(await read(rel));
    expect(src.length).toBeGreaterThan(0);
    expect(
      src.includes("'pending', 'active', 'triggered'"),
      `${rel} 里又出现了手抄的在途状态三元组。抄一份就多一处会漂移的判据，` +
        '而漂移的方向恒是「少过滤一个状态」——那正是假保护的来源。' +
        '请用 @hoko/tpsl-domain 的 LIVE_LEG_STATUSES / isLiveLegStatus。',
    ).toBe(false);
    expect(src).toMatch(/LIVE_LEG_STATUSES|isLiveLegStatus/);
  });
});

describe('protection set: rejects the whole request when contract metadata is unavailable', () => {
  test('the protection set never falls back with tickSize ?? 0', async () => {
    const src = code(await read('apps/api/src/lib/perp-protection-set.ts'));
    expect(
      src.includes('meta?.tickSize ?? 0'),
      '保护集又回到了 tick=0 的静默降级：保护线不再对齐，且没人知道',
    ).toBe(false);
    expect(src).toContain("fail(422, 'instrument_meta_unavailable')");
  });

  test('the frontend has matching copy (otherwise users only see an English error code)', async () => {
    const src = await read('apps/web/src/lib/perp-orders.ts');
    expect(src).toContain('instrument_meta_unavailable:');
  });
});

describe('engine perp close: missing side fails closed', () => {
  test('the perp close no longer defaults to long', async () => {
    const body = code(functionBody(ENGINE_CONDITIONAL_DIR, 'perpResolveSides'));
    expect(
      /positionSide[\s\S]{0,120}: \('long' as const\)/.test(body),
      '方向缺失又回到了「按 long 猜」：空头仓会被判成没有仓位、保护静默消失',
    ).toBe(false);
    expect(body).toContain("error: 'position_side_missing'");
    expect(body).toMatch(/retriable: false,\s*error: 'position_side_missing'/);
    const perpFile = code(
      await read('apps/engine/src/conditional-orders/market-profiles/perp.ts'),
    );
    const profileAt = perpFile.indexOf('export const perpProfile');
    expect(profileAt).toBeGreaterThan(-1);
    expect(perpFile.slice(profileAt)).toContain(
      'resolveSides: perpResolveSides,',
    );
    const skeleton = code(functionBody(ENGINE_CONDITIONAL_DIR, 'placeClose'));
    const resolve = skeleton.indexOf('profile.resolveSides(row)');
    expect(resolve).toBeGreaterThan(-1);
    expect(skeleton.slice(resolve)).toMatch(
      /^profile\.resolveSides\(row\);\s*if \(isHalt\(sides\)\) return sides\.halt;\s*const client = this\.closeClientFor\(account\);/,
    );
  });
});

describe('conditional order limit close: the concession direction is not eaten by rounding', () => {
  test('placePerpCloseOrder passes priceRounding with the direction on the same side as the concession', async () => {
    const body = functionBody(ENGINE_CONDITIONAL_DIR, 'placePerpCloseOrder');
    expect(
      body.includes('priceRounding'),
      '限价平仓价按 adapter 缺省就近取整：小于一个 tick 的让价会被整个抹掉',
    ).toBe(true);
    expect(body).toMatch(/order\.side === 'sell' \? 'down' : 'up'/);
  });
});

describe('position protection batch cancel: narrowed scope + truncation reported truthfully', () => {
  const sweepBody = async (): Promise<string> => {
    return code(functionBody(API_LIB_DIR, 'cancelAllPerpPositionTpsl'));
  };

  test('all three carriers fetch by (account, contract, side), not the whole account', async () => {
    const body = await sweepBody();
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserts the literal shape of that template string in the source
    expect(body).toContain('`${account.id}:${args.symbol}:${side}`');
    expect(body).toMatch(
      /platformTpslKey\(\s*account\.id,\s*args\.symbol,\s*side,/,
    );
    expect(body).toContain('g.symbol !== args.symbol');
    expect(body).toContain('g.positionSide !== side');
    for (const forbidden of [
      'cancelAllOrders',
      'cancelAllConditionalOrders',
      'getOpenOrders(',
    ]) {
      expect(
        body.includes(forbidden),
        `批量撤销扩大到了 ${forbidden}：会撤掉用户在交易所 App 里自己挂的单`,
      ).toBe(false);
    }
  });

  test('the whole batch runs inside the close lock and renews by elapsed time', async () => {
    const body = await sweepBody();
    expect(body).toContain('withRequiredLock(');
    expect(body).toContain('closeLockKey(account.id, args.symbol)');
    expect(body).toContain('lockRenewer(');
  });

  test('a single failure does not abort the batch (each goes into the ack, no throw, no return)', async () => {
    const body = await sweepBody();
    expect(body).toMatch(/items\.push\(\s*await cancelOneProtectionLeg\(/);
    const loopStart = body.indexOf('for (const [i, task] of');
    expect(loopStart).toBeGreaterThan(-1);
    const loop = body.slice(loopStart, body.indexOf('return {', loopStart));
    expect(
      /throw /.test(loop),
      '循环里抛异常 = 一条腿撤不掉就丢掉其余全部结果，用户不知道撤到了哪里',
    ).toBe(false);
  });

  test('both the cap and the time budget set truncated, and the route declares it truthfully', async () => {
    const body = await sweepBody();
    expect(body).toContain('CANCEL_ALL_MAX_LEGS');
    expect(body).toContain('CANCEL_ALL_BUDGET_MS');
    expect(body).toMatch(/truncated \|\|\s*budgetExceeded \|\|/);
    expect(body).toContain('attachedReadFailed');
    const route = await read('apps/api/src/routes/perps.ts');
    expect(route).toContain("path: '/positions/tpsl/cancel-all'");
    expect(route).toContain('truncated=true');
  });

  test('frontend cancels multiple in one request: the editor calls only the protection set endpoint', async () => {
    const pane = await read(
      'apps/web/src/components/tpsl/perp-protection-set-pane.tsx',
    );
    expect(pane).toContain('useSetPerpProtection');
    expect(pane).not.toContain('useCancelPerpPositionTpsl');
    expect(pane).not.toContain('useCancelTriggerOrder');
    const src = await read('apps/web/src/lib/perp-orders.ts');
    expect(src).toContain('api.perps.positions.protection.$put');
  });
});

describe('native position-leg amend: line-crossing checks', () => {
  test('direction validation reference prices are taken per leg, not merging the sources of the two legs into one', async () => {
    const src = code(await read(POSITION_TPSL));
    const fn = src.slice(
      src.indexOf('export async function amendPerpPositionTpsl'),
    );
    expect(fn).toMatch(/const \[tpRefRaw, slRefRaw\] = await Promise\.all\(/);
    expect(fn).toContain('refFor(tp, args.takeProfitTriggerSource)');
    expect(fn).toContain('refFor(sl, args.stopLossTriggerSource)');
    expect(fn).toMatch(/Number\(tpCheck\) > tpRef !== long/);
    expect(fn).toMatch(/Number\(slCheck\) < slRef !== long/);
    expect(
      /takeProfitTriggerSource\s*\?\?\s*args\.stopLossTriggerSource/.test(fn),
      '两条腿的源被合成了一个参照价：源不同时，其中一条腿会被拿另一条的尺子量',
    ).toBe(false);
  });

  test('changing only the source still re-checks line crossing against the new source: the price checked falls back to the current one on the leg', async () => {
    const src = code(await read(POSITION_TPSL));
    const fn = src.slice(
      src.indexOf('export async function amendPerpPositionTpsl'),
    );
    expect(fn).toMatch(
      /const tpCheck =\s*tpNext \?\? \(tpSrc !== undefined \? tp\?\.triggerPrice : undefined\)/,
    );
    expect(fn).toMatch(
      /const slCheck =\s*slNext \?\? \(slSrc !== undefined \? sl\?\.triggerPrice : undefined\)/,
    );
    expect(fn.indexOf('const tpSrc = legSrc(')).toBeLessThan(
      fn.indexOf('const tpCheck ='),
    );
    expect(fn).toMatch(/tpNext !== undefined && tpRef !== undefined/);
    expect(fn).toMatch(/slNext !== undefined && slRef !== undefined/);
    expect(fn).toContain('args.takeProfitTriggerSource !== undefined;');
    expect(fn).toContain('args.stopLossTriggerSource !== undefined;');
  });
});
