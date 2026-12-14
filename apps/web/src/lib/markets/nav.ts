import { useMediaQuery } from '@/hooks/use-media-query';
import { useMarketsAccess } from './access';

export const MARKETS_PATH = '/markets';

export const MARKETS_WIDE_QUERY = '(min-width: 1024px)';

export function useMarketsNavShown(): boolean {
  const wide = useMediaQuery(MARKETS_WIDE_QUERY);
  const allowed = useMarketsAccess({ enabled: wide });
  return allowed === true && wide;
}
