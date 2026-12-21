// Run with bun: compiled-binary smoke test for the CLI.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const bin = resolve(import.meta.dir, '..', 'dist-cli', 'archcanvas');
const project = mkdtempSync(join(tmpdir(), 'archcanvas-smoke-'));
const linked = mkdtempSync(join(tmpdir(), 'archcanvas-smoke-links-'));
const pinned = mkdtempSync(join(tmpdir(), 'archcanvas-smoke-pinned-'));

function exec(args: string[]) {
  const r = spawnSync(bin, args, { encoding: 'utf-8' });
  return { code: r.status, doc: JSON.parse(r.stdout) };
}

try {
  mkdirSync(join(project, 'archcanvas'));
  writeFileSync(
    join(project, 'archcanvas', 'main.yaml'),
    'apiVersion: archcanvas/v1\nproject:\n  name: Smoke\nnodes:\n  - id: svc\n    type: compute/service\n',
  );

  const version = exec(['version', '--json']);
  assert.equal(version.code, 0);
  assert.equal(version.doc.apiVersion, 'v1');
  assert.equal(version.doc.result.json, 'v1');

  const validate = exec(['validate', '--json', '--root', project]);
  assert.equal(validate.code, 0);
  assert.ok(Array.isArray(validate.doc.result.findings));
  assert.deepEqual(Object.keys(validate.doc.result.summary).sort(), ['critical', 'error', 'info', 'warning']);

  // An extending project whose base is a pin to this public repository: the binary downloads the
  // commit from GitHub (this script needs network access and runs only at release time).
  const cluster = join(pinned, 'cluster');
  cpSync(resolve(import.meta.dir, '..', 'test/fixtures/format-v1/extends/cluster'), cluster, { recursive: true });
  const clusterMain = join(cluster, 'archcanvas', 'main.yaml');
  const pinLine = /^projects:.*$/m;
  const pin =
    'projects: { app: { git: https://github.com/dangtrivan15/archcanvas, rev: 9b7440988306215e10611c8384d8ce1b7e6086a9, path: test/fixtures/format-v1/extends/base } }';
  const original = readFileSync(clusterMain, 'utf8');
  assert.match(original, pinLine);
  writeFileSync(clusterMain, original.replace(pinLine, pin));

  const worked = exec(['validate', '--json', '--root', cluster]);
  assert.equal(worked.code, 0);
  assert.equal(worked.doc.result.summary.error, 0);

  const crossings = exec(['crossings', '--json', '--root', cluster]);
  assert.equal(crossings.code, 0);
  assert.equal(crossings.doc.result.crossings.length, 2);

  // Symbolic links, checked in the shipped runtime: none is followed, wherever it leads, each is
  // named by validate, and nothing from a linked file is printed.
  mkdirSync(join(linked, 'project', 'archcanvas'), { recursive: true });
  mkdirSync(join(linked, 'outside'));
  writeFileSync(join(linked, 'outside', 'secret.yaml'), 'smoke_secret: must-not-print\n');
  const canvases = join(linked, 'project', 'archcanvas');
  writeFileSync(
    join(canvases, 'main.yaml'),
    'apiVersion: archcanvas/v1\nproject:\n  name: Links\nnodes:\n  - id: away\n    ref: away.yaml\n  - id: near\n    ref: near.yaml\n',
  );
  symlinkSync('../../outside/secret.yaml', join(canvases, 'away.yaml'));
  writeFileSync(join(canvases, 'real-near.yaml'), 'nodes:\n  - id: db\n    type: data/database\n');
  symlinkSync('real-near.yaml', join(canvases, 'near.yaml'));
  const root = join(linked, 'project');
  const linkFindings = exec(['validate', '--json', '--root', root]).doc.result.findings as {
    id: string;
    message: string;
    file?: string;
  }[];
  assert.deepEqual(
    linkFindings.filter((f) => f.id === 'ref-load-failed').map((f) => f.message).sort(),
    [
      "Failed to load ref 'away.yaml': archcanvas/away.yaml is a symbolic link, which ArchCanvas does not follow",
      "Failed to load ref 'near.yaml': archcanvas/near.yaml is a symbolic link, which ArchCanvas does not follow",
    ],
  );
  assert.deepEqual(
    linkFindings.filter((f) => f.id === 'symlink-ignored').map((f) => f.file),
    ['archcanvas/away.yaml', 'archcanvas/near.yaml'],
  );
  for (const canvas of ['away', 'near']) {
    const r = spawnSync(bin, ['resolve', '--canvas', canvas, '--root', root], { encoding: 'utf-8' });
    assert.ok(!`${r.stdout}${r.stderr}`.includes('must-not-print'));
    assert.ok(!/id: db/.test(r.stdout));
  }

  console.log('cli binary smoke: ok');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  rmSync(project, { recursive: true, force: true });
  rmSync(linked, { recursive: true, force: true });
  rmSync(pinned, { recursive: true, force: true });
}
