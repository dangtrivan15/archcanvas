import { createStore, type StoreApi } from 'zustand';
import type { ClipboardPayload } from '@/core/graph/clipboard';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';

export interface ClipboardStoreState {
  /** The current clipboard contents, or null if empty. */
  payload: ClipboardPayload | null;

  /** Replace the clipboard contents. */
  setPayload(payload: ClipboardPayload): void;

  /** Clear the clipboard. */
  clear(): void;
}

export function createClipboardStore(_session: Session): StoreApi<ClipboardStoreState> {
  return createStore<ClipboardStoreState>()((set) => ({
    payload: null,

    setPayload(payload) {
      set({ payload });
    },

    clear() {
      set({ payload: null });
    },
  }));
}

export const useClipboardStore = sessionStore('clipboard');
