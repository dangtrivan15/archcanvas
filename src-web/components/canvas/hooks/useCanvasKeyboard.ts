import { useEffect } from 'react';
import { useHistoryStore } from '@/store/historyStore';
import { useCanvasStore } from '@/store/canvasStore';
import { useNavigationStore } from '@/store/navigationStore';
import { useToolStore } from '@/store/toolStore';
import { useFileStore } from '@/store/fileStore';
import { useSession } from '@/session';
import { listNodes } from '@/core/graph/query';

interface KeyboardOptions {
  onOpenPalette?: () => void;
  onAutoLayout?: () => void;
  onGoUp?: () => void;
}

/** Focus is where typing edits text: there, ⌘ shortcuts (⌘Z, ⌘C, ⌘V, ⌘A) act on the text too. */
function isTextEntry(el: Element | null): boolean {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.contentEditable === 'true')
  );
}

/**
 * Menus, dialogs and widgets drawn with ARIA roles (a checkbox is a button, a menu a div) that own their keys.
 * Tabs are left out on purpose: a clicked tab keeps focus, and canvas keys must keep working after
 * switching detail-panel tabs.
 */
const CONTROL_ROLES = [
  'menu', 'menubar', 'menuitem', 'dialog', 'alertdialog', 'listbox', 'combobox',
  'checkbox', 'switch', 'radio', 'slider', 'textbox', 'spinbutton',
].map((role) => `[role="${role}"]`).join(',');

/** Focus is in a form control: there, keys type text or pick options instead of driving the canvas. */
export function isFormControl(el: Element | null): boolean {
  if (isTextEntry(el) || el instanceof HTMLSelectElement) return true;
  if (!el?.closest(CONTROL_ROLES)) return false;
  // Focus stays on a menubar trigger after its menu closes (an item picked, Escape); with no menu open, keys go back to the canvas.
  return !(el.closest('[role="menubar"]') && el.getAttribute('aria-expanded') !== 'true');
}

/** Undo, redo, cut, paste, duplicate, delete, Add Node (N) and auto layout. */
function isEditKey(e: KeyboardEvent, mod: boolean): boolean {
  const key = e.key.toLowerCase();
  if (e.key === 'Delete' || e.key === 'Backspace') return true;
  if (mod) return key === 'z' || key === 'x' || key === 'v' || key === 'd' || (e.shiftKey && key === 'l');
  // Every bare N or Shift+N, whatever the handler below does with it, so the two can't drift apart.
  return key === 'n';
}

export function useCanvasKeyboard(options?: KeyboardOptions) {
  const { onOpenPalette, onAutoLayout, onGoUp } = options ?? {};
  const session = useSession();

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Already handled, e.g. the Escape that closed a menu or dialog.
      if (e.defaultPrevented) return;

      const el = document.activeElement;
      const mod = e.metaKey || e.ctrlKey;

      // In a form control, bare keys (no ⌘/Ctrl) — N, V, H, Delete, Backspace, Escape — type,
      // pick options or edit text; they never drive the canvas (Delete in a property dropdown
      // must not delete the node being edited). Delete, Backspace and Escape stay with the
      // control even with ⌘/Ctrl held. Text fields also keep the other ⌘ shortcuts (⌘Z undoes
      // typing); other controls have no text to undo, so those still reach the canvas.
      if (
        isFormControl(el) &&
        (!mod || isTextEntry(el) || e.key === 'Delete' || e.key === 'Backspace' || e.key === 'Escape')
      ) {
        return;
      }

      // A view-only project has no edit shortcuts. The engine refuses the edit anyway; this keeps the
      // keys from even trying (and from doing the browser's own thing with ⌘D).
      if (!session.canEdit().ok && isEditKey(e, mod)) {
        e.preventDefault();
        return;
      }

      // Undo — Cmd+Z
      if (mod && e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        useHistoryStore.getState().undo();
        return;
      }

      // Redo — Cmd+Shift+Z
      if (mod && e.key === 'z' && e.shiftKey) {
        e.preventDefault();
        useHistoryStore.getState().redo();
        return;
      }

      // Copy — Cmd+C
      if (mod && e.key === 'c') {
        e.preventDefault();
        useCanvasStore.getState().copySelection(useNavigationStore.getState().currentCanvasId);
        return;
      }

      // Cut — Cmd+X
      if (mod && e.key === 'x') {
        e.preventDefault();
        useCanvasStore.getState().cutSelection(useNavigationStore.getState().currentCanvasId);
        return;
      }

      // Paste — Cmd+V
      if (mod && e.key === 'v') {
        e.preventDefault();
        useCanvasStore.getState().pasteFromClipboard(useNavigationStore.getState().currentCanvasId);
        return;
      }

      // Duplicate — Cmd+D
      if (mod && e.key === 'd') {
        e.preventDefault();
        useCanvasStore.getState().duplicateSelection(useNavigationStore.getState().currentCanvasId);
        return;
      }

      // Delete selection — Delete or Backspace
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        useCanvasStore.getState().deleteSelection(useNavigationStore.getState().currentCanvasId);
        return;
      }

      // Command palette — Cmd+K
      if (mod && e.key === 'k') {
        e.preventDefault();
        onOpenPalette?.();
        return;
      }

      // Add Node palette — N (no modifier)
      if (e.key === 'n' || e.key === 'N') {
        if (!mod && !e.shiftKey) {
          e.preventDefault();
          window.dispatchEvent(
            new CustomEvent('archcanvas:open-palette', { detail: { prefix: '+' } }),
          );
          return;
        }
      }

      // Tool modes — V (Select) and H (Pan), no modifier
      if ((e.key === 'v' || e.key === 'V' || e.key === 'h' || e.key === 'H') && !mod && !e.shiftKey) {
        e.preventDefault();
        useToolStore.getState().setMode(e.key === 'v' || e.key === 'V' ? 'select' : 'pan');
        return;
      }

      // Auto layout — Cmd+Shift+L
      if (mod && e.shiftKey && (e.key === 'L' || e.key === 'l')) {
        e.preventDefault();
        onAutoLayout?.();
        return;
      }

      // Select all — Cmd+A
      if (mod && e.key === 'a') {
        e.preventDefault();
        const canvasId = useNavigationStore.getState().currentCanvasId;
        const canvas = useFileStore.getState().getCanvas(canvasId);
        if (canvas) {
          const nodes = listNodes(canvas.data);
          useCanvasStore.getState().selectNodes(nodes.map((n) => n.id));
        }
        return;
      }

      // Escape — clear highlights, clear selection, or go up if nothing selected
      if (e.key === 'Escape') {
        useCanvasStore.getState().clearHighlight();
        const { selectedNodeIds, selectedEdgeKeys } = useCanvasStore.getState();
        if (selectedNodeIds.size > 0 || selectedEdgeKeys.size > 0) {
          useCanvasStore.getState().clearSelection();
        } else {
          onGoUp?.();
        }
        return;
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [session, onOpenPalette, onAutoLayout, onGoUp]);
}
