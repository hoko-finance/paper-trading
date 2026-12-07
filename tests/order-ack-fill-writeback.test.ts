import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import {
  ENGINE_CONDITIONAL_DIR,
  fileContaining,
  sourceFiles,
} from './helpers/source-scan';

const FILES: Array<[string, string[]]> = [
  ['apps/api/src/lib/option-order.ts', ['apps/api/src/lib/option-order.ts']],
  ['apps/api/src/lib/perp-order.ts', ['apps/api/src/lib/perp-order.ts']],
  [
    `${ENGINE_CONDITIONAL_DIR}/**`,
    sourceFiles(ENGINE_CONDITIONAL_DIR).map((f) => f.rel),
  ],
];

async function read(rel: string): Promise<string> {
  return Bun.file(fileURLToPath(new URL(`../${rel}`, import.meta.url))).text();
}

function setBlockAt(source: string, setIdx: number): string {
  const open = source.indexOf('{', setIdx);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const c = source[i];
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('unbalanced .set({ ... }) block');
}

function ackWritebackBlocks(source: string): string[] {
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const idx = source.indexOf('.set(', from);
    if (idx === -1) return blocks;
    from = idx + 5;
    const block = setBlockAt(source, idx);
    if (block.includes('exchangeOrderId: placed.orderId')) blocks.push(block);
  }
}

function settledRightAfter(source: string, block: string): boolean {
  const after = source.slice(
    source.indexOf(block) + block.length,
    source.indexOf(block) + block.length + 3_000,
  );
  return (
    /confirm\w*IocOutcome|this\.confirmFinal/.test(after) &&
    /\.set\(\{[\s\S]{0,400}?filledQuantity/.test(after)
  );
}

describe('persisting the order ack: writing status requires handling filled size along with it', () => {
  test.each(FILES)('%s', async (group, rels) => {
    const sources = await Promise.all(rels.map(read));
    const found = sources.flatMap((source, i) =>
      ackWritebackBlocks(source).map((block) => ({
        rel: rels[i] as string,
        source,
        block,
      })),
    );
    expect(
      found.length,
      `${group} 里没找到回写下单回执的 .set({...})`,
    ).toBeGreaterThan(0);
    for (const { rel, source, block } of found) {
      expect(
        block.includes('filledQuantity') || settledRightAfter(source, block),
        `${rel} 有一处把交易所回执写进 orders 却不写成交量，之后也没有终态回查：\n${block}\n\n` +
          'Deribit 的下单回执可能已是终态（filled + filled_amount），只写 status ' +
          '会让该行永远停在「filled 但成交量 0」；OKX/Bitget 的市价单回执恒 open/0，' +
          '不回查同样停在 0。两种都让终态行不再被对账回捞——这单从此挂不上止盈' +
          '止损、保护腿也永远激活不了。',
      ).toBe(true);
    }
  });
});

describe('fallback repair of self-contradictory rows', () => {
  test('the option sync path has the filled-with-zero recovery', async () => {
    const src = await read('apps/api/src/lib/option-activity.ts');
    expect(src).toContain('repairFilledWithZeroQty');
    const start = src.indexOf('async function repairFilledWithZeroQty(');
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, src.indexOf('\n}\n', start));
    expect(body).toContain("eq(orders.status, 'filled')");
    expect(body).toMatch(/filledQuantity\}::numeric`?,\s*0\)/);
    expect(body).toContain('Number(final.filledQuantity) > 0');
  });

  test('engine activation lookup includes filled-with-zero (the last line of defense while api is down)', async () => {
    const { src } = fileContaining(
      ENGINE_CONDITIONAL_DIR,
      'const lastProbe = this.activationProbes.get',
    );
    const start = src.indexOf('const lastProbe = this.activationProbes.get');
    expect(start).toBeGreaterThan(-1);
    const gate = src.slice(Math.max(0, start - 900), start);
    expect(
      gate.includes("src.status === 'filled'"),
      'monitor 的成交量回查只认在途状态，则「filled 但成交量 0」的源单永远不会' +
        '被回查，它的保护腿永远卡在 pending',
    ).toBe(true);
  });
});

describe('perp open: accepted ≠ filled; orders matched to completion instantly must be looked up', () => {
  test('eligibility covers market and IOC/FOK, and only trusts the filled size looked up', async () => {
    const src = await read('apps/api/src/lib/perp-order.ts');
    const idx = src.indexOf('const settlesImmediately =');
    expect(
      idx,
      '永续开仓不再做终态回查：回执恒 open/0，保护腿只能靠 60s 对账或 engine ' +
        '探针激活，开仓后那段窗口是裸奔的',
    ).toBeGreaterThan(-1);
    const gate = src.slice(idx, idx + 260);
    expect(gate).toContain("req.type === 'market'");
    expect(gate).toContain("req.timeInForce === 'ioc'");
    expect(gate).toContain("req.timeInForce === 'fok'");

    const block = src.slice(idx, idx + 1600);
    expect(block).toContain('confirmPerpIocOutcome');
    expect(block).toContain('Number(final.filledQuantity) > 0');
    expect(block).toContain('isTerminalOrderStatus(final.status)');
  });
});
