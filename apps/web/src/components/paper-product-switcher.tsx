import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@hoko/ui';
import { Check, ChevronDown } from 'lucide-react';
import { Link } from 'react-router-dom';
import { t } from '@/i18n';
import { LIVE_ORIGIN, perpsUrl } from '@/lib/paper-mode';
import { usePerpExchange } from '@/lib/perp-orders';
import { usePerpSymbolBridge } from '@/lib/perp-symbol-bridge';
import { BRAND, type ProductBrand } from '@/lib/product-brand';

export function PaperProductSwitcher({
  brand = BRAND,
}: {
  brand?: ProductBrand;
}) {
  const exchange = usePerpExchange();
  const symbol = usePerpSymbolBridge((b) => b.symbol) ?? undefined;
  const items = productSwitcherItems(brand, { exchange, symbol });
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type='button'
          aria-label={t('paper-switcher-label')}
          className='flex items-center gap-2 py-2.5'
        >
          <img src={brand.logo} alt='' className='size-5.5 rounded-[5px]' />
          <span className='font-bold tracking-[0.04em]'>{brand.name}</span>
          <ChevronDown size={14} className='shrink-0 text-muted-foreground' />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='start' className='min-w-60'>
        {items.map((item) => {
          const body = (
            <>
              <img
                src={item.logo}
                alt=''
                className='mt-0.5 size-5 rounded-sm'
              />
              <span className='flex min-w-0 flex-1 flex-col'>
                <span className='font-semibold'>{item.name}</span>
                <span className='text-[11px] text-muted-foreground'>
                  {item.desc}
                </span>
              </span>
              {item.current ? (
                <Check size={14} className='mt-0.5 shrink-0 text-primary' />
              ) : null}
            </>
          );
          const cls = 'flex items-start gap-2.5';
          return (
            <DropdownMenuItem key={item.key} asChild>
              {item.current ? (
                <Link to={item.href} aria-current='true' className={cls}>
                  {body}
                </Link>
              ) : (
                <a href={item.href} className={cls}>
                  {body}
                </a>
              )}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function productSwitcherItems(
  brand: ProductBrand,
  target: { exchange?: string; symbol?: string },
): Array<{
  key: 'terminal' | 'paper';
  name: string;
  desc: string;
  logo: string;
  href: string;
  current: boolean;
}> {
  return [
    {
      key: 'terminal',
      name: 'Hoko Terminal',
      desc: t('paper-switcher-terminal-desc'),
      logo: '/logo.svg',
      href: perpsUrl(LIVE_ORIGIN, target),
      current: false,
    },
    {
      key: 'paper',
      name: brand.name,
      desc: t('paper-switcher-paper-desc'),
      logo: brand.logo,
      href: '/',
      current: true,
    },
  ];
}
