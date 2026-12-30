// The phase's consumer: a host's gate reads `issues`, so the controller must report what `archcanvas validate --json` prints.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { run } from '../../../src-cli/run';
import { createContractController } from '@/embed/controller';
import { CONTRACT_VERSION, type ArchCanvasEvent, type ProjectFile } from '@/embed/contract';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadResolvedProject } from '@/storage/extendsResolver';
import { createPinOpener } from '@/storage/pins/opener';
import { edgeKeyOf } from '@/types/edgeKey';
import { cliIo, copyFixtureGroup, fixtureGitHub } from '../../helpers/fixturePins';
import { createTestSession } from '../../helpers/session';

let copies: string[] = [];
afterEach(() => {
  for (const dir of copies) rmSync(dir, { recursive: true, force: true });
  copies = [];
});

/** Every file under `dir`, as a host hands them: its path relative to `dir`, and its text. */
function filesOf(dir: string): ProjectFile[] {
  const walk = (d: string): ProjectFile[] =>
    readdirSync(d).flatMap((name) => {
      const p = join(d, name);
      return statSync(p).isDirectory() ? walk(p) : [{ path: relative(dir, p).split('\\').join('/'), content: readFileSync(p, 'utf8') }];
    });
  return walk(dir);
}

describe('the controller and the CLI', () => {
  it('agree on the findings of one fixture: the issues event is what validate --json prints', async () => {
    // extends-chain/cloud extends a pinned base: the CLI downloads its copy, and the controller reads it from the files.
    const dir = copyFixtureGroup('extends-chain');
    copies.push(dir);
    const root = join(dir, 'cloud');
    const io = cliIo(dir, fixtureGitHub());
    expect(await run(['validate', '--json', '--root', root], io)).toBe(0);
    const { result } = JSON.parse(io.out.join(''));
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.findings.some((f: { address?: string }) => f.address !== undefined)).toBe(true);

    const session = createTestSession();
    const events: ArchCanvasEvent[] = [];
    const controller = createContractController(session, { onEvent: (e) => events.push(e) });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const files = filesOf(root);
    try {
      await controller.open({ contractVersion: CONTRACT_VERSION, files, mode: 'view' });
      expect(events.filter((e) => e.type === 'error')).toEqual([]);
      expect(session.base.getState().status).toBe('ready');
      await vi.waitFor(() => expect(events.some((e) => e.type === 'issues')).toBe(true), { timeout: 5000 });

      const issues = events.find((e): e is Extract<ArchCanvasEvent, { type: 'issues' }> => e.type === 'issues')!;
      expect(issues.findings).toEqual(result.findings);
      const { error, critical, warning, info } = issues.summary;
      expect({ error, critical, warning, info }).toEqual(result.summary);
      expect(issues.summary.total).toBe(result.findings.length);

      // The base's cross-scope edge, api → @svc/worker: no finding keys it here, so each end is checked against the
      // address core's index gives it, over the same files opened as the CLI opens them.
      const fs = new InMemoryFileSystem('copy');
      fs.replaceAll(Object.fromEntries(files.map((f) => [f.path, f.content])));
      const open = createPinOpener(fs, { fetch: () => Promise.reject(new Error('offline')), tokenFor: async () => undefined, mayDownload: false });
      const index = buildProjectIndex((await loadResolvedProject(fs, open)).project);
      const cross = index.edges.find((e) => e.canvas === 'main' && e.edge.to.node === '@svc/worker')!;
      expect([cross.from, cross.to]).toEqual(['main:api', 'svc:worker']);
      session.canvas.getState().selectEdge(cross.edge);
      const selection = events.filter((e): e is Extract<ArchCanvasEvent, { type: 'selection' }> => e.type === 'selection').at(-1)!;
      expect(selection.edges).toEqual([edgeKeyOf({ ...cross.edge.from, node: cross.from! }, { ...cross.edge.to, node: cross.to! })]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      controller.dispose();
      fetchSpy.mockRestore();
    }
  });
});
