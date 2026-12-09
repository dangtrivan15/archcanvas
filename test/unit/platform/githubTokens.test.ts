import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { deleteSavedGitHubTokens } from '@/platform/githubTokens';
import { getHandle, openDB, storeHandle, STORE_NAME } from '@/platform/handleStore';

beforeEach(() => {
  indexedDB.deleteDatabase('archcanvas');
});

/** Writes a token the way v0.26.0 saved a pasted one. */
async function saveLikeV026(owner: string, token: string): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(token, `github-token:${owner}`);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function allKeys(): Promise<IDBValidKey[]> {
  const db = await openDB();
  const keys = await new Promise<IDBValidKey[]>((resolve) => {
    const req = db.transaction(STORE_NAME).objectStore(STORE_NAME).getAllKeys();
    req.onsuccess = () => resolve(req.result);
  });
  db.close();
  return keys;
}

describe('deleteSavedGitHubTokens', () => {
  it('deletes every saved token and leaves the folder handles alone', async () => {
    const handle = { name: 'my-project', kind: 'directory' } as unknown as FileSystemDirectoryHandle;
    await storeHandle('my-project', handle);
    await saveLikeV026('acme', 'github_pat_a');
    await saveLikeV026('zeta', 'github_pat_z');

    await deleteSavedGitHubTokens();

    expect(await allKeys()).toEqual(['my-project']);
    expect(await getHandle('my-project')).toEqual(handle);
  });

  it('does nothing when no token was ever saved', async () => {
    await deleteSavedGitHubTokens();
    expect(await allKeys()).toEqual([]);
  });
});
