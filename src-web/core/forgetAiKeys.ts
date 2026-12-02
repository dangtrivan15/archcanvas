const KEY_PREFIX = 'archcanvas:key:';

/**
 * Removes API keys that an earlier version stored per provider in
 * localStorage. Other `archcanvas:*` keys are left alone. Never throws.
 */
export function forgetAiKeys(
  storage: Pick<Storage, 'length' | 'key' | 'removeItem'> | undefined = globalThis.localStorage,
): void {
  if (!storage) return;
  try {
    // Collect first: removing while iterating by index skips keys.
    const stale: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(KEY_PREFIX)) stale.push(key);
    }
    for (const key of stale) storage.removeItem(key);
  } catch {
    // storage unavailable or locked down — nothing to clean up
  }
}
