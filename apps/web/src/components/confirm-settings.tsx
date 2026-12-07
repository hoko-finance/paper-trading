import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Switch,
} from '@hoko/ui';
import { useId, useState } from 'react';
import { SettingLabel } from '@/components/setting-label';
import { SettingsGroup } from '@/components/settings-group';
import { type MessageKey, t } from '@/i18n';
import {
  CONFIRM_DEFAULTS,
  type ConfirmAction,
  isLockedConfirmAction,
  needsConfirm,
  type ToggleableConfirmAction,
  toggleConfirm,
  turnOffAcked,
  updateConfirmPrefs,
  useConfirmPrefs,
  withConfirm,
} from '@/lib/confirm-prefs';

interface ConfirmItem {
  action: ConfirmAction;
  label: MessageKey;
  desc: MessageKey;
  locked?: MessageKey;
  pending?: true;
}

export const CONFIRM_GROUPS: readonly {
  title: MessageKey;
  items: readonly ConfirmItem[];
}[] = [
  {
    title: 'confirm-group-orders',
    items: [
      {
        action: 'perp-order-panel',
        label: 'confirm-perp-order-panel',
        desc: 'confirm-perp-order-panel-desc',
      },
      {
        action: 'quick-order',
        label: 'confirm-quick-order',
        desc: 'confirm-quick-order-desc',
      },
    ],
  },
  {
    title: 'confirm-group-amend-cancel',
    items: [
      {
        action: 'drag-amend',
        label: 'confirm-drag-amend',
        desc: 'confirm-drag-amend-desc',
      },
      {
        action: 'drag-tpsl',
        label: 'confirm-drag-tpsl',
        desc: 'confirm-drag-tpsl-desc',
      },
      {
        action: 'protection-preview',
        label: 'confirm-protection-preview',
        desc: 'confirm-protection-preview-desc',
      },
      {
        action: 'cancel-order',
        label: 'confirm-cancel-order',
        desc: 'confirm-cancel-order-desc',
      },
      {
        action: 'cancel-all',
        label: 'confirm-cancel-all',
        desc: 'confirm-cancel-all-desc',
        locked: 'confirm-cancel-all-locked',
      },
      {
        action: 'cancel-take-profit',
        label: 'confirm-cancel-take-profit',
        desc: 'confirm-cancel-take-profit-desc',
      },
      {
        action: 'cancel-stop-loss',
        label: 'confirm-cancel-stop-loss',
        desc: 'confirm-cancel-stop-loss-desc',
        locked: 'confirm-cancel-stop-loss-locked',
      },
    ],
  },
  {
    title: 'confirm-group-close',
    items: [
      {
        action: 'close-all',
        label: 'confirm-close-all',
        desc: 'confirm-close-all-desc',
      },
      {
        action: 'reverse',
        label: 'confirm-reverse',
        desc: 'confirm-reverse-desc',
        locked: 'confirm-reverse-locked',
      },
    ],
  },
];

export function ConfirmSettingsHeader() {
  const doc = useConfirmPrefs();
  const offByUser = CONFIRM_GROUPS.flatMap((g) => g.items).filter(
    (i) =>
      !i.pending &&
      !needsConfirm(doc, i.action) &&
      (isLockedConfirmAction(i.action) || CONFIRM_DEFAULTS[i.action]),
  ).length;
  return (
    <div>
      <div className='text-sm'>{t('confirm-section-title')}</div>
      <div className='text-muted-foreground text-xs'>
        {t('confirm-section-desc')}
      </div>
      {offByUser > 0 ? (
        <div className='text-warning text-xs'>
          {t('confirm-entry-off-count', { count: offByUser })}
        </div>
      ) : null}
    </div>
  );
}

export function ConfirmSettingsList() {
  const doc = useConfirmPrefs();
  const id = useId();
  const [asking, setAsking] = useState<{
    action: ToggleableConfirmAction;
    label: MessageKey;
  } | null>(null);

  const toggle = (item: ConfirmItem, next: boolean) => {
    const r = toggleConfirm(doc, item.action, next);
    if (r === 'ask' && !isLockedConfirmAction(item.action)) {
      setAsking({ action: item.action, label: item.label });
    } else if (r && r !== 'ask') {
      updateConfirmPrefs(() => r);
    }
  };

  return (
    <div className='flex flex-col'>
      {CONFIRM_GROUPS.map((g) => {
        const items = g.items.filter((i) => !i.pending);
        if (items.length === 0) return null;
        return (
          <SettingsGroup
            key={g.title}
            title={t(g.title)}
            className='first:pt-3'
          >
            {items.map((item) => {
              const locked = isLockedConfirmAction(item.action);
              const sid = `${id}-${item.action}`;
              return (
                <div
                  key={item.action}
                  className='flex items-center justify-between gap-4 py-3'
                >
                  <div className='min-w-0'>
                    <SettingLabel
                      htmlFor={sid}
                      label={t(item.label)}
                      help={t(item.desc)}
                    />
                    {item.locked ? (
                      <div className='text-faint text-xs'>{t(item.locked)}</div>
                    ) : null}
                  </div>
                  <Switch
                    id={sid}
                    aria-label={t(item.label)}
                    checked={needsConfirm(doc, item.action)}
                    disabled={locked}
                    onCheckedChange={(on) => toggle(item, on)}
                  />
                </div>
              );
            })}
          </SettingsGroup>
        );
      })}

      <AlertDialog
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {asking
                ? t('confirm-risk-title', { label: t(asking.label) })
                : null}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('confirm-risk-body')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('confirm-risk-keep')}</AlertDialogCancel>
            <AlertDialogAction
              className='bg-destructive text-destructive-foreground hover:bg-destructive/90'
              onClick={() => {
                if (!asking) return;
                const { action } = asking;
                updateConfirmPrefs((d) => turnOffAcked(d, action));
              }}
            >
              {t('confirm-risk-turn-off')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function ChartPickLineToggleRow({ id }: { id: string }) {
  const doc = useConfirmPrefs();
  return (
    <div className='flex items-center justify-between gap-4 py-3'>
      <SettingLabel
        htmlFor={id}
        label={t('confirm-chart-pick-line')}
        help={t('confirm-chart-pick-line-desc')}
      />
      <Switch
        id={id}
        checked={needsConfirm(doc, 'chart-pick-line')}
        onCheckedChange={(on) =>
          updateConfirmPrefs((d) => withConfirm(d, 'chart-pick-line', on))
        }
      />
    </div>
  );
}
