// The web app never holds a GitHub token: page scripts and extensions could read any token it kept, wherever it
// kept it. Private repos are downloaded by the CLI, and the app reads the verified copy. v0.26.0 saved pasted
// tokens next to the folder handles; this deletes them.
import { openDB, STORE_NAME } from './handleStore';

const PREFIX = 'github-token:';

/** Deletes every GitHub token v0.26.0 saved. */
export async function deleteSavedGitHubTokens(): Promise<void> {
  const db = await openDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result) {
          if (typeof key === 'string' && key.startsWith(PREFIX)) store.delete(key);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
