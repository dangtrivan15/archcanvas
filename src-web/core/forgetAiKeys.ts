const KEY_PREFIX = 'archcanvas:key:';

/** Exact keys the earlier single-provider AI code used; matched whole, never by prefix. */
const LEGACY_KEYS: ReadonlySet<string> = new Set([
  'archcanvas:apiKey',
  'archcanvas:model',
  'archcanvas:aiSettingsFallback',
]);

/**
 * Removes the keys and settings the earlier in-app AI stored in localStorage:
 * per-provider API keys plus the old single-provider key, model and settings
 * fallback. Other `archcanvas:*` keys are left alone. Never throws.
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
      if (key && (key.startsWith(KEY_PREFIX) || LEGACY_KEYS.has(key))) stale.push(key);
    }
    for (const key of stale) storage.removeItem(key);
  } catch {
    // storage unavailable or locked down — nothing to clean up
  }
}
