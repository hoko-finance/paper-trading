import type { CandlePriceType } from '@hoko/schemas';
import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { ActionHint } from '@/components/hint';
import { type MessageKey, t } from '@/i18n';

const LABEL = {
  last: 'perp-chart-price-last',
  mark: 'perp-chart-price-mark',
  index: 'perp-chart-price-index',
} as const satisfies Record<CandlePriceType, MessageKey>;

export function CandlePriceSelect({
  value,
  options,
  onChange,
  hint,
  className,
}: {
  value: CandlePriceType;
  options: readonly CandlePriceType[];
  onChange: (v: CandlePriceType) => void;
  hint?: string;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as CandlePriceType)}>
      <ActionHint text={hint ?? t('perp-chart-price-type-hint')}>
        <SelectTrigger
          aria-label={t('perp-chart-price-type')}
          className={cn(
            'h-auto pointer-coarse:min-h-6 shrink-0 gap-0.5 rounded border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground data-[state=open]:text-foreground [&_svg]:size-3',
            className,
          )}
        >
          <SelectValue />
        </SelectTrigger>
      </ActionHint>
      <SelectContent align='end'>
        {options.map((v) => (
          <SelectItem key={v} value={v} className='text-xs'>
            {t(LABEL[v])}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
