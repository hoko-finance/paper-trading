import { Settings } from 'lucide-react';
import { useState } from 'react';
import { ActionHint } from '@/components/hint';
import {
  TradeSettingsDialog,
  type TradeSettingsTab,
} from '@/components/trade-settings-dialog';
import { useMediaQuery } from '@/hooks/use-media-query';
import { t } from '@/i18n';
import { useMountedChartBridges } from '@/lib/vela/chart-bridges';

const DESKTOP_CHART_QUERY = '(min-width: 1024px)';

export function PerpTradeSettingsButton() {
  const [open, setOpen] = useState(false);
  const label = t('perp-trade-settings');
  return (
    <>
      <ActionHint text={label}>
        <button
          type='button'
          aria-label={label}
          onClick={() => setOpen(true)}
          className='tap-area shrink-0 rounded-full px-1.5 text-muted-foreground hover:text-foreground'
        >
          <Settings size={15} />
        </button>
      </ActionHint>
      {open ? (
        <PerpTradeSettingsDialog
          initialTab='orders'
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

export function PerpTradeSettingsDialog({
  initialTab,
  onClose,
}: {
  initialTab: TradeSettingsTab;
  onClose: () => void;
}) {
  const desktop = useMediaQuery(DESKTOP_CHART_QUERY);
  const bridges = useMountedChartBridges();
  return (
    <TradeSettingsDialog
      initialTab={initialTab}
      chart={{
        sheet: !desktop,
        visibility: bridges?.visibility,
        shortcuts: bridges?.shortcuts,
      }}
      onClose={onClose}
    />
  );
}
