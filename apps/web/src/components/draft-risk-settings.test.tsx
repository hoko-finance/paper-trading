import { afterEach, describe, expect, test } from 'bun:test';
import { act, fireEvent, render, within } from '@testing-library/react';
import { t } from '@/i18n';
import { setupDom, typeInto } from '../test/dom';

Object.assign(globalThis, {
  __POSTHOG_TOKEN__: '',
  __POSTHOG_HOST__: '',
  __TELEMETRY_DISABLED__: '1',
});
const { DraftRiskSettings } = await import('./draft-risk-settings');
const { draftRiskNow, EMPTY_TRADE_PREFS, updateDraftRisk, updateTradePrefs } =
  await import('@/lib/trade-prefs');

setupDom();

afterEach(() => {
  act(() => updateTradePrefs(() => EMPTY_TRADE_PREFS));
});

function setup() {
  const prefix = 'dr';
  const { container } = render(<DraftRiskSettings id={prefix} />);
  const q = within(container);
  const input = (id: string) =>
    container.querySelector<HTMLInputElement>(`#${id}`) as HTMLInputElement;
  const mode = (key: 'amount' | 'stop-pct') =>
    q.getByRole('radio', {
      name: t(`perp-trade-settings-draft-risk-mode-${key}`),
    });
  return { container, q, input, mode };
}

function commit(el: HTMLInputElement, text: string) {
  act(() => typeInto(el, text));
  act(() => {
    fireEvent.focusOut(el);
  });
}

describe('DraftRiskSettings', () => {
  test('off by default: only the mode is disabled — the three numbers stay editable', () => {
    const { q, input, mode } = setup();
    expect(draftRiskNow().enabled).toBe(false);
    expect(mode('amount').hasAttribute('disabled')).toBe(true);
    for (const id of ['dr-value', 'dr-stop', 'dr-rr'])
      expect(input(id).disabled).toBe(false);
    expect(input('dr-value').value).toBe('100');
    expect(input('dr-rr').value).toBe('2');
    expect(input('dr-stop').value).toBe('50');
    expect(
      q.getByText(t('perp-trade-settings-draft-risk-stop-pct-note')),
    ).toBeTruthy();
    commit(input('dr-stop'), '20');
    commit(input('dr-rr'), '3.5');
    commit(input('dr-value'), '25');
    expect(draftRiskNow()).toMatchObject({
      enabled: false,
      costPct: 20,
      rewardRisk: 3.5,
      lossAmount: 25,
    });
  });

  test('turning it on enables the mode and is stored with the account', () => {
    const { q, mode } = setup();
    act(() => {
      fireEvent.click(q.getByRole('switch'));
    });
    expect(draftRiskNow().enabled).toBe(true);
    expect(mode('amount').hasAttribute('disabled')).toBe(false);
  });

  test('reward:risk and the loss amount stay shown and editable in stop-% mode (#1974)', () => {
    act(() => updateDraftRisk({ enabled: true }));
    const { container, input, mode } = setup();
    const unit = (id: string) =>
      input(id).parentElement?.querySelector('span')?.textContent;
    expect(unit('dr-value')).toBe('U');
    expect(unit('dr-stop')).toBe('%');

    act(() => {
      fireEvent.click(mode('stop-pct'));
    });
    expect(draftRiskNow().mode).toBe('costPct');
    expect(input('dr-value').disabled).toBe(false);
    expect(input('dr-stop').value).toBe('50');
    expect(input('dr-rr').disabled).toBe(false);
    commit(input('dr-rr'), '1');
    expect(draftRiskNow().rewardRisk).toBe(1);

    act(() => {
      fireEvent.click(mode('stop-pct'));
    });
    expect(draftRiskNow().mode).toBe('costPct');
    expect(container.textContent).toContain('%');
  });

  test('a valid value commits on blur and only that field is stored', () => {
    act(() => updateDraftRisk({ enabled: true }));
    const { input } = setup();
    commit(input('dr-value'), '250.5');
    commit(input('dr-rr'), '1.5');
    expect(draftRiskNow()).toEqual({
      enabled: true,
      mode: 'amount',
      lossAmount: 250.5,
      costPct: 50,
      rewardRisk: 1.5,
    });
  });

  test('invalid input is refused, not rounded: shows why while typing, keeps the stored value', () => {
    act(() => updateDraftRisk({ enabled: true }));
    const { q, input, mode } = setup();
    const amount = input('dr-value');
    act(() => typeInto(amount, '100.001'));
    expect(amount.getAttribute('aria-invalid')).toBe('true');
    expect(
      q.getByText(
        t('perp-trade-settings-draft-risk-amount-invalid-v0', { v0: 2 }),
      ),
    ).toBeTruthy();
    act(() => {
      fireEvent.focusOut(amount);
    });
    expect(amount.value).toBe('100');
    expect(draftRiskNow().lossAmount).toBe(100);

    commit(input('dr-rr'), '10.1');
    expect(draftRiskNow().rewardRisk).toBe(2);
    expect(input('dr-rr').value).toBe('2');

    act(() => {
      fireEvent.click(mode('stop-pct'));
    });
    const pct = input('dr-stop');
    act(() => typeInto(pct, '81'));
    expect(
      q.getByText(
        t('perp-trade-settings-draft-risk-stop-pct-invalid-v0-v1', {
          v0: 1,
          v1: 80,
        }),
      ),
    ).toBeTruthy();
    act(() => {
      fireEvent.focusOut(pct);
    });
    commit(input('dr-stop'), '50.5');
    expect(draftRiskNow().costPct).toBe(50);
    commit(input('dr-stop'), '80');
    expect(draftRiskNow().costPct).toBe(80);
  });
});
