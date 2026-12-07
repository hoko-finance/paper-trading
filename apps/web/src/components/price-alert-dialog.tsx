import { targetLevelAt } from '@hoko/price-alerts';
import {
  PRICE_ALERT_NOTE_MAX_CHARS,
  type PriceAlert,
  type PriceAlertCondition,
  type PriceAlertTarget,
} from '@hoko/schemas';
import {
  Checkbox,
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { Bell, Info } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { toast } from 'react-toastify';
import { ModalSheet } from '@/components/modal-sheet';
import { type MessageKey, t } from '@/i18n';
import {
  ALERT_COOLDOWNS,
  type AlertChartScope,
  type AlertCooldown,
  type AlertForm,
  alertFormErrors,
  DEFAULT_ALERT_COOLDOWN,
  frequencyOf,
  normalizePrice,
} from '@/lib/price-alerts/chart';
import { priceAlertSupported } from '@/lib/price-alerts/runtime';
import {
  createPriceAlert,
  removePriceAlert,
  updatePriceAlert,
  usePriceAlertsStore,
} from '@/lib/price-alerts/store';
import { fmtPrice } from '@/lib/price-format';

export type AlertDialogRequest =
  | {
      mode: 'create';
      scope: AlertChartScope;
      target: PriceAlertTarget;
    }
  | { mode: 'edit'; id: string };

export const CONDITION_LABEL: Record<PriceAlertCondition, MessageKey> = {
  cross: 'price-alert-condition-cross',
  crossUp: 'price-alert-condition-cross-up',
  crossDown: 'price-alert-condition-cross-down',
};

export const COOLDOWN_LABEL: Record<AlertCooldown, MessageKey> = {
  60: 'price-alert-cooldown-60',
  300: 'price-alert-cooldown-300',
  900: 'price-alert-cooldown-900',
  3600: 'price-alert-cooldown-3600',
};

export function initialAlertForm(
  target: PriceAlertTarget,
  alert?: PriceAlert,
): AlertForm {
  return {
    condition: alert?.condition ?? 'cross',
    repeat: alert?.frequency.kind === 'every',
    cooldownSec:
      alert?.frequency.kind === 'every'
        ? alert.frequency.cooldownSec
        : DEFAULT_ALERT_COOLDOWN,
    note: alert?.note ?? '',
    price: target.kind === 'price' ? target.price : '',
  };
}

type NotifyState = 'unsupported' | 'default' | 'granted' | 'denied';

function notifyState(): NotifyState {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

function NotifyToggle() {
  const id = useId();
  const [state, setState] = useState<NotifyState>(notifyState);
  const [asking, setAsking] = useState(false);
  const ask = async () => {
    if (typeof Notification === 'undefined') return;
    setAsking(true);
    try {
      const r = await Notification.requestPermission();
      setState(r);
    } catch {
      setState(notifyState());
    } finally {
      setAsking(false);
    }
  };
  const hint =
    state === 'granted'
      ? t('price-alert-notify-on')
      : state === 'denied'
        ? t('price-alert-notify-denied')
        : state === 'unsupported'
          ? t('price-alert-notify-unsupported')
          : undefined;
  return (
    <label
      htmlFor={id}
      className={cn(
        'flex gap-2 text-xs leading-relaxed',
        state === 'default'
          ? 'cursor-pointer text-foreground'
          : 'cursor-not-allowed text-muted-foreground',
      )}
    >
      <Checkbox
        id={id}
        className='mt-0.5'
        checked={state === 'granted'}
        disabled={state !== 'default' || asking}
        onCheckedChange={(v) => {
          if (v === true) void ask();
        }}
      />
      <span>
        {t('price-alert-notify')}
        {hint ? (
          <span
            className={cn(
              'block text-[11px]',
              state === 'denied' ? 'text-warning' : 'text-faint',
            )}
          >
            {hint}
          </span>
        ) : null}
      </span>
    </label>
  );
}

function useNow(on: boolean, ms = 1000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    const h = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(h);
  }, [on, ms]);
  return now;
}

export function PriceAlertDialog({
  request,
  tick,
  onClose,
}: {
  request: AlertDialogRequest;
  tick: string | undefined;
  onClose: () => void;
}) {
  const uid = useId();
  const existing = usePriceAlertsStore((s) =>
    request.mode === 'edit'
      ? s.alerts.find((a) => a.id === request.id)
      : undefined,
  );
  const target = request.mode === 'create' ? request.target : existing?.target;
  const scope: AlertChartScope | undefined =
    request.mode === 'create' ? request.scope : existing;
  const [form, setForm] = useState<AlertForm | null>(() =>
    target ? initialAlertForm(target, existing) : null,
  );
  const [tried, setTried] = useState(false);
  const isLine = target?.kind === 'line';
  const now = useNow(isLine);

  const gone = request.mode === 'edit' && !existing;
  useEffect(() => {
    if (!gone) return;
    toast.info(t('price-alert-gone'));
    onClose();
  }, [gone, onClose]);
  if (!target || !scope || !form) return null;

  const supported = priceAlertSupported(scope);
  const errors = alertFormErrors(form, target.kind);
  const set = (patch: Partial<AlertForm>) =>
    setForm((f) => (f ? { ...f, ...patch } : f));
  const level = isLine ? targetLevelAt(target, now) : undefined;

  const submit = () => {
    setTried(true);
    if (request.mode === 'create' && !supported) return;
    if (errors.length) {
      toast.error(t('price-alert-invalid'));
      return;
    }
    const nextTarget: PriceAlertTarget =
      target.kind === 'price'
        ? { kind: 'price', price: normalizePrice(form.price) ?? target.price }
        : target;
    const note = form.note.trim();
    const frequency = frequencyOf(form);
    let ok: boolean;
    if (request.mode === 'create') {
      ok =
        createPriceAlert({
          exchange: scope.exchange,
          env: scope.env,
          symbol: scope.symbol,
          target: nextTarget,
          condition: form.condition,
          frequency,
          ...(note ? { note } : {}),
        }) !== undefined;
      if (ok) toast.success(t('price-alert-created'));
    } else {
      ok = updatePriceAlert(request.id, {
        ...(target.kind === 'price' ? { target: nextTarget } : {}),
        condition: form.condition,
        frequency,
        note,
      });
      if (ok) toast.success(t('price-alert-updated'));
    }
    if (!ok) {
      toast.error(t('price-alert-save-failed'));
      return;
    }
    onClose();
  };

  const field = 'mb-1 block text-xs text-muted-foreground';
  const showErr = (e: 'price' | 'note') => tried && errors.includes(e);

  return (
    <ModalSheet onClose={onClose} className='md:w-100'>
      <form
        className='flex flex-col gap-3 p-4'
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className='flex items-center gap-2 pr-8 font-semibold text-sm'>
          <Bell className='size-4 shrink-0 text-primary' />
          <span className='truncate'>
            {t(
              request.mode === 'create'
                ? 'price-alert-title-create'
                : 'price-alert-title-edit',
            )}
            <span className='ml-1.5 font-normal text-muted-foreground'>
              {scope.symbol}
            </span>
          </span>
        </div>

        <div className='flex gap-2 rounded-lg bg-secondary/60 px-3 py-2 text-xs leading-relaxed'>
          <Info className='mt-0.5 size-3.5 shrink-0 text-primary' />
          <span>{t('price-alert-open-only')}</span>
        </div>
        {!supported ? (
          <div className='text-warning text-xs leading-relaxed'>
            {t('price-alert-unsupported')}
          </div>
        ) : null}

        {target.kind === 'price' ? (
          <div>
            <label className={field} htmlFor={`${uid}-px`}>
              {t('price-alert-price')}
            </label>
            <input
              id={`${uid}-px`}
              value={form.price}
              onChange={(e) => set({ price: e.target.value })}
              inputMode='decimal'
              autoComplete='off'
              className={cn(
                'w-full rounded-lg border bg-background px-3 py-2.5 font-mono text-sm outline-none',
                showErr('price')
                  ? 'border-destructive'
                  : 'border-input focus:border-primary/60',
              )}
            />
            {showErr('price') ? (
              <div className='mt-1 text-[11px] text-destructive'>
                {t('price-alert-invalid-price')}
              </div>
            ) : null}
          </div>
        ) : (
          <div>
            <div className={field}>{t('price-alert-line-price')}</div>
            <div className='rounded-lg border border-input bg-secondary/40 px-3 py-2.5 font-mono text-sm tabular-nums'>
              {level !== undefined ? fmtPrice(level, tick) : '—'}
            </div>
            <div className='mt-1 text-[11px] text-faint leading-relaxed'>
              {level === undefined
                ? t('price-alert-line-no-value')
                : t('price-alert-line-follows')}
            </div>
          </div>
        )}

        <div className='grid grid-cols-2 gap-2.5'>
          <div>
            <div className={field}>{t('price-alert-condition')}</div>
            <Select
              value={form.condition}
              onValueChange={(v) =>
                set({ condition: v as PriceAlertCondition })
              }
            >
              <SelectTrigger
                aria-label={t('price-alert-condition')}
                className='w-full'
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(CONDITION_LABEL) as PriceAlertCondition[]).map(
                  (c) => (
                    <SelectItem key={c} value={c}>
                      {t(CONDITION_LABEL[c])}
                    </SelectItem>
                  ),
                )}
              </SelectContent>
            </Select>
          </div>
          <div>
            <div className={field}>{t('price-alert-frequency')}</div>
            <Select
              value={form.repeat ? 'every' : 'once'}
              onValueChange={(v) => set({ repeat: v === 'every' })}
            >
              <SelectTrigger
                aria-label={t('price-alert-frequency')}
                className='w-full'
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='once'>
                  {t('price-alert-frequency-once')}
                </SelectItem>
                <SelectItem value='every'>
                  {t('price-alert-frequency-every')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {form.repeat ? (
          <div>
            <div className={field}>{t('price-alert-cooldown')}</div>
            <Select
              value={String(form.cooldownSec)}
              onValueChange={(v) => set({ cooldownSec: Number(v) })}
            >
              <SelectTrigger
                aria-label={t('price-alert-cooldown')}
                className='w-full'
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(ALERT_COOLDOWNS as readonly number[]).includes(
                  form.cooldownSec,
                ) ? null : (
                  <SelectItem value={String(form.cooldownSec)}>
                    {`${form.cooldownSec}s`}
                  </SelectItem>
                )}
                {ALERT_COOLDOWNS.map((s) => (
                  <SelectItem key={s} value={String(s)}>
                    {t(COOLDOWN_LABEL[s])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        <div>
          <label className={field} htmlFor={`${uid}-note`}>
            {t('price-alert-note')}
          </label>
          <textarea
            id={`${uid}-note`}
            value={form.note}
            onChange={(e) => set({ note: e.target.value })}
            placeholder={t('price-alert-note-placeholder')}
            rows={2}
            className={cn(
              'w-full resize-none rounded-lg border bg-background px-3 py-2 text-sm outline-none',
              showErr('note')
                ? 'border-destructive'
                : 'border-input focus:border-primary/60',
            )}
          />
          {showErr('note') ? (
            <div className='mt-1 text-[11px] text-destructive'>
              {t('price-alert-note-too-long', {
                n: String(PRICE_ALERT_NOTE_MAX_CHARS),
              })}
            </div>
          ) : null}
        </div>

        <NotifyToggle />

        <div className='flex gap-2.5 pt-1'>
          {request.mode === 'edit' ? (
            <button
              type='button'
              onClick={() => {
                if (removePriceAlert(request.id))
                  toast.success(t('price-alert-deleted'));
                else toast.error(t('price-alert-delete-failed'));
                onClose();
              }}
              className='basis-20 rounded-lg border border-input py-2.5 text-destructive text-sm'
            >
              {t('price-alert-delete')}
            </button>
          ) : (
            <button
              type='button'
              onClick={onClose}
              className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm'
            >
              {t('order-cancel')}
            </button>
          )}
          <button
            type='submit'
            disabled={request.mode === 'create' && !supported}
            className='flex-1 rounded-lg bg-primary py-2.5 font-bold text-primary-foreground text-sm hover:brightness-110 disabled:opacity-60'
          >
            {t(
              request.mode === 'create'
                ? 'price-alert-create'
                : 'price-alert-save',
            )}
          </button>
        </div>
      </form>
    </ModalSheet>
  );
}
