export function FillablePrice({
  value,
  onClick,
}: {
  value: string;
  onClick?: () => void;
}) {
  if (!onClick) return <span className='font-mono'>{value}</span>;
  return (
    <button
      type='button'
      onClick={onClick}
      className='cursor-pointer font-mono underline decoration-faint decoration-dotted underline-offset-2 hover:text-primary'
    >
      {value}
    </button>
  );
}
