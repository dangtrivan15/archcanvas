import { createStore, type StoreApi } from 'zustand';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';
import { viewOf } from './combinedCanvas';

export interface ZoneDialogRow {
  nodeId: string;
  nodeName: string;
  fromName: string;
  toName: string;
  trustBefore?: string;
  trustAfter?: string;
}

export interface ZoneDialogRequest {
  kind: 'move' | 'create';
  title: string;
  rows: ZoneDialogRow[];
  confirmLabel: string;
  declineLabel: string;
}

/** `'dismissed'`: the request went stale, so nothing at all may be written for it. */
export type ZoneDialogAnswer = 'confirm' | 'decline' | 'dismissed';

export interface ZoneDialogState {
  pending: ZoneDialogRequest | null;
  /**
   * Shows `req` until it is answered. A request already showing is dismissed first; this one is
   * dismissed when the current canvas changes, or what that canvas shows does (a disk reload, an
   * undo, or in an extending project a base update).
   */
  ask(req: ZoneDialogRequest): Promise<ZoneDialogAnswer>;
  answer(choice: 'confirm' | 'decline'): void;
  dismiss(): void;
}

/** The pending zone-dialog request of one open project; disposing the session dismisses it. */
export function createZoneDialogStore(session: Session): StoreApi<ZoneDialogState> {
  // The open request's resolver: internal coordination, not reactive state.
  let settle: ((answer: ZoneDialogAnswer) => void) | null = null;
  session.own(() => settle?.('dismissed'));

  return createStore<ZoneDialogState>()((set) => ({
    pending: null,

    ask(req) {
      // The cleanup has already run; a request now would never settle.
      if (session.disposed) return Promise.resolve('dismissed');
      settle?.('dismissed');
      const canvasId = session.navigation.getState().currentCanvasId;
      const data = session.file.getState().getCanvas(canvasId)?.data;
      // The combined view when the project extends a base: a new one when either side changes.
      const view = viewOf(session, canvasId);
      // The caller decided what to ask from this canvas as it is now; any change makes the answer meaningless.
      const stale = () =>
        session.navigation.getState().currentCanvasId !== canvasId ||
        session.file.getState().getCanvas(canvasId)?.data !== data ||
        viewOf(session, canvasId) !== view;

      return new Promise<ZoneDialogAnswer>((resolve) => {
        const check = () => {
          if (stale()) done('dismissed');
        };
        const unsubscribe = [session.file, session.navigation, session.base].map((store) =>
          store.subscribe(check),
        );
        const done = (answer: ZoneDialogAnswer) => {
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

    answer(choice) {
      settle?.(choice);
    },

    dismiss() {
      settle?.('dismissed');
    },
  }));
}

export const useZoneDialogStore = sessionStore('zoneDialog');

export function zoneRowText({
  nodeName,
  fromName,
  toName,
  trustBefore,
  trustAfter,
}: ZoneDialogRow): string {
  const move = `${nodeName}: ${fromName} → ${toName}`;
  if (trustBefore === undefined && trustAfter === undefined) return move;
  if (trustBefore === trustAfter) return `${move} · trust: ${trustBefore} (unchanged)`;
  return `${move} · trust: ${trustBefore ?? 'none'} → ${trustAfter ?? 'none'}`;
}
