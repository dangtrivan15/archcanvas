interface Props {
  value: string | number | boolean | string[] | null | undefined;
  /** Keeps line breaks, for long text such as a description. */
  multiline?: boolean;
  /** Shown when there is no value. */
  empty?: string;
}

const text = (value: Props['value']): string => {
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return value === null || value === undefined ? '' : String(value);
};

/** A panel value as plain text, for a project that can't be edited. */
export function ReadOnlyValue({ value, multiline, empty = 'Not set' }: Props) {
  const shown = text(value);
  if (shown === '') return <p className="text-xs text-muted-foreground italic">{empty}</p>;
  return (
    <p className="text-xs text-foreground break-words" style={multiline ? { whiteSpace: 'pre-wrap' } : undefined}>
      {shown}
    </p>
  );
}
