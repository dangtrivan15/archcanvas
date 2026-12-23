import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { NotesTab } from '@/components/panels/NotesTab';
import type { Session } from '@/session';
import { createTestSession, renderInSession } from '../../../helpers/session';

// The session's graph store has its actions replaced, to capture what gets saved.
let session: Session;

describe('NotesTab', () => {
  let mockUpdateNode: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    session = createTestSession();
    mockUpdateNode = vi.fn();
    session.graph.setState({ updateNode: mockUpdateNode, updateEdge: vi.fn() } as never);
  });

  it('generates id and createdAt when adding a new note', async () => {
    renderInSession(<NotesTab notes={[]} canvasId="main" nodeId="api" />, session);

    // Click "+ Add Note"
    fireEvent.click(screen.getByText('+ Add Note'));

    // Fill in content (minimum required field for save)
    const contentInput = screen.getByPlaceholderText('Note content...');
    fireEvent.change(contentInput, { target: { value: 'test note' } });

    // Click Save
    fireEvent.click(screen.getByText('Save'));

    // Verify updateNode was called with a note that has id and createdAt
    expect(mockUpdateNode).toHaveBeenCalledWith('main', 'api', {
      notes: [
        expect.objectContaining({
          id: expect.any(String),
          createdAt: expect.any(String),
          author: 'anonymous',
          content: 'test note',
        }),
      ],
    });

    const savedNotes = mockUpdateNode.mock.calls[0][2].notes;
    // id should look like a UUID fragment
    expect(savedNotes[0].id).toMatch(/^[0-9a-f-]+$/);
    // createdAt should be ISO format
    expect(new Date(savedNotes[0].createdAt).toISOString()).toBe(savedNotes[0].createdAt);
  });

  it('preserves id and createdAt when editing an existing note', () => {
    const existingNote = {
      id: 'existing-id',
      author: 'van',
      content: 'original',
      createdAt: '2026-03-12T10:00:00.000Z',
    };

    renderInSession(<NotesTab notes={[existingNote]} canvasId="main" nodeId="api" />, session);

    // Click Edit on the existing note
    fireEvent.click(screen.getByText('Edit'));

    // Change content
    const contentInput = screen.getByDisplayValue('original');
    fireEvent.change(contentInput, { target: { value: 'updated' } });

    // Click Save
    fireEvent.click(screen.getByText('Save'));

    const savedNotes = mockUpdateNode.mock.calls[0][2].notes;
    expect(savedNotes[0].id).toBe('existing-id');
    expect(savedNotes[0].createdAt).toBe('2026-03-12T10:00:00.000Z');
    expect(savedNotes[0].content).toBe('updated');
  });

  it('renders existing notes without id using fallback key (no crash)', () => {
    const legacyNote = { author: 'van', content: 'old note' };

    // Should render without errors
    const { container } = renderInSession(<NotesTab notes={[legacyNote]} canvasId="main" nodeId="api" />, session);

    expect(screen.getByText('old note')).toBeDefined();
    // Verify it rendered (no key warning crash)
    expect(container.querySelectorAll('.group')).toHaveLength(1);
  });
});

describe('NotesTab — notes written as { append } in a patch file', () => {
  let mockUpdateNode: ReturnType<typeof vi.fn>;
  const kept = { id: 'n1', author: 'ops', content: 'from the patch' };

  beforeEach(() => {
    session = createTestSession();
    mockUpdateNode = vi.fn();
    session.graph.setState({ updateNode: mockUpdateNode, updateEdge: vi.fn() } as never);
  });

  it('lists the entries with the caption', () => {
    renderInSession(<NotesTab notes={{ append: [kept] }} canvasId="main" nodeId="api" />, session);
    expect(screen.getByText('from the patch')).toBeDefined();
    expect(screen.getByText("Added to the base's list")).toBeDefined();
  });

  it('a plain list has no caption', () => {
    renderInSession(<NotesTab notes={[kept]} canvasId="main" nodeId="api" />, session);
    expect(screen.queryByText("Added to the base's list")).toBeNull();
  });

  it('adding a note keeps the append form', () => {
    renderInSession(<NotesTab notes={{ append: [kept] }} canvasId="main" nodeId="api" />, session);
    fireEvent.click(screen.getByText('+ Add Note'));
    fireEvent.change(screen.getByPlaceholderText('Note content...'), { target: { value: 'second' } });
    fireEvent.click(screen.getByText('Save'));
    expect(mockUpdateNode).toHaveBeenCalledWith('main', 'api', {
      notes: { append: [kept, expect.objectContaining({ content: 'second' })] },
    });
  });
});
