import { screen, fireEvent, waitFor } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { CreateSubsystemDialog } from '@/components/CreateSubsystemDialog';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { memorySource } from '@/platform/projectSource';
import { createTestSession, renderInSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const type = (id: string, value: string) =>
  fireEvent.change(screen.getByTestId(id), { target: { value } });

describe('CreateSubsystemDialog file name', () => {
  beforeEach(async () => {
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    const fs = new InMemoryFileSystem();
    fs.seed({ 'archcanvas/main.yaml': serializeCanvas({ apiVersion: 'archcanvas/v1', project: { name: 'T' }, nodes: [{ id: 'node-a', type: 'compute/service' }], edges: [] } as never) });
    await session.file.getState().openProject(memorySource(fs));
    await session.types.getState().initialize();
    session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY });
  });

  it('defaults to <id>.yaml when the ID is overridden and no file name is typed', async () => {
    renderInSession(<CreateSubsystemDialog open type="compute/service" onClose={vi.fn()} />, session);
    type('subsystem-name-input', 'Svc');
    type('subsystem-id-input', 'svc-2');
    expect((screen.getByTestId('subsystem-filename-input') as HTMLInputElement).value).toBe('svc-2.yaml');
    fireEvent.click(screen.getByTestId('subsystem-create-btn'));
    await waitFor(() => expect(session.file.getState().getCanvas('svc-2')).toBeDefined());
    expect(session.file.getState().getCanvas('svc-2')!.filePath).toBe('archcanvas/svc-2.yaml');
  });

  it('creates exactly the typed file name', async () => {
    renderInSession(<CreateSubsystemDialog open type="compute/service" onClose={vi.fn()} />, session);
    type('subsystem-name-input', 'Billing');
    type('subsystem-filename-input', 'invoices.yaml');
    fireEvent.click(screen.getByTestId('subsystem-create-btn'));
    await waitFor(() => expect(session.file.getState().getCanvas('billing')).toBeDefined());
    expect(session.file.getState().getCanvas('billing')!.filePath).toBe('archcanvas/invoices.yaml');
  });

  it('refuses a folder in the file name', () => {
    renderInSession(<CreateSubsystemDialog open type="compute/service" onClose={vi.fn()} />, session);
    type('subsystem-name-input', 'Billing');
    type('subsystem-filename-input', 'a/b.yaml');
    fireEvent.click(screen.getByTestId('subsystem-create-btn'));
    expect(screen.getByTestId('subsystem-error').textContent).toBe(
      "File name must end in .yaml and can't contain folders.",
    );
  });
});
