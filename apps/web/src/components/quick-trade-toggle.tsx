import { Switch } from '@hoko/ui';
import { SettingLabel } from '@/components/setting-label';
import { t } from '@/i18n';
import { useQuickTradePrefsStore } from '@/lib/vela/quick-trade-prefs';

export function QuickTradeToggleRow({ id }: { id: string }) {
  const enabled = useQuickTradePrefsStore((s) => s.prefs.enabled);
  const setEnabled = useQuickTradePrefsStore((s) => s.setEnabled);
  return (
    <div className='flex items-center justify-between gap-4 py-3'>
      <SettingLabel
        htmlFor={id}
        label={t('perp-quick-trade')}
        help={t('perp-quick-trade-hint')}
      />
      <Switch id={id} checked={enabled} onCheckedChange={setEnabled} />
    </div>
  );
}
