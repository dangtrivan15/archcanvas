import { createStore, type StoreApi } from 'zustand';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';

export interface PinActionState {
  /** Why the last pin action (Update, View on GitHub, Forget token) failed; null when none did or it was dismissed. */
  error: string | null;
  setError(message: string): void;
  dismiss(): void;
}

export function createPinActionStore(_session: Session): StoreApi<PinActionState> {
  return createStore<PinActionState>()((set) => ({
    error: null,
    setError: (message) => set({ error: message }),
    dismiss: () => set({ error: null }),
  }));
}

export const usePinActionStore = sessionStore('pinAction');
