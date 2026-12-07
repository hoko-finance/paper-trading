export function ConfirmDetail({ rows }: { rows: [string, string][] }) {
  return (
    <div className='rounded-lg border border-input bg-muted/50 px-3 py-2 text-[12px]'>
      {rows.map(([label, value]) => (
        <div
          key={`${label}:${value}`}
          className='flex items-baseline justify-between gap-3 py-0.5'
        >
          <span className='shrink-0 text-faint'>{label}</span>
          <span className='truncate font-mono text-foreground'>{value}</span>
        </div>
      ))}
    </div>
  );
}
