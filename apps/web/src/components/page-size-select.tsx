import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import { PAGE_SIZE_OPTIONS } from '@/lib/page-size';
import { usePageSize, useUiStore } from '@/stores/ui';

export function PageSizeSelect({ className }: { className?: string }) {
  const pageSize = usePageSize();
  const setPageSize = useUiStore((s) => s.setPageSize);

  return (
    <div className={cn('flex items-center gap-1 text-[11px]', className)}>
      <span className='text-faint'>{t('order-show')}</span>
      <Select
        value={String(pageSize)}
        onValueChange={(v) => setPageSize(Number(v))}
      >
        <SelectTrigger
          aria-label={t('order-rows-per-page')}
          className='pointer-coarse:min-h-7 gap-1 px-2 py-0.5 font-mono text-[11px]'
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {PAGE_SIZE_OPTIONS.map((n) => (
            <SelectItem
              key={n}
              value={String(n)}
              className='font-mono text-[12px]'
            >
              {n}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className='text-faint'>{t('order-per-page')}</span>
    </div>
  );
}

export function PageSizeBar({
  left,
  pageSize = true,
  className,
}: {
  left?: ReactNode;
  pageSize?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 border-input border-b px-3 py-2 text-[11px]',
        className,
      )}
    >
      <div className='flex min-w-0 items-center gap-2'>{left}</div>
      {pageSize && <PageSizeSelect />}
    </div>
  );
}
