import type { NodeDefRegistry } from '@/core/registry/core';
import type { LoadIssue } from '@/storage/fileResolver';
import { MAIN_CANVAS_FILE } from '@/storage/fileResolver';
import type { ResolvedView } from '@/storage/extendsResolver';
import type { Touch } from '@/storage/patch';
import { firstLine } from '@/storage/errorText';
import { validateCanvas } from '@/core/graph/validation';
import type { EngineWarning } from '@/core/graph/types';
import { validateArchitecture, SEVERITY_ORDER, emptySummary } from '@/core/validation/engine';
import { trustCrossingFindingsResolved } from '@/core/validation/trustCrossingRule';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { Severity, Summary, ValidationFinding } from '@/core/validation/types';
import { formatAddress, edgeKeyOf } from './address';
import { buildProjectIndex, type ProjectIndex } from './projectIndex';
import { buildZoneTree, type ZoneTree } from './zones';
import { resolvePlacements, type Placement } from './placement';
import { deriveCrossingsResolved, type Crossing } from './crossings';
import { checkAccessRulesResolved } from './accessRules';
import { checkLinks, type LinkCheckOptions, type LinkResult } from './links';
import { checkIntegrityResolved, selfPatchFiles } from './integrity';

export interface ProjectModel {
  view: ResolvedView;
  index: ProjectIndex;
  tree: ZoneTree;
  placements: Map<string, Placement>;
  crossings: Crossing[];
  /** Installation-level: zone, placement, crossing, trust-crossing and access-rule findings over the full view. */
  trustFindings: ValidationFinding[];
  /** Load and patch issues from every project in the chain. */
  loadIssues: LoadIssue[];
}

export interface ProjectValidation {
  findings: ValidationFinding[];
  summary: Summary;
  links: LinkResult[];
}

/** Builds the trust pipeline over one resolved view. Never throws; every problem is a finding. */
export function buildProjectModel(view: ResolvedView, registry: NodeDefRegistry): ProjectModel {
  const index = buildProjectIndex(view.project);
  const file = MAIN_CANVAS_FILE;
  const { tree, findings: zoneFindings } = buildZoneTree(index, view.project.root.data, file);
  const { placements, findings: placementFindings } = resolvePlacements(index, tree);
  const { crossings, findings: crossingFindings } = deriveCrossingsResolved(index, tree, placements, registry, file);
  const trustFindings = [
    ...zoneFindings,
    ...placementFindings,
    ...crossingFindings,
    ...trustCrossingFindingsResolved(crossings, tree, file),
    ...checkAccessRulesResolved(index, tree, placements, file),
  ];
  return { view, index, tree, placements, crossings, trustFindings, loadIssues: view.issues };
}

/** Maps an engine warning code to its kebab-case rule id. */
export function engineWarningId(code: EngineWarning['code']): string {
  switch (code) {
    case 'UNKNOWN_NODE_TYPE': return 'unknown-node-type';
    case 'INVALID_ARG': return 'invalid-arg';
    case 'UNKNOWN_PORT': return 'unknown-port';
    case 'INVALID_PORT_DIRECTION': return 'invalid-port-direction';
    case 'ENTITY_UNREFERENCED': return 'entity-unreferenced';
    case 'VERSION_MISMATCH': return 'version-mismatch';
  }
}

function engineWarningMessage(w: EngineWarning): string {
  switch (w.code) {
    case 'UNKNOWN_NODE_TYPE':
      return `Node type '${w.type}' is not in the registry`;
    case 'INVALID_ARG':
      return `Node '${w.nodeId}' has an invalid argument '${w.arg}': ${w.reason}`;
    case 'UNKNOWN_PORT':
      return `Node '${w.nodeId}' uses a port '${w.port}' that its type does not declare`;
    case 'INVALID_PORT_DIRECTION':
      return `Port '${w.port}' on node '${w.nodeId}' is used in the wrong direction (expected ${w.expected})`;
    case 'ENTITY_UNREFERENCED':
      return `Entity '${w.name}' is not referenced by any node`;
    case 'VERSION_MISMATCH':
      return `Node '${w.nodeId}' requires ${w.type} ${w.constraint}, but the registry has ${w.actual}`;
  }
}

function nodeIdOf(w: EngineWarning): string | undefined {
  return 'nodeId' in w ? w.nodeId : undefined;
}

const CANVAS_FILE = /^\.archcanvas\/([^/]+)\.ya?ml$/;

function dedupeAndSort(findings: ValidationFinding[]): ValidationFinding[] {
  const seen = new Set<string>();
  const out: ValidationFinding[] = [];
  for (const f of findings) {
    // File and edge are part of the identity: the same message can name two files or two port-distinct edges.
    const key = [f.ruleId, f.file ?? '', f.address ?? '', f.edgeKey ?? '', f.message].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  // Array.prototype.sort is stable, so same-severity findings keep collection order.
  return out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

const selfTouched = (t: Touch | undefined, self: string) => t?.project === self;

export async function validateProject(
  model: ProjectModel,
  opts: {
    registry: NodeDefRegistry;
    /** `chain` is the resolved view's: pass `model.view.chain`. */
    links: LinkCheckOptions;
    nodeDefIssues?: { file: string; message: string }[];
  },
): Promise<ProjectValidation> {
  const { view, index } = model;
  const { self } = view;
  /** Without `extends` every canvas is self's, so nothing is filtered. */
  const extending = view.chain.length > 1;
  const all: ValidationFinding[] = [];
  const patchFiles = extending ? await selfPatchFiles(view) : new Map<string, string>();

  // 1. Load and patch issues; a base's carry its project name.
  for (const issue of model.loadIssues) {
    const m = CANVAS_FILE.exec(issue.file);
    const fromBase = issue.project !== undefined && issue.project !== self;
    all.push(
      integrityFinding(issue.code, 'error', fromBase ? `Base project '${issue.project}': ${issue.message}` : issue.message, {
        canvasId: m ? m[1] : undefined,
        file: issue.file,
        address: issue.address,
      }),
    );
  }

  // 2. NodeDef issues.
  for (const issue of opts.nodeDefIssues ?? []) {
    // The 'Invalid YAML' / 'Schema validation failed' prefix sits on the first line, so it survives.
    const message = firstLine(issue.message);
    const code = message.startsWith('Invalid YAML') ? 'file-unparseable' : 'file-invalid';
    all.push(integrityFinding(code, 'error', message, { file: `.archcanvas/nodedefs/${issue.file}` }));
  }

  // 3. Per canvas, content-level: only what self introduced or changed.
  for (const entry of index.canvases.values()) {
    const { name, filePath } = entry;
    const canvas = entry.loaded.data;
    const prov = view.provenance.get(name);
    const mine = (id: string | undefined) => !extending || (id !== undefined && selfTouched(prov?.nodes.get(id), self));
    const touches = [...(prov?.nodes.values() ?? [])];
    const owned = !extending || (touches.length > 0 && touches.every((t) => t.project === self && t.origin === 'added'));
    const selfTypes = new Set(
      (canvas.nodes ?? []).filter((n) => mine(n.id) && 'type' in n).map((n) => (n as { type: string }).type),
    );

    const fileOut = patchFiles.get(filePath) ?? filePath;
    /** Edges self wrote or changed; engine warnings and cycles that come from them are self's. */
    const mineEdges = (canvas.edges ?? []).filter(
      (e) => !extending || selfTouched(prov?.edges.get(edgeKeyOf(e.from.node, e.from.port, e.to.node, e.to.port)), self),
    );
    const mineEnds = new Set(mineEdges.flatMap((e) => [`${e.from.node}#${e.from.port ?? ''}`, `${e.to.node}#${e.to.port ?? ''}`]));

    const report = validateArchitecture(canvas, opts.registry, { canvasId: name });
    for (const f of report.findings) {
      const related = f.relatedNodeIds ?? [];
      const hit =
        owned ||
        mine(f.nodeId) ||
        related.some((id) => mine(id)) ||
        (related.length > 1 && mineEdges.some((e) => related.includes(e.from.node) && related.includes(e.to.node)));
      if (!hit) continue;
      all.push({
        ...f,
        file: fileOut,
        ...(f.nodeId !== undefined ? { address: formatAddress({ canvas: name, node: f.nodeId }) } : {}),
      });
    }
    for (const w of validateCanvas(canvas, opts.registry)) {
      const nodeId = nodeIdOf(w);
      const edgeEnd = w.code === 'UNKNOWN_PORT' || w.code === 'INVALID_PORT_DIRECTION';
      const keep =
        !extending ||
        (w.code === 'UNKNOWN_NODE_TYPE'
          ? selfTypes.has(w.type)
          : w.code === 'ENTITY_UNREFERENCED'
            ? selfTouched(prov?.entities.get(w.name), self)
            : mine(nodeId) || (edgeEnd && mineEnds.has(`${nodeId}#${w.port}`)));
      if (!keep) continue;
      all.push(
        integrityFinding(engineWarningId(w.code), 'warning', engineWarningMessage(w), {
          canvasId: name,
          file: fileOut,
          nodeId,
          address: nodeId !== undefined ? formatAddress({ canvas: name, node: nodeId }) : undefined,
        }),
      );
    }
  }

  // 4. Integrity, already scoped to what self touched.
  all.push(...(await checkIntegrityResolved(view, index, model.tree, extending ? patchFiles : undefined)));

  // 5. replace-incompatible (spec rule 3).
  all.push(...(replaceIncompatible(model, opts.registry, patchFiles)));

  // 6. Installation-level, over the full view.
  all.push(...model.trustFindings);

  // 7. Links.
  const { links, findings: linkFindings } = await checkLinks(index, opts.links);
  all.push(...linkFindings);

  const findings = dedupeAndSort(all);
  const summary = emptySummary();
  for (const f of findings) {
    summary[f.severity as Severity]++;
    summary.total++;
  }
  return { findings, summary, links };
}

/**
 * A replacement must be no worse than the type it replaces for the edges attached to it:
 * where the old type had a port in the edge's direction accepting the edge's protocol,
 * the new type must have one too. Types that don't resolve, and edges without a protocol, are skipped.
 */
function replaceIncompatible(model: ProjectModel, registry: NodeDefRegistry, patchFiles: Map<string, string>): ValidationFinding[] {
  const { view, index } = model;
  const out: ValidationFinding[] = [];
  for (const entry of index.canvases.values()) {
    const prov = view.provenance.get(entry.name);
    const canvas = entry.loaded.data;
    for (const node of canvas.nodes ?? []) {
      const touch = prov?.nodes.get(node.id);
      if (touch?.origin !== 'replaced' || touch.project !== view.self || touch.previousType === undefined) continue;
      if (!('type' in node)) continue;
      const oldDef = registry.resolve(touch.previousType);
      const newDef = registry.resolve(node.type);
      if (!oldDef || !newDef) continue;
      const accepts = (def: typeof oldDef, direction: 'inbound' | 'outbound', protocol: string) =>
        (def.spec.ports ?? []).some((p) => p.direction === direction && p.protocol.includes(protocol));
      const lost = new Set<string>();
      for (const edge of canvas.edges ?? []) {
        if (edge.protocol === undefined) continue;
        for (const [end, direction] of [[edge.from, 'outbound'], [edge.to, 'inbound']] as const) {
          if (end.node !== node.id) continue;
          if (accepts(oldDef, direction, edge.protocol) && !accepts(newDef, direction, edge.protocol)) {
            lost.add(`${direction} ${edge.protocol}`);
          }
        }
      }
      for (const what of [...lost].sort()) {
        out.push(
          integrityFinding(
            'replace-incompatible',
            'error',
            `Node '${node.id}' was changed from ${touch.previousType} to ${node.type}, which has no ${what} port`,
            {
              canvasId: entry.name,
              nodeId: node.id,
              file: patchFiles.get(entry.filePath) ?? entry.filePath,
              address: formatAddress({ canvas: entry.name, node: node.id }),
            },
          ),
        );
      }
    }
  }
  return out;
}
