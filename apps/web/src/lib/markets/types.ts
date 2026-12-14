import type { ExchangeId } from '@hoko/schemas';
import type { DataProvider } from '@luxalgo/vela';

export type UseMarketsAccess = (opts?: {
  enabled?: boolean;
}) => boolean | undefined;

export interface ExtraVenue {
  id: ExchangeId;
  name: string;
  create: () => DataProvider;
  symbolFor: (base: string) => string;
}
