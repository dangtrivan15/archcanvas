import { describe, it, expect } from 'vitest';
import { performExport, ExportError } from '@/export';
import type { Session } from '@/session';

function fakeSession(file: Record<string, unknown>, currentCanvasId = '__root__'): Session {
  return {
    file: { getState: () => file },
    navigation: { getState: () => ({ currentCanvasId }) },
    view: { reactFlow: null, canvasElement: null },
  } as unknown as Session;
}

describe('performExport — markdown', () => {
  function sessionWithCanvas(projectName: string, canvas: unknown): Session {
    return fakeSession({
      project: { root: { data: { project: { name: projectName } } } },
      getCanvas: () => canvas,
    });
  }

  it('exports markdown successfully with nodes and edges', async () => {
    const mockCanvas = {
      data: {
        project: { name: 'TestProject' },
        nodes: [
          { id: 'api', type: 'core/service', displayName: 'API' },
          { id: 'db', type: 'core/database', displayName: 'DB' },
        ],
        edges: [
          { from: { node: 'api' }, to: { node: 'db' } },
        ],
      },
    };

    const session = sessionWithCanvas('TestProject', mockCanvas);

    const result = await performExport(session, { format: 'markdown' }, document.body);

    expect(result.filename).toBe('TestProject.md');
    expect(result.mimeType).toBe('text/markdown');
    expect(typeof result.data).toBe('string');
    expect(result.data as string).toContain('# TestProject');
    expect(result.data as string).toContain('API');
  });

  it('throws ExportError for empty canvas with correct code and message', async () => {
    const mockCanvas = {
      data: {
        nodes: [],
        edges: [],
      },
    };

    const session = sessionWithCanvas('Test', mockCanvas);

    // Single invocation — check both type and message
    try {
      await performExport(session, { format: 'markdown' }, document.body);
      // Should not reach here
      expect.unreachable('Expected ExportError to be thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ExportError);
      expect((err as ExportError).message).toContain('empty');
      expect((err as ExportError).code).toBe('EMPTY_CANVAS');
    }
  });

  it('throws ExportError when no canvas is loaded', async () => {
    const session = fakeSession({ project: null, getCanvas: () => undefined });

    await expect(performExport(session, { format: 'markdown' }, document.body)).rejects.toThrow(ExportError);
  });

  it('sanitizes project name for filename', async () => {
    const mockCanvas = {
      data: {
        project: { name: 'My Project / v2' },
        nodes: [{ id: 'a', type: 'x' }],
        edges: [],
      },
    };

    const session = sessionWithCanvas('My Project / v2', mockCanvas);

    const result = await performExport(session, { format: 'markdown' }, document.body);
    expect(result.filename).toBe('My_Project___v2.md');
    expect(result.filename).not.toContain('/');
    expect(result.filename).not.toContain(' ');
  });

  it('throws ExportError for unsupported format', async () => {
    const session = sessionWithCanvas('Test', {
      data: { nodes: [{ id: 'a', type: 'x' }], edges: [] },
    });

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await performExport(session, { format: 'pdf' as any }, document.body);
      expect.unreachable('Expected ExportError to be thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ExportError);
      expect((err as ExportError).code).toBe('UNKNOWN');
      expect((err as ExportError).message).toContain('Unsupported format');
    }
  });

  it('uses "architecture" as default project name when none is set', async () => {
    const session = fakeSession({
      project: { root: { data: {} } },
      getCanvas: () => ({
        data: {
          nodes: [{ id: 'a', type: 'x' }],
          edges: [],
        },
      }),
    });

    const result = await performExport(session, { format: 'markdown' }, document.body);
    expect(result.filename).toBe('architecture.md');
  });
});
