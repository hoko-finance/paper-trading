import type { ReactNode } from 'react';
import { MODAL_BODY, ModalSheet } from '@/components/modal-sheet';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import {
  LIMIT_EXEC_TTL_NOTE,
  premiumDecayWarning,
  previewTpslLegs,
  rulesUseLimitExec,
  rulesUsePremiumSource,
  sizingBasisNotice,
  slUncoveredNotice,
  type TpslPerpPreviewCtx,
  type TpslPreviewCtx,
  type TpslPreviewRow,
  type TpslTemplateOption,
  templateBreakeven,
} from '@/lib/tpsl-templates';

export function TpslTemplateDetail(props: {
  option: TpslTemplateOption;
  ctx: TpslPreviewCtx | TpslPerpPreviewCtx;
  expiryTs?: number;
  className?: string;
}) {
  const tpl = props.option.template;
  if (!tpl) {
    return (
      <div className={`text-[11px] text-faint ${props.className ?? ''}`}>
        {props.option.desc}
      </div>
    );
  }

  const rows = previewTpslLegs(tpl, props.ctx);
  const totals = legTotals(rows, props.ctx);
  const decayWarn =
    tpl.scope === 'option' && rulesUsePremiumSource(tpl)
      ? premiumDecayWarning(props.expiryTs)
      : undefined;
  const limitNote =
    tpl.scope === 'option' && rulesUseLimitExec(tpl)
      ? LIMIT_EXEC_TTL_NOTE
      : undefined;
  const slUncovered = slUncoveredNotice(tpl);
  const roiNote = sizingBasisNotice(tpl);
  return (
    <div className={`text-[11px] ${props.className ?? ''}`}>
      <div className='flex flex-col gap-1'>
        {rows.map((r, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: display-only per-leg/per-level rows; position is identity
            key={`${r.kind}-${i}`}
            className='flex flex-wrap items-baseline gap-x-1.5'
          >
            <span className={r.kind === 'tp' ? 'text-up' : 'text-down'}>
              {r.label}
            </span>
            <span className='text-faint'>{r.params}</span>
            {r.backstop ? (
              <span className='ml-auto shrink-0 text-muted-foreground'>
                {r.trigger}
              </span>
            ) : r.pending ? (
              <span className='ml-auto shrink-0 text-warning'>{r.trigger}</span>
            ) : (
              <span className='ml-auto shrink-0 text-muted-foreground'>
                {r.triggerLabel}{' '}
                <span className='font-mono text-foreground'>{r.trigger}</span>
                {r.pnl ? (
                  <span
                    className={`ml-1.5 font-mono ${
                      r.pnl.value >= 0 ? 'text-up' : 'text-down'
                    }`}
                  >
                    {r.pnl.text}
                  </span>
                ) : null}
              </span>
            )}
          </div>
        ))}
        {templateBreakeven(tpl) && (
          <div className='text-faint'>
            {tpl.scope === 'option'
              ? t('tpsl-breakeven-note-option')
              : t('tpsl-breakeven-note-perp')}
          </div>
        )}
      </div>
      {totals ? (
        <div className='mt-1.5 flex flex-wrap items-baseline gap-x-3 border-border/60 border-t pt-1.5'>
          {totals.tp !== undefined ? (
            <span className='text-muted-foreground'>
              {t('tpsl-take-profit-total')}{' '}
              <span className='font-mono text-up'>{totals.tpText}</span>
            </span>
          ) : null}
          {totals.sl !== undefined ? (
            <span className='text-muted-foreground'>
              {t('tpsl-stop-loss-total')}{' '}
              <span className='font-mono text-down'>{totals.slText}</span>
            </span>
          ) : null}
          <span className='ml-auto text-faint'>
            {t('tpsl-fees-not-included')}
          </span>
        </div>
      ) : null}
      <div className='mt-1 text-faint'>
        {tNodes('tpsl-trigger-prices-estimated-from-current-order', {
          v0: null,
        })}
      </div>
      {limitNote && <div className='mt-1 text-faint'>{limitNote}</div>}
      {slUncovered && (
        <div className='mt-1 text-warning leading-relaxed'>{slUncovered}</div>
      )}
      {roiNote && (
        <div className='mt-1 text-faint leading-relaxed'>{roiNote}</div>
      )}
      {decayWarn && (
        <div className='mt-1 text-warning leading-relaxed'>{decayWarn}</div>
      )}
    </div>
  );
}

function legTotals(
  rows: TpslPreviewRow[],
  ctx: TpslPreviewCtx | TpslPerpPreviewCtx,
): { tp?: number; tpText?: string; sl?: number; slText?: string } | undefined {
  const fmt = ctx.fmtPnl;
  if (!fmt) return undefined;
  const sum = (kind: 'tp' | 'sl') => {
    const hit = rows.filter((r) => r.kind === kind && r.pnl);
    if (!hit.length) return undefined;
    return hit.reduce((acc, r) => acc + (r.pnl?.value ?? 0), 0);
  };
  const tp = sum('tp');
  const sl = sum('sl');
  if (tp === undefined && sl === undefined) return undefined;
  return {
    ...(tp !== undefined ? { tp, tpText: fmt(tp) } : {}),
    ...(sl !== undefined ? { sl, slText: fmt(sl) } : {}),
  };
}

function DetailSheet({
  title,
  subtitle,
  toolbar,
  children,
  onClose,
}: {
  title: string;
  subtitle: string;
  toolbar?: ReactNode;
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <ModalSheet onClose={onClose} className='md:w-105'>
      <div className={MODAL_BODY}>
        <div className='pr-6 pb-1 font-medium text-sm'>{title}</div>
        <div className='pb-2 text-[11px] text-muted-foreground'>{subtitle}</div>
        {toolbar}
        <div className='mt-2.5'>{children}</div>
      </div>
    </ModalSheet>
  );
}

export function TpslTemplateDetailSheet(props: {
  option: TpslTemplateOption;
  ctx: TpslPreviewCtx | TpslPerpPreviewCtx;
  expiryTs?: number;
  title?: string;
  toolbar?: ReactNode;
  onClose: () => void;
}) {
  return (
    <DetailSheet
      title={props.title ?? t('perp-orders-tp-sl-preview')}
      subtitle={props.option.name}
      toolbar={props.toolbar}
      onClose={props.onClose}
    >
      <TpslTemplateDetail
        option={props.option}
        ctx={props.ctx}
        {...(props.expiryTs !== undefined ? { expiryTs: props.expiryTs } : {})}
      />
    </DetailSheet>
  );
}
