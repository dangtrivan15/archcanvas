import { describe, it, expect } from 'vitest';
import { run, COMMANDS, type CliIo } from '../../src-cli/run';
import { GUIDE_MARKDOWN } from '../../src-cli/guide';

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

  it('covers the in-app AI leftovers and stays generic', () => {
    expect(GUIDE_MARKDOWN).not.toMatch(/auto-saved|add_node|read_project_file/);
    expect(GUIDE_MARKDOWN).toContain('acceptsFrom');
    expect(GUIDE_MARKDOWN).toContain('@<ref-node-id>/<node-id>');
  });
});
