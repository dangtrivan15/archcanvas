import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import { useCanvasKeyboard } from '@/components/canvas/hooks/useCanvasKeyboard';
import { createTestSession, wrapperFor } from '../../../helpers/session';
import { registerCanvasCommands, type Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

type Mods = { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean };

/** Presses a key with focus wherever it is: the event starts at the focused element and bubbles to window. */
function press(key: string, opts: Mods = {}) {
  (document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent('keydown', {
      key,
      metaKey: opts.metaKey ?? false,
      ctrlKey: opts.ctrlKey ?? false,
      shiftKey: opts.shiftKey ?? false,
      bubbles: true,
      cancelable: true,
    }),
  );
}

/** Focuses a fresh form control of the given kind. */
function focusControl(kind: 'input' | 'textarea' | 'select' | 'contenteditable'): HTMLElement {
  const el = document.createElement(kind === 'contenteditable' ? 'div' : kind);
  if (kind === 'contenteditable') {
    el.contentEditable = 'true';
    el.tabIndex = 0;
  }
  document.body.appendChild(el);
  el.focus();
  return el;
}

/** Focuses a button inside an element with the given ARIA role (a menu item in a menu, a checkbox, a tab…). */
function focusInRole(role: string): HTMLElement {
  const container = document.createElement('div');
  container.setAttribute('role', role);
  const button = document.createElement('button');
  // In a menubar, focus sits on a trigger; this one's menu is open.
  if (role === 'menubar') button.setAttribute('aria-expanded', 'true');
  container.appendChild(button);
  document.body.appendChild(container);
  button.focus();
  return container;
}

/** Focuses a menubar trigger (a menuitem in the menubar), with its menu open or closed. */
function focusMenubarTrigger(menuOpen: boolean): HTMLElement {
  const menubar = document.createElement('div');
  menubar.setAttribute('role', 'menubar');
  const trigger = document.createElement('button');
  trigger.setAttribute('role', 'menuitem');
  trigger.setAttribute('aria-expanded', String(menuOpen));
  menubar.appendChild(trigger);
  document.body.appendChild(menubar);
  trigger.focus();
  return menubar;
}

const CONTROL_ROLES = [
  'menu', 'menubar', 'menuitem', 'dialog', 'alertdialog', 'listbox', 'combobox',
  'checkbox', 'switch', 'radio', 'slider', 'textbox', 'spinbutton',
];

describe('useCanvasKeyboard — bare keys and form controls', () => {
  const deleteSelection = vi.fn();
  const clearSelection = vi.fn();
  const clearHighlight = vi.fn();
  const undo = vi.fn();
  const openPalette = vi.fn();
  const onGoUp = vi.fn();
  let releaseCommands: () => void;

  beforeEach(() => {
    for (const fn of [deleteSelection, clearSelection, clearHighlight, undo, openPalette, onGoUp]) fn.mockReset();
    session.tool.setState({ mode: 'select' });
    session.canvas.setState({
      deleteSelection,
      clearSelection,
      clearHighlight,
      selectedNodeIds: new Set(['node-1']),
      selectedEdgeKeys: new Set(),
    } as never);
    session.history.setState({ undo } as never);
    releaseCommands = registerCanvasCommands(session.view, openPalette);
    renderHook(() => useCanvasKeyboard({ onGoUp }), { wrapper: wrapperFor(session) });
  });

  afterEach(() => {
    releaseCommands();
    cleanup();
    document.body.innerHTML = '';
  });

  /** Nothing on the canvas reacted to the keys pressed. */
  function expectCanvasUntouched(label: string) {
    expect(session.tool.getState().mode, label).toBe('select');
    expect(deleteSelection, label).not.toHaveBeenCalled();
    expect(openPalette, label).not.toHaveBeenCalled();
    expect(clearHighlight, label).not.toHaveBeenCalled();
    expect(clearSelection, label).not.toHaveBeenCalled();
    expect(onGoUp, label).not.toHaveBeenCalled();
  }

  it('H switches to Pan and V back to Select', () => {
    press('h');
    expect(session.tool.getState().mode).toBe('pan');
    press('v');
    expect(session.tool.getState().mode).toBe('select');
  });

  it('ignores V and H with Shift or a modifier', () => {
    press('h', { shiftKey: true });
    expect(session.tool.getState().mode).toBe('select');
    press('h', { metaKey: true });
    expect(session.tool.getState().mode).toBe('select');
  });

  it('skips every bare-key shortcut while focus is in any form control', () => {
    for (const kind of ['input', 'textarea', 'select', 'contenteditable'] as const) {
      const el = focusControl(kind);
      for (const key of ['n', 'v', 'h', 'Delete', 'Backspace', 'Escape']) press(key);
      expectCanvasUntouched(kind);
      el.remove();
    }
  });

  it('skips every bare-key shortcut while focus is inside a menu, a dialog or an ARIA control', () => {
    for (const role of CONTROL_ROLES) {
      const el = focusInRole(role);
      for (const key of ['n', 'v', 'h', 'Delete', 'Backspace', 'Escape']) press(key);
      expectCanvasUntouched(role);
      el.remove();
    }
  });

  it('gives keys back to the canvas once a menubar menu closes and focus stays on its trigger', () => {
    const open = focusMenubarTrigger(true);
    for (const key of ['h', 'Delete']) press(key);
    expectCanvasUntouched('menu open');
    open.remove();

    focusMenubarTrigger(false);
    press('h');
    expect(session.tool.getState().mode).toBe('pan');
    press('Delete');
    expect(deleteSelection).toHaveBeenCalledTimes(1);
  });

  it('keeps canvas keys working while a clicked tab has focus', () => {
    // Clicking a detail-panel tab leaves focus on it; H, V and Delete must still drive the canvas.
    focusInRole('tablist').querySelector('button')!.setAttribute('role', 'tab');
    press('h');
    expect(session.tool.getState().mode).toBe('pan');
    press('Delete');
    expect(deleteSelection).toHaveBeenCalledTimes(1);
  });

  it('skips Delete, Backspace and Escape from a form control even with ⌘ or Ctrl held', () => {
    for (const kind of ['select', 'input'] as const) {
      const el = focusControl(kind);
      for (const key of ['Delete', 'Backspace', 'Escape']) {
        press(key, { metaKey: true });
        press(key, { ctrlKey: true });
      }
      expectCanvasUntouched(kind);
      el.remove();
    }
    const checkbox = focusInRole('checkbox');
    for (const key of ['Delete', 'Backspace', 'Escape']) press(key, { metaKey: true });
    expectCanvasUntouched('checkbox');
    checkbox.remove();
  });

  it('ignores a key that something else already handled', () => {
    const button = document.createElement('button');
    button.addEventListener('keydown', (e) => e.preventDefault());
    document.body.appendChild(button);
    button.focus();
    for (const key of ['h', 'Delete', 'Escape']) press(key);
    expectCanvasUntouched('handled');
  });

  it('still deletes with Delete when focus is not in a form control', () => {
    press('Delete');
    expect(deleteSelection).toHaveBeenCalledTimes(1);
  });

  it('on the canvas, ⌘⌫ and Ctrl+⌫ still delete and ⌘Esc still clears the selection', () => {
    press('Backspace', { metaKey: true });
    press('Backspace', { ctrlKey: true });
    expect(deleteSelection).toHaveBeenCalledTimes(2);
    press('Escape', { metaKey: true });
    expect(clearSelection).toHaveBeenCalledTimes(1);
  });

  it('Escape on the canvas clears the selection, then goes up a level', () => {
    press('Escape');
    expect(clearSelection).toHaveBeenCalledTimes(1);
    session.canvas.setState({ selectedNodeIds: new Set() } as never);
    press('Escape');
    expect(onGoUp).toHaveBeenCalledTimes(1);
  });

  it('lets ⌘ shortcuts through from a select or an ARIA control, but not from a text field', () => {
    const select = focusControl('select');
    press('z', { metaKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
    select.remove();

    const checkbox = focusInRole('checkbox');
    press('z', { metaKey: true });
    expect(undo).toHaveBeenCalledTimes(2);
    checkbox.remove();

    focusControl('input');
    press('z', { metaKey: true });
    expect(undo).toHaveBeenCalledTimes(2);
  });
});
