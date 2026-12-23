import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { createSession, defaultSession, type Session } from '@/session';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource } from '@/platform/projectSource';
import type { InlineNode } from '@/types';
import { NodeDetailPanel } from '@/components/panels/NodeDetailPanel';
import { NotesTab } from '@/components/panels/NotesTab';
import { CreateSubsystemDialog } from '@/components/CreateSubsystemDialog';
import { InstalledTab } from '@/components/registry/InstalledTab';
import { renderInSession } from '../../helpers/session';

const fsWith = (projectName: string, nodeId: string, nodeName: string) => {
  const fs = new InMemoryFileSystem();
  fs.seed({
    'archcanvas/main.yaml': serializeCanvas({
      apiVersion: 'archcanvas/v1',
      project: { name: projectName },
      nodes: [{ id: nodeId, type: 'compute/service', displayName: nodeName }],
      edges: [],
    } as never),
  });
  return fs;
};

const nodeOf = (s: Session, canvasId: string, id: string) =>
  s.file.getState().getCanvas(canvasId)?.data.nodes?.find((n) => n.id === id) as InlineNode | undefined;

const nodeProp = (id: string, displayName: string) => ({ id, type: 'compute/service', displayName }) as InlineNode;

let B: Session;
let bFs: InMemoryFileSystem;

async function open(session: Session, fs: InMemoryFileSystem, viewOnly = false) {
  await session.file.getState().openProject(viewOnly ? snapshotSource(fs, 'b', 'd') : memorySource(fs));
}

beforeEach(async () => {
  cleanup();
  // A (the default session) holds another project, a different node and another current canvas.
  await open(defaultSession(), fsWith('Project A', 'a-node', 'A Node'));
  defaultSession().navigation.setState({ currentCanvasId: 'a-elsewhere' } as never);
  B = createSession();
  bFs = fsWith('Project B', 'b-node', 'B Node');
});

afterEach(() => {
  cleanup();
  B.dispose?.();
});

describe('panels write through the session in context', () => {
  it('a node rename in B writes B, not A', async () => {
    await open(B, bFs);
    renderInSession(<NodeDetailPanel node={nodeProp('b-node', 'B Node')} nodeDef={undefined} canvasId={ROOT_CANVAS_KEY} />, B);
    fireEvent.click(screen.getByText('B Node'));
    const input = screen.getByDisplayValue('B Node');
    fireEvent.change(input, { target: { value: 'B Renamed' } });
    fireEvent.blur(input);
    expect(nodeOf(B, ROOT_CANVAS_KEY, 'b-node')?.displayName).toBe('B Renamed');
    expect(nodeOf(defaultSession(), ROOT_CANVAS_KEY, 'a-node')?.displayName).toBe('A Node');
    expect(nodeOf(defaultSession(), ROOT_CANVAS_KEY, 'b-node')).toBeUndefined();
  });

  it('a note saved in B lands in B', async () => {
    await open(B, bFs);
    renderInSession(<NotesTab notes={[]} canvasId={ROOT_CANVAS_KEY} nodeId="b-node" />, B);
    fireEvent.click(screen.getByText('+ Add Note'));
    fireEvent.change(screen.getByPlaceholderText('Note content...'), { target: { value: 'b note' } });
    fireEvent.click(screen.getByText('Save'));
    expect(nodeOf(B, ROOT_CANVAS_KEY, 'b-node')?.notes?.map((n) => n.content)).toEqual(['b note']);
    expect(nodeOf(defaultSession(), ROOT_CANVAS_KEY, 'a-node')?.notes).toBeUndefined();
    expect(nodeOf(defaultSession(), ROOT_CANVAS_KEY, 'b-node')).toBeUndefined();
  });

  it('with A view-only and B writable, a panel edit lands in B and A stays unchanged', async () => {
    await open(defaultSession(), fsWith('Project A', 'a-node', 'A Node'), true);
    await open(B, bFs);
    expect(defaultSession().canEdit().ok).toBe(false);
    expect(B.canEdit().ok).toBe(true);
    renderInSession(<NodeDetailPanel node={nodeProp('b-node', 'B Node')} nodeDef={undefined} canvasId={ROOT_CANVAS_KEY} />, B);
    fireEvent.click(screen.getByText('B Node'));
    const input = screen.getByDisplayValue('B Node');
    fireEvent.change(input, { target: { value: 'B Edited' } });
    fireEvent.blur(input);
    expect(nodeOf(B, ROOT_CANVAS_KEY, 'b-node')?.displayName).toBe('B Edited');
    expect(nodeOf(defaultSession(), ROOT_CANVAS_KEY, 'a-node')?.displayName).toBe('A Node');
    expect(nodeOf(defaultSession(), ROOT_CANVAS_KEY, 'b-node')).toBeUndefined();
  });
});

describe('CreateSubsystemDialog acts on the session in context', () => {
  const typeName = (v: string) => fireEvent.change(screen.getByTestId('subsystem-name-input'), { target: { value: v } });

  it('validates against B canvas', async () => {
    await open(B, bFs);
    renderInSession(<CreateSubsystemDialog open type="compute/service" onClose={vi.fn()} />, B);
    typeName('b node');
    fireEvent.click(screen.getByTestId('subsystem-create-btn'));
    expect(screen.getByTestId('subsystem-error').textContent).toContain('ID "b-node" already exists');
  });

  it('creates in B, not A', async () => {
    await open(B, bFs);
    renderInSession(<CreateSubsystemDialog open type="compute/service" onClose={vi.fn()} />, B);
    typeName('Billing');
    fireEvent.click(screen.getByTestId('subsystem-create-btn'));
    await waitFor(() => expect(B.file.getState().getCanvas('billing')).toBeDefined());
    expect(defaultSession().file.getState().getCanvas('billing')).toBeUndefined();
  });
});

describe('InstalledTab reloads through the session in context', () => {
  it('calls B types, not A', async () => {
    await open(B, bFs);
    const reloadB = vi.fn();
    const reloadA = vi.fn();
    B.types.setState({ reloadProjectLocal: reloadB } as never);
    defaultSession().types.setState({ reloadProjectLocal: reloadA } as never);
    renderInSession(<InstalledTab />, B);
    fireEvent.click(screen.getByText('Reload'));
    expect(reloadB).toHaveBeenCalledTimes(1);
    expect(reloadB.mock.calls[0][0]).toBe(B.file.getState().fs);
    expect(reloadA).not.toHaveBeenCalled();
  });
});
