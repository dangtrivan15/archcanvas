import { create } from 'zustand';
import { useFileStore } from './fileStore';
import { useNavigationStore } from './navigationStore';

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

interface ZoneDialogState {
  pending: ZoneDialogRequest | null;
  /**
   * Shows `req` until it is answered. A request already showing is dismissed first; this one is
   * dismissed when the current canvas changes, or that canvas's data does (a disk reload, an undo).
   */
  ask(req: ZoneDialogRequest): Promise<ZoneDialogAnswer>;
  answer(choice: 'confirm' | 'decline'): void;
  dismiss(): void;
}

// The open request's resolver: internal coordination, not reactive state.
let settle: ((answer: ZoneDialogAnswer) => void) | null = null;

export const useZoneDialogStore = create<ZoneDialogState>((set) => ({
  pending: null,

  ask(req) {
    settle?.('dismissed');
    const canvasId = useNavigationStore.getState().currentCanvasId;
    const data = useFileStore.getState().getCanvas(canvasId)?.data;
    // The caller decided what to ask from this canvas as it is now; any change makes the answer meaningless.
    const stale = () =>
      useNavigationStore.getState().currentCanvasId !== canvasId ||
      useFileStore.getState().getCanvas(canvasId)?.data !== data;

    return new Promise<ZoneDialogAnswer>((resolve) => {
      const check = () => {
        if (stale()) done('dismissed');
      };
      const unsubscribeFile = useFileStore.subscribe(check);
      const unsubscribeNavigation = useNavigationStore.subscribe(check);
      const done = (answer: ZoneDialogAnswer) => {
        if (settle !== done) return;
        settle = null;
        unsubscribeFile();
        unsubscribeNavigation();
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

export function zoneRowText({ nodeName, fromName, toName, trustBefore, trustAfter }: ZoneDialogRow): string {
  const move = `${nodeName}: ${fromName} → ${toName}`;
  if (trustBefore === undefined && trustAfter === undefined) return move;
  if (trustBefore === trustAfter) return `${move} · trust: ${trustBefore} (unchanged)`;
  return `${move} · trust: ${trustBefore ?? 'none'} → ${trustAfter ?? 'none'}`;
}
