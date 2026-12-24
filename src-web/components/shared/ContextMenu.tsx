import { useEffect, useLayoutEffect, useRef } from 'react';
import { useProjectWritable } from '@/store/editGate';
import { useGuest } from '@/guest';
import { useSession, sendToCanvas } from '@/session';
import type { CanvasNodeData, CanvasEdgeData } from '@/components/canvas/types';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ContextMenuTarget =
  | { kind: 'canvas' }
  | { kind: 'inlineNode'; nodeId: string; nodeData: CanvasNodeData }
  | { kind: 'refNode'; nodeId: string; nodeData: CanvasNodeData }
  | { kind: 'edge'; edgeData: CanvasEdgeData };

export interface ContextMenuState {
  target: ContextMenuTarget;
  x: number;
  y: number;
}

interface ContextMenuProps {
  menu: ContextMenuState;
  onClose: () => void;
  onCanvasFitView: () => void;
  onNodeEditProperties: (nodeId: string) => void;
  onNodeAddNote: (nodeId: string) => void;
  onNodeDelete: (nodeId: string) => void;
  onRefNodeDiveIn: (nodeId: string) => void;
  onEdgeEdit: (edgeData: CanvasEdgeData) => void;
  onEdgeDelete: (edgeData: CanvasEdgeData) => void;
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

interface MenuItemProps {
  label: string;
  onClick: () => void;
  danger?: boolean;
}

function MenuItem({ label, onClick, danger }: MenuItemProps) {
  return (
    <button
      className={`w-full text-left px-3 py-1.5 text-sm rounded transition-colors ${
        danger ? 'text-destructive hover:bg-destructive/10' : 'text-popover-foreground hover:bg-accent'
      }`}
      onMouseDown={(e) => {
        // Use onMouseDown + preventDefault so the click doesn't propagate
        // to the canvas before we execute the action.
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
    >
      {label}
    </button>
  );
}

function MenuDivider() {
  return <div className="my-1 border-t border-border" />;
}

/** The gap a menu moved in from the window's right or bottom edge keeps to it. */
const VIEWPORT_MARGIN_PX = 8;

/** `at`, moved back just far enough that a menu `size` long ends inside a window `room` long. */
const keepInside = (at: number, size: number, room: number) =>
  Math.max(0, Math.min(at, room - size - VIEWPORT_MARGIN_PX));

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function ContextMenu({
  menu,
  onClose,
  onCanvasFitView,
  onNodeEditProperties,
  onNodeAddNote,
  onNodeDelete,
  onRefNodeDiveIn,
  onEdgeEdit,
  onEdgeDelete,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const writable = useProjectWritable();
  const guest = useGuest();
  const session = useSession();

  // Close on click outside
  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !e.composedPath().includes(menuRef.current)) {
        onClose();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [onClose]);

  // Escape closes the menu and nothing else (the canvas Key, the selection), whichever mounted first.
  useEffect(() => {
    return guest.keys.pushEscape('menu', () => {
      onClose();
      return true;
    });
  }, [guest, onClose]);

  const { target, x, y } = menu;

  // The menu opens at the pointer or the finger. Near the window's right or bottom edge it moves
  // in until it fits, before it is painted. Its width is its content's, wherever it opens.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const box = guest.rect();
    el.style.left = `${keepInside(x - box.left, width, box.width)}px`;
    el.style.top = `${keepInside(y - box.top, height, box.height)}px`;
  }, [x, y, guest]);

  return (
    <div
      ref={menuRef}
      data-testid="context-menu"
      className="fixed z-50 w-max min-w-[160px] rounded-md border border-border bg-popover py-1 shadow-lg"
      style={{ left: x, top: y }}
      // Prevent ReactFlow from receiving right-click events on the menu itself
      onContextMenu={(e) => e.preventDefault()}
    >
      {target.kind === 'canvas' && (
        <>
          {writable && (
            <>
              <MenuItem
                label="Add Node..."
                onClick={() => {
                  sendToCanvas(session, { type: 'open-palette' });
                  onClose();
                }}
              />
              <MenuItem
                label="Create Subsystem..."
                onClick={() => {
                  sendToCanvas(session, { type: 'open-palette', mode: 'subsystem' });
                  onClose();
                }}
              />
              <MenuItem
                label="Auto Layout"
                onClick={() => {
                  sendToCanvas(session, { type: 'auto-layout' });
                  onClose();
                }}
              />
              <MenuDivider />
            </>
          )}
          <MenuItem
            label="Fit View"
            onClick={() => {
              onCanvasFitView();
              onClose();
            }}
          />
        </>
      )}

      {target.kind === 'inlineNode' && (
        <>
          <MenuItem
            label={writable ? 'Edit Properties' : 'View Properties'}
            onClick={() => {
              onNodeEditProperties(target.nodeId);
              onClose();
            }}
          />
          {writable && (
            <>
              <MenuItem
                label="Add Note"
                onClick={() => {
                  onNodeAddNote(target.nodeId);
                  onClose();
                }}
              />
              <MenuDivider />
              <MenuItem
                label="Delete"
                danger
                onClick={() => {
                  onNodeDelete(target.nodeId);
                  onClose();
                }}
              />
            </>
          )}
        </>
      )}

      {target.kind === 'refNode' && (
        <>
          <MenuItem
            label="Dive In"
            onClick={() => {
              onRefNodeDiveIn(target.nodeId);
              onClose();
            }}
          />
          {writable && (
            <>
              <MenuDivider />
              <MenuItem
                label="Delete"
                danger
                onClick={() => {
                  onNodeDelete(target.nodeId);
                  onClose();
                }}
              />
            </>
          )}
        </>
      )}

      {target.kind === 'edge' && (
        <>
          <MenuItem
            label={writable ? 'Edit' : 'View'}
            onClick={() => {
              onEdgeEdit(target.edgeData);
              onClose();
            }}
          />
          {writable && (
            <>
              <MenuDivider />
              <MenuItem
                label="Delete"
                danger
                onClick={() => {
                  onEdgeDelete(target.edgeData);
                  onClose();
                }}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}
