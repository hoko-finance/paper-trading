import { describe, expect, test } from 'bun:test';
import type {
  ConditionalTrigger,
  ProOrderScheduledResult,
} from '@hoko/schemas';
import { act, render, renderHook, within } from '@testing-library/react';
import { t } from '../i18n';
import { setupDom } from '../test/dom';
import {
  OrderError,
  OrderScheduledView,
  useProOrderIdempotencyKey,
} from './option-orders';
import {
  OPTION_TRIGGER_SOURCES,
  optionSourceLabel,
} from './trigger-source-labels';

setupDom();

const BASE: ProOrderScheduledResult = {
  scheduled: true,
  conditionalId: '00000000-0000-4000-8000-000000000001',
  exchange: 'okx',
  symbol: 'BTC-USD-260327-120000-C',
  quantity: '1',
  simulated: false,
  trigger: { source: 'premium', direction: 'risesTo', price: '0.0452' },
};

function triggerRow(trigger: ConditionalTrigger): string {
  const { container } = render(
    <OrderScheduledView
      scheduled={{ ...BASE, trigger }}
      onClose={() => undefined}
    />,
  );
  return (
    within(container).getByText(t('option-trigger')).nextElementSibling
      ?.textContent ?? ''
  );
}

describe('OrderScheduledView trigger condition line', () => {
  test('premium axis (premium / premium_last) printed as is, without $ and not truncated', () => {
    expect(OPTION_TRIGGER_SOURCES.premium.label).not.toBe(
      OPTION_TRIGGER_SOURCES.premium_last.label,
    );
    for (const source of ['premium', 'premium_last'] as const) {
      const row = triggerRow({ source, direction: 'risesTo', price: '0.0452' });
      expect(row).not.toContain('$');
      expect(row).toBe(`${OPTION_TRIGGER_SOURCES[source].label} ≥ 0.0452`);
    }
  });

  test('underlying axis (underlying / spot / perp) carries $ and is truncated to 2 decimals by fmtUsd', () => {
    const row = triggerRow({
      source: 'underlying',
      direction: 'fallsTo',
      price: '104321.567',
    });
    expect(row).toBe(
      `${OPTION_TRIGGER_SOURCES.underlying.label} ≤ $104,321.56`,
    );

    expect(
      triggerRow({ source: 'spot', direction: 'risesTo', price: '104321.567' }),
    ).toBe(`${OPTION_TRIGGER_SOURCES.underlying.label} ≥ $104,321.56`);

    expect(
      triggerRow({ source: 'perp', direction: 'risesTo', price: '100000' }),
    ).toBe(`${OPTION_TRIGGER_SOURCES.perp.label} ≥ $100,000`);
  });

  test('source name keyed by (source, basis): perp + mark = underlying mark price', () => {
    expect(optionSourceLabel('perp_mark')).not.toBe(
      OPTION_TRIGGER_SOURCES.perp.label,
    );
    expect(
      triggerRow({
        source: 'perp',
        basis: 'mark',
        direction: 'risesTo',
        price: '100000',
      }),
    ).toBe(`${optionSourceLabel('perp_mark')} ≥ $100,000`);
  });

  test('basis only qualifies perp sources: underlying with basis:index still prints underlying index price', () => {
    expect(
      triggerRow({
        source: 'underlying',
        basis: 'index',
        direction: 'risesTo',
        price: '100000',
      }),
    ).toBe(`${OPTION_TRIGGER_SOURCES.underlying.label} ≥ $100,000`);
  });
});

describe('useProOrderIdempotencyKey', () => {
  const err = (status: number, code?: string) =>
    new OrderError('x', code, {}, status);

  function submitErrorRenews(e: unknown): boolean {
    const { result } = renderHook(() => useProOrderIdempotencyKey());
    const before = result.current.key;
    act(() => result.current.onSubmitError(e));
    return result.current.key !== before;
  }

  test('4xx that definitely did not place gets a new key: pre_write_timeout / exchange rejection / digest conflict', () => {
    expect(submitErrorRenews(err(409, 'pre_write_timeout'))).toBe(true);
    expect(submitErrorRenews(err(422, 'INSUFFICIENT_BALANCE'))).toBe(true);
    expect(submitErrorRenews(err(409, 'idempotency_conflict'))).toBe(true);
  });

  test('red line: an unknown outcome does not get a new key — that is exactly the retry the idempotency key must converge', () => {
    expect(submitErrorRenews(err(502, 'order_ack_pending'))).toBe(false);
    expect(submitErrorRenews(err(502))).toBe(false);
    expect(submitErrorRenews(err(400))).toBe(false);
    expect(submitErrorRenews(new TypeError('Failed to fetch'))).toBe(false);
  });

  test('renew (opening the confirm dialog) gets a new key; the key of an instance stays the same between renewals', () => {
    const { result, rerender } = renderHook(() => useProOrderIdempotencyKey());
    const k0 = result.current.key;
    rerender();
    expect(result.current.key).toBe(k0);
    act(() => result.current.renew());
    expect(result.current.key).not.toBe(k0);
  });
});
