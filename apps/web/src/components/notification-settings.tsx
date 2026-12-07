import { Button, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import {
  BellRing,
  Copy,
  Loader2,
  Send,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { HOST } from '@/host-edition';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { displayTzLabel } from '@/lib/display-time';
import {
  useDeleteTelegramBinding,
  useSendTestNotification,
  useSetTelegramBindingEnabled,
  useTelegramLinkCode,
  useTelegramStatus,
} from '@/lib/notification-feed';
import {
  isPushableCategory,
  type NotificationCategory,
} from '@/lib/notification-payload';
import type { NotifyFailure, PushFailure } from '@/lib/notifications';
import {
  currentPushSubscription,
  isQuietHourNow,
  NOTIFICATION_SETTINGS,
  type NotificationChannelSetting,
  notificationSupport,
  notify,
  QUIET_HOURS,
  subscribeToPush,
  unsubscribeFromPush,
  useNotificationPermission,
  useNotificationPrefs,
  useSyncNotificationPreferences,
} from '@/lib/notifications';
import { useInstallPrompt } from '@/lib/pwa';

function Switch({
  on,
  onToggle,
  label,
}: {
  on: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <button
      type='button'
      role='switch'
      aria-checked={on}
      aria-label={label}
      onClick={onToggle}
      className='flex h-11 shrink-0 cursor-pointer items-center hover:brightness-108 md:h-auto'
    >
      <span
        className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
          on ? 'bg-primary' : 'bg-secondary'
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 rounded-full bg-primary-foreground shadow transition-transform ${
            on ? 'translate-x-4.5' : 'translate-x-0.75'
          }`}
        />
      </span>
    </button>
  );
}

const NOTIFY_FAIL_TEXT: Record<NotifyFailure, string> = {
  unsupported: t('misc-browser-does-not-support-system-notifications'),
  denied: t('misc-notification-permission-not-granted'),
  'category-off': t('misc-category-switched-off'),
  'quiet-hours': t('misc-quiet-hours-active'),
  timeout: t('misc-timed-out-waiting-browser-show-notification'),
  failed: t('misc-failed-send-notification-please-try-again'),
};

const PUSH_ERROR_TEXT: Record<PushFailure, string> = {
  unsupported: t('misc-browser-does-not-support-web-push'),
  'not-configured': t('misc-build-has-no-push-public-key'),
  denied: t('misc-notification-permission-not-granted'),
  'sw-stalled': t('misc-service-worker-not-active-yet-reload'),
  timeout: t('misc-timed-out-reaching-push-service-check'),
  failed: t('misc-subscription-failed-please-try-again'),
};

function withDetail(text: string, detail?: string): string {
  return detail ? `${text} · ${detail}` : text;
}

function hh(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

const ACTION_BTN =
  'h-6 px-2 text-[10px] pointer-coarse:min-h-8 md:h-7 md:px-2.5 md:text-[11px]';

function SetupRow({
  tone = 'muted',
  children,
}: {
  tone?: 'muted' | 'warning' | 'down' | 'up';
  children: React.ReactNode;
}) {
  const color = {
    muted: 'text-muted-foreground',
    warning: 'text-warning',
    down: 'text-destructive',
    up: 'text-success',
  }[tone];
  return <div className={`text-[11px] ${color}`}>{children}</div>;
}

function PushSetupCard() {
  const support = notificationSupport();
  const { permission, request } = useNotificationPermission();
  const { canInstall, promptInstall } = useInstallPrompt();
  const quietHours = useNotificationPrefs((s) => s.quietHours);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void currentPushSubscription().then((sub) => {
      if (alive) setSubscribed(sub !== null);
    });
    return () => {
      alive = false;
    };
  }, []);

  const shell = (children: React.ReactNode) => (
    <div className='flex flex-col gap-2 rounded-md border border-input bg-background p-3'>
      {children}
    </div>
  );

  if (support.needsInstall) {
    return shell(
      <>
        <div className='flex items-center gap-2 font-semibold text-[13px]'>
          {tNodes('misc-v0-add-hoko-terminal-home-screen', {
            v0: <Smartphone size={14} className='text-warning' />,
          })}
        </div>
        <SetupRow tone='warning'>
          {t('misc-ios-only-lets-installed-apps-ask')}
        </SetupRow>
      </>,
    );
  }

  if (!support.notifications) {
    return shell(
      <>
        <div className='font-semibold text-[13px]'>
          {t('misc-browser-does-not-support-system-notifications')}
        </div>
        <SetupRow>
          {t('misc-needs-service-worker-notification-apis-which')}
        </SetupRow>
      </>,
    );
  }

  if (permission === 'denied') {
    return shell(
      <>
        <div className='font-semibold text-[13px]'>
          {t('misc-notification-permission-denied')}
        </div>
        <SetupRow tone='down'>
          {t('misc-browser-remembered-earlier-denial-so-clicking')}
        </SetupRow>
      </>,
    );
  }

  const enableNotifications = async () => {
    setBusy(true);
    const next = await request();
    setBusy(false);
    if (next === 'granted') {
      toast.success(t('misc-notifications'));
      return;
    }
    toast.info(
      next === 'denied'
        ? t('misc-denied-notification-permission')
        : t('misc-notification-permission-not-granted'),
    );
  };

  if (permission !== 'granted') {
    return shell(
      <>
        <div className='flex items-center gap-2 font-semibold text-[13px]'>
          {tNodes('misc-v0-turn-system-notifications', {
            v0: <BellRing size={14} className='text-primary' />,
          })}
        </div>
        <SetupRow>{t('misc-once-fill-reports-tp-sl-triggers')}</SetupRow>
        <div className='flex flex-wrap justify-end gap-2'>
          <Button
            size='sm'
            className={ACTION_BTN}
            disabled={busy}
            onClick={() => void enableNotifications()}
          >
            {tNodes('misc-v0-turn-notifications', {
              v0: busy ? <Loader2 size={12} className='animate-spin' /> : null,
            })}
          </Button>
          {canInstall ? (
            <Button
              size='sm'
              variant='outline'
              className={ACTION_BTN}
              onClick={() => void promptInstall()}
            >
              {t('misc-add-home-screen')}
            </Button>
          ) : null}
        </div>
      </>,
    );
  }

  const togglePush = async () => {
    setBusy(true);
    if (subscribed) {
      const ok = await unsubscribeFromPush();
      setBusy(false);
      setSubscribed(!ok);
      toast[ok ? 'success' : 'error'](
        ok
          ? t('misc-background-push-off')
          : t('misc-failed-turn-off-please-try-again'),
      );
      return;
    }
    const res = await subscribeToPush();
    setBusy(false);
    if (!res.ok) {
      toast.error(withDetail(PUSH_ERROR_TEXT[res.reason], res.detail));
      return;
    }
    setSubscribed(true);
    if (res.sync === 'synced') toast.success(t('misc-background-push'));
    else if (res.sync === 'server-missing') {
      toast.info(t('misc-device-subscribed-takes-effect-once-server'));
    } else toast.warning(t('misc-subscription-created-but-could-not-reported'));
  };

  const sendTest = async () => {
    const result = await notify(
      {
        title: t('misc-hoko-terminal-test-notification'),
        body: t('misc-sent-from-device-confirm-notification-path'),
        url: '/notifications',
        tag: 'hoko-test',
      },
      { ignorePreferences: true },
    );
    if (result.shown) {
      toast.success(t('misc-test-notification-sent'));
      return;
    }
    toast.error(
      t('misc-test-notification-did-not-appear-v0', {
        v0: withDetail(NOTIFY_FAIL_TEXT[result.reason], result.detail),
      }),
    );
  };

  return shell(
    <>
      <div className='flex items-center gap-2 font-semibold text-[13px]'>
        {tNodes('misc-v0-notifications-v1', {
          v0: <BellRing size={14} className='text-success' />,
          v1: support.standalone ? (
            <span className='font-mono font-normal text-[11px] text-faint'>
              {t('misc-installed-home-screen')}
            </span>
          ) : null,
        })}
      </div>

      {support.pushConfigured && support.push ? (
        <SetupRow tone={subscribed ? 'up' : 'muted'}>
          {subscribed
            ? t('misc-subscribed-background-push-notifications-arrive-even')
            : t('misc-not-subscribed-background-push-now-notifications')}
        </SetupRow>
      ) : (
        <SetupRow tone='warning'>
          {support.push
            ? t('misc-build-has-no-push-public-key-so')
            : t('misc-browser-does-not-support-web-push-so')}
        </SetupRow>
      )}

      {quietHours && isQuietHourNow() ? (
        <SetupRow tone='warning'>
          {tNodes('misc-quiet-hours-active-v0-v1-everything', {
            v0: hh(QUIET_HOURS.startHour),
            v1: hh(QUIET_HOURS.endHour),
          })}
        </SetupRow>
      ) : null}

      <div className='flex flex-wrap justify-end gap-2'>
        {support.pushConfigured && support.push ? (
          <Button
            size='sm'
            variant={subscribed ? 'outline' : 'default'}
            className={ACTION_BTN}
            disabled={busy}
            onClick={() => void togglePush()}
          >
            {busy ? <Loader2 size={12} className='animate-spin' /> : null}
            {subscribed
              ? t('misc-turn-off-background-push')
              : t('misc-turn-background-push')}
          </Button>
        ) : null}
        <Button
          size='sm'
          variant='outline'
          className={ACTION_BTN}
          onClick={() => void sendTest()}
        >
          {t('misc-send-test-notification')}
        </Button>
        {canInstall ? (
          <Button
            size='sm'
            variant='outline'
            className={ACTION_BTN}
            onClick={() => void promptInstall()}
          >
            {t('misc-add-home-screen')}
          </Button>
        ) : null}
      </div>
    </>,
  );
}

const bindingMark = (b: { id: string; createdAt: string }): string =>
  `${b.id}@${b.createdAt}`;

function TelegramCard() {
  const [pending, setPending] = useState<{
    code: string;
    deepLink: string | null;
    expiresAt: string;
    seen: ReadonlySet<string>;
  } | null>(null);
  const status = useTelegramStatus(pending ? { pollMs: 3000 } : {});
  const linkCode = useTelegramLinkCode();
  const setEnabled = useSetTelegramBindingEnabled();
  const removeBinding = useDeleteTelegramBinding();
  const sendServerTest = useSendTestNotification();

  const data = status.data;
  const bindings = data?.bindings;

  useEffect(() => {
    if (!pending || !bindings) return;
    if (!bindings.some((b) => !pending.seen.has(bindingMark(b)))) return;
    setPending(null);
    toast.success(t('misc-telegram-linked'));
  }, [pending, bindings]);

  useEffect(() => {
    if (!pending) return;
    const left = new Date(pending.expiresAt).getTime() - Date.now();
    if (left <= 0) {
      setPending(null);
      return;
    }
    const timer = setTimeout(() => setPending(null), left);
    return () => clearTimeout(timer);
  }, [pending]);

  const startLink = async () => {
    const seen = new Set((bindings ?? []).map(bindingMark));
    try {
      const issued = await linkCode.mutateAsync();
      setPending({
        code: issued.code,
        deepLink: issued.deepLink,
        expiresAt: issued.expiresAt,
        seen,
      });
      if (issued.deepLink) window.open(issued.deepLink, '_blank', 'noopener');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('misc-failed-get-link'));
    }
  };

  const copyCommand = async (code: string) => {
    try {
      await navigator.clipboard.writeText(`/start ${code}`);
      toast.success(t('misc-copied-paste-into-bot-chat-send'));
    } catch {
      toast.error(t('misc-copy-failed-please-note-command-down'));
    }
  };

  return (
    <div className='mt-2 flex flex-col gap-2 rounded-md border border-input bg-background p-3'>
      <div className='flex items-center gap-2 font-semibold text-[13px]'>
        {tNodes('misc-v0-telegram-notifications', {
          v0: <Send size={14} className='text-primary' />,
        })}
      </div>

      {status.isPending ? (
        <SetupRow>{t('shell-loading')}</SetupRow>
      ) : !data?.configured ? (
        <SetupRow tone='warning'>
          {t('misc-server-has-no-telegram-bot-configured')}
        </SetupRow>
      ) : (
        <>
          <SetupRow>{t('misc-once-linked-fill-reports-tp-sl')}</SetupRow>

          {data.bindings.length > 0 ? (
            <div className='flex flex-col gap-1.5'>
              {data.bindings.map((b) => (
                <div
                  key={b.id}
                  className='flex items-center justify-between gap-2 rounded-md border border-input px-2.5 py-2 text-[12px]'
                >
                  <span className='flex min-w-0 flex-col'>
                    <span className='truncate'>
                      {b.displayName ?? t('misc-unnamed-chat')}
                      {b.chatType !== 'private' ? (
                        <span className='ml-1 font-mono text-[10px] text-faint'>
                          {t('misc-group-chat')}
                        </span>
                      ) : null}
                    </span>
                    {b.lastErrorAt && !b.enabled ? (
                      <span className='text-[10px] text-destructive'>
                        {t('misc-last-delivery-failed-bot-may-blocked')}
                      </span>
                    ) : null}
                  </span>
                  <span className='flex flex-none items-center gap-2'>
                    <Switch
                      on={b.enabled}
                      label={t('misc-telegram-delivery-v0', {
                        v0: b.displayName ?? '',
                      })}
                      onToggle={() =>
                        setEnabled.mutate({ id: b.id, enabled: !b.enabled })
                      }
                    />
                    <button
                      type='button'
                      aria-label={t('misc-unlink')}
                      className='cursor-pointer text-faint hover:text-destructive'
                      onClick={() => removeBinding.mutate(b.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          {pending ? (
            <div className='flex flex-col gap-1.5 rounded-md border border-accent-border bg-accent px-2.5 py-2 text-[11px]'>
              <span className='text-accent-foreground'>
                {pending.deepLink
                  ? t('misc-telegram-has-opened-if-did-not')
                  : t('misc-send-bot-finish-linking')}
              </span>
              <span className='flex items-center gap-2'>
                <code className='truncate font-mono text-[11px]'>
                  /start {pending.code}
                </code>
                <button
                  type='button'
                  aria-label={t('misc-copy-command')}
                  className='cursor-pointer text-faint hover:text-primary'
                  onClick={() => void copyCommand(pending.code)}
                >
                  <Copy size={12} />
                </button>
              </span>
              <span className='text-faint'>
                {t('misc-valid-10-minutes-single-use-collapses')}
              </span>
            </div>
          ) : null}

          <div className='flex flex-wrap justify-end gap-2'>
            <Button
              size='sm'
              variant={data.bindings.length > 0 ? 'outline' : 'default'}
              className={ACTION_BTN}
              disabled={linkCode.isPending}
              onClick={() => void startLink()}
            >
              {linkCode.isPending ? (
                <Loader2 size={12} className='animate-spin' />
              ) : null}
              {data.bindings.length > 0
                ? t('misc-link-another-chat')
                : t('misc-link-telegram')}
            </Button>
            {data.bindings.length > 0 ? (
              <Button
                size='sm'
                variant='outline'
                className={ACTION_BTN}
                disabled={sendServerTest.isPending}
                onClick={() =>
                  sendServerTest.mutate(undefined, {
                    onSuccess: () =>
                      toast.success(
                        t('misc-server-sent-test-notification-push-telegram'),
                      ),
                    onError: (e) =>
                      toast.error(
                        e instanceof Error ? e.message : t('misc-send-failed'),
                      ),
                  })
                }
              >
                {t('misc-send-server-side-test')}
              </Button>
            ) : null}
            <Button
              size='sm'
              variant='ghost'
              className={ACTION_BTN}
              onClick={() => void status.refetch()}
            >
              {t('misc-refresh')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

const CHANNEL_TERMS = {
  inApp: {
    label: t('misc-app'),
    desc: t('misc-recorded-notification-center-every-category-recorded'),
  },
  push: {
    label: t('misc-push'),
    desc: t('misc-system-push-which-arrives-app-closed'),
  },
} as const;

function ChannelTerm({ term }: { term: keyof typeof CHANNEL_TERMS }) {
  const { label, desc } = CHANNEL_TERMS[term];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type='button'
          aria-label={t('misc-label-desc', { label, desc })}
          className='tap-area cursor-help underline decoration-dotted underline-offset-3'
        >
          {label}
        </button>
      </TooltipTrigger>
      <TooltipContent side='top' className='max-w-64 leading-relaxed'>
        {desc}
      </TooltipContent>
    </Tooltip>
  );
}

function ChannelLabel({
  category,
  pushChannels,
}: {
  category: NotificationCategory;
  pushChannels: boolean;
}) {
  return pushChannels && isPushableCategory(category) ? (
    <>
      <ChannelTerm term='push' /> + <ChannelTerm term='inApp' />
    </>
  ) : (
    tNodes('misc-only-v0', { v0: <ChannelTerm term='inApp' /> })
  );
}

export function NotificationSettingsPanel() {
  useSyncNotificationPreferences();

  return (
    <>
      {HOST.pushChannels && (
        <>
          <PushSetupCard />
          <TelegramCard />
        </>
      )}
      <NotificationCategoryList
        pushChannels={HOST.pushChannels}
        rows={HOST.notificationRows(NOTIFICATION_SETTINGS)}
      />
    </>
  );
}

export function NotificationCategoryList({
  pushChannels,
  rows,
}: {
  pushChannels: boolean;
  rows: readonly NotificationChannelSetting[];
}) {
  const categories = useNotificationPrefs((s) => s.categories);
  const setCategory = useNotificationPrefs((s) => s.setCategory);
  const quietHours = useNotificationPrefs((s) => s.quietHours);
  const setQuietHours = useNotificationPrefs((s) => s.setQuietHours);
  return (
    <div className='mt-2 flex flex-col gap-2 text-[12px]'>
      {rows.map((s) => {
        const on = categories[s.id] ?? false;
        return (
          <div
            key={s.id}
            className='flex items-center justify-between gap-3 rounded-md border border-input bg-background px-3 py-2.5 hover:bg-secondary/50'
          >
            <span className='min-w-0'>{s.label}</span>
            <span className='flex shrink-0 items-center gap-2'>
              <span
                data-channel-tag=''
                className={`whitespace-nowrap font-mono ${on ? 'text-primary' : 'text-faint'}`}
              >
                <ChannelLabel category={s.id} pushChannels={pushChannels} />
              </span>
              <Switch
                on={on}
                label={s.label}
                onToggle={() => setCategory(s.id, !on)}
              />
            </span>
          </div>
        );
      })}

      <div className='flex items-center justify-between gap-3 rounded-md border border-input bg-background px-3 py-2.5 hover:bg-secondary/50'>
        <span className='min-w-0'>
          <span className='block'>
            {tNodes('misc-quiet-hours-v0-v1', {
              v0: hh(QUIET_HOURS.startHour),
              v1: hh(QUIET_HOURS.endHour),
              tz: displayTzLabel(),
            })}
          </span>
          <span
            data-quiet-exception=''
            className={`mt-0.5 block font-mono text-[11px] ${quietHours ? 'text-primary' : 'text-faint'}`}
          >
            {t('misc-liquidation-broken-stop-alerts-excepted')}
          </span>
        </span>
        <span className='flex shrink-0 items-center gap-2'>
          <Switch
            on={quietHours}
            label={t('misc-quiet-hours')}
            onToggle={() => setQuietHours(!quietHours)}
          />
        </span>
      </div>
    </div>
  );
}
