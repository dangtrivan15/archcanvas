import { vi } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { snapshotSource } from '@/platform/projectSource';
import type { FileSystem } from '@/platform/fileSystem';
import type { Session } from '@/session';

// What the registry service tests share: the registry's URLs, a project with a community type, and a fetch
// that answers the registry and records each request.

export const STATS = 'https://registry.archcanvas.dev/api/v1/stats';
export const CHECK = 'https://registry.archcanvas.dev/api/v1/nodedefs/check-updates';
export const FIVE_MINUTES = 5 * 60 * 1000;

const COMMUNITY_TYPE = `
kind: NodeDef
apiVersion: v1
metadata:
  name: widget
  namespace: acme
  version: "1.0.0"
  displayName: Widget
  description: An installed community type
  icon: Box
  shape: rectangle
spec:
  ports: []
`;

const LOCKFILE = [
  'lockfileVersion: 1',
  "resolvedAt: '2026-01-01T00:00:00.000Z'",
  'entries:',
  '  acme/widget:',
  "    version: '1.0.0'",
  '    source: remote',
].join('\n');

/** A project with one installed community type, so its load has an update check to run. */
export function writableProject(name = 'w'): FileSystem {
  const fs = new InMemoryFileSystem(name);
  fs.seed({
    'archcanvas/nodedefs/acme-widget.yaml': COMMUNITY_TYPE,
    'archcanvas/registry.lock.yaml': LOCKFILE,
  });
  return fs;
}

/** The same project, as `session`'s open view-only copy. Returns the copy's file system. */
export function viewOnlyProjectIn(session: Session): FileSystem {
  const copy = snapshotSource(writableProject('v'), 'v', 'copied just now');
  session.file.setState({ source: copy, fs: copy.fs });
  return copy.fs;
}

/**
 * Stubs `fetch` with the registry's answers (any other URL throws). Returns the requests made, by URL, from
 * now on; `clear()` empties the list. Undo it with `vi.unstubAllGlobals()`.
 */
export function stubRegistry(): { requests: string[]; count(url: string): number; clear(): void } {
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      if (url === STATS) return { ok: true, json: async () => ({ totalNodeDefs: 7, totalNamespaces: 1, totalDownloads: 0 }) };
      if (url === CHECK) return { ok: true, json: async () => ({ updates: [] }) };
      throw new Error(`unexpected request: ${url}`);
    }),
  );
  return {
    requests,
    count: (url) => requests.filter((u) => u === url).length,
    clear: () => void requests.splice(0),
  };
}
