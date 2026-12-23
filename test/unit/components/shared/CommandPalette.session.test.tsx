import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { createSession, defaultSession, type Session } from '@/session';
import { CommandPalette } from '@/components/shared/CommandPalette';
import { createNodeFromType } from '@/lib/createNodeFromType';
import { renderInSession } from '../../../helpers/session';

// Plain DOM stand-ins for cmdk, which needs ResizeObserver and scrollIntoView.
vi.mock('cmdk', () => {
  type P = { children?: import('react').ReactNode };
  const Dialog = ({ open, children }: P & { open: boolean }) => (open ? <div role="dialog">{children}</div> : null);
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

const projectWith = (nodeName: string, entity: string) => {
  const root = { filePath: 'archcanvas/main.yaml', data: { nodes: [{ id: 'n1', type: 'compute/service', displayName: nodeName }], entities: [{ name: entity }], edges: [] } };
  return { root, canvases: new Map([['__root__', root]]), byFile: new Map(), errors: [] } as never;
};

const items = () => screen.getAllByTestId('cmdk-item');
const find = (text: string) => items().find((i) => i.textContent?.includes(text))!;

describe('CommandPalette acts on the session in context', () => {
  let a: Session;
  let b: Session;

  beforeEach(async () => {
    a = defaultSession();
    b = createSession();
    a.file.setState({ project: projectWith('Alpha Node', 'AlphaEntity') });
    b.file.setState({ project: projectWith('Beta Node', 'BetaEntity') });
    a.canvas.getState().clearSelection();
    a.tool.getState().setMode('select');
    vi.mocked(createNodeFromType).mockClear();
    await b.types.getState().initialize();
  });
  afterEach(() => {
    a.file.setState({ project: null });
    a.canvas.getState().clearSelection();
    a.tool.getState().setMode('select');
  });

  it('search results come from the provider session project', async () => {
    renderInSession(<CommandPalette open onClose={vi.fn()} />, b);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Beta Node');
    expect(text).toContain('BetaEntity');
    expect(text).not.toContain('Alpha Node');
    expect(text).not.toContain('AlphaEntity');
  });

  it('Select All and Pan Mode change the provider session and not the default one', async () => {
    renderInSession(<CommandPalette open onClose={vi.fn()} />, b);
    await act(async () => { fireEvent.click(find('Select All')); });
    expect(b.canvas.getState().selectedNodeIds.has('n1')).toBe(true);
    expect(a.canvas.getState().selectedNodeIds.size).toBe(0);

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
    expect(call[1]).toBe(b.navigation.getState().currentCanvasId);
  });
});
