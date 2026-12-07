import { targetLevelAt } from '@hoko/price-alerts';
import type { PriceAlertCondition, PriceAlertTarget } from '@hoko/schemas';
import {
  Checkbox,
  cn,
  DateTimePicker,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  ToggleGroup,
  ToggleGroupItem,
} from '@hoko/ui';
import { BellRing, ChevronDown, Info } from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import {
  MODAL_FOOT,
  MODAL_HEAD,
  MODAL_SCROLL,
  ModalSheet,
} from '@/components/modal-sheet';
import { TimeZoneList } from '@/components/time-zone-list';
import { type MessageKey, t } from '@/i18n';
import {
  displayTimeZone,
  fmtInputValue,
  parseInputValue,
} from '@/lib/display-time';
import { exchangeName } from '@/lib/exchanges';
import {
  ALERT_COOLDOWNS,
  type AlertChartScope,
  type AlertCooldown,
} from '@/lib/price-alerts/chart';
import {
  type AlertForm,
  type AlertFormError,
  alertFormErrors,
  conditionChoices,
  type EndChoice,
  endChoices,
  type FrequencyChoice,
  fmtDayMinute,
  formRecord,
  formTarget,
  frequencyChoices,
  generatedAlertName,
  initialAlertForm,
  shortSymbol,
  type WindowChoice,
  windowChoices,
} from '@/lib/price-alerts/form';
import { priceAlertSupported } from '@/lib/price-alerts/runtime';
import {
  createPriceAlert,
  rearmPriceAlert,
  removePriceAlert,
  updatePriceAlert,
  usePriceAlertsStore,
} from '@/lib/price-alerts/store';
import { fmtPrice } from '@/lib/price-format';
import { timeZoneOptions } from '@/lib/time-zone-options';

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
  above: 'price-alert-condition-above',
  below: 'price-alert-condition-below',
  enterChannel: 'price-alert-condition-enter-channel',
  exitChannel: 'price-alert-condition-exit-channel',
  insideChannel: 'price-alert-condition-inside-channel',
  outsideChannel: 'price-alert-condition-outside-channel',
};

export const COOLDOWN_LABEL: Record<AlertCooldown, MessageKey> = {
  60: 'price-alert-cooldown-60',
  300: 'price-alert-cooldown-300',
  900: 'price-alert-cooldown-900',
  3600: 'price-alert-cooldown-3600',
};

const FREQUENCY_LABEL: Record<FrequencyChoice, MessageKey> = {
  once: 'price-alert-frequency-once',
  perBar: 'price-alert-frequency-bar',
  minute: 'price-alert-frequency-minute',
  every: 'price-alert-frequency-every',
};
const FREQUENCY_HINT: Record<FrequencyChoice, MessageKey> = {
  once: 'price-alert-frequency-once-hint',
  perBar: 'price-alert-frequency-bar-hint',
  minute: 'price-alert-frequency-minute-hint',
  every: 'price-alert-frequency-every-hint',
};
const WINDOW_LABEL: Record<WindowChoice, MessageKey> = {
  always: 'price-alert-window-always',
  session: 'price-alert-window-session',
  custom: 'price-alert-window-custom',
};
const END_LABEL: Record<EndChoice, MessageKey> = {
  never: 'price-alert-end-never',
  at: 'price-alert-end-at',
  count: 'price-alert-end-count',
};
const WEEKDAY_LABEL: Record<number, MessageKey> = {
  1: 'price-alert-weekday-1',
  2: 'price-alert-weekday-2',
  3: 'price-alert-weekday-3',
  4: 'price-alert-weekday-4',
  5: 'price-alert-weekday-5',
  6: 'price-alert-weekday-6',
  7: 'price-alert-weekday-7',
};

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);
const pad2 = (n: number) => String(n).padStart(2, '0');

const FIELD_LABEL = 'mb-1.5 block text-xs text-muted-foreground';
const INPUT =
  'w-full rounded-lg border bg-background px-3 py-2 text-sm outline-none';

function Field({
  label,
  htmlFor,
  error,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  error?: string | undefined;
  hint?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div>
      {htmlFor ? (
        <label className={FIELD_LABEL} htmlFor={htmlFor}>
          {label}
        </label>
      ) : (
        <div className={FIELD_LABEL}>{label}</div>
      )}
      {children}
      {error ? (
        <div className='mt-1 text-[11px] text-destructive'>{error}</div>
      ) : hint ? (
        <div className='mt-1 text-[11px] text-faint leading-relaxed'>
          {hint}
        </div>
      ) : null}
    </div>
  );
}

function ChoiceSelect<T extends string>({
  value,
  choices,
  label,
  text,
  onChange,
}: {
  value: T;
  choices: readonly T[];
  label: string;
  text: (v: T) => string;
  onChange: (v: T) => void;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as T)}>
      <SelectTrigger aria-label={label} className='w-full'>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {choices.map((c) => (
          <SelectItem key={c} value={c}>
            {text(c)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function DayMinuteSelect({
  value,
  label,
  onChange,
}: {
  value: number;
  label: string;
  onChange: (min: number) => void;
}) {
  const h = Math.floor(value / 60);
  const m = value % 60;
  return (
    <div className='flex items-center gap-1'>
      <Select
        value={String(h)}
        onValueChange={(v) => onChange(Number(v) * 60 + m)}
      >
        <SelectTrigger
          aria-label={`${label} ${t('price-alert-hour')}`}
          className='w-16 font-mono tabular-nums'
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className='max-h-64'>
          {HOURS.map((x) => (
            <SelectItem key={x} value={String(x)} className='font-mono'>
              {pad2(x)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className='text-muted-foreground'>:</span>
      <Select
        value={String(m)}
        onValueChange={(v) => onChange(h * 60 + Number(v))}
      >
        <SelectTrigger
          aria-label={`${label} ${t('price-alert-minute')}`}
          className='w-16 font-mono tabular-nums'
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className='max-h-64'>
          {MINUTES.map((x) => (
            <SelectItem key={x} value={String(x)} className='font-mono'>
              {pad2(x)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function TimeZoneSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (zone: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = useMemo(
    () =>
      timeZoneOptions()
        .slice(3)
        .find((o) => o.value === value)?.label ?? value,
    [value],
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type='button'
          aria-label={t('price-alert-time-zone')}
          className={cn(
            INPUT,
            'flex min-w-0 items-center justify-between gap-2 border-input text-left',
          )}
        >
          <span className='truncate'>{label}</span>
          <ChevronDown className='size-4 shrink-0 opacity-50' />
        </button>
      </PopoverTrigger>
      <PopoverContent className='w-72 p-0' align='end'>
        <TimeZoneList
          value={value}
          onPick={(zone) => {
            onChange(zone);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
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

const ERROR_TEXT: Partial<Record<AlertFormError, MessageKey>> = {
  price: 'price-alert-invalid-price',
  lower: 'price-alert-invalid-price',
  upper: 'price-alert-invalid-price',
  order: 'price-alert-channel-order',
  days: 'price-alert-days-required',
  endAt: 'price-alert-end-at-past',
  endCount: 'price-alert-end-count-invalid',
};

export function PriceAlertDialog({
  request,
  tick,
  timeframe,
  onClose,
}: {
  request: AlertDialogRequest;
  tick: string | undefined;
  timeframe?: string | undefined;
  onClose: () => void;
}) {
  const uid = useId();
  const existing = usePriceAlertsStore((s) =>
    request.mode === 'edit'
      ? s.alerts.find((a) => a.id === request.id)
      : undefined,
  );
  const base = request.mode === 'create' ? request.target : existing?.target;
  const scope: AlertChartScope | undefined =
    request.mode === 'create' ? request.scope : existing;
  const barTf =
    existing?.frequency.kind === 'perBar' &&
    existing.frequency.timeframe !== '1m'
      ? existing.frequency.timeframe
      : timeframe;
  const [form, setForm] = useState<AlertForm | null>(() =>
    base && scope
      ? initialAlertForm(
          base,
          {
            kind: base.kind,
            symbol: scope.symbol,
            timeframe: barTf,
            timeZone: displayTimeZone(),
          },
          existing,
        )
      : null,
  );
  const [tried, setTried] = useState(false);
  const isLine = base?.kind === 'line';
  const now = useNow(isLine);

  const gone = request.mode === 'edit' && !existing;
  useEffect(() => {
    if (!gone) return;
    toast.info(t('price-alert-gone'));
    onClose();
  }, [gone, onClose]);
  if (!base || !scope || !form) return null;

  const supported = priceAlertSupported(scope);
  const errors = alertFormErrors(form, base);
  const set = (patch: Partial<AlertForm>) =>
    setForm((f) => (f ? { ...f, ...patch } : f));
  const err = (e: AlertFormError) =>
    tried && errors.includes(e) && ERROR_TEXT[e] ? t(ERROR_TEXT[e]) : undefined;
  const channel =
    !isLine &&
    (
      [
        'enterChannel',
        'exitChannel',
        'insideChannel',
        'outsideChannel',
      ] as const
    ).includes(form.condition as 'enterChannel');
  const level = isLine ? targetLevelAt(base, now) : undefined;
  const target = formTarget(form, base);
  const generated = generatedAlertName(
    scope.symbol,
    form.condition,
    target ?? base,
    tick,
  );
  const freqs = frequencyChoices(barTf);
  const ends = endChoices(form.frequency);
  const zone = displayTimeZone();

  const submit = () => {
    setTried(true);
    if (request.mode === 'create' && !supported) return;
    const rec = formRecord(form, base, barTf);
    if (!rec) {
      toast.error(t('price-alert-invalid'));
      return;
    }
    let ok: boolean;
    if (request.mode === 'create') {
      const { name, note, activeWindow, end, ...rest } = rec;
      ok =
        createPriceAlert({
          exchange: scope.exchange,
          env: scope.env,
          symbol: scope.symbol,
          ...rest,
          ...(name ? { name } : {}),
          ...(note ? { note } : {}),
          ...(activeWindow ? { activeWindow } : {}),
          ...(end ? { end } : {}),
        }) !== undefined;
      if (ok) toast.success(t('price-alert-created'));
    } else {
      ok = updatePriceAlert(request.id, {
        ...rec,
        ...(base.kind === 'line' ? { target: base } : {}),
      });
      if (
        ok &&
        existing &&
        (existing.status === 'triggered' || existing.status === 'expired')
      ) {
        rearmPriceAlert(request.id);
      }
      if (ok) toast.success(t('price-alert-updated'));
    }
    if (!ok) {
      toast.error(t('price-alert-save-failed'));
      return;
    }
    onClose();
  };

  const priceInput = (key: 'price' | 'lower' | 'upper', label: string) => (
    <Field label={label} htmlFor={`${uid}-${key}`} error={err(key)}>
      <input
        id={`${uid}-${key}`}
        value={form[key]}
        onChange={(e) => set({ [key]: e.target.value })}
        inputMode='decimal'
        autoComplete='off'
        className={cn(
          INPUT,
          'font-mono tabular-nums',
          err(key)
            ? 'border-destructive'
            : 'border-input focus:border-primary/60',
        )}
      />
    </Field>
  );

  return (
    <ModalSheet onClose={onClose} className='md:w-120'>
      <form
        className='flex min-h-0 flex-1 flex-col'
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className={cn(MODAL_HEAD, 'border-input border-b pr-10 pb-3')}>
          <div className='font-semibold text-base'>
            {t(
              request.mode === 'create'
                ? 'price-alert-title-create'
                : 'price-alert-title-edit',
            )}
          </div>
          <div className='mt-0.5 truncate text-muted-foreground text-xs'>
            {`${exchangeName(scope.exchange)}:${shortSymbol(scope.symbol)}`}
            {barTf ? ` · ${barTf}` : ''}
          </div>
        </div>

        <div className={cn(MODAL_SCROLL, 'flex flex-col gap-3.5 py-3.5')}>
          <div className='flex gap-2 rounded-lg bg-secondary/60 px-3 py-2 text-xs leading-relaxed'>
            <Info className='mt-0.5 size-3.5 shrink-0 text-primary' />
            <span>{t('price-alert-open-only')}</span>
          </div>
          {!supported ? (
            <div className='text-warning text-xs leading-relaxed'>
              {t('price-alert-unsupported')}
            </div>
          ) : null}

          <Field label={t('price-alert-condition')}>
            <ChoiceSelect
              value={form.condition}
              choices={conditionChoices(base.kind)}
              label={t('price-alert-condition')}
              text={(c) => t(CONDITION_LABEL[c])}
              onChange={(condition) => {
                const toChannel = conditionChoices('channel')
                  .slice(5)
                  .includes(condition);
                set(
                  toChannel && !channel
                    ? { condition, lower: form.price || form.lower }
                    : !toChannel && channel
                      ? { condition, price: form.lower || form.price }
                      : { condition },
                );
              }}
            />
          </Field>

          {isLine ? (
            <Field
              label={t('price-alert-line-price')}
              hint={
                level === undefined
                  ? t('price-alert-line-no-value')
                  : t('price-alert-line-follows')
              }
            >
              <div className='rounded-lg border border-input bg-secondary/40 px-3 py-2 font-mono text-sm tabular-nums'>
                {level !== undefined ? fmtPrice(level, tick) : '—'}
              </div>
            </Field>
          ) : channel ? (
            <div className='grid grid-cols-2 gap-2.5'>
              {priceInput('upper', t('price-alert-upper'))}
              {priceInput('lower', t('price-alert-lower'))}
              {err('order') ? (
                <div className='col-span-2 -mt-1 text-[11px] text-destructive'>
                  {err('order')}
                </div>
              ) : null}
            </div>
          ) : (
            priceInput('price', t('price-alert-price'))
          )}

          <Field label={t('price-alert-name')} htmlFor={`${uid}-name`}>
            <input
              id={`${uid}-name`}
              value={form.nameEdited ? form.name : generated}
              onChange={(e) => set({ name: e.target.value, nameEdited: true })}
              onBlur={() => {
                if (form.nameEdited && !form.name.trim())
                  set({ name: '', nameEdited: false });
              }}
              maxLength={80}
              autoComplete='off'
              className={cn(INPUT, 'border-input focus:border-primary/60')}
            />
          </Field>

          <Field
            label={t('price-alert-frequency')}
            hint={t(FREQUENCY_HINT[form.frequency])}
          >
            <ChoiceSelect
              value={freqs.includes(form.frequency) ? form.frequency : 'once'}
              choices={freqs}
              label={t('price-alert-frequency')}
              text={(f) => t(FREQUENCY_LABEL[f])}
              onChange={(frequency) =>
                set(
                  frequency === 'once' && form.end === 'count'
                    ? { frequency, end: 'never' }
                    : { frequency },
                )
              }
            />
          </Field>
          {form.frequency === 'every' ? (
            <Field label={t('price-alert-cooldown')}>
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
            </Field>
          ) : null}

          <Field label={t('price-alert-window')} error={err('days')}>
            <ChoiceSelect
              value={form.window}
              choices={windowChoices(scope.symbol)}
              label={t('price-alert-window')}
              text={(w) => t(WINDOW_LABEL[w])}
              onChange={(window) => set({ window })}
            />
            {form.window === 'custom' ? (
              <div className='mt-2 flex flex-col gap-2'>
                <ToggleGroup
                  type='multiple'
                  variant='outline'
                  size='sm'
                  spacing={1.5}
                  value={form.days.map(String)}
                  onValueChange={(v) => set({ days: v.map(Number) })}
                  aria-label={t('price-alert-weekdays')}
                  className='flex-wrap'
                >
                  {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                    <ToggleGroupItem
                      key={d}
                      value={String(d)}
                      className='h-7 px-2.5 text-xs data-[state=on]:bg-foreground data-[state=on]:text-background'
                    >
                      {t(WEEKDAY_LABEL[d] as MessageKey)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                <div className='flex flex-wrap items-center gap-2'>
                  <DayMinuteSelect
                    value={form.startMin}
                    label={t('price-alert-window-from')}
                    onChange={(startMin) => set({ startMin })}
                  />
                  <span className='text-muted-foreground text-xs'>
                    {t('price-alert-window-to')}
                  </span>
                  <DayMinuteSelect
                    value={form.endMin}
                    label={t('price-alert-window-until')}
                    onChange={(endMin) => set({ endMin })}
                  />
                  <div className='min-w-40 flex-1'>
                    <TimeZoneSelect
                      value={form.timeZone}
                      onChange={(timeZone) => set({ timeZone })}
                    />
                  </div>
                </div>
                {form.endMin <= form.startMin ? (
                  <div className='text-[11px] text-faint'>
                    {t('price-alert-window-overnight', {
                      from: fmtDayMinute(form.startMin),
                      to: fmtDayMinute(form.endMin),
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
          </Field>

          <Field
            label={t('price-alert-end')}
            error={err('endAt') ?? err('endCount')}
          >
            <ChoiceSelect
              value={ends.includes(form.end) ? form.end : 'never'}
              choices={ends}
              label={t('price-alert-end')}
              text={(e) => t(END_LABEL[e])}
              onChange={(end) => set({ end })}
            />
            {form.end === 'at' ? (
              <div className='mt-2'>
                <DateTimePicker
                  value={
                    form.endAt !== undefined
                      ? fmtInputValue(form.endAt, zone)
                      : ''
                  }
                  min={fmtInputValue(Date.now(), zone)}
                  onChange={(v) => {
                    const ms = parseInputValue(v, zone);
                    set({ endAt: Number.isFinite(ms) ? ms : undefined });
                  }}
                  className='w-full'
                />
              </div>
            ) : form.end === 'count' ? (
              <div className='mt-2 flex items-center gap-2'>
                <input
                  aria-label={t('price-alert-end-count')}
                  value={form.endCount}
                  onChange={(e) => set({ endCount: e.target.value })}
                  inputMode='numeric'
                  className={cn(
                    INPUT,
                    'w-24 font-mono tabular-nums',
                    err('endCount')
                      ? 'border-destructive'
                      : 'border-input focus:border-primary/60',
                  )}
                />
                <span className='text-muted-foreground text-xs'>
                  {t('price-alert-end-count-unit')}
                </span>
              </div>
            ) : null}
          </Field>

          <Field label={t('price-alert-destinations')}>
            <div className='flex flex-col divide-y divide-border rounded-lg border border-input'>
              <div className='flex items-center gap-2.5 px-3 py-2 text-sm'>
                <Checkbox
                  checked
                  disabled
                  aria-label={t('price-alert-in-app')}
                />
                <BellRing className='size-4 text-muted-foreground' />
                <span className='flex flex-col leading-tight'>
                  {t('price-alert-in-app')}
                  <span className='text-[11px] text-faint'>
                    {t('price-alert-in-app-hint')}
                  </span>
                </span>
              </div>
              <div className='px-3 py-2'>
                <NotifyToggle />
              </div>
            </div>
          </Field>

          <Field
            label={t('price-alert-note')}
            htmlFor={`${uid}-note`}
            error={
              tried && errors.includes('note')
                ? t('price-alert-note-too-long', { n: '200' })
                : undefined
            }
          >
            <textarea
              id={`${uid}-note`}
              value={form.note}
              onChange={(e) => set({ note: e.target.value })}
              placeholder={t('price-alert-note-placeholder')}
              rows={2}
              className={cn(
                INPUT,
                'resize-none',
                tried && errors.includes('note')
                  ? 'border-destructive'
                  : 'border-input focus:border-primary/60',
              )}
            />
          </Field>
        </div>

        <div className={cn(MODAL_FOOT, 'flex items-center gap-2')}>
          {request.mode === 'edit' ? (
            <button
              type='button'
              onClick={() => {
                if (removePriceAlert(request.id))
                  toast.success(t('price-alert-deleted'));
                else toast.error(t('price-alert-delete-failed'));
                onClose();
              }}
              className='rounded-lg px-3 py-2 text-destructive text-sm hover:bg-destructive/10'
            >
              {t('price-alert-delete')}
            </button>
          ) : null}
          <div className='flex-1' />
          <button
            type='button'
            onClick={onClose}
            className='rounded-lg px-3 py-2 text-muted-foreground text-sm hover:bg-secondary'
          >
            {t('order-cancel')}
          </button>
          <button
            type='submit'
            disabled={request.mode === 'create' && !supported}
            className='rounded-lg bg-primary px-4 py-2 font-bold text-primary-foreground text-sm hover:brightness-110 disabled:opacity-60'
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
