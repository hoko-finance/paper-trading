import { describe, expect, test } from 'bun:test';
import type { PerpTpslRule, TpslTemplate } from '@hoko/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, within } from '@testing-library/react';
import { t } from '../../i18n';
import { setupDom } from '../../test/dom';
import {
  ADHOC_ERROR_TEXT,
  PerpAdhocTpslDialog,
} from './perp-adhoc-tpsl-dialog';

setupDom();

const fixed = (
  side: 'tp' | 'sl',
  value: string,
  ratio: string,
): PerpTpslRule => ({
  kind: 'fixed',
  side,
  basis: 'change',
  value,
  ratio,
  exec: 'market',
});

function renderDialog(rules: PerpTpslRule[]) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  render(
    <QueryClientProvider client={client}>
      <PerpAdhocTpslDialog
        exchange='okx'
        symbol='BTC-USDT-PERP'
        tick='0.1'
        anchor={60_000}
        anchorLabel='limit'
        leverage={10}
        qty={1}
        side='buy'
        sideToggle={null}
        initial={{
          template: {} as TpslTemplate,
          rules,
          triggerPriceType: 'mark',
          drafts: [],
          breakeven: false,
        }}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    </QueryClientProvider>,
  );
  const q = within(document.body);
  return q.getByRole('checkbox', {
    name: t('tpsl-after-first-take-profit-fills-move-stop'),
  }) as HTMLInputElement;
}

describe('order-time "Custom": breakeven judged by D3 (#974)', () => {
  test('one TP closing 50% + SL: breakeven can be checked', () => {
    const box = renderDialog([fixed('tp', '2', '50'), fixed('sl', '5', '100')]);
    expect(box.disabled).toBe(false);
  });

  test('one TP closing fully + SL: cannot be checked', () => {
    const box = renderDialog([
      fixed('tp', '2', '100'),
      fixed('sl', '5', '100'),
    ]);
    expect(box.disabled).toBe(true);
    cleanup();
  });

  test('the reason when it cannot be checked is the new sentence: the TP closes everything at once', () => {
    expect(ADHOC_ERROR_TEXT.breakeven_tp_closes_all).toBe(
      t('perp-breakeven-tp-closes-all'),
    );
  });
});
