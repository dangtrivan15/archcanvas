import { describe, it, expect } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import { SessionProvider, useSession, type Session } from '@/session';
import { useToolStore } from '@/store/toolStore';
import { useNodeSizeStore } from '@/store/nodeSizeStore';
import { useBaseStore } from '@/store/baseStore';
import { useCanvasStore } from '@/store/canvasStore';
import { useClipboardStore } from '@/store/clipboardStore';
import { useDiffStore } from '@/store/diffStore';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import { useFileStore } from '@/store/fileStore';
import { useGraphStore } from '@/store/graphStore';
import { useHistoryStore } from '@/store/historyStore';
import { useNavigationStore } from '@/store/navigationStore';
import { usePinActionStore } from '@/store/pinActionStore';
import { usePlacementStore } from '@/store/placementStore';
import { useRegistryStore } from '@/store/registryStore';
import { useValidationStore } from '@/store/validationStore';
import { useZoneDialogStore } from '@/store/zoneDialogStore';
import { createTestSession, wrapperFor } from '../../helpers/session';

describe('sessionStore hook', () => {
  it('each of the 16 store hooks reads its slot on the session in context', () => {
    const hooks = {
      base: useBaseStore, canvas: useCanvasStore, clipboard: useClipboardStore, diff: useDiffStore,
      diskSync: useDiskSyncStore, file: useFileStore, graph: useGraphStore, history: useHistoryStore,
      navigation: useNavigationStore, nodeSize: useNodeSizeStore, pinAction: usePinActionStore,
      placement: usePlacementStore, types: useRegistryStore, tool: useToolStore,
      validation: useValidationStore, zoneDialog: useZoneDialogStore,
    };
    expect(Object.keys(hooks)).toHaveLength(16);
    const a = createTestSession();
    const b = createTestSession();
    b.tool.getState().setMode('pan');

    for (const [key, hook] of Object.entries(hooks)) {
      const slot = key as keyof typeof hooks;
      const { result } = renderHook(() => (hook as () => unknown)(), { wrapper: wrapperFor(b) });
      expect(result.current, key).toBe(b[slot].getState());
      expect(result.current, key).not.toBe(a[slot].getState());
    }
    const { result } = renderHook(() => useToolStore((t) => t.mode), { wrapper: wrapperFor(b) });
    expect(result.current).toBe('pan');
    expect(a.tool.getState().mode).toBe('select');
  });

  it('a hook under a provider reads that session, and a write to another session renders nothing', () => {
    let renders = 0;
    function Mode() {
      renders += 1;
      return <span data-testid="mode">{useToolStore((t) => t.mode)}</span>;
    }
    const other = createTestSession();
    const s = createTestSession();
    other.tool.getState().setMode('pan');

    render(
      <SessionProvider session={s}>
        <Mode />
      </SessionProvider>,
    );
    expect(screen.getByTestId('mode').textContent).toBe('select');

    act(() => s.tool.getState().setMode('pan'));
    expect(screen.getByTestId('mode').textContent).toBe('pan');

    const rendered = renders;
    act(() => other.tool.getState().setMode('select'));
    expect(screen.getByTestId('mode').textContent).toBe('pan');
    expect(renders).toBe(rendered);
  });

  it('useSession() under a provider returns that session', () => {
    let seen: Session | undefined;
    function Probe() {
      seen = useSession();
      return null;
    }
    const s = createTestSession();

    render(
      <SessionProvider session={s}>
        <Probe />
      </SessionProvider>,
    );

    expect(seen).toBe(s);
  });
});

describe('outside a SessionProvider', () => {
  it('a store hook throws, naming SessionProvider', () => {
    function Probe() {
      return <span>{useToolStore((t) => t.mode)}</span>;
    }
    expect(() => render(<Probe />)).toThrow(/SessionProvider/);
  });

  it('useSession() throws, naming SessionProvider', () => {
    function Probe() {
      useSession();
      return null;
    }
    expect(() => render(<Probe />)).toThrow(/SessionProvider/);
  });
});
