import type { InstrumentRef } from '@hoko/schemas';
import { perpSymbolToBitget } from './adapters/bitget/map';
import { refToDeribitInstrumentName } from './adapters/deribit/map';
import { refToOkxInstId } from './adapters/okx/map';

export function rawSymbolOf(ref: InstrumentRef): string | undefined {
  try {
    switch (ref.exchange) {
      case 'okx':
        return refToOkxInstId(ref);
      case 'bitget':
        return ref.marketType === 'perp'
          ? perpSymbolToBitget(ref.symbol)
          : undefined;
      case 'deribit':
        return refToDeribitInstrumentName(ref);
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}
