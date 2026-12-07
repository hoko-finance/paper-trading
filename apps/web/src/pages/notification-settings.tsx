import { NotificationSettingsPanel } from '@/components/notification-settings';
import { PageBreadcrumb } from '@/components/page-breadcrumb';
import { t } from '@/i18n';

export function NotificationSettingsPage() {
  return (
    <section className='mx-auto max-w-180 px-4 py-4 md:px-6 md:py-6'>
      <PageBreadcrumb current={t('shell-notification-settings')} />
      <div className='rounded-lg border border-input bg-card p-4.5'>
        <NotificationSettingsPanel />
      </div>
    </section>
  );
}
