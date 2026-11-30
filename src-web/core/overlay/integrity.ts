import type { FileSystem } from '@/platform/fileSystem';
import type { LoadedDeployment } from '@/storage/deploymentLoader';
import type { EnforcedBy } from '@/types/deploymentSchema';
import { nodeDefLayer } from '@/types/nodeDefSchema';
import type { NodeDefRegistry } from '@/core/registry/core';
import { integrityFinding, type FindingLocation } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import { edgeKeyOf, formatAddress, isUnsafeId } from './address';
import type { ProjectIndex } from './projectIndex';
import type { ZoneTree } from './zones';

export interface IntegrityInput {
  index: ProjectIndex;
  deployments: { loaded: LoadedDeployment; tree: ZoneTree }[];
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

export async function checkIntegrity(input: IntegrityInput): Promise<ValidationFinding[]> {
  const { index, deployments, registry, fs } = input;
  const findings: ValidationFinding[] = [];

  /** Reports a repo path that is outside the root or missing; `missing` names the rule for absent files. */
  async function checkPath(
    path: string,
    kind: string,
    missingRule: 'coderef-missing' | 'decision-missing',
    loc: FindingLocation,
  ): Promise<void> {
    const norm = normalizeRepoPath(path);
    if (norm === null) {
      findings.push(
        integrityFinding('coderef-outside-root', 'warning', `${kind} '${path}' is absolute or escapes the repository root`, loc),
      );
      return;
    }
    if (!(await fs.exists(norm))) {
      findings.push(integrityFinding(missingRule, 'warning', `${kind} '${path}' does not exist`, loc));
    }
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

      // A ref node may carry a stray `type` (loose schema); only the `ref` key tells the kinds apart.
      if (!('ref' in node) && node.type) {
        const def = registry.resolve(node.type);
        if (def && nodeDefLayer(def) === 'deployment') {
          findings.push(
            integrityFinding(
              'node-type-wrong-layer',
              'warning',
              `Node '${node.id}' has type '${node.type}', which belongs on the deployment layer; use a zone instead`,
              loc,
            ),
          );
        }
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
      if (zone.type !== undefined) {
        const def = registry.resolve(zone.type);
        if (!def) {
          findings.push(
            integrityFinding('zone-type-wrong-layer', 'warning', `${where} has type '${zone.type}', which does not resolve to any NodeDef (unknown type)`, loc),
          );
        } else if (nodeDefLayer(def) !== 'deployment') {
          findings.push(
            integrityFinding('zone-type-wrong-layer', 'warning', `${where} has type '${zone.type}', which is a logical-layer type, not a deployment type`, loc),
          );
        }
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
