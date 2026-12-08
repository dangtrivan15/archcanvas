import { describe, it, expect } from 'vitest';
import { normalizeInsideRoot, PathEscapeError } from '@/platform/pathGuard';

describe('normalizeInsideRoot', () => {
  it('returns a clean relative path as is', () => {
    expect(normalizeInsideRoot('.archcanvas/x.yaml')).toBe('.archcanvas/x.yaml');
  });

  it('drops empty and "." segments', () => {
    expect(normalizeInsideRoot('a/./b.yaml')).toBe('a/b.yaml');
    expect(normalizeInsideRoot('a//b/')).toBe('a/b');
    expect(normalizeInsideRoot('.')).toBe('');
    expect(normalizeInsideRoot('')).toBe('');
  });

  it.each(['../x', '.archcanvas/../../x', 'a/..', '/etc/x', '\\x', 'C:\\x', 'c:x', 'a\\b.yaml'])(
    'refuses %j',
    (p) => {
      expect(() => normalizeInsideRoot(p)).toThrow(PathEscapeError);
    },
  );

  it('names the path in the message', () => {
    expect(() => normalizeInsideRoot('../x')).toThrow('Path escapes the project root: ../x');
  });
});
