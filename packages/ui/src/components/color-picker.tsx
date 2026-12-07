import { useEffect, useState } from 'react';
import { HexColorPicker } from 'react-colorful';
import { cn } from '../lib/utils';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

export function ColorPicker({
  value,
  onChange,
  presets,
  label,
  className,
  disabled,
}: {
  value: string;
  onChange: (hex: string) => void;
  presets?: readonly string[];
  label: string;
  className?: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (raw: string) => {
    const hex = normalizeHex(raw);
    if (hex) onChange(hex);
    else setDraft(value);
  };
  return (
    <Popover>
      <PopoverTrigger
        type='button'
        aria-label={label}
        disabled={disabled}
        className={cn(
          'inline-flex min-h-8 pointer-coarse:min-h-10 items-center gap-1.5 rounded-md border border-input bg-background px-1.5 font-mono text-xs uppercase outline-none hover:bg-secondary/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50',
          className,
        )}
      >
        <span
          aria-hidden
          className='size-5 rounded-[4px] border border-border'
          style={{ background: value }}
        />
        {value}
      </PopoverTrigger>
      <PopoverContent align='end' className='w-56 space-y-2.5 p-3'>
        <HexColorPicker
          color={value}
          onChange={(c) => onChange(c.toLowerCase())}
          className='!h-40 !w-full'
        />
        <input
          aria-label={label}
          value={draft}
          spellCheck={false}
          maxLength={7}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit(e.currentTarget.value);
          }}
          className='h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs uppercase outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
        />
        {presets?.length ? (
          <div className='flex flex-wrap gap-1.5'>
            {presets.map((p) => (
              <button
                key={p}
                type='button'
                aria-label={p}
                aria-pressed={p === value}
                onClick={() => onChange(p)}
                className={cn(
                  'size-6 rounded-[4px] border border-border outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  p === value && 'ring-2 ring-primary',
                )}
                style={{ background: p }}
              />
            ))}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export function normalizeHex(raw: string): string | null {
  const s = raw.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(s)) return `#${s}`;
  if (/^[0-9a-f]{3}$/.test(s))
    return `#${[...s].map((ch) => ch + ch).join('')}`;
  return null;
}
