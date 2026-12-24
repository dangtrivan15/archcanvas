import { useState, useMemo, useCallback, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useSession } from '@/session';
import { popupParent, useGuest } from '@/guest';
import { useRegistryStore } from '@/store/registryStore';
import { createNodeFromType } from '@/lib/createNodeFromType';
import { startDrag, isDragging } from '@/lib/pointerDrag';
import { NodeIcon } from '@/components/nodes/NodeIcon';

interface NodeTypeOverlayProps {
  visible: boolean;
  pinned: boolean;
  anchorRef?: RefObject<HTMLDivElement | null>;
  onPin: (pinned: boolean) => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}

export function NodeTypeOverlay({
  visible,
  pinned,
  anchorRef,
  onPin,
  onMouseEnter,
  onMouseLeave,
}: NodeTypeOverlayProps) {
  const session = useSession();
  const guest = useGuest();
  const [filter, setFilter] = useState('');
  const registry = useRegistryStore((s) => s.registry);

  const types = useMemo(() => {
    const store = session.types.getState();
    const defs = filter ? store.search(filter) : store.list();
    // Group by namespace, preserving order
    const grouped = new Map<string, typeof defs>();
    for (const def of defs) {
      const ns = def.metadata.namespace;
      if (!grouped.has(ns)) grouped.set(ns, []);
      grouped.get(ns)!.push(def);
    }
    return grouped;
  // `registry` is a dependency so that a replaced registry (reload, install, sync) re-lists the types.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the memo reads the registry through `session.types`, so only a replaced one changes the list
  }, [filter, registry, session]);

  const handleClick = useCallback(
    (typeKey: string) => {
      // Don't fire click after a drag gesture
      if (isDragging()) return;
      const canvasId = session.navigation.getState().currentCanvasId;
      createNodeFromType(session, canvasId, typeKey);
    },
    [session],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent, typeKey: string, displayName: string) => {
      if (e.button !== 0) return; // left click only
      e.preventDefault(); // prevent native text selection (WebKit)
      onPin(true);
      startDrag(session, guest, typeKey, displayName, e.nativeEvent);
    },
    [onPin, session, guest],
  );

  if (!visible) return null;

  // Compute fixed position from anchor element's bounding rect
  const anchorRect = anchorRef?.current?.getBoundingClientRect();
  const box = guest.rect();
  const fixedLeft = anchorRect ? anchorRect.right - box.left : 0;
  const fixedTop = anchorRect ? anchorRect.top - box.top : 0;

  return createPortal(
    <div
      data-testid="node-type-overlay"
      data-pinned={pinned ? 'true' : undefined}
      className="fixed z-50"
      style={{ left: fixedLeft, top: fixedTop }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {/* Invisible hover bridge — covers the gap between toolbar and overlay
         so the mouse doesn't leave "hover territory" while crossing.
         pointer-events: none so clicks pass through to toolbar buttons beneath. */}
      <div className="absolute -left-5 -top-2 w-5 pointer-events-none" style={{ height: 'calc(100% + 16px)' }} />

      <div
        className="w-80 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-2xl"
        style={{
          borderColor: pinned ? 'var(--color-ring)' : 'var(--color-border)',
          maxHeight: `calc(${guest.fullHeight} - ${fixedTop + 16}px)`,
        }}
      >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Node Types
        </span>
        {pinned && (
          <span className="text-[10px] text-muted-foreground">pinned</span>
        )}
      </div>

      {/* Filter */}
      <div className="px-2 py-1.5">
        <input
          placeholder="Filter types..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="w-full rounded-md border border-input bg-popover px-2.5 py-1.5 text-xs text-popover-foreground"
        />
      </div>

      {/* Type list */}
      <div className="overflow-y-auto px-1.5 pb-2" style={{ maxHeight: `calc(${guest.fullHeight} - ${fixedTop + 100}px)` }}>
        {Array.from(types.entries()).map(([namespace, defs]) => (
          <div key={namespace}>
            <div className="px-2 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {namespace}
            </div>
            <div className="grid grid-cols-2 gap-0.5">
              {defs.map((def) => {
                const typeKey = `${def.metadata.namespace}/${def.metadata.name}`;
                const displayName = def.metadata.displayName ?? def.metadata.name;
                return (
                  <div
                    key={typeKey}
                    data-testid="node-type-item"
                    data-type={typeKey}
                    title={displayName}
                    onClick={() => handleClick(typeKey)}
                    onPointerDown={(e) => handlePointerDown(e, typeKey, displayName)}
                    className="flex cursor-grab items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-popover-foreground transition-colors select-none hover:bg-accent hover:text-accent-foreground active:cursor-grabbing"
                  >
                    {/* Same icon as the node on the canvas, emoji and glyph icons included. */}
                    <span className="flex size-3.5 shrink-0 items-center justify-center leading-none text-muted-foreground" aria-hidden>
                      <NodeIcon icon={def.metadata.icon} fallback="□" className="size-3.5" />
                    </span>
                    <span className="truncate">{displayName}</span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}

        {types.size === 0 && (
          <div className="py-4 text-center text-xs text-muted-foreground">
            No types match filter.
          </div>
        )}
      </div>
      </div>
    </div>,
    popupParent(guest),
  );
}
