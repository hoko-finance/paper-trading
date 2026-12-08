import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { fireEvent, render, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { t } from '@/i18n';
import { setFiringLog, useFiringLogStore } from '@/lib/price-alerts/log';
import {
  applyFiredAlert,
  createPriceAlert,
  loadPriceAlerts,
  pausePriceAlert,
  setPriceAlertsTransport,
  usePriceAlertsStore,
} from '@/lib/price-alerts/store';
import {
  fakeServer,
  newAlert,
  settle,
  T0,
} from '@/lib/price-alerts/test-fixtures';
import { setupDom } from '../test/dom';
import { FiringLog, PriceAlertPanelBody } from './price-alert-panel';

afterEach(settle);
setupDom();

const USER = 'did:privy:alice';

beforeEach(async () => {
  localStorage.clear();
  setPriceAlertsTransport(fakeServer().transport);
  await loadPriceAlerts(USER);
});
afterEach(async () => {
  await loadPriceAlerts(null);
});

function open() {
  const onEdit = mock((_id: string) => {});
  const onOpened = mock(() => {});
  const r = render(
    <MemoryRouter>
      <PriceAlertPanelBody
        current={undefined}
        tick={undefined}
        onEdit={onEdit}
        onOpened={onOpened}
      />
    </MemoryRouter>,
  );
  return { ui: within(r.baseElement as HTMLElement), onEdit, onOpened };
}

const alerts = () => usePriceAlertsStore.getState().alerts;
const buttonNames = (ui: ReturnType<typeof within>) =>
  ui
    .getAllByRole('button')
    .map((b: HTMLElement) => b.getAttribute('aria-label'))
    .filter((n: string | null): n is string => n !== null);

test('empty: says how to create one, and the server-side note is there', () => {
  const { ui } = open();
  expect(ui.getByText(t('price-alert-empty-title'))).toBeTruthy();
  expect(ui.getByText(t('price-alert-empty-how'))).toBeTruthy();
  expect(ui.getByText(t('price-alert-panel-note'))).toBeTruthy();
});

describe('row actions follow the status', () => {
  test('active → pause / edit / delete; pause works', () => {
    const a = createPriceAlert(newAlert(), T0);
    const { ui } = open();
    expect(buttonNames(ui)).toEqual([
      t('price-alert-pause'),
      t('price-alert-row-edit'),
      t('price-alert-delete'),
    ]);
    fireEvent.click(ui.getByRole('button', { name: t('price-alert-pause') }));
    expect(alerts()[0]?.status).toBe('paused');
    expect(a).toBeDefined();
    expect(
      ui.getByRole('button', { name: t('price-alert-resume') }),
    ).toBeTruthy();
  });

  test('paused → resume', () => {
    const a = createPriceAlert(newAlert(), T0);
    if (a) pausePriceAlert(a.id);
    const { ui } = open();
    fireEvent.click(ui.getByRole('button', { name: t('price-alert-resume') }));
    expect(alerts()[0]?.status).toBe('active');
  });

  test('triggered → re-enable, no pause', async () => {
    const a = createPriceAlert(newAlert(), T0);
    await settle();
    if (a)
      applyFiredAlert({
        ...a,
        status: 'triggered',
        triggeredAt: T0 + 1,
        lastTriggeredAt: T0 + 1,
      });
    const { ui } = open();
    expect(buttonNames(ui)).toEqual([
      t('price-alert-rearm'),
      t('price-alert-row-edit'),
      t('price-alert-delete'),
    ]);
    fireEvent.click(ui.getByRole('button', { name: t('price-alert-rearm') }));
    expect(alerts()[0]?.status).toBe('active');
  });

  test('edit hands the id to the caller; delete removes; the row button does not open the chart', () => {
    const a = createPriceAlert(newAlert(), T0);
    const { ui, onEdit, onOpened } = open();
    fireEvent.click(
      ui.getByRole('button', { name: t('price-alert-row-edit') }),
    );
    expect(onEdit).toHaveBeenCalledWith(a?.id);
    fireEvent.click(ui.getByRole('button', { name: t('price-alert-delete') }));
    expect(alerts()).toEqual([]);
    expect(onOpened).not.toHaveBeenCalled();
  });
});

test('the firing log lists firings and clears them', () => {
  setFiringLog([
    {
      id: '00000000-0000-4000-8000-0000000000f1',
      alertId: '00000000-0000-4000-8000-0000000000a1',
      firedAt: T0,
      exchange: 'okx',
      env: 'live',
      symbol: 'ETH-USDT-PERP',
      price: 2000,
      level: 2001,
      direction: 'down',
      late: false,
    },
  ]);
  const r = render(<FiringLog log={useFiringLogStore.getState().log} />);
  const ui = within(r.container);
  const row = ui.getByRole('listitem');
  expect(within(row).getByText('ETH-USDT-PERP', { exact: false })).toBeTruthy();
  fireEvent.click(ui.getByRole('button', { name: t('price-alert-log-clear') }));
  expect(useFiringLogStore.getState().log).toEqual([]);
  r.rerender(<FiringLog log={useFiringLogStore.getState().log} />);
  expect(ui.getByText(t('price-alert-log-empty'))).toBeTruthy();
});
