import { createStore, type StoreApi } from 'zustand';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';

export type ToolMode = 'select' | 'pan';

export interface ToolState {
  mode: ToolMode;
  setMode: (mode: ToolMode) => void;
}

export function createToolStore(_session: Session): StoreApi<ToolState> {
  return createStore<ToolState>()((set) => ({
    mode: 'select',
    setMode: (mode) => set({ mode }),
  }));
}

export const useToolStore = sessionStore('tool');
