import type { ProTimeInForce } from '@hoko/schemas';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { t } from '@/i18n';

export const TIF_OPTIONS: {
  id: Exclude<ProTimeInForce, 'gtc'>;
  label: string;
  desc: string;
}[] = [
  {
    id: 'postOnly',
    label: t('order-post-only'),
    desc: t('order-adds-liquidity-only-if-would-fill'),
  },
  {
    id: 'ioc',
    label: t('order-ioc-immediate-cancel'),
    desc: t('order-fills-whatever-can-right-away-rest'),
  },
  {
    id: 'fok',
    label: t('order-fok-fill-kill'),
    desc: t('order-voided-full-unless-whole-order-fills'),
  },
];

export function TifSelect({
  value,
  onChange,
  className,
}: {
  value: Exclude<ProTimeInForce, 'gtc'>;
  onChange: (v: Exclude<ProTimeInForce, 'gtc'>) => void;
  className?: string;
}) {
  const active = TIF_OPTIONS.find((o) => o.id === value);
  return (
    <div className={className}>
      <Select
        value={value}
        onValueChange={(v) => onChange(v as Exclude<ProTimeInForce, 'gtc'>)}
      >
        <SelectTrigger className='h-12 w-full'>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {TIF_OPTIONS.map((o) => (
            <SelectItem key={o.id} value={o.id}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {active && (
        <div className='mt-1.5 text-[11px] text-faint leading-relaxed'>
          {active.desc}
        </div>
      )}
    </div>
  );
}
