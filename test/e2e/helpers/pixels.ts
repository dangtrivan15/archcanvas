import type { Page } from '@playwright/test';

export type Rgb = [number, number, number];

interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The rendered pixels of a page region given in CSS px, at the page's device
 * pixel ratio. Transitions are finished first, so a hover or selection colour
 * is read at its end value.
 */
async function screenshotPixels(page: Page, clip: Clip): Promise<{ width: number; height: number; data: number[] }> {
  const png = (await page.screenshot({ clip, animations: 'disabled' })).toString('base64');
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    return { width: img.width, height: img.height, data: [...ctx.getImageData(0, 0, img.width, img.height).data] };
  }, png);
}

const rgbAt = (px: { width: number; data: number[] }, col: number, row: number): Rgb => {
  const i = (row * px.width + col) * 4;
  return [px.data[i], px.data[i + 1], px.data[i + 2]];
};

/** The colour rendered at one point (CSS px). */
export async function colorAt(page: Page, x: number, y: number): Promise<Rgb> {
  const clip = { x: Math.floor(x) - 1, y: Math.floor(y) - 1, width: 3, height: 3 };
  const px = await screenshotPixels(page, clip);
  const scale = px.width / clip.width;
  return rgbAt(px, Math.floor((x - clip.x) * scale), Math.floor((y - clip.y) * scale));
}

/** The colours straight down from (x, y) for `length` CSS px, one per device pixel. */
export async function colorColumn(page: Page, x: number, y: number, length: number): Promise<Rgb[]> {
  const clip = { x: Math.floor(x) - 1, y: Math.floor(y), width: 3, height: Math.ceil(length) + 1 };
  const px = await screenshotPixels(page, clip);
  const scale = px.width / clip.width;
  const col = Math.floor((x - clip.x) * scale);
  const first = Math.floor((y - clip.y) * scale);
  return Array.from({ length: Math.floor(length * scale) }, (_, i) => rgbAt(px, col, first + i));
}

/** The largest difference between two colours in any channel (0–255). */
export const channelDiff = (a: Rgb, b: Rgb): number => Math.max(...a.map((c, i) => Math.abs(c - b[i])));
