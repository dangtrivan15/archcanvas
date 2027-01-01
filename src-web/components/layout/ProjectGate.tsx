import { useEffect, useRef } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useFileStore } from '@/store/fileStore';
import { useOpenStore } from '@/shell/openStore';
import { Shine } from '@/components/ui/shine';
import { AnimatedBanner } from '@/components/ui/animated-banner';
import { X } from 'lucide-react';
import { AppUpdatedBanner } from './AppUpdatedBanner';
import { FileErrorBanner } from './FileErrorBanner';
import { CopyFolderInput } from './CopyFolderInput';
import { ReplaceCopyDialog } from './ReplaceCopyDialog';
import { copiedWhen, sharedCopyNames } from '@/lib/relativeTime';
import { isDirectoryPickerSupported } from '@/platform/filePicker';
import { localFolderSource } from '@/platform/projectSource';
import { duration, ease } from '@/lib/motion';

/**
 * Full-screen gate shown when no project is open (fileStore.fs === null).
 *
 * Provides a single "Open…" action that picks a directory. The system
 * auto-detects new vs existing projects by checking for archcanvas/main.yaml.
 * Without folder access (Safari, Firefox, every iPad browser) it is "Open a folder
 * to view" instead: the folder's project is copied and opened view only.
 *
 * Shows error state if the last open attempt failed.
 *
 * Handles URL params for multi-tab/window flow:
 * - ?open=<key> — opens the folder another tab picked and saved under <key> (Open… with a
 *   project already open: the picker can only show in the tab that was clicked)
 * - ?recent=<key> — loads project from IndexedDB handle (web Open Recent)
 */
export function ProjectGate() {
  const status = useFileStore((s) => s.status);
  const sessionError = useFileStore((s) => s.error);
  // The card shows once a failure has put the screen in its error state, and any failure after it: the page's
  // failure to reach a project, else the project's own load failure.
  const error = useOpenStore((s) => (s.errorCard || status === 'error' ? s.error : null)) ?? (status === 'error' ? sessionError : null);
  const recentProjects = useOpenStore((s) => s.recentProjects);
  const pendingAccess = useOpenStore((s) => s.pendingAccess);
  const busy = status === 'loading' || !!pendingAccess;
  const sharedNames = sharedCopyNames(recentProjects);
  const actionFired = useRef(false);
  const prefersReduced = useReducedMotion();

  // Auto-trigger from URL param (one-project-per-tab)
  useEffect(() => {
    (async () => {
      if (actionFired.current) return;

      const params = new URLSearchParams(window.location.search);

      // URL params
      const openKey = params.get('open');
      const recentKey = params.get('recent');
      if (!openKey && !recentKey) return;

      actionFired.current = true;

      // Clear the params from the URL so they don't re-trigger on navigation
      params.delete('open');
      params.delete('recent');
      const nextSearch = params.toString();
      const nextUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : '');
      window.history.replaceState({}, '', nextUrl);

      if (openKey) {
        try {
          const { getHandle, removeHandle, requestHandlePermission } = await import('../../platform/handleStore');
          const handle = await getHandle(openKey).finally(() => removeHandle(openKey).catch(() => {})); // one use
          if (!handle) {
            useOpenStore.getState().reportLoadFailure(
              'The folder to open did not reach this tab. Choose it again with Open….',
            );
            return;
          }
          // Granted in the tab where it was picked; the grant holds for the whole site.
          const perm = await requestHandlePermission(handle);
          if (perm !== 'granted') {
            useOpenStore.getState().reportLoadFailure('Permission denied for this project folder.');
            return;
          }
          const { WebFileSystem } = await import('../../platform/webFileSystem');
          await useOpenStore.getState().openPickedFolder(localFolderSource(new WebFileSystem(handle)));
        } catch (err) {
          useOpenStore.getState().reportLoadFailure(
            `Couldn't open the folder: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } else if (recentKey) {
        try {
          const { getHandle, requestHandlePermission } = await import('../../platform/handleStore');
          const handle = await getHandle(recentKey);
          if (!handle) {
            useOpenStore.getState().reportLoadFailure('Recent project no longer accessible.');
            return;
          }
          const perm = await requestHandlePermission(handle);
          if (perm !== 'granted') {
            useOpenStore.getState().reportLoadFailure('Permission denied for this project folder.');
            return;
          }
          const { WebFileSystem } = await import('../../platform/webFileSystem');
          await useOpenStore.getState().reopenFolder(localFolderSource(new WebFileSystem(handle)));
        } catch (err) {
          useOpenStore.getState().reportLoadFailure(
            `Failed to open recent project: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    })();
  }, []);

  const pickerUnsupported = !isDirectoryPickerSupported();

  const fadeUp = (delay: number) =>
    prefersReduced
      ? {}
      : {
          initial: { opacity: 0, y: 8 } as const,
          animate: { opacity: 1, y: 0 } as const,
          transition: { duration: duration.moderate, delay, ease: ease.out },
        };

  return (
    <div className="flex h-screen flex-col items-center justify-center bg-background text-foreground">
      <div className="flex flex-col items-center gap-8">
        {/* Logo / Heading */}
        <div className="flex flex-col items-center gap-2">
          <motion.img
            src="/favicon.svg"
            alt="ArchCanvas logo"
            width={120}
            height={120}
            className="rounded-3xl"
            {...fadeUp(0)}
          />
          <motion.h1
            className="text-3xl font-bold tracking-tight"
            {...fadeUp(0.025)}
          >
            ArchCanvas
          </motion.h1>
          <motion.p
            className="text-sm text-muted-foreground"
            {...fadeUp(0.05)}
          >
            {pendingAccess && status !== 'loading' ? (
              <span role="status" className="block max-w-80 text-center">
                {pendingAccess === 'picker'
                  ? 'Waiting for the folder picker.'
                  : 'Waiting for folder permission.'}{' '}
                If no prompt appears, <button className="underline" onClick={() => window.location.reload()}>reload this tab</button>.
              </span>
            ) : 'Open a project folder to get started.'}
          </motion.p>
        </div>

        <AppUpdatedBanner className="w-80 rounded-md border px-4 py-3 text-sm" />
        <FileErrorBanner className="w-80 rounded-md border px-4 py-3 text-sm" />

        {/* Error banner */}
        <AnimatedBanner
          visible={!!error}
          variant="error"
          className="w-80 rounded-md border px-4 py-3 text-sm"
        >
          <p className="font-medium">Failed to load project</p>
          <p className="mt-1">{error}</p>
        </AnimatedBanner>

        {/* Loading indicator */}
        <AnimatePresence>
          {status === 'loading' && (
            <motion.p
              initial={prefersReduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={prefersReduced ? undefined : { opacity: 0 }}
              transition={{ duration: duration.moderate }}
              className="text-sm text-muted-foreground"
            >
              Loading project...
            </motion.p>
          )}
        </AnimatePresence>

        {pickerUnsupported ? (
          <motion.div className="flex w-72 flex-col items-center gap-3 text-center" {...fadeUp(0.075)}>
            <Shine enableOnHover color="white" opacity={0.15} duration={800}>
              <button
                className="w-64 rounded-md bg-accent px-4 py-3 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent/80 disabled:opacity-50"
                onClick={() => useOpenStore.getState().open()}
                disabled={busy}
              >
                Open a folder to view
              </button>
            </Shine>
            <p className="text-xs text-muted-foreground">
              ArchCanvas copies the project&apos;s <code className="font-mono">archcanvas</code> files and opens them view only.
            </p>
            <p className="text-xs text-muted-foreground">Adding ArchCanvas to the Home Screen keeps copies longer.</p>
          </motion.div>
        ) : (
          <motion.div className="flex flex-col gap-3" {...fadeUp(0.075)}>
            <Shine enableOnHover color="white" opacity={0.15} duration={800}>
              <button
                className="w-64 rounded-md bg-accent px-4 py-3 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent/80 disabled:opacity-50"
                onClick={() => useOpenStore.getState().open()}
                disabled={busy}
              >
                <span>Open{'\u2026'}</span>
                <span className="ml-2 text-xs text-muted-foreground">
                  {'\u2318'}O
                </span>
              </button>
            </Shine>
          </motion.div>
        )}

        {/* Recent projects: folders, and view-only copies in the site's storage */}
        {recentProjects.length > 0 && (
          <motion.div className="flex flex-col gap-1 w-64" {...fadeUp(0.1)}>
            <p className="text-xs text-muted-foreground mb-1">Recent</p>
            {recentProjects.map((rp) =>
              rp.kind === 'copy' && rp.copyId ? (
                <RecentCopy
                  key={rp.path}
                  name={rp.name}
                  copyId={rp.copyId}
                  copiedAt={rp.copiedAt}
                  nameShared={sharedNames.has(rp.name)}
                  disabled={busy}
                />
              ) : (
                <button
                  key={rp.path}
                  className="w-full rounded-md px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-accent/40 disabled:opacity-50"
                  onClick={() => useOpenStore.getState().openRecent(rp.path)}
                  disabled={busy}
                >
                  <span className="block truncate">{rp.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{rp.path}</span>
                </button>
              ),
            )}
          </motion.div>
        )}

        {/* What Open… shows without folder access, and what it asks when the project already has a copy */}
        <CopyFolderInput />
        <ReplaceCopyDialog />
      </div>
    </div>
  );
}

/**
 * A copy's Recent entry: opens with no pick, says when it was copied, and can be removed (which deletes the
 * copy). Copies of one project are told apart by their copy time (`nameShared`).
 */
function RecentCopy({
  name,
  copyId,
  copiedAt,
  nameShared,
  disabled,
}: {
  name: string;
  copyId: string;
  copiedAt?: number;
  nameShared: boolean;
  disabled: boolean;
}) {
  const when = copiedAt === undefined ? undefined : copiedWhen(copiedAt, nameShared);
  return (
    <div className="flex items-stretch rounded-md transition-colors hover:bg-accent/40">
      <button
        className="min-w-0 flex-1 px-3 py-2 text-left text-sm text-foreground disabled:opacity-50"
        title={copiedAt === undefined ? undefined : `Copied ${new Date(copiedAt).toLocaleString()}`}
        onClick={() => useOpenStore.getState().openCopy(copyId)}
        disabled={disabled}
      >
        <span className="block truncate">{name}</span>
        {/* Wraps rather than truncates, and never inside the time: a cut-off copy time tells copies apart no longer. */}
        <span className="block text-xs text-muted-foreground">
          {when === undefined ? 'view only' : <>view only · copied <span className="whitespace-nowrap">{when}</span></>}
        </span>
      </button>
      <button
        aria-label={when === undefined ? `Remove ${name}` : `Remove ${name}, copied ${when}`}
        title="Remove this copy"
        className="flex shrink-0 items-center justify-center rounded-md px-2 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50 pointer-coarse:min-w-11"
        onClick={() => useOpenStore.getState().removeCopy(copyId)}
        disabled={disabled}
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
