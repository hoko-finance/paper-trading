import { describe, expect, test } from 'bun:test';

async function read(rel: string): Promise<string> {
  return Bun.file(new URL(`../${rel}`, import.meta.url)).text();
}

function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const LIB = 'apps/web/src/lib/perp-orders.ts';
const PANEL = 'apps/web/src/components/perp-order-panel.tsx';

describe('the loss unit’s legs on a plan order get a carrier too (#1976)', () => {
  test('perpPlanLossLegsCarrier delegates to the same schemas verdict', async () => {
    const lib = code(await read(LIB));
    const fn = lib.slice(
      lib.indexOf('export function perpPlanLossLegsCarrier'),
    );
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    expect(body).toContain('perpTpslCarrier(');
    expect(body).toContain('canAmendPlanAttachedTpsl(exchange)');
    expect(body).not.toMatch(/['"]bitget['"]/);
  });

  test('the form asks it under the loss unit, and the chart pick no longer hard-codes the exchange', async () => {
    const panel = code(await read(PANEL));
    const at = panel.indexOf('const planTpslCarrier');
    const decl = panel.slice(at, panel.indexOf(';', at));
    expect(decl).toContain('lossUnit');
    expect(decl).toContain('perpPlanLossLegsCarrier(exchange)');
    const pick = code(
      await read('apps/web/src/components/perp-chart-pick-order.tsx'),
    );
    expect(pick).toContain("perpPlanLossLegsCarrier(exchange) === 'platform'");
    expect(pick).not.toMatch(/exchange === ['"]bitget['"]/);
  });
});

describe('the frontend carrier decision has a single implementation', () => {
  test('perpPlanTemplateCarrier delegates to @hoko/schemas and does not judge staged/trailing itself', async () => {
    const src = code(await read(LIB));
    const fn = src.slice(
      src.indexOf('export function perpPlanTemplateCarrier'),
      src.indexOf('PERP_PLAN_PLATFORM_TPSL_HINT'),
    );
    expect(fn).toContain('perpTpslCarrier(');
    expect(
      /execution === '(staged|trailing)'/.test(fn),
      '载体判定又在前端手抄了一遍。两处各写一份必然漂移，而漂移的表现是' +
        '「徽标说原生、保护其实在平台」（或反过来），改单时点开的还是另一个' +
        '载体的弹窗。请用 @hoko/schemas 的 perpTpslCarrier。',
    ).toBe(false);
  });

  test('the panel no longer maintains its own list of exchanges that "support native attach"', async () => {
    const src = code(await read(PANEL));
    expect(src).not.toContain('PLAN_TPSL_EXCHANGES');
  });
});

describe('the three "plan orders do not yet support…" lines no longer hold and must not reappear', () => {
  test.each([LIB, PANEL])('%s', async (rel) => {
    const src = await read(rel);
    for (const s of [
      '计划委托暂不支持分批止盈止损',
      '计划委托暂不支持移动止盈止损',
      '计划委托暂不支持保本止损',
    ]) {
      expect(
        src.includes(s),
        `${rel} 里还写着「${s}」。计划委托现在支持这三种形态（原生挂不出的由 ` +
          'Hoko 平台腿承接），这句话已经是假的——而它出现在下拉的灰字里，' +
          '用户会直接放弃这个策略。',
      ).toBe(false);
    }
  });

  test('the rejection code entries remain, but the copy no longer claims "plan orders are not supported"', async () => {
    const src = await read(LIB);
    for (const codeName of [
      'staged_execution',
      'trailing_execution',
      'breakeven_requires_platform',
      'plan_tpsl_not_supported',
    ]) {
      expect(src).toContain(`${codeName}:`);
    }
  });
});
