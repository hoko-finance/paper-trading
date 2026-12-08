import { TRADE_NOTE_PROSE } from '../trade-note/prose';

export const TRADE_PLAYBOOK_PROSE = [
  TRADE_NOTE_PROSE,
  '[&_h2]:font-semibold [&_h2]:text-[15px] [&_h3]:font-semibold [&_h3]:text-sm',
  '[&>h2:not(:first-child)]:mt-4 [&>h3:not(:first-child)]:mt-3',
  '[&_ul[data-type=taskList]]:list-none [&_ul[data-type=taskList]]:pl-0.5',
  '[&_ul[data-type=taskList]>li]:flex [&_ul[data-type=taskList]>li]:items-start [&_ul[data-type=taskList]>li]:gap-2',
  '[&_ul[data-type=taskList]>li>label]:mt-[0.3em] [&_ul[data-type=taskList]>li>label]:flex [&_ul[data-type=taskList]>li>label]:shrink-0 [&_ul[data-type=taskList]>li>label]:select-none',
  '[&_ul[data-type=taskList]>li>div]:min-w-0 [&_ul[data-type=taskList]>li>div]:flex-1',
  '[&_input[type=checkbox]]:size-3.5 [&_input[type=checkbox]]:cursor-pointer [&_input[type=checkbox]]:accent-primary',
  '[&_li[data-checked=true]>div]:text-muted-foreground [&_li[data-checked=true]>div]:line-through',
].join(' ');
