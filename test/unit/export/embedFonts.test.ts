import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fontFaceCss } from '@/export/embedFonts';
import { FONT_FACES, setFontFileUrls } from '@/lib/fonts';

const rules = (css: string) => css.match(/@font-face/g)?.length ?? 0;

describe('fontFaceCss', () => {
  /** Mock fetch to return a fresh Response with fake font data on each call */
  function mockFetchOk(bytes = 8) {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(new ArrayBuffer(bytes), { status: 200 });
    });
  }

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    setFontFileUrls(FONT_FACES.map((f) => f.url));
  });

  it('builds @font-face rules for the ArchCanvas families when the fonts load', async () => {
    mockFetchOk();

    const css = await fontFaceCss();

    expect(css).toContain('@font-face');
    expect(css).toContain("font-family: 'ArchCanvas Inter'");
    expect(css).toContain("font-family: 'ArchCanvas Monaspace Argon'");
    expect(css).toContain('data:font/woff2;base64,');
    expect(rules(css)).toBe(3);
  });

  it('attaches nothing to the document', async () => {
    mockFetchOk();
    const before = document.querySelectorAll('style').length;

    await fontFaceCss();

    expect(document.querySelectorAll('style')).toHaveLength(before);
  });

  it('handles fetch failures gracefully (no rules)', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network error'));

    expect(await fontFaceCss()).toBe('');
  });

  it('handles non-ok responses gracefully', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 404 }));

    expect(await fontFaceCss()).toBe('');
  });

  it('fetches all three font files', async () => {
    const fetchSpy = mockFetchOk(4);

    await fontFaceCss();

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy).toHaveBeenCalledWith('/fonts/inter/InterVariable.woff2');
    expect(fetchSpy).toHaveBeenCalledWith('/fonts/monaspace-argon/MonaspaceArgon-Regular.woff2');
    expect(fetchSpy).toHaveBeenCalledWith('/fonts/monaspace-argon/MonaspaceArgon-Medium.woff2');
  });

  it("fetches the files a box recorded for its faces, not the website's public paths", async () => {
    const bundled = ['/assets/InterVariable-1.woff2', '/assets/MonaspaceArgon-Regular-2.woff2', '/assets/MonaspaceArgon-Medium-3.woff2'];
    setFontFileUrls(bundled);
    const fetchSpy = mockFetchOk(4);

    await fontFaceCss();

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual(bundled);
  });

  it('a face the page loads from a data: URL is embedded as that URL, without a fetch', async () => {
    const urls = [1, 2, 3].map((n) => `data:font/woff2;base64,AAAA${n}`);
    setFontFileUrls(urls);
    const fetchSpy = mockFetchOk();

    const css = await fontFaceCss();

    expect(rules(css)).toBe(3);
    for (const url of urls) expect(css).toContain(`url('${url}')`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('includes correct font weights in rules', async () => {
    mockFetchOk(4);

    const css = await fontFaceCss();

    expect(css).toContain('font-weight: 100 700');
    expect(css).toContain('font-weight: 400');
    expect(css).toContain('font-weight: 500');
  });

  it('still carries the other faces when one fetch fails', async () => {
    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount++;
      if (callCount === 2) throw new Error('Network error');
      return new Response(new ArrayBuffer(4), { status: 200 });
    });

    expect(rules(await fontFaceCss())).toBe(2);
  });

  it('a data: face and a failed fetch together: the data: face stays, the failed one drops', async () => {
    setFontFileUrls(['data:font/woff2;base64,AAAA1', '/fonts/x.woff2', 'data:font/woff2;base64,AAAA3']);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network error'));

    expect(rules(await fontFaceCss())).toBe(2);
  });
});
