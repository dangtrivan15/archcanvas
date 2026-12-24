import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { TemplatePickerDialogWrapper } from '@/components/templates/TemplatePickerDialogWrapper';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { snapshotSource, memorySource, VIEW_ONLY_TEXT } from '@/platform/projectSource';
import { createTestSession, renderInSession } from '../../helpers/session';
import type { Session } from '@/session';

const apply = vi.fn();
vi.mock('@/core/templates/apply', () => ({ applyTemplate: (...args: unknown[]) => apply(...args) }));
const template = { id: 't', name: 'T' };
vi.mock('@/components/templates/TemplatePickerDialog', () => ({
  TemplatePickerDialog: ({ onSelect }: { onSelect: (t: unknown) => Promise<void> }) => (
    <button onClick={() => void onSelect(template)}>Pick template</button>
  ),
}));

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

beforeEach(() => apply.mockReset());
afterEach(() => {
  cleanup();
  session.file.setState({ source: null, error: null, status: 'idle' });
});

describe('New from template', () => {
  it('on a view-only project refuses up front, with the project still loaded', async () => {
    const fs = new InMemoryFileSystem('p');
    const loadProject = vi.fn();
    session.file.setState({ source: snapshotSource(fs, 'p', '19 Dec 2026'), fs, status: 'ready', loadProject } as never);
    renderInSession(<TemplatePickerDialogWrapper />, session);

    fireEvent.click(screen.getByText('Pick template'));

    await waitFor(() => expect(session.file.getState().error).toBe(VIEW_ONLY_TEXT));
    expect(apply).not.toHaveBeenCalled();
    expect(loadProject).not.toHaveBeenCalled();
    expect(session.file.getState().status).toBe('ready');
  });

  it('on a writable project applies the template and reloads', async () => {
    const fs = new InMemoryFileSystem('p');
    const loadProject = vi.fn();
    session.file.setState({ source: memorySource(fs), fs, status: 'ready', loadProject } as never);
    renderInSession(<TemplatePickerDialogWrapper />, session);

    fireEvent.click(screen.getByText('Pick template'));

    await waitFor(() => expect(loadProject).toHaveBeenCalledWith(fs));
    expect(apply).toHaveBeenCalledWith(fs, template);
    expect(session.file.getState().error).toBeNull();
  });
});
