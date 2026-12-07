import { describe, expect, test } from 'bun:test';
import { planTriggerPriceStr } from '../apps/web/src/lib/perp-format';

describe('planTriggerPriceStr', () => {
  test('input finer than the tick is sent as is, not snapped (rounding is left to the server, directionally)', () => {
    expect(planTriggerPriceStr('84471.14', 1)).toBe('84471.14');
    expect(planTriggerPriceStr('84471.16', 1)).toBe('84471.16');
    expect(planTriggerPriceStr('100.5', 0)).toBe('100.5');
  });

  test('follows the tick when it is finer than 8 digits, never truncating real digits', () => {
    expect(planTriggerPriceStr('0.0000123456', 10)).toBe('0.0000123456');
  });

  test('strips only float tails and trailing zeros', () => {
    expect(planTriggerPriceStr(84471.13, 1)).toBe('84471.13');
    expect(planTriggerPriceStr('46130.30', 1)).toBe('46130.3');
  });
});
