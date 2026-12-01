import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { enablePatches } from 'immer';
import { parse } from 'yaml';
import { useFileStore } from '@/store/fileStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { NotesTab } from '@/components/panels/NotesTab';
import type { InlineNode } from '@/types';

enablePatches();

const PATCH = `apiVersion: v1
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
    fs.seed({ '.archcanvas/main.yaml': PATCH });
    useFileStore.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    await useFileStore.getState().openProject(fs);
    expect(useFileStore.getState().status).toBe('loaded');

    const node = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes!.find((n) => n.id === 'ledger') as InlineNode;
    render(<NotesTab notes={node.notes} canvasId={ROOT_CANVAS_KEY} nodeId="ledger" />);
    fireEvent.click(screen.getByText('+ Add Note'));
    fireEvent.change(screen.getByPlaceholderText('Note content...'), { target: { value: 'second' } });
    fireEvent.click(screen.getByText('Save'));

    await useFileStore.getState().save();
    const saved = parse(await fs.readFile('.archcanvas/main.yaml'));
    const notes = saved.nodes[0].notes;
    expect(notes.append.map((n: { content: string }) => n.content)).toEqual(['first', 'second']);
    expect(saved.extends).toBe('app');
  });
});
