import { cn } from '@hoko/ui';
import type { ReactNode } from 'react';

export const SETTINGS_CARD =
  'flex flex-col divide-y divide-border rounded-lg border border-border bg-secondary/40 px-3';

export function SettingsGroup({
  title,
  desc,
  className,
  children,
}: {
  title: string;
  desc?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn('pt-4 first:pt-1', className)}>
      <h3 className='pb-1.5 font-semibold text-muted-foreground text-xs'>
        {title}
      </h3>
      {desc ? (
        <p className='-mt-0.5 pb-2 text-muted-foreground text-xs'>{desc}</p>
      ) : null}
      <div className={SETTINGS_CARD}>{children}</div>
    </section>
  );
}
