import { SelectItem, SelectSeparator } from '@hoko/ui';
import { Children, type ReactNode } from 'react';
import { t } from '@/i18n';
import { TEMPLATE_ADHOC_ID, TEMPLATE_MANAGE_ID } from '@/lib/tpsl-templates';

export function TemplateSelectBody({
  head,
  children,
  adhocId,
  adhocDisabledReason,
}: {
  head: ReactNode;
  children: ReactNode;
  adhocId?: string | undefined;
  adhocDisabledReason?: string | undefined;
}) {
  const hasMiddle = Children.toArray(children).length > 0 || adhocId;
  return (
    <>
      {head}
      {hasMiddle ? (
        <div className='max-h-48 overflow-y-auto overscroll-contain'>
          {children}
          {adhocId ? (
            <SelectItem value={adhocId}>{t('tpsl-custom-order')}</SelectItem>
          ) : null}
        </div>
      ) : null}
      <SelectItem
        value={TEMPLATE_ADHOC_ID}
        disabled={adhocDisabledReason !== undefined}
      >
        {adhocId ? t('tpsl-edit-custom') : t('tpsl-custom')}
        {adhocDisabledReason
          ? t('option-reason', { reason: adhocDisabledReason })
          : ''}
      </SelectItem>
      <SelectSeparator />
      <SelectItem value={TEMPLATE_MANAGE_ID}>
        {t('shell-manage-tp-sl-strategies')}
      </SelectItem>
    </>
  );
}
