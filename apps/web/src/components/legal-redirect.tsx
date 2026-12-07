import { useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { t } from '@/i18n';
import { LEGAL_URLS } from '@/lib/legal';

export function LegalRedirect() {
  const { doc } = useParams();
  const href =
    doc && doc in LEGAL_URLS
      ? LEGAL_URLS[doc as keyof typeof LEGAL_URLS]
      : LEGAL_URLS.terms;

  useEffect(() => {
    window.location.replace(href);
  }, [href]);

  return (
    <div className='flex min-h-60 items-center justify-center text-muted-foreground text-xs'>
      {t('shell-taking-full-document')}
    </div>
  );
}
