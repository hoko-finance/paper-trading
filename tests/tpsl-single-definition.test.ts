import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { perpTrailCallback, tpslTemplateUpsert } from '@hoko/schemas';
import { planLegAmend } from '@hoko/tpsl-domain';
import { callbackValid } from '../apps/web/src/lib/position-tpsl-rules';
import { planPerpLegs } from '../packages/schemas/src/planners/legs-testkit';

const root = join(import.meta.dir, '..');
const dirs = ['apps/web/src', 'apps/api/src', 'apps/engine/src', 'packages'];
const files: string[] = [];
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(p);
  }
};
for (const d of dirs) walk(join(root, d));

describe('source check: the breakeven condition has a single definition', () => {
  test('no in-place "take-profit ≥ 2 batches" check, and no old rejection code', () => {
    const offenders = files.filter((f) => {
      const src = readFileSync(f, 'utf8');
      return (
        /breakeven_needs_batches/.test(src) ||
        /(tpBatches|batches|tps\.length)\s*<\s*2/.test(src)
      );
    });
    expect(offenders).toEqual([]);
  });

  test('web: no "TP lowered to staged" re-derivation, and no old sentence', () => {
    const offenders = files.filter((f) => {
      if (!f.includes('/apps/web/src/')) return false;
      const src = readFileSync(f, 'utf8');
      return (
        /takeProfit\??\.execution\s*[!=]==?\s*'staged'/.test(src) ||
        /BREAKEVEN_NEEDS_STAGED|tpsl-break-even-only-works-staged-take/.test(
          src,
        )
      );
    });
    expect(offenders.map((f) => f.slice(root.length + 1))).toEqual([]);
  });

  test('the scan would have caught the two old option-side copies', () => {
    const re = /takeProfit\??\.execution\s*[!=]==?\s*'staged'/;
    expect(
      re.test("if (be && lowered.rules.takeProfit?.execution !== 'staged') {"),
    ).toBe(true);
    expect(
      re.test(
        "if (withBe?.ok && withBe.rules.takeProfit?.execution === 'staged') {",
      ),
    ).toBe(true);
  });

  test.each([
    [
      'apps/web/src/components/tpsl/option-custom-rules-form.tsx',
      'draftsBreakevenBlocker(',
    ],
    [
      'apps/web/src/components/tpsl/option-protection-set-pane.tsx',
      'optionBreakevenBlocker(',
    ],
    [
      'apps/web/src/lib/option-protection-set.ts',
      'protectionBreakevenBlocker(',
    ],
  ])('%s routes breakeven through %s', (path, call) => {
    expect(readFileSync(join(root, path), 'utf8')).toContain(call);
  });
});

describe('source check: tpslAnchorPrice has a single definition', () => {
  test('defined only in packages/schemas/src/perp.ts', () => {
    const defs = files.filter((f) =>
      /function tpslAnchorPrice\b|const tpslAnchorPrice\s*=/.test(
        readFileSync(f, 'utf8'),
      ),
    );
    expect(defs.map((f) => f.slice(root.length + 1))).toEqual([
      'packages/schemas/src/perp.ts',
    ]);
  });
});

describe('ratio callback boundaries: the three entries agree, with a single definition', () => {
  const viaRules = (cb: string) =>
    tpslTemplateUpsert.safeParse({
      name: 'cb',
      scope: 'perp',
      mode: 'all',
      breakevenAfterTp: false,
      isDefault: false,
      triggerPriceType: 'last',
      rules: [
        {
          kind: 'trailing',
          side: 'tp',
          actBasis: 'change',
          act: '5',
          cbMode: 'ratio',
          cb,
          ratio: '100',
        },
      ],
    }).success;
  const viaProtection = (cb: string) =>
    perpTrailCallback.safeParse({ type: 'pct', value: cb }).success;
  const viaCard = (cb: string) => callbackValid({ cb });

  test.each([
    ['0.05', true],
    ['30', true],
    ['50', true],
    ['99.9', true],
    ['100', false],
    ['150', false],
  ] as const)('callback %s%%', (cb, ok) => {
    expect(viaProtection(cb)).toBe(ok);
    expect(viaCard(cb)).toBe(ok);
    expect(viaRules(cb)).toBe(ok);
  });

  test('no other callback bound constants or in-place `cb < 100` in source', () => {
    const offenders = files.filter((f) => {
      const src = readFileSync(f, 'utf8');
      return (
        /PERP_RULES_CALLBACK_M(IN|AX)/.test(src) ||
        /(?<!`)\b(cb|callbackPct\))\s*<\s*100\b/.test(src)
      );
    });
    expect(offenders.map((f) => f.slice(root.length + 1))).toEqual([]);
  });
});

describe('absolute-distance bound: create and amend agree by side, single definition', () => {
  const created = (side: 'buy' | 'sell', abs: string) =>
    planPerpLegs({
      side,
      anchorPrice: '1000',
      tickSize: 0.1,
      rules: {
        takeProfit: {
          triggerType: 'market_trigger',
          execution: 'trailing',
          value: '5',
          trailingCallbackAbs: abs,
        },
        breakevenAfterTp: false,
      },
    }).skipped.length === 0;
  const amended = (side: 'buy' | 'sell', abs: string) => {
    const spec = planPerpLegs({
      side,
      anchorPrice: '1000',
      tickSize: 0.1,
      rules: {
        takeProfit: {
          triggerType: 'market_trigger',
          execution: 'trailing',
          value: '5',
          trailingCallbackAbs: '1',
        },
        breakevenAfterTp: false,
      },
    }).specs[0];
    if (!spec) throw new Error('fixture leg was not planned');
    return planLegAmend({
      spec,
      state: {},
      patch: { expectedRevision: 0, trailing: { callbackAbs: abs } },
      laddered: false,
      actor: 'user',
    }).ok;
  };

  test.each([
    ['buy', '1049', true],
    ['buy', '1050', false],
    ['buy', '5000', false],
    ['sell', '949', true],
    ['sell', '950', true],
    ['sell', '5000', true],
  ] as const)('%s callbackAbs %s → %p on both entries', (side, abs, ok) => {
    expect(created(side, abs)).toBe(ok);
    expect(amended(side, abs)).toBe(ok);
  });

  test('no in-place `distance < reference` comparison outside abs-distance-bound.ts', () => {
    const copy = [
      /Number\([^()]*(?:\babs\b|Abs\b|cb\.value|callback\.value)[^()]*\)\s*(?:<|>=)\s*[A-Za-z_]/,
      /(?:\b(?:n|value|abs|distance|cb)|\))\s*<\s*(?:ceiling|absCeiling|activation)\b/,
      /function (?:absWithinCeiling|limitAbsCeiling)\b/,
    ];
    const offenders = files.filter(
      (f) =>
        !f.endsWith('packages/schemas/src/abs-distance-bound.ts') &&
        copy.some((re) => re.test(readFileSync(f, 'utf8'))),
    );
    expect(offenders.map((f) => f.slice(root.length + 1))).toEqual([]);
  });
});

describe('source check: the perp TP/SL carrier decision has a single definition', () => {
  const rel = (f: string) => f.slice(root.length + 1);

  test('perpTpslCarrier is defined only in packages/schemas/src/perp.ts, and the old deciders are gone', () => {
    const defs = files.filter((f) =>
      /function perpTpslCarrier\b|const perpTpslCarrier\s*=/.test(
        readFileSync(f, 'utf8'),
      ),
    );
    expect(defs.map(rel)).toEqual(['packages/schemas/src/perp.ts']);
    const old = files.filter((f) =>
      /(?:function|const)\s+(?:perpTemplateNeedsPlatform|perpPlanTpslCarrier)\b/.test(
        readFileSync(f, 'utf8'),
      ),
    );
    expect(old.map(rel)).toEqual([]);
  });

  test('no in-place "staged || trailing → platform" shape check outside perp.ts', () => {
    const fork =
      /execution === '(?:staged|trailing)'\s*\|\|\s*[\w?.]*execution === '(?:staged|trailing)'/;
    const offenders = files.filter(
      (f) =>
        !f.endsWith('packages/schemas/src/perp.ts') &&
        fork.test(readFileSync(f, 'utf8')),
    );
    expect(offenders.map(rel)).toEqual([]);
  });

  test('the protection set wrapper delegates instead of deciding', () => {
    const src = readFileSync(
      join(root, 'packages/schemas/src/perp-protection-set.ts'),
      'utf8',
    );
    const fn = src.slice(
      src.indexOf('export function perpProtectionTargetCarrier'),
    );
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    expect(body).toContain('perpTpslCarrier(');
    expect(body).not.toMatch(/l\.kind === 'trailing'|carrier === 'platform'/);
  });

  test.each([
    'apps/api/src/lib/perp-tpsl.ts',
    'apps/web/src/lib/perp-orders.ts',
  ])('%s routes through perpTpslCarrier with breakeven passed in', (path) => {
    const src = readFileSync(join(root, path), 'utf8');
    expect(src).toContain('perpTpslCarrier({');
    expect(src).toMatch(/breakeven: [\w.]*\.breakeven\b/);
  });

  test.each([
    'apps/api/src/lib/perp-order.ts',
    'apps/api/src/lib/perp-plan.ts',
  ])('%s gets its carrier from the shared planPerpTemplateTpsl', (path) => {
    const src = readFileSync(join(root, path), 'utf8');
    expect(src).toContain('planPerpTemplateTpsl({');
    expect(src).toContain('nativeAvailable:');
    expect(src).not.toContain('perpTpslCarrier(');
    expect(src).not.toContain('planRulesToSpecs(');
    expect(src).not.toContain('planStoredPerpStrategy(');
  });
});

describe('source check: perp TP/SL leg rows are inserted by insertTpslLegs only', () => {
  test.each([
    'apps/api/src/lib/perp-order.ts',
    'apps/api/src/lib/perp-plan.ts',
    'apps/api/src/lib/perp-protection-set.ts',
    'apps/api/src/lib/perp-trail-order.ts',
  ])('%s', (path) => {
    const src = readFileSync(join(root, path), 'utf8');
    expect(src).toContain('insertTpslLegs(');
    expect(src).not.toMatch(/\.insert\(\s*(?:schema\.)?conditionalOrders\s*\)/);
  });

  test.each([
    'apps/api/src/lib/option-protection-set.ts',
    'apps/api/src/lib/protection-set-write.ts',
  ])('%s', (path) => {
    const src = readFileSync(join(root, path), 'utf8');
    expect(src).toContain('insertTpslLegs(');
    expect(src).not.toMatch(/\.insert\(\s*(?:schema\.)?conditionalOrders\s*\)/);
  });

  test('apps/api/src/lib/perp-position-tpsl.ts stores no legs of its own', () => {
    const src = readFileSync(
      join(root, 'apps/api/src/lib/perp-position-tpsl.ts'),
      'utf8',
    );
    expect(src).not.toMatch(/\.insert\(\s*(?:schema\.)?conditionalOrders\s*\)/);
  });
});

describe('source check: breakeven backstop specs have a single builder', () => {
  const ROLE_WRITE = /role:\s*(?:BREAKEVEN_BACKSTOP_ROLE|'breakevenBackstop')/;

  test('the role is written into a spec only in breakeven-backstop.ts', () => {
    const offenders = files
      .filter((f) => !f.endsWith('packages/schemas/src/breakeven-backstop.ts'))
      .filter((f) => ROLE_WRITE.test(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => f.slice(root.length + 1))).toEqual([]);
  });

  test('the scan would catch a hand-built backstop (and not the zod field)', () => {
    expect(ROLE_WRITE.test("{ kind: 'sl', role: 'breakevenBackstop' }")).toBe(
      true,
    );
    expect(ROLE_WRITE.test('role: BREAKEVEN_BACKSTOP_ROLE,')).toBe(true);
    expect(ROLE_WRITE.test("role: z.literal('breakevenBackstop')")).toBe(false);
  });

  test('the planner reconciles each group through withBreakevenBackstop', () => {
    const src = readFileSync(
      join(root, 'packages/schemas/src/planners/rules.ts'),
      'utf8',
    );
    expect(src.match(/withBreakevenBackstop\(/g)?.length).toBe(2);
  });

  test('the protection-set writers reconcile through the one shared function, which asks breakevenBackstopSpec', () => {
    const shared = readFileSync(
      join(root, 'apps/api/src/lib/protection-set-write.ts'),
      'utf8',
    );
    expect(shared).toContain('breakevenBackstopSpec(');
    expect(shared).toContain(
      'export async function reconcileProtectionBackstop(',
    );
    for (const path of [
      'apps/api/src/lib/perp-protection-set.ts',
      'apps/api/src/lib/option-protection-set.ts',
    ]) {
      const src = readFileSync(join(root, path), 'utf8');
      expect(src).toContain('reconcileProtectionBackstop(tx,');
      expect(src).not.toMatch(/function reconcileProtectionBackstop\b/);
    }
  });
});

describe('source check: the backstop condition and the #255 warning have one web entry', () => {
  test('the web helper asks breakevenBackstopNeeded', () => {
    expect(
      readFileSync(
        join(root, 'apps/web/src/lib/breakeven-backstop.ts'),
        'utf8',
      ),
    ).toContain('breakevenBackstopNeeded(');
  });

  test("web prints 'stop covers only X%' only via stopUncoveredText", () => {
    const offenders = files
      .filter((f) => f.includes('/apps/web/src/'))
      .filter(
        (f) =>
          !f.endsWith('apps/web/src/lib/breakeven-backstop.ts') &&
          !f.endsWith('apps/web/src/i18n/messages/tpsl.ts'),
      )
      .filter((f) =>
        readFileSync(f, 'utf8').includes(
          "'tpsl-stop-loss-covers-only-cover-remaining'",
        ),
      );
    expect(offenders.map((f) => f.slice(root.length + 1))).toEqual([]);
  });
});

describe('source check: the single-leg planners stay deleted; stored strategies plan through one read (#1491)', () => {
  const callers = (name: string) =>
    files
      .filter((f) => new RegExp(`\\b${name}\\(`).test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(root.length + 1))
      .sort();

  test.each([
    'planDeferredLegSpecs',
    'planPerpDeferredLegSpecs',
    'perpPlannedLegCount',
  ])('%s: defined and called nowhere', (name) => {
    expect(callers(name)).toEqual([]);
  });

  test('the platform-carrier entries plan through the stored read', () => {
    for (const path of [
      'apps/api/src/lib/perp-tpsl.ts',
      'apps/web/src/lib/tpsl-templates.ts',
    ]) {
      expect(readFileSync(join(root, path), 'utf8')).toContain(
        'planStoredPerpStrategy(',
      );
    }
    expect(callers('planStoredOptionStrategy')).toEqual([
      'apps/api/src/lib/conditional-orders.ts',
      'apps/engine/src/conditional-orders/entry-executor.ts',
      'apps/engine/src/conditional-orders/propagation-worker.ts',
      'apps/web/src/lib/tpsl-templates.ts',
      'packages/schemas/src/stored-strategy.ts',
    ]);
  });
});
