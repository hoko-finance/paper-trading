import { describe, expect, test } from 'bun:test';
import {
  ENGINE_CONDITIONAL_DIR,
  fileContaining,
  findDefinition,
  maskNonCode,
  type SourceFile,
  sourceFiles,
} from './helpers/source-scan';

const HOME = 'packages/schemas/src/trailing-line.ts';
const READER_DIRS = [
  'apps/engine/src',
  'apps/web/src',
  'packages/tpsl-domain/src',
] as const;

const NAMES = [
  'trailingTriggerLevel',
  'trailingEffectiveFloor',
  'trailingHit',
  'breakevenTriggerPrice',
  'legFavorableUp',
  'optionAxisFavorableUp',
] as const;

const code = (f: SourceFile) => maskNonCode(f.src, { keepStrings: true });
const readers = (): SourceFile[] => READER_DIRS.flatMap((d) => sourceFiles(d));

const offenders = (res: RegExp[]): string[] =>
  readers()
    .filter((f) => res.some((re) => re.test(code(f))))
    .map((f) => f.rel);

const SHAPES = {
  favorableDerivation:
    /\b(?:favorableUp|favorUp|up)\s*=[^;]*?(?:direction\s*===\s*'risesTo'|positionSide\s*!==\s*'short')/,
  optionAxis: /isPremiumAxisSource\([^;]*?\)\s*\|\|\s*[\w.?]*optionType\s*===/,
  crossing:
    /(?:\b(?:favorableUp|favorUp|up)|direction\s*===\s*'risesTo')\s*\?\s*[\w.]+\s*<=\s*[\w.]+\s*:\s*[\w.]+\s*>=/,
  pullback: /[Ee]xtreme\)?\s*[*+-]\s*(?:\(|[\w.]*callbackAbs\b)/,
  earlierExit: /Math\.max\([^()]*\)\s*:\s*Math\.min\(/,
};

describe('source check: line calculations have a single definition (#1484)', () => {
  test.each(NAMES)('%s is defined only in schemas trailing-line.ts', (name) => {
    expect(findDefinition('packages/schemas/src', name).rel).toBe(HOME);
    const def = new RegExp(
      `(?:function\\s+${name}\\b|(?:const|let)\\s+${name}\\s*[:=])`,
    );
    expect(offenders([def])).toEqual([]);
  });

  test('no reader re-derives the favorable direction in place', () => {
    expect(
      offenders([
        SHAPES.favorableDerivation,
        SHAPES.optionAxis,
        SHAPES.crossing,
      ]),
    ).toEqual([]);
  });

  test('no reader re-computes the trailing pullback line or floor in place', () => {
    expect(offenders([SHAPES.pullback, SHAPES.earlierExit])).toEqual([]);
  });

  test('the shapes catch the old copies', () => {
    const old = {
      favorableDerivation: [
        "const favorableUp = trigger.direction === 'risesTo';",
        "const up = o.trigger?.direction === 'risesTo';",
        "const favorableUp = isPerp ? spec.positionSide !== 'short' : true;",
        "const favorableUp = next.positionSide\n      ? next.positionSide !== 'short'\n      : next.trigger?.direction === 'risesTo';",
      ],
      optionAxis: [
        "const favorableUp =\n      isPremiumAxisSource(rule.triggerPriceSource ?? 'premium') ||\n      ctx.optionType === 'call';",
      ],
      crossing: [
        'const crossed = favorableUp ? args.refPrice <= hs : args.refPrice >= hs;',
        "return spec.trigger.direction === 'risesTo' ? current <= hs : current >= hs;",
      ],
      pullback: [
        'extreme * (up ? 1 - Number(pct) / 100 : 1 + Number(pct) / 100)',
        ': extreme + (up ? -1 : 1) * Number(o.trailing.callbackAbs ?? 0);',
        '? args.extreme - args.callbackAbs',
      ],
      earlierExit: [
        'return args.favorableUp ? Math.max(retrace, floor) : Math.min(retrace, floor);',
        '? up\n        ? Math.max(...floors)\n        : Math.min(...floors)',
      ],
    } satisfies Record<keyof typeof SHAPES, string[]>;
    for (const [shape, samples] of Object.entries(old)) {
      for (const s of samples) {
        expect({
          shape,
          s,
          hit: SHAPES[shape as keyof typeof SHAPES].test(s),
        }).toEqual({ shape, s, hit: true });
      }
    }
  });

  test('engine trailing evaluation and the breakeven ratchet read legFavorableUp', () => {
    const evaluate = findDefinition(ENGINE_CONDITIONAL_DIR, 'evaluateTrailing');
    expect(evaluate.body).toContain('legFavorableUp(');
    const ratchet = maskNonCode(
      fileContaining(ENGINE_CONDITIONAL_DIR, 'export class BreakevenRatchet')
        .src,
    );
    expect(ratchet).toContain('legFavorableUp(spec)');
    expect(ratchet).toContain('breakevenTriggerPrice(');
  });
});
