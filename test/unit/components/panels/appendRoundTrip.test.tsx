import { describe, it, expect, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { enablePatches } from 'immer';
import { parse } from 'yaml';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { NotesTab } from '@/components/panels/NotesTab';
import { CodeRefsTab } from '@/components/panels/CodeRefsTab';
import { mapCanvasEdges, mapCanvasNodes } from '@/components/canvas/mapCanvasData';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import { validateArchitecture } from '@/core/validation';
import { isZoneNode, type InlineNode } from '@/types';
import { memorySource } from '@/platform/projectSource';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

enablePatches();

const PATCH = `apiVersion: archcanvas/v1
extends: app
projects:
  app: { path: ../base }
nodes:
  - id: ledger
    type: data/database
    add: true
    notes:
      append:
        - author: ops
          content: first
`;

describe('a patch file keeps { append } through an edit in the app and a save', () => {
  it('adds a note to an append-form list and saves it as append with both notes', async () => {
    const fs = new InMemoryFileSystem('ext');
    fs.seed({ 'archcanvas/main.yaml': PATCH });
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    await session.file.getState().openProject(memorySource(fs));
    expect(session.file.getState().status).toBe('loaded');

    const node = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes!.find((n) => n.id === 'ledger') as InlineNode;
    renderInSession(<NotesTab notes={node.notes} canvasId={ROOT_CANVAS_KEY} nodeId="ledger" />, session);
    fireEvent.click(screen.getByText('+ Add Note'));
    fireEvent.change(screen.getByPlaceholderText('Note content...'), { target: { value: 'second' } });
    fireEvent.click(screen.getByText('Save'));

    await session.file.getState().save();
    const saved = parse(await fs.readFile('archcanvas/main.yaml'));
    const notes = saved.nodes[0].notes;
    expect(notes.append.map((n: { content: string }) => n.content)).toEqual(['first', 'second']);
    expect(saved.extends).toBe('app');
  });
});

const NULLS = `apiVersion: archcanvas/v1
extends: app
projects:
  app: { path: ../base }
description: null
codeRefs: null
nodes:
  - id: api
    description: null
    codeRefs: null
    notes: null
    args: null
    position: null
  - id: ledger
    type: data/database
    add: true
    codeRefs: null
    notes: null
    contains: null
    trust: null
  - id: sub
    ref: sub.yaml
    notes: null
edges:
  - from: { node: api }
    to: { node: ledger }
    entities: null
    notes: null
    label: null
entities:
  - name: Order
    codeRefs: null
`;

describe('a patch file that deletes fields with null', () => {
  it('opens, maps, validates and renders its tabs, and saves the nulls back', async () => {
    const fs = new InMemoryFileSystem('ext');
    fs.seed({ 'archcanvas/main.yaml': NULLS, 'archcanvas/sub.yaml': 'apiVersion: v1\n' });
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    await session.file.getState().openProject(memorySource(fs));
    expect(session.file.getState().status).toBe('loaded');

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    const { registry } = createRegistry(loadBuiltins(), new Map());
    expect(() => validateArchitecture(canvas, registry, { canvasId: ROOT_CANVAS_KEY })).not.toThrow();
    const nodes = mapCanvasNodes({ canvas, resolve: (t) => registry.resolve(t), canvasesRef: undefined });
    expect(nodes.find((n) => n.id === 'ledger')!.data.badges).toMatchObject({ hasNotes: false, hasCodeRefs: false });
    expect(mapCanvasEdges({ canvas, selectedEdgeKeys: new Set() })).toHaveLength(1);
    expect(isZoneNode(canvas.nodes!.find((n) => n.id === 'ledger')!)).toBe(false);

    const ledger = canvas.nodes!.find((n) => n.id === 'ledger') as InlineNode;
    renderInSession(<NotesTab notes={ledger.notes} canvasId={ROOT_CANVAS_KEY} nodeId="ledger" />, session);
    renderInSession(<CodeRefsTab codeRefs={ledger.codeRefs} canvasId={ROOT_CANVAS_KEY} nodeId="ledger" />, session);
    expect(screen.queryByText("Added to the base's list")).toBeNull();

    session.file.getState().markDirty(ROOT_CANVAS_KEY);
    await session.file.getState().save();
    const saved = parse(await fs.readFile('archcanvas/main.yaml'));
    expect(saved.codeRefs).toBeNull();
    expect(saved.nodes[0]).toMatchObject({ id: 'api', description: null, codeRefs: null, args: null, position: null });
    expect(saved.entities[0]).toEqual({ name: 'Order', codeRefs: null });
  });
});
