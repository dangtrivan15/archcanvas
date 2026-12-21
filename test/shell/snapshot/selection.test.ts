import { describe, it, expect } from 'vitest';
import { stringify } from 'yaml';
import { selectProjectFiles, type Selection } from '@/shell/snapshot';
import { NO_PROJECT_TEXT, NOT_A_PROJECT_TEXT } from '@/platform/projectSource';
import { MAX_BYTES, MAX_FILES } from '@/storage/pins/github';
import { fileAt, pick, watchedFile } from './pickedFiles';

const MARK = 'apiVersion: archcanvas/v1\n';
const MAIN = stringify({ apiVersion: 'archcanvas/v1', project: { name: 'Shop' }, nodes: [] });
const AAA = 'a'.repeat(40);
const BBB = 'b'.repeat(40);
const CCC = 'c'.repeat(40);
const DDD = 'd'.repeat(40);
const vendor = (repo: string, rev: string, path = '') =>
  `archcanvas/vendor/github.com/acme/${repo}/${rev}${path ? `/${path}` : ''}`;
const pinTo = (repo: string, rev: string, extra: Record<string, unknown> = {}) => ({
  git: `https://github.com/acme/${repo}`,
  rev,
  ...extra,
});

function paths(sel: Selection): string[] {
  if (!sel.ok) throw new Error(`refused: ${sel.reason}`);
  return sel.files.map((f) => f.path).sort();
}

function reason(sel: Selection): string {
  if (sel.ok) throw new Error('expected a refusal');
  return sel.reason;
}

describe('selectProjectFiles', () => {
  it('accepts a repo folder', async () => {
    const files = pick({ 'repo/archcanvas/main.yaml': MAIN, 'repo/src/a.ts': 'x' });
    const sel = await selectProjectFiles(files);
    expect(paths(sel)).toEqual(['archcanvas/main.yaml']);
    expect(sel.ok && sel.files[0].file).toBe(files[0]);
  });

  it('accepts the archcanvas folder itself', async () => {
    const sel = await selectProjectFiles(
      pick({ 'archcanvas/main.yaml': MAIN, 'archcanvas/nodedefs/x.yaml': 'kind: NodeDef\n' }),
    );
    expect(paths(sel)).toEqual(['archcanvas/main.yaml', 'archcanvas/nodedefs/x.yaml']);
  });

  it('refuses a pick whose main.yaml has no project marker, saying the line is missing', async () => {
    const foreign = 'apiVersion: v1\nkind: ConfigMap\n';
    expect(reason(await selectProjectFiles(pick({ 'repo/archcanvas/main.yaml': foreign })))).toBe(NOT_A_PROJECT_TEXT);
    expect(reason(await selectProjectFiles(pick({ 'archcanvas/main.yaml': foreign })))).toBe(NOT_A_PROJECT_TEXT);
  });

  it('accepts a marked repo pick', async () => {
    expect((await selectProjectFiles(pick({ 'repo/archcanvas/main.yaml': MAIN }))).ok).toBe(true);
  });

  it('resolves a repo folder that is itself named archcanvas to the repo', async () => {
    const sel = await selectProjectFiles(pick({ 'archcanvas/archcanvas/main.yaml': MAIN, 'archcanvas/README.md': 'x' }));
    expect(paths(sel)).toEqual(['archcanvas/main.yaml']);
  });

  it('keeps every archcanvas file of a repo folder, re-rooted, and nothing else', async () => {
    const sel = await selectProjectFiles(
      pick({
        'repo/archcanvas/main.yaml': MAIN,
        'repo/archcanvas/svc.yaml': 'nodes: []\n',
        'repo/archcanvas/nodedefs/x.yaml': 'kind: NodeDef\n',
        'repo/archcanvas/.gitignore': 'vendor/\n',
        'repo/README.md': '# repo\n',
        'repo/sub/archcanvas/main.yaml': MAIN,
        'repo/.archcanvasx/main.yaml': MAIN,
      }),
    );
    expect(paths(sel)).toEqual([
      'archcanvas/.gitignore',
      'archcanvas/main.yaml',
      'archcanvas/nodedefs/x.yaml',
      'archcanvas/svc.yaml',
    ]);
  });

  it('refuses a folder without a project', async () => {
    const picks: Record<string, string>[] = [
      {},
      { 'repo/src/a.ts': 'x' },
      { 'repo/archcanvas/other.yaml': 'x: 1\n' },
      { 'repo/sub/archcanvas/main.yaml': MAIN },
      { 'nodedefs/main.yaml': MAIN },
      { 'archcanvas/nodedefs/x.yaml': 'kind: NodeDef\n' },
    ];
    for (const files of picks) {
      expect(reason(await selectProjectFiles(pick(files)))).toBe(NO_PROJECT_TEXT);
    }
  });

  it('refuses a main.yaml that is not UTF-8 text', async () => {
    // The marker line reads fine; a stray 0xff after it is not UTF-8.
    const notUtf8 = new Uint8Array([...new TextEncoder().encode(`${MARK}# `), 0xff, 0xfe]);
    const why = reason(await selectProjectFiles(pick({ 'repo/archcanvas/main.yaml': notUtf8 })));
    expect(why).toContain('archcanvas/main.yaml');
    expect(why).toContain('UTF-8');
  });

  it('selects other files without reading them, text or not', async () => {
    const reads = { count: 0 };
    const sel = await selectProjectFiles([
      fileAt('repo/archcanvas/main.yaml', MAIN),
      watchedFile('repo/archcanvas/.DS_Store', reads),
      watchedFile('repo/archcanvas/exports/diagram.png', reads),
    ]);
    expect(paths(sel)).toEqual(['archcanvas/.DS_Store', 'archcanvas/exports/diagram.png', 'archcanvas/main.yaml']);
    expect(reads.count).toBe(0);
  });

  it('refuses files that carry no folder path', async () => {
    const bare = new File([MAIN], 'main.yaml');
    expect(reason(await selectProjectFiles([bare]))).toBe(NO_PROJECT_TEXT);
  });

  it('keeps only referenced vendor revisions', async () => {
    const main = stringify({
      apiVersion: 'archcanvas/v1',
      extends: 'platform',
      projects: { platform: pinTo('platform', AAA), broken: { git: 'https://example.com/x' } },
    });
    // The kept base pins its own base, inside a folder of that repo.
    const platformMain = stringify({
      apiVersion: 'archcanvas/v1',
      extends: 'core',
      projects: { core: pinTo('Core', CCC, { path: 'libs/core' }) },
    });
    const sel = await selectProjectFiles(
      pick({
        'repo/archcanvas/main.yaml': main,
        [`repo/${vendor('platform', AAA)}/archcanvas/main.yaml`]: platformMain,
        [`repo/${vendor('platform', AAA)}/archcanvas/complete.json`]: '{}\n',
        [`repo/${vendor('platform', BBB)}/archcanvas/main.yaml`]: MAIN,
        [`repo/${vendor('core', CCC, 'libs/core')}/archcanvas/main.yaml`]: MAIN,
        [`repo/${vendor('core', CCC, 'libs/core-old')}/archcanvas/main.yaml`]: MAIN,
        [`repo/${vendor('core', DDD, 'libs/core')}/archcanvas/main.yaml`]: MAIN,
        'repo/archcanvas/vendor/README': 'stray\n',
      }),
    );
    expect(paths(sel)).toEqual([
      'archcanvas/main.yaml',
      `${vendor('core', CCC, 'libs/core')}/archcanvas/main.yaml`,
      `${vendor('platform', AAA)}/archcanvas/complete.json`,
      `${vendor('platform', AAA)}/archcanvas/main.yaml`,
    ]);
  });

  it('keeps a vendored base whose complete.json did not arrive', async () => {
    const main = stringify({ apiVersion: 'archcanvas/v1', extends: 'platform', projects: { platform: pinTo('platform', AAA) } });
    const sel = await selectProjectFiles(
      pick({
        'archcanvas/main.yaml': main,
        [`${vendor('platform', AAA)}/archcanvas/main.yaml`]: MAIN,
      }),
    );
    expect(paths(sel)).toEqual(['archcanvas/main.yaml', `${vendor('platform', AAA)}/archcanvas/main.yaml`]);
  });

  it('a vendor cycle ends', async () => {
    const a = stringify({ apiVersion: 'archcanvas/v1', projects: { b: pinTo('b', BBB) } });
    const b = stringify({ apiVersion: 'archcanvas/v1', projects: { a: pinTo('a', AAA) } });
    const sel = await selectProjectFiles(
      pick({
        'archcanvas/main.yaml': a,
        [`${vendor('a', AAA)}/archcanvas/main.yaml`]: a,
        [`${vendor('b', BBB)}/archcanvas/main.yaml`]: b,
      }),
    );
    expect(paths(sel)).toHaveLength(3);
  });

  it('enforces limits', async () => {
    const atLimit: Record<string, string> = { 'repo/archcanvas/main.yaml': MAIN };
    for (let i = 1; i < MAX_FILES; i++) atLimit[`repo/archcanvas/c${i}.yaml`] = 'x: 1\n';
    expect(paths(await selectProjectFiles(pick(atLimit)))).toHaveLength(MAX_FILES);

    const tooMany = { ...atLimit, 'repo/archcanvas/one-more.yaml': 'x: 1\n' };
    const many = reason(await selectProjectFiles(pick(tooMany)));
    expect(many).toContain(`${MAX_FILES}`);
    expect(many).toContain('files');

    const big = [fileAt('repo/archcanvas/main.yaml', MAIN), watchedFile('repo/archcanvas/big.yaml', { count: 0 }, 21 * 1024 * 1024)];
    const large = reason(await selectProjectFiles(big));
    expect(large).toContain(`${MAX_BYTES / (1024 * 1024)} MB`);
  });

  it('dropped vendor revisions do not count toward the limits', async () => {
    const files = [fileAt('repo/archcanvas/main.yaml', MAIN)];
    for (let i = 0; i < MAX_FILES + 50; i++) {
      files.push(fileAt(`repo/${vendor('old', BBB)}/archcanvas/c${i}.yaml`, 'x: 1\n'));
    }
    files.push(watchedFile(`repo/${vendor('old', AAA)}/archcanvas/big.yaml`, { count: 0 }, MAX_BYTES + 1));
    expect(paths(await selectProjectFiles(files))).toEqual(['archcanvas/main.yaml']);
  });

  it('name comes from project.name, else the folder', async () => {
    const named = await selectProjectFiles(pick({ 'repo/archcanvas/main.yaml': MAIN }));
    expect(named.ok && named.name).toBe('Shop');

    const unnamed = await selectProjectFiles(pick({ 'repo/archcanvas/main.yaml': `${MARK}nodes: []\n` }));
    expect(unnamed.ok && unnamed.name).toBe('repo');

    const blank = await selectProjectFiles(pick({ 'repo/archcanvas/main.yaml': `${MARK}project:\n  name: "  "\n` }));
    expect(blank.ok && blank.name).toBe('repo');

    const unparseable = await selectProjectFiles(pick({ 'my repo/archcanvas/main.yaml': `${MARK}nodes: [\n` }));
    expect(unparseable.ok && unparseable.name).toBe('my repo');

    const dir = await selectProjectFiles(pick({ 'archcanvas/main.yaml': `${MARK}nodes: []\n` }));
    expect(dir.ok && dir.name).toBe('archcanvas');
  });

  it('ignores 20k foreign files without reading them', async () => {
    const reads = { count: 0 };
    const files: File[] = [];
    for (let i = 0; i < 20_000; i++) {
      const where = i % 4 === 0 ? `.git/objects/${i % 256}/${i}` : `node_modules/pkg${i % 900}/lib/f${i}.js`;
      files.push(watchedFile(`repo/${where}`, reads, 4096));
    }
    files.splice(12_345, 0, fileAt('repo/archcanvas/main.yaml', MAIN));
    // Inside the project, only main.yaml is read.
    files.push(watchedFile('repo/archcanvas/nodedefs/x.yaml', reads));

    const started = performance.now();
    const sel = await selectProjectFiles(files);
    const elapsed = performance.now() - started;

    expect(paths(sel)).toEqual(['archcanvas/main.yaml', 'archcanvas/nodedefs/x.yaml']);
    expect(reads.count).toBe(0);
    expect(elapsed).toBeLessThan(500);
  });

  it('copies unusual names consistently', async () => {
    const unusual = [
      'archcanvas/my canvas.yaml',
      'archcanvas/日本.yaml',
      'archcanvas/🙂.yaml',
      'archcanvas/.hidden.yaml',
      'archcanvas/nodedefs/Ünïcode tÿpe.yaml',
    ];
    const files: Record<string, string> = { 'repo/archcanvas/main.yaml': MAIN };
    for (const p of unusual) files[`repo/${p}`] = 'x: 1\n';
    // A foreign file's name never matters.
    files['repo/src/odd\\name.ts'] = 'x';
    expect(paths(await selectProjectFiles(pick(files)))).toEqual(['archcanvas/main.yaml', ...unusual].sort());

    const slashed = selectProjectFiles(pick({ 'repo/archcanvas/main.yaml': MAIN, 'repo/archcanvas/a\\b.yaml': 'x: 1\n' }));
    await expect(slashed).resolves.toMatchObject({ ok: false });
    const why = reason(await slashed);
    expect(why).toContain('a\\b.yaml');
    expect(why).toContain('backslash');
  });
});
