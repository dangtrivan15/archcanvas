import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Session } from '@/session';

// Mock buildSvgString module before importing the module under test
vi.mock('@/export/buildSvgString', () => ({
  renderToSvgString: vi.fn(),
}));

vi.mock('@/export/embedFonts', () => ({
  fontFaceCss: vi.fn().mockResolvedValue('@font-face { font-family: X; }'),
}));

// Mock prepareExportClone to avoid side effects in unit tests
vi.mock('@/export/prepareExportClone', () => ({
  prepareExportClone: vi.fn(),
}));

import { exportSvg } from '@/export/exportSvg';
import { ExportError } from '@/export/types';
import { renderToSvgString } from '@/export/buildSvgString';
import { prepareExportClone } from '@/export/prepareExportClone';

describe('exportSvg', () => {
  let canvasElement: HTMLElement;
  let viewport: HTMLElement;
  let session: Session;
  let mockCloneViewport: HTMLElement;
  let mockWrapper: HTMLElement;
  let mockCleanup: ReturnType<typeof vi.fn<() => void>>;
  /** The guest's pop-up parent, where the clone is measured. */
  let container: HTMLElement;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    viewport = document.createElement('div');
    viewport.className = 'react-flow__viewport';
    canvasElement = document.createElement('div');
    canvasElement.appendChild(viewport);
    document.body.appendChild(canvasElement);
    container = document.createElement('div');
    session = {
      view: { reactFlow: null, canvasElement },
    } as unknown as Session;

    mockCloneViewport = document.createElement('div');
    mockCloneViewport.className = 'react-flow__viewport';
    mockWrapper = document.createElement('div');
    mockCleanup = vi.fn();

    vi.mocked(prepareExportClone).mockResolvedValue({
      wrapper: mockWrapper,
      viewport: mockCloneViewport,
      cleanup: mockCleanup,
    });
  });

  afterEach(() => {
    canvasElement.remove();
    document.querySelectorAll('[data-decoy]').forEach((el) => el.remove());
  });

  it('calls prepareExportClone with the original viewport and the container', async () => {
    const svgContent = '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>';
    vi.mocked(renderToSvgString).mockReturnValue(svgContent);

    await exportSvg(session, container);

    expect(prepareExportClone).toHaveBeenCalledTimes(1);
    expect(prepareExportClone).toHaveBeenCalledWith(viewport, container);
  });

  it('calls renderToSvgString with the cloned viewport and returns an SVG blob', async () => {
    const svgContent = '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>';
    vi.mocked(renderToSvgString).mockReturnValue(svgContent);

    const result = await exportSvg(session, container);

    expect(renderToSvgString).toHaveBeenCalledTimes(1);
    expect(renderToSvgString).toHaveBeenCalledWith(mockCloneViewport, expect.objectContaining({
      backgroundColor: expect.any(String),
      fontCss: '@font-face { font-family: X; }',
    }));
    expect(result).toBeInstanceOf(Blob);
    expect(result.type).toBe('image/svg+xml');

    // Verify the blob content is the SVG string
    const text = await result.text();
    expect(text).toBe(svgContent);
  });

  it('throws ExportError with NO_VIEWPORT when viewport is missing', async () => {
    viewport.remove();

    try {
      await exportSvg(session, container);
      expect.unreachable('Expected ExportError');
    } catch (err) {
      expect(err).toBeInstanceOf(ExportError);
      expect((err as ExportError).code).toBe('NO_VIEWPORT');
    }
  });

  it('throws ExportError with RENDER_FAILED when renderToSvgString fails', async () => {
    vi.mocked(renderToSvgString).mockImplementation(() => {
      throw new Error('Serialization failed');
    });

    try {
      await exportSvg(session, container);
      expect.unreachable('Expected ExportError');
    } catch (err) {
      expect(err).toBeInstanceOf(ExportError);
      expect((err as ExportError).code).toBe('RENDER_FAILED');
      expect((err as ExportError).message).toContain('Serialization failed');
    }
  });

  it('calls cleanup after successful export', async () => {
    const svgContent = '<svg><rect/></svg>';
    vi.mocked(renderToSvgString).mockReturnValue(svgContent);

    await exportSvg(session, container);

    expect(mockCleanup).toHaveBeenCalledTimes(1);
  });

  it('calls cleanup even when renderToSvgString fails', async () => {
    vi.mocked(renderToSvgString).mockImplementation(() => {
      throw new Error('Failed');
    });

    try {
      await exportSvg(session, container);
    } catch {
      // expected
    }

    expect(mockCleanup).toHaveBeenCalledTimes(1);
  });

  it('throws NO_VIEWPORT when no canvas element is registered', async () => {
    session = { view: { reactFlow: null, canvasElement: null } } as unknown as Session;

    await expect(exportSvg(session, container)).rejects.toMatchObject({ code: 'NO_VIEWPORT' });
  });

  it('finds the viewport inside the registered element, not elsewhere on the page', async () => {
    const decoy = document.createElement('div');
    decoy.className = 'react-flow__viewport';
    decoy.dataset.decoy = 'true';
    document.body.insertBefore(decoy, document.body.firstChild);
    vi.mocked(renderToSvgString).mockReturnValue('<svg/>');

    await exportSvg(session, container);

    expect(prepareExportClone).toHaveBeenCalledWith(viewport, container);
    expect(prepareExportClone).not.toHaveBeenCalledWith(decoy, container);
  });
});
