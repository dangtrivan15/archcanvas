import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadDeployments, DEPLOYMENTS_DIR } from '@/storage/deploymentLoader';

const GOOD = 'kind: Deployment\napiVersion: v1\nzones:\n  - id: a\n';

function fsWith(files: Record<string, string>) {
  const fs = new InMemoryFileSystem();
  const seeded: Record<string, string> = {};
  for (const [k, v] of Object.entries(files)) seeded[`${DEPLOYMENTS_DIR}/${k}`] = v;
  fs.seed(seeded);
  return fs;
}

describe('loadDeployments', () => {
  it('no deployments dir → [] and no issues', async () => {
    const r = await loadDeployments(new InMemoryFileSystem());
    expect(r).toEqual({ deployments: [], issues: [] });
  });

  it('good file → name from basename', async () => {
    const r = await loadDeployments(fsWith({ 'prod.yaml': GOOD, 'dev.yml': GOOD }));
    expect(r.issues).toEqual([]);
    expect(r.deployments.map((d) => d.name).sort()).toEqual(['dev', 'prod']);
    const prod = r.deployments.find((d) => d.name === 'prod')!;
    expect(prod.filePath).toBe(`${DEPLOYMENTS_DIR}/prod.yaml`);
    expect(prod.data.zones[0].id).toBe('a');
  });

  it('strips a BOM', async () => {
    const r = await loadDeployments(fsWith({ 'prod.yaml': '﻿' + GOOD }));
    expect(r.issues).toEqual([]);
    expect(r.deployments).toHaveLength(1);
  });

  it.each([
    ['conflict markers', '<<<<<<< HEAD\nkind: Deployment\n=======\nx\n>>>>>>> other\n', 'file-unparseable'],
    ['bad YAML', 'kind: [unclosed\n', 'file-unparseable'],
    ['empty file', '', 'file-invalid'],
    ['only ---', '---\n', 'file-invalid'],
    ['missing apiVersion', 'kind: Deployment\n', 'file-invalid'],
    ['wrong kind', 'kind: Canvas\napiVersion: v1\n', 'file-invalid'],
    ['apiVersion v2', 'kind: Deployment\napiVersion: v2\n', 'version-unsupported'],
  ])('%s → %s', async (_n, text, code) => {
    const r = await loadDeployments(fsWith({ 'bad.yaml': text }));
    expect(r.deployments).toEqual([]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({
      code,
      severity: 'error',
      deployment: 'bad',
      file: `${DEPLOYMENTS_DIR}/bad.yaml`,
    });
  });

  it('README.md in the dir is ignored', async () => {
    const r = await loadDeployments(fsWith({ 'README.md': '# hi', 'prod.yaml': GOOD }));
    expect(r.issues).toEqual([]);
    expect(r.deployments).toHaveLength(1);
  });

  it("one broken file doesn't drop the others", async () => {
    const r = await loadDeployments(fsWith({ 'a.yaml': GOOD, 'b.yaml': ':\n  - [', 'c.yaml': GOOD }));
    expect(r.deployments.map((d) => d.name).sort()).toEqual(['a', 'c']);
    expect(r.issues.map((i) => i.deployment)).toEqual(['b']);
  });

  it('an unreadable deployments directory reports one issue instead of "no deployments"', async () => {
    const fs = fsWith({ 'prod.yaml': GOOD });
    fs.listFiles = async () => {
      throw new Error('EACCES: permission denied');
    };
    const r = await loadDeployments(fs);
    expect(r.deployments).toEqual([]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ code: 'file-unparseable', severity: 'error', file: DEPLOYMENTS_DIR });
    expect(r.issues[0].message).toContain('EACCES');
  });

  it('a second file with the same name is deployment-duplicate and skipped', async () => {
    const r = await loadDeployments(fsWith({ 'd.yml': 'kind: Deployment\napiVersion: v1\nzones: []\n', 'd.yaml': GOOD }));
    expect(r.deployments.map((d) => d.filePath)).toEqual([`${DEPLOYMENTS_DIR}/d.yaml`]);
    expect(r.issues).toEqual([
      {
        code: 'deployment-duplicate',
        severity: 'error',
        file: `${DEPLOYMENTS_DIR}/d.yml`,
        deployment: 'd',
        message: `Deployment 'd' is already defined by ${DEPLOYMENTS_DIR}/d.yaml; this file is skipped`,
      },
    ]);
  });
});
