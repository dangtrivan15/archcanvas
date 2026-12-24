import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Session } from '@/session';

// We need to mock the fileSaver module before importing exportAndSave
vi.mock('@/platform/fileSaver', () => ({
  createFileSaver: vi.fn(),
}));

// Mock buildSvgString module for SVG tests
vi.mock('@/export/buildSvgString', () => ({
  renderToSvgString: vi.fn(),
}));

// Mock prepareExportClone to avoid DOM side effects
vi.mock('@/export/prepareExportClone', () => ({
  prepareExportClone: vi.fn(),
}));

import { exportAndSave, ExportError } from '@/export';
import { createFileSaver } from '@/platform/fileSaver';
import { renderToSvgString } from '@/export/buildSvgString';
import { prepareExportClone } from '@/export/prepareExportClone';

describe('exportAndSave', () => {
  const mockSaver = {
    saveBlob: vi.fn().mockResolvedValue(true),
    saveText: vi.fn().mockResolvedValue(true),
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    // Clear call history on manual vi.fn() mocks (restoreAllMocks only resets implementations)
    mockSaver.saveBlob.mockClear();
    mockSaver.saveText.mockClear();
    vi.mocked(createFileSaver).mockReturnValue(mockSaver);
    mockSaver.saveBlob.mockResolvedValue(true);
    mockSaver.saveText.mockResolvedValue(true);

    // Set up prepareExportClone mock
    const mockCloneViewport = document.createElement('div');
    vi.mocked(prepareExportClone).mockResolvedValue({
      wrapper: document.createElement('div'),
      viewport: mockCloneViewport,
      cleanup: vi.fn(),
    });

    // Default renderToSvgString mock
    vi.mocked(renderToSvgString).mockReturnValue('<svg><rect/></svg>');

    canvasElement = document.createElement('div');
    const viewport = document.createElement('div');
    viewport.className = 'react-flow__viewport';
    canvasElement.appendChild(viewport);
  });

  let canvasElement: HTMLElement;
  /** The guest's pop-up parent, where the SVG export measures its clone. */
  const container = document.createElement('div');

  function makeSession(
    projectName: string = 'Test',
    canvas: unknown = {
      data: {
        project: { name: projectName },
        nodes: [{ id: 'a', type: 'core/service' }],
        edges: [],
      },
    },
  ): Session {
    return {
      file: {
        getState: () => ({
          project: { root: { data: { project: { name: projectName } } } },
          getCanvas: () => canvas,
        }),
      },
      navigation: { getState: () => ({ currentCanvasId: '__root__' }) },
      view: { reactFlow: null, canvasElement },
    } as unknown as Session;
  }

  it('saves markdown via saveText', async () => {
    const session = makeSession();
    const result = await exportAndSave(session, { format: 'markdown' }, container);

    expect(result).toBe(true);
    expect(mockSaver.saveText).toHaveBeenCalledTimes(1);
    expect(mockSaver.saveText).toHaveBeenCalledWith(
      expect.stringContaining('# Test'),
      expect.objectContaining({
        defaultName: 'Test.md',
        mimeType: 'text/markdown',
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      }),
    );
  });

  it('saves SVG via saveBlob', async () => {
    const session = makeSession();

    const result = await exportAndSave(session, { format: 'svg' }, container);

    expect(result).toBe(true);
    expect(prepareExportClone).toHaveBeenCalledWith(expect.any(HTMLElement), container);
    expect(mockSaver.saveBlob).toHaveBeenCalledTimes(1);
    expect(mockSaver.saveBlob).toHaveBeenCalledWith(
      expect.any(Blob),
      expect.objectContaining({
        defaultName: 'Test.svg',
        mimeType: 'image/svg+xml',
        filters: [{ name: 'SVG Image', extensions: ['svg'] }],
      }),
    );
  });

  it('returns false when user cancels save dialog', async () => {
    const session = makeSession();
    mockSaver.saveText.mockResolvedValue(false);

    const result = await exportAndSave(session, { format: 'markdown' }, container);
    expect(result).toBe(false);
  });

  it('propagates ExportError for empty canvas', async () => {
    const session = makeSession('Test', { data: { nodes: [], edges: [] } });

    await expect(exportAndSave(session, { format: 'markdown' }, container)).rejects.toThrow(ExportError);
  });
});
