import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { forgetToken, getToken, setToken, tokenOwners } from '@/platform/githubTokens';
import { getHandle, storeHandle } from '@/platform/handleStore';

beforeEach(() => {
  indexedDB.deleteDatabase('archcanvas');
});

describe('githubTokens', () => {
  it('stores, reads and forgets a token per owner', async () => {
    expect(await getToken('acme')).toBeUndefined();
    await setToken('acme', 'tok-1');
    expect(await getToken('acme')).toBe('tok-1');
    await forgetToken('acme');
    expect(await getToken('acme')).toBeUndefined();
  });

  it('matches owners case-insensitively', async () => {
    await setToken('Acme', 'tok-1');
    expect(await getToken('acme')).toBe('tok-1');
    expect(await getToken('ACME')).toBe('tok-1');
    await setToken('ACME', 'tok-2');
    expect(await getToken('acme')).toBe('tok-2');
    await forgetToken('aCmE');
    expect(await getToken('Acme')).toBeUndefined();
  });

  it('tokenOwners lists every owner with a token, lowercased', async () => {
    expect(await tokenOwners()).toEqual([]);
    await setToken('Zeta', 'z');
    await setToken('acme', 'a');
    expect(await tokenOwners()).toEqual(['acme', 'zeta']);
    await forgetToken('zeta');
    expect(await tokenOwners()).toEqual(['acme']);
  });

  it('lives next to the folder handles without touching them', async () => {
    const handle = { name: 'my-project', kind: 'directory' } as unknown as FileSystemDirectoryHandle;
    await storeHandle('my-project', handle);
    await setToken('acme', 'a');
    expect(await getHandle('my-project')).toEqual(handle);
    expect(await tokenOwners()).toEqual(['acme']);
    await forgetToken('acme');
    expect(await getHandle('my-project')).toEqual(handle);
  });
});
