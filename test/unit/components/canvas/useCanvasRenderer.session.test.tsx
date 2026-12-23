import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { createSession, defaultSession } from '@/session';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import { serializeCanvas } from '@/storage/yamlCodec';
import { wrapperFor } from '../../../helpers/session';

type Pos = { x: number; y: number };
const pendingRuns: Array<{ resolve: (m: Map<string, Pos>) => void }> = [];

vi.mock('@/core/layout/placement', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/layout/placement')>();
  return {
    ...actual,
    placeUnpositioned: vi.fn(() => new Promise<Map<string, Pos>>((resolve) => pendingRuns.push({ resolve }))),
  };
});
import { useCanvasRenderer } from '@/components/canvas/hooks/useCanvasRenderer';

describe('useCanvasRenderer writes placement to the session in context', () => {
  it('fills the provider session placement and leaves the default session empty', async () => {
    const a = defaultSession();
    const b = createSession();
    const fs = new InMemoryFileSystem();
    fs.seed({
      'archcanvas/main.yaml': serializeCanvas({
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [{ id: 'a', type: 'compute/service' }],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any),
    });
    await b.types.getState().initialize();
    await b.file.getState().openProject(memorySource(fs));

    renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(b) });
    await vi.waitFor(() => expect(pendingRuns.length).toBe(1));
    await act(async () => {
      pendingRuns[0].resolve(new Map([['a', { x: 1, y: 2 }]]));
    });

    await vi.waitFor(() => expect(b.placement.getState().results.size).toBe(1));
    expect(b.placement.getState().displayed.size).toBe(1);
    expect(a.placement.getState().results.size).toBe(0);
    expect(a.placement.getState().displayed.size).toBe(0);
  });
});
