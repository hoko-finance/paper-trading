import { type InstrumentRef, isOptionListed } from '@hoko/schemas';
import { useNavigate } from 'react-router-dom';
import { parseOptionExpiryTs } from '@/lib/option-format';
import { usePerpExchangeChoice } from '@/lib/perp-orders';
import type { OptionExchangeId, ProCarryState } from '@/pages/options-pro';
import type { PerpCarryState } from '@/pages/perps';
import { useUiStore } from '@/stores/ui';

export type TradePanelTab = 'positions';

export function useGoToTradePage(): (
  ref: InstrumentRef,
  opts?: { panel?: TradePanelTab },
) => void {
  const navigate = useNavigate();
  const setPerpExchange = usePerpExchangeChoice();
  const setAsset = useUiStore((s) => s.setAsset);

  return (ref, opts) => {
    const panel = opts?.panel;
    if (ref.marketType === 'perp') {
      setPerpExchange(ref.exchange);
      void navigate('/perps', {
        state: { symbol: ref.symbol, panel } satisfies PerpCarryState,
      });
      return;
    }
    const [head = ''] = ref.symbol.split('-');
    const [asset] = head.split('_');
    if (asset && isOptionListed(ref.exchange, asset)) setAsset(asset);
    void navigate('/options/pro', {
      state: {
        exchange: ref.exchange as OptionExchangeId,
        settle: head.includes('_USD') ? 'usd' : 'coin',
        expiryTs: parseOptionExpiryTs(ref.symbol),
        strike: Number(ref.symbol.split('-')[2]),
        side: ref.symbol.split('-')[3] === 'P' ? 'put' : 'call',
        panel,
      } satisfies ProCarryState,
    });
  };
}
