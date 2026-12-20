import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  parseCanvas,
  serializeCanvas,
  ParseError,
  SerializeError,
  canvasVersionOf,
  hasConflictMarkers,
} from '@/storage/yamlCodec';
import { PatchCanvas } from '@/types';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadProject, saveCanvas } from '@/storage/fileResolver';

const fixture = (name: string) =>
  readFileSync(resolve(import.meta.dirname, '../../fixtures/yaml', name), 'utf-8');

describe('parseCanvas', () => {
  it('parses a valid root canvas', () => {
    const result = parseCanvas(fixture('simple-root.yaml'));
    expect(result.data.project?.name).toBe('Test Project');
    expect(result.data.nodes).toHaveLength(2);
    expect(result.data.entities).toHaveLength(1);
    expect(result.data.edges).toHaveLength(1);
  });

  it('parses a valid subsystem canvas', () => {
    const result = parseCanvas(fixture('subsystem.yaml'));
    expect(result.data.id).toBe('svc-api');
    expect(result.data.type).toBe('compute/service');
    expect(result.data.nodes).toHaveLength(2);
  });

  it('throws ParseError on invalid YAML syntax', () => {
    expect(() => parseCanvas('{')).toThrow(ParseError);
  });

  it('throws ParseError on schema validation failure', () => {
    const invalidYaml = 'project:\n  name: 123'; // name must be string
    expect(() => parseCanvas(invalidYaml)).toThrow(ParseError);
  });
});

describe('serializeCanvas', () => {
  it('serializes a Canvas to valid YAML', () => {
    const data = {
      project: { name: 'Test' },
      nodes: [{ id: 'svc-api', type: 'compute/service' }],
    };
    const yaml = serializeCanvas(data);
    expect(yaml).toContain('name: Test');
    expect(yaml).toContain('id: svc-api');
  });

  it('throws SerializeError on invalid data', () => {
    const invalid = { project: { name: 123 } } as any;
    expect(() => serializeCanvas(invalid)).toThrow(SerializeError);
  });

  it('round-trips data without loss', () => {
    const original = fixture('simple-root.yaml');
    const parsed = parseCanvas(original);
    const serialized = serializeCanvas(parsed.data);
    const reparsed = parseCanvas(serialized);
    expect(reparsed.data).toEqual(parsed.data);
  });
});

describe('the canonical form', () => {
  const canonical = serializeCanvas(parseCanvas(fixture('simple-root.yaml')).data);

  it('a canonical file saves byte-identical', () => {
    expect(serializeCanvas(parseCanvas(canonical).data)).toBe(canonical);
  });

  it('an edit changes only the line it edits', () => {
    const data = parseCanvas(canonical).data;
    const node = data.nodes![0] as { displayName?: string };
    node.displayName = 'Renamed';
    const before = canonical.split('\n');
    const after = serializeCanvas(data).split('\n');
    expect(after).toHaveLength(before.length);
    expect(after.filter((line, i) => line !== before[i])).toEqual([expect.stringContaining('displayName: Renamed')]);
  });

  it('writes known keys in schema order, then unknown keys in their input order', () => {
    const out = serializeCanvas(parseCanvas('zeta: 1\nedges: []\nalpha: 2\napiVersion: v1\nnodes: []\n').data);
    expect(out.split('\n').filter(Boolean).map((line) => line.split(':')[0])).toEqual([
      'apiVersion',
      'nodes',
      'edges',
      'zeta',
      'alpha',
    ]);
  });

  it('keeps a long string on one line', () => {
    const text = 'A long description: '.repeat(20).trim();
    const out = serializeCanvas({ description: text, nodes: [] });
    expect(out.split('\n').filter((line) => line.includes('long description'))).toHaveLength(1);
    expect(parseCanvas(out).data.description).toBe(text);
  });

  it('saveCanvas writes the canonical form for a file loaded with comments', async () => {
    const fs = new InMemoryFileSystem();
    await fs.writeFile('archcanvas/main.yaml', fixture('with-comments.yaml'));
    const { root } = await loadProject(fs);
    await saveCanvas(fs, root);
    const written = await fs.readFile('archcanvas/main.yaml');
    expect(written).toBe(serializeCanvas(root.data));
    expect(written).not.toContain('#');
  });
});

describe('unknown key round-trip', () => {
  const extra = '  x-extra:\n    keep: true\n';
  const cases: Array<[string, string, (d: any) => any]> = [
    ['top-level', `x-extra:\n  keep: true\nproject:\n  name: P\n`, (d) => d],
    ['inline node', `project:\n  name: P\nnodes:\n  - id: a\n    type: compute/service\n    x-extra:\n      keep: true\n`, (d) => d.nodes[0]],
    ['ref node', `project:\n  name: P\nnodes:\n  - id: a\n    ref: sub\n    x-extra:\n      keep: true\n`, (d) => d.nodes[0]],
    ['edge', `project:\n  name: P\nedges:\n  - from: { node: a }\n    to: { node: b }\n    x-extra:\n      keep: true\n`, (d) => d.edges[0]],
    ['edge endpoint', `project:\n  name: P\nedges:\n  - from:\n      node: a\n      x-extra:\n        keep: true\n    to: { node: b }\n`, (d) => d.edges[0].from],
    ['note', `project:\n  name: P\nnotes:\n  - author: me\n    content: hi\n    x-extra:\n      keep: true\n`, (d) => d.notes[0]],
    ['entity', `project:\n  name: P\nentities:\n  - name: E\n    x-extra:\n      keep: true\n`, (d) => d.entities[0]],
    ['position', `project:\n  name: P\nnodes:\n  - id: a\n    type: compute/service\n    position:\n      x: 1\n      y: 2\n      x-extra:\n        keep: true\n`, (d) => d.nodes[0].position],
    ['project', `project:\n  name: P\n${extra}`, (d) => d.project],
    ['projects entry', `project:\n  name: P\nprojects:\n  other:\n    path: ../o\n    x-extra:\n      keep: true\n`, (d) => d.projects.other],
    ['link', `project:\n  name: P\nnodes:\n  - id: a\n    type: compute/service\n    link:\n      project: o\n      node: b\n      x-extra:\n        keep: true\n`, (d) => d.nodes[0].link],
  ];

  it.each(cases)('round-trips an unknown key at %s', (_level, yaml, pick) => {
    const { data } = parseCanvas(yaml);
    expect(pick(data)['x-extra']).toEqual({ keep: true });
    const out = serializeCanvas(data);
    expect(pick(parseCanvas(out).data)['x-extra']).toEqual({ keep: true });
  });
});

describe('parseCanvas typed codes', () => {
  const codeOf = (text: string) => {
    try {
      parseCanvas(text);
    } catch (e) {
      expect(e).toBeInstanceOf(ParseError);
      return (e as ParseError).code;
    }
    return undefined;
  };

  it('bad YAML -> file-unparseable', () => {
    expect(codeOf('a: [unclosed')).toBe('file-unparseable');
  });

  it.each([
    ['LF', 'a: 1\n<<<<<<< HEAD\nb: 2\n=======\nb: 3\n>>>>>>> x\n'],
    ['CRLF', 'a: 1\r\n<<<<<<< HEAD\r\nb: 2\r\n=======\r\nb: 3\r\n>>>>>>> x\r\n'],
  ])('conflict markers (%s) -> file-unparseable', (_n, text) => {
    expect(hasConflictMarkers(text)).toBe(true);
    expect(codeOf(text)).toBe('file-unparseable');
  });

  it('hasConflictMarkers ignores ordinary text', () => {
    expect(hasConflictMarkers('a: 1\nb: ======= not at start? no\n')).toBe(false);
    expect(hasConflictMarkers('x: <<<<<<<\n')).toBe(false);
  });

  it('parses a canvas with a UTF-8 BOM', () => {
    const r = parseCanvas('\uFEFFproject:\n  name: T\n');
    expect(r.data.project?.name).toBe('T');
  });

  it('schema failure -> file-invalid', () => {
    expect(codeOf('nodes: 5\n')).toBe('file-invalid');
  });

  it.each(['', '# only a comment\n', 'null\n'])('empty document %j -> file-invalid', (t) => {
    expect(codeOf(t)).toBe('file-invalid');
  });

  it('apiVersion v9 -> version-unsupported even when the rest violates the schema', () => {
    expect(codeOf('apiVersion: v9\nnodes: 5\n')).toBe('version-unsupported');
  });

  it('a v1 canvas parses', () => {
    expect(parseCanvas('apiVersion: v1\nnodes: []\n').data.apiVersion).toBe('v1');
  });
});

describe('canvasVersionOf', () => {
  it('classifies', () => {
    expect(canvasVersionOf({})).toBe('v0');
    expect(canvasVersionOf(null)).toBe('v0');
    expect(canvasVersionOf({ apiVersion: 'v1' })).toBe('v1');
    expect(canvasVersionOf({ apiVersion: 'v2' })).toEqual({ unsupported: 'v2' });
  });
  it('archcanvas/v1 is a spelling of v1', () => {
    expect(canvasVersionOf({ apiVersion: 'archcanvas/v1' })).toBe('v1');
    expect(() => parseCanvas('apiVersion: archcanvas/v1\nnodes: []\n')).not.toThrow();
  });
});

describe('serializeCanvas with PatchCanvas', () => {
  it('keeps typeless entries and patch fields', () => {
    const src = 'extends: core\nnodes:\n  - id: a\n    displayName: A\n    contains: [b]\n    remove: true\n';
    const { data } = parseCanvas(src, PatchCanvas);
    const out = serializeCanvas(data, PatchCanvas);
    const again = parseCanvas(out, PatchCanvas).data;
    expect(again.nodes?.[0]).toMatchObject({ id: 'a', contains: ['b'], remove: true });
    expect(again.nodes?.[0]).not.toHaveProperty('type');
  });

  it('rejects typeless entries under the default schema', () => {
    expect(() => serializeCanvas({ nodes: [{ id: 'a' }] } as never)).toThrow(SerializeError);
  });
});

describe('parseCanvas rejects __proto__ keys', () => {
  // Schema parsing would install the value as the object's prototype, and inherited
  // `remove` or `type` would then steer the patch applier.
  it.each([
    ['at the root', 'apiVersion: v1\n__proto__: { injected: yes }\n', '__proto__'],
    ['on a node', 'apiVersion: v1\nnodes:\n  - id: a\n    __proto__: { remove: true }\n', 'nodes[0].__proto__'],
    ['nested in args', 'apiVersion: v1\nnodes:\n  - id: a\n    args:\n      __proto__: { x: 1 }\n', 'nodes[0].args.__proto__'],
  ])('%s: file-invalid naming where', (_name, text, where) => {
    let caught: unknown;
    try {
      parseCanvas(text, PatchCanvas);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ParseError);
    expect((caught as ParseError).code).toBe('file-invalid');
    expect((caught as ParseError).message).toContain(where);
  });
});

describe('a recursive YAML alias', () => {
  // The parser returns a circular object; the schema check rejects it, as it did before the __proto__ walk.
  const recursive = 'nodes:\n  - id: a\n    type: compute/service\n    args: &x { self: *x }\n';

  it('in main.yaml content is file-invalid, not a RangeError', () => {
    let caught: unknown;
    try {
      parseCanvas(`project: { name: P }\n${recursive}`);
    } catch (e) {
      caught = e;
    }
    expect(caught).not.toBeInstanceOf(RangeError);
    expect(caught).toBeInstanceOf(ParseError);
    expect((caught as ParseError).code).toBe('file-invalid');
  });

  it('in a subsystem file is a file-invalid load issue on that file', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      'archcanvas/main.yaml': 'project: { name: P }\nnodes:\n  - { id: s, ref: s.yaml }\n',
      'archcanvas/s.yaml': recursive,
    });
    const project = await loadProject(fs);
    expect(project.errors.map((i) => [i.code, i.file])).toEqual([['file-invalid', 'archcanvas/s.yaml']]);
    expect(project.errors[0].message).not.toContain('call stack');
  });
});

describe('a patch file with default: null', () => {
  it('saves as canonical YAML and re-reads the same', () => {
    const patch = PatchCanvas.parse({ extends: 'b', default: null, nodes: [] });
    const text = serializeCanvas(patch as never, PatchCanvas);
    expect(text).toContain('default: null');
    const back = parseCanvas(text, PatchCanvas);
    expect(back.data).toMatchObject({ default: null });
    expect(serializeCanvas(back.data as never, PatchCanvas)).toBe(text);
  });
});
