import { ACCOUNT_EVENTS_ALIAS, type PriceAlert } from '@hoko/schemas';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { marketWs, useMarketChannels } from '@/hooks/use-market-ws';
import { t } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { holdInOneTab } from '@/lib/one-tab-hold';
import { PERP_TRADE_EXCHANGES, usePerpExchangeChoice } from '@/lib/perp-orders';
import { usePerpSymbolBridge } from '@/lib/perp-symbol-bridge';
import {
  AlertToastSlots,
  maxAlertToasts,
  PRICE_ALERT_TOAST_CONTAINER,
} from '@/lib/price-alerts/alert-toasts';
import { describeFiring, type FiringText } from '@/lib/price-alerts/describe';
import { prependFiring } from '@/lib/price-alerts/log';
import {
  type FiredPriceAlert,
  firedFromEvent,
  logEntryOf,
  watchingAlerts,
} from '@/lib/price-alerts/runtime';
import {
  applyFiredAlert,
  setPriceAlertsTransport,
  usePriceAlertsStore,
  usePriceAlertsUser,
} from '@/lib/price-alerts/store';
import { httpPriceAlertsTransport } from '@/lib/price-alerts/transport';
import { playAlertSound } from '@/lib/sounds';
import { playOnce } from '@/lib/tpsl-sound';
import type { PerpCarryState } from '@/pages/perps';

setPriceAlertsTransport(httpPriceAlertsTransport);

function useAlertUserId(): string | null {
  const { enabled, authenticated, did } = useAuth();
  if (!authenticated) return null;
  if (did) return did;
  return enabled ? null : 'local';
}

export function useOpenAlertChart(): (a: PriceAlert) => void {
  const navigate = useNavigate();
  const setExchange = usePerpExchangeChoice();
  return (a) => {
    if (PERP_TRADE_EXCHANGES.includes(a.exchange)) setExchange(a.exchange);
    const select = usePerpSymbolBridge.getState().select;
    if (select) select(a.symbol);
    else {
      void navigate('/perps', {
        state: { symbol: a.symbol } satisfies PerpCarryState,
      });
    }
  };
}

function AlertToast({ text }: { text: FiringText }) {
  return (
    <div className='flex flex-col gap-0.5 text-sm'>
      <div className='font-medium'>{text.title}</div>
      <div className='tabular-nums'>
        {text.what} · {text.now}
      </div>
      {text.note && (
        <div className='break-words text-muted-foreground'>{text.note}</div>
      )}
      {text.late && <div className='text-warning text-xs'>{text.late}</div>}
      <div className='text-muted-foreground text-xs'>
        {t('price-alert-open-chart')}
      </div>
    </div>
  );
}

function showAlertToast(
  slots: AlertToastSlots,
  f: FiredPriceAlert,
  text: FiringText,
  open: () => void,
): void {
  const containerId = PRICE_ALERT_TOAST_CONTAINER;
  const isMobile =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(max-width: 767px)').matches === true;
  const place = slots.place(f.alert.id, maxAlertToasts(isMobile));
  for (const id of place.evict) toast.dismiss({ id, containerId });
  const content = <AlertToast text={text} />;
  if (place.update && toast.isActive(place.toastId, containerId)) {
    toast.update(place.toastId, {
      containerId,
      render: content,
      onClick: open,
    });
    return;
  }
  toast.info(content, {
    containerId,
    toastId: place.toastId,
    autoClose: false,
    onClick: open,
    onClose: () => slots.closed(place.toastId),
  });
}

function useAwakeWhileWatching(userId: string | null): void {
  const watching = usePriceAlertsStore((s) => watchingAlerts(s, userId));
  useEffect(() => {
    if (!userId || !watching) return;
    return holdInOneTab(`hoko-price-alert-awake:${userId}`, () =>
      marketWs.keepAwake(EVENT_CHANNELS),
    );
  }, [userId, watching]);
}

export function PriceAlertRuntime() {
  const userId = useAlertUserId();
  usePriceAlertsUser(userId);
  useMarketChannels(userId ? EVENT_CHANNELS : NO_CHANNELS);
  useAwakeWhileWatching(userId);

  const openChart = useOpenAlertChart();
  const openRef = useRef(openChart);
  openRef.current = openChart;

  useEffect(() => {
    if (!userId) return;
    const slots = new AlertToastSlots();
    return marketWs.onPush(ACCOUNT_EVENTS_ALIAS, (data) => {
      const got = firedFromEvent(data);
      if (!got) return;
      const { event, fired } = got;
      applyFiredAlert(fired.alert);
      prependFiring(logEntryOf(event));
      const text = describeFiring(fired);
      const open = () => openRef.current(fired.alert);
      showAlertToast(slots, fired, text, open);
      void playOnce(event.id, playAlertSound);
    });
  }, [userId]);

  return null;
}

const EVENT_CHANNELS: readonly string[] = [ACCOUNT_EVENTS_ALIAS];
const NO_CHANNELS: readonly string[] = [];
