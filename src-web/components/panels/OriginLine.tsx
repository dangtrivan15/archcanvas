import type { Origin3 } from '@/core/graph/combined';

const TEXT: Record<Origin3, string> = {
  base: 'From the base',
  changed: 'Changed in this project',
  added: 'Added in this project',
};

/** One line saying where an item of a combined canvas comes from. */
export function OriginLine({ origin }: { origin?: Origin3 }) {
  if (!origin) return null;
  return (
    <p className="text-xs text-muted-foreground mt-0.5" data-testid="origin-line">
      {TEXT[origin]}
    </p>
  );
}
