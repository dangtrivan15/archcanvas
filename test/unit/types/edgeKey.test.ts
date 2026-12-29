import { describe, it, expect } from 'vitest';
import { edgeKeyOf } from '@/types/edgeKey';

describe('edgeKeyOf', () => {
  it('a job-less key is exactly what it was', () => {
    expect(edgeKeyOf({ node: 'main:a' }, { node: 'main:b', port: 'p' })).toBe('main:a→main:b#p');
  });

  it('an end that names a job carries it before the port', () => {
    expect(edgeKeyOf({ node: 'a' }, { node: 'b', job: 'orders-db', port: 'query-in' })).toBe('a→b[orders-db]#query-in');
  });

  it('two keys that differ only by job differ', () => {
    expect(edgeKeyOf({ node: 'a' }, { node: 'b', job: 'x' })).not.toBe(edgeKeyOf({ node: 'a' }, { node: 'b', job: 'y' }));
  });
});
