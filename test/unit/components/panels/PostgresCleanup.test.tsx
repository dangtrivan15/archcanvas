import { describe, expect, it } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { ValidationPanel } from '@/components/panels/ValidationPanel';
import { ROOT_CANVAS_KEY, MAIN_CANVAS_FILE } from '@/storage/fileResolver';
import { createTestSession, openInSession, renderInSession } from '../../../helpers/session';

const yaml = 'apiVersion: archcanvas/v1\nnodes:\n  - { id: db, type: data/database, args: { engine: MySQL, typo: true } }\n';

async function open(viewOnly = false, extra = '') {
  const session = createTestSession();
  const fs = await openInSession(session, { [MAIN_CANVAS_FILE]: yaml + extra }, { viewOnly });
  session.validation.getState().runValidation(ROOT_CANVAS_KEY);
  renderInSession(<ValidationPanel />, session);
  return { session, fs };
}

describe('retired fields in Validation', () => {
  it('previews and cancels without writing, then applies one undoable edit', async () => {
    const { session, fs } = await open();
    fireEvent.click(screen.getByText('Review removals'));
    expect(screen.getByText(/args.engine.*MySQL/)).toBeTruthy();
    fireEvent.click(screen.getByText('Cancel'));
    expect(session.file.getState().dirtyCanvases.size).toBe(0);
    expect(await fs.readFile(MAIN_CANVAS_FILE)).toBe(yaml);
    fireEvent.click(screen.getByText('Review removals'));
    fireEvent.click(screen.getByText('Remove retired fields'));
    const data = () => session.file.getState().project!.root.data.nodes![0];
    await waitFor(() => expect(data()).not.toHaveProperty('args.engine'));
    expect(data()).toMatchObject({ args: { typo: true } });
    act(() => session.history.getState().undo());
    expect(data()).toHaveProperty('args.engine', 'MySQL');
  });

  it('keeps a view-only source unchanged', async () => {
    await open(true);
    expect(screen.queryByText('Review removals')).toBeNull();
    expect(screen.getByText(/Skipped archcanvas\/main.yaml.*read-only/i)).toBeTruthy();
  });

  it('refuses a stale preview after an external change', async () => {
    const { session, fs } = await open();
    fireEvent.click(screen.getByText('Review removals'));
    await fs.writeFile(MAIN_CANVAS_FILE, yaml.replace('MySQL', 'SQLite'));
    fireEvent.click(screen.getByText('Remove retired fields'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed/i);
    expect(session.file.getState().dirtyCanvases.size).toBe(0);
  });

  it('refuses to erase comments', async () => {
    const { session } = await open(false, '# keep\n');
    fireEvent.click(screen.getByText('Review removals'));
    fireEvent.click(screen.getByText('Remove retired fields'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/comments/i);
    expect(session.file.getState().dirtyCanvases.size).toBe(0);
  });
});
