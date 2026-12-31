import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../src-cli/run';
import { writeProjectFile } from '../helpers/marked';
import { parse } from 'yaml';

let root: string;
const request = vi.fn<typeof fetch>();
beforeEach(() => {
  request.mockReset();
  root = mkdtempSync(join(tmpdir(), 'archcanvas-registry-'));
  mkdirSync(join(root, 'archcanvas'));
  writeProjectFile(join(root, 'archcanvas/main.yaml'), 'project: { name: Shop }\nnodes: []\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function cli(...argv: string[]) {
  let out = '';
  let err = '';
  const code = await run(argv, { cwd: root, fetch: request, stdout: s => { out += s; }, stderr: s => { err += s; } });
  return { out, err, code };
}

const official = { namespace: 'postgres', name: 'server', latestVer: '1.0.0', isOfficial: true, description: 'PostgreSQL' };
const other = { ...official, namespace: 'other', isOfficial: false, description: null };
function detail(nodedef: { namespace: string; name: string; latestVer: string; isOfficial?: boolean; description: string | null }, jobs: string[] = ['data/database', 'ai/vector-store']) {
  return Response.json({
    nodedef,
    version: {
      nodedefId: 'id', version: '1.0.0', publishedAt: '2026-01-01T00:00:00Z',
      blob: {
        kind: 'NodeDef', apiVersion: 'v1',
        metadata: { namespace: nodedef.namespace, name: nodedef.name, version: '1.0.0', displayName: 'Server', description: 'DB', icon: 'Database', shape: 'cylinder' },
        spec: { implements: jobs },
      },
    },
  });
}

describe('registry CLI', () => {
  it('finds official types on later pages and forwards the job filter', async () => {
    request.mockResolvedValueOnce(Response.json({ items: [other], total: 2 }))
      .mockResolvedValueOnce(Response.json({ items: [official], total: 2 }));
    const r = await cli('search', 'postgres', '--implements', 'data/database', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).result.types).toEqual([{ key: 'postgres/server', version: '1.0.0', description: 'PostgreSQL', isOfficial: true }]);
    expect(new URL(String(request.mock.calls[1][0])).searchParams.get('page')).toBe('2');
    expect(new URL(String(request.mock.calls[0][0])).searchParams.get('implements')).toBe('data/database');
  });

  it('shows an unverified type only on explicit opt-in', async () => {
    request.mockResolvedValueOnce(Response.json({ items: [other], total: 1 }));
    const r = await cli('search', '--include-community');
    expect(r.out).toContain('other/server');
    expect(r.out).toContain('community');
  });

  it.each([false, undefined])('refuses unverified direct installs (%s) without touching disk', async isOfficial => {
    request.mockResolvedValueOnce(detail({ ...official, isOfficial }));
    const r = await cli('install', 'postgres/server');
    expect(r.code).toBe(2);
    expect(r.err).toContain('--include-community');
    expect(readdirSync(join(root, 'archcanvas'))).toEqual(['main.yaml']);
  });

  it('installs a stack once and catalog resolves it offline', async () => {
    request.mockResolvedValueOnce(detail(official));
    const r = await cli('install', 'postgres/server', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).result).toMatchObject({ key: 'postgres/server', isOfficial: true, missingJobs: [] });
    const catalog = await cli('catalog', '--json');
    expect(JSON.parse(catalog.out).result.types).toContainEqual(expect.objectContaining({ key: 'postgres/server', source: 'official' }));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('installs only the requested community type and suggests missing job commands', async () => {
    request.mockResolvedValueOnce(detail(other, ['other/cache', 'data/database']));
    const r = await cli('install', 'other/server', '--include-community');
    expect(r.code).toBe(0);
    expect(r.out).toContain('archcanvas install other/cache --include-community');
    expect(readdirSync(join(root, 'archcanvas/nodedefs'))).toEqual(['other-server.yaml']);
    expect(parse(readFileSync(join(root, 'archcanvas/registry.lock.yaml'), 'utf8')).entries['other/server'].source).toBe('remote');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('rejects an unrelated response and invalid identifiers', async () => {
    request.mockResolvedValueOnce(detail(official));
    expect((await cli('install', 'other/server')).code).toBe(2);
    expect((await cli('install', '../server')).code).toBe(2);
    expect(request).toHaveBeenCalledTimes(1);
    expect(readdirSync(join(root, 'archcanvas'))).toEqual(['main.yaml']);
  });
});
