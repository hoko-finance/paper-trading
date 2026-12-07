import type { PriceAlert } from '@hoko/schemas';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { marketWs, useMarketChannels } from '@/hooks/use-market-ws';
import { t } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { PERP_TRADE_EXCHANGES, usePerpExchangeChoice } from '@/lib/perp-orders';
import { usePerpSymbolBridge } from '@/lib/perp-symbol-bridge';
import {
  AlertToastSlots,
  maxAlertToasts,
  PRICE_ALERT_TOAST_CONTAINER,
} from '@/lib/price-alerts/alert-toasts';
import {
  describeFiring,
  type FiringText,
  firingBody,
} from '@/lib/price-alerts/describe';
import {
  type FiredPriceAlert,
  priceAlertChannels,
  startPriceAlertRuntime,
} from '@/lib/price-alerts/runtime';
import {
  usePriceAlertsStore,
  usePriceAlertsUser,
} from '@/lib/price-alerts/store';
import { playAlertSound } from '@/lib/sounds';
import type { PerpCarryState } from '@/pages/perps';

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

function showSystemNotification(
  f: FiredPriceAlert,
  text: FiringText,
  open: () => void,
): void {
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden')
    return;
  if (typeof Notification === 'undefined') return;
  if (Notification.permission !== 'granted') return;
  const body = firingBody(text);
  const tag = `price-alert:${f.alert.id}:${f.alert.lastTriggeredAt ?? ''}`;
  try {
    const n = new Notification(text.title, { body, tag });
    n.onclick = () => {
      window.focus();
      open();
      n.close();
    };
  } catch {
    const params = new URLSearchParams({
      ex: f.alert.exchange,
      symbol: f.alert.symbol,
    });
    void navigator.serviceWorker?.ready
      .then((reg) =>
        reg.showNotification(text.title, {
          body,
          tag,
          data: { url: `/perps?${params.toString()}` },
        }),
      )
      .catch(() => {});
  }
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

export function PriceAlertRuntime() {
  const userId = useAlertUserId();
  usePriceAlertsUser(userId);
  const [leader, setLeader] = useState(false);
  const alerts = usePriceAlertsStore((s) => s.alerts);
  const channels = leader ? priceAlertChannels(alerts) : [];
  useMarketChannels(channels);
  const watching = channels.length > 0;
  useEffect(() => {
    if (!watching) return;
    return marketWs.keepAwake();
  }, [watching]);

  const openChart = useOpenAlertChart();
  const openRef = useRef(openChart);
  openRef.current = openChart;

  useEffect(() => {
    if (!userId) return;
    const slots = new AlertToastSlots();
    const stop = startPriceAlertRuntime({
      userId,
      onLeaderChange: setLeader,
      onFire: (f) => {
        const text = describeFiring(f);
        const open = () => openRef.current(f.alert);
        playAlertSound();
        showAlertToast(slots, f, text, open);
        showSystemNotification(f, text, open);
      },
    });
    return () => {
      stop();
      setLeader(false);
    };
  }, [userId]);

  return null;
}
