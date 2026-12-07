import { SLIPPAGE_PCT_DEFAULT } from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { useEffect, useState } from 'react';
import { SettingLabel } from '@/components/setting-label';
import { t } from '@/i18n';
import {
  parseSlippagePct,
  updateTradePrefs,
  useSlippagePct,
} from '@/lib/trade-prefs';

const PRESETS = [0.05, 0.1, 0.5, 1] as const;

export function SlippageSettingRow({ id }: { id: string }) {
  const value = useSlippagePct();
  const [text, setText] = useState(String(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(String(value));
  }, [value, editing]);
  const parsed = parseSlippagePct(text);
  const invalid = text.trim() !== '' && parsed === undefined;

  const commit = (v: number) => {
    setText(String(v));
    updateTradePrefs((doc) => ({ ...doc, slippagePct: v }));
  };

  return (
    <div className='flex flex-col gap-2 py-3'>
      <div className='flex items-center justify-between gap-4'>
        <SettingLabel
          htmlFor={id}
          label={t('perp-trade-settings-slippage')}
          help={t('perp-trade-settings-slippage-hint-v0', {
            v0: `${SLIPPAGE_PCT_DEFAULT}%`,
          })}
        />
        <span
          className={cn(
            'flex h-8 w-24 shrink-0 items-center gap-1 rounded-md border bg-background px-2 font-mono text-sm focus-within:border-primary',
            invalid ? 'border-destructive' : 'border-input',
          )}
        >
          <input
            id={id}
            inputMode='decimal'
            value={text}
            aria-invalid={invalid}
            onFocus={() => setEditing(true)}
            onChange={(e) => {
              const next = e.target.value.replace(/[^\d.]/g, '');
              const dot = next.indexOf('.');
              setText(
                dot === -1
                  ? next
                  : `${next.slice(0, dot + 1)}${next.slice(dot + 1).replace(/\./g, '')}`,
              );
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            onBlur={() => {
              setEditing(false);
              if (parsed !== undefined) commit(parsed);
              else setText(String(value));
            }}
            className='min-w-0 flex-1 bg-transparent text-right outline-none'
          />
          <span className='shrink-0 text-muted-foreground'>%</span>
        </span>
      </div>
      <div className='flex items-center gap-1.5'>
        {PRESETS.map((p) => (
          <button
            key={p}
            type='button'
            onClick={() => commit(p)}
            className={cn(
              'rounded-full border px-2.5 py-0.5 font-mono text-xs',
              !editing && value === p
                ? 'border-primary text-foreground'
                : 'border-input text-muted-foreground hover:text-foreground',
            )}
          >
            {p}%
          </button>
        ))}
      </div>
      {invalid ? (
        <div className='text-[11px] text-destructive'>
          {t('perp-trade-settings-slippage-invalid')}
        </div>
      ) : null}
    </div>
  );
}
