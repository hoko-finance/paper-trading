import { useMediaQuery } from '@/hooks/use-media-query';
import { useMarketsAccess } from './access';

export const MARKETS_PATH = '/markets';

export const MARKETS_WIDE_QUERY = '(min-width: 1024px)';

export function useMarketsNavShown(): boolean {
  const allowed = useMarketsAccess();
  const wide = useMediaQuery(MARKETS_WIDE_QUERY);
  return allowed === true && wide;
}
