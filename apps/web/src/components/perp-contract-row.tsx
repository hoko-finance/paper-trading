import { displaySymbol, type PerpContract } from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { Star } from 'lucide-react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { coinName } from '@/lib/coin-names';
import { fmtCompactUsd, fmtPct } from '@/lib/perp-format';
import { fmtPrice } from '@/lib/price-format';

export function StarButton({
  symbol,
  starred,
  onToggle,
}: {
  symbol: string;
  starred: boolean;
  onToggle: () => void;
}) {
  const name = displaySymbol(symbol);
  return (
    <button
      type='button'
      aria-pressed={starred}
      aria-label={
        starred
          ? t('perp-remove-v0-from-watchlist', { v0: name })
          : t('perp-add-v0-watchlist', { v0: name })
      }
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        onToggle();
      }}
      className={cn(
        '-my-1.5 flex shrink-0 items-center self-stretch px-1.5 transition-colors',
        starred ? 'text-warning' : 'text-faint hover:text-muted-foreground',
      )}
    >
      <Star size={14} className={starred ? 'fill-current' : undefined} />
    </button>
  );
}

export function ContractRowBody({
  row,
  starred,
  onToggle,
  menu,
  starSlot,
  showMenu = false,
}: {
  row: PerpContract;
  starred: boolean;
  onToggle: () => void;
  menu?: ReactNode;
  starSlot?: ReactNode;
  showMenu?: boolean;
}) {
  const up = Number(row.change24hPct) >= 0;
  return (
    <>
      <span className='flex min-w-0 flex-col leading-tight'>
        <span className='truncate'>
          {tNodes('perp-v0-perp', { v0: displaySymbol(row.symbol) })}
        </span>
        <span className='truncate font-normal text-[10px] text-faint'>
          {[coinName(row.base), fmtCompactUsd(row.turnover24h)]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      <span className='ml-auto flex shrink-0 flex-col items-end text-[11px] leading-tight'>
        <span className='text-muted-foreground'>
          {fmtPrice(row.last, row.tickSize)}
        </span>
        <span className={up ? 'text-up' : 'text-down'}>
          {fmtPct(row.change24hPct)}
        </span>
      </span>
      {menu ? (
        <span
          className={cn(
            '-my-1.5 flex self-stretch',
            !showMenu &&
              'opacity-0 focus-within:opacity-100 group-hover/row:opacity-100 has-data-[state=open]:opacity-100',
          )}
        >
          {menu}
        </span>
      ) : null}
      {starSlot ?? (
        <StarButton symbol={row.symbol} starred={starred} onToggle={onToggle} />
      )}
    </>
  );
}
