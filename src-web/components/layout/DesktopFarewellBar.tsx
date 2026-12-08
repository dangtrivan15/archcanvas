import { useState } from 'react';
import { AnimatedBanner } from '@/components/ui/animated-banner';
import { BUTTON } from '@/components/layout/DiskChangeBanner';
import { isTauriRuntime } from '@/platform/filePicker';
import { createUrlLauncher } from '@/platform/urlLauncher';

const WEB_APP_URL = 'https://app.archcanvas.dev';

/** Tells desktop users the app is retiring. Never renders on the web. Dismissal lasts for the session only. */
export function DesktopFarewellBar() {
  const [dismissed, setDismissed] = useState(false);

  if (!isTauriRuntime()) return null;

  return (
    <AnimatedBanner visible={!dismissed} variant="info" className="flex items-center border-border bg-accent text-accent-foreground">
      <span>
        <strong className="font-semibold">The desktop app is retiring</strong>{' '}
        <span>
          This is its last update. It keeps working, but ArchCanvas continues as a web app in Chrome, Edge or Brave, and as the archcanvas CLI.
        </span>
      </span>
      <button
        type="button"
        className={BUTTON}
        onClick={() => {
          createUrlLauncher()
            .open(WEB_APP_URL)
            .catch((err: unknown) => console.error('[DesktopFarewellBar] open failed', err));
        }}
      >
        Open the web app
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        className="ml-auto cursor-pointer px-1 hover:bg-foreground/10"
        onClick={() => setDismissed(true)}
      >
        ×
      </button>
    </AnimatedBanner>
  );
}
