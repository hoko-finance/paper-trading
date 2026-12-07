import {
  type ExchangeId,
  type OptionExchange,
  type OptionSettle,
  type OptionUnderlying,
  optionSettlesOf,
  optionUnderlyingsOf,
} from '@hoko/schemas';
import { IS_PAPER_HOST } from './paper-mode';

const PAPER_OPTION_COINS: readonly OptionUnderlying[] = ['BTC', 'ETH'];

export function hostOptionUnderlyings(
  exchange: OptionExchange,
  paper: boolean = IS_PAPER_HOST,
): OptionUnderlying[] {
  const all = optionUnderlyingsOf(exchange);
  return paper
    ? all.filter(
        (u) =>
          PAPER_OPTION_COINS.includes(u) &&
          optionSettlesOf(exchange, u).includes('coin'),
      )
    : all;
}

export function hostOptionSettles(
  exchange: ExchangeId,
  underlying: string,
  paper: boolean = IS_PAPER_HOST,
): readonly OptionSettle[] {
  const all = optionSettlesOf(exchange, underlying);
  return paper ? all.filter((s) => s === 'coin') : all;
}
