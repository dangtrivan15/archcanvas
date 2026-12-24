import { create } from 'zustand';
import { useProjectWritable } from '@/store/editGate';
import { VIEW_ONLY_TEXT } from '@/platform/projectSource';

/** Shown, as the reason, on anything that only works with a connection while offline. */
export const NEEDS_CONNECTION = 'Needs a connection';

interface ConnectivityState {
  /** What the browser reports; true where there is no browser to ask. */
  online: boolean;
  /** This page came from the saved copy, with the time that copy was built. */
  startedFromCache: { savedAt: string } | null;
  /** A newer build than this page's is installed and waiting. */
  updateWaiting: boolean;
}

/** Plain state: the shell's `watchConnectivity()` feeds it. */
export const useConnectivityStore = create<ConnectivityState>(() => ({
  online: true,
  startedFromCache: null,
  updateWaiting: false,
}));

/** For code outside React, read at the moment of use. */
export const isOnline = (): boolean => useConnectivityStore.getState().online;

/**
 * Why a button that installs, updates or publishes registry node types can't be used right now, or
 * null when it can. View only comes first: coming back online would not change it.
 */
export function useRegistryActionBlock(): string | null {
  const writable = useProjectWritable();
  const online = useConnectivityStore((s) => s.online);
  return !writable ? VIEW_ONLY_TEXT : !online ? NEEDS_CONNECTION : null;
}
