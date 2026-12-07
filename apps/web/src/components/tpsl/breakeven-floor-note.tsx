import { cn } from '@hoko/ui';
import { InfoTip } from '@/components/stat-row';
import { t } from '@/i18n';
import { breakevenFloorExplain } from '@/lib/breakeven-floor-hint';

export function BreakevenFloorNote({
  floor,
  user,
  className,
}: {
  floor: string;
  user?: string | undefined;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex items-center gap-1 text-[10.5px] text-faint leading-relaxed',
        className,
      )}
    >
      <span>
        {user
          ? t('tpsl-breakeven-floor-v0-in-effect', { v0: floor })
          : t('tpsl-break-even-floor-v0', { v0: floor })}
      </span>
      <InfoTip
        text={
          user
            ? breakevenFloorExplain(floor, user)
            : t('tpsl-breakeven-floor-explain-standby-v0', { v0: floor })
        }
      />
    </div>
  );
}
