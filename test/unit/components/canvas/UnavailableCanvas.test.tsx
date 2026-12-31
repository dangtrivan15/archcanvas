import { describe, it, expect, beforeEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { UnavailableCanvas } from '@/components/canvas/UnavailableCanvas';
import { finishCanvasChange, startCanvasChange } from '@/lib/canvasChange';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import type { Session } from '@/session';
import { createTestSession, openInSession, renderInSession } from '../../../helpers/session';

/** The view on screen when a move leaves the canvas shown. */
const SHOWN = { x: 1, y: 2, zoom: 1 };

let session: Session;
beforeEach(async () => {
  session = createTestSession();
  // `sub` names a file that isn't there.
  await openInSession(session, {
    'archcanvas/main.yaml': { apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [{ id: 'sub', ref: 'sub.yaml' }] },
  });
  session.navigation.getState().diveIn('sub');
  // `sub` is on screen (as the card over an empty canvas), and has been framed.
  session.view.framedCanvasId = 'sub';
  session.view.reactFlow = { getViewport: () => SHOWN } as never;
  renderInSession(<UnavailableCanvas />, session);
});

const parent = () => screen.getByRole('button', { name: 'Go to parent' });

describe('UnavailableCanvas', () => {
  it("'Go to parent' goes up the breadcrumb, saving the view it leaves, as a breadcrumb jump does", () => {
    fireEvent.click(parent());
    expect(session.navigation.getState().breadcrumb.map((e) => e.canvasId)).toEqual([ROOT_CANVAS_KEY]);
    expect(session.navigation.getState().savedViewports.sub).toEqual(SHOWN);
  });

  it("'Go to parent' waits for a canvas change in flight, then goes", async () => {
    // A dive still zooming away holds the lock.
    expect(startCanvasChange(session, () => undefined)).toBe(true);

    fireEvent.click(parent());
    expect(session.navigation.getState().currentCanvasId).toBe('sub');

    await act(async () => {
      finishCanvasChange(session, 0);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
  });
});
