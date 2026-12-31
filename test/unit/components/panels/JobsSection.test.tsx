import { describe, it, expect, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { enablePatches } from 'immer';
import type { Canvas, InlineNode } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { getCombined } from '@/store/combinedCanvas';
import { JobsSection } from '@/components/panels/JobsSection';
import { PropertiesTab } from '@/components/panels/PropertiesTab';
import type { Session } from '@/session';
import { createTestSession, openInSession, renderInSession } from '../../../helpers/session';
import { stackRegistry } from '../../../helpers/stackTypes';

enablePatches();

const ROOT = ROOT_CANVAS_KEY;
const project = {
  apiVersion: 'archcanvas/v1',
  nodes: [{
    id: 'pg',
    type: 'test-stack/server',
    jobs: [
      { type: 'data/database', name: 'database' },
      { type: 'ai/vector-store', name: 'vectors', args: { dimensions: 2 }, notes: [{ author: 'ann', content: 'check the index' }], codeRefs: ['src/vec.ts'] },
    ],
  }],
};

let session: Session;
beforeEach(() => {
  session = createTestSession();
  session.types.setState({ registry: stackRegistry() });
});

async function open(viewOnly = false) {
  await openInSession(session, { 'archcanvas/main.yaml': project }, { viewOnly });
}
const node = () => session.file.getState().getCanvas(ROOT)!.data.nodes!.find((n) => n.id === 'pg') as InlineNode;
const show = () => renderInSession(<JobsSection node={node()} canvasId={ROOT} />, session);

describe('JobsSection', () => {
  it('one block per job, headed by its label', async () => {
    await open();
    show();
    expect(screen.getAllByTestId('job-block')).toHaveLength(2);
    expect(screen.getByText('Database · database')).toBeTruthy();
    expect(screen.getByText('Vector Store · vectors')).toBeTruthy();
  });

  it("changing a job's dimensions updates only that job's args", async () => {
    await open();
    show();
    fireEvent.change(screen.getByDisplayValue('2'), { target: { value: '5' } });
    const jobs = node().jobs!;
    expect(jobs[1].args).toEqual({ dimensions: 5 });
    expect(jobs[0]).toEqual(project.nodes[0].jobs[0]);
  });

  it('editing a description writes only that job', async () => {
    await open();
    show();
    fireEvent.change(screen.getByLabelText('database description'), { target: { value: 'main db' } });
    expect(node().jobs![0].description).toBe('main db');
    expect(node().jobs![1].description).toBeUndefined();
  });

  it('renaming a job commits on Enter through editJobs, and an invalid name shows the refusal', async () => {
    await open();
    show();
    const name = screen.getByLabelText('database name');
    fireEvent.change(name, { target: { value: 'Bad Name' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(node().jobs![0].name).toBe('database');

    fireEvent.change(name, { target: { value: 'main-db' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(node().jobs![0].name).toBe('main-db');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a view-only project shows job values without inputs', async () => {
    await open(true);
    show();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
    expect(screen.getByText('2')).toBeTruthy();
  });

  it("names each field after its job, so two blocks' fields differ", async () => {
    await open();
    show();
    for (const job of ['database', 'vectors']) {
      for (const field of ['name', 'displayName', 'description']) expect(screen.getByLabelText(`${job} ${field}`)).toBeTruthy();
    }
  });

  it('shows notes and code references read-only', async () => {
    await open();
    show();
    expect(screen.getByText('check the index')).toBeTruthy();
    expect(screen.getByText('src/vec.ts')).toBeTruthy();
  });
});

describe('PropertiesTab', () => {
  it("shows a node's jobs when its own type doesn't resolve", async () => {
    await openInSession(session, {
      'archcanvas/main.yaml': { ...project, nodes: [{ ...project.nodes[0], type: 'gone/stack' }] },
    });
    renderInSession(<PropertiesTab node={node()} nodeDef={undefined} canvasId={ROOT} />, session);
    expect(screen.getByText('Unknown node type — raw args editor')).toBeTruthy();
    expect(screen.getAllByTestId('job-block')).toHaveLength(2);
  });
});

describe('JobsSection on a node from the base', () => {
  const c = (x: Record<string, unknown>) => x as unknown as Canvas;
  const STACK = { type: 'test-stack/server', jobs: [{ type: 'data/database', name: 'database' }, { type: 'ai/vector-store', name: 'vectors' }] };

  /** An extending project: the base has `pg`, and this project adds `mine`. */
  function openExtending() {
    const root = { filePath: 'archcanvas/main.yaml', data: c({ nodes: [{ id: 'mine', ...STACK, add: true }] }) };
    session.file.setState({
      project: { root, canvases: new Map([[ROOT, root]]), byFile: new Map([[root.filePath, root]]), errors: [], extends: 'core' } as never,
      dirtyCanvases: new Set(),
    });
    session.base.setState({ status: 'ready', baseName: 'core', canvases: new Map([[ROOT, c({ nodes: [{ id: 'pg', ...STACK }] })]]), version: 1 });
  }
  const shown = (id: string) => getCombined(session, ROOT)!.canvas.nodes!.find((n) => n.id === id) as InlineNode;

  it("shows a base node's job names read-only, and keeps its other job fields editable", () => {
    openExtending();
    renderInSession(<JobsSection node={shown('pg')} canvasId={ROOT} />, session);
    expect(screen.queryByLabelText('database name')).toBeNull();
    expect(screen.queryByLabelText('vectors name')).toBeNull();
    expect(screen.getByText('database')).toBeTruthy();
    expect(screen.getByLabelText('database description')).toBeTruthy();
    expect(screen.getByLabelText('vectors displayName')).toBeTruthy();
  });

  it('keeps the job names of a node this project added editable', () => {
    openExtending();
    renderInSession(<JobsSection node={shown('mine')} canvasId={ROOT} />, session);
    expect(screen.getByLabelText('database name')).toBeTruthy();
  });
});
