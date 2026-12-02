import { describe, it, expect } from 'vitest';
import { contentHash } from '@/storage/contentHash';

describe('contentHash', () => {
  it('is equal for equal text and differs for a one-character change', () => {
    expect(contentHash('nodes: []\n')).toBe(contentHash('nodes: []\n'));
    expect(contentHash('nodes: []\n')).not.toBe(contentHash('nodes: [] \n'));
  });

  it('returns a hex string', () => {
    expect(contentHash('')).toMatch(/^[0-9a-f]+$/);
  });
});
