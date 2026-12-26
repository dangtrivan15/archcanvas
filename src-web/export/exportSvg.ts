import type { Session } from '@/session';
import { ExportError } from './types';
import { getCanvasBackground } from './domUtils';
import { prepareExportClone } from './prepareExportClone';
import { renderToSvgString } from './buildSvgString';
import { fontFaceCss } from './embedFonts';

/**
 * Export the ReactFlow viewport as an SVG image.
 *
 * Pre-processes the DOM before capture: clones the viewport, inlines all
 * computed styles (resolving CSS variables, color-mix(), Tailwind @layer),
 * and materializes pseudo-elements. Then wraps the self-contained clone in a
 * foreignObject SVG document that carries the fonts as base64 `@font-face`
 * rules in its own markup. The clone is
 * measured in `container`, the guest's pop-up parent.
 */
export async function exportSvg(session: Session, container: HTMLElement): Promise<Blob> {
  const originalViewport = session.view.canvasElement?.querySelector(
    '.react-flow__viewport',
  ) as HTMLElement | null | undefined;

  if (!originalViewport) {
    throw new ExportError(
      'Could not find the ReactFlow viewport. Is the canvas mounted?',
      'NO_VIEWPORT',
    );
  }

  const fontCss = await fontFaceCss();
  const exportClone = await prepareExportClone(originalViewport, container);

  try {
    const svgText = renderToSvgString(exportClone.viewport, {
      width: exportClone.wrapper.clientWidth || originalViewport.scrollWidth,
      height: exportClone.wrapper.clientHeight || originalViewport.scrollHeight,
      backgroundColor: getCanvasBackground(session.view.canvasElement),
      fontCss,
    });

    return new Blob([svgText], { type: 'image/svg+xml' });
  } catch (err) {
    if (err instanceof ExportError) throw err;
    throw new ExportError(
      `SVG export failed: ${err instanceof Error ? err.message : String(err)}`,
      'RENDER_FAILED',
    );
  } finally {
    exportClone.cleanup();
  }
}
