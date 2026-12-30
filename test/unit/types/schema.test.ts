import { describe, it, expect } from 'vitest';
import {
  PropertyValue,
  PropertyMap,
  Note,
  Position,
  Entity,
  Edge,
  InlineNode,
  EdgeEndpoint,
  Node,
  Canvas,
  RootCanvas,
  SubsystemCanvas,
  TypeRefString,
  PatchNode,
  PatchCanvas,
  EnforcedBy,
  isAppend,
  listEntries,
  withEntries,
} from '@/types';

describe('PropertyValue', () => {
  it('accepts string', () => {
    expect(PropertyValue.parse('hello')).toBe('hello');
  });
  it('accepts number', () => {
    expect(PropertyValue.parse(42)).toBe(42);
  });
  it('accepts boolean', () => {
    expect(PropertyValue.parse(true)).toBe(true);
  });
  it('accepts string array', () => {
    expect(PropertyValue.parse(['a', 'b'])).toEqual(['a', 'b']);
  });
  it('rejects object', () => {
    expect(() => PropertyValue.parse({ key: 'val' })).toThrow();
  });
  it('rejects mixed array', () => {
    expect(() => PropertyValue.parse(['a', 1])).toThrow();
  });
});

describe('PropertyMap', () => {
  it('accepts valid map', () => {
    const input = { language: 'TypeScript', replicas: 2, enabled: true, tags: ['a'] };
    expect(PropertyMap.parse(input)).toEqual(input);
  });
  it('rejects nested objects', () => {
    expect(() => PropertyMap.parse({ nested: { a: 1 } })).toThrow();
  });
});

describe('Note', () => {
  it('accepts minimal note', () => {
    expect(Note.parse({ author: 'van', content: 'test' })).toEqual({
      author: 'van',
      content: 'test',
    });
  });
  it('accepts note with tags', () => {
    const note = { author: 'van', content: 'test', tags: ['reliability'] };
    expect(Note.parse(note)).toEqual(note);
  });
  it('rejects missing author', () => {
    expect(() => Note.parse({ content: 'test' })).toThrow();
  });
  it('rejects missing content', () => {
    expect(() => Note.parse({ author: 'van' })).toThrow();
  });

  it('accepts note with id and createdAt', () => {
    const note = {
      id: 'abc-123',
      author: 'van',
      content: 'test',
      createdAt: '2026-03-12T10:00:00.000Z',
    };
    expect(Note.parse(note)).toEqual(note);
  });

  it('accepts note with id only (createdAt optional)', () => {
    const note = { id: 'abc-123', author: 'van', content: 'test' };
    expect(Note.parse(note)).toEqual(note);
  });

  it('preserves existing notes without id or createdAt', () => {
    const legacy = { author: 'van', content: 'old note' };
    const parsed = Note.parse(legacy);
    expect(parsed).toEqual(legacy);
    expect(parsed).not.toHaveProperty('id');
    expect(parsed).not.toHaveProperty('createdAt');
  });
});

describe('Position', () => {
  it('accepts x, y only', () => {
    expect(Position.parse({ x: 100, y: 200 })).toEqual({ x: 100, y: 200 });
  });
  it('accepts full position', () => {
    const pos = { x: 100, y: 200, width: 300, height: 150 };
    expect(Position.parse(pos)).toEqual(pos);
  });
});

describe('Position.autoSize', () => {
  it('accepts autoSize boolean', () => {
    const result = Position.safeParse({ x: 10, y: 20, autoSize: true });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.autoSize).toBe(true);
  });

  it('autoSize is optional (defaults to undefined)', () => {
    const result = Position.safeParse({ x: 10, y: 20 });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.autoSize).toBeUndefined();
  });

  it('round-trips with width, height, and autoSize', () => {
    const input = { x: 0, y: 0, width: 240, height: 160, autoSize: false };
    const result = Position.safeParse(input);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual(input);
  });
});

describe('Entity', () => {
  it('accepts minimal entity', () => {
    expect(Entity.parse({ name: 'Order' })).toEqual({ name: 'Order' });
  });
  it('accepts full entity', () => {
    const entity = {
      name: 'Order',
      description: 'Purchase order',
      codeRefs: ['src/domain/order/'],
    };
    expect(Entity.parse(entity)).toEqual(entity);
  });
});

describe('Edge', () => {
  it('accepts minimal edge', () => {
    const edge = {
      from: { node: 'svc-api' },
      to: { node: 'db-postgres' },
    };
    expect(Edge.parse(edge)).toEqual(edge);
  });
  it('accepts full edge', () => {
    const edge = {
      from: { node: 'svc-api', port: 'http-out' },
      to: { node: 'db-postgres', port: 'query-in' },
      protocol: 'SQL',
      label: 'persist orders',
      entities: ['Order'],
      notes: [{ author: 'van', content: 'needs optimization' }],
    };
    expect(Edge.parse(edge)).toEqual(edge);
  });
  it('accepts @<ref-node-id>/ cross-scope reference in endpoint', () => {
    const edge = {
      from: { node: 'handler', port: 'out' },
      to: { node: '@order-service/db-postgres', port: 'query-in' },
    };
    expect(Edge.parse(edge)).toEqual(edge);
  });
});

describe('InlineNode color validation', () => {
  it('accepts a valid 6-digit hex color', () => {
    const node = { id: 'n1', type: 'compute/service', color: '#ff6b6b' };
    const result = InlineNode.safeParse(node);
    expect(result.success).toBe(true);
  });

  it('accepts lowercase hex color', () => {
    const node = { id: 'n1', type: 'compute/service', color: '#abcdef' };
    expect(InlineNode.safeParse(node).success).toBe(true);
  });

  it('accepts uppercase hex color', () => {
    const node = { id: 'n1', type: 'compute/service', color: '#ABCDEF' };
    expect(InlineNode.safeParse(node).success).toBe(true);
  });

  it('accepts node without color (optional)', () => {
    const node = { id: 'n1', type: 'compute/service' };
    expect(InlineNode.safeParse(node).success).toBe(true);
  });

  it('rejects non-hex string', () => {
    const node = { id: 'n1', type: 'compute/service', color: 'red' };
    expect(InlineNode.safeParse(node).success).toBe(false);
  });

  it('rejects 3-digit hex shorthand', () => {
    const node = { id: 'n1', type: 'compute/service', color: '#f00' };
    expect(InlineNode.safeParse(node).success).toBe(false);
  });

  it('rejects hex without # prefix', () => {
    const node = { id: 'n1', type: 'compute/service', color: 'ff6b6b' };
    expect(InlineNode.safeParse(node).success).toBe(false);
  });

  it('rejects empty string', () => {
    const node = { id: 'n1', type: 'compute/service', color: '' };
    expect(InlineNode.safeParse(node).success).toBe(false);
  });
});

describe('Node union', () => {
  it('parses RefNode when ref is present', () => {
    const node = { id: 'svc-api', ref: 'svc-api' };
    const result = Node.parse(node);
    expect(result).toEqual(node);
    expect('ref' in result).toBe(true);
  });
  it('parses InlineNode when type is present', () => {
    const node = {
      id: 'db-postgres',
      type: 'data/database',
      displayName: 'PostgreSQL',
      args: { engine: 'PostgreSQL', version: '16' },
    };
    const result = Node.parse(node);
    expect(result).toEqual(node);
    expect('type' in result).toBe(true);
  });
  it('InlineNode accepts position', () => {
    const node = {
      id: 'svc-api',
      type: 'compute/service',
      position: { x: 0, y: 0, width: 200, height: 100 },
    };
    expect(Node.parse(node)).toEqual(node);
  });
  it('RefNode accepts position', () => {
    const node = { id: 'svc-api', ref: 'svc-api', position: { x: 50, y: 50 } };
    expect(Node.parse(node)).toEqual(node);
  });
});

describe('Canvas', () => {
  it('accepts empty canvas', () => {
    expect(Canvas.parse({})).toEqual({});
  });
  it('accepts root canvas with project metadata', () => {
    const canvas = {
      project: { name: 'Test', description: 'A test project' },
      nodes: [
        { id: 'svc-api', type: 'compute/service', displayName: 'API' },
      ],
      entities: [{ name: 'User' }],
      edges: [
        { from: { node: 'svc-api' }, to: { node: 'db' } },
      ],
    };
    expect(Canvas.parse(canvas)).toEqual(canvas);
  });
  it('accepts subsystem canvas with identity', () => {
    const canvas = {
      id: 'svc-api',
      type: 'compute/service',
      displayName: 'API Service',
      description: 'Main API',
      args: { language: 'TypeScript', framework: 'Express' },
      codeRefs: ['src/services/api/'],
      nodes: [
        { id: 'handler', type: 'compute/function', displayName: 'Handler' },
      ],
    };
    expect(Canvas.parse(canvas)).toEqual(canvas);
  });
});

describe('RootCanvas', () => {
  it('accepts canvas with project metadata', () => {
    const canvas = { project: { name: 'Test' } };
    expect(RootCanvas.parse(canvas)).toEqual(canvas);
  });
  it('rejects canvas without project metadata', () => {
    expect(() => RootCanvas.parse({})).toThrow(/project/i);
  });
});

describe('TypeRefString', () => {
  it('accepts bare namespace/name', () => {
    expect(TypeRefString.parse('data/database')).toBe('data/database');
  });

  it('accepts namespace/name with hyphens', () => {
    expect(TypeRefString.parse('ai/llm-provider')).toBe('ai/llm-provider');
  });

  it('accepts exact versioned type', () => {
    expect(TypeRefString.parse('data/database@1.0.0')).toBe('data/database@1.0.0');
  });

  it('accepts caret versioned type', () => {
    expect(TypeRefString.parse('data/database@^1.0.0')).toBe('data/database@^1.0.0');
  });

  it('accepts tilde versioned type', () => {
    expect(TypeRefString.parse('data/database@~1.0.0')).toBe('data/database@~1.0.0');
  });

  it('rejects type without namespace', () => {
    const result = TypeRefString.safeParse('database');
    expect(result.success).toBe(false);
  });

  it('rejects uppercase', () => {
    const result = TypeRefString.safeParse('Data/Database');
    expect(result.success).toBe(false);
  });

  it('rejects empty version after @', () => {
    const result = TypeRefString.safeParse('data/database@');
    expect(result.success).toBe(false);
  });

  it('rejects non-semver after @', () => {
    const result = TypeRefString.safeParse('data/database@abc');
    expect(result.success).toBe(false);
  });

  it('rejects incomplete semver after @', () => {
    const result = TypeRefString.safeParse('data/database@^1.0');
    expect(result.success).toBe(false);
  });
});

describe('SubsystemCanvas', () => {
  it('accepts canvas with type only (no id)', () => {
    const canvas = {
      type: 'compute/service',
      displayName: 'Order Service',
      nodes: [],
      edges: [],
    };
    const result = SubsystemCanvas.safeParse(canvas);
    expect(result.success).toBe(true);
  });

  it('accepts canvas with id and type', () => {
    const canvas = { id: 'svc-api', type: 'compute/service' };
    expect(SubsystemCanvas.parse(canvas)).toEqual(canvas);
  });

  it('rejects canvas without type field', () => {
    const canvas = {
      displayName: 'Order Service',
      nodes: [],
      edges: [],
    };
    const result = SubsystemCanvas.safeParse(canvas);
    expect(result.success).toBe(false);
  });
});

describe('unknown fields and v1 additions', () => {
  it('InlineNode keeps unknown keys at runtime', () => {
    const parsed = InlineNode.parse({ id: 'a', type: 'compute/service', 'x-extra': { keep: true } });
    expect((parsed as Record<string, unknown>)['x-extra']).toEqual({ keep: true });
  });

  it('an inline node with an unknown key parses as inline, not as a ref', () => {
    const parsed = Node.parse({ id: 'a', type: 'compute/service', 'x-extra': 1 });
    expect('ref' in parsed).toBe(false);
    expect(parsed.id).toBe('a');
    expect((parsed as Record<string, unknown>).type).toBe('compute/service');
  });

  it('Canvas parses apiVersion, projects and link', () => {
    const parsed = Canvas.parse({
      apiVersion: 'v1',
      projects: { other: { path: '../other', description: 'Sibling' } },
      nodes: [{ id: 'a', type: 'compute/service', link: { project: 'other', node: 'b' } }],
    });
    expect(parsed.apiVersion).toBe('v1');
    expect(parsed.projects?.other.path).toBe('../other');
    const node = parsed.nodes![0];
    expect('type' in node && node.link).toEqual({ project: 'other', node: 'b' });
  });

  it('a projects: entry keeps git, rev and path of any type, for the pin parser to judge', () => {
    const entry = { git: 7, rev: 1234567, path: 5, description: 'Core', extra: true };
    const parsed = Canvas.parse({ apiVersion: 'v1', projects: { core: entry } });
    expect(parsed.projects?.core).toEqual(entry);
    expect(Canvas.safeParse({ projects: { core: { description: 5 } } }).success).toBe(false);
  });
});

describe('extensions fields', () => {
  it('parses extends and trustLevels on Canvas', () => {
    const c = Canvas.parse({ extends: '../base', trustLevels: ['public', 'internal'], future: 1 });
    expect(c.extends).toBe('../base');
    expect(c.trustLevels).toEqual(['public', 'internal']);
    expect((c as Record<string, unknown>).future).toBe(1);
  });

  it('parses zone fields on inline and ref nodes', () => {
    const zone = {
      remove: false,
      contains: ['a', 'b'],
      trust: 'internal',
      acceptsFrom: ['dmz'],
      enforcedBy: [{ kind: 'firewall', node: 'fw' }],
      decision: 'docs/adr.md',
    };
    const c = Canvas.parse({
      nodes: [
        { id: 'x', type: 'compute/service', ...zone },
        { id: 'y', ref: 'sub', ...zone },
      ],
    });
    for (const n of c.nodes!) {
      expect(n).toMatchObject(zone);
    }
  });

  it('parses remove and enforcedBy on edges', () => {
    const c = Canvas.parse({
      edges: [{ from: { node: 'a' }, to: { node: 'b' }, remove: true, enforcedBy: [{ kind: 'mtls', description: 'd' }] }],
      entities: [{ name: 'User', remove: true }],
    });
    expect(c.edges![0].remove).toBe(true);
    expect(c.edges![0].enforcedBy).toEqual([{ kind: 'mtls', description: 'd' }]);
    expect(c.entities![0].remove).toBe(true);
    expect(EnforcedBy.safeParse({ description: 'no kind' }).success).toBe(false);
  });

  it('PatchCanvas accepts a node entry without type', () => {
    const patch = { nodes: [{ id: 'api', args: { port: 80 } }, { id: 'r', ref: 'sub' }, { id: 'gone', remove: true }] };
    const parsed = PatchCanvas.parse(patch);
    expect(parsed.nodes).toHaveLength(3);
    expect('ref' in parsed.nodes![1]).toBe(true);
    expect(PatchNode.safeParse({ id: 'api' }).success).toBe(true);
  });

  it('Canvas still rejects an inline node without type', () => {
    expect(Canvas.safeParse({ nodes: [{ id: 'api', args: {} }] }).success).toBe(false);
  });
});

describe('extensions fields reject wrong types', () => {
  const inline = { id: 'x', type: 'compute/service' };
  const ref = { id: 'y', ref: 's' };
  const bad = (c: unknown) => Canvas.safeParse(c).success;

  it('rejects wrong-typed Canvas fields', () => {
    expect(bad({ extends: 1 })).toBe(false);
    expect(bad({ trustLevels: 'a' })).toBe(false);
    expect(bad({ trustLevels: [1] })).toBe(false);
  });

  it.each(['inline', 'ref'] as const)('rejects wrong-typed zone fields on %s nodes', (kind) => {
    const base = kind === 'inline' ? inline : ref;
    expect(bad({ nodes: [{ ...base, trust: 5 }] })).toBe(false);
    expect(bad({ nodes: [{ ...base, contains: 'a' }] })).toBe(false);
    expect(bad({ nodes: [{ ...base, acceptsFrom: 'a' }] })).toBe(false);
    expect(bad({ nodes: [{ ...base, enforcedBy: [{ description: 'x' }] }] })).toBe(false);
    expect(bad({ nodes: [{ ...base, decision: 1 }] })).toBe(false);
    expect(bad({ nodes: [{ ...base, remove: 'yes' }] })).toBe(false);
  });

  it('rejects wrong-typed edge and entity fields', () => {
    const e = { from: { node: 'a' }, to: { node: 'b' } };
    expect(bad({ edges: [{ ...e, remove: 'yes' }] })).toBe(false);
    expect(bad({ edges: [{ ...e, enforcedBy: [{ description: 'x' }] }] })).toBe(false);
    expect(bad({ edges: [{ ...e, enforcedBy: 'mtls' }] })).toBe(false);
    expect(bad({ entities: [{ name: 'U', remove: 'x' }] })).toBe(false);
  });

  it('PatchNode still validates type when present', () => {
    expect(PatchNode.safeParse({ id: 'a', type: 'bad' }).success).toBe(false);
  });
});

describe('{ append } in patch files', () => {
  const note = { author: 'a', content: 'c' };
  const eb = { kind: 'firewall' };
  const inline = { id: 'x', type: 'compute/service' };
  const ref = { id: 'y', ref: 's.yaml' };
  const edge = { from: { node: 'a' }, to: { node: 'b' } };
  const cases: [string, Record<string, unknown>][] = [
    ['inline node codeRefs', { nodes: [{ ...inline, codeRefs: { append: ['a.ts'] } }] }],
    ['inline node notes', { nodes: [{ ...inline, notes: { append: [note] } }] }],
    ['inline node contains', { nodes: [{ ...inline, contains: { append: ['b'] } }] }],
    ['inline node acceptsFrom', { nodes: [{ ...inline, acceptsFrom: { append: ['z'] } }] }],
    ['inline node enforcedBy', { nodes: [{ ...inline, enforcedBy: { append: [eb] } }] }],
    ['typeless entry codeRefs', { nodes: [{ id: 'x', codeRefs: { append: ['a.ts'] } }] }],
    ['typeless entry notes', { nodes: [{ id: 'x', notes: { append: [note] } }] }],
    ['ref node contains', { nodes: [{ ...ref, contains: { append: ['b'] } }] }],
    ['ref node acceptsFrom', { nodes: [{ ...ref, acceptsFrom: { append: ['z'] } }] }],
    ['ref node enforcedBy', { nodes: [{ ...ref, enforcedBy: { append: [eb] } }] }],
    ['ref node codeRefs', { nodes: [{ ...ref, codeRefs: { append: ['a.ts'] } }] }],
    ['ref node notes', { nodes: [{ ...ref, notes: { append: [note] } }] }],
    ['edge notes', { edges: [{ ...edge, notes: { append: [note] } }] }],
    ['edge entities', { edges: [{ ...edge, entities: { append: ['Order'] } }] }],
    ['edge enforcedBy', { edges: [{ ...edge, enforcedBy: { append: [eb] } }] }],
    ['entity codeRefs', { entities: [{ name: 'Order', codeRefs: { append: ['o.ts'] } }] }],
    ['canvas codeRefs', { codeRefs: { append: ['root.ts'] } }],
    ['canvas notes', { notes: { append: [note] } }],
  ];

  it.each(cases)('PatchCanvas accepts it on %s; Canvas does not', (_n, canvas) => {
    expect(PatchCanvas.safeParse(canvas).success).toBe(true);
    expect(Canvas.safeParse(canvas).success).toBe(false);
  });

  it('keeps the append form through parsing', () => {
    const parsed = PatchCanvas.parse({ codeRefs: { append: ['r.ts'] }, nodes: [{ id: 'x', codeRefs: { append: ['a.ts'] } }] });
    expect(parsed.codeRefs).toEqual({ append: ['r.ts'] });
    expect(parsed.nodes![0]).toEqual({ id: 'x', codeRefs: { append: ['a.ts'] } });
  });

  it('a bare list still parses in patch files', () => {
    expect(PatchCanvas.safeParse({ codeRefs: ['r.ts'], nodes: [{ id: 'x', codeRefs: ['a.ts'] }] }).success).toBe(true);
  });

  it('trustLevels is ordered and does not take append', () => {
    expect(PatchCanvas.safeParse({ trustLevels: { append: ['high'] } }).success).toBe(false);
  });

  it('the shape is exactly { append: [items] }', () => {
    const at = (codeRefs: unknown) => PatchCanvas.safeParse({ nodes: [{ id: 'x', codeRefs }] }).success;
    expect(at({ append: ['a.ts'], extra: 1 })).toBe(false);
    expect(at({ append: 'a.ts' })).toBe(false);
    expect(at({})).toBe(false);
    expect(at({ prepend: ['a.ts'] })).toBe(false);
    expect(at({ append: [1] })).toBe(false);
    expect(PatchCanvas.safeParse({ nodes: [{ id: 'x', enforcedBy: { append: [{ description: 'no kind' }] } }] }).success).toBe(false);
  });
});

describe('null in patch files', () => {
  const inline = { id: 'x', type: 'compute/service' };
  const edge = { from: { node: 'a' }, to: { node: 'b' } };
  const cases: [string, Record<string, unknown>][] = [
    ['node description', { nodes: [{ ...inline, description: null }] }],
    ['node codeRefs', { nodes: [{ id: 'x', codeRefs: null }] }],
    ['node args', { nodes: [{ id: 'x', args: null }] }],
    ['node position', { nodes: [{ id: 'x', position: null }] }],
    ['node link', { nodes: [{ id: 'x', link: null }] }],
    ['node trust', { nodes: [{ id: 'x', trust: null }] }],
    ['ref node codeRefs', { nodes: [{ id: 'y', ref: 's.yaml', codeRefs: null }] }],
    ['ref node position', { nodes: [{ id: 'y', ref: 's.yaml', position: null }] }],
    ['edge label', { edges: [{ ...edge, label: null }] }],
    ['edge enforcedBy', { edges: [{ ...edge, enforcedBy: null }] }],
    ['entity codeRefs', { entities: [{ name: 'Order', codeRefs: null }] }],
    ['entity description', { entities: [{ name: 'Order', description: null }] }],
    ['canvas description', { description: null }],
    ['canvas codeRefs', { codeRefs: null }],
    ['canvas trustLevels', { trustLevels: null }],
  ];

  it.each(cases)('PatchCanvas accepts null on %s; Canvas does not', (_n, canvas) => {
    expect(PatchCanvas.safeParse(canvas).success).toBe(true);
    expect(Canvas.safeParse(canvas).success).toBe(false);
  });

  it('keeps null through parsing, so the merge can delete the field', () => {
    const parsed = PatchCanvas.parse({ nodes: [{ id: 'x', codeRefs: null }] });
    expect(parsed.nodes![0]).toEqual({ id: 'x', codeRefs: null });
  });

  it('the fields that identify an entry stay non-null', () => {
    expect(PatchCanvas.safeParse({ nodes: [{ id: null, description: 'd' }] }).success).toBe(false);
    expect(PatchCanvas.safeParse({ edges: [{ from: null, to: { node: 'b' } }] }).success).toBe(false);
    expect(PatchCanvas.safeParse({ edges: [{ from: { node: 'a' }, to: null }] }).success).toBe(false);
    expect(PatchCanvas.safeParse({ entities: [{ name: null }] }).success).toBe(false);
  });
});

describe('Appendable helpers', () => {
  it('isAppend tells the append form from a list', () => {
    expect(isAppend({ append: [] })).toBe(true);
    expect(isAppend(['a'])).toBe(false);
    expect(isAppend(undefined)).toBe(false);
    expect(isAppend(null)).toBe(false);
    expect(isAppend({ other: [] })).toBe(false);
  });

  it('listEntries reads either form', () => {
    expect(listEntries(['a', 'b'])).toEqual(['a', 'b']);
    expect(listEntries({ append: ['c'] })).toEqual(['c']);
    expect(listEntries(undefined)).toEqual([]);
    expect(listEntries(null)).toEqual([]);
  });

  it('withEntries keeps the append form when the original had it', () => {
    expect(withEntries({ append: ['c'] }, ['c', 'd'])).toEqual({ append: ['c', 'd'] });
    expect(withEntries(['a'], ['a', 'b'])).toEqual(['a', 'b']);
    expect(withEntries(undefined, ['a'])).toEqual(['a']);
    expect(withEntries(null, ['a'])).toEqual(['a']);
  });
});

describe('jobs on nodes and edge ends', () => {
  it('an inline node keeps its jobs and their content fields', () => {
    const job = { type: 'data/database', name: 'orders-db', displayName: 'Orders DB', description: 'Orders',
      args: { replicas: 1 }, notes: [{ author: 'a', content: 'c' }], codeRefs: ['db/orders/'] };
    const r = InlineNode.safeParse({ id: 'pg-main', type: 'test-stack/server', jobs: [job] });
    expect(r.success && r.data.jobs).toEqual([job]);
  });
  it.each(['Orders', '1db', 'orders_db', ''])('job name %j is rejected', (name) => {
    const r = InlineNode.safeParse({ id: 'pg', type: 'test-stack/server', jobs: [{ type: 'data/database', name }] });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].message).toContain('Job name');
  });
  it('an edge end keeps its job', () => {
    expect(EdgeEndpoint.parse({ node: 'pg', job: 'orders-db', port: 'query-in' }))
      .toEqual({ node: 'pg', job: 'orders-db', port: 'query-in' });
  });
  it('a patch node takes jobs as a list or { append }', () => {
    expect(PatchCanvas.safeParse({ nodes: [{ id: 'pg', jobs: { append: [{ type: 'data/database', name: 'a' }] } }] }).success).toBe(true);
    expect(PatchCanvas.safeParse({ nodes: [{ id: 'pg', jobs: [{ type: 'data/database', name: 'a' }] }] }).success).toBe(true);
  });
});
