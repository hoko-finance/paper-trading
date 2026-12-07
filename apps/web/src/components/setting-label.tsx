import { InfoTip } from '@/components/stat-row';

export function SettingLabel({
  htmlFor,
  label,
  help,
}: {
  htmlFor: string;
  label: string;
  help: string;
}) {
  return (
    <div className='flex min-w-0 items-center gap-0.5'>
      <label htmlFor={htmlFor} className='min-w-0 text-sm'>
        {label}
      </label>
      <InfoTip text={help} icon='help' adjacent />
    </div>
  );
}
