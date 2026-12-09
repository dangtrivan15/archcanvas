import { describe, it, expect } from 'vitest';
import { parse } from 'yaml';
import { setPinRev } from '@/storage/pins/setPinRev';

const OLD = '0000000000000000000000000000000000000000';
const NEW = '3f2a9c1e4b5d6f708192a3b4c5d6e7f809182736';
const GIT = '    git: https://github.com/acme/d\n';

describe('setPinRev', () => {
  it('replaces rev in a block map, keeping comments and order', () => {
    const text = `# header\nprojects:\n  core:\n    git: https://github.com/acme/d\n    rev: ${OLD}  # pinned\n    path: svc\n`;
    expect(setPinRev(text, 'core', NEW)).toBe(
      `# header\nprojects:\n  core:\n    git: https://github.com/acme/d\n    rev: ${NEW}  # pinned\n    path: svc\n`,
    );
  });

  it('inserts rev on the line after git:, same indent', () => {
    const text = 'projects:\n  core:\n    git: https://github.com/acme/d\n    path: svc\n';
    expect(setPinRev(text, 'core', NEW)).toBe(
      `projects:\n  core:\n    git: https://github.com/acme/d\n    rev: ${NEW}\n    path: svc\n`,
    );
  });

  it('inserts rev after git: when the file has no trailing newline', () => {
    const text = 'projects:\n  core:\n    git: https://github.com/acme/d';
    expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core:\n    git: https://github.com/acme/d\n    rev: ${NEW}`);
  });

  it('keeps a trailing comment on the git: line', () => {
    const text = 'projects:\n  core:\n    git: https://github.com/acme/d # repo\n    path: svc # note\n  other: 1\n';
    expect(setPinRev(text, 'core', NEW)).toBe(
      `projects:\n  core:\n    git: https://github.com/acme/d # repo\n    rev: ${NEW}\n    path: svc # note\n  other: 1\n`,
    );
  });

  it('keeps CRLF line endings', () => {
    const text = 'projects:\r\n  core:\r\n    git: https://github.com/acme/d\r\n    path: svc\r\n';
    expect(setPinRev(text, 'core', NEW)).toBe(
      `projects:\r\n  core:\r\n    git: https://github.com/acme/d\r\n    rev: ${NEW}\r\n    path: svc\r\n`,
    );
  });

  describe('a rev: with no value', () => {
    it('fills an empty rev:', () => {
      const text = `projects:\n  core:\n${GIT}    rev:\n    path: svc\n`;
      expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core:\n${GIT}    rev: ${NEW}\n    path: svc\n`);
    });

    it('fills an empty rev: that ends the file', () => {
      const text = `projects:\n  core:\n${GIT}    rev:`;
      expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core:\n${GIT}    rev: ${NEW}`);
    });

    it('fills an empty rev: followed by a comment, keeping the comment apart', () => {
      const text = `projects:\n  core:\n${GIT}    rev:   # fill in\n    path: svc\n`;
      expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core:\n${GIT}    rev: ${NEW} # fill in\n    path: svc\n`);
    });

    it('fills rev: ~', () => {
      const text = `projects:\n  core:\n${GIT}    rev: ~\n`;
      expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core:\n${GIT}    rev: ${NEW}\n`);
    });

    it('fills rev: null followed by a comment', () => {
      const text = `projects:\n  core:\n${GIT}    rev: null  # later\n`;
      expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core:\n${GIT}    rev: ${NEW}  # later\n`);
    });

    it('fills an empty rev: in a flow map', () => {
      const text = 'projects:\n  core: { git: https://github.com/acme/d, rev: }\n';
      expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core: { git: https://github.com/acme/d, rev: ${NEW} }\n`);
    });
  });

  describe('an entry whose last value spans several lines', () => {
    const next = `  other:\n    git: https://github.com/acme/e\n    rev: ${OLD}\nnodes: []\n`;

    it('a folded block scalar', () => {
      const text = `projects:\n  core:\n${GIT}    description: >\n      A long\n      text\n${next}`;
      expect(setPinRev(text, 'core', NEW)).toBe(
        `projects:\n  core:\n${GIT}    rev: ${NEW}\n    description: >\n      A long\n      text\n${next}`,
      );
    });

    it('a nested map', () => {
      const text = `projects:\n  core:\n${GIT}    meta:\n      owner: team\n${next}`;
      expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core:\n${GIT}    rev: ${NEW}\n    meta:\n      owner: team\n${next}`);
    });

    it('a list', () => {
      const text = `projects:\n  core:\n${GIT}    tags:\n      - a\n      - b\n${next}`;
      expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core:\n${GIT}    rev: ${NEW}\n    tags:\n      - a\n      - b\n${next}`);
    });

    it('the last entry of projects:, before the next top-level key', () => {
      const text = `projects:\n  core:\n${GIT}    meta:\n      owner: team\nnodes: []\n`;
      const out = setPinRev(text, 'core', NEW);
      expect(parse(out)).toEqual({
        projects: { core: { git: 'https://github.com/acme/d', rev: NEW, meta: { owner: 'team' } } },
        nodes: [],
      });
    });
  });

  it('puts rev first when git: is a block scalar', () => {
    const text = 'projects:\n  core:\n    git: >-\n      https://github.com/acme/d\n    path: svc\n';
    expect(setPinRev(text, 'core', NEW)).toBe(
      `projects:\n  core:\n    rev: ${NEW}\n    git: >-\n      https://github.com/acme/d\n    path: svc\n`,
    );
  });

  it('puts rev first when the entry has no git:', () => {
    const text = 'projects:\n  core:\n    path: svc\n    meta:\n      owner: team\n';
    expect(setPinRev(text, 'core', NEW)).toBe(`projects:\n  core:\n    rev: ${NEW}\n    path: svc\n    meta:\n      owner: team\n`);
  });

  it('throws, rather than change anything else, when the entry is shared through an alias', () => {
    const text = 'projects:\n  core: &shared\n    git: https://github.com/acme/d\n  copy: *shared\n';
    expect(() => setPinRev(text, 'core', NEW)).toThrow('without changing anything else');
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
