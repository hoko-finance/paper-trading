import type { TpslTemplate } from '@hoko/schemas';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Hint } from '@/components/hint';
import { ModalSheet } from '@/components/modal-sheet';
import { PageBreadcrumb } from '@/components/page-breadcrumb';
import { TemplateFormV3Sheet } from '@/components/tpsl/template-form-v3-sheet';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { perpTemplateUnusableReason } from '@/lib/perp-orders';
import { describeTemplate, MODE_LABEL } from '@/lib/tpsl-summary';
import {
  sizingBasisNotice,
  slUncoveredNotice,
  useDeleteTpslTemplate,
  useSetDefaultTpslTemplate,
  useTpslTemplates,
} from '@/lib/tpsl-templates';

type FormScope = TpslTemplate['scope'];

const SCOPE_LABEL: Record<FormScope, string> = {
  option: t('shell-options'),
  perp: t('misc-perpetuals'),
};

function renderNums(text: string): ReactNode[] {
  return text.split(/([+-]?\d[\d.:/%]*)/g).map((part, i) =>
    /^[+-]?\d/.test(part) ? (
      <span
        // biome-ignore lint/suspicious/noArrayIndexKey: display-only fragments from a regex split; position is identity
        key={i}
        className='font-mono'
      >
        {part}
      </span>
    ) : (
      <span
        // biome-ignore lint/suspicious/noArrayIndexKey: display-only fragments from a regex split; position is identity
        key={i}
      >
        {part}
      </span>
    ),
  );
}

export function SlTpTemplatesPage() {
  const { data: templates, isPending, isError, refetch } = useTpslTemplates();
  const setDefault = useSetDefaultTpslTemplate();
  const del = useDeleteTpslTemplate();

  const [sheet, setSheet] = useState<{ editing: TpslTemplate | null } | null>(
    null,
  );
  const [pendingDelete, setPendingDelete] = useState<TpslTemplate | null>(null);

  const openEdit = (tpl: TpslTemplate) => setSheet({ editing: tpl });

  const confirmDelete = () => {
    if (!pendingDelete) return;
    del.mutate(pendingDelete.id, {
      onSuccess: () => setPendingDelete(null),
    });
  };

  return (
    <div className='mx-auto max-w-200 px-4 py-4 md:px-6 md:py-6'>
      <PageBreadcrumb current={t('shell-manage-tp-sl-strategies')} />
      <div className='md:mb-6'>
        <h1 className='sr-only font-semibold text-[18px] md:not-sr-only'>
          {t('shell-manage-tp-sl-strategies')}
        </h1>
      </div>

      <div className='mb-3.5 flex items-center justify-between'>
        <span className='font-semibold text-[15px]'>
          {tNodes('tpsl-my-strategies-v0', {
            v0: templates && (
              <>
                {' '}
                (<span className='font-mono'>{templates.length}</span>)
              </>
            ),
          })}
        </span>
        <button
          type='button'
          onClick={() => setSheet({ editing: null })}
          className='flex pointer-coarse:min-h-8 items-center gap-1 rounded-md bg-primary px-3.5 py-1.75 font-bold text-[12px] text-primary-foreground hover:brightness-108'
        >
          {t('tpsl-new-strategy')}
        </button>
      </div>

      {isPending && (
        <div className='flex flex-col gap-2.5'>
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className='rounded-lg border border-input bg-card p-3.5'
            >
              <div className='h-3.5 w-32 animate-pulse rounded bg-secondary' />
              <div className='mt-2.5 h-3 w-64 animate-pulse rounded bg-secondary/60' />
            </div>
          ))}
        </div>
      )}

      {isError && (
        <div className='rounded-lg border border-input bg-card p-6 text-center'>
          <div className='text-[13px] text-muted-foreground'>
            {t('tpsl-failed-load-tp-sl-strategies')}
          </div>
          <button
            type='button'
            onClick={() => void refetch()}
            className='mt-3 rounded-md border border-input px-4 py-1.75 text-[12px] hover:border-primary'
          >
            {t('shell-retry')}
          </button>
        </div>
      )}

      {templates && templates.length === 0 && (
        <div className='rounded-lg border border-input bg-card p-8 text-center'>
          <div className='font-semibold text-[13px]'>
            {t('tpsl-no-tp-sl-strategies-yet')}
          </div>
          <div className='mt-1.5 text-[12px] text-muted-foreground'>
            {t('tpsl-break-even-stops-staged-tp-sl')}
          </div>
          <button
            type='button'
            onClick={() => setSheet({ editing: null })}
            className='mt-4 inline-flex items-center gap-1 rounded-md bg-primary px-4 py-2 font-bold text-[12px] text-primary-foreground hover:brightness-108'
          >
            {t('tpsl-create-first-strategy')}
          </button>
        </div>
      )}

      {templates && templates.length > 0 && (
        <div className='flex flex-col gap-2.5'>
          {templates.map((tpl) => (
            <div
              key={tpl.id}
              className={`grid gap-2 rounded-lg border p-3.5 transition-colors md:grid-cols-[minmax(0,1fr)_auto] md:items-center ${
                tpl.isDefault
                  ? 'border-primary bg-accent text-accent-foreground'
                  : 'border-input bg-card hover:border-primary'
              }`}
            >
              <div className='flex min-w-0 flex-wrap items-center gap-2'>
                <span className='min-w-0 break-all font-bold text-[13px]'>
                  {renderNums(tpl.name)}
                </span>
                {tpl.isDefault ? (
                  <span className='shrink-0 rounded bg-primary px-1.75 py-0.5 font-bold text-[10px] text-primary-foreground'>
                    {t('tpsl-default')}
                  </span>
                ) : null}
                <span className='shrink-0 rounded bg-secondary px-1.75 py-0.5 text-[10px] text-muted-foreground'>
                  {SCOPE_LABEL[tpl.scope]}
                </span>
                {tpl.rules && (
                  <Hint
                    text={
                      perpTemplateUnusableReason(tpl) ??
                      slUncoveredNotice(tpl) ??
                      sizingBasisNotice(tpl) ??
                      t('tpsl-rule-list-format-each-rule-has')
                    }
                  >
                    <span
                      className={`shrink-0 rounded px-1.75 py-0.5 text-[10px] ${
                        perpTemplateUnusableReason(tpl)
                          ? 'bg-warning/15 text-warning'
                          : 'bg-secondary text-muted-foreground'
                      }`}
                    >
                      {perpTemplateUnusableReason(tpl)
                        ? t('tpsl-rule-list-not-orderable-yet')
                        : t('tpsl-rule-list')}
                    </span>
                  </Hint>
                )}
                <span className='hidden font-mono text-[10px] text-faint md:inline'>
                  v{tpl.version}
                </span>
              </div>
              <div className='order-last flex items-center gap-2 pointer-coarse:gap-5 md:order-none md:justify-end'>
                {tpl.isDefault ? null : (
                  <button
                    type='button'
                    disabled={setDefault.isPending}
                    onClick={() => setDefault.mutate(tpl.id)}
                    className='pointer-coarse:min-h-8 shrink-0 rounded border border-primary bg-secondary px-1.75 py-0.5 text-[10px] text-muted-foreground hover:brightness-108 disabled:opacity-50'
                  >
                    {t('tpsl-set-default')}
                  </button>
                )}
                <button
                  type='button'
                  onClick={() => openEdit(tpl)}
                  className='tap-area ml-auto shrink-0 text-[12px] text-primary hover:brightness-108'
                >
                  {t('tpsl-edit')}
                </button>
                <button
                  type='button'
                  onClick={() => setPendingDelete(tpl)}
                  className='tap-area shrink-0 text-[12px] text-faint hover:text-destructive'
                >
                  {t('tpsl-delete')}
                </button>
              </div>
              <div className='text-[11px] text-muted-foreground md:col-span-2'>
                {renderNums(
                  tpl.mode === 'all'
                    ? describeTemplate(tpl)
                    : `${describeTemplate(tpl)} · ${MODE_LABEL[tpl.mode]}`,
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {setDefault.isError && (
        <div className='mt-2.5 text-[12px] text-destructive'>
          {setDefault.error.message}
        </div>
      )}

      <div className='mt-4 text-[11px] text-faint'>
        {t('tpsl-once-saved-strategy-can-picked-straight')}
      </div>

      {sheet && (
        <TemplateFormV3Sheet
          editing={sheet.editing}
          onClose={() => setSheet(null)}
        />
      )}

      {pendingDelete && (
        <ModalSheet
          onClose={() => {
            if (!del.isPending) {
              setPendingDelete(null);
              del.reset();
            }
          }}
          closable={!del.isPending}
          className='md:w-100'
        >
          <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
            <div className='font-semibold text-sm'>
              {tNodes('tpsl-delete-v0', { v0: pendingDelete.name })}
            </div>
            <div className='text-[11px] text-muted-foreground'>
              {tNodes('tpsl-order-panel-stops-offering-tp-sl', {
                v0:
                  pendingDelete.isDefault &&
                  t('tpsl-currently-default-strategy-after-deleting-there'),
              })}
            </div>
            {del.isError && (
              <div className='text-[12px] text-destructive'>
                {del.error.message}
              </div>
            )}
            <div className='flex gap-2.5'>
              <button
                type='button'
                onClick={() => {
                  setPendingDelete(null);
                  del.reset();
                }}
                disabled={del.isPending}
                className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
              >
                {t('order-cancel')}
              </button>
              <button
                type='button'
                disabled={del.isPending}
                onClick={() => confirmDelete()}
                className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
              >
                {del.isPending ? t('tpsl-deleting') : t('tpsl-delete-confirm')}
              </button>
            </div>
          </div>
        </ModalSheet>
      )}
    </div>
  );
}
