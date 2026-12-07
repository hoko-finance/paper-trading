import { describe, expect, test } from 'bun:test';
import {
  ENGINE_CONDITIONAL_DIR,
  fileContaining,
  maskNonCode,
  type SourceFile,
  sourceFiles,
} from './helpers/source-scan';

const code = (f: SourceFile) => maskNonCode(f.src, { keepStrings: true });

const ALL_SOURCE_DIRS = [
  'apps/api/src',
  'apps/engine/src',
  'apps/web/src',
  'packages',
] as const;
const allSources = (): SourceFile[] =>
  ALL_SOURCE_DIRS.flatMap((d) => sourceFiles(d));

const NON_ENGINE_WRITER_DIRS = ['apps/api/src', 'packages/tpsl-domain/src'];
const nonEngineWriters = (): SourceFile[] =>
  NON_ENGINE_WRITER_DIRS.flatMap((d) => sourceFiles(d));

const FLOAT_NOISE_BACKFILL = 'apps/api/src/lib/float-noise-backfill.ts';

const SHAPES = {
  floorAssign:
    /(?:\.breakevenFloor|\[\s*['"]breakevenFloor['"]\s*\])\s*=(?!=|\s*undefined\b)/,
  floorClear:
    /(?:\.breakevenFloor|\[\s*['"]breakevenFloor['"]\s*\])\s*=\s*undefined\b/,
  floorKey: /\bbreakevenFloor\s*:(?!\s*_)/,
  floorString: /['"{]breakevenFloor['"}]/,
  legacyAssign:
    /(?:\.effectiveTriggerPrice|\[\s*['"]effectiveTriggerPrice['"]\s*\])\s*=(?!=)/,
  legacyKey: /\beffectiveTriggerPrice\s*:/,
  legacyRead:
    /(?:state|State|\bs)\??\.(?:effectiveTriggerPrice\b|\[\s*['"]effectiveTriggerPrice['"]\s*\])|(?:state|State|\bs)\[\s*['"]effectiveTriggerPrice['"]\s*\]|\(\s*[\w.?]*(?:state|State)\b[^()]*\)\s*\??\.effectiveTriggerPrice\b/,
  legacyString: /['"{]effectiveTriggerPrice['"}]/,
} as const;

const offenders = (files: SourceFile[], re: RegExp): string[] =>
  files.filter((f) => re.test(code(f))).map((f) => f.rel);

describe('breakevenFloor has one writer: the engine ratchet (#1487)', () => {
  test('assignments only in engine breakeven.ts', () => {
    expect(offenders(allSources(), SHAPES.floorAssign)).toEqual([
      `${ENGINE_CONDITIONAL_DIR}/breakeven.ts`,
    ]);
  });

  test('only engine clears it (fill re-anchoring resets the ratchet)', () => {
    const clears = offenders(allSources(), SHAPES.floorClear);
    expect(clears.length).toBeGreaterThan(0);
    expect(
      clears.every((f) => f.startsWith(`${ENGINE_CONDITIONAL_DIR}/`)),
    ).toBe(true);
  });

  test('api and tpsl-domain never build a floor into a state literal or a jsonb path', () => {
    const files = nonEngineWriters().filter(
      (f) => f.rel !== FLOAT_NOISE_BACKFILL,
    );
    expect(offenders(files, SHAPES.floorKey)).toEqual([]);
    expect(offenders(files, SHAPES.floorString)).toEqual([]);
  });

  test('the breakeven fields are engine-owned (overlaid on a CAS retry)', () => {
    const f = fileContaining(
      ENGINE_CONDITIONAL_DIR,
      'export const ENGINE_OWNED_STATE_FIELDS',
    );
    const at = f.src.indexOf('export const ENGINE_OWNED_STATE_FIELDS');
    const list = f.src.slice(at, f.src.indexOf('] as const', at));
    for (const field of [
      'breakevenFloor',
      'breakevenApplied',
      'breakevenProvisional',
    ]) {
      expect(list).toContain(`'${field}'`);
    }
  });
});

describe('effectiveTriggerPrice is gone from stored state (#1487, #1510)', () => {
  test('no assignment anywhere, a clear (`= undefined`) included', () => {
    expect(offenders(allSources(), SHAPES.legacyAssign)).toEqual([]);
  });

  test('engine and tpsl-domain never put it into a state literal or a jsonb path', () => {
    const files = [
      ...sourceFiles('apps/engine/src'),
      ...sourceFiles('packages/tpsl-domain/src'),
    ];
    expect(offenders(files, SHAPES.legacyKey)).toEqual([]);
    expect(offenders(files, SHAPES.legacyString)).toEqual([]);
  });

  test('api: only the view output carries the name as a key', () => {
    const files = sourceFiles('apps/api/src').filter(
      (f) => f.rel !== FLOAT_NOISE_BACKFILL,
    );
    const bad = files.filter((f) =>
      code(f)
        .replace(/\{\s*effectiveTriggerPrice:\s*effective\s*\}/g, '')
        .match(SHAPES.legacyKey),
    );
    expect(bad.map((f) => f.rel)).toEqual([]);
    expect(offenders(files, SHAPES.legacyString)).toEqual([]);
  });

  test('no code reads the legacy state field at all (#1510)', () => {
    expect(offenders(allSources(), SHAPES.legacyRead)).toEqual([]);
  });

  test('no legacy-shape fallback marker is left in source (#1510)', () => {
    const marked = allSources()
      .filter((f) => f.src.includes('legacy-shape (#1487)'))
      .map((f) => f.rel);
    expect(marked).toEqual([]);
  });
});

describe('the shapes bite (verbatim pre-#1487 writers)', () => {
  test('amend.ts: the user price overwrote the ratcheted line', () => {
    expect(
      SHAPES.legacyAssign.test(
        'state.effectiveTriggerPrice = patch.triggerPrice;',
      ),
    ).toBe(true);
  });

  test('propagation.ts: the override followed the new price', () => {
    expect(
      SHAPES.legacyKey.test(
        ': { ...rest, effectiveTriggerPrice: nextTrigger };',
      ),
    ).toBe(true);
    expect(SHAPES.legacyKey.test('effectiveTriggerPrice: _legacyLine,')).toBe(
      true,
    );
  });

  test('breakeven.ts: the ratchet wrote the shared field; a floor write elsewhere is caught', () => {
    expect(
      SHAPES.legacyAssign.test('state.effectiveTriggerPrice = decStr(next);'),
    ).toBe(true);
    expect(
      SHAPES.floorAssign.test('state.breakevenFloor = decStr(next);'),
    ).toBe(true);
    expect(SHAPES.floorKey.test('{ ...state, breakevenFloor: line }')).toBe(
      true,
    );
    expect(
      SHAPES.floorString.test("jsonb_set(state, '{breakevenFloor}', x)"),
    ).toBe(true);
  });

  test('comparisons are not writes; a clear is told apart from a set', () => {
    expect(SHAPES.floorAssign.test('state.breakevenFloor === x')).toBe(false);
    expect(SHAPES.floorAssign.test('state.breakevenFloor = undefined;')).toBe(
      false,
    );
    expect(SHAPES.floorClear.test('state.breakevenFloor = undefined;')).toBe(
      true,
    );
    expect(
      SHAPES.legacyAssign.test('state.effectiveTriggerPrice = undefined;'),
    ).toBe(true);
    expect(
      SHAPES.legacyAssign.test('next.effectiveTriggerPrice = undefined;'),
    ).toBe(true);
    expect(
      SHAPES.legacyAssign.test('s.effectiveTriggerPrice = undefinedLine'),
    ).toBe(true);
    expect(SHAPES.legacyAssign.test('s.effectiveTriggerPrice == x')).toBe(
      false,
    );
  });
});

describe('the read rule bites (verbatim pre-#1510 fallbacks)', () => {
  test('breakeven.ts / trailing-line.ts / amend.ts / propagation.ts reads are caught', () => {
    for (const line of [
      'const legacy = state.effectiveTriggerPrice;',
      'if (spec.trailing && state?.effectiveTriggerPrice !== undefined) {',
      '    return state.effectiveTriggerPrice;',
      'if (state.effectiveTriggerPrice !== undefined) {',
      '              target.state?.effectiveTriggerPrice',
      '(state as { effectiveTriggerPrice?: string })?.effectiveTriggerPrice',
      '(state as { effectiveTriggerPrice?: string } | null)\n  ?.effectiveTriggerPrice',
      "state['effectiveTriggerPrice']",
      "row.state?.['effectiveTriggerPrice']",
    ]) {
      expect({ line, caught: SHAPES.legacyRead.test(line) }).toEqual({
        line,
        caught: true,
      });
    }
  });

  test('the computed view field of the same name is not a state read', () => {
    for (const line of [
      '...(effective ? { effectiveTriggerPrice: effective } : {}),',
      'effective: v?.effectiveTriggerPrice,',
      'const px = leg.effectiveTriggerPrice ?? leg.triggerPrice;',
      'items.effectiveTriggerPrice',
      '(leg as PlatformTpslItem).effectiveTriggerPrice',
    ]) {
      expect({ line, caught: SHAPES.legacyRead.test(line) }).toEqual({
        line,
        caught: false,
      });
    }
  });
});
