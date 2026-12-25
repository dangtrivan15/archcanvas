import { describe, it, expect, afterEach, vi } from 'vitest';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { run } from '../../../../src-cli/run';
import { loadErrorCode, projectIssues } from '@/core/overlay';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ProjectLoadError, type ProjectLoadReason } from '@/storage/fileResolver';
import { createPinOpener } from '@/storage/pins/opener';
import { cliIo, copyFixtureGroup, fixtureGitHub } from '../../../helpers/fixturePins';

let copies: string[] = [];
afterEach(() => {
  for (const dir of copies) rmSync(dir, { recursive: true, force: true });
  copies = [];
});

function fixtureCopy(group: string): string {
  const dir = copyFixtureGroup(group);
  copies.push(dir);
  return dir;
}

/** Every file under `dir`, read into an in-memory file system under its relative path. */
async function readFolder(dir: string): Promise<InMemoryFileSystem> {
  const fs = new InMemoryFileSystem('copy');
  const walk = (d: string): Promise<void>[] =>
    readdirSync(d).flatMap((name) => {
      const p = join(d, name);
      return statSync(p).isDirectory() ? walk(p) : [fs.writeFile(relative(dir, p), readFileSync(p, 'utf8'))];
    });
  await Promise.all(walk(dir));
  return fs;
}

async function offlineIssues(dir: string) {
  const fs = await readFolder(dir);
  const fetchSpy = vi.fn<typeof fetch>(async () => {
    throw new Error('offline');
  });
  const open = createPinOpener(fs, { fetch: fetchSpy, tokenFor: async () => undefined, mayDownload: false });
  return { issues: await projectIssues(fs, open), fetchSpy };
}

describe('projectIssues', () => {
  it('(a) gives the findings and summary archcanvas validate --json prints', async () => {
    // extends-chain/cloud extends a pinned base: the CLI downloads its copy, and core reads it from the files.
    const dir = fixtureCopy('extends-chain');
    const root = join(dir, 'cloud');
    const io = cliIo(dir, fixtureGitHub());
    expect(await run(['validate', '--json', '--root', root], io)).toBe(0);
    const { result } = JSON.parse(io.out.join(''));
    expect(result.summary.warning).toBeGreaterThan(0);
    expect(result.findings.some((f: { suggestion?: string }) => f.suggestion !== undefined)).toBe(true);
    expect(result.findings.some((f: { address?: string }) => f.address !== undefined)).toBe(true);

    const { issues, fetchSpy } = await offlineIssues(root);
    expect(issues.findings).toEqual(result.findings);
    const { error, critical, warning, info } = issues.summary;
    expect({ error, critical, warning, info }).toEqual(result.summary);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('(b) a main.yaml that does not parse gives one project-unloadable error', async () => {
    const fs = new InMemoryFileSystem('copy');
    await fs.writeFile('archcanvas/main.yaml', 'apiVersion: archcanvas/v1\nnodes: [unclosed');
    const open = createPinOpener(fs, { fetch: vi.fn<typeof fetch>(), tokenFor: async () => undefined, mayDownload: false });
    const { findings, summary } = await projectIssues(fs, open);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ id: 'project-unloadable', severity: 'error' });
    expect(summary).toEqual({ error: 1, critical: 0, warning: 0, info: 0, total: 1 });
  });

  it('(c) an extending project without its vendored base gives base-unreachable, as the CLI does for a base it cannot reach', async () => {
    const dir = fixtureCopy('extends-chain');
    const root = join(dir, 'cloud');
    // The CLI, with nothing to download from, reports the code core must also give.
    const io = cliIo(dir, fixtureGitHub());
    io.fetch = async () => {
      throw new Error('offline');
    };
    expect(await run(['validate', '--json', '--root', root], io)).toBe(2);
    const cliCode = JSON.parse(io.out.join('')).error.code;
    expect(cliCode).toBe('base-unreachable');

    const { issues, fetchSpy } = await offlineIssues(root);
    expect(issues.findings).toHaveLength(1);
    expect(issues.findings[0]).toMatchObject({ id: cliCode, severity: 'error' });
    expect(issues.summary).toEqual({ error: 1, critical: 0, warning: 0, info: 0, total: 1 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('(d) loadErrorCode keeps a base\'s own reason, and gives project-unloadable for the rest', () => {
    const reasons: ProjectLoadReason[] = ['missing', 'unparseable', 'invalid', 'version-unsupported', 'base-unreachable', 'base-unloadable', 'extends-cycle'];
    expect(Object.fromEntries(reasons.map((r) => [r, loadErrorCode(new ProjectLoadError(r, 'x'))]))).toEqual({
      missing: 'project-unloadable',
      unparseable: 'project-unloadable',
      invalid: 'project-unloadable',
      'version-unsupported': 'project-unloadable',
      'base-unreachable': 'base-unreachable',
      'base-unloadable': 'base-unloadable',
      'extends-cycle': 'extends-cycle',
    });
  });
});
