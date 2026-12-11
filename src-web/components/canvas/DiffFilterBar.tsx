import { useDiffStore } from "@/store/diffStore";

/**
 * Floating filter bar shown when diff overlay is active.
 * Allows toggling visibility of added / removed / modified items.
 */
export function DiffFilterBar() {
  const enabled = useDiffStore((s) => s.enabled);
  const filter = useDiffStore((s) => s.filter);
  const setFilter = useDiffStore((s) => s.setFilter);
  const baseRef = useDiffStore((s) => s.baseRef);
  const disable = useDiffStore((s) => s.disable);
  if (!enabled) return null;

  return (
    <div
      data-testid="diff-filter-bar"
      className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded-lg border border-border bg-popover/95 backdrop-blur-sm px-3 py-1.5 shadow-lg text-xs"
    >
      <span className="font-medium text-popover-foreground mr-1">
        Diff vs {baseRef}
      </span>

      <FilterToggle
        label="Added"
        checked={filter.showAdded}
        colorVar="var(--color-diff-added-border)"
        onChange={(v) => setFilter({ showAdded: v })}
      />
      <FilterToggle
        label="Removed"
        checked={filter.showRemoved}
        colorVar="var(--color-diff-removed-border)"
        onChange={(v) => setFilter({ showRemoved: v })}
      />
      <FilterToggle
        label="Modified"
        checked={filter.showModified}
        colorVar="var(--color-diff-modified-border)"
        onChange={(v) => setFilter({ showModified: v })}
      />

      <button
        className="ml-1 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
        onClick={() => disable()}
        title="Close diff overlay"
      >
        ✕
      </button>
    </div>
  );
}

function FilterToggle({
  label,
  checked,
  colorVar,
  onChange,
}: {
  label: string;
  checked: boolean;
  colorVar: string;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      className={`flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${
        checked
          ? 'bg-accent text-accent-foreground'
          : 'text-muted-foreground hover:bg-accent/50'
      }`}
      onClick={() => onChange(!checked)}
    >
      <span
        className="inline-block h-2 w-2 rounded-full"
        style={{ backgroundColor: colorVar, opacity: checked ? 1 : 0.3 }}
      />
      {label}
    </button>
  );
}
