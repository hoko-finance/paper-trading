import { ChevronLeft } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { t } from '@/i18n';

export interface BreadcrumbFrom {
  label: string;
  to: string;
}

export function breadcrumbState(from: BreadcrumbFrom) {
  return { breadcrumbFrom: from };
}

export function PageBreadcrumb({
  current,
  requireExplicitFrom,
}: {
  current: string;
  requireExplicitFrom?: boolean;
}) {
  const location = useLocation();
  const from = (location.state as { breadcrumbFrom?: BreadcrumbFrom } | null)
    ?.breadcrumbFrom;
  const explicit = from?.label && from?.to ? from : undefined;
  if (!explicit && requireExplicitFrom) return null;
  const parent = explicit ?? { label: t('shell-settings'), to: '/settings' };
  return (
    <nav
      aria-label={t('shell-breadcrumb')}
      className='mb-3 flex items-center gap-1 text-[12px] text-muted-foreground'
    >
      <Link
        to={parent.to}
        className='-ml-1.5 flex pointer-coarse:min-h-11 items-center gap-0.5 rounded-md py-0.5 pr-1.5 pl-0.5 hover:bg-secondary/60 hover:text-foreground'
      >
        <ChevronLeft size={14} />
        {parent.label}
      </Link>
      <span className='text-faint'>/</span>
      <span className='ml-0.5 text-foreground'>{current}</span>
    </nav>
  );
}
