import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { onTestFinished } from 'vitest';
import { SessionProvider, type Session } from '@/session';
import { createEmbedGuest, GuestProvider, type Guest } from '@/guest';
import { FeaturesProvider, NO_FEATURES, type WorkbenchFeatures } from '@/workbench/features';

/** A workbench box behind a shadow root, as a host page mounts one, with the guest made from it. */
export interface MountedEmbed {
  guest: Guest;
  /** The host page's element that holds the shadow root. */
  host: HTMLElement;
  root: ShadowRoot;
  /** `.ac-root`: the key target, holding `app` and `popups`. */
  box: HTMLElement;
  app: HTMLElement;
  popups: HTMLElement;
  /** Each URL the guest's `openExternal` was asked to open. */
  opened: string[];
}

/**
 * An embed guest for one test, mounted in `document.body`. Call it in a test or a `beforeEach`: it is disposed and removed when the
 * test finishes, after the file's `afterEach` hooks have unmounted what was rendered into it.
 */
export function mountEmbedGuest(): MountedEmbed {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: 'open' });
  const box = document.createElement('div');
  box.className = 'ac-root';
  const app = document.createElement('div');
  const popups = document.createElement('div');
  box.append(app, popups);
  root.appendChild(box);
  const opened: string[] = [];
  const guest = createEmbedGuest({ box, app, popups, openExternal: (url) => opened.push(url) });
  // A test that disposes the guest itself finds a second dispose does nothing.
  const dispose = guest.dispose.bind(guest);
  let disposed = false;
  guest.dispose = () => {
    if (disposed) return;
    disposed = true;
    dispose();
  };
  onTestFinished(() => {
    guest.dispose();
    host.remove();
  });
  return { guest, host, root, box, app, popups, opened };
}

/**
 * Renders `ui` into the embed's `app`, under `session` and the embed's guest. `screen` doesn't look into shadow roots:
 * query with `within(guest.box)`.
 */
export function renderInGuest(
  ui: ReactElement,
  { session, guest, features = NO_FEATURES }: { session: Session; guest: MountedEmbed; features?: WorkbenchFeatures },
): RenderResult {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider session={session}>
      <FeaturesProvider value={features}>
        <GuestProvider guest={guest.guest}>{children}</GuestProvider>
      </FeaturesProvider>
    </SessionProvider>
  );
  return render(ui, { container: guest.app, wrapper });
}

/**
 * An event as a listener outside a shadow root receives one that began inside it. A browser retargets `target` to the
 * shadow host and keeps the real path in `composedPath()`; happy-dom does neither (design section 8). So: dispatch at the
 * host, and give the event the path a browser would: `inner`, its ancestors up through the shadow root, the host, then
 * the page up to the window. Reads of `target` see the host, as they do in a browser. Pass an event type, or an event
 * of your own when it must be a `KeyboardEvent`, a `MouseEvent`, and so on.
 */
export function fromInside(inner: Element, type: string | Event, init: EventInit = {}): Event {
  const path: EventTarget[] = [];
  let node: Node | null = inner;
  let host: Element | null = null;
  while (node) {
    path.push(node);
    if (node instanceof ShadowRoot) {
      host ??= node.host;
      node = node.host;
    } else node = node.parentNode;
  }
  path.push(window);
  const event = typeof type === 'string' ? new Event(type, { bubbles: true, cancelable: true, composed: true, ...init }) : type;
  Object.defineProperty(event, 'composedPath', { value: () => path });
  if (host === null) throw new Error('fromInside: the element is not inside a shadow root');
  host.dispatchEvent(event);
  return event;
}
