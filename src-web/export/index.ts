import type { ExportFormat, ExportOptions, ExportResult } from './types';
import { ExportError } from './types';
import { exportSvg } from './exportSvg';
import { exportMarkdown } from './exportMarkdown';
import { createFileSaver } from '@/platform/fileSaver';
import type { Session } from '@/session';

export type { ExportOptions, ExportResult } from './types';
export type { ExportFormat } from './types';
export { ExportError } from './types';

/**
 * Perform a canvas export in the requested format.
 *
 * Returns the export result (data + suggested filename + MIME type).
 * An image is measured in `container`, the guest's pop-up parent; text needs none.
 * Throws ExportError on failure.
 */
export async function performExport(session: Session, options: ExportOptions, container: HTMLElement): Promise<ExportResult> {
  const projectName = session.file.getState().project?.root.data.project?.name ?? 'architecture';
  const safeName = projectName.replace(/[^a-zA-Z0-9_-]/g, '_');

  switch (options.format) {
    case 'svg': {
      const blob = await exportSvg(session, container);
      return {
        data: blob,
        filename: `${safeName}.svg`,
        mimeType: 'image/svg+xml',
      };
    }

    case 'markdown': {
      const canvasId = session.navigation.getState().currentCanvasId;
      const canvas = session.file.getState().getCanvas(canvasId);
      if (!canvas) {
        throw new ExportError(
          'No canvas is currently loaded.',
          'EMPTY_CANVAS',
        );
      }

      const nodes = canvas.data.nodes ?? [];
      const edges = canvas.data.edges ?? [];
      if (nodes.length === 0 && edges.length === 0) {
        throw new ExportError(
          'The canvas is empty. Add some nodes or edges before exporting.',
          'EMPTY_CANVAS',
        );
      }

      const text = exportMarkdown(canvas.data);
      return {
        data: text,
        filename: `${safeName}.md`,
        mimeType: 'text/markdown',
      };
    }

    default:
      throw new ExportError(`Unsupported format: ${options.format}`, 'UNKNOWN');
  }
}

/**
 * Perform an export and save to a file via the platform file saver.
 * Returns true if saved successfully, false if the user cancelled.
 * Throws ExportError on export failure.
 */
export async function exportAndSave(session: Session, options: ExportOptions, container: HTMLElement): Promise<boolean> {
  const result = await performExport(session, options, container);
  const saver = createFileSaver();

  const filters = getFilters(options.format);

  if (typeof result.data === 'string') {
    return saver.saveText(result.data, {
      defaultName: result.filename,
      mimeType: result.mimeType,
      filters,
    });
  }

  return saver.saveBlob(result.data, {
    defaultName: result.filename,
    mimeType: result.mimeType,
    filters,
  });
}

function getFilters(format: ExportFormat): Array<{ name: string; extensions: string[] }> {
  switch (format) {
    case 'svg':
      return [{ name: 'SVG Image', extensions: ['svg'] }];
    case 'markdown':
      return [{ name: 'Markdown', extensions: ['md'] }];
  }
}
