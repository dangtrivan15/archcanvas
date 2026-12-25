// The hostile host page: a React app with its own global CSS, Tailwind build, React Flow canvas, button and text
// field, mounting one <ArchCanvas> through the package's entry. Demo code, never shipped. `window.__demo` is the
// demo's, for the embed E2E suite; the package sets no globals.
//
// Query flags: ?neutral=1 (none of the host's CSS), ?mode=edit, ?theme=dark, ?files=v1|v2|v3|ext-a|ext-b|ext-a-broken (default v1),
// ?baseline=<one of the same>, ?box=0 (no box at all: the control for what the box adds to the page).
import { StrictMode, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlow, type Edge, type Node } from '@xyflow/react';
import { ArchCanvas, type ArchCanvasEvent, type ArchCanvasHandle, type ProjectFile, type Theme } from '@archcanvas/react';
import sheet from '@/index.css?shadow';
import { derivePalette } from '@/core/theme/derive';
import { contrast, parseColour } from '@/core/theme/colour';
import { customPropertyReads } from '@/embed/shadowCss';
import { DARK, EXT_A, EXT_A_BROKEN, EXT_B, LIGHT, V1, V2, V3 } from './fixtures';

const FIXTURES = new Map<string, readonly ProjectFile[]>([
  ['v1', V1],
  ['v2', V2],
  ['v3', V3],
  ['ext-a', EXT_A],
  ['ext-b', EXT_B],
  ['ext-a-broken', EXT_A_BROKEN],
]);

/** A fresh copy of the named fixture, as a host hands over its own. An unknown name throws, so a typo fails loudly. */
function fixture(name: string): ProjectFile[] {
  const files = FIXTURES.get(name);
  if (!files) throw new Error(`The demo has no fixture "${name}"; it has ${[...FIXTURES.keys()].join(', ')}`);
  return files.map((file) => ({ ...file }));
}

const query = new URLSearchParams(location.search);
const neutral = query.get('neutral') === '1';
const mode = query.get('mode') === 'edit' ? 'edit' : 'view';
const files = fixture(query.get('files') ?? 'v1');
const baselineName = query.get('baseline');
const baseline = baselineName === null ? undefined : fixture(baselineName);
const withBox = query.get('box') !== '0';

/** What the page renders from: changed by its controls and by `__demo`, before or after the first render. */
interface HostState {
  theme: Theme;
  second: boolean;
  log: readonly ArchCanvasEvent[];
}
let state: HostState = { theme: query.get('theme') === 'dark' ? DARK : LIGHT, second: false, log: [] };
const listeners = new Set<() => void>();
function update(patch: Partial<HostState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const demo = {
  /** The first box's handle; null before it mounts and with `?box=0`. */
  handle: null as ArchCanvasHandle | null,
  /** Every event either box sent, in order. */
  log: [] as ArchCanvasEvent[],
  /** Every key a `keydown` listener on `window` heard. */
  hostKeys: [] as string[],
  /** What the host's own React `onClick` and `onKeyDown` on the box's element (`#box`) heard. */
  hostReact: { clicks: 0, keys: [] as string[] },
  setFiles: (name: string) => demo.handle?.setFiles(fixture(name)),
  setTheme: (theme: Theme) => update({ theme }),
  reveal: (address: string): boolean => demo.handle?.reveal(address) ?? false,
  fitView: () => demo.handle?.fitView(),
  toggleSecond: () => update({ second: !state.second }),
  derive: derivePalette,
  contrast,
  parseColour,
};
export type Demo = typeof demo;

function record(event: ArchCanvasEvent): void {
  demo.log.push(event);
  update({ log: [...demo.log] });
}

const keepHandle = (handle: ArchCanvasHandle | null) => {
  demo.handle = handle;
};

/**
 * Sets every custom property the box's sheet reads, as the sheet's own reader lists them, to magenta: on the root, and
 * on every element and every div, which match the box's own element and win over the box's `:host` rules.
 */
function floodCustomProperties(): void {
  const style = document.createElement('style');
  style.textContent = `:root, *, div { ${customPropertyReads(sheet).map((name) => `${name}: #f0f;`).join(' ')} }`;
  document.head.append(style);
}

const HOST_NODES: Node[] = [
  { id: 'a', position: { x: 0, y: 0 }, data: { label: 'Host node A' } },
  { id: 'b', position: { x: 240, y: 0 }, data: { label: 'Host node B' } },
];
const HOST_EDGES: Edge[] = [{ id: 'a-b', source: 'a', target: 'b' }];

function HostPage() {
  const { theme, second, log } = useSyncExternalStore(subscribe, () => state);
  const [clicks, setClicks] = useState(0);
  const [address, setAddress] = useState('');
  const [revealed, setRevealed] = useState<boolean | null>(null);
  return (
    <>
      <header className="host-header border shadow">
        <h1>Host app</h1>
        <p>A host page with its own styles: serif everywhere, magenta headings, red and yellow buttons.</p>
        <button id="host-button" onClick={() => setClicks((n) => n + 1)}>
          Host button ({clicks})
        </button>
        <input id="host-field" placeholder="Host text field" />
      </header>
      <div id="host-flow" className="host-flow ring" style={{ height: 120 }}>
        <ReactFlow nodes={HOST_NODES} edges={HOST_EDGES} fitView proOptions={{ hideAttribution: true }} />
      </div>
      <div className="host-controls">
        <button id="theme-switch" onClick={() => demo.setTheme(theme.mode === 'light' ? DARK : LIGHT)}>
          Theme: {theme.mode}
        </button>
        <button id="set-files-v2" onClick={() => demo.setFiles('v2')}>
          setFiles v2
        </button>
        <button id="set-files-v3" onClick={() => demo.setFiles('v3')}>
          setFiles v3
        </button>
        <input
          id="reveal-field"
          placeholder="main:db"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
        <button id="reveal-button" onClick={() => setRevealed(demo.reveal(address))}>
          Reveal
        </button>
        <output id="reveal-result">{revealed === null ? '' : String(revealed)}</output>
        <button id="fit-view" onClick={() => demo.fitView()}>
          Fit View
        </button>
        <button id="toggle-second" onClick={() => demo.toggleSecond()}>
          {second ? 'Remove the second box' : 'Mount a second box'}
        </button>
      </div>
      <div
        id="box"
        style={{ height: 640 }}
        onClick={() => demo.hostReact.clicks++}
        onKeyDown={(e) => demo.hostReact.keys.push(e.key)}
      >
        {withBox && (
          <ArchCanvas
            ref={keepHandle}
            contractVersion={1}
            mode={mode}
            files={files}
            baseline={baseline}
            theme={theme}
            settings={{}}
            onEvent={record}
          />
        )}
      </div>
      <div id="box-2" style={{ height: 240 }}>
        {second && (
          <ArchCanvas contractVersion={1} mode={mode} files={files} theme={theme} settings={{}} onEvent={record} />
        )}
      </div>
      <section className="host-below translate-x-1">
        {/* The first thing Tab reaches after the box: a text field, which WebKit's Tab stops at as well as Chromium's. */}
        <input id="host-after-box" placeholder="Host field after the box" />
        <h2>Event log</h2>
        <ol id="event-log" style={{ overflowWrap: 'anywhere' }}>
          {log.map((event, i) => (
            <li key={i}>{JSON.stringify(event)}</li>
          ))}
        </ol>
        <p className="host-inter">The host page goes on below the box, in the host&apos;s own face named Inter.</p>
      </section>
    </>
  );
}

async function start(): Promise<void> {
  if (!neutral) {
    await Promise.all([import('./host.css'), import('@xyflow/react/dist/style.css')]);
    floodCustomProperties();
  }
  window.addEventListener('keydown', (e) => demo.hostKeys.push(e.key));
  Object.assign(window, { __demo: demo });
  createRoot(document.getElementById('host-app')!).render(
    <StrictMode>
      <HostPage />
    </StrictMode>,
  );
}

void start();
