import { describe, expect, test } from 'bun:test';
import {
  conditionalTriggerBrief,
  triggerSourceLabel,
} from '../apps/web/src/lib/conditional-rows';

describe('trigger source short names', () => {
  type Trig = Parameters<typeof triggerSourceLabel>[0];
  const trig = (source: string, basis?: 'index' | 'mark'): Trig =>
    ({
      source,
      direction: 'fallsTo',
      price: '56000',
      ...(basis ? { basis } : {}),
    }) as Trig;

  test('option sources each have their own name (one name for the whole table was that bug); underlying and spot share a name', () => {
    const names = (['premium', 'underlying', 'perp'] as const).map((s) =>
      triggerSourceLabel(trig(s)),
    );
    expect(new Set(names).size).toBe(3);
    expect(names.every((n) => n.trim() !== '')).toBe(true);
    expect(triggerSourceLabel(trig('spot'))).toBe(
      triggerSourceLabel(trig('underlying')),
    );
  });

  test('basis only qualifies the perp source: perp + mark is "underlying mark price", separate from the own mark price of the perp leg', () => {
    expect(triggerSourceLabel(trig('perp', 'mark'))).not.toBe(
      triggerSourceLabel(trig('perp')),
    );
    expect(triggerSourceLabel(trig('perp', 'mark'))).not.toBe(
      triggerSourceLabel(trig('mark', 'mark')),
    );
    expect(triggerSourceLabel(trig('spot', 'index'))).toBe(
      triggerSourceLabel(trig('spot')),
    );
    expect(triggerSourceLabel(trig('underlying', 'index'))).toBe(
      triggerSourceLabel(trig('underlying')),
    );
    expect(triggerSourceLabel(trig('perp', 'index'))).toBe(
      triggerSourceLabel(trig('perp')),
    );
  });

  test('unknown source codes are printed as is, no name invented', () => {
    expect(triggerSourceLabel(trig('brand_new'))).toBe('brand_new');
  });

  test('shorthand shares its source with source names: changing a source touches one place', () => {
    const brief = conditionalTriggerBrief({
      trigger: trig('underlying'),
    } as Parameters<typeof conditionalTriggerBrief>[0]);
    expect(brief).toBe(`${triggerSourceLabel(trig('underlying'))} ≤ 56000`);
  });
});
