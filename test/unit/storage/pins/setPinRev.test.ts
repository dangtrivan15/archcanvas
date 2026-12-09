import { describe, it, expect } from 'vitest';
import { setPinRev } from '@/storage/pins/setPinRev';

const OLD = '0000000000000000000000000000000000000000';
const NEW = '3f2a9c1e4b5d6f708192a3b4c5d6e7f809182736';

describe('setPinRev', () => {
  it('replaces rev in a block map, keeping comments and order', () => {
    const text = `# header\nprojects:\n  core:\n    git: https://github.com/acme/d\n    rev: ${OLD}  # pinned\n    path: svc\n`;
    expect(setPinRev(text, 'core', NEW)).toBe(
      `# header\nprojects:\n  core:\n    git: https://github.com/acme/d\n    rev: ${NEW}  # pinned\n    path: svc\n`,
    );
  });

  it('inserts rev after the last key of a block entry, same indent', () => {
    const text = 'projects:\n  core:\n    git: https://github.com/acme/d\n    path: svc\n';
    expect(setPinRev(text, 'core', NEW)).toBe(
      `projects:\n  core:\n    git: https://github.com/acme/d\n    path: svc\n    rev: ${NEW}\n`,
    );
  });

  it('inserts rev after the last key when the file has no trailing newline', () => {
    const text = 'projects:\n  core:\n    git: https://github.com/acme/d';
    expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core:\n    git: https://github.com/acme/d\n    rev: ${NEW}`);
  });

  it('inserts rev after the last line when it has a trailing comment', () => {
    const text = 'projects:\n  core:\n    git: https://github.com/acme/d\n    path: svc # note\n  other: 1\n';
    expect(setPinRev(text, 'core', NEW)).toBe(
      `projects:\n  core:\n    git: https://github.com/acme/d\n    path: svc # note\n    rev: ${NEW}\n  other: 1\n`,
    );
  });

  it('throws on malformed YAML', () => {
    expect(() => setPinRev('projects:\n  core: [\n    git: x\n', 'core', NEW)).toThrow('cannot parse the file');
  });

  it('replaces rev in a flow map', () => {
    const text = `projects:\n  core: { git: https://github.com/acme/d, rev: ${OLD} }\n`;
    expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core: { git: https://github.com/acme/d, rev: ${NEW} }\n`);
  });

  it('inserts rev into a flow map before the closing brace', () => {
    const text = 'projects:\n  core: { git: https://github.com/acme/d }\n';
    expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core: { git: https://github.com/acme/d, rev: ${NEW} }\n`);
  });

  it('leaves other entries and the rest of the file untouched', () => {
    const text = `name: app\nprojects:\n  core:\n    git: https://github.com/acme/d\n    rev: ${OLD}\n  other:\n    git: https://github.com/acme/e\n    rev: ${OLD}\nnodes: []\n`;
    expect(setPinRev(text, 'core', NEW)).toBe(
      `name: app\nprojects:\n  core:\n    git: https://github.com/acme/d\n    rev: ${NEW}\n  other:\n    git: https://github.com/acme/e\n    rev: ${OLD}\nnodes: []\n`,
    );
  });

  it('throws when projects: is missing', () => {
    expect(() => setPinRev('name: app\n', 'core', NEW)).toThrow('projects:');
  });

  it('throws when the entry is missing', () => {
    expect(() => setPinRev('projects:\n  other:\n    git: x\n', 'core', NEW)).toThrow('core');
  });

  it('throws when the entry is not a mapping', () => {
    expect(() => setPinRev('projects:\n  core: x\n', 'core', NEW)).toThrow('mapping');
  });
});
