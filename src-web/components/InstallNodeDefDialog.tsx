import { useEffect, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/Button';
import { useUiStore } from '@/store/uiStore';
import { useRegistryStore } from '@/store/registryStore';
import { missingJobInstalls } from '@/core/registry/installer';
import { installRemoteNodeDef } from '@/shell/registryService';
import { useSession } from '@/session';
import { useFileStore } from '@/store/fileStore';
import { useRegistryActionBlock } from '@/store/connectivityStore';

export function InstallNodeDefDialog() {
  const open = useUiStore((s) => s.showInstallNodeDefDialog);
  const summary = useUiStore((s) => s.pendingInstall);
  const close = useUiStore((s) => s.closeInstallNodeDefDialog);
  const fs = useFileStore((s) => s.fs);
  const session = useSession();
  const builtinKeys = useRegistryStore((s) => s.builtinKeys);
  const [missingJobs, setMissingJobs] = useState<ReturnType<typeof missingJobInstalls>>([]);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocked = useRegistryActionBlock();

  const collidesWithBuiltin = !!summary && !summary.isOfficial && builtinKeys.has(`${summary.namespace}/${summary.name}`);

  // Keep a ref to the last non-null summary so the dialog content remains
  // visible during the close animation (Radix animates open→false before
  // unmounting, but closeInstallNodeDefDialog clears pendingInstall at the
  // same time as it sets showInstallNodeDefDialog:false).
  const summaryRef = useRef(summary);
  if (summary) summaryRef.current = summary;
  const displaySummary = summaryRef.current;

  // Reset transient state whenever the dialog opens so stale errors from a
  // previous session are never shown on a fresh open.
  useEffect(() => {
    if (open) {
      setMissingJobs([]);
      setError(null);
      setInstalling(false);
    }
  }, [open]);

  async function handleConfirm() {
    if (!fs || !displaySummary || blocked) return;
    setInstalling(true);
    setError(null);
    try {
      await installRemoteNodeDef(session, fs, displaySummary);
      const types = session.types.getState();
      const key = `${displaySummary.namespace}/${displaySummary.name}`;
      const def = types.resolve(key);
      const missing = def ? missingJobInstalls(def, types, types.lockfile?.entries[key]?.source === 'remote-official') : [];
      if (missing.length) setMissingJobs(missing);
      else close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Install failed');
    } finally {
      setInstalling(false);
    }
  }

  if (missingJobs.length) {
    return (
      <Dialog open={open} onOpenChange={v => !v && close()}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Installed with missing job types</DialogTitle>
            <DialogDescription>
              Install these job types from the registry or run the commands below.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-60 overflow-auto text-sm">
            {missingJobs.map(job => <li key={job.key}><code>{job.command}</code></li>)}
          </ul>
          <DialogFooter><Button size="sm" onClick={close}>Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{displaySummary?.isOfficial ? 'Install Official NodeDef' : 'Install Community NodeDef'}</DialogTitle>
          <DialogDescription>
            This definition will be downloaded from{' '}
            <span className="font-mono text-xs">registry.archcanvas.dev</span> and saved to{' '}
            <span className="font-mono text-xs">archcanvas/nodedefs/</span>.
            {displaySummary?.isOfficial && ' The app will automatically check for updates.'}
          </DialogDescription>
        </DialogHeader>

        {displaySummary && (
          <div className="space-y-2 rounded border border-border bg-muted/30 p-3 text-sm">
            <div className="flex items-center gap-2">
              <span className="w-24 text-muted-foreground">Name</span>
              <span className="font-mono">
                {displaySummary.namespace}/{displaySummary.name}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-24 text-muted-foreground">Version</span>
              <span className="font-mono">v{displaySummary.latestVer}</span>
            </div>
            {displaySummary.displayName && (
              <div className="flex items-center gap-2">
                <span className="w-24 text-muted-foreground">Display</span>
                <span>{displaySummary.displayName}</span>
              </div>
            )}
            {displaySummary.description && (
              <p className="pt-1 text-xs text-muted-foreground">{displaySummary.description}</p>
            )}
          </div>
        )}

        {collidesWithBuiltin && displaySummary && (
          <div
            className="rounded border border-warning-border bg-warning p-3 text-xs text-warning-foreground"
            role="alert"
            data-testid="install-override-warning"
          >
            <p className="font-medium">
              Overrides built-in <span className="font-mono">{displaySummary.namespace}/{displaySummary.name}</span>
            </p>
            <p className="mt-1 text-warning-foreground">
              ArchCanvas ships a built-in <span className="font-mono">{displaySummary.namespace}/{displaySummary.name}</span>.
              Installing this community version will replace it on this canvas. The built-in remains available —
              uninstall the community version to restore it.
            </p>
          </div>
        )}

        {error && (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        )}

        {blocked && (
          <p className="text-xs text-muted-foreground" data-testid="install-blocked-reason">
            {blocked}
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={close} disabled={installing}>
            Cancel
          </Button>
          <Button
            data-testid="install-nodedef-confirm"
            size="sm"
            onClick={handleConfirm}
            disabled={installing || !fs || !!blocked}
          >
            {installing
              ? 'Installing…'
              : collidesWithBuiltin
                ? 'Override and Install'
                : 'Install'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
