import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import type { Session } from '@/session';
import { CommandPalette } from '@/components/shared/CommandPalette';
import { createNodeFromType } from '@/lib/createNodeFromType';
import { finishCanvasChange, startCanvasChange } from '@/lib/canvasChange';
import { createTestSession, renderInSession } from '../../../helpers/session';

// Plain DOM stand-ins for cmdk, which needs ResizeObserver and scrollIntoView.
// Dialog keeps cmdk's Radix Dialog Root, which the palette's title needs.
vi.mock('cmdk', async () => {
  const RadixDialog = await import('@radix-ui/react-dialog');
  type P = { children?: import('react').ReactNode };
  const Dialog = ({ open, children }: P & { open: boolean }) =>
    open ? <RadixDialog.Root open><div role="dialog">{children}</div></RadixDialog.Root> : null;
  const Input = ({ value, onValueChange }: { value?: string; onValueChange?: (v: string) => void }) => (
    <input data-testid="cmdk-input" value={value ?? ''} onChange={(e) => onValueChange?.(e.target.value)} />
  );
  const Group = ({ children, heading }: P & { heading?: string }) => <div data-testid={`cmdk-group-${heading}`}>{children}</div>;
  const Item = ({ children, onSelect, value }: P & { onSelect?: () => void; value?: string }) => (
    <div data-testid="cmdk-item" data-value={value} onClick={onSelect}>{children}</div>
  );
  const Plain = ({ children }: P) => <div>{children}</div>;
  return { Command: { Dialog, Input, Group, Item, List: Plain, Empty: Plain } };
});
vi.mock('@/lib/createNodeFromType', () => ({ createNodeFromType: vi.fn() }));

const canvasOf = (id: string, nodeName: string, entity: string) => ({
  filePath: 'archcanvas/main.yaml',
  data: { nodes: [{ id, type: 'compute/service', displayName: nodeName }], entities: [{ name: entity }], edges: [] },
});
// Each project has its own node id, and A also has a second canvas for its navigation to sit on.
const projectWith = (nodeId: string, nodeName: string, entity: string, extraCanvas?: string) => {
  const root = canvasOf(nodeId, nodeName, entity);
  const canvases = new Map<string, unknown>([['__root__', root]]);
  if (extraCanvas) canvases.set(extraCanvas, canvasOf(`${nodeId}-sub`, nodeName, entity));
  return { root, canvases, byFile: new Map(), errors: [] } as never;
};

const items = () => screen.getAllByTestId('cmdk-item');
const find = (text: string) => items().find((i) => i.textContent?.includes(text))!;

describe('CommandPalette acts on the session in context', () => {
  let a: Session;
  let b: Session;

  beforeEach(async () => {
    a = createTestSession();
    b = createTestSession();
    a.file.setState({ project: projectWith('a1', 'Alpha Node', 'AlphaEntity', 'a-sub') });
    b.file.setState({ project: projectWith('b1', 'Beta Node', 'BetaEntity') });
    a.navigation.setState({ currentCanvasId: 'a-sub' } as never);
    vi.mocked(createNodeFromType).mockClear();
    await b.types.getState().initialize();
  });

  it('search results come from the provider session project', async () => {
    renderInSession(<CommandPalette open onClose={vi.fn()} />, b);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Beta Node');
    expect(text).toContain('BetaEntity');
    expect(text).not.toContain('Alpha Node');
    expect(text).not.toContain('AlphaEntity');
  });

  it('Select All and Pan Mode change the provider session and not the other one', async () => {
    renderInSession(<CommandPalette open onClose={vi.fn()} />, b);
    await act(async () => { fireEvent.click(find('Select All')); });
    expect(b.canvas.getState().selectedNodeIds.has('b1')).toBe(true);
    expect(a.canvas.getState().selectedNodeIds.size).toBe(0);
    expect(a.canvas.getState().selectedNodeIds.has('a1')).toBe(false);

    await act(async () => { fireEvent.click(find('Pan Mode')); });
    expect(b.tool.getState().mode).toBe('pan');
    expect(a.tool.getState().mode).toBe('select');
  });

  it('choosing a node type creates it in the provider session on its current canvas', async () => {
    renderInSession(<CommandPalette open onClose={vi.fn()} />, b);
    const input = screen.getByTestId('cmdk-input');
    await act(async () => { fireEvent.change(input, { target: { value: '+service' } }); });
    await act(async () => { fireEvent.click(items().find((i) => i.dataset.value?.startsWith('nodetype:'))!); });
    const call = vi.mocked(createNodeFromType).mock.calls[0];
    expect(call[0]).toBe(b);
    expect(call[1]).toBe('__root__');
    expect(call[1]).not.toBe(a.navigation.getState().currentCanvasId);
  });

  it('the diff toggle names the git revision, or the baseline once one is handed', async () => {
    b.diff.getState().setAvailable(true);
    renderInSession(<CommandPalette open onClose={vi.fn()} />, b);
    const input = screen.getByTestId('cmdk-input');
    await act(async () => { fireEvent.change(input, { target: { value: 'Toggle Diff' } }); });
    expect(find('Toggle Diff Overlay').textContent).toContain('Compare with git HEAD');

    await act(async () => { b.diff.getState().setHanded({ canvases: new Map() }); });
    expect(find('Toggle Diff Overlay').textContent).toContain('Compare with the baseline');
    expect(find('Toggle Diff Overlay').textContent).not.toContain('git HEAD');
  });

  it("a scope result moves the provider session in turn with a canvas change in flight, as a reveal does", async () => {
    renderInSession(<CommandPalette open onClose={vi.fn()} />, a);
    // A dive still zooming away holds the lock.
    expect(startCanvasChange(a, () => undefined)).toBe(true);

    await act(async () => { fireEvent.click(find('Root scope')); });
    expect(a.navigation.getState().currentCanvasId).toBe('a-sub');

    await act(async () => {
      finishCanvasChange(a, 0);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(a.navigation.getState().currentCanvasId).toBe('__root__');
    expect(b.navigation.getState().currentCanvasId).toBe('__root__');
  });
});
