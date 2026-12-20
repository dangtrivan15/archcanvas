import { useConnectivityStore } from '@/store/connectivityStore';

/**
 * "Offline — using ArchCanvas as saved on {date}." Plain text in the top bar, with nothing to press.
 * Shown only when the page really came from the saved copy and the browser reports no connection:
 * a slow page load while online also falls back to the saved copy, and "Offline" would be false there.
 */
export function OfflineNote() {
  const online = useConnectivityStore((s) => s.online);
  const startedFromCache = useConnectivityStore((s) => s.startedFromCache);
  if (online || !startedFromCache) return null;

  const saved = new Date(startedFromCache.savedAt);
  const date = Number.isNaN(saved.getTime()) ? null : saved.toLocaleDateString();
  return (
    <span data-testid="offline-note" className="text-xs text-muted-foreground">
      {date ? `Offline — using ArchCanvas as saved on ${date}.` : 'Offline — using ArchCanvas as saved.'}
    </span>
  );
}
