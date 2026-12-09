// GitHub tokens the user pasted, one per repository owner (a fine-grained token covers one owner).
// They live in the browser's IndexedDB next to the stored folder handles, and nowhere else.
import { openDB, STORE_NAME } from './handleStore';

const PREFIX = 'github-token:';

/** GitHub owner names are case-insensitive. */
const keyOf = (owner: string) => `${PREFIX}${owner.toLowerCase()}`;

async function withStore<T>(
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const req = op(tx.objectStore(STORE_NAME));
    tx.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function getToken(owner: string): Promise<string | undefined> {
  const value = await withStore('readonly', (store) => store.get(keyOf(owner)));
  return typeof value === 'string' ? value : undefined;
}

export async function setToken(owner: string, token: string): Promise<void> {
  await withStore('readwrite', (store) => store.put(token, keyOf(owner)));
}

export async function forgetToken(owner: string): Promise<void> {
  await withStore('readwrite', (store) => store.delete(keyOf(owner)));
}

/** Every owner with a stored token, lowercased and sorted. */
export async function tokenOwners(): Promise<string[]> {
  const keys = await withStore('readonly', (store) => store.getAllKeys());
  return keys
    .filter((k): k is string => typeof k === 'string' && k.startsWith(PREFIX))
    .map((k) => k.slice(PREFIX.length))
    .sort();
}
