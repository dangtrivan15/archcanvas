import { useEffect, Fragment, useState } from 'react';
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
} from '@/components/ui/context-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useUiStore } from '@/store/uiStore';
import { useRegistryStore } from '@/store/registryStore';
import { applyUpdate, uninstallRemoteNodeDef, useRegistryStatusStore } from '@/shell/registryService';
import { useSession } from '@/session';
import { useFileStore } from '@/store/fileStore';
import { useAuthStore } from '@/store/authStore';
import { useRegistryActionBlock } from '@/store/connectivityStore';
import { useProjectWritable } from '@/store/editGate';
import { VIEW_ONLY_TEXT } from '@/platform/projectSource';
import { isKeycloakConfigured } from '@/core/auth/config';
import { AuthStatusSection } from '@/components/auth/AuthStatusSection';
import { RefreshCw, AlertTriangle, ArrowLeftRight, Layers, Trash2 } from 'lucide-react';

/** `checkingForUpdates`: an update check is running, so the status line says so until its result arrives. */
export function InstalledTab({ checkingForUpdates = false }: { checkingForUpdates?: boolean }) {
  const builtinCount = useRegistryStore((s) => s.builtinCount);
  const projectLocalCount = useRegistryStore((s) => s.projectLocalCount);
  const projectLocalKeys = useRegistryStore((s) => s.projectLocalKeys);
  const remoteInstalledCount = useRegistryStore((s) => s.remoteInstalledCount);
  const remoteInstalledKeys = useRegistryStore((s) => s.remoteInstalledKeys);
  const overrides = useRegistryStore((s) => s.overrides);
  const loadErrors = useRegistryStore((s) => s.loadErrors);
  const lockfile = useRegistryStore((s) => s.lockfile);
  const availableUpdates = useRegistryStore((s) => s.availableUpdates);
  const pinnedVersions = useRegistryStatusStore((s) => s.pinnedVersions);
  const dismissUpdate = useRegistryStatusStore((s) => s.dismissUpdate);
  const builtinKeys = useRegistryStore((s) => s.builtinKeys);
  const registry = useRegistryStore((s) => s.registry);
  const allDefs = registry?.list() ?? [];

  const fs = useFileStore((s) => s.fs);
  const session = useSession();

  const { isAuthenticated } = useAuthStore();
  // Update and Publish need the registry; Uninstall only needs the project to be writable.
  const blocked = useRegistryActionBlock();
  const writable = useProjectWritable();
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<{ namespace: string; name: string } | null>(null);
  const [uninstalling, setUninstalling] = useState(false);
  const notification = useUiStore((s) => s.notification);
  const clearNotification = useUiStore((s) => s.clearNotification);
  const keycloakEnabled = isKeycloakConfigured();

  // Auto-clear notification banner after 4 seconds
  useEffect(() => {
    if (!notification) return;
    const id = setTimeout(clearNotification, 4000);
    return () => clearTimeout(id);
  }, [notification, clearNotification]);

  function handleReload() {
    if (!fs) return;
    session.types.getState().reloadProjectLocal(fs);
  }

  const nodeDefKey = (def: { metadata: { namespace: string; name: string } }) =>
    `${def.metadata.namespace}/${def.metadata.name}`;

  const isExtra = (key: string) =>
    lockfile?.entries[key]?.source === 'remote-official' && !builtinKeys.has(key);

  // Group defs by source
  const builtinDefs = allDefs.filter(d => {
    const key = nodeDefKey(d);
    return !projectLocalKeys.has(key) && !remoteInstalledKeys.has(key) && !isExtra(key);
  });
  const projectLocalDefs = allDefs.filter(d => {
    const key = nodeDefKey(d);
    return projectLocalKeys.has(key);
  });
  const remoteInstalledDefs = allDefs.filter(d => {
    const key = nodeDefKey(d);
    return remoteInstalledKeys.has(key) || isExtra(key);
  });

  return (
    <>
      <AuthStatusSection />
      {checkingForUpdates ? (
        <div className="mx-3 mt-2 rounded bg-muted px-3 py-2 text-xs text-muted-foreground" role="status">
          Checking for updates…
        </div>
      ) : notification && (
        <div
          className={`mx-3 mt-2 rounded px-3 py-2 text-xs ${
            notification.type === 'success'
              ? 'bg-success text-success-foreground'
              : 'bg-destructive/10 text-destructive'
          }`}
          role="status"
        >
          {notification.message}
        </div>
      )}

      {/* Summary badges */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="inline-flex items-center gap-1 rounded bg-info px-2 py-0.5 text-xs font-medium text-info-foreground">
          <Layers className="size-3" /> {builtinCount} built-in
        </span>
        {projectLocalCount > 0 && (
          <span className="inline-flex items-center gap-1 rounded bg-success px-2 py-0.5 text-xs font-medium text-success-foreground">
            {projectLocalCount} project-local
          </span>
        )}
        {overrides.length > 0 && (
          <span className="inline-flex items-center gap-1 rounded bg-warning px-2 py-0.5 text-xs font-medium text-warning-foreground">
            <ArrowLeftRight className="size-3" /> {overrides.length} override{overrides.length > 1 ? 's' : ''}
          </span>
        )}
        {remoteInstalledCount > 0 && (
          <span className="inline-flex items-center gap-1 rounded bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">
            {remoteInstalledCount} community
          </span>
        )}
        {loadErrors.length > 0 && (
          <span className="inline-flex items-center gap-1 rounded bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
            <AlertTriangle className="size-3" /> {loadErrors.length} error{loadErrors.length > 1 ? 's' : ''}
          </span>
        )}
      </div>

      {/* Errors section */}
      {loadErrors.length > 0 && (
        <div className="space-y-1">
          <p className="text-sm font-medium text-destructive">Validation Errors</p>
          {loadErrors.map((err, i) => (
            <div key={i} className="flex items-start gap-2 rounded border border-destructive/30 bg-destructive/5 p-2 text-xs">
              <AlertTriangle className="size-3 mt-0.5 shrink-0 text-destructive" />
              <div>
                <span className="font-medium text-card-foreground">{err.file}</span>
                <p className="text-muted-foreground">{err.message}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Project-local types */}
      {projectLocalDefs.length > 0 && (
        <div className="space-y-1">
          <p className="text-sm font-medium text-card-foreground">Project-Local Types</p>
          {isAuthenticated && keycloakEnabled && (
            <p className="px-2 pb-1 text-[10px] text-muted-foreground">
              Right-click a NodeDef to publish it to the community registry
            </p>
          )}
          <div className="space-y-0.5">
            {projectLocalDefs.map(def => {
              const key = nodeDefKey(def);
              const isOverride = overrides.includes(key);

              const rowContent = (
                <div
                  className="flex items-center justify-between rounded px-2 py-1 text-xs hover:bg-accent/30"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-card-foreground">{key}</span>
                    <span className="text-muted-foreground">{def.metadata.displayName}</span>
                  </div>
                  {isOverride && (
                    <span className="inline-flex items-center gap-1 text-warning-foreground" title="Overrides built-in type">
                      <ArrowLeftRight className="size-3" /> override
                    </span>
                  )}
                </div>
              );

              if (isAuthenticated && keycloakEnabled) {
                return (
                  <ContextMenu key={key}>
                    <ContextMenuTrigger asChild>
                      {rowContent}
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuItem
                        disabled={!!blocked}
                        onSelect={() => useUiStore.getState().openPublishNodeDefDialog(def)}
                      >
                        Publish to Registry{blocked ? ` — ${blocked}` : ''}
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                );
              }

              return <Fragment key={key}>{rowContent}</Fragment>;
            })}
          </div>
        </div>
      )}

      {/* Explicitly installed types */}
      {remoteInstalledDefs.length > 0 && (
        <div className="space-y-1">
          <p className="text-sm font-medium text-card-foreground">
            {remoteInstalledDefs.some(def => isExtra(nodeDefKey(def))) ? 'Registry Types' : 'Community-Installed'} ({remoteInstalledDefs.length})
          </p>
          <div className="space-y-0.5">
            {remoteInstalledDefs.map(def => {
              const key = nodeDefKey(def);
              const entry = lockfile?.entries[key];
              const latestVer = availableUpdates.get(key);
              const isPinned = latestVer !== undefined && pinnedVersions.get(key) === latestVer;
              const hasUpdate = !!latestVer && !isPinned;
              const isApplying = applyingKey === key;

              return (
                <div key={key} className="flex items-center justify-between rounded px-2 py-1 text-xs hover:bg-accent/30">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-card-foreground">{key}</span>
                    <span className="text-muted-foreground">{def.metadata.displayName}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {isExtra(key) && <span className="text-muted-foreground">Official</span>}
                    {hasUpdate && (
                      <span className="text-warning-foreground font-mono">
                        v{entry?.version} → v{latestVer}
                      </span>
                    )}
                    {entry && !hasUpdate && (
                      <span className="text-muted-foreground font-mono">v{entry.version}</span>
                    )}
                    {hasUpdate && (
                      <>
                        <button
                          disabled={isApplying || !fs || !!blocked}
                          title={blocked ?? undefined}
                          onClick={async () => {
                            if (!fs) return;
                            setApplyingKey(key);
                            try {
                              await applyUpdate(session, fs, def.metadata.namespace, def.metadata.name);
                              useUiStore.getState().setNotification({ message: `${key} updated to v${latestVer}`, type: 'success' });
                            } catch (err) {
                              useUiStore.getState().setNotification({ message: `Update failed: ${err instanceof Error ? err.message : String(err)}`, type: 'error' });
                            } finally {
                              setApplyingKey(null);
                            }
                          }}
                          className="rounded px-1.5 py-0.5 text-xs font-medium border border-primary text-primary hover:bg-primary hover:text-primary-foreground disabled:opacity-50"
                        >
                          {isApplying ? 'Updating…' : 'Update'}
                        </button>
                        <button
                          disabled={isApplying}
                          onClick={() => dismissUpdate(key, latestVer!)}
                          className="rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-accent/50 disabled:opacity-50"
                          title="Dismiss this update"
                        >
                          Dismiss
                        </button>
                      </>
                    )}
                    <button
                      onClick={() => setUninstallTarget({ namespace: def.metadata.namespace, name: def.metadata.name })}
                      disabled={!writable}
                      className="rounded p-1 text-muted-foreground hover:bg-accent/50 hover:text-destructive transition-colors disabled:opacity-50 disabled:hover:text-muted-foreground"
                      title={writable ? `Uninstall ${key}` : VIEW_ONLY_TEXT}
                      data-testid={`uninstall-btn-${key}`}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <Dialog open={!!uninstallTarget} onOpenChange={(v) => !v && !uninstalling && setUninstallTarget(null)}>
        <DialogContent className="max-w-md" data-testid="uninstall-confirm-dialog">
          {uninstallTarget && (() => {
            const tk = `${uninstallTarget.namespace}/${uninstallTarget.name}`;
            const collidesWithBuiltin = builtinKeys.has(tk);
            return (
              <>
                <DialogHeader>
                  <DialogTitle>Uninstall {tk}?</DialogTitle>
                  <DialogDescription>
                    The file{' '}
                    <span className="font-mono text-xs">archcanvas/nodedefs/{uninstallTarget.namespace}-{uninstallTarget.name}.yaml</span>{' '}
                    will be removed and the lockfile entry cleared.
                    {collidesWithBuiltin && (
                      <>
                        {' '}The built-in <span className="font-mono text-xs">{tk}</span> will be used instead.
                      </>
                    )}{' '}
                    You can re-install from the Community tab at any time.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <button
                    onClick={() => setUninstallTarget(null)}
                    disabled={uninstalling}
                    className="rounded border border-border px-3 py-1.5 text-xs font-medium text-card-foreground hover:bg-accent/50 pressable disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={async () => {
                      if (!fs) return;
                      setUninstalling(true);
                      try {
                        await uninstallRemoteNodeDef(session, fs, uninstallTarget.namespace, uninstallTarget.name);
                        useUiStore.getState().setNotification({ message: `${tk} uninstalled`, type: 'success' });
                        setUninstallTarget(null);
                      } catch (err) {
                        useUiStore.getState().setNotification({ message: `Uninstall failed: ${err instanceof Error ? err.message : String(err)}`, type: 'error' });
                      } finally {
                        setUninstalling(false);
                      }
                    }}
                    disabled={uninstalling || !fs}
                    className="rounded bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground hover:bg-destructive/90 pressable disabled:opacity-50"
                    data-testid="uninstall-confirm-btn"
                  >
                    {uninstalling ? 'Uninstalling…' : 'Uninstall'}
                  </button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Built-in types (scrollable for brevity) */}
      <div className="space-y-1">
        <p className="text-sm font-medium text-card-foreground">Built-in Types ({builtinDefs.length})</p>
        <div className="max-h-40 overflow-y-auto space-y-0.5 rounded border border-border p-1">
          {builtinDefs.map(def => {
            const key = nodeDefKey(def);
            return (
              <div key={key} className="flex items-center gap-2 px-2 py-0.5 text-xs">
                <span className="font-mono text-card-foreground">{key}</span>
                <span className="text-muted-foreground">{def.metadata.displayName}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center justify-between pt-2 border-t border-border">
        <span className="text-xs text-muted-foreground">
          archcanvas/nodedefs/
        </span>
        <button
          data-testid="registry-reload-btn"
          onClick={handleReload}
          disabled={!fs}
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-card-foreground transition-colors hover:bg-accent/50 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <RefreshCw className="size-3" />
          Reload
        </button>
      </div>
    </>
  );
}
