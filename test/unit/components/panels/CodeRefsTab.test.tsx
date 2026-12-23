import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { CodeRefsTab } from '@/components/panels/CodeRefsTab';
import { useGraphStore } from '@/store/graphStore';

vi.mock('@/store/graphStore', () => {
  const getState = vi.fn(() => ({ updateNode: vi.fn() }));
  return { useGraphStore: { getState }, createGraphStore: () => ({ getState }) };
});

describe('CodeRefsTab — codeRefs written as { append } in a patch file', () => {
  let mockUpdateNode: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockUpdateNode = vi.fn();
    vi.mocked(useGraphStore.getState).mockReturnValue({ updateNode: mockUpdateNode } as never);
  });

  const add = (path: string) => {
    fireEvent.click(screen.getByText('+ Add Code Ref'));
    fireEvent.change(screen.getByPlaceholderText('src/path/to/file.ts'), { target: { value: path } });
    fireEvent.click(screen.getByText('Add'));
  };

  it('lists the entries with the caption, and adding one keeps the append form', () => {
    render(<CodeRefsTab codeRefs={{ append: ['src/a.ts'] }} canvasId="main" nodeId="api" />);
    expect(screen.getByText('src/a.ts')).toBeDefined();
    expect(screen.getByText("Added to the base's list")).toBeDefined();
    add('src/b.ts');
    expect(mockUpdateNode).toHaveBeenCalledWith('main', 'api', { codeRefs: { append: ['src/a.ts', 'src/b.ts'] } });
  });

  it('removing an entry keeps the append form', () => {
    render(<CodeRefsTab codeRefs={{ append: ['src/a.ts', 'src/b.ts'] }} canvasId="main" nodeId="api" />);
    fireEvent.click(screen.getAllByTitle('Remove')[0]);
    expect(mockUpdateNode).toHaveBeenCalledWith('main', 'api', { codeRefs: { append: ['src/b.ts'] } });
  });

  it('a plain list stays a plain list, without the caption', () => {
    render(<CodeRefsTab codeRefs={['src/a.ts']} canvasId="main" nodeId="api" />);
    expect(screen.queryByText("Added to the base's list")).toBeNull();
    add('src/b.ts');
    expect(mockUpdateNode).toHaveBeenCalledWith('main', 'api', { codeRefs: ['src/a.ts', 'src/b.ts'] });
  });
});
