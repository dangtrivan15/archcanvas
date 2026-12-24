import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import { useCanvasKeyboard } from '@/components/canvas/hooks/useCanvasKeyboard';
import { useAppKeyboard } from '@/components/hooks/useAppKeyboard';
import { websiteFeatures } from '@/website/features';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource } from '@/platform/projectSource';
import { createTestSession, wrapperFor } from '../../helpers/session';
import { registerCanvasCommands, type CanvasCommand, type Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const press = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

const EDIT_KEYS: [string, KeyboardEventInit][] = [
  ['Delete', { key: 'Delete' }],
  ['Backspace', { key: 'Backspace' }],
  ['⌘X', { key: 'x', metaKey: true }],
  ['⌘V', { key: 'v', metaKey: true }],
  ['⌘D', { key: 'd', metaKey: true }],
  ['⌘Z', { key: 'z', metaKey: true }],
  ['⇧⌘Z', { key: 'z', metaKey: true, shiftKey: true }],
  ['N', { key: 'n' }],
  ['Shift+N', { key: 'N', shiftKey: true }],
  ['⇧⌘L', { key: 'L', metaKey: true, shiftKey: true }],
];

let spies: ReturnType<typeof vi.fn>[];
let palette: Mock<(c: CanvasCommand) => void>;
let releaseCommands: () => void;
let autoLayout: () => void;
let save: ReturnType<typeof vi.fn>;

beforeEach(() => {
  const canvas = session.canvas.getState();
  const history = session.history.getState();
  spies = [
    vi.spyOn(canvas, 'deleteSelection'), vi.spyOn(canvas, 'cutSelection'), vi.spyOn(canvas, 'pasteFromClipboard'),
    vi.spyOn(canvas, 'duplicateSelection'), vi.spyOn(history, 'undo'), vi.spyOn(history, 'redo'),
  ].map((s) => s.mockImplementation(() => undefined as never)) as never;
  palette = vi.fn<(c: CanvasCommand) => void>();
  autoLayout = vi.fn() as never;
  releaseCommands = registerCanvasCommands(session.view, palette);
  save = vi.spyOn(session.file.getState(), 'save').mockImplementation(async () => undefined) as never;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  releaseCommands();
  session.file.setState({ source: null });
});

describe('edit keys', () => {
  it.each(EDIT_KEYS)('view-only: %s does nothing', (_name, init) => {
    session.file.setState({ source: snapshotSource(new InMemoryFileSystem('p'), 'p', 'x') });
    renderHook(() => useCanvasKeyboard({ onAutoLayout: autoLayout }), { wrapper: wrapperFor(session) });
    press(init);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    expect(palette).not.toHaveBeenCalled();
    expect(autoLayout).not.toHaveBeenCalled();
  });

  it('writable: the same keys still act', () => {
    // Shift+N is not an Add Node key when writable, so it isn't pressed here.
    session.file.setState({ source: memorySource(new InMemoryFileSystem('p')) });
    renderHook(() => useCanvasKeyboard({ onAutoLayout: autoLayout }), { wrapper: wrapperFor(session) });
    for (const [name, init] of EDIT_KEYS) if (name !== 'Shift+N') press(init);
    for (const s of spies) expect(s).toHaveBeenCalledTimes(s === spies[0] ? 2 : 1);
    expect(palette).toHaveBeenCalledTimes(1);
    expect(palette).toHaveBeenCalledWith({ type: 'open-palette', prefix: '+' });
    expect(autoLayout).toHaveBeenCalledTimes(1);
  });

  it('view-only keys that read stay: select tool, copy', () => {
    session.file.setState({ source: snapshotSource(new InMemoryFileSystem('p'), 'p', 'x') });
    const copy = vi.spyOn(session.canvas.getState(), 'copySelection').mockImplementation(() => undefined as never);
    renderHook(() => useCanvasKeyboard(), { wrapper: wrapperFor(session) });
    press({ key: 'c', metaKey: true });
    expect(copy).toHaveBeenCalled();
  });
});

describe('⌘S', () => {
  it('view-only: does nothing', () => {
    session.file.setState({ source: snapshotSource(new InMemoryFileSystem('p'), 'p', 'x') });
    renderHook(() => useAppKeyboard(websiteFeatures), { wrapper: wrapperFor(session) });
    press({ key: 's', metaKey: true });
    expect(save).not.toHaveBeenCalled();
  });

  it('writable: saves', () => {
    session.file.setState({ source: memorySource(new InMemoryFileSystem('p')) });
    renderHook(() => useAppKeyboard(websiteFeatures), { wrapper: wrapperFor(session) });
    press({ key: 's', metaKey: true });
    expect(save).toHaveBeenCalledTimes(1);
  });
});
