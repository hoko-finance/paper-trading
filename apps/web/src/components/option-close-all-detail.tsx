import type { Position } from '@hoko/schemas';
import { ConfirmDetail } from '@/components/confirm-detail';
import { useOptionInstrument, useOptionQuote } from '@/hooks/use-option-market';
import { parseOptionSymbol } from '@/lib/option-format';
import type { CloseOptionPositionRequest } from '@/lib/option-orders';
import { optionCloseDetailRows } from '@/lib/option-position-close';

export function OptionCloseAllDetail({
  position: p,
  close,
}: {
  position: Position;
  close: { qtyText: string; vars: CloseOptionPositionRequest };
}) {
  const coin = parseOptionSymbol(p.ref.symbol).unit !== 'USD';
  const instQ = useOptionInstrument(p.ref.exchange, p.ref.symbol);
  const quoteQ = useOptionQuote(
    p.ref.exchange,
    p.ref.symbol,
    coin ? instQ.data?.option : undefined,
  );
  const spot = Number(quoteQ.data?.underlyingPrice);
  return (
    <ConfirmDetail
      rows={optionCloseDetailRows(p, close, spot > 0 ? spot : undefined)}
    />
  );
}
