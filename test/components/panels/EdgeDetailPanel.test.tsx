import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import type { Edge } from '@/types';

// ---------------------------------------------------------------------------
// Mock stores
// ---------------------------------------------------------------------------

const mockGraphState = {
  updateEdge: vi.fn(),
  addEntity: vi.fn().mockReturnValue({ ok: true }),
  addNote: vi.fn(),
};
vi.mock('@/store/graphStore', () => ({
  useGraphStore: Object.assign(vi.fn(() => mockGraphState), {
    getState: () => mockGraphState,
  }),
  createGraphStore: () => ({ getState: () => mockGraphState }),
}));

const canvasEntities = [
  { name: 'Order', description: 'A purchase order' },
  { name: 'User', description: 'A system user' },
];

const patchMode = { on: false };
vi.mock('@/store/fileStore', () => {
  const state = () => ({
    project: patchMode.on ? {} : null,
    source: null,
    getCanvas: () => ({
      data: { nodes: [], edges: [], entities: canvasEntities },
    }),
  });
  return {
    useFileStore: Object.assign((sel: (s: ReturnType<typeof state>) => unknown) => sel(state()), { getState: state }),
    createFileStore: () => ({ getState: state }),
  };
});
vi.mock('@/storage/patchCanvases', () => ({
  isPatchCanvas: () => patchMode.on,
}));

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

import { EdgeDetailPanel } from '@/components/panels/EdgeDetailPanel';
import { createTestSession, renderInSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const testEdge: Edge = {
  from: { node: 'svc-a' },
  to: { node: 'svc-b' },
  protocol: 'HTTP',
  label: 'call',
  entities: [],
};

const testEdgeWithAssigned: Edge = {
  ...testEdge,
  entities: ['Order'],
};

function setup(edge: Edge = testEdge) {
  renderInSession(<EdgeDetailPanel edge={edge} canvasId="__root__" />, session);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('EdgeDetailPanel — Entity Autocomplete', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGraphState.addEntity.mockReturnValue({ ok: true });
  });

  it('shows dropdown with matching entities on type', () => {
    setup();
    fireEvent.click(screen.getByText(/add entity/i));
    fireEvent.change(screen.getByPlaceholderText(/entity/i), { target: { value: 'Ord' } });
    expect(screen.getByText('Order')).toBeInTheDocument();
  });

  it('filters case-insensitively', () => {
    setup();
    fireEvent.click(screen.getByText(/add entity/i));
    fireEvent.change(screen.getByPlaceholderText(/entity/i), { target: { value: 'ord' } });
    expect(screen.getByText('Order')).toBeInTheDocument();
  });

  it('selects existing entity and updates edge', () => {
    setup();
    fireEvent.click(screen.getByText(/add entity/i));
    fireEvent.change(screen.getByPlaceholderText(/entity/i), { target: { value: 'Ord' } });
    fireEvent.click(screen.getByText('Order'));
    expect(mockGraphState.updateEdge).toHaveBeenCalledWith(
      '__root__', { from: { node: 'svc-a' }, to: { node: 'svc-b' } },
      expect.objectContaining({ entities: ['Order'] }),
    );
  });

  it('shows Create option when no match exists', () => {
    setup();
    fireEvent.click(screen.getByText(/add entity/i));
    fireEvent.change(screen.getByPlaceholderText(/entity/i), { target: { value: 'Payment' } });
    expect(screen.getByText(/create "Payment"/i)).toBeInTheDocument();
  });

  it('hides Create option when case-insensitive match exists', () => {
    setup();
    fireEvent.click(screen.getByText(/add entity/i));
    fireEvent.change(screen.getByPlaceholderText(/entity/i), { target: { value: 'order' } });
    expect(screen.queryByText(/create "order"/i)).not.toBeInTheDocument();
  });

  it('quick-creates and assigns entity', () => {
    setup();
    fireEvent.click(screen.getByText(/add entity/i));
    fireEvent.change(screen.getByPlaceholderText(/entity/i), { target: { value: 'Payment' } });
    fireEvent.click(screen.getByText(/create "Payment"/i));
    expect(mockGraphState.addEntity).toHaveBeenCalledWith(
      '__root__',
      expect.objectContaining({ name: 'Payment' }),
    );
    expect(mockGraphState.updateEdge).toHaveBeenCalled();
  });

  it('in a patch file, offers Use instead of Create and assigns the name without creating an entity', () => {
    patchMode.on = true;
    try {
      setup();
      fireEvent.click(screen.getByText(/add entity/i));
      fireEvent.change(screen.getByPlaceholderText(/entity/i), { target: { value: 'Payment' } });
      expect(screen.queryByText(/create "Payment"/i)).not.toBeInTheDocument();
      fireEvent.click(screen.getByText(/use "Payment"/i));
      expect(mockGraphState.addEntity).not.toHaveBeenCalled();
      expect(mockGraphState.updateEdge).toHaveBeenCalledWith('__root__', { from: { node: 'svc-a' }, to: { node: 'svc-b' } }, { entities: ['Payment'] });
    } finally {
      patchMode.on = false;
    }
  });

  it('handles DUPLICATE_ENTITY race — treats existing as match', () => {
    mockGraphState.addEntity.mockReturnValueOnce({
      ok: false, error: { code: 'DUPLICATE_ENTITY', name: 'Payment' },
    });
    setup();
    fireEvent.click(screen.getByText(/add entity/i));
    fireEvent.change(screen.getByPlaceholderText(/entity/i), { target: { value: 'Payment' } });
    fireEvent.click(screen.getByText(/create "Payment"/i));
    // Should still assign to edge despite addEntity failure
    expect(mockGraphState.updateEdge).toHaveBeenCalled();
  });

  it('excludes already-assigned entities from dropdown', () => {
    setup(testEdgeWithAssigned);
    fireEvent.click(screen.getByText(/add entity/i));
    fireEvent.change(screen.getByPlaceholderText(/entity/i), { target: { value: 'Ord' } });
    // 'Order' is already assigned, should not appear in dropdown options
    // But it may appear as a pill in the assigned list — check specifically in the dropdown
    const dropdown = screen.queryByRole('listbox');
    if (dropdown) {
      expect(dropdown.textContent).not.toContain('Order');
    }
  });

  it('dismisses dropdown on Escape', () => {
    setup();
    fireEvent.click(screen.getByText(/add entity/i));
    fireEvent.change(screen.getByPlaceholderText(/entity/i), { target: { value: 'Ord' } });
    fireEvent.keyDown(screen.getByPlaceholderText(/entity/i), { key: 'Escape' });
    // After Escape, the autocomplete input should be gone
    expect(screen.queryByPlaceholderText(/entity/i)).not.toBeInTheDocument();
  });
});

describe('EdgeDetailPanel — lists written as { append } in a patch file', () => {
  const appendEdge = {
    ...testEdge,
    entities: { append: ['Order'] },
    notes: { append: [{ author: 'ops', content: 'Patched note' }] },
  } as unknown as Edge;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the entries and the caption for entities and notes', () => {
    setup(appendEdge);
    expect(screen.getByText('Order')).toBeInTheDocument();
    expect(screen.getByText('Patched note')).toBeInTheDocument();
    expect(screen.getAllByText("Added to the base's list")).toHaveLength(2);
  });

  it('assigning and removing an entity keeps the append form', () => {
    setup(appendEdge);
    fireEvent.click(screen.getByText(/add entity/i));
    fireEvent.change(screen.getByPlaceholderText(/entity/i), { target: { value: 'Use' } });
    fireEvent.click(screen.getByText('User'));
    expect(mockGraphState.updateEdge).toHaveBeenLastCalledWith(
      '__root__', { from: { node: 'svc-a' }, to: { node: 'svc-b' } },
      { entities: { append: ['Order', 'User'] } },
    );
    fireEvent.click(screen.getByTitle('Remove entity'));
    expect(mockGraphState.updateEdge).toHaveBeenLastCalledWith(
      '__root__', { from: { node: 'svc-a' }, to: { node: 'svc-b' } },
      { entities: { append: [] } },
    );
  });
});

describe('EdgeDetailPanel — two edges between the same nodes that differ by port', () => {
  beforeEach(() => vi.clearAllMocks());
  const second: Edge = { from: { node: 'svc-a', port: 'p2' }, to: { node: 'svc-b' } };
  const ref = { from: { node: 'svc-a', port: 'p2' }, to: { node: 'svc-b' } };

  it('the header names the port, so the two edges can be told apart', () => {
    setup(second);
    expect(screen.getByRole('heading').textContent).toBe("svc-a (port 'p2')→svc-b");
  });

  it('changing the label of the second edge names the second edge, port included', () => {
    setup(second);
    const input = screen.getByPlaceholderText('Optional label');
    fireEvent.change(input, { target: { value: 'second' } });
    fireEvent.blur(input);
    expect(mockGraphState.updateEdge).toHaveBeenCalledTimes(1);
    expect(mockGraphState.updateEdge).toHaveBeenCalledWith('__root__', ref, { label: 'second' });
  });

  it('adding a note to the second edge names the second edge, port included', () => {
    setup(second);
    fireEvent.click(screen.getByText('+ Add Note'));
    fireEvent.change(screen.getByPlaceholderText('Note content...'), { target: { value: 'n' } });
    fireEvent.click(screen.getByText('Save'));
    expect(mockGraphState.updateEdge).toHaveBeenCalledWith('__root__', ref, { notes: [expect.objectContaining({ content: 'n' })] });
  });
});

describe('EdgeDetailPanel — callback', () => {
  beforeEach(() => vi.clearAllMocks());
  const label = /Callback \(reply to a request going the other way\)/;

  it('checking the box writes callback: true', () => {
    setup();
    fireEvent.click(screen.getByLabelText(label));
    expect(mockGraphState.updateEdge).toHaveBeenCalledWith('__root__', { from: { node: 'svc-a' }, to: { node: 'svc-b' } }, { callback: true });
  });

  it('unchecking writes undefined, never false', () => {
    setup({ ...testEdge, callback: true });
    const box = screen.getByLabelText(label) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(mockGraphState.updateEdge).toHaveBeenCalledWith('__root__', { from: { node: 'svc-a' }, to: { node: 'svc-b' } }, { callback: undefined });
  });
});
