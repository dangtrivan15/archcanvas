// Run with bun: compiled-binary smoke test for the CLI.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const bin = resolve(import.meta.dir, '..', 'dist-cli', 'archcanvas');
const project = mkdtempSync(join(tmpdir(), 'archcanvas-smoke-'));

function exec(args: string[]) {
  const r = spawnSync(bin, args, { encoding: 'utf-8' });
  return { code: r.status, doc: JSON.parse(r.stdout) };
}

try {
  mkdirSync(join(project, '.archcanvas'));
  writeFileSync(
    join(project, '.archcanvas', 'main.yaml'),
    'project:\n  name: Smoke\nnodes:\n  - id: svc\n    type: compute/service\n',
  );

  const version = exec(['version', '--json']);
  assert.equal(version.code, 0);
  assert.equal(version.doc.apiVersion, 'v1');
  assert.equal(version.doc.result.json, 'v1');

  const validate = exec(['validate', '--json', '--root', project]);
  assert.equal(validate.code, 0);
  assert.ok(Array.isArray(validate.doc.result.findings));
  assert.deepEqual(Object.keys(validate.doc.result.summary).sort(), ['critical', 'error', 'info', 'warning']);

  const worked = exec(['validate', '--json', '--root', resolve(import.meta.dir, '..', 'test/fixtures/format-v1/worked-example')]);
  assert.equal(worked.code, 0);
  assert.equal(worked.doc.result.summary.error, 0);

  const crossings = exec(['crossings', '--deployment', 'cluster', '--json', '--root', resolve(import.meta.dir, '..', 'test/fixtures/format-v1/worked-example')]);
  assert.equal(crossings.code, 0);
  assert.equal(crossings.doc.result.crossings.length, 2);

  console.log('cli binary smoke: ok');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  rmSync(project, { recursive: true, force: true });
}
