import { Switch } from '@hoko/ui';
import { SettingLabel } from '@/components/setting-label';
import { t } from '@/i18n';
import { playFillSound } from '@/lib/fill-sound';
import { playAlertSound, silentModeSettable, unlockSounds } from '@/lib/sounds';
import {
  updateTradePrefs,
  useAlertSound,
  useFillSound,
  useSoundInSilentMode,
} from '@/lib/trade-prefs';

export function FillSoundToggleRow({ id }: { id: string }) {
  const enabled = useFillSound();
  return (
    <div className='flex items-center justify-between gap-4 py-3'>
      <SettingLabel
        htmlFor={id}
        label={t('perp-trade-settings-fill-sound')}
        help={t('perp-trade-settings-fill-sound-hint')}
      />
      <Switch
        id={id}
        checked={enabled}
        onCheckedChange={(on) => {
          updateTradePrefs((doc) => ({ ...doc, fillSound: on }));
          if (on) playFillSound();
        }}
      />
    </div>
  );
}

export function AlertSoundToggleRow({ id }: { id: string }) {
  const enabled = useAlertSound();
  return (
    <div className='flex items-center justify-between gap-4 py-3'>
      <SettingLabel
        htmlFor={id}
        label={t('perp-trade-settings-alert-sound')}
        help={t('perp-trade-settings-alert-sound-hint')}
      />
      <Switch
        id={id}
        checked={enabled}
        onCheckedChange={(on) => {
          updateTradePrefs((doc) => ({ ...doc, alertSound: on }));
          if (on) playAlertSound();
        }}
      />
    </div>
  );
}

export function SilentModeSoundRow({ id }: { id: string }) {
  const enabled = useSoundInSilentMode();
  const fill = useFillSound();
  const alert = useAlertSound();
  if (!silentModeSettable()) return null;
  return (
    <div className='flex items-center justify-between gap-4 py-3'>
      <SettingLabel
        htmlFor={id}
        label={t('perp-trade-settings-silent-mode-sound')}
        help={t('perp-trade-settings-silent-mode-sound-hint')}
      />
      <Switch
        id={id}
        checked={enabled}
        disabled={!fill && !alert}
        onCheckedChange={(on) => {
          updateTradePrefs((doc) => ({ ...doc, soundInSilentMode: on }));
          unlockSounds();
          if (!on) return;
          if (alert) playAlertSound();
          else playFillSound();
        }}
      />
    </div>
  );
}
