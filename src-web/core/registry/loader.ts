import type { FileSystem } from '@/platform/fileSystem';
import type { NodeDef } from '@/types';
import { parseNodeDef } from './validator';
import { builtinNodeDefs } from './builtins';
import type { LockfileData } from './lockfile';
import { compareSemVer } from './version';
import { projectPath } from '@/core/projectFolder';

export { builtinNodeDefs } from './builtins';

export interface LoadProjectLocalResult {
  nodeDefs: Map<string, NodeDef>;                // authored (non-remote) files
  remoteInstalledNodeDefs: Map<string, NodeDef>; // remote-installed files (source:'remote' in lockfile)
  remoteOfficialNodeDefs: Map<string, NodeDef>;  // official registry files (source:'remote-official' in lockfile)
  errors: Array<{ file: string; message: string }>;
  /** Files whose type lost to a built-in of the same key; the built-in is used. */
  warnings: Array<{ file: string; message: string }>;
}

export function loadBuiltins(): Map<string, NodeDef> {
  const map = new Map<string, NodeDef>();

  for (const def of builtinNodeDefs) {
    const key = `${def.metadata.namespace}/${def.metadata.name}`;
    map.set(key, def);
  }

  return map;
}

export const NODEDEFS_DIR = projectPath('nodedefs');

export async function loadProjectLocal(
  fs: FileSystem,
  lockfile?: LockfileData | null,
): Promise<LoadProjectLocalResult> {
  const allLoaded = new Map<string, NodeDef>();
  const errors: Array<{ file: string; message: string }> = [];
  const warnings: Array<{ file: string; message: string }> = [];
  const fileOf = new Map<string, string>();

  // Path is relative to the FileSystem root — the platform layer resolves it.
  const dir = NODEDEFS_DIR;

  const dirExists = await fs.exists(dir);
  if (!dirExists) {
    return { nodeDefs: new Map(), remoteInstalledNodeDefs: new Map(), remoteOfficialNodeDefs: new Map(), errors, warnings };
  }

  // Sorted, because listing order differs across platforms and a later file wins a key collision.
  const files = (await fs.listFiles(dir)).sort();
  const yamlFiles = files.filter(
    (f) => f.endsWith('.yaml') || f.endsWith('.yml'),
  );

  for (const file of yamlFiles) {
    const filePath = `${dir}/${file}`;
    try {
      const content = await fs.readFile(filePath);
      const result = parseNodeDef(content);
      if ('error' in result) {
        errors.push({ file, message: result.error });
      } else {
        const key = `${result.nodeDef.metadata.namespace}/${result.nodeDef.metadata.name}`;
        allLoaded.set(key, result.nodeDef);
        fileOf.set(key, file);
      }
    } catch (e) {
      errors.push({
        file,
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // Classification pass: split into authored vs remote-official vs remote-installed using lockfile source field
  const nodeDefs = new Map<string, NodeDef>();
  const remoteInstalledNodeDefs = new Map<string, NodeDef>();
  const remoteOfficialNodeDefs = new Map<string, NodeDef>();

  const builtins = loadBuiltins();

  for (const [key, def] of allLoaded) {
    const source = lockfile?.entries[key]?.source;
    if (source === 'remote-official') {
      remoteOfficialNodeDefs.set(key, def);
    } else if (source === 'remote') {
      remoteInstalledNodeDefs.set(key, def);
    } else {
      // A copy of a built-in nobody recorded as the project's own (a stale download in a fresh clone,
      // say) wins only with a strictly higher version, like a recorded official copy. A version that
      // does not compare cleanly keeps the file authored.
      const builtin = source === 'local' ? undefined : builtins.get(key);
      const cmp = builtin ? compareSemVer(def.metadata.version, builtin.metadata.version) : null;
      if (builtin && cmp !== null && cmp <= 0) {
        const mine = def.metadata.version;
        const theirs = builtin.metadata.version;
        const what = cmp < 0 ? 'an older copy' : 'a copy at the same version';
        const file = fileOf.get(key)!;
        warnings.push({
          file,
          message: `${file} is ${what} of the built-in type ${key} (${mine} ${cmp < 0 ? '<' : '='} ${theirs}), so the built-in is used. Raise its version to use your copy.`,
        });
      } else {
        nodeDefs.set(key, def);
      }
    }
  }

  return { nodeDefs, remoteInstalledNodeDefs, remoteOfficialNodeDefs, errors, warnings };
}
