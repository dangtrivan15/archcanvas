import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const FIXTURE_ROOT = resolve(__dirname, '../../fixtures/format-v1');

function listYamlFiles(): string[] {
  return readdirSync(FIXTURE_ROOT, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith('.yaml'))
    // Deliberately malformed (base-broken: an unparseable base main.yaml); the CLI tests assert how they fail.
    .filter((name) => !/(^|[\\/])broken[\\/]archcanvas[\\/](bad-yaml|conflict)\.yaml$/.test(name))
    .filter((name) => !/(^|[\\/])extends-chain[\\/]base-broken[\\/]/.test(name))
    .map((name) => join(FIXTURE_ROOT, name));
}

describe('format v1 fixtures', () => {
  it('every format-v1 fixture YAML parses', () => {
    const files = listYamlFiles();
    expect(files.length).toBeGreaterThanOrEqual(6);

    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      let doc: unknown;
      expect(() => {
        doc = parse(text);
      }, file).not.toThrow();
      expect(typeof doc, file).toBe('object');
      expect(doc, file).not.toBeNull();
    }
  });
});

describe('format v1 extends fixtures', () => {
  it('ships the four extends projects', () => {
    const root = join(FIXTURE_ROOT, 'extends');
    for (const name of ['base', 'local', 'cluster', 'remote-worker']) {
      const text = readFileSync(join(root, name, 'archcanvas/main.yaml'), 'utf8');
      const doc = parse(text) as Record<string, unknown>;
      expect(doc.apiVersion, name).toBe('archcanvas/v1');
      if (name === 'base') expect(doc.extends).toBeUndefined();
      else expect(doc.extends, name).toBe('app');
    }
    for (const adr of ['0003-tenant-isolation.md', '0004-artifact-access.md']) {
      expect(readFileSync(join(root, 'cluster/docs/adr', adr), 'utf8')).toMatch(/^# ADR/);
    }
  });
});
