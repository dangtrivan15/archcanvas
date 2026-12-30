// The component a React host renders: the workbench behind a shadow root, in the host's colours, over the contract
// controller. Its own job is order and lifetime; the controller, the guest, the sheet and the palette do the rest.
import { ZOD_JITLESS } from './zodJitless'; // first: zod reads its setting as each schema is built, at import
import { Component, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import sheetText from '@/index.css?shadow';
import { createSession, SessionProvider, useSession, type Session } from '@/session';
import { createEmbedGuest, GuestProvider, type Guest } from '@/guest';
import { useAppKeyboard } from '@/components/hooks/useAppKeyboard';
import { installSettings } from '@/settings/install';
import { useFileStore } from '@/store/fileStore';
import { useUiStore, watchBoxWidth } from '@/store/uiStore';
import { Workbench } from '@/workbench/Workbench';
import { NO_FEATURES } from '@/workbench/features';
import type { ArchCanvasEvent, ArchCanvasHandle, ArchCanvasProps } from './contract';
import { createContractController, type ContractController } from './controller';
import { applyEmbedTheme, followLayoutSizing, type AppliedTheme } from './embedTheme';
import { addFonts, claimPage } from './page';

// A reference, so the import stays a value import: its module sets zod's mode, and the declaration files don't name it.
void ZOD_JITLESS;

const ONE_PER_PAGE = 'Only one ArchCanvas per page in this version';

let sheet: CSSStyleSheet | undefined;

/** The page's one shadow sheet, parsed at the first mount and shared by every box after it. */
function shadowSheet(): CSSStyleSheet {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(sheetText);
  }
  return sheet;
}

/** The shadow root, emptied, holding `.ac-root` with the app and the pop-ups in it. */
function prepareShadow(host: HTMLElement) {
  // A StrictMode remount finds the root the first mount attached.
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [shadowSheet()];
  shadow.replaceChildren();
  const doc = host.ownerDocument;
  const box = doc.createElement('div');
  box.className = 'ac-root';
  const app = doc.createElement('div');
  app.className = 'h-full';
  const popups = doc.createElement('div');
  box.append(app, popups);
  shadow.append(box);
  return { shadow, box, app, popups };
}

/**
 * Holds every event but errors until the canvas has mounted, so `ready` means the project is on screen and the
 * handle acts. Errors go straight through, and those the box shows instead of a project are handed to `show`. `deliver` must not throw.
 */
function createGate(deliver: (event: ArchCanvasEvent) => void, show: (message: string) => void) {
  let released = false;
  const held: ArchCanvasEvent[] = [];
  return {
    send(event: ArchCanvasEvent) {
      const failed = event.type === 'error' && (event.fatal || event.code === 'no-project' || event.code === 'load-failed');
      if (failed) show(event.message);
      if (released || event.type === 'error') deliver(event);
      else held.push(event);
    },
    release() {
      // What the host's handlers send while the held events go out joins the end, so it hears them in order. `deliver`
      // never throws, so the flip below can't be skipped.
      while (held.length > 0) deliver(held.shift()!);
      released = true;
    },
  };
}

/**
 * Reports what a host's theme got wrong: a mode that isn't one and each colour that isn't one, as errors, and each pair
 * below its target.
 */
function report(derived: AppliedTheme, send: (event: ArchCanvasEvent) => void): void {
  if (derived.badMode) send({ type: 'error', code: 'bad-colour', message: derived.badMode, fatal: false });
  for (const field of derived.bad) {
    const message = `Palette colour "${field}" is not a colour ArchCanvas reads; using the built-in one.`;
    send({ type: 'error', code: 'bad-colour', message, fatal: false });
  }
  for (const pair of derived.lowContrast) console.warn(`ArchCanvas: ${pair} is below its contrast target`);
}

/** Runs every step, even past one that throws, then throws the first error. */
function runAll(steps: readonly (() => void)[]): void {
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw errors[0];
}

/**
 * What the box's own root draws: only the message, or the session's workbench. `send` is how the box tells the host
 * it stopped, and `stop` leaves it inert.
 */
type View =
  | { kind: 'card'; root: Root; message: string }
  | {
      kind: 'live';
      root: Root;
      session: Session;
      guest: Guest;
      send: (event: ArchCanvasEvent) => void;
      stop: () => void;
      release: () => void;
      failure: string | null;
    };

/** The element a theme goes on, the box's or the card's, and what the theme effect needs to put the next one there. */
interface Look {
  box: HTMLElement;
  /** The theme last applied, as JSON. */
  theme: string;
  /** Reports what a theme got wrong; null on the card, whose one event is `one-per-page`. */
  send: ((event: ArchCanvasEvent) => void) | null;
}

/**
 * One box on a host page: the workbench showing the files handed, filling the element it renders. One per page: a
 * second box shows a message instead, in its own theme, and sends a fatal `one-per-page`. `settings` is read once, at
 * mount.
 */
export function ArchCanvas(props: ArchCanvasProps & { ref?: Ref<ArchCanvasHandle> }) {
  const { ref, contractVersion, files, mode, baseline, changeNotes, className, style } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  /** What the handle and the prop updates act on while the box is mounted. */
  const live = useRef<ContractController | null>(null);
  const look = useRef<Look | null>(null);
  /** The root of the mount that holds the box now; null once its cleanup has run. */
  const currentRoot = useRef<Root | null>(null);
  const [view, setView] = useState<View | null>(null);

  useLayoutEffect(() => {
    latest.current = props;
  });

  // A layout effect: a host's `setFiles` from its own mount effect comes after `open`, never before.
  //
  // The box's tree renders through a root of its own on the app container, so its React events are its own and a
  // React host hears each of them once, at the host element, as it would any element's. The unmount's order:
  // - at once: the claim, the shadow root (children and sheet) and what watches the box go back, and the box falls
  //   silent. A remount, StrictMode's or a host's, claims the page and prepares the shadow root straight after.
  // - a microtask later, as a root unmounted while React commits races that commit: the root unmounts, on its own
  //   container, which the shadow root no longer holds. The guest, the controller and the session follow, last
  //   first, so the tree's own cleanups still find them. Nothing deferred touches the shadow root, and a remount's
  //   root is on a container of its own.
  // A mount that throws makes no root, and gives everything back at once.
  useLayoutEffect(() => {
    const host = hostRef.current!;
    let silent = false;
    const emit = (event: ArchCanvasEvent) => {
      if (silent) return;
      // Every event to the host goes through here. A handler that throws is the host's error: reported as an uncaught
      // one, and the box goes on.
      try {
        latest.current.onEvent?.(event);
      } catch (error) {
        if (typeof window.reportError === 'function') window.reportError(error);
        else console.error("ArchCanvas: the host's onEvent threw", error);
      }
    };

    const release = claimPage();
    if (release === null) {
      const parts = prepareShadow(host);
      const theme = latest.current.theme;
      applyEmbedTheme(parts.box, theme);
      look.current = { box: parts.box, theme: JSON.stringify(theme ?? null), send: null };
      emit({ type: 'error', code: 'one-per-page', message: ONE_PER_PAGE, fatal: true });
      const root = createRoot(parts.app);
      currentRoot.current = root;
      setView({ kind: 'card', root, message: ONE_PER_PAGE });
      return () => {
        currentRoot.current = null;
        look.current = null;
        parts.shadow.replaceChildren();
        queueMicrotask(() => root.unmount());
      };
    }

    // What the mount has taken, each with its undo, undone last first. `withTree` steps wait for the root's unmount.
    const taken: { undo: () => void; withTree?: true }[] = [{ undo: release }];
    try {
      // The page's one uiStore: a box mounted after another starts clean.
      useUiStore.setState(useUiStore.getInitialState(), true);
      addFonts();
      const parts = prepareShadow(host);
      taken.push({
        undo: () => {
          parts.shadow.replaceChildren();
          parts.shadow.adoptedStyleSheets = [];
        },
      });
      const session = createSession();
      taken.push({ undo: () => session.dispose(), withTree: true });
      const gate = createGate(emit, (message) =>
        setView((v) => (v?.kind === 'live' && v.session === session ? { ...v, failure: message } : v)),
      );
      const controller = createContractController(session, { onEvent: gate.send });
      taken.push({ undo: () => controller.dispose(), withTree: true });
      installSettings(controller.settingsPort(latest.current.settings ?? {}));
      const { box, app, popups } = parts;
      const guest = createEmbedGuest({ box, app, popups, openExternal: controller.openExternal });
      taken.push({ undo: () => guest.dispose(), withTree: true });
      const theme = latest.current.theme;
      report(applyEmbedTheme(parts.box, theme), gate.send);
      taken.push({ undo: followLayoutSizing(parts.box) });
      taken.push({ undo: watchBoxWidth(guest) });
      // After the last step that can throw.
      // A crash in the box's tree is logged here, once: `Stopped` shows it and tells the host.
      const root = createRoot(parts.app, { onCaughtError: (error) => console.error(stoppedMessage(error), error) });
      taken.push({ undo: () => root.unmount(), withTree: true });
      currentRoot.current = root;
      live.current = controller;
      look.current = { box: parts.box, theme: JSON.stringify(theme ?? null), send: gate.send };
      // The controller's dispose is idempotent: the unmount's second one does nothing.
      const stop = () => {
        if (live.current === controller) live.current = null;
        controller.dispose();
      };
      setView({ kind: 'live', root, session, guest, send: gate.send, stop, release: gate.release, failure: null });
      const { contractVersion, files, mode, baseline, changeNotes } = latest.current;
      void controller.open({ contractVersion, files, mode, baseline, changeNotes });
    } catch (error) {
      currentRoot.current = null;
      live.current = null;
      look.current = null;
      try {
        runAll(taken.splice(0).reverse().map((step) => step.undo));
      } catch {
        // The mount's own error is the one the host is handed.
      }
      throw error;
    }
    return () => {
      currentRoot.current = null;
      silent = true;
      live.current = null;
      look.current = null;
      const steps = taken.splice(0).reverse();
      const withTree = steps.filter((step) => step.withTree).map((step) => step.undo);
      queueMicrotask(() => runAll(withTree));
      runAll(steps.filter((step) => !step.withTree).map((step) => step.undo));
    };
  }, []);

  // After the mount, so a callback ref, called as the handle is attached, finds the controller made.
  useImperativeHandle(
    ref,
    () => ({
      setFiles: (next) => live.current?.setFiles(next),
      reveal: (address) => live.current?.reveal(address) ?? false,
      fitView: () => live.current?.fitView(),
    }),
    [],
  );

  // The controller compares each prop with the last one itself.
  useEffect(() => {
    live.current?.update({ contractVersion, files, mode, baseline, changeNotes });
  }, [contractVersion, files, mode, baseline, changeNotes]);

  // Keyed on the theme's JSON, so a host handing a new but equal object each render applies nothing.
  const theme = JSON.stringify(props.theme ?? null);
  useLayoutEffect(() => {
    const current = look.current;
    if (!current || current.theme === theme) return;
    current.theme = theme;
    const applied = applyEmbedTheme(current.box, latest.current.theme);
    if (current.send) report(applied, current.send);
  }, [theme]);

  // Only a new view draws the box's root again: a host's re-render with the same view draws nothing in the box.
  //
  // Nor does a view whose mount has been given back. A host's Suspense fallback or `<Activity>` that hides the box
  // runs the mount's cleanup, keeping the view; as it shows the box again, this runs with that view, whose root has
  // unmounted, before the new mount's view arrives.
  useLayoutEffect(() => {
    if (!view || view.root !== currentRoot.current) return;
    if (view.kind === 'card') view.root.render(<Card message={view.message} />);
    else {
      view.root.render(
        <Stopped send={view.send} onStop={view.stop}>
          <SessionProvider session={view.session}>
            <GuestProvider guest={view.guest}>
              <Body release={view.release} failure={view.failure} />
            </GuestProvider>
          </SessionProvider>
        </Stopped>,
      );
    }
  }, [view]);

  return <div ref={hostRef} className={className} style={style} />;
}

/**
 * The session's workbench once its project is loaded; until then, the message of what went wrong, if anything did.
 * Memoized: the root drawn again with the same release and failure doesn't re-render the workbench.
 */
const Body = memo(function Body({ release, failure }: { release: () => void; failure: string | null }) {
  const session = useSession();
  useAppKeyboard(NO_FEATURES);
  const status = useFileStore((s) => s.status);
  if (status === 'loaded') {
    return (
      <>
        <Workbench key={session.id} />
        <CanvasMounted onMount={release} />
      </>
    );
  }
  return failure === null ? null : <Card message={failure} />;
});

/** Calls `onMount` once the workbench beside it has mounted: its effects run after the whole workbench's. */
function CanvasMounted({ onMount }: { onMount: () => void }) {
  useEffect(() => {
    onMount();
  }, [onMount]);
  return null;
}

/** A message in place of the workbench, as the controller or the claim worded it. */
function Card({ message }: { message: string }) {
  return (
    <div className="flex h-full items-center justify-center bg-background p-6 text-foreground">
      <p role="alert" className="max-w-md text-center text-sm">
        {message}
      </p>
    </div>
  );
}

/** What the box shows, and tells the host, once something in its tree has thrown while rendering. */
function stoppedMessage(error: unknown): string {
  return `ArchCanvas stopped: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * The box's tree, until it throws while rendering: then the stopped card in its place, the box inert
 * (`onStop`), and one fatal `crashed` sent. The box's root is its own, so no error in its tree reaches a host's error
 * boundary.
 */
class Stopped extends Component<
  { send: (event: ArchCanvasEvent) => void; onStop: () => void; children: ReactNode },
  { message: string | null }
> {
  state: { message: string | null } = { message: null };

  static getDerivedStateFromError(error: unknown) {
    return { message: stoppedMessage(error) };
  }

  componentDidCatch(error: unknown) {
    const message = stoppedMessage(error);
    // Inert first, as after any other fatal error, so a host that acts on `crashed` finds the handle doing nothing.
    this.props.onStop();
    // `send` is the gate's: a host's handler that throws is reported there, never here.
    this.props.send({ type: 'error', code: 'crashed', message, fatal: true });
  }

  render() {
    return this.state.message === null ? this.props.children : <Card message={this.state.message} />;
  }
}
