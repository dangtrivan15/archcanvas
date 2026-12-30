import { createStore, type StoreApi } from 'zustand';
import type { JobEdit } from '@/core/graph/jobEdits';
import type { EngineResult } from '@/core/graph/types';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';
import { viewOf } from './combinedCanvas';

export interface JobDialogRequest {
  kind: 'merge' | 'move' | 'split';
  title: string;
  nameLabel: string;
  /** The name the input starts with. */
  proposed: string;
  /** Job names the node it lands on already has. */
  taken: readonly string[];
  notes: string[];
  confirmLabel: string;
}

/**
 * What a job gesture does once it ends: shows a refusal at once (`refused`, for an edit that no name could make),
 * or asks `request` and makes `edit` with the name given.
 */
export type JobAsk = { refused: EngineResult } | { request: JobDialogRequest; edit: (name: string) => JobEdit };

/** `'dismissed'`: the request went stale, so nothing at all may be written for it. */
export type JobDialogAnswer = { choice: 'confirm'; name: string } | { choice: 'decline' } | { choice: 'dismissed' };

export interface JobDialogState {
  pending: JobDialogRequest | null;
  /**
   * Shows `req` until it is answered. A request already showing is dismissed first; this one is
   * dismissed when the current canvas changes, or what that canvas shows does (a disk reload, an
   * undo, or in an extending project a base update).
   */
  ask(req: JobDialogRequest): Promise<JobDialogAnswer>;
  answer(answer: JobDialogAnswer): void;
  dismiss(): void;
}

const DISMISSED: JobDialogAnswer = { choice: 'dismissed' };

/** The pending job-dialog request of one open project; disposing the session dismisses it. */
export function createJobDialogStore(session: Session): StoreApi<JobDialogState> {
  // The open request's resolver: internal coordination, not reactive state.
  let settle: ((answer: JobDialogAnswer) => void) | null = null;
  session.own(() => settle?.(DISMISSED));

  return createStore<JobDialogState>()((set) => ({
    pending: null,

    ask(req) {
      // The cleanup has already run; a request now would never settle.
      if (session.disposed) return Promise.resolve(DISMISSED);
      settle?.(DISMISSED);
      const canvasId = session.navigation.getState().currentCanvasId;
      const data = session.file.getState().getCanvas(canvasId)?.data;
      const view = viewOf(session, canvasId);
      // The caller decided what to ask from this canvas as it is now; any change makes the answer meaningless.
      const stale = () =>
        session.navigation.getState().currentCanvasId !== canvasId ||
        session.file.getState().getCanvas(canvasId)?.data !== data ||
        viewOf(session, canvasId) !== view;

      return new Promise<JobDialogAnswer>((resolve) => {
        const check = () => {
          if (stale()) done(DISMISSED);
        };
        const unsubscribe = [session.file, session.navigation, session.base].map((store) => store.subscribe(check));
        const done = (answer: JobDialogAnswer) => {
          if (settle !== done) return;
          settle = null;
          for (const off of unsubscribe) off();
          set({ pending: null });
          resolve(answer);
        };
        settle = done;
        set({ pending: req });
      });
    },

    answer(answer) {
      settle?.(answer);
    },

    dismiss() {
      settle?.(DISMISSED);
    },
  }));
}

export const useJobDialogStore = sessionStore('jobDialog');
