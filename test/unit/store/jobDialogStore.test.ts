import { describe, it, expect, beforeEach } from 'vitest';
import type { Canvas } from '@/types';
import { ROOT_CANVAS_KEY, type LoadedCanvas } from '@/storage/fileResolver';
import type { JobDialogRequest } from '@/store/jobDialogStore';
import { createTestSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
  const root: LoadedCanvas = { filePath: 'archcanvas/main.yaml', data: { nodes: [] } as unknown as Canvas };
  session.file.setState({
    project: { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map([[root.filePath, root]]), errors: [] } as never,
    dirtyCanvases: new Set(),
  });
  session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY });
});

const REQ: JobDialogRequest = {
  kind: 'merge',
  title: 'Make it a job?',
  nameLabel: 'Job name',
  proposed: 'box',
  taken: ['database'],
  notes: [],
  confirmLabel: 'Merge',
};

describe('jobDialogStore', () => {
  it('ask resolves with the answer and clears the request', async () => {
    const answer = session.jobDialog.getState().ask(REQ);
    expect(session.jobDialog.getState().pending).toBe(REQ);
    session.jobDialog.getState().answer({ choice: 'confirm', name: 'box' });
    await expect(answer).resolves.toEqual({ choice: 'confirm', name: 'box' });
    expect(session.jobDialog.getState().pending).toBeNull();
  });

  it('a canvas change dismisses it', async () => {
    const answer = session.jobDialog.getState().ask(REQ);
    session.file.getState().replaceFromDisk(ROOT_CANVAS_KEY, { nodes: [] } as unknown as Canvas, 'h2');
    await expect(answer).resolves.toEqual({ choice: 'dismissed' });
    expect(session.jobDialog.getState().pending).toBeNull();
  });

  it('a second ask dismisses the first', async () => {
    const first = session.jobDialog.getState().ask(REQ);
    void session.jobDialog.getState().ask(REQ);
    await expect(first).resolves.toEqual({ choice: 'dismissed' });
  });
});
