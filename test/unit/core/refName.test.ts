import { describe, it, expect } from 'vitest';
import { isFlatYamlName } from '@/core/refName';

describe('isFlatYamlName', () => {
  it.each(['orders.yaml', 'a_b-c.1.yaml', '_x.yaml', 'A9.yaml'])('accepts %s', (s) => {
    expect(isFlatYamlName(s)).toBe(true);
  });

  it.each([
    '../x.yaml',
    'a/b.yaml',
    'a\\b.yaml',
    '/x.yaml',
    '.hidden.yaml',
    'x.yml',
    'x',
    'C:x.yaml',
    '',
    '..yaml',
    'x.yaml\n',
  ])('rejects %j', (s) => {
    expect(isFlatYamlName(s)).toBe(false);
  });
});
