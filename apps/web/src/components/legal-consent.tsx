import { cn } from '@hoko/ui';
import { Check } from 'lucide-react';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { LEGAL_URLS } from '@/lib/legal';
import { IS_PAPER_HOST } from '@/lib/paper-mode';

export function LegalConsentCheckbox({
  checked,
  onChange,
  className,
  paper = IS_PAPER_HOST,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  className?: string;
  paper?: boolean;
}) {
  const sentence = paper
    ? 'auth-i-have-read-agree-terms-disclaimer-privacy-paper'
    : 'auth-i-have-read-agree-terms-disclaimer-privacy';
  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-2.5 text-left text-muted-foreground text-xs leading-[1.7]',
        className,
      )}
    >
      <input
        type='checkbox'
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className='peer sr-only'
      />
      <span
        aria-hidden
        className={cn(
          'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
          'peer-focus-visible:ring-2 peer-focus-visible:ring-ring',
          checked
            ? 'border-primary bg-primary text-primary-foreground'
            : 'border-input bg-background',
        )}
      >
        {checked ? <Check size={12} strokeWidth={3} /> : null}
      </span>
      <span>
        {tNodes(sentence, {
          terms: (
            <LegalLink href={LEGAL_URLS.terms}>
              {t('auth-terms-service')}
            </LegalLink>
          ),
          disclaimer: (
            <LegalLink href={LEGAL_URLS.disclaimer}>
              {t('auth-risk-disclaimer')}
            </LegalLink>
          ),
          privacy: (
            <LegalLink href={LEGAL_URLS.privacy}>
              {t('auth-privacy-policy')}
            </LegalLink>
          ),
        })}
      </span>
    </label>
  );
}

function LegalLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      target='_blank'
      rel='noreferrer noopener'
      onClick={(e) => e.stopPropagation()}
      className='text-foreground underline underline-offset-2 hover:text-primary'
    >
      {children}
    </a>
  );
}
