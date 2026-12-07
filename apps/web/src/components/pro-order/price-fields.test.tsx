import { describe, expect, test } from 'bun:test';
import { render, within } from '@testing-library/react';
import { t } from '../../i18n';
import { setupDom } from '../../test/dom';
import { PriceFields } from './price-fields';

setupDom();

const PROPS = {
  usesPriceOption: true,
  settleCcy: 'BTC',
  priceMode: 'ask' as const,
  onPriceModeChange: () => {},
  priceStr: '0.0123',
  onCustomPriceChange: () => {},
  placeholder: '',
  perLotUsdText: '$1,180.00',
  ivText: '62%',
  selectClassName: '',
};

const NOTE = t('order-repriced-from-market-when-fires');

describe('"re-fetch price at trigger" in the order price field', () => {
  test('plan order: a short visible hint under the field', () => {
    const { container } = render(<PriceFields {...PROPS} takenAtTrigger />);
    expect(within(container).getByText(NOTE, { exact: true })).not.toBeNull();
  });

  test('regular path: not a single extra word', () => {
    const { container } = render(<PriceFields {...PROPS} />);
    expect(within(container).queryByText(NOTE, { exact: true })).toBeNull();
  });

  test('market forms only have the reference card and must not get this hint', () => {
    const { container } = render(
      <PriceFields {...PROPS} usesPriceOption={false} takenAtTrigger />,
    );
    expect(within(container).queryByText(NOTE, { exact: true })).toBeNull();
  });
});
