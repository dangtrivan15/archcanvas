// The component a React host renders: the workbench behind a shadow root, in the host's colours, over the contract
// controller. Its own job is order and lifetime; the controller, the guest, the sheet and the palette do the rest.
import { memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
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
 * handle acts. Errors go straight through, and those the box shows instead of a project are handed to `show`.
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
      // What the host's handlers send while the held events go out joins the end, so it hears them in order.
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

/** What the box draws into its app: only the message, or the session's workbench. */
type View =
  | { kind: 'card'; app: HTMLElement; message: string }
  | { kind: 'live'; app: HTMLElement; session: Session; guest: Guest; release: () => void; failure: string | null };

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
  const { ref, contractVersion, files, mode, baseline, className, style } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  /** What the handle and the prop updates act on while the box is mounted. */
  const live = useRef<ContractController | null>(null);
  const look = useRef<Look | null>(null);
  const [view, setView] = useState<View | null>(null);

  useLayoutEffect(() => {
    latest.current = props;
  });

  // A layout effect: a host's `setFiles` from its own mount effect comes after `open`, never before.
  useLayoutEffect(() => {
    const host = hostRef.current!;
    const emit = (event: ArchCanvasEvent) => latest.current.onEvent?.(event);

    const release = claimPage();
    if (release === null) {
      const parts = prepareShadow(host);
      const theme = latest.current.theme;
      applyEmbedTheme(parts.box, theme);
      look.current = { box: parts.box, theme: JSON.stringify(theme ?? null), send: null };
      emit({ type: 'error', code: 'one-per-page', message: ONE_PER_PAGE, fatal: true });
      setView({ kind: 'card', app: parts.app, message: ONE_PER_PAGE });
      return () => {
        look.current = null;
        parts.shadow.replaceChildren();
      };
    }

    // What the mount has taken, each with its undo: the unmount undoes them all, last first, and so does a step that throws.
    const taken: (() => void)[] = [release];
    const undo = () => {
      live.current = null;
      look.current = null;
      for (const step of taken.splice(0).reverse()) step();
    };
    try {
      // The page's one uiStore: a box mounted after another starts clean.
      useUiStore.setState(useUiStore.getInitialState(), true);
      addFonts();
      const parts = prepareShadow(host);
      taken.push(() => {
        parts.shadow.replaceChildren();
        parts.shadow.adoptedStyleSheets = [];
      });
      const session = createSession();
      taken.push(() => session.dispose());
      const gate = createGate(emit, (message) =>
        setView((v) => (v?.kind === 'live' && v.session === session ? { ...v, failure: message } : v)),
      );
      const controller = createContractController(session, { onEvent: gate.send });
      taken.push(() => controller.dispose());
      installSettings(controller.settingsPort(latest.current.settings ?? {}));
      const { box, app, popups } = parts;
      const guest = createEmbedGuest({ box, app, popups, openExternal: controller.openExternal });
      taken.push(() => guest.dispose());
      const theme = latest.current.theme;
      report(applyEmbedTheme(parts.box, theme), gate.send);
      taken.push(followLayoutSizing(parts.box));
      taken.push(watchBoxWidth(guest));
      live.current = controller;
      look.current = { box: parts.box, theme: JSON.stringify(theme ?? null), send: gate.send };
      setView({ kind: 'live', app: parts.app, session, guest, release: gate.release, failure: null });
      const { contractVersion, files, mode, baseline } = latest.current;
      void controller.open({ contractVersion, files, mode, baseline });
    } catch (error) {
      undo();
      throw error;
    }
    return undo;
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
    live.current?.update({ contractVersion, files, mode, baseline });
  }, [contractVersion, files, mode, baseline]);

  // Keyed on the theme's JSON, so a host handing a new but equal object each render applies nothing.
  const theme = JSON.stringify(props.theme ?? null);
  useLayoutEffect(() => {
    const current = look.current;
    if (!current || current.theme === theme) return;
    current.theme = theme;
    const applied = applyEmbedTheme(current.box, latest.current.theme);
    if (current.send) report(applied, current.send);
  }, [theme]);

  return (
    <>
      <div ref={hostRef} className={className} style={style} />
      {view &&
        createPortal(
          view.kind === 'card' ? (
            <Card message={view.message} />
          ) : (
            <SessionProvider session={view.session}>
              <GuestProvider guest={view.guest}>
                <Body release={view.release} failure={view.failure} />
              </GuestProvider>
            </SessionProvider>
          ),
          view.app,
        )}
    </>
  );
}

/**
 * The session's workbench once its project is loaded; until then, the message of what went wrong, if anything did.
 * Memoized: its props change only with the view, so a host's re-render doesn't re-render the workbench.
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
