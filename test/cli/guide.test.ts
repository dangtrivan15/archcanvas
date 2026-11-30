import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run, COMMANDS, type CliIo } from '../../src-cli/run';
import { GUIDE_MARKDOWN } from '../../src-cli/guide';

const GUIDE_SOURCE = readFileSync(resolve(__dirname, '../../src-cli/guide.ts'), 'utf-8');

async function cli(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd: process.cwd() };
  const code = await run(argv, io);
  return { code, out: out.join(''), err: err.join('') };
}

describe('guide', () => {
  it('prints Markdown mentioning every command and apiVersion', async () => {
    const r = await cli(['guide']);
    expect(r.code).toBe(0);
    expect(r.out).toBe(GUIDE_MARKDOWN + '\n');
    expect(r.out).toContain('apiVersion');
    for (const c of COMMANDS) expect(r.out).toContain(`archcanvas ${c.name}`);
  });

  it('does not need a project', async () => {
    const r = await cli(['guide', '--root', '/nonexistent-dir-xyz']);
    expect(r.code).toBe(0);
  });

  it('--json: result.format is markdown', async () => {
    const r = await cli(['guide', '--json']);
    const doc = JSON.parse(r.out);
    expect(doc.result.format).toBe('markdown');
    expect(doc.result.content).toBe(GUIDE_MARKDOWN);
  });

  it('documents every CLI error code', () => {
    const codes = ['usage', 'internal', 'project-not-found', 'project-unloadable', 'deployment-unknown', 'deployment-unloadable', 'address-invalid', 'address-unknown'];
    for (const code of codes) expect(GUIDE_MARKDOWN).toContain(`\`${code}\``);
  });

  it('does not describe later releases as current', () => {
    expect(GUIDE_MARKDOWN).not.toMatch(/placed automatically/);
    expect(GUIDE_MARKDOWN).not.toMatch(/A running app watches/);
    expect(GUIDE_MARKDOWN).toMatch(/planned/);
  });

  it('covers the in-app AI leftovers and stays generic', () => {
    expect(GUIDE_MARKDOWN).not.toMatch(/auto-saved|add_node|read_project_file/);
    expect(GUIDE_MARKDOWN).toContain('acceptsFrom');
    expect(GUIDE_MARKDOWN).toContain('@<ref-node-id>/<node-id>');
  });

  it('every finding id the guide names is emitted by the source', () => {
    const sources: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name)) sources.push(readFileSync(p, 'utf-8'));
      }
    };
    // src-cli emits the CLI error codes; the guide itself is not evidence.
    for (const d of ['src-web/core', 'src-web/storage', 'src-cli']) walk(resolve(__dirname, '../..', d));
    const all = sources.filter((text) => text !== GUIDE_SOURCE).join('\n');

    // Backticked kebab-case tokens, minus node types (a/b), flags, and non-finding vocabulary.
    const NOT_FINDINGS = new Set(['trust-enforcer', 'main-yaml']);
    const ids = new Set<string>();
    for (const m of GUIDE_MARKDOWN.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)) ids.add(m[1]);
    const FINDING_SUFFIX = /-(missing|unresolved|conflict|duplicate|unknown|unplaced|unassigned|stale|undeclared|violated|unenforced|nested|unsafe-id|invalid|unparseable|unloadable|not-found|failed|cycle|unreachable|orphan|mismatch|unsupported|wrong-layer|unsupported-version|unreferenced|outside-root|unused)$/;
    const named = [...ids].filter((id) => !NOT_FINDINGS.has(id) && FINDING_SUFFIX.test(id));
    expect(named.length).toBeGreaterThan(15);
    expect(named).toEqual(expect.arrayContaining(['deployment-duplicate', 'link-override-unused', 'project-not-found']));
    // Emitted by the deployment query commands, removed until Task 12 adds the replacements; Task 14 rewrites the guide.
    // placement-unresolved and crossing-note-stale were emitted only by the deployment-file path (removed in Task 15).
    const PENDING_GUIDE_REWRITE = new Set(['deployment-unknown', 'deployment-unloadable', 'address-invalid', 'address-unknown', 'placement-unresolved', 'crossing-note-stale']);
    const missing = named
      .filter((id) => !PENDING_GUIDE_REWRITE.has(id))
      .filter((id) => !new RegExp(`['"\`]${id}['"\`]`).test(all));
    expect(missing).toEqual([]);
  });
});
