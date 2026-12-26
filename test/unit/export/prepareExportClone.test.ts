import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock the sub-modules so we can verify they are called without side effects
vi.mock('@/export/inlineStyles', () => ({
  inlineStyles: vi.fn(),
}));

vi.mock('@/export/materializePseudos', () => ({
  materializePseudos: vi.fn(),
}));

import { prepareExportClone } from '@/export/prepareExportClone';
import { inlineStyles } from '@/export/inlineStyles';
import { materializePseudos } from '@/export/materializePseudos';
import { mountEmbedGuest } from '../../helpers/guest';

describe('prepareExportClone', () => {
  let viewport: HTMLElement;

  beforeEach(() => {
    vi.clearAllMocks();
    viewport = document.createElement('div');
    viewport.className = 'react-flow__viewport';
    viewport.innerHTML = '<div class="node">Hello</div>';
    document.body.appendChild(viewport);
  });

  afterEach(() => {
    viewport.parentNode?.removeChild(viewport);
    // Clean up any leftover wrappers
    const wrappers = document.querySelectorAll('[style*="-99999px"]');
    wrappers.forEach((w) => w.parentNode?.removeChild(w));
  });

  it('returns a clone of the viewport', async () => {
    const result = await prepareExportClone(viewport, document.body);

    expect(result.viewport).toBeInstanceOf(HTMLElement);
    expect(result.viewport).not.toBe(viewport);
    expect(result.viewport.querySelector('.node')).toBeTruthy();

    result.cleanup();
  });

  it("appends the wrapper to the container it is given: document.body, the website's pop-up parent", async () => {
    const result = await prepareExportClone(viewport, document.body);

    expect(result.wrapper.parentNode).toBe(document.body);
    expect(result.wrapper.style.position).toBe('fixed');
    expect(result.wrapper.style.left).toBe('-99999px');

    result.cleanup();
  });

  it("appends the wrapper to the container it is given: an embed's pop-up parent, in the shadow root", async () => {
    const embed = mountEmbedGuest();
    const result = await prepareExportClone(viewport, embed.popups);

    expect(result.wrapper.parentNode).toBe(embed.popups);
    expect(embed.root.contains(result.wrapper)).toBe(true);
    expect(document.body.contains(result.wrapper)).toBe(false);

    result.cleanup();
    expect(result.wrapper.parentNode).toBeNull();
  });

  it('cleanup removes the wrapper from the DOM', async () => {
    const result = await prepareExportClone(viewport, document.body);

    expect(result.wrapper.parentNode).toBe(document.body);
    result.cleanup();
    expect(result.wrapper.parentNode).toBeNull();
  });

  it('calls inlineStyles with original and clone', async () => {
    const result = await prepareExportClone(viewport, document.body);

    expect(inlineStyles).toHaveBeenCalledTimes(1);
    expect(inlineStyles).toHaveBeenCalledWith(viewport, result.viewport);

    result.cleanup();
  });

  it('calls materializePseudos with original and clone', async () => {
    const result = await prepareExportClone(viewport, document.body);

    expect(materializePseudos).toHaveBeenCalledTimes(1);
    expect(materializePseudos).toHaveBeenCalledWith(viewport, result.viewport);

    result.cleanup();
  });

  it('attaches no <style> to the document, in the wrapper or anywhere else: the fonts go in the SVG, not the page', async () => {
    const before = document.querySelectorAll('style').length;
    const result = await prepareExportClone(viewport, document.body);

    expect(result.wrapper.querySelector('style')).toBeNull();
    expect(document.querySelectorAll('style')).toHaveLength(before);

    result.cleanup();
  });

  it('filters ghost elements from the clone', async () => {
    // Add a ghost element to the viewport
    const ghost = document.createElement('div');
    ghost.dataset.ghost = 'true';
    ghost.textContent = 'ghost';
    viewport.appendChild(ghost);

    const result = await prepareExportClone(viewport, document.body);

    const ghostInClone = result.viewport.querySelector('[data-ghost="true"]');
    expect(ghostInClone).toBeNull();

    result.cleanup();
  });

  it('filters minimap elements from the clone', async () => {
    const minimap = document.createElement('div');
    minimap.className = 'react-flow__minimap';
    viewport.appendChild(minimap);

    const result = await prepareExportClone(viewport, document.body);

    const minimapInClone = result.viewport.querySelector('.react-flow__minimap');
    expect(minimapInClone).toBeNull();

    result.cleanup();
  });

  it('filters controls elements from the clone', async () => {
    const controls = document.createElement('div');
    controls.className = 'react-flow__controls';
    viewport.appendChild(controls);

    const result = await prepareExportClone(viewport, document.body);

    const controlsInClone = result.viewport.querySelector('.react-flow__controls');
    expect(controlsInClone).toBeNull();

    result.cleanup();
  });

  it('cleanup is safe to call multiple times', async () => {
    const result = await prepareExportClone(viewport, document.body);

    result.cleanup();
    expect(() => result.cleanup()).not.toThrow();
  });
});
