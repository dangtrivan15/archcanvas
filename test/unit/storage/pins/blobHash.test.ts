import { describe, it, expect } from 'vitest';
import { gitBlobSha } from '@/storage/pins/blobHash';

describe('gitBlobSha', () => {
  it('matches git', async () => {
    // printf 'hello\n' | git hash-object --stdin
    expect(await gitBlobSha(new TextEncoder().encode('hello\n'))).toBe(
      'ce013625030ba8dba906f756967f9e9ca394464a',
    );
  });

  it('hashes empty content like git', async () => {
    expect(await gitBlobSha(new Uint8Array())).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
  });
});
