import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { onTestFinished } from 'vitest';
import { SessionProvider, type Session } from '@/session';
import { createEmbedGuest, GuestProvider, type Guest } from '@/guest';
import { FeaturesProvider, type WorkbenchFeatures } from '@/workbench/features';
import { websiteFeatures } from '@/website/features';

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
 * An embed guest for one test, mounted in `document.body`. Call it in a test or a `beforeEach`: it is removed when the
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
  onTestFinished(() => host.remove());
  return { guest, host, root, box, app, popups, opened };
}

/**
 * Renders `ui` into the embed's `app`, under `session` and the embed's guest. `screen` doesn't look into shadow roots:
 * query with `within(guest.box)`.
 */
export function renderInGuest(
  ui: ReactElement,
  { session, guest, features = websiteFeatures }: { session: Session; guest: MountedEmbed; features?: WorkbenchFeatures },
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
