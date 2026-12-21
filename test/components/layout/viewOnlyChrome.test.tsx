import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LeftToolbar } from '@/components/layout/LeftToolbar';
import { TopMenubar } from '@/components/layout/TopMenubar';
import { ViewOnlyChip } from '@/components/layout/ViewOnlyChip';
import { ContextMenu } from '@/components/shared/ContextMenu';
import { CommandPalette } from '@/components/shared/CommandPalette';
import { useFileStore } from '@/store/fileStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource } from '@/platform/projectSource';

const DETAIL = '19 Dec 2026, 14:05';

function openAs(mode: 'writable' | 'view-only') {
  const fs = new InMemoryFileSystem('p');
  useFileStore.setState({
    source: mode === 'writable' ? memorySource(fs) : snapshotSource(fs, 'p', DETAIL),
  });
}

beforeEach(() => {
  // jsdom-less layout: the toolbar and the palette only need a scroll area and a media query.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  window.HTMLElement.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  useFileStore.setState({ source: null });
});

describe('ViewOnlyChip', () => {
  it('renders nothing when the project is writable', () => {
    openAs('writable');
    render(<ViewOnlyChip />);
    expect(screen.queryByText('View only')).toBeNull();
  });

  it('says "View only" and, on tap, what it means with the copy date', async () => {
    openAs('view-only');
    render(<ViewOnlyChip />);
    fireEvent.click(screen.getByRole('button', { name: 'View only' }));
    const detail = await screen.findAllByText(`A copy from ${DETAIL}. Changes can't be saved here.`);
    expect(detail.length).toBeGreaterThan(0);
  });

  it('follows the capabilities when they change', () => {
    openAs('view-only');
    render(<ViewOnlyChip />);
    expect(screen.getByText('View only')).toBeTruthy();
    act(() => openAs('writable'));
    expect(screen.queryByText('View only')).toBeNull();
  });
});

describe('LeftToolbar', () => {
  const EDIT = [/^Add Node/, /^Auto Layout/, /^Undo/, /^Redo/];
  const VIEW = [/^Select/, /^Pan/, /^Search/, /^Key/];

  it('writable: shows every tool', () => {
    openAs('writable');
    render(<TooltipProvider><LeftToolbar /></TooltipProvider>);
    for (const name of [...EDIT, ...VIEW]) expect(screen.getByRole('button', { name })).toBeTruthy();
  });

  it('view-only: no Add Node, Auto Layout, Undo or Redo; the view tools stay', () => {
    openAs('view-only');
    render(<TooltipProvider><LeftToolbar /></TooltipProvider>);
    for (const name of EDIT) expect(screen.queryByRole('button', { name })).toBeNull();
    for (const name of VIEW) expect(screen.getByRole('button', { name })).toBeTruthy();
  });
});

describe('TopMenubar', () => {
  /** A fresh menubar with `name` open, so one menu's items never hide another's. */
  function withMenuOpen(name: string) {
    cleanup();
    render(<TopMenubar />);
    fireEvent.keyDown(screen.getByRole('menuitem', { name }), { key: 'Enter' });
  }
  const item = (name: string | RegExp) => screen.queryByRole('menuitem', { name });

  it('writable: Save, the Edit menu, Auto Layout and Check for Updates are there', () => {
    openAs('writable');
    withMenuOpen('File');
    expect(item(/^Save/)).toBeTruthy();
    expect(item('Edit')).toBeTruthy();
    withMenuOpen('View');
    expect(item('Auto Layout')).toBeTruthy();
    withMenuOpen('Registry');
    expect(item('Check for Updates')).toBeTruthy();
  });

  it('view-only: no Save, no Edit menu, no Auto Layout, no Check for Updates; the chip shows', () => {
    openAs('view-only');
    withMenuOpen('File');
    expect(screen.getByText('View only')).toBeTruthy();
    expect(item('Edit')).toBeNull();
    expect(item(/^Export/)).toBeTruthy();
    expect(item(/^Save/)).toBeNull();
    withMenuOpen('View');
    expect(item('Fit View')).toBeTruthy();
    expect(item('Auto Layout')).toBeNull();
    withMenuOpen('Registry');
    expect(item('Browse Community Registry')).toBeTruthy();
    expect(item('Check for Updates')).toBeNull();
  });
});

describe('ContextMenu', () => {
  const noop = () => {};
  const handlers = {
    onClose: noop, onCanvasFitView: noop, onNodeEditProperties: noop, onNodeAddNote: noop,
    onNodeDelete: noop, onRefNodeDiveIn: noop, onEdgeEdit: noop, onEdgeDelete: noop,
  };
  const nodeData = { isRef: false } as never;
  const menu = (target: never) => ({ target, x: 0, y: 0 });

  it('writable: a node offers Delete', () => {
    openAs('writable');
    render(<ContextMenu {...handlers} menu={menu({ kind: 'inlineNode', nodeId: 'a', nodeData } as never)} />);
    expect(screen.getByText('Delete')).toBeTruthy();
    expect(screen.getByText('Add Note')).toBeTruthy();
  });

  it('view-only: a node, a reference node, an edge and the canvas offer view items only', () => {
    openAs('view-only');
    const { rerender } = render(<ContextMenu {...handlers} menu={menu({ kind: 'inlineNode', nodeId: 'a', nodeData } as never)} />);
    expect(screen.getByText('View Properties')).toBeTruthy();
    for (const t of ['Delete', 'Add Note', 'Edit Properties']) expect(screen.queryByText(t)).toBeNull();

    rerender(<ContextMenu {...handlers} menu={menu({ kind: 'refNode', nodeId: 'a', nodeData } as never)} />);
    expect(screen.getByText('Dive In')).toBeTruthy();
    expect(screen.queryByText('Delete')).toBeNull();

    rerender(<ContextMenu {...handlers} menu={menu({ kind: 'edge', edgeData: {} } as never)} />);
    expect(screen.queryByText('Delete')).toBeNull();

    rerender(<ContextMenu {...handlers} menu={menu({ kind: 'canvas' } as never)} />);
    expect(screen.getByText('Fit View')).toBeTruthy();
    for (const t of ['Add Node...', 'Create Subsystem...', 'Auto Layout']) expect(screen.queryByText(t)).toBeNull();
  });
});

describe('CommandPalette', () => {
  const EDIT = ['Save', 'New from Template…', 'Undo', 'Redo', 'Delete Selection', 'Create Subsystem...', 'Auto Layout'];
  const VIEW = ['Open…', 'Export…', 'Fit View', 'Select All', 'Appearance…'];

  function paletteOptions() {
    return screen.getAllByRole('option').map((o) => o.textContent ?? '');
  }
  const has = (options: string[], title: string) => options.some((o) => o.startsWith(title));

  it('writable: lists the edit commands', () => {
    openAs('writable');
    render(<CommandPalette open onClose={() => {}} />);
    const options = paletteOptions();
    for (const t of [...EDIT, ...VIEW]) expect(has(options, t), t).toBe(true);
  });

  it('view-only: no edit commands, the view commands stay', () => {
    openAs('view-only');
    render(<CommandPalette open onClose={() => {}} />);
    const options = paletteOptions();
    for (const t of EDIT) expect(has(options, t), t).toBe(false);
    for (const t of VIEW) expect(has(options, t), t).toBe(true);
  });

  it('view-only: the "+" prefix offers no node types and the subsystem picker is empty', () => {
    openAs('view-only');
    const { unmount } = render(<CommandPalette open onClose={() => {}} initialInput="+" />);
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    unmount();
    render(<CommandPalette open onClose={() => {}} mode="subsystem" />);
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  it('view-only: node types are not offered when searching either', () => {
    openAs('view-only');
    render(<CommandPalette open onClose={() => {}} />);
    expect(screen.queryAllByRole('option').some((o) => o.getAttribute('data-value')?.startsWith('nodetype:'))).toBe(false);
  });
});
