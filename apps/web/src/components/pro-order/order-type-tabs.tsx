import { t } from '@/i18n';
export type ProOrderTab = 'limit' | 'market' | 'advanced' | 'plan';

export const PRO_ORDER_TABS: {
  id: ProOrderTab;
  label: string;
  sub?: string;
}[] = [
  { id: 'limit', label: t('order-limit') },
  { id: 'market', label: t('order-market'), sub: t('order-market-limit') },
  { id: 'advanced', label: t('order-advanced-limit') },
  { id: 'plan', label: t('order-trigger-order') },
];

export function OrderTypeTabs({
  value,
  onChange,
}: {
  value: ProOrderTab;
  onChange: (tab: ProOrderTab) => void;
}) {
  return (
    <div
      role='tablist'
      aria-label={t('order-order-type')}
      className='scrollbar-none flex items-center gap-1 overflow-x-auto shadow-[inset_0_-1px_0_var(--color-border)]'
    >
      {PRO_ORDER_TABS.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            type='button'
            role='tab'
            aria-selected={active}
            onClick={(e) => {
              onChange(tab.id);
              e.currentTarget.scrollIntoView({
                block: 'nearest',
                inline: 'nearest',
              });
            }}
            className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors ${
              active
                ? 'border-primary font-semibold text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {tab.label}
            {tab.sub && (
              <span className='ml-1 text-[10px] text-faint'>{tab.sub}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
