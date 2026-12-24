import { describe, it, expect, beforeEach, afterEach, onTestFinished } from 'vitest';
import { getCanvasBackground, filterGhostElements } from '@/export/domUtils';
import { mountEmbedGuest } from '../../helpers/guest';

describe('getCanvasBackground', () => {
  let root: HTMLElement;
  let container: HTMLElement;

  beforeEach(() => {
    root = document.createElement('div');
    container = document.createElement('div');
    container.className = 'react-flow';
    root.appendChild(container);
    document.body.appendChild(root);
  });

  afterEach(() => {
    root.remove();
  });

  it('returns computed background color of .react-flow element', () => {
    container.style.backgroundColor = 'rgb(255, 0, 0)';
    expect(getCanvasBackground(root)).toBe('rgb(255, 0, 0)');
  });

  it('falls back when background is transparent', () => {
    container.style.backgroundColor = 'transparent';
    const bg = getCanvasBackground(root);
    // Should return a valid color string (CSS variable value or '#ffffff')
    expect(typeof bg).toBe('string');
    expect(bg.length).toBeGreaterThan(0);
    // Should match a color format (hex, rgb, or named color)
    expect(bg).toMatch(/^(#[0-9a-fA-F]{3,8}|rgb|[a-z]).*$/);
  });

  it('falls back when no .react-flow element exists', () => {
    container.remove();
    const bg = getCanvasBackground(root);
    expect(typeof bg).toBe('string');
    expect(bg.length).toBeGreaterThan(0);
    expect(bg).toMatch(/^(#[0-9a-fA-F]{3,8}|rgb|[a-z]).*$/);
  });

  it('falls back when there is no registered element', () => {
    const bg = getCanvasBackground(null);
    expect(bg).toMatch(/^(#[0-9a-fA-F]{3,8}|rgb|[a-z]).*$/);
  });

  it('ignores a .react-flow element outside the given root', () => {
    container.style.backgroundColor = 'rgb(255, 0, 0)';
    const other = document.createElement('div');
    expect(getCanvasBackground(other)).not.toBe('rgb(255, 0, 0)');
  });

  it.each(['embed', 'website'])("%s: falls back to the canvas element's --color-background, not <html>'s", (name) => {
    const canvas = document.createElement('div');
    (name === 'embed' ? mountEmbedGuest().app : document.body).appendChild(canvas);
    onTestFinished(() => canvas.remove());
    // happy-dom resolves no inherited custom properties (design section 8), so the value is set on the element read.
    // In a browser the website's canvas inherits it from <html>, and an embed's from its box.
    canvas.style.setProperty('--color-background', 'rgb(1, 2, 3)');
    document.documentElement.style.setProperty('--color-background', 'rgb(9, 9, 9)');
    onTestFinished(() => void document.documentElement.style.removeProperty('--color-background'));
    expect(getCanvasBackground(canvas)).toBe('rgb(1, 2, 3)');
  });
});

describe('filterGhostElements', () => {
  it('returns true for normal elements', () => {
    const el = document.createElement('div');
    expect(filterGhostElements(el)).toBe(true);
  });

  it('returns false for ghost elements', () => {
    const el = document.createElement('div');
    el.dataset.ghost = 'true';
    expect(filterGhostElements(el)).toBe(false);
  });

  it('returns false for minimap elements', () => {
    const el = document.createElement('div');
    el.classList.add('react-flow__minimap');
    expect(filterGhostElements(el)).toBe(false);
  });

  it('returns false for controls elements', () => {
    const el = document.createElement('div');
    el.classList.add('react-flow__controls');
    expect(filterGhostElements(el)).toBe(false);
  });

  it('returns true for non-ghost data attribute', () => {
    const el = document.createElement('div');
    el.dataset.ghost = 'false';
    expect(filterGhostElements(el)).toBe(true);
  });
});
