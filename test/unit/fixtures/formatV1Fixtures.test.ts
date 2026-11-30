import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const FIXTURE_ROOT = resolve(__dirname, '../../fixtures/format-v1');

function listYamlFiles(): string[] {
  return readdirSync(FIXTURE_ROOT, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith('.yaml'))
    // Deliberately malformed; the CLI validate tests assert how they fail.
    .filter((name) => !/(^|[\\/])broken[\\/]\.archcanvas[\\/](bad-yaml|conflict)\.yaml$/.test(name))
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
