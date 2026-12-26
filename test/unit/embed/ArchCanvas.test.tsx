import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { Activity, Component, StrictMode, Suspense, createRef, useCallback, useEffect, useRef, useSyncExternalStore, type ReactElement, type ReactNode, type RefObject } from 'react';
import { stringify } from 'yaml';

// All five call through. The sessions, guests and box roots the component makes are read to see a load settle and
// what was disposed; applyTokens and the workbench's renders are counted.
vi.mock('react-dom/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('react-dom/client')>();
  return { ...real, createRoot: vi.fn(real.createRoot) };
});
vi.mock('@/session', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/session')>();
  return { ...real, createSession: vi.fn(real.createSession) };
});
vi.mock('@/guest', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/guest')>();
  return { ...real, createEmbedGuest: vi.fn(real.createEmbedGuest) };
});
vi.mock('@/core/theme/applyTheme', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/core/theme/applyTheme')>();
  return { ...real, applyTokens: vi.fn(real.applyTokens) };
});
vi.mock('@/workbench/Workbench', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/workbench/Workbench')>();
  return { ...real, Workbench: vi.fn(real.Workbench) };
});

import { createRoot, type Container } from 'react-dom/client';
import { ArchCanvas, type ArchCanvasEvent, type ArchCanvasHandle, type ArchCanvasProps, type ProjectFile } from '@/embed';
import { createSession, useSession, type Session } from '@/session';
import { createEmbedGuest, useGuest, type Guest } from '@/guest';
import { FONT_FACES } from '@/lib/fonts';
import { derivePalette } from '@/core/theme/derive';
import { applyTokens } from '@/core/theme/applyTheme';
import { Workbench } from '@/workbench/Workbench';
import { DEFAULT_SETTINGS } from '@/settings/port';
import { useUiStore } from '@/store/uiStore';
import { useThemeStore } from '@/store/themeStore';

const ONE_PER_PAGE = 'Only one ArchCanvas per page in this version';
const WAIT = { timeout: 5000 };

// A root canvas and a child canvas (the Phase 4 controller tests' shop, cut down): `orders:api` is a real address
// one level down. V2 adds a node of an unknown type, which `issues` names.
const y = (d: unknown) => stringify(d);
const svc = (id: string, type = 'compute/service') => ({ id, type });
const main = (nodes: unknown[]) =>
  y({ apiVersion: 'archcanvas/v1', project: { name: 'Shop' }, nodes, edges: [{ from: { node: 'web' }, to: { node: 'db' } }] });
const ORDERS: ProjectFile = { path: 'archcanvas/orders.yaml', content: y({ id: 'orders', type: 'compute/service', nodes: [svc('api')] }) };
const V1: ProjectFile[] = [
  { path: 'archcanvas/main.yaml', content: main([svc('web'), svc('db'), { id: 'orders', ref: 'orders.yaml' }]) },
  ORDERS,
];
const V2: ProjectFile[] = [
  { path: 'archcanvas/main.yaml', content: main([svc('web'), svc('db'), svc('mystery', 'nowhere/mystery'), { id: 'orders', ref: 'orders.yaml' }]) },
  ORDERS,
];
/** A copy with no project in it: the session's open fails, and the controller sends `load-failed`. */
const EMPTY: ProjectFile[] = [{ path: 'archcanvas/main.yaml', content: '' }];

type Props = Partial<ArchCanvasProps> & { ref?: RefObject<ArchCanvasHandle | null> };

/** One box, as a host renders it. `events` is everything the host heard; `rerender` takes new props. */
function mount(props: Props = {}, { strict = false } = {}) {
  const events: ArchCanvasEvent[] = [];
  const onEvent = props.onEvent ?? ((e: ArchCanvasEvent) => void events.push(e));
  const ui = (p: Props): ReactElement => {
    const el = <ArchCanvas contractVersion={1} mode="view" files={V1} onEvent={onEvent} {...p} />;
    return strict ? <StrictMode>{el}</StrictMode> : el;
  };
  const result = render(ui(props));
  const host = result.container.firstElementChild as HTMLElement;
  return {
    ...result,
    events,
    host,
    rerender: (p: Props) => result.rerender(ui(p)),
  };
}

const shadowOf = (host: HTMLElement) => host.shadowRoot!;
const boxOf = (host: HTMLElement) => shadowOf(host).querySelector<HTMLElement>('.ac-root')!;
const types = (events: ArchCanvasEvent[]) => events.map((e) => e.type);
const ofType = <T extends ArchCanvasEvent['type']>(events: ArchCanvasEvent[], type: T) =>
  events.filter((e): e is Extract<ArchCanvasEvent, { type: T }> => e.type === type);
const canvasIn = (host: HTMLElement) => shadowOf(host).querySelector('[data-testid="main-canvas"]');
const sessions = () => vi.mocked(createSession).mock.results.map((r) => r.value as Session);
/** Each guest the component made, in order, and whether it was disposed. */
let guests: { guest: Guest; disposed: boolean }[];
/** Each React root made on a container in a shadow root (the box's own), in order: its renders, and whether it unmounted. */
let boxRoots: { container: Container; renders: number; unmounted: boolean }[];
const liveRoots = () => boxRoots.filter((r) => !r.unmounted);
/** Runs what the box left for a microtask after its unmount (its root's unmount and what goes with it), inside act. */
const afterUnmount = () => act(async () => {});
/** Lets every load, base and issues run still going finish. */
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 50)));

/** Waits for the first copy's state events: `issues` is the last of them. */
async function shown(events: ArchCanvasEvent[]) {
  await waitFor(() => expect(types(events)).toContain('issues'), WAIT);
}

function press(el: Element, key: string, init: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true, ...init }));
  });
}

const htmlState = () => ({
  attributes: [...document.documentElement.attributes].map((a) => `${a.name}=${a.value}`),
  style: document.documentElement.style.cssText,
});
/** The page before this file's first mount: a box that wrote to it would leave it changed for every later test. */
const PAGE_BEFORE = { html: htmlState(), body: [...document.body.children] };

const initialUi = useUiStore.getState();
const initialTheme = useThemeStore.getState();
beforeEach(async () => {
  vi.mocked(createSession).mockClear();
  vi.mocked(applyTokens).mockClear();
  const { createEmbedGuest: real } = await vi.importActual<typeof import('@/guest')>('@/guest');
  guests = [];
  vi.mocked(createEmbedGuest).mockImplementation((parts) => {
    const made = real(parts);
    const guest = { ...made, dispose: () => { seen.disposed = true; made.dispose(); } };
    const seen = { guest, disposed: false };
    guests.push(seen);
    return guest;
  });
  const { createRoot: realCreateRoot } = await vi.importActual<typeof import('react-dom/client')>('react-dom/client');
  boxRoots = [];
  vi.mocked(createRoot).mockImplementation((container, options) => {
    const root = realCreateRoot(container, options);
    if (!(container.getRootNode() instanceof ShadowRoot)) return root;
    const seen = { container, renders: 0, unmounted: false };
    boxRoots.push(seen);
    return {
      render: (children) => {
        seen.renders++;
        root.render(children);
      },
      unmount: () => {
        seen.unmounted = true;
        root.unmount();
      },
    };
  });
  useUiStore.setState(initialUi, true);
  useThemeStore.setState(initialTheme, true);
});
afterEach(async () => {
  cleanup();
  await afterUnmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'fonts');
  useUiStore.setState(initialUi, true);
  useThemeStore.setState(initialTheme, true);
});

describe('the sheet and the claim', () => {
  it('importing the component builds no sheet and claims nothing', async () => {
    const built = vi.spyOn(CSSStyleSheet.prototype, 'replaceSync');
    vi.resetModules();
    await import('@/embed/ArchCanvas');
    const { claimPage } = await import('@/embed/page');
    expect(built).not.toHaveBeenCalled();
    const release = claimPage();
    expect(release).toBeTypeOf('function');
    release!();
  });

  it('a mount builds the sheet only when the page has none, and every box after it adopts the same one', async () => {
    const built = vi.spyOn(CSSStyleSheet.prototype, 'replaceSync');
    const first = mount();
    const sheet = shadowOf(first.host).adoptedStyleSheets[0];
    expect(built.mock.calls.length).toBeLessThanOrEqual(1);
    first.unmount();
    const second = mount();
    expect(shadowOf(second.host).adoptedStyleSheets[0]).toBe(sheet);
    const card = mount();
    expect(shadowOf(card.host).adoptedStyleSheets[0]).toBe(sheet);
    expect(built.mock.calls.length).toBeLessThanOrEqual(1);
    await shown(second.events);
  });
});

describe('(a) mount', () => {
  it('puts .ac-root behind an open shadow root with one sheet, draws the workbench there, and sends ready, navigate, selection, issues', async () => {
    const bodyBefore = [...document.body.children];
    const { events, host, container } = mount();

    const root = shadowOf(host);
    expect(root).not.toBeNull();
    expect(root.mode).toBe('open');
    expect(root.adoptedStyleSheets).toHaveLength(1);
    expect([...root.children].map((c) => c.className)).toEqual(['ac-root']);
    const box = boxOf(host);
    expect(box.dataset.mode).toBe('light');
    const [app, popups] = [...box.children] as HTMLElement[];
    expect(box.children).toHaveLength(2);
    expect(app.className).toBe('h-full');
    expect(popups.className).toBe('');
    // The layout sizing is the box's own, and the box's width is watched: happy-dom's box has none, so it is
    // narrower than the breakpoint and the details panel opens over the canvas.
    expect(box.style.getPropertyValue('--toolbar-button-size')).toBe('36px');
    expect(useUiStore.getState().rightPanelOverlay).toBe(true);
    expect(host.childNodes).toHaveLength(0);

    await shown(events);
    expect(types(events)).toEqual(['ready', 'navigate', 'selection', 'issues']);
    expect(app.querySelector('[role="menubar"]')).not.toBeNull();
    expect(app.querySelector('[data-testid="main-canvas"]')).not.toBeNull();
    // Nothing went into the page's body beside the host element.
    expect([...document.body.children].filter((c) => c !== container)).toEqual(bodyBefore);
    expect([...container.children]).toEqual([host]);
  });
});

describe('(b) ready means shown', () => {
  it('in the host\'s ready handler the canvas is in the shadow root and the handle acts', async () => {
    const ref = createRef<ArchCanvasHandle>();
    const events: ArchCanvasEvent[] = [];
    let atReady: { canvas: boolean; revealed: boolean } | undefined;
    const { host } = mount({
      ref,
      onEvent: (e) => {
        events.push(e);
        if (e.type === 'ready') atReady = { canvas: canvasIn(host) !== null, revealed: ref.current!.reveal('orders:api') };
      },
    });
    await waitFor(() => expect(atReady).toBeDefined(), WAIT);
    expect(atReady).toEqual({ canvas: true, revealed: true });
    await shown(events);
    expect(ofType(events, 'navigate').at(-1)).toEqual({ type: 'navigate', canvas: 'orders', path: ['main', 'orders'] });
    expect(ofType(events, 'selection').at(-1)).toEqual({ type: 'selection', nodes: ['orders:api'], edges: [] });
  });
});

describe('(b) only errors reach the host before the canvas is shown', () => {
  it('a save made while the copy loads is sent once the canvas has mounted; events after that pass at once', async () => {
    const events: ArchCanvasEvent[] = [];
    let canvasAtFirst: boolean | undefined;
    const { host } = mount({
      onEvent: (e) => {
        if (events.length === 0) canvasAtFirst = canvasIn(host) !== null;
        events.push(e);
      },
    });
    // The status bar's toggle while nothing is drawn yet: a settings save.
    press(boxOf(host), 'j', { metaKey: true });
    expect(useUiStore.getState().showStatusBar).toBe(false);
    expect(events).toEqual([]);

    await shown(events);
    expect(canvasAtFirst).toBe(true);
    expect(types(events)).toEqual(['settings', 'ready', 'navigate', 'selection', 'issues']);
    press(boxOf(host), 'j', { metaKey: true });
    expect(ofType(events, 'settings').map((e) => e.settings.showStatusBar)).toEqual([false, true]);
  });

  it('what the host causes while the held events go out reaches it after them, so its last word is the latest', async () => {
    const events: ArchCanvasEvent[] = [];
    let answered = false;
    const { host } = mount({
      onEvent: (e) => {
        events.push(e);
        if (e.type === 'settings' && !answered) {
          answered = true;
          press(boxOf(host), 'j', { metaKey: true });
        }
      },
    });
    press(boxOf(host), 'j', { metaKey: true });
    press(boxOf(host), 'j', { metaKey: true });
    expect(events).toEqual([]);
    await shown(events);
    expect(useUiStore.getState().showStatusBar).toBe(false);
    expect(ofType(events, 'settings').map((e) => e.settings.showStatusBar)).toEqual([false, true, false]);
  });
});

describe('(c) an early setFiles', () => {
  /** Calls `setFiles(V2)` from an effect: the host's own, which runs after the box's, or an earlier sibling's, which runs before it. */
  function SetFilesOnMount({ handle }: { handle: RefObject<ArchCanvasHandle | null> }) {
    useEffect(() => handle.current!.setFiles(V2), [handle]);
    return null;
  }
  function OwnEffectHost({ onEvent }: { onEvent: (e: ArchCanvasEvent) => void }) {
    const ref = useRef<ArchCanvasHandle>(null);
    useEffect(() => ref.current!.setFiles(V2), []);
    return <ArchCanvas ref={ref} contractVersion={1} mode="view" files={V1} onEvent={onEvent} />;
  }
  function SiblingEffectHost({ onEvent }: { onEvent: (e: ArchCanvasEvent) => void }) {
    const ref = useRef<ArchCanvasHandle>(null);
    return (
      <>
        <SetFilesOnMount handle={ref} />
        <ArchCanvas ref={ref} contractVersion={1} mode="view" files={V1} onEvent={onEvent} />
      </>
    );
  }

  /** Calls `setFiles(V2)` the moment the handle reaches its callback ref. */
  function CallbackRefHost({ onEvent }: { onEvent: (e: ArchCanvasEvent) => void }) {
    const handed = useRef(false);
    const keep = useCallback((handle: ArchCanvasHandle | null) => {
      if (handle && !handed.current) {
        handed.current = true;
        handle.setFiles(V2);
      }
    }, []);
    return <ArchCanvas ref={keep} contractVersion={1} mode="view" files={V1} onEvent={onEvent} />;
  }

  it.each([
    ['in its own effect', OwnEffectHost],
    ['in an earlier sibling\'s effect', SiblingEffectHost],
    ['in its callback ref, at once', CallbackRefHost],
  ])('a host handing v2 %s gets v2 shown', async (_, Host) => {
    const events: ArchCanvasEvent[] = [];
    render(<Host onEvent={(e) => void events.push(e)} />);
    await shown(events);
    await settle();
    const issues = ofType(events, 'issues');
    expect(issues).toHaveLength(1);
    expect(issues[0].findings.some((f) => f.address === 'main:mystery')).toBe(true);
    expect(sessions().at(-1)!.file.getState().getCanvas('__root__')?.data.nodes?.map((n) => n.id)).toContain('mystery');
  });
});

describe('the page', () => {
  it('a box adds the fonts at its first mount, no box after it adds them again, and they stay in document.fonts once it is gone', async () => {
    const held = new Set<{ family: string }>();
    vi.stubGlobal('FontFace', class { constructor(public family: string) {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { add: (face: { family: string }) => void held.add(face), delete: (face: { family: string }) => held.delete(face) } });
    const first = mount();
    expect(held.size).toBe(3);
    first.unmount();
    // The box's own teardown runs in a microtask: it has run by now, and the faces are all still held.
    await afterUnmount();
    expect([...held].map((face) => face.family).sort()).toEqual(FONT_FACES.map((face) => face.family).sort());
    const next = mount();
    expect(held.size).toBe(3);
    await shown(next.events);
  });

  it('a link the workbench opens goes to the host as openExternal', async () => {
    const { events } = mount();
    await shown(events);
    act(() => guests.at(-1)!.guest.openExternal('https://example.com/a'));
    expect(events.at(-1)).toEqual({ type: 'openExternal', url: 'https://example.com/a' });
  });
});

describe('prop updates', () => {
  it('a new files prop is shown, an equal new array is not a new copy, and a change to edit is refused', async () => {
    const { events, rerender } = mount();
    await shown(events);
    rerender({ files: V2 });
    await waitFor(() => expect(ofType(events, 'issues')).toHaveLength(2), WAIT);
    expect(ofType(events, 'issues')[1].findings.some((f) => f.address === 'main:mystery')).toBe(true);

    rerender({ files: [...V2] });
    rerender({ files: [...V2], mode: 'edit' });
    await settle();
    expect(ofType(events, 'issues')).toHaveLength(2);
    expect(ofType(events, 'error')).toEqual([{ type: 'error', code: 'mode-unsupported', message: expect.any(String), fatal: false }]);
  });
});

describe('a host re-render', () => {
  it('with the same props, or an equal new theme, does not re-render the workbench, nor render the box\'s root again', async () => {
    const { events, rerender } = mount({ theme: { mode: 'dark' } });
    await shown(events);
    await settle();
    const renders = vi.mocked(Workbench).mock.calls.length;
    expect(renders).toBeGreaterThan(0);
    expect(boxRoots).toHaveLength(1);
    const rootRenders = boxRoots[0].renders;
    rerender({ theme: { mode: 'dark' } });
    rerender({ theme: { mode: 'dark' } });
    await settle();
    expect(vi.mocked(Workbench).mock.calls.length).toBe(renders);
    expect(boxRoots[0].renders).toBe(rootRenders);
  });
});

describe('(d) one box per page', () => {
  it('a second box whose host onEvent throws on one-per-page still shows the message, and the host tree survives', async () => {
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    const first = mount();
    await shown(first.events);
    const hostError = new Error('the host broke on one-per-page');
    const caught: unknown[] = [];
    const { container } = render(
      <Boundary onCatch={(error) => void caught.push(error)}>
        <div data-testid="sibling" />
        <ArchCanvas
          contractVersion={1}
          mode="view"
          files={V1}
          onEvent={() => {
            throw hostError;
          }}
        />
      </Boundary>,
    );
    const host = container.querySelector('[data-testid="sibling"]')!.nextElementSibling as HTMLElement;
    await settle();
    expect(caught).toEqual([]);
    expect(container.querySelector('[data-testid="sibling"]')).not.toBeNull();
    expect(shadowOf(host).querySelector('[role="alert"]')?.textContent).toBe(ONE_PER_PAGE);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(hostError);
  });

  it('a second box shows the message and sends one fatal one-per-page; the first is unaffected; a box after the first works', async () => {
    const first = mount();
    await shown(first.events);
    // A setting of the first box's, which a second box must not reset.
    press(boxOf(first.host), 'j', { metaKey: true });
    expect(useUiStore.getState().showStatusBar).toBe(false);
    const heard = first.events.length;

    const second = mount();
    expect(second.events).toEqual([{ type: 'error', code: 'one-per-page', message: ONE_PER_PAGE, fatal: true }]);
    const card = shadowOf(second.host).querySelector('[role="alert"]');
    expect(card?.textContent).toBe(ONE_PER_PAGE);
    expect(boxOf(second.host).dataset.mode).toBe('light');
    expect(shadowOf(second.host).querySelector('[role="menubar"]')).toBeNull();
    // One sheet for the page.
    expect(shadowOf(second.host).adoptedStyleSheets[0]).toBe(shadowOf(first.host).adoptedStyleSheets[0]);
    await settle();
    expect(second.events).toHaveLength(1);
    expect(sessions()).toHaveLength(1);

    expect(first.events).toHaveLength(heard);
    expect(canvasIn(first.host)).not.toBeNull();
    expect(useUiStore.getState().showStatusBar).toBe(false);
    expect(shadowOf(first.host).querySelector('[data-testid="status-bar"]')).toBeNull();

    first.unmount();
    const third = mount();
    await shown(third.events);
    expect(types(third.events)).toEqual(['ready', 'navigate', 'selection', 'issues']);
    expect(canvasIn(third.host)).not.toBeNull();
  });

  it('the message is drawn in the theme the second box is given, and follows it, reporting nothing of it', async () => {
    const first = mount();
    await shown(first.events);
    const second = mount({ theme: { mode: 'dark' } });
    const card = boxOf(second.host);
    const dark = derivePalette({ mode: 'dark' }).tokens;
    expect(card.dataset.mode).toBe('dark');
    expect(card.style.getPropertyValue('--color-background')).toBe(dark.background);
    expect(card.style.getPropertyValue('--color-foreground')).toBe(dark.foreground);

    second.rerender({ theme: { mode: 'light', palette: { background: '#fafafa', border: 'nope' } } });
    expect(card.dataset.mode).toBe('light');
    expect(card.style.getPropertyValue('--color-background')).toBe('#fafafa');
    await settle();
    expect(second.events).toEqual([{ type: 'error', code: 'one-per-page', message: ONE_PER_PAGE, fatal: true }]);
  });
});

describe('(e) StrictMode', () => {
  it('one ready, one shadow root with one sheet, one live session and guest; the claim is released at unmount', async () => {
    const { events, host, unmount } = mount({}, { strict: true });
    await shown(events);
    await settle();
    expect(ofType(events, 'ready')).toHaveLength(1);
    expect(shadowOf(host).adoptedStyleSheets).toHaveLength(1);
    expect(shadowOf(host).querySelectorAll('.ac-root')).toHaveLength(1);
    expect(canvasIn(host)).not.toBeNull();
    // The first mount's session and guest were disposed: the guest's listeners on the page are gone (Task 3).
    expect(sessions().map((s) => s.disposed)).toEqual([true, false]);
    expect(guests.map((g) => g.disposed)).toEqual([true, false]);

    unmount();
    await afterUnmount();
    expect(sessions().every((s) => s.disposed)).toBe(true);
    expect(guests.every((g) => g.disposed)).toBe(true);
    const next = mount();
    await shown(next.events);
    expect(ofType(next.events, 'error')).toEqual([]);
    expect(canvasIn(next.host)).not.toBeNull();
  });
});

describe('(f) a contract version other than 1', () => {
  it('shows the controller\'s message, sends one contract-version, and draws no workbench', async () => {
    const { events, host } = mount({ contractVersion: 2 as never });
    await waitFor(() => expect(shadowOf(host).querySelector('[role="alert"]')).not.toBeNull(), WAIT);
    await settle();
    expect(events).toEqual([{ type: 'error', code: 'contract-version', message: 'ArchCanvas speaks contract version 1; it was given 2.', fatal: true }]);
    expect(shadowOf(host).querySelector('[role="alert"]')!.textContent).toBe((events[0] as { message: string }).message);
    expect(shadowOf(host).querySelector('[role="menubar"]')).toBeNull();
    expect(canvasIn(host)).toBeNull();
  });

  it('a copy with no project shows the load error the controller sent', async () => {
    const { events, host } = mount({ files: EMPTY });
    await waitFor(() => expect(shadowOf(host).querySelector('[role="alert"]')).not.toBeNull(), WAIT);
    const [failed] = ofType(events, 'error');
    expect(failed).toMatchObject({ code: 'load-failed', fatal: false });
    expect(shadowOf(host).querySelector('[role="alert"]')!.textContent).toBe(failed.message);
    expect(canvasIn(host)).toBeNull();
  });
});

describe('(g) theme', () => {
  it('derives the host palette onto .ac-root, re-applies only a different theme, and reports bad colours and low contrast', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ours = () => warn.mock.calls.map((c) => String(c[0])).filter((m) => m.startsWith('ArchCanvas:'));
    const badColour = (events: ArchCanvasEvent[]) => ofType(events, 'error').filter((e) => e.code === 'bad-colour');

    const red = { mode: 'dark', palette: { primary: '#ff0000' } } as const;
    const { events, host, rerender } = mount({ theme: { ...red } });
    const box = boxOf(host);
    expect(box.dataset.mode).toBe('dark');
    expect(box.style.colorScheme).toBe('dark');
    expect(box.style.getPropertyValue('--color-primary')).toBe('#ff0000');
    await shown(events);
    const applied = vi.mocked(applyTokens).mock.calls.length;
    expect(applied).toBe(1);
    // Red on the dark card, and the built-in text on red, are given pairs below their targets.
    const redPairs = derivePalette(red).lowContrast.map((pair) => `ArchCanvas: ${pair} is below its contrast target`);
    expect(redPairs.length).toBeGreaterThan(0);
    expect(ours()).toEqual(redPairs);

    // A new object with the same content: nothing is applied or warned again.
    rerender({ theme: { mode: 'dark', palette: { primary: '#ff0000' } } });
    rerender({ theme: { mode: 'dark', palette: { primary: '#ff0000' } } });
    expect(vi.mocked(applyTokens).mock.calls.length).toBe(applied);
    expect(ours()).toEqual(redPairs);

    rerender({ theme: { mode: 'light', palette: { border: 'nope' } } });
    expect(box.dataset.mode).toBe('light');
    expect(badColour(events)).toEqual([
      { type: 'error', code: 'bad-colour', message: 'Palette colour "border" is not a colour ArchCanvas reads; using the built-in one.', fatal: false },
    ]);
    rerender({ theme: { mode: 'light', palette: { border: 'nope' } } });
    expect(badColour(events)).toHaveLength(1);

    expect(ours()).toEqual(redPairs);
    rerender({ theme: { mode: 'light', palette: { accentForeground: '#aaaaaa' } } });
    expect(ours()).toEqual([...redPairs, 'ArchCanvas: accentForeground on accent is below its contrast target']);
    rerender({ theme: { mode: 'light', palette: { accentForeground: '#aaaaaa' } } });
    expect(ours()).toHaveLength(redPairs.length + 1);
    expect(vi.mocked(applyTokens).mock.calls.length).toBe(applied + 2);
  });

  it.each<[string, unknown]>([
    ['"system"', 'system'],
    ['"Dark"', 'Dark'],
    ['missing', undefined],
  ])('a theme.mode of %s draws light and sends one non-fatal error naming theme.mode', async (_, mode) => {
    const theme = { mode, palette: { primary: '#0000ff' } } as never;
    const { events, host, rerender } = mount({ theme });
    const box = boxOf(host);
    expect(box.dataset.mode).toBe('light');
    expect(box.style.colorScheme).toBe('light');
    const light = derivePalette({ mode: 'light', palette: { primary: '#0000ff' } }).tokens;
    expect(box.style.getPropertyValue('--color-background')).toBe(light.background);
    expect(box.style.getPropertyValue('--color-primary')).toBe('#0000ff');
    await shown(events);
    rerender({ theme: { mode, palette: { primary: '#0000ff' } } as never });
    await settle();
    const errors = ofType(events, 'error');
    expect(errors).toEqual([{ type: 'error', code: 'bad-colour', message: expect.stringContaining('theme.mode'), fatal: false }]);
    expect(errors[0].message).toContain('"light"');
    expect(canvasIn(host)).not.toBeNull();
  });

  it('a bad colour in the theme a box mounts with is reported once, before ready', async () => {
    const { events } = mount({ theme: { mode: 'light', palette: { namespaces: { data: 'nope' } } } });
    await shown(events);
    expect(events[0]).toEqual({
      type: 'error', code: 'bad-colour', message: 'Palette colour "namespaces.data" is not a colour ArchCanvas reads; using the built-in one.', fatal: false,
    });
    expect(types(events)).toEqual(['error', 'ready', 'navigate', 'selection', 'issues']);
  });
});

describe('(h) settings', () => {
  it('starts from the settings given, sends each save as a settings event, and never touches storage', async () => {
    const storage = [
      ...(['getItem', 'setItem', 'removeItem'] as const).map((m) => vi.spyOn(Storage.prototype, m)),
      // The test setup's localStorage is a plain object, not a Storage.
      ...(['getItem', 'setItem', 'removeItem'] as const).map((m) => vi.spyOn(localStorage, m)),
    ];
    // happy-dom lays nothing out: the panel group has no size, and a panel ignores collapse(). A width lets it lay out.
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
    const { events, host, rerender } = mount({ settings: { leftPanelCollapsed: true, showStatusBar: false } });
    await shown(events);
    const root = shadowOf(host);
    expect(root.querySelector('[data-testid="status-bar"]')).toBeNull();
    // The stored collapse is applied to the real panel as the workbench mounts.
    expect(useUiStore.getState().leftPanelCollapsed).toBe(true);
    const toolbar = root.querySelector<HTMLElement>('#workbench-toolbar')!;
    expect(toolbar.style.flexGrow).toBe('0');
    expect(root.querySelector<HTMLElement>('#workbench-canvas')!.style.flexGrow).not.toBe('0');

    // Settings handed after mount are ignored.
    rerender({ settings: { showStatusBar: true } });
    expect(root.querySelector('[data-testid="status-bar"]')).toBeNull();

    press(boxOf(host), 'j', { metaKey: true });
    expect(root.querySelector('[data-testid="status-bar"]')).not.toBeNull();
    expect(ofType(events, 'settings')).toEqual([
      { type: 'settings', settings: { ...DEFAULT_SETTINGS, leftPanelCollapsed: true, showStatusBar: true } },
    ]);
    for (const spy of storage) expect(spy).not.toHaveBeenCalled();
  });

  it('settings: null mounts with the defaults', async () => {
    const { events, host } = mount({ settings: null as never });
    await shown(events);
    expect(ofType(events, 'error')).toEqual([]);
    expect(canvasIn(host)).not.toBeNull();
    expect(useUiStore.getState().showStatusBar).toBe(DEFAULT_SETTINGS.showStatusBar);
  });
});

/** A host's error boundary: draws nothing once something below it has thrown, and hands what it caught to `onCatch`. */
class Boundary extends Component<{ children: ReactNode; onCatch?: (error: unknown) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    this.props.onCatch?.(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

describe('a mount that throws after the claim', () => {
  it('gives back the claim, the session, the guest and its listeners, and the shadow root, then rethrows; the next box mounts', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const removed = vi.spyOn(document, 'removeEventListener');
    // The box's root can't be made: the last step that can throw, after the guest is made.
    vi.mocked(createRoot).mockImplementationOnce(() => {
      throw new Error('the root broke');
    });
    const caught: unknown[] = [];
    const { container } = render(
      <Boundary onCatch={(error) => void caught.push(error)}>
        <ArchCanvas contractVersion={1} mode="view" files={V1} />
      </Boundary>,
    );
    expect(caught).toEqual([expect.objectContaining({ message: 'the root broke' })]);
    expect(container.childNodes).toHaveLength(0);
    expect(sessions()).toHaveLength(1);
    expect(sessions()[0].disposed).toBe(true);
    expect(guests.map((g) => g.disposed)).toEqual([true]);
    expect(removed).toHaveBeenCalledWith('pointerdown', expect.any(Function), true);
    // It made no root, so nothing of it is left to unmount later.
    expect(boxRoots).toEqual([]);
    // The box left its shadow root, which adopts no sheet any more.
    const { box } = vi.mocked(createEmbedGuest).mock.calls[0][0];
    expect(box.parentNode).toBeNull();

    const next = mount();
    expect(next.events.filter((e) => e.type === 'error')).toEqual([]);
    await shown(next.events);
    expect(canvasIn(next.host)).not.toBeNull();
  });
});

describe('(i) unmount', () => {
  it('empties the shadow root, stops watching the box, leaves <html> and <body> as they were, and the handle does nothing', async () => {
    // The observers made, and what each watches; happy-dom's never calls back.
    const observers: { targets: Element[]; disconnected: boolean }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      private seen = { targets: [] as Element[], disconnected: false };
      constructor() { observers.push(this.seen); }
      observe(target: Element) { this.seen.targets.push(target); }
      unobserve() {}
      disconnect() { this.seen.disconnected = true; }
    });
    const ref = createRef<ArchCanvasHandle>();
    const { events, host, unmount, container } = mount({ ref });
    await shown(events);
    const handle = ref.current!;
    const box = boxOf(host);
    const onBox = () => observers.filter((o) => o.targets.includes(box));
    expect(onBox()).toHaveLength(1);
    expect(onBox()[0].disconnected).toBe(false);
    let revealed = false;
    act(() => {
      revealed = handle.reveal('main:web');
    });
    expect(revealed).toBe(true);
    await settle();
    const heard = events.length;

    unmount();
    expect(shadowOf(host).childNodes).toHaveLength(0);
    expect(onBox().map((o) => o.disconnected)).toEqual([true]);
    expect(htmlState()).toEqual(PAGE_BEFORE.html);
    expect([...document.body.children].filter((c) => c !== container)).toEqual(PAGE_BEFORE.body);
    expect(handle.reveal('main:db')).toBe(false);
    handle.setFiles(V2);
    handle.fitView();
    // The box no longer follows the layout sizing.
    act(() => useThemeStore.getState().applyLayoutProfile('spacious'));
    expect(box.style.getPropertyValue('--toolbar-button-size')).toBe('36px');
    await settle();
    expect(events).toHaveLength(heard);
  });

  it.each([
    ['a copy that loads', V1],
    ['a copy that fails to load', EMPTY],
  ])('no event arrives after unmount, even when %s finishes later', async (_, files) => {
    // The session's open waits until released, so the box unmounts while it runs.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const real = vi.mocked(createSession).getMockImplementation()!;
    vi.mocked(createSession).mockImplementationOnce(() => {
      const session = real();
      const open = session.file.getState().openProject;
      vi.spyOn(session.file.getState(), 'openProject').mockImplementation(async (source) => {
        await held;
        return open(source);
      });
      return session;
    });
    const { events, unmount } = mount({ files });
    const session = sessions()[0];
    await waitFor(() => expect(session.file.getState().openProject).toHaveBeenCalled(), WAIT);
    const heard = events.length;

    unmount();
    release();
    await waitFor(() => expect(session.file.getState().status).toBe(files === EMPTY ? 'error' : 'loaded'), WAIT);
    await settle();
    expect(events).toHaveLength(heard);
  });
});

describe('a remount starts clean', () => {
  it('a dialog left open by an earlier box is closed in the next', async () => {
    const first = mount();
    await shown(first.events);
    press(boxOf(first.host), 'e', { metaKey: true, shiftKey: true });
    await waitFor(() => expect(shadowOf(first.host).querySelector('[role="dialog"]')).not.toBeNull(), WAIT);
    expect(useUiStore.getState().showExportDialog).toBe(true);
    first.unmount();

    const next = mount();
    await shown(next.events);
    expect(useUiStore.getState().showExportDialog).toBe(false);
    expect(shadowOf(next.host).querySelector('[role="dialog"]')).toBeNull();
  });
});

describe("a host's onEvent that throws", () => {
  it('a host onEvent that throws on ready never stops the box', async () => {
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    const hostError = new Error('the host broke on ready');
    const heard: string[] = [];
    const { host } = mount({
      onEvent: (e) => {
        heard.push(e.type);
        if (e.type === 'ready') throw hostError;
      },
    });
    await waitFor(() => expect(heard).toContain('ready'), WAIT);
    await settle();
    expect(canvasIn(host)).not.toBeNull();
    expect(shadowOf(host).querySelector('[role="alert"]')).toBeNull();
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(hostError);

    const before = heard.length;
    press(boxOf(host), 'j', { metaKey: true });
    expect(heard.length).toBeGreaterThan(before);
    expect(heard.at(-1)).toBe('settings');
  });

  it('a host onEvent that throws on one held event still hears the rest, in order', async () => {
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    const heard: string[] = [];
    let first = true;
    const { host } = mount({
      onEvent: (e) => {
        heard.push(e.type);
        if (first) {
          first = false;
          throw new Error('the host broke on the first');
        }
      },
    });
    // Two saves while the copy loads are held, then sent after the canvas mounts.
    press(boxOf(host), 'j', { metaKey: true });
    press(boxOf(host), 'j', { metaKey: true });
    expect(heard).toEqual([]);
    await waitFor(() => expect(heard).toContain('issues'), WAIT);
    await settle();
    expect(heard).toEqual(['settings', 'settings', 'ready', 'navigate', 'selection', 'issues']);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(shadowOf(host).querySelector('[role="alert"]')).toBeNull();
  });
});

describe('the box\'s own React root', () => {
  /**
   * What a browser does and happy-dom doesn't: past the shadow root, a click or a key goes on with the shadow host as
   * its target. Here it stops at the shadow root, and a copy goes on from the host.
   */
  function retargetPastShadowRoot(host: HTMLElement) {
    const goOn = (e: Event) => {
      e.stopPropagation();
      const init = { bubbles: true, cancelable: true };
      host.dispatchEvent(e instanceof KeyboardEvent ? new KeyboardEvent(e.type, { ...init, key: e.key }) : new MouseEvent(e.type, init));
    };
    for (const type of ['click', 'keydown']) shadowOf(host).addEventListener(type, goOn);
  }

  /** One box inside a React host whose element around it has its own `onClick` and `onKeyDown`. */
  function mountInReactHost(props: Props = {}) {
    const heard = { clicks: 0, keys: [] as string[] };
    const events: ArchCanvasEvent[] = [];
    const result = render(
      <div data-testid="react-host" onClick={() => heard.clicks++} onKeyDown={(e) => void heard.keys.push(e.key)}>
        <ArchCanvas contractVersion={1} mode="view" files={V1} onEvent={(e) => void events.push(e)} {...props} />
      </div>,
    );
    const host = result.getByTestId('react-host').firstElementChild as HTMLElement;
    retargetPastShadowRoot(host);
    return { ...result, heard, events, host };
  }

  /** The workbench, with `extra` drawn beside it, for this test only. */
  function besideWorkbench(extra: ReactElement) {
    // The workbench the mock calls through to: the one the box's session context reaches.
    const Real = vi.mocked(Workbench).getMockImplementation()!;
    vi.mocked(Workbench).mockImplementation(() => (
      <>
        <Real />
        {extra}
      </>
    ));
    onTestFinished(() => void vi.mocked(Workbench).mockImplementation(Real));
  }

  it('(a) one click inside the box reaches the host\'s React onClick exactly once', async () => {
    const { heard, events, host } = mountInReactHost();
    await shown(events);
    act(() => {
      canvasIn(host)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }));
    });
    expect(heard.clicks).toBe(1);
  });

  it('(b) a key the box handles reaches no host onKeyDown, and a key it doesn\'t use reaches it exactly once', async () => {
    const { heard, events, host } = mountInReactHost();
    await shown(events);
    const canvas = canvasIn(host)!;
    press(canvas, 'h');
    expect(sessions().at(-1)!.tool.getState().mode).toBe('pan');
    expect(heard.keys).toEqual([]);
    // Neither keyboard hook nor any Escape layer handles Q.
    press(canvas, 'q');
    expect(heard.keys).toEqual(['q']);
  });

  it('(c) under StrictMode one root is live once the first mount\'s has gone, nothing is logged, and the box works', async () => {
    const logged = vi.spyOn(console, 'error');
    const { events, host } = mount({}, { strict: true });
    await afterUnmount();
    // The first mount's root unmounted on its own container, which the second mount's shadow root no longer holds.
    expect(boxRoots.map((r) => r.unmounted)).toEqual([true, false]);
    expect(boxRoots[0].container.isConnected).toBe(false);
    expect(liveRoots()[0].container).toBe(boxOf(host).firstElementChild);
    await shown(events);
    expect(canvasIn(host)).not.toBeNull();
    press(canvasIn(host)!, 'h');
    expect(sessions().at(-1)!.tool.getState().mode).toBe('pan');
    expect(logged).not.toHaveBeenCalled();
  });

  it('(c) the one-per-page card is drawn by a root of its own too, under StrictMode, and nothing is logged as it goes', async () => {
    const first = mount();
    await shown(first.events);
    const logged = vi.spyOn(console, 'error');
    const card = mount({}, { strict: true });
    await afterUnmount();
    expect(shadowOf(card.host).querySelector('[role="alert"]')?.textContent).toBe(ONE_PER_PAGE);
    expect(liveRoots().map((r) => r.container)).toEqual([boxOf(first.host).firstElementChild, boxOf(card.host).firstElementChild]);

    card.unmount();
    await afterUnmount();
    expect(liveRoots().map((r) => r.container)).toEqual([boxOf(first.host).firstElementChild]);
    expect(logged).not.toHaveBeenCalled();
  });

  it('at unmount the box\'s tree goes first: its cleanups still find their session, and nothing they send reaches the host', async () => {
    const atCleanup: boolean[] = [];
    function Leaving() {
      const session = useSession();
      const guest = useGuest();
      useEffect(
        () => () => {
          atCleanup.push(session.disposed);
          guest.openExternal('https://example.com/at-unmount');
        },
        [session, guest],
      );
      return null;
    }
    besideWorkbench(<Leaving />);
    const { events, unmount } = mount();
    await shown(events);
    await settle();
    const heard = events.length;

    unmount();
    await afterUnmount();
    expect(atCleanup).toEqual([false]);
    expect(sessions().map((s) => s.disposed)).toEqual([true]);
    expect(guests.map((g) => g.disposed)).toEqual([true]);
    expect(liveRoots()).toEqual([]);
    expect(events).toHaveLength(heard);
  });

  it('(d) a host that swaps a box still loading for a new one in one render gets the new one live, not the one-per-page card', async () => {
    // The first session's open waits until released, so the swap comes while it runs.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const real = vi.mocked(createSession).getMockImplementation()!;
    vi.mocked(createSession).mockImplementationOnce(() => {
      const session = real();
      const open = session.file.getState().openProject;
      vi.spyOn(session.file.getState(), 'openProject').mockImplementation(async (source) => {
        await held;
        return open(source);
      });
      return session;
    });
    const events: ArchCanvasEvent[] = [];
    const ui = (key: string) => (
      <ArchCanvas key={key} contractVersion={1} mode="view" files={V1} onEvent={(e) => void events.push(e)} />
    );
    const { container, rerender } = render(ui('first'));
    const first = sessions()[0];
    await waitFor(() => expect(first.file.getState().openProject).toHaveBeenCalled(), WAIT);

    rerender(ui('second'));
    const host = container.firstElementChild as HTMLElement;
    expect(ofType(events, 'error')).toEqual([]);
    await shown(events);
    expect(canvasIn(host)).not.toBeNull();
    expect(shadowOf(host).querySelector('[role="alert"]')).toBeNull();
    release();
    await settle();
    expect(sessions().map((s) => s.disposed)).toEqual([true, false]);
    expect(types(events)).toEqual(['ready', 'navigate', 'selection', 'issues']);
    expect(canvasIn(host)).not.toBeNull();
  });

  it('(e) an undo step that throws: the claim is still freed, and the error the host gets is the mount\'s own', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createEmbedGuest: real } = await vi.importActual<typeof import('@/guest')>('@/guest');
    vi.mocked(createEmbedGuest).mockImplementationOnce((parts) => {
      const made = real(parts);
      return {
        ...made,
        dispose: () => {
          made.dispose();
          throw new Error('the undo broke');
        },
      };
    });
    const caught: unknown[] = [];
    // The box's root can't be made: the last step that can throw, after the guest is made.
    vi.mocked(createRoot).mockImplementationOnce(() => {
      throw new Error('the root broke');
    });
    render(
      <Boundary onCatch={(error) => void caught.push(error)}>
        <ArchCanvas contractVersion={1} mode="view" files={V1} />
      </Boundary>,
    );
    expect(caught).toEqual([expect.objectContaining({ message: 'the root broke' })]);
    expect(sessions().map((s) => s.disposed)).toEqual([true]);

    const next = mount();
    expect(ofType(next.events, 'error')).toEqual([]);
    await shown(next.events);
    expect(canvasIn(next.host)).not.toBeNull();
  });

  it('(f) a render error inside the box shows the stopped card, sends one fatal crashed, leaves the host tree mounted, and leaves the box inert', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Draws nothing until told to break, then throws as it draws again: the box breaks once it is shown.
    let broken = false;
    const redraws = new Set<() => void>();
    function Broken() {
      const breaking = useSyncExternalStore(
        (redraw) => {
          redraws.add(redraw);
          return () => void redraws.delete(redraw);
        },
        () => broken,
      );
      if (breaking) throw new Error('the canvas broke');
      return null;
    }
    besideWorkbench(<Broken />);
    const caught: unknown[] = [];
    const events: ArchCanvasEvent[] = [];
    const ref = createRef<ArchCanvasHandle>();
    const { container } = render(
      <Boundary onCatch={(error) => void caught.push(error)}>
        <div data-testid="react-host">
          <ArchCanvas ref={ref} contractVersion={1} mode="view" files={V1} onEvent={(e) => void events.push(e)} />
        </div>
      </Boundary>,
    );
    const hostTree = () => container.querySelector('[data-testid="react-host"]');
    const host = hostTree()!.firstElementChild as HTMLElement;
    const card = () => shadowOf(host).querySelector('[role="alert"]');
    await shown(events);
    await settle();
    act(() => {
      broken = true;
      for (const redraw of redraws) redraw();
    });
    await settle();

    const stopped = 'ArchCanvas stopped: the canvas broke';
    expect(caught).toEqual([]);
    expect(hostTree()?.firstElementChild).toBe(host);
    expect(card()?.textContent).toBe(stopped);
    expect(canvasIn(host)).toBeNull();
    expect(ofType(events, 'error')).toEqual([{ type: 'error', code: 'crashed', message: stopped, fatal: true }]);
    expect(logged.mock.calls.some((call) => call[0] === stopped)).toBe(true);

    // Inert after it, as after any other fatal error: the handle acts on nothing, and the box sends nothing more.
    const heard = events.length;
    let revealed: boolean | undefined;
    act(() => {
      revealed = ref.current!.reveal('orders');
    });
    expect(revealed).toBe(false);
    act(() => ref.current!.setFiles(V2));
    await settle();
    expect(events).toHaveLength(heard);
  });

  it('a render error inside the box is logged once', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    function Broken(): never {
      throw new Error('the canvas broke');
    }
    besideWorkbench(<Broken />);
    const events: ArchCanvasEvent[] = [];
    const ref = createRef<ArchCanvasHandle>();
    const { host } = mount({ ref, onEvent: (e) => void events.push(e) });
    await waitFor(() => expect(ofType(events, 'error')).toHaveLength(1), WAIT);
    await settle();

    const stopped = 'ArchCanvas stopped: the canvas broke';
    expect(logged.mock.calls.map((call) => call[0])).toEqual([stopped]);
    expect(ofType(events, 'error')).toEqual([{ type: 'error', code: 'crashed', message: stopped, fatal: true }]);
    expect(shadowOf(host).querySelector('[role="alert"]')?.textContent).toBe(stopped);
    let revealed: boolean | undefined;
    act(() => {
      revealed = ref.current!.reveal('orders');
    });
    expect(revealed).toBe(false);
  });

  it('(f) a host whose onEvent throws on crashed still gets the stopped card, and the host\'s error is reported', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    // What would go uncaught in the box's own root: there, React gives the tree up.
    const uncaught: unknown[] = [];
    const made = vi.mocked(createRoot).getMockImplementation()!;
    vi.mocked(createRoot).mockImplementation((container, options) =>
      made(
        container,
        container.getRootNode() instanceof ShadowRoot ? { ...options, onUncaughtError: (error) => void uncaught.push(error) } : options,
      ),
    );
    let thrown = false;
    function Broken(): never {
      thrown = true;
      throw new Error('the canvas broke');
    }
    besideWorkbench(<Broken />);
    const hostError = new Error('the host broke on crashed');
    const caught: unknown[] = [];
    const { container } = render(
      <Boundary onCatch={(error) => void caught.push(error)}>
        <div data-testid="react-host">
          <ArchCanvas
            contractVersion={1}
            mode="view"
            files={V1}
            onEvent={(e) => {
              if (e.type === 'error' && e.code === 'crashed') throw hostError;
            }}
          />
        </div>
      </Boundary>,
    );
    const host = container.querySelector('[data-testid="react-host"]')!.firstElementChild as HTMLElement;
    await waitFor(() => expect(thrown).toBe(true), WAIT);
    await settle();

    expect(uncaught).toEqual([]);
    expect(caught).toEqual([]);
    expect(shadowOf(host).querySelector('[role="alert"]')?.textContent).toBe('ArchCanvas stopped: the canvas broke');
    expect(reported).toHaveBeenCalledWith(hostError);
  });
});

describe('focus as the box moves to another canvas', () => {
  it('lands on the canvas when what had it left with the old canvas and focus stayed on the box\'s shadow host', async () => {
    const ref = createRef<ArchCanvasHandle>();
    const { events, host } = mount({ ref });
    await shown(events);
    await settle();
    const node = shadowOf(host).querySelector<HTMLElement>('.react-flow__node[data-id="web"]')!;
    act(() => node.focus());
    expect(shadowOf(host).activeElement).toBe(node);
    // Where focus is as the node leaves, before the canvas looks two frames later.
    let left: { page: Element | null; box: Element | null } | undefined;
    const watch = new MutationObserver(() => {
      if (!left && !node.isConnected) left = { page: document.activeElement, box: shadowOf(host).activeElement };
    });
    watch.observe(shadowOf(host), { childList: true, subtree: true });
    onTestFinished(() => watch.disconnect());

    act(() => void ref.current!.reveal('orders:api'));
    await waitFor(() => expect(left).toBeDefined(), WAIT);
    // Where WebKit leaves focus too: on the shadow host, with nothing in its shadow root focused.
    expect(left).toEqual({ page: host, box: null });
    await settle();
    expect(shadowOf(host).activeElement).toBe(canvasIn(host));
  });

  it('lands on the canvas when the shadow root still reports the node that left as focused, as WebKit can', async () => {
    const ref = createRef<ArchCanvasHandle>();
    const { events, host } = mount({ ref });
    await shown(events);
    await settle();
    const shadow = shadowOf(host);
    const node = shadow.querySelector<HTMLElement>('.react-flow__node[data-id="web"]')!;
    act(() => node.focus());
    // WebKit's shadow root can go on naming a removed element as its focus: here, the node, until something else has it.
    let get: (() => Element | null) | undefined;
    for (let at: object | null = shadow; !get && at; at = Object.getPrototypeOf(at)) {
      get = Object.getOwnPropertyDescriptor(at, 'activeElement')?.get;
    }
    Object.defineProperty(shadow, 'activeElement', {
      configurable: true,
      get: () => get!.call(shadow) ?? (node.isConnected ? null : node),
    });
    onTestFinished(() => void Reflect.deleteProperty(shadow, 'activeElement'));

    act(() => void ref.current!.reveal('orders:api'));
    await waitFor(() => expect(node.isConnected).toBe(false), WAIT);
    await settle();
    expect(get!.call(shadow)).toBe(canvasIn(host));
  });
});

describe('a host that hides the box and shows it again', () => {
  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

  /**
   * React runs a hidden subtree's layout-effect cleanups and runs its effects again as it shows it, keeping its state:
   * the box gives everything back at the hide and mounts anew at the show. Checks the box is live again after one hide:
   * nothing reached the host's boundary or the console, a second copy loaded, the first is gone, and the handle acts.
   */
  async function expectLiveAgain(
    { caught, events, logged, container, ref }: {
      caught: string[];
      events: ArchCanvasEvent[];
      logged: { mock: { calls: unknown[] } };
      container: HTMLElement;
      ref: RefObject<ArchCanvasHandle | null>;
    },
  ) {
    expect(caught).toEqual([]);
    await waitFor(() => expect(ofType(events, 'ready')).toHaveLength(2), WAIT);
    await settle();
    expect(caught).toEqual([]);
    expect(logged.mock.calls).toEqual([]);
    expect(ofType(events, 'error')).toEqual([]);
    const host = container.querySelector('div')!;
    expect(canvasIn(host)).not.toBeNull();
    expect(sessions().map((s) => s.disposed)).toEqual([true, false]);
    expect(liveRoots().map((r) => r.container)).toEqual([boxOf(host).firstElementChild]);
    let revealed = false;
    act(() => {
      revealed = ref.current!.reveal('orders');
    });
    expect(revealed).toBe(true);
  }

  it('(Activity) hidden and then shown: the host boundary catches nothing, and the box is live again', async () => {
    const logged = vi.spyOn(console, 'error');
    const caught: string[] = [];
    const events: ArchCanvasEvent[] = [];
    const ref = createRef<ArchCanvasHandle>();
    const ui = (mode: 'visible' | 'hidden') => (
      <Boundary onCatch={(error) => void caught.push(messageOf(error))}>
        <Activity mode={mode}>
          <ArchCanvas ref={ref} contractVersion={1} mode="view" files={V1} onEvent={(e) => void events.push(e)} />
        </Activity>
      </Boundary>
    );
    const { rerender, container } = render(ui('visible'));
    await shown(events);

    rerender(ui('hidden'));
    await afterUnmount();
    expect(liveRoots()).toEqual([]);
    rerender(ui('visible'));
    await expectLiveAgain({ caught, events, logged, container, ref });
  });

  it('(Suspense) a sibling that suspends, then resolves: the host boundary catches nothing, and the box is live again', async () => {
    const logged = vi.spyOn(console, 'error');
    const caught: string[] = [];
    const events: ArchCanvasEvent[] = [];
    const ref = createRef<ArchCanvasHandle>();
    let pending: Promise<void> | null = null;
    let resolve!: () => void;
    function Sibling() {
      if (pending) throw pending;
      return null;
    }
    const ui = (n: number) => (
      <Boundary onCatch={(error) => void caught.push(messageOf(error))}>
        <Suspense fallback={<p data-testid="fallback">loading</p>}>
          <Sibling key={n} />
          <ArchCanvas ref={ref} contractVersion={1} mode="view" files={V1} onEvent={(e) => void events.push(e)} />
        </Suspense>
      </Boundary>
    );
    const { rerender, container } = render(ui(0));
    await shown(events);

    pending = new Promise<void>((r) => {
      resolve = () => {
        pending = null;
        r();
      };
    });
    rerender(ui(1));
    await afterUnmount();
    expect(container.querySelector('[data-testid="fallback"]')).not.toBeNull();
    expect(liveRoots()).toEqual([]);
    await act(async () => resolve());
    await waitFor(() => expect(container.querySelector('[data-testid="fallback"]')).toBeNull(), WAIT);
    await expectLiveAgain({ caught, events, logged, container, ref });
  });
});
