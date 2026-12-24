import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { screen, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { TopMenubar } from '@/components/layout/TopMenubar';
import { CommandPalette } from '@/components/shared/CommandPalette';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import { NO_FEATURES, useFeatures, type WorkbenchFeatures } from '@/workbench/features';
import { createTestSession, renderInSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
  session.file.setState({ source: memorySource(new InMemoryFileSystem('p')) });
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  window.HTMLElement.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  session.file.setState({ source: null });
});

function openFileMenu(features?: WorkbenchFeatures) {
  renderInSession(<TopMenubar />, session, { features });
  fireEvent.keyDown(screen.getByRole('menuitem', { name: 'File' }), { key: 'Enter' });
}

/** The open File menu's entries in order: item names and "—" for each separator. */
function fileMenuEntries(): string[] {
  const menu = screen.getByRole('menu');
  return [...menu.children].map((el) => (el.getAttribute('role') === 'separator' ? '—' : (el.textContent ?? '')));
}

function paletteTitles(): string[] {
  return screen.getAllByRole('option').map((o) => o.textContent ?? '');
}
const has = (options: string[], title: string) => options.some((o) => o.startsWith(title));

describe('useFeatures', () => {
  it('(a) is NO_FEATURES with no provider', () => {
    const { result } = renderHook(() => useFeatures());
    expect(result.current).toBe(NO_FEATURES);
    expect(result.current).toEqual({});
  });
});

describe('TopMenubar and the features', () => {
  it('(b) with no features, File holds Export… only, with no separator', () => {
    openFileMenu({});
    expect(fileMenuEntries()).toEqual(['Export… ⇧⌘E']);
    expect(screen.queryByRole('menuitem', { name: /^Open…/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Open Recent' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /^Save/ })).toBeNull();
  });

  it("(c) with the website's features and a writable project, File is Open…, Open Recent, Save, Export… as today", () => {
    openFileMenu();
    expect(fileMenuEntries()).toEqual(['Open… ⌘O', 'Open Recent', '—', 'Save ⌘S', '—', 'Export… ⇧⌘E']);
  });
});

describe('the palette and the features', () => {
  it('(d) with no features, it lacks Open…, Save and New from Template…', () => {
    renderInSession(<CommandPalette open onClose={() => {}} />, session, { features: {} });
    const options = paletteTitles();
    for (const t of ['Open…', 'Save', 'New from Template…']) expect(has(options, t), t).toBe(false);
    expect(has(options, 'Export…')).toBe(true);
  });

  it("(d) with the website's features, it has all three", () => {
    renderInSession(<CommandPalette open onClose={() => {}} />, session);
    const options = paletteTitles();
    for (const t of ['Open…', 'Save', 'New from Template…']) expect(has(options, t), t).toBe(true);
  });
});
