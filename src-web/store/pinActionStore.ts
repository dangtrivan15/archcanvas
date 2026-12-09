import { create } from 'zustand';

interface PinActionState {
  /** Why the last pin action (Update, View on GitHub, Forget token) failed; null when none did or it was dismissed. */
  error: string | null;
  setError(message: string): void;
  dismiss(): void;
}

export const usePinActionStore = create<PinActionState>((set) => ({
  error: null,
  setError: (message) => set({ error: message }),
  dismiss: () => set({ error: null }),
}));
