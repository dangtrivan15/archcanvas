import type { FileSystem } from '@/platform/fileSystem';
import type { LoadedDeployment } from '@/storage/deploymentLoader';
import type { EnforcedBy } from '@/types/deploymentSchema';
import type { NodeDefRegistry } from '@/core/registry/core';
import type { ResolvedView } from '@/storage/extendsResolver';
import { MAIN_CANVAS_FILE } from '@/storage/fileResolver';
import { parse as parseYaml } from 'yaml';
import { integrityFinding, type FindingLocation } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import { edgeKeyOf, formatAddress, isUnsafeId } from './address';
import type { ProjectIndex } from './projectIndex';
import type { DeploymentZoneTree, ZoneTree } from './zones';

export interface IntegrityInput {
  index: ProjectIndex;
  deployments: { loaded: LoadedDeployment; tree: DeploymentZoneTree }[];
  registry: NodeDefRegistry;
  fs: FileSystem;
}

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

export async function checkIntegrity(input: IntegrityInput): Promise<ValidationFinding[]> {
  const { index, deployments, fs } = input;
  const findings: ValidationFinding[] = [];

  /** Reports a repo path that is outside the root or missing; `missing` names the rule for absent files. */
  async function checkPath(path: string, kind: string, missingRule: MissingRule, loc: FindingLocation): Promise<void> {
    const f = await pathFinding(path, kind, missingRule, loc, (n) => fs.exists(n));
    if (f) findings.push(f);
  }

  for (const entry of index.canvases.values()) {
    const canvas = entry.loaded.data;
    const base = { file: entry.filePath, canvasId: entry.name };

    for (const ref of canvas.codeRefs ?? []) {
      await checkPath(ref, 'codeRef', 'coderef-missing', base);
    }

    const seen = new Set<string>();
    for (const node of canvas.nodes ?? []) {
      const address = formatAddress({ canvas: entry.name, node: node.id });
      const loc = { ...base, address };

      if (seen.has(node.id)) {
        findings.push(
          integrityFinding('node-id-duplicate', 'error', `Node id '${node.id}' is used more than once in canvas '${entry.name}'`, loc),
        );
      }
      seen.add(node.id);

      if (isUnsafeId(node.id)) {
        findings.push(
          integrityFinding(
            'address-unsafe-id',
            'warning',
            `Node id '${node.id}' contains ':', '/', '@' or whitespace and cannot be addressed reliably`,
            loc,
          ),
        );
      }

      if ('codeRefs' in node) {
        for (const ref of node.codeRefs ?? []) {
          await checkPath(ref, 'codeRef', 'coderef-missing', loc);
        }
      }
    }

    for (const entity of canvas.entities ?? []) {
      for (const ref of entity.codeRefs ?? []) {
        await checkPath(ref, `codeRef on entity '${entity.name}'`, 'coderef-missing', base);
      }
    }
  }

  // A canvas's edges are reported after all canvases' nodes so each group stays in canvas order.
  for (const e of index.edges) {
    const entry = index.canvases.get(e.canvas);
    if (!entry) continue;
    const { from, to } = e.edge;
    const label = `Edge '${from.node}' -> '${to.node}' in canvas '${e.canvas}'`;
    const survivor = e.from ?? e.to ?? undefined;
    const edgeKey = edgeKeyOf(
      e.from ?? formatAddress({ canvas: e.canvas, node: from.node }),
      from.port,
      e.to ?? formatAddress({ canvas: e.canvas, node: to.node }),
      to.port,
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
  }

  for (const { loaded, tree } of deployments) {
    const loc = { deployment: loaded.name, file: loaded.filePath };

    const checkEnforcers = async (list: EnforcedBy[], where: string) => {
      for (const eb of list) {
        if (eb.decision !== undefined && !URL_RE.test(eb.decision)) {
          await checkPath(eb.decision, `Decision path (${where})`, 'decision-missing', loc);
        }
        if (eb.node !== undefined && !index.nodes.has(eb.node)) {
          findings.push(
            integrityFinding('enforcer-node-unresolved', 'warning', `enforcedBy node '${eb.node}' (${where}) is not a node in this project`, loc),
          );
        }
      }
    };

    for (const zone of tree.byPath.values()) {
      const where = `zone '${zone.path}'`;
      if (isUnsafeId(zone.id)) {
        findings.push(
          integrityFinding('address-unsafe-id', 'warning', `Zone id '${zone.id}' contains ':', '/', '@' or whitespace`, loc),
        );
      }
      if (zone.decision !== undefined && !URL_RE.test(zone.decision)) {
        await checkPath(zone.decision, `Decision path (${where})`, 'decision-missing', loc);
      }
      await checkEnforcers(zone.enforcedBy, where);
    }

    for (const crossing of loaded.data.crossings ?? []) {
      await checkEnforcers(crossing.enforcedBy, 'crossing');
    }
  }

  return findings;
}

/** Maps each canvas file to the file in `self` that patches it, walking the patch tree from main. */
export async function selfPatchFiles(view: ResolvedView): Promise<Map<string, string>> {
  const out = new Map<string, string>([[MAIN_CANVAS_FILE, MAIN_CANVAS_FILE]]);
  const selfFs = view.chain[view.chain.length - 1].fs;
  const walk = async (canvasFile: string, patchFile: string, seen: Set<string>): Promise<void> => {
    if (seen.has(patchFile)) return;
    seen.add(patchFile);
    const resolved = view.project.byFile.get(canvasFile)?.data;
    let patch: unknown;
    try {
      patch = parseYaml(await selfFs.readFile(patchFile));
    } catch {
      return;
    }
    const entries = (patch as { nodes?: unknown } | null)?.nodes;
    if (!Array.isArray(entries)) return;
    for (const e of entries as { id?: unknown; ref?: unknown }[]) {
      if (typeof e?.id !== 'string' || typeof e.ref !== 'string') continue;
      const target = (resolved?.nodes ?? []).find((n) => n.id === e.id);
      if (!target || !('ref' in target) || !target.ref) continue;
      const targetFile = `.archcanvas/${target.ref}`;
      if (out.has(targetFile)) continue;
      out.set(targetFile, `.archcanvas/${e.ref}`);
      await walk(targetFile, `.archcanvas/${e.ref}`, seen);
    }
  };
  await walk(MAIN_CANVAS_FILE, MAIN_CANVAS_FILE, new Set());
  return out;
}

/**
 * Content-level integrity over a resolved view. In an extending project only
 * what `self` added, replaced or enriched is reported; with no `extends`
 * everything is `self`'s. A path is checked in the folder of the project that
 * wrote it (spec rule 7).
 */
export async function checkIntegrityResolved(
  view: ResolvedView,
  index: ProjectIndex,
  tree: ZoneTree,
  /** `selfPatchFiles(view)` when the caller already has it. */
  precomputed?: Map<string, string>,
): Promise<ValidationFinding[]> {
  const findings: ValidationFinding[] = [];
  const extending = view.chain.length > 1;
  const handles = new Map(view.chain.map((h, i) => [h.name, i]));
  const patchFiles = extending ? (precomputed ?? (await selfPatchFiles(view))) : new Map<string, string>();
  const zoneAddresses = new Set([...tree.byPath.values()].map((z) => z.address));

  /** The file to fix: self's patch when self wrote the value, else the canvas file. */
  const fileFor = (canvasFile: string, owner: string): string =>
    extending && owner === view.self ? (patchFiles.get(canvasFile) ?? canvasFile) : canvasFile;

  /** `owner` is the project that wrote the value; undefined = a lower layer, so any project below `touched` may hold the file. */
  async function checkPath(
    path: string,
    kind: string,
    missingRule: MissingRule,
    loc: FindingLocation,
    owner: string | undefined,
    touched: string,
  ): Promise<void> {
    const upto = handles.get(owner ?? touched) ?? view.chain.length - 1;
    const candidates = owner !== undefined ? [view.chain[upto]] : view.chain.slice(0, upto + 1).reverse();
    const f = await pathFinding(path, kind, missingRule, loc, async (n) => {
      for (const h of candidates) if (await h.fs.exists(n)) return true;
      return false;
    });
    if (f) findings.push(f);
  }

  const checkEnforcers = async (
    list: EnforcedBy[],
    where: string,
    loc: FindingLocation,
    owner: string | undefined,
    touched: string,
  ) => {
    for (const eb of list) {
      if (eb.decision !== undefined && !URL_RE.test(eb.decision)) {
        await checkPath(eb.decision, `Decision path (${where})`, 'decision-missing', loc, owner, touched);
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
      const touched = touch?.project ?? view.self;
      const address = formatAddress({ canvas: entry.name, node: node.id });
      const owners = prov?.pathFields.get(node.id);
      const loc = (owner: string | undefined): FindingLocation => ({
        file: fileFor(entry.filePath, owner ?? touched),
        canvasId: entry.name,
        address,
      });
      const here = { file: fileFor(entry.filePath, touched), canvasId: entry.name, address };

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

      if ('codeRefs' in node) {
        const owner = owners?.get('codeRefs');
        for (const ref of node.codeRefs ?? []) {
          await checkPath(ref, 'codeRef', 'coderef-missing', loc(owner), owner, touched);
        }
      }

      const zone = tree.byPath.get(node.id);
      if (zone && zone.address === address) {
        const where = `zone '${zone.path}'`;
        if (zone.decision !== undefined && !URL_RE.test(zone.decision)) {
          const owner = owners?.get('decision');
          await checkPath(zone.decision, `Decision path (${where})`, 'decision-missing', loc(owner), owner, touched);
        }
        const owner = owners?.get('enforcedBy');
        await checkEnforcers(zone.enforcedBy, where, loc(owner), owner, touched);
      }
    }

    for (const e of canvas.entities ?? []) {
      const touch = prov?.entities.get(e.name);
      if (!selfOwns(touch)) continue;
      const touched = touch?.project ?? view.self;
      for (const ref of e.codeRefs ?? []) {
        await checkPath(
          ref,
          `codeRef on entity '${e.name}'`,
          'coderef-missing',
          { file: fileFor(entry.filePath, touched), canvasId: entry.name },
          undefined,
          touched,
        );
      }
    }

    // Canvas-level codeRefs: checked when self wrote them (always, without extends).
    const rootOwner = prov?.rootPathFields.get('codeRefs') ?? (extending ? undefined : view.self);
    if (rootOwner === view.self) {
      for (const ref of canvas.codeRefs ?? []) {
        await checkPath(
          ref,
          'codeRef',
          'coderef-missing',
          { file: fileFor(entry.filePath, view.self), canvasId: entry.name },
          view.self,
          view.self,
        );
      }
    }
  }

  for (const e of index.edges) {
    const entry = index.canvases.get(e.canvas);
    if (!entry) continue;
    const { from, to } = e.edge;
    const key = edgeKeyOf(from.node, from.port, to.node, to.port);
    const touch = view.provenance.get(e.canvas)?.edges.get(key);
    if (touch ? touch.project !== view.self : extending) continue;
    const touched = touch?.project ?? view.self;
    const label = `Edge '${from.node}' -> '${to.node}' in canvas '${e.canvas}'`;
    const survivor = e.from ?? e.to ?? undefined;
    const edgeKey = edgeKeyOf(
      e.from ?? formatAddress({ canvas: e.canvas, node: from.node }),
      from.port,
      e.to ?? formatAddress({ canvas: e.canvas, node: to.node }),
      to.port,
    );
    for (const [side, resolved] of [
      [from.node, e.from],
      [to.node, e.to],
    ] as const) {
      if (resolved === null && !side.startsWith('@')) {
        findings.push(
          integrityFinding('edge-endpoint-missing', 'error', `${label}: endpoint '${side}' names no node`, {
            file: fileFor(entry.filePath, touched),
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
        { file: fileFor(entry.filePath, owner ?? touched), canvasId: e.canvas, address: survivor, edgeKey },
        owner,
        touched,
      );
    }
  }

  return findings;
}
