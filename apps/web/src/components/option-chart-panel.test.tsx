import { describe, expect, test } from 'bun:test';
import { render } from '@testing-library/react';
import { useEffect } from 'react';
import { t } from '@/i18n';
import { setupDom } from '../test/dom';
import {
  effectiveOptionPriceType,
  OptionChartPanel,
  OptionChartTab,
  useHeldValue,
} from './option-chart-panel';

setupDom();

describe('OptionChartPanel', () => {
  test('without a contract: the empty state, and no chart is built', () => {
    const { container } = render(
      <OptionChartPanel
        exchange='okx'
        simulated={false}
        symbol={undefined}
        fallbackTick={0.0001}
      />,
    );
    expect(container.textContent).toBe(t('option-chart-pick-contract'));
    expect(container.querySelector('canvas')).toBeNull();
  });

  test('environment still loading counts as "not ready" too', () => {
    const { container } = render(
      <OptionChartPanel
        exchange='okx'
        simulated={undefined}
        symbol='BTC-27NOV26-80000-C'
        fallbackTick={0.0001}
      />,
    );
    expect(container.textContent).toBe(t('option-chart-pick-contract'));
  });
});

describe('effectiveOptionPriceType', () => {
  test('OKX keeps the stored choice', () => {
    expect(effectiveOptionPriceType('okx', 'mark')).toBe('mark');
    expect(effectiveOptionPriceType('okx', 'last')).toBe('last');
  });
  test('Deribit has no mark candles: a stored mark reads as last', () => {
    expect(effectiveOptionPriceType('deribit', 'mark')).toBe('last');
  });
});

describe('OptionChartTab', () => {
  function Probe({ log }: { log: string[] }) {
    useEffect(() => {
      log.push('mount');
      return () => {
        log.push('unmount');
      };
    }, [log]);
    return <div data-testid='chart-body'>chart</div>;
  }

  test('not built until the tab is first opened', () => {
    const log: string[] = [];
    const { container } = render(
      <OptionChartTab active={false}>
        <Probe log={log} />
      </OptionChartTab>,
    );
    expect(log).toEqual([]);
    expect(container.querySelector('[data-testid=chart-body]')).toBeNull();
  });

  test('switching to the book and back keeps the same chart mounted', () => {
    const log: string[] = [];
    const tab = (active: boolean) => (
      <OptionChartTab active={active}>
        <Probe log={log} />
      </OptionChartTab>
    );
    const { container, rerender } = render(tab(false));
    rerender(tab(true));
    const body = container.querySelector('[data-testid=chart-body]');
    expect(body).not.toBeNull();
    rerender(tab(false));
    expect(body?.isConnected).toBe(true);
    expect(body?.parentElement?.hidden).toBe(true);
    rerender(tab(true));
    expect(container.querySelector('[data-testid=chart-body]')).toBe(body);
    expect(body?.parentElement?.hidden).toBe(false);
    expect(log).toEqual(['mount']);
  });
});

describe('useHeldValue', () => {
  function Show({ v }: { v: string | undefined }) {
    return <span>{useHeldValue(v) ?? 'none'}</span>;
  }

  test('a contract missing for a render keeps the last one (no teardown to "pick a contract")', () => {
    const { container, rerender } = render(<Show v={undefined} />);
    expect(container.textContent).toBe('none');
    rerender(<Show v='BTC-27NOV26-80000-C' />);
    rerender(<Show v={undefined} />);
    expect(container.textContent).toBe('BTC-27NOV26-80000-C');
    rerender(<Show v='BTC-27NOV26-90000-P' />);
    expect(container.textContent).toBe('BTC-27NOV26-90000-P');
  });
});
