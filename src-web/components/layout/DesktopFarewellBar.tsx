import { useState } from 'react';
import { isTauriRuntime } from '@/platform/filePicker';
import { createUrlLauncher } from '@/platform/urlLauncher';

const WEB_APP_URL = 'https://app.archcanvas.dev';

const BUTTON =
  'ml-2 rounded border border-current px-1.5 py-0.5 font-medium hover:bg-white/10 cursor-pointer';

/** Tells desktop users the app is retiring. Never renders on the web. Dismissal lasts for the session only. */
export function DesktopFarewellBar() {
  const [dismissed, setDismissed] = useState(false);

  if (!isTauriRuntime() || dismissed) return null;

  return (
    <div
      role="status"
      className="fixed inset-x-0 bottom-0 z-50 flex items-center border-t border-blue-800 bg-blue-950 px-3 py-1.5 text-xs text-blue-300"
    >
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
        className="ml-auto cursor-pointer px-1 hover:bg-white/10"
        onClick={() => setDismissed(true)}
      >
        ×
      </button>
    </div>
  );
}
