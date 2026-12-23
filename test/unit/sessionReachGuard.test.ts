import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// Non-React modules act on the session they are given. Reaching a session store hook's state directly, or the
// default session, would bind them to the one website session and break once a page holds several.
// Components, the session's own modules, the shell and the two entry files are where a session is chosen.
const ROOT = join(__dirname, '..', '..');
const EXEMPT = ['src-web/components/', 'src-web/session/', 'src-web/shell/'];
const EXEMPT_FILES = ['src-web/App.tsx', 'src-web/main.tsx'];
const STORES = [
  'File', 'Graph', 'Canvas', 'History', 'Navigation', 'Placement', 'NodeSize', 'Tool', 'Clipboard',
  'PinAction', 'ZoneDialog', 'Validation', 'DiskSync', 'Diff', 'Base', 'Registry',
];
const REACH = new RegExp(`\\buse(${STORES.join('|')})Store\\.(getState|setState|subscribe)\\(|\\bdefaultSession\\(`);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe('session reach', () => {
  it('non-React modules never reach a session store or the default session', () => {
    const seen = files(join(ROOT, 'src-web'))
      .map((f) => relative(ROOT, f).split('\\').join('/'))
      .filter((f) => /\.tsx?$/.test(f));
    const checked = seen.filter((f) => !EXEMPT.some((p) => f.startsWith(p)) && !EXEMPT_FILES.includes(f));
    const reaches = (f: string) => REACH.test(readFileSync(join(ROOT, f), 'utf8'));
    // The walk sees real files, and the pattern matches where the default session is defined and used.
    expect(checked).toContain('src-web/store/fileStore.ts');
    expect(seen).toContain('src-web/components/layout/ProjectGate.tsx');
    expect(reaches('src-web/components/layout/ProjectGate.tsx')).toBe(true);
    expect(checked.filter(reaches)).toEqual([]);
  });
});
