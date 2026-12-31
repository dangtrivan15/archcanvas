import type { Resolver } from '../graph/jobs';
import type { FileSystem } from '@/platform/fileSystem';
import type { NodeDef } from '@/types/nodeDefSchema';
import { parseNodeDef } from './validator';
import { LOCKFILE_PATH, parseLockfile, saveLockfile, type LockfileData } from './lockfile';
import { NODEDEFS_DIR } from './loader';
import { fetchNodeDefDetail, nodeDefYaml, type RemoteNodeDefDetail, type RemoteNodeDefRef } from './remoteRegistry';
import { PROJECT_FOLDER } from '@/core/projectFolder';

export const REGISTRY_KEY = /^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/;

function keyOf({ namespace, name }: { namespace: string; name: string }): string {
  return `${namespace}/${name}`;
}

export function missingJobInstalls(def: NodeDef, registry: Resolver, isOfficial: boolean) {
  const own = def.metadata.namespace + '/';
  return [...new Set(def.spec.implements)].filter(job => !registry.resolve(job)).map(job => ({
    key: job,
    command: `archcanvas install ${job}${!isOfficial && job.startsWith(own) ? ' --include-community' : ''}`,
  }));
}

function checkKey(summary: RemoteNodeDefRef) {
  if (!REGISTRY_KEY.test(keyOf(summary))) throw new Error(`Invalid NodeDef identifier: ${keyOf(summary)}`);
}

// Startup hydration and a manual install can finish together. Only serialize the
// read-modify-write step so concurrent downloads keep both lockfile entries.
const pendingWrites = new WeakMap<FileSystem, Promise<void>>();

/** Share the registry detail with callers that already fetched it to check official status. */
export async function installNodeDefDetail(
  fs: FileSystem,
  summary: RemoteNodeDefRef,
  detail: RemoteNodeDefDetail,
  officialOnly = false,
): Promise<NodeDef> {
  checkKey(summary);
  const key = keyOf(summary);
  const version = summary.latestVer;
  const source = detail.nodedef.isOfficial === true ? 'remote-official' : 'remote';
  if ((officialOnly || summary.isOfficial) && source !== 'remote-official') {
    throw new Error(`Registry did not verify ${key} as official`);
  }
  const yaml = nodeDefYaml(detail);
  const parsed = parseNodeDef(yaml);
  if ('error' in parsed) throw new Error(`Invalid NodeDef from registry: ${parsed.error}`);
  const { metadata } = parsed.nodeDef;
  if (keyOf(detail.nodedef) !== key || keyOf(metadata) !== key ||
      detail.version.version !== version || metadata.version !== version) {
    throw new Error(`Registry response does not match ${key}@${version}`);
  }

  const previous = pendingWrites.get(fs) ?? Promise.resolve();
  const write = previous.then(() => writeDefinition(fs, metadata, yaml, source));
  pendingWrites.set(fs, write.catch(() => {}));
  await write;
  return parsed.nodeDef;
}

async function writeDefinition(
  fs: FileSystem,
  metadata: NodeDef['metadata'],
  yaml: string,
  source: 'remote' | 'remote-official',
): Promise<void> {
  const key = keyOf(metadata);
  const path = `${NODEDEFS_DIR}/${metadata.namespace}-${metadata.name}.yaml`;
  const lock: LockfileData | null = await fs.exists(LOCKFILE_PATH)
    ? parseLockfile(await fs.readFile(LOCKFILE_PATH))
    : { lockfileVersion: 1, resolvedAt: new Date().toISOString(), entries: {} };
  if (!lock || lock.lockfileVersion !== 1) throw new Error(`Cannot update invalid lockfile ${LOCKFILE_PATH}`);
  const entry = lock.entries[key];
  if (entry?.source === 'local') throw new Error(`A project definition already exists for ${key}`);

  const previous = await fs.exists(path) ? await fs.readFile(path) : undefined;
  if (previous !== undefined) {
    // Two different keys may share a filename when their parts contain hyphens.
    const prior = parseNodeDef(previous);
    if (!entry || entry.source === 'builtin' || 'error' in prior ||
        keyOf(prior.nodeDef.metadata) !== key || prior.nodeDef.metadata.version !== entry.version) {
      throw new Error(`Cannot replace existing definition at ${path}`);
    }
  } else if (await fs.exists(NODEDEFS_DIR)) {
    // An authored file can have any name and may predate the lockfile.
    const managed = new Set(Object.entries(lock.entries)
      .filter(([, item]) => item.source === 'remote' || item.source === 'remote-official')
      .map(([installed]) => installed.replace('/', '-') + '.yaml'));
    for (const file of await fs.listFiles(NODEDEFS_DIR)) {
      if (managed.has(file)) continue;
      if (!/\.ya?ml$/.test(file)) continue;
      const prior = parseNodeDef(await fs.readFile(`${NODEDEFS_DIR}/${file}`));
      if ('nodeDef' in prior && keyOf(prior.nodeDef.metadata) === key) {
        throw new Error(`A project definition already exists for ${key} in ${file}`);
      }
    }
  }

  await fs.mkdir(PROJECT_FOLDER);
  await fs.mkdir(NODEDEFS_DIR);
  await fs.writeFile(path, yaml);
  try {
    await saveLockfile(fs, {
      ...lock,
      resolvedAt: new Date().toISOString(),
      entries: { ...lock.entries, [key]: { version: metadata.version, source } },
    });
  } catch (error) {
    if (previous === undefined) await fs.deleteFile(path);
    else await fs.writeFile(path, previous);
    throw error;
  }
}

export async function downloadAndInstallNodeDef(
  fs: FileSystem,
  summary: RemoteNodeDefRef,
  source?: 'remote' | 'remote-official',
  signal?: AbortSignal,
): Promise<void> {
  checkKey(summary);
  const detail = await fetchNodeDefDetail(summary.namespace, summary.name, summary.latestVer, signal);
  await installNodeDefDetail(fs, summary, detail, source === 'remote-official');
}
