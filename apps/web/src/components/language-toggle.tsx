import { cn } from '@hoko/ui';
import { LANG_LABEL, LANGS, setLang, useLang } from '@/i18n';

export function LanguageSwitch({ className }: { className?: string }) {
  const lang = useLang();
  return (
    <div
      className={cn(
        'inline-flex items-center gap-0.5 rounded-lg border border-input bg-card p-0.5',
        className,
      )}
    >
      {LANGS.map((l) => (
        <button
          key={l}
          type='button'
          aria-pressed={l === lang}
          onClick={() => setLang(l)}
          className={cn(
            'min-h-7 pointer-coarse:min-h-9 rounded-[6px] px-2.5 text-xs transition-colors',
            l === lang
              ? 'bg-secondary font-semibold text-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {LANG_LABEL[l]}
        </button>
      ))}
    </div>
  );
}
