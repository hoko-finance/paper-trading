import { Button } from '@hoko/ui';
import { ChevronLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { useCloseOnBack } from '@/hooks/use-close-on-back';
import { t } from '@/i18n';
import { MODAL_FOOT, MODAL_SCROLL, ModalSheet } from './modal-sheet';

export function OptionChartSheet({
  title,
  onClose,
  onTrade,
  children,
}: {
  title: string;
  onClose: () => void;
  onTrade: () => void;
  children: ReactNode;
}) {
  useCloseOnBack(onClose);
  return (
    <ModalSheet
      bare
      onClose={onClose}
      className='absolute inset-0 h-auto max-h-none w-auto rounded-none border-0 pr-[env(safe-area-inset-right,0px)] pl-[env(safe-area-inset-left,0px)] md:max-h-none md:rounded-none'
    >
      <div className='flex shrink-0 items-center gap-1 border-border border-b px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-1.5'>
        <button
          type='button'
          aria-label={t('option-chart-sheet-back')}
          onClick={onClose}
          className='tap-area p-1.5 text-foreground'
        >
          <ChevronLeft size={22} />
        </button>
        <span className='min-w-0 truncate font-mono font-semibold text-sm'>
          {title}
        </span>
      </div>
      <div className={`${MODAL_SCROLL} flex flex-col px-0`}>{children}</div>
      <div className={MODAL_FOOT}>
        <Button className='w-full' onClick={onTrade}>
          {t('option-chart-sheet-trade')}
        </Button>
      </div>
    </ModalSheet>
  );
}
