import { describe, it, expect, beforeEach } from 'vitest';
import type { Canvas } from '@/types';
import { ROOT_CANVAS_KEY, type LoadedCanvas } from '@/storage/fileResolver';
import { useFileStore } from '@/store/fileStore';
import { useNavigationStore } from '@/store/navigationStore';
import { useZoneDialogStore, zoneRowText, type ZoneDialogRequest } from '@/store/zoneDialogStore';

const ROOT = ROOT_CANVAS_KEY;
const c = (x: Record<string, unknown>) => x as unknown as Canvas;

const REQ: ZoneDialogRequest = {
  kind: 'move',
  title: 'Change zone membership?',
  rows: [],
  confirmLabel: 'Move',
  declineLabel: 'Cancel',
};

function open() {
  const root: LoadedCanvas = { filePath: '.archcanvas/main.yaml', data: c({ nodes: [{ id: 'sub', ref: 'sub.yaml' }] }) };
  const sub: LoadedCanvas = { filePath: '.archcanvas/sub.yaml', data: c({ nodes: [] }) };
  useFileStore.setState({
    project: {
      root,
      canvases: new Map([[ROOT, root], ['sub', sub]]),
      byFile: new Map([[root.filePath, root], [sub.filePath, sub]]),
      errors: [],
    } as never,
    dirtyCanvases: new Set(),
  });
}

const pending = () => useZoneDialogStore.getState().pending;
const ask = (req: ZoneDialogRequest = REQ) => useZoneDialogStore.getState().ask(req);

describe('zoneDialogStore', () => {
  beforeEach(() => {
    useZoneDialogStore.getState().dismiss();
    open();
    useNavigationStore.setState({ currentCanvasId: ROOT });
  });

  it('ask shows the request; answer settles it and clears it', async () => {
    const answer = ask();
    expect(pending()).toBe(REQ);
    useZoneDialogStore.getState().answer('confirm');
    await expect(answer).resolves.toBe('confirm');
    expect(pending()).toBeNull();
  });

  it('decline resolves decline; an answer with nothing pending does nothing', async () => {
    const answer = ask();
    useZoneDialogStore.getState().answer('decline');
    await expect(answer).resolves.toBe('decline');
    expect(() => useZoneDialogStore.getState().answer('confirm')).not.toThrow();
    expect(pending()).toBeNull();
  });

  it('a second ask dismisses the first', async () => {
    const second: ZoneDialogRequest = { ...REQ, kind: 'create', confirmLabel: 'Add to Internal', declineLabel: 'Keep outside' };
    const p1 = ask();
    const p2 = ask(second);
    await expect(p1).resolves.toBe('dismissed');
    expect(pending()).toBe(second);
    useZoneDialogStore.getState().answer('decline');
    await expect(p2).resolves.toBe('decline');
  });

  it('a disk reload of the current canvas dismisses it', async () => {
    const answer = ask();
    useFileStore.getState().replaceFromDisk(ROOT, c({ nodes: [] }), 'h2');
    await expect(answer).resolves.toBe('dismissed');
    expect(pending()).toBeNull();
  });

  it('navigating to another canvas dismisses it', async () => {
    const answer = ask();
    useNavigationStore.getState().navigateTo('sub');
    await expect(answer).resolves.toBe('dismissed');
    expect(pending()).toBeNull();
  });

  it('an edit to another canvas leaves it pending', () => {
    void ask();
    useFileStore.getState().updateCanvasData('sub', c({ nodes: [{ id: 'x', type: 'compute/service' }] }));
    useNavigationStore.getState().saveViewport(ROOT, { x: 1, y: 2, zoom: 1 });
    expect(pending()).toBe(REQ);
  });

  it('zoneRowText', () => {
    expect(zoneRowText({ nodeId: 'l', nodeName: 'Loose', fromName: 'No zone', toName: 'Internal', trustAfter: 'internal' }))
      .toBe('Loose: No zone → Internal · trust: none → internal');
    expect(zoneRowText({ nodeId: 't', nodeName: 'Team', fromName: 'Internal', toName: 'Core', trustBefore: 'internal', trustAfter: 'internal' }))
      .toBe('Team: Internal → Core · trust: internal (unchanged)');
    expect(zoneRowText({ nodeId: 'c', nodeName: 'Cache', fromName: 'No zone', toName: 'Vendor' })).toBe('Cache: No zone → Vendor');
  });
});
