import { describe, it, expect } from 'vitest';
import { parseAddress, formatAddress, isUnsafeId, canvasNameOf, edgeKeyOf, edgeLabelOf, endLabelOf } from '@/core/overlay';

describe('parseAddress', () => {
  const table: [string, { canvas: string; node?: string } | null][] = [
    ['main', { canvas: 'main' }],
    ['main:api', { canvas: 'main', node: 'api' }],
    ['main:a:b', { canvas: 'main', node: 'a:b' }],
    ['', null],
    ['a:', null],
    [':b', null],
  ];
  it.each(table)('parses %j', (input, expected) => {
    expect(parseAddress(input)).toEqual(expected);
  });

  it.each(table.filter(([, e]) => e !== null))('formatAddress round-trips %j', (input, expected) => {
    expect(formatAddress(expected!)).toBe(input);
  });
});

describe('isUnsafeId', () => {
  it.each(['a:b', 'a/b', '@a', 'a b'])('flags %j', (id) => expect(isUnsafeId(id)).toBe(true));
  it('accepts safe ids', () => expect(isUnsafeId('svc-orders_1')).toBe(false));
});

describe('canvasNameOf', () => {
  it('strips directory and extension', () => {
    expect(canvasNameOf('archcanvas/svc-orders.yaml')).toBe('svc-orders');
    expect(canvasNameOf('archcanvas/main.yaml')).toBe('main');
  });
});

describe('edgeKeyOf', () => {
  it('joins the endpoints with an arrow', () => {
    expect(edgeKeyOf({ node: 'main:a' }, { node: 'main:b' })).toBe('main:a→main:b');
  });

  it('includes ports, so port-distinct edges get distinct keys', () => {
    expect(edgeKeyOf({ node: 'main:a', port: 'out' }, { node: 'main:b', port: 'in' })).toBe('main:a#out→main:b#in');
    expect(edgeKeyOf({ node: 'main:a', port: 'http-out' }, { node: 'main:b' })).not.toBe(edgeKeyOf({ node: 'main:a', port: 'grpc-out' }, { node: 'main:b' }));
  });
});

describe('edgeLabelOf', () => {
  it('names ports only when the edge pins them', () => {
    expect(edgeLabelOf({ node: 'main:a' }, { node: 'main:b' })).toBe('main:a → main:b');
    expect(edgeLabelOf({ node: 'main:a', port: 'out' }, { node: 'main:b' })).toBe("main:a (port 'out') → main:b");
  });
});

describe('endLabelOf', () => {
  it('labels name the job', () => {
    expect(endLabelOf({ node: 'main:pg', job: 'embeddings' })).toBe("main:pg (job 'embeddings')");
    expect(endLabelOf({ node: 'main:pg', job: 'embeddings', port: 'query-in' })).toBe("main:pg (job 'embeddings', port 'query-in')");
    expect(endLabelOf({ node: 'main:pg', port: 'p' })).toBe("main:pg (port 'p')");
    expect(endLabelOf({ node: 'main:pg' })).toBe('main:pg');
  });
});
