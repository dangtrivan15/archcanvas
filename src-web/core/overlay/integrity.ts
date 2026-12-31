import type { EnforcedBy } from '@/types';
import type { ResolvedView } from '@/storage/extendsResolver';
import { ownerAt, type PathOwner } from '@/storage/patch';
import { integrityFinding, type FindingLocation } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import { PathEscapeError } from '@/platform/pathGuard';
import { edgeKeyOf, formatAddress, isUnsafeId } from './address';
import type { ProjectIndex } from './projectIndex';
import type { ZoneTree } from './zones';

/**
 * Resolves `.` and `..` purely, without touching a FileSystem. Returns null for
 * an absolute path or one that climbs above the root. Leading `./` and a
 * trailing `/` are dropped; the root itself is '.'.
 */
export function normalizeRepoPath(p: string): string | null {
  if (p.startsWith('/') || p.startsWith('\\') || /^[a-zA-Z]:/.test(p)) return null;
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.length === 0 ? '.' : out.join('/');
}

const URL_RE = /^https?:\/\//i;

type MissingRule = 'coderef-missing' | 'decision-missing';

/** The finding for a repo path that is outside the root or absent; null when it is fine. */
async function pathFinding(
  path: string,
  kind: string,
  missingRule: MissingRule,
  loc: FindingLocation,
  exists: (normalized: string) => Promise<boolean>,
): Promise<ValidationFinding | null> {
  const norm = normalizeRepoPath(path);
  if (norm === null) {
    return integrityFinding('coderef-outside-root', 'warning', `${kind} '${path}' is absolute or escapes the repository root`, loc);
  }
  if (!(await exists(norm))) {
    return integrityFinding(missingRule, 'warning', `${kind} '${path}' does not exist`, loc);
  }
  return null;
}

/**
 * Content-level integrity over a resolved view. In an extending project only
 * what `self` added, replaced or enriched is reported; with no `extends`
 * everything is `self`'s. A path is checked in the opened project's own folder,
 * and in an extending project only when `self` wrote it, entry by entry for
 * lists a patch appended to. Findings carry the canvas file; `validateProject`
 * maps it to the file to fix. With `existsUnder`, only a path inside that folder is
 * asked of the file system: one outside it is taken as present, since the file
 * system was never given it. A path outside the root is reported either way.
 */
export async function checkIntegrity(
  view: ResolvedView,
  index: ProjectIndex,
  tree: ZoneTree,
  existsUnder?: string,
): Promise<ValidationFinding[]> {
  const findings: ValidationFinding[] = [];
  const extending = view.chain.length > 1;
  // The chain ends with the opened project.
  const own = view.chain[view.chain.length - 1];
  const zoneAddresses = new Set([...tree.byPath.values()].map((z) => z.address));

  /**
   * `owner` is the project that wrote the value, if known. In an extending project a path
   * a base wrote is not checked: a base is read from a copy that holds no code files.
   */
  async function checkPath(
    path: string,
    kind: string,
    missingRule: MissingRule,
    loc: FindingLocation,
    owner: string | undefined,
  ): Promise<void> {
    if (extending && owner !== view.self) return;
    const f = await pathFinding(path, kind, missingRule, loc, async (n) => {
      if (existsUnder !== undefined && n !== existsUnder && !n.startsWith(`${existsUnder}/`)) return true;
      try {
        return await own.fs.exists(n);
      } catch (err) {
        // A path the filesystem refuses (e.g. a backslash) names no file.
        if (!(err instanceof PathEscapeError)) throw err;
        return false;
      }
    });
    if (f) findings.push(f);
  }

  const checkEnforcers = async (
    list: EnforcedBy[],
    where: string,
    loc: FindingLocation,
    owner: PathOwner | undefined,
  ) => {
    for (const [i, eb] of list.entries()) {
      if (eb.decision !== undefined && !URL_RE.test(eb.decision)) {
        await checkPath(eb.decision, `Decision path (${where})`, 'decision-missing', loc, ownerAt(owner, i));
      }
      if (eb.node !== undefined && !index.nodes.has(eb.node)) {
        findings.push(
          integrityFinding('enforcer-node-unresolved', 'warning', `enforcedBy node '${eb.node}' (${where}) is not a node in this project`, loc),
        );
      }
    }
  };

  for (const entry of index.canvases.values()) {
    const canvas = entry.loaded.data;
    const prov = view.provenance.get(entry.name);
    const selfOwns = (t: { project: string } | undefined) => (t ? t.project === view.self : !extending);
    const seen = new Set<string>();

    for (const node of canvas.nodes ?? []) {
      const touch = prov?.nodes.get(node.id);
      const duplicate = seen.has(node.id);
      seen.add(node.id);
      if (!selfOwns(touch)) continue;
      const address = formatAddress({ canvas: entry.name, node: node.id });
      const owners = prov?.pathFields.get(node.id);
      const here: FindingLocation = { file: entry.filePath, canvasId: entry.name, address };

      if (duplicate) {
        findings.push(
          integrityFinding('node-id-duplicate', 'error', `Node id '${node.id}' is used more than once in canvas '${entry.name}'`, here),
        );
      }
      if (isUnsafeId(node.id)) {
        const what = zoneAddresses.has(address) ? 'Zone id' : 'Node id';
        findings.push(
          integrityFinding(
            'address-unsafe-id',
            'warning',
            `${what} '${node.id}' contains ':', '/', '@' or whitespace and cannot be addressed reliably`,
            here,
          ),
        );
      }

      // The schema makes codeRefs a list; the guard keeps any other value from aborting the whole check.
      if (Array.isArray(node.codeRefs)) {
        const owner = owners?.get('codeRefs');
        for (const [i, ref] of node.codeRefs.entries()) {
          await checkPath(ref, 'codeRef', 'coderef-missing', here, ownerAt(owner, i));
        }
      }

      // A job belongs to the project that wrote it, entry by entry after an append. Its codeRefs
      // are checked only when that is self, and a duplicate name only when self wrote one of the jobs.
      if ('jobs' in node && Array.isArray(node.jobs)) {
        const jobs = node.jobs;
        const jobOwners = owners?.get('jobs');
        const ownsJob = (j: number) => !extending || ownerAt(jobOwners, j) === view.self;
        const ownsName = (name: string) => jobs.some((other, k) => other.name === name && ownsJob(k));
        const names = new Set<string>();
        const reported = new Set<string>();
        for (const [j, job] of jobs.entries()) {
          if (names.has(job.name) && !reported.has(job.name) && ownsName(job.name)) {
            reported.add(job.name);
            findings.push(
              integrityFinding(
                'job-name-duplicate',
                'error',
                `Node '${node.id}' has more than one job named '${job.name}' in canvas '${entry.name}'`,
                here,
              ),
            );
          }
          names.add(job.name);
          if (Array.isArray(job.codeRefs)) {
            for (const ref of job.codeRefs) {
              await checkPath(ref, 'codeRef', 'coderef-missing', here, ownerAt(jobOwners, j));
            }
          }
        }
      }

      // By id: a nested zone's path ('outer/inner') is not its id. The address check skips a duplicate id.
      const zone = tree.byId.get(node.id);
      if (zone && zone.address === address) {
        const where = `zone '${zone.path}'`;
        if (zone.decision !== undefined && !URL_RE.test(zone.decision)) {
          // A scalar has one owner, which every index reads.
          const owner = ownerAt(owners?.get('decision'), 0);
          await checkPath(zone.decision, `Decision path (${where})`, 'decision-missing', here, owner);
        }
        await checkEnforcers(zone.enforcedBy, where, here, owners?.get('enforcedBy'));
      }
    }

    for (const e of canvas.entities ?? []) {
      const touch = prov?.entities.get(e.name);
      if (!selfOwns(touch)) continue;
      const owner = prov?.entityPathFields.get(e.name);
      for (const [i, ref] of (e.codeRefs ?? []).entries()) {
        await checkPath(
          ref,
          `codeRef on entity '${e.name}'`,
          'coderef-missing',
          { file: entry.filePath, canvasId: entry.name },
          ownerAt(owner, i),
        );
      }
    }

    // Canvas-level codeRefs: each entry is checked when self wrote it (all of them, without extends).
    const rootOwner = prov?.rootPathFields.get('codeRefs');
    for (const [i, ref] of (canvas.codeRefs ?? []).entries()) {
      if ((ownerAt(rootOwner, i) ?? (extending ? undefined : view.self)) !== view.self) continue;
      await checkPath(
        ref,
        'codeRef',
        'coderef-missing',
        { file: entry.filePath, canvasId: entry.name },
        view.self,
      );
    }
  }

  for (const e of index.edges) {
    const entry = index.canvases.get(e.canvas);
    if (!entry) continue;
    const { from, to } = e.edge;
    const key = edgeKeyOf(from, to);
    const touch = view.provenance.get(e.canvas)?.edges.get(key);
    if (touch ? touch.project !== view.self : extending) continue;
    const label = `Edge '${from.node}' -> '${to.node}' in canvas '${e.canvas}'`;
    const survivor = e.from ?? e.to ?? undefined;
    const edgeKey = edgeKeyOf(
      { ...from, node: e.from ?? formatAddress({ canvas: e.canvas, node: from.node }) },
      { ...to, node: e.to ?? formatAddress({ canvas: e.canvas, node: to.node }) },
    );
    for (const [side, resolved] of [
      [from.node, e.from],
      [to.node, e.to],
    ] as const) {
      if (resolved === null && !side.startsWith('@')) {
        findings.push(
          integrityFinding('edge-endpoint-missing', 'error', `${label}: endpoint '${side}' names no node`, {
            file: entry.filePath,
            canvasId: e.canvas,
            address: survivor,
            edgeKey,
          }),
        );
      }
    }
    if (e.edge.enforcedBy) {
      const owner = view.provenance.get(e.canvas)?.edgePathFields.get(key);
      await checkEnforcers(
        e.edge.enforcedBy,
        `edge '${from.node}' -> '${to.node}'`,
        { file: entry.filePath, canvasId: e.canvas, address: survivor, edgeKey },
        owner,
      );
    }
  }

  return findings;
}
