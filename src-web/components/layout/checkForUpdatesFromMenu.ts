import { useRegistryStore, computeEffectiveUpdateCount } from '@/store/registryStore';
import { checkForUpdates, useRegistryStatusStore } from '@/shell/registryService';
import { currentSession } from '@/shell/currentSession';
import { useUiStore } from '@/store/uiStore';
import { projectWritable } from '@/store/editGate';
import { VIEW_ONLY_TEXT } from '@/platform/projectSource';

/**
 * Registry › Check for Updates: opens the registry dialog, runs the check, and says what it found
 * in the dialog's status line. The check at startup stays silent; this is the one the user asked for.
 */
export async function checkForUpdatesFromMenu(): Promise<void> {
  const ui = useUiStore.getState();
  ui.openRegistryStatusDialog();

  // A view-only project makes no requests, so no check runs; say so rather than "no updates".
  if (!projectWritable()) {
    ui.setNotification({ type: 'error', message: VIEW_ONLY_TEXT });
    return;
  }

  const installed = useRegistryStore.getState().remoteInstalledVersions.size;
  if (installed === 0) {
    ui.setNotification({
      type: 'success',
      message: 'No community node types are installed, so there is nothing to update.',
    });
    return;
  }

  await checkForUpdates(currentSession());
  // Closed while the check ran: the result has nowhere to show, and must not turn up later in the Registry panel.
  if (!useUiStore.getState().showRegistryStatusDialog) return;

  const { availableUpdates, updatesCheckStatus } = useRegistryStore.getState();
  const { pinnedVersions } = useRegistryStatusStore.getState();
  if (updatesCheckStatus === 'error') {
    ui.setNotification({
      type: 'error',
      message: "Couldn't reach the community registry, so updates weren't checked.",
    });
    return;
  }

  const count = computeEffectiveUpdateCount(availableUpdates, pinnedVersions);
  ui.setNotification({
    type: 'success',
    message:
      count > 0
        ? `${count} update${count === 1 ? '' : 's'} available.`
        : `No updates found for your ${installed} community node type${installed === 1 ? '' : 's'}.`,
  });
}
