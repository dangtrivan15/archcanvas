import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { createSession, defaultSession, SessionProvider, useSession, type Session } from '@/session';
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

const SIZE = { width: 140, height: 60 };

beforeEach(() => {
  useToolStore.setState(useToolStore.getInitialState(), true);
});

describe('sessionStore statics', () => {
  it('each of the 16 store hooks reaches its slot on the default session', () => {
    const hooks = {
      base: useBaseStore, canvas: useCanvasStore, clipboard: useClipboardStore, diff: useDiffStore,
      diskSync: useDiskSyncStore, file: useFileStore, graph: useGraphStore, history: useHistoryStore,
      navigation: useNavigationStore, nodeSize: useNodeSizeStore, pinAction: usePinActionStore,
      placement: usePlacementStore, types: useRegistryStore, tool: useToolStore,
      validation: useValidationStore, zoneDialog: useZoneDialogStore,
    };
    expect(Object.keys(hooks)).toHaveLength(16);
    for (const [key, hook] of Object.entries(hooks)) {
      const slot = defaultSession()[key as keyof typeof hooks];
      expect(hook.getState(), key).toBe(slot.getState());
    }
  });

  it('statics reach the default session', () => {
    useToolStore.setState({ mode: 'pan' });
    expect(defaultSession().tool.getState().mode).toBe('pan');

    defaultSession().tool.getState().setMode('select');
    expect(useToolStore.getState().mode).toBe('select');
    expect(useToolStore.getInitialState()).toBe(defaultSession().tool.getInitialState());
  });

  it('setState with replace passes through', () => {
    const snapshot = useNodeSizeStore.getState();
    useNodeSizeStore.getState().record('c', [['n', SIZE]]);
    expect(useNodeSizeStore.getState()).not.toBe(snapshot);

    useNodeSizeStore.setState(snapshot, true);

    expect(useNodeSizeStore.getState()).toBe(snapshot);
    expect(defaultSession().nodeSize.getState()).toBe(snapshot);
  });

  it('subscribe gets state and previous state', () => {
    const listener = vi.fn();
    const unsubscribe = useToolStore.subscribe(listener);

    defaultSession().tool.getState().setMode('pan');
    unsubscribe();
    defaultSession().tool.getState().setMode('select');

    expect(listener).toHaveBeenCalledTimes(1);
    const [state, prev] = listener.mock.calls[0];
    expect(state.mode).toBe('pan');
    expect(prev.mode).toBe('select');
  });
});

describe('sessionStore hook', () => {
  it('a hook under a provider reads that session and ignores the default', () => {
    let renders = 0;
    function Mode() {
      renders += 1;
      return <span data-testid="mode">{useToolStore((t) => t.mode)}</span>;
    }
    const s = createSession();
    defaultSession().tool.getState().setMode('pan');

    render(
      <SessionProvider session={s}>
        <Mode />
      </SessionProvider>,
    );
    expect(screen.getByTestId('mode').textContent).toBe('select');

    act(() => s.tool.getState().setMode('pan'));
    expect(screen.getByTestId('mode').textContent).toBe('pan');

    const rendered = renders;
    act(() => defaultSession().tool.getState().setMode('select'));
    expect(screen.getByTestId('mode').textContent).toBe('pan');
    expect(renders).toBe(rendered);
  });

  it('useSession() under a provider returns that session', () => {
    let seen: Session | undefined;
    function Probe() {
      seen = useSession();
      return null;
    }
    const s = createSession();

    render(
      <SessionProvider session={s}>
        <Probe />
      </SessionProvider>,
    );

    expect(seen).toBe(s);
  });

  it('without a provider, hooks and useSession() use the default session', () => {
    let seen: Session | undefined;
    function Probe() {
      seen = useSession();
      return <span data-testid="mode">{useToolStore().mode}</span>;
    }

    render(<Probe />);
    expect(seen).toBe(defaultSession());
    expect(screen.getByTestId('mode').textContent).toBe('select');

    act(() => defaultSession().tool.getState().setMode('pan'));
    expect(screen.getByTestId('mode').textContent).toBe('pan');
  });
});
