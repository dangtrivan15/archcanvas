import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { openDemo } from './helpers';

/**
 * What a host page must allow for the box: the demo document is served with a strict policy, and the box is browsed
 * and exported under it. A violation is something the box needs beyond the policy; `font-src data:` is the one
 * addition to `'self'` the package README names, because the box's fonts ship inside its script as `data:` URLs.
 */

const POLICY =
  "default-src 'self'; script-src 'self' 'report-sample'; style-src 'self' 'report-sample'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'";

interface Violation {
  violatedDirective: string;
  blockedURI: string;
  sourceFile: string;
  lineNumber: number;
  columnNumber: number;
  sample: string;
}

type ViolationWindow = Window & { __violations?: Violation[] };

/** Serves the demo document (path `/`) with its own response plus the policy, and collects every violation. */
async function underPolicy(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === '/',
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': POLICY } });
    },
  );
  await page.addInitScript(() => {
    const violations: Violation[] = [];
    (window as ViolationWindow).__violations = violations;
    document.addEventListener('securitypolicyviolation', (event) => {
      violations.push({
        violatedDirective: event.violatedDirective,
        blockedURI: event.blockedURI,
        sourceFile: event.sourceFile,
        lineNumber: event.lineNumber,
        columnNumber: event.columnNumber,
        sample: event.sample,
      });
    });
  });
}

const violations = (page: Page): Promise<Violation[]> =>
  page.evaluate(() => (window as ViolationWindow).__violations ?? []);

/** The styles the box computes for four elements, as the browser serializes them. */
const probe = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('#box > div')!.shadowRoot!;
    const ac = getComputedStyle(root.querySelector('.ac-root')!);
    const button = getComputedStyle(root.querySelector('button.toolbar-button')!);
    return {
      fontFamily: ac.fontFamily,
      color: ac.color,
      backgroundColor: ac.backgroundColor,
      buttonRadius: button.borderRadius,
    };
  });

test('(a) the box reaches ready under the policy, its fonts load, it computes the same styles, and nothing is blocked', async ({ page, context }) => {
  await underPolicy(page);
  await openDemo(page);

  const faces = await page.evaluate(async () => {
    const ours = [...document.fonts].filter((face) => face.family.replace(/^"(.*)"$/, '$1').startsWith('ArchCanvas'));
    await Promise.all(ours.map((face) => face.load()));
    return ours.map((face) => face.status);
  });
  expect(faces.length).toBeGreaterThan(0);
  expect(faces.every((status) => status === 'loaded')).toBe(true);

  const free = await context.newPage();
  await openDemo(free);
  expect(await probe(page)).toEqual(await probe(free));

  expect(await violations(page)).toEqual([]);
});

test('(b) exporting an SVG under the policy embeds the same three data: faces, and nothing is blocked', async ({ page }) => {
  await underPolicy(page);
  await openDemo(page);
  await page.evaluate(() => {
    Object.assign(window, {
      showSaveFilePicker: async () => {
        throw new Error('E2E test: no native file picker');
      },
    });
  });

  const box = page.locator('#box');
  await box.getByRole('menubar').getByText('File', { exact: true }).click();
  await box.getByRole('menuitem', { name: /Export…/ }).click();
  const dialog = box.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'SVG' })).toHaveAttribute('aria-pressed', 'true');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const file = (await (await download).path())!;
  await expect(dialog).toHaveCount(0);

  const svg = readFileSync(file, 'utf8');
  expect(svg.match(/@font-face/g)).toHaveLength(3);
  expect(svg.match(/url\('data:font\/woff2;base64,/g)).toHaveLength(3);
  expect(svg).toContain('ArchCanvas Inter');
  expect(svg).toContain('ArchCanvas Monaspace Argon');
  expect(await violations(page)).toEqual([]);
});
