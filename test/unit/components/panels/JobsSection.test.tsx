import { describe, it, expect, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { enablePatches } from 'immer';
import type { InlineNode } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { JobsSection } from '@/components/panels/JobsSection';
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
      { type: 'data/database', name: 'database', args: { replicas: 2 } },
      { type: 'ai/vector-store', name: 'vectors', notes: [{ author: 'ann', content: 'check the index' }], codeRefs: ['src/vec.ts'] },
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

  it("changing a job's replicas updates only that job's args", async () => {
    await open();
    show();
    fireEvent.change(screen.getByDisplayValue('2'), { target: { value: '5' } });
    const jobs = node().jobs!;
    expect(jobs[0].args).toEqual({ replicas: 5 });
    expect(jobs[1]).toEqual(project.nodes[0].jobs[1]);
  });

  it('editing a description writes only that job', async () => {
    await open();
    show();
    fireEvent.change(screen.getAllByLabelText('description')[0], { target: { value: 'main db' } });
    expect(node().jobs![0].description).toBe('main db');
    expect(node().jobs![1].description).toBeUndefined();
  });

  it('renaming a job commits on Enter through editJobs, and an invalid name shows the refusal', async () => {
    await open();
    show();
    const name = screen.getAllByLabelText('name')[0];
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

  it('shows notes and code references read-only', async () => {
    await open();
    show();
    expect(screen.getByText('check the index')).toBeTruthy();
    expect(screen.getByText('src/vec.ts')).toBeTruthy();
  });
});
