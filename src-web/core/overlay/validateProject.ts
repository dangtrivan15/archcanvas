import type { NodeDefRegistry } from '@/core/registry/core';
import type { LoadIssue } from '@/storage/fileResolver';
import { MAIN_CANVAS_FILE } from '@/storage/fileResolver';
import type { ResolvedView } from '@/storage/extendsResolver';
import type { Touch } from '@/storage/patch';
import { hasNodeType } from '@/types';
import { firstLine } from '@/storage/errorText';
import { validateCanvas } from '@/core/graph/validation';
import type { EngineWarning } from '@/core/graph/types';
import { validateArchitecture, SEVERITY_ORDER, emptySummary } from '@/core/validation/engine';
import { trustCrossingFindings } from '@/core/validation/trustCrossingRule';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { Severity, Summary, ValidationFinding } from '@/core/validation/types';
import { reachedDef } from '@/core/graph/jobs';
import { canvasNameOf, formatAddress, edgeKeyOf } from './address';
import { buildProjectIndex, type ProjectIndex } from './projectIndex';
import { buildZoneTree, type ZoneTree } from './zones';
import { resolvePlacements, type Placement } from './placement';
import { deriveCrossings, type Crossing } from './crossings';
import { checkAccessRules } from './accessRules';
import { checkLinks, type LinkCheckOptions, type LinkResult } from './links';
import { checkIntegrity } from './integrity';
import { unreferencedFileFindings } from './unreferenced';
import { yamlCommentFindings } from './yamlComments';
import { PROJECT_FOLDER, projectPath } from '@/core/projectFolder';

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
  const { tree, findings: zoneFindings } = buildZoneTree(index, view.project.root.data);
  const { placements, findings: placementFindings } = resolvePlacements(index, tree);
  const { crossings, findings: crossingFindings } = deriveCrossings(index, tree, placements, registry, file);
  const trustFindings = [
    ...zoneFindings,
    ...placementFindings,
    ...crossingFindings,
    ...trustCrossingFindings(crossings, tree, file),
    ...checkAccessRules(index, tree, placements, file),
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
    case 'UNKNOWN_JOB_TYPE': return 'unknown-job-type';
    case 'JOB_TYPE_NOT_ALLOWED': return 'job-type-not-allowed';
    case 'EDGE_JOB_MISSING': return 'edge-job-missing';
    case 'EDGE_JOB_UNKNOWN': return 'edge-job-unknown';
  }
}

function engineWarningMessage(w: EngineWarning): string {
  switch (w.code) {
    case 'UNKNOWN_NODE_TYPE':
      return `Node type '${w.type}' is not in the registry`;
    case 'INVALID_ARG':
      return `Node '${w.nodeId}'${w.job ? ` job '${w.job}'` : ''} has an invalid argument '${w.arg}': ${w.reason}`;
    case 'UNKNOWN_PORT':
      return `Node '${w.nodeId}'${w.job ? ` job '${w.job}'` : ''} uses a port '${w.port}' that its ${w.job ? 'job type' : 'type'} does not declare`;
    case 'INVALID_PORT_DIRECTION':
      return `Port '${w.port}' on node '${w.nodeId}'${w.job ? ` job '${w.job}'` : ''} is used in the wrong direction (expected ${w.expected})`;
    case 'ENTITY_UNREFERENCED':
      return `Entity '${w.name}' is not referenced by any node`;
    case 'VERSION_MISMATCH':
      return `Node '${w.nodeId}' requires ${w.type} ${w.constraint}, but the registry has ${w.actual}`;
    case 'UNKNOWN_JOB_TYPE':
      return `Node '${w.nodeId}' has a job '${w.job}' of type '${w.type}', which is not in the registry`;
    case 'JOB_TYPE_NOT_ALLOWED':
      return w.reason === 'stack-type'
        ? `Node '${w.nodeId}' has a job '${w.job}' of type '${w.type}', which is a stack type; a job must be a type with no implements`
        : `Node '${w.nodeId}' has a job '${w.job}' of type '${w.type}', which its type does not implement`;
    case 'EDGE_JOB_MISSING':
      return `Edge '${w.from}' -> '${w.to}' names no job, but node '${w.nodeId}' does several jobs`;
    case 'EDGE_JOB_UNKNOWN':
      return `Edge '${w.from}' -> '${w.to}' names job '${w.job}', which node '${w.nodeId}' does not have`;
  }
}

function nodeIdOf(w: EngineWarning): string | undefined {
  return 'nodeId' in w ? w.nodeId : undefined;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const CANVAS_FILE = new RegExp(`^${escapeRegExp(PROJECT_FOLDER)}/([^/]+)\\.ya?ml$`);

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

/**
 * The file to fix for a finding about a resolved canvas (spec rule 5). The
 * builders name the canvas by its file in the resolved view; a finding with no
 * file is about the root. When the opened project has a file for that canvas,
 * that is where the fix goes, even for inherited content (an extension patches
 * `enforcedBy` onto a base edge in its own file). Otherwise it is the nearest
 * base's file, tagged with that base's name.
 */
function fileToFix(f: ValidationFinding, view: ResolvedView): ValidationFinding {
  const canvasFile = f.file ?? MAIN_CANVAS_FILE;
  if (!view.project.byFile.has(canvasFile)) return f;
  const canvas = canvasNameOf(canvasFile);
  const { project: _, ...rest } = f;
  const own = view.patchFiles.get(canvas);
  if (own !== undefined) return { ...rest, file: own };
  const nearest = [...(view.writers.get(canvas) ?? [])].filter(([p]) => p !== view.self).at(-1);
  return nearest ? { ...rest, file: nearest[1], project: nearest[0] } : f;
}

export async function validateProject(
  model: ProjectModel,
  opts: {
    registry: NodeDefRegistry;
    /** `chain` is the resolved view's: pass `model.view.chain`. */
    links: LinkCheckOptions;
    nodeDefIssues?: { file: string; message: string }[];
    /** Files of this project's own whose type lost to a newer built-in. */
    nodeDefWarnings?: { file: string; message: string }[];
    /** Bases whose type definitions had problems: `project` is the chain's name for the base. */
    baseNodeDefProblems?: { project: string; count: number }[];
    /**
     * The symbolic links the project's file system met, which it treated as missing. Called after
     * every other check, since they read files too. The app's file system can't see links.
     */
    skippedLinks?: () => readonly string[];
    /**
     * The folder the project's file system holds files for, as a path from its root. A code or
     * decision path outside it is not checked for existence, because the file system was never
     * given it. Without it every path is checked.
     */
    existsUnder?: string;
  },
): Promise<ProjectValidation> {
  const { view, index } = model;
  const { self } = view;
  /** Without `extends` every canvas is self's, so nothing is filtered. */
  const extending = view.chain.length > 1;
  /** Findings whose `file` is already the file to fix: it names a file in some project, not a canvas. */
  const placed: ValidationFinding[] = [];
  /** Findings about a resolved canvas, named by its file in the view; mapped to the file to fix at the end. */
  const all: ValidationFinding[] = [];

  // 1. Load and patch issues keep their file; a base's carry its project name, because the view is built from them.
  for (const issue of model.loadIssues) {
    const m = CANVAS_FILE.exec(issue.file);
    const fromBase = issue.project !== undefined && issue.project !== self;
    placed.push(
      integrityFinding(issue.code, 'error', fromBase ? `Base project '${issue.project}': ${issue.message}` : issue.message, {
        canvasId: m ? m[1] : undefined,
        file: issue.file,
        address: issue.address,
        project: fromBase ? issue.project : undefined,
      }),
    );
  }

  // 2. NodeDef issues.
  for (const issue of opts.nodeDefIssues ?? []) {
    // The 'Invalid YAML' / 'Schema validation failed' prefix sits on the first line, so it survives.
    const message = firstLine(issue.message);
    const code = message.startsWith('Invalid YAML') ? 'file-unparseable' : 'file-invalid';
    placed.push(integrityFinding(code, 'error', message, { file: projectPath(`nodedefs/${issue.file}`) }));
  }
  for (const w of opts.nodeDefWarnings ?? []) {
    placed.push(integrityFinding('nodedef-copy-outdated', 'warning', w.message, { file: projectPath(`nodedefs/${w.file}`) }));
  }
  // A base's are its own CI's job, but types it defines may be missing here, so say so once per base.
  for (const { project, count } of opts.baseNodeDefProblems ?? []) {
    const problems = `${count} type-definition problem${count === 1 ? '' : 's'}`;
    placed.push(
      integrityFinding(
        'file-invalid',
        'info',
        `Base project '${project}' has ${problems}; types it defines may be missing. Run validate in that project.`,
        { project },
      ),
    );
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
      (canvas.nodes ?? []).filter((n) => mine(n.id) && hasNodeType(n)).map((n) => (n as { type: string }).type),
    );

    /** Edges self wrote or changed; engine warnings and cycles that come from them are self's. */
    const mineEdges = (canvas.edges ?? []).filter(
      (e) => !extending || selfTouched(prov?.edges.get(edgeKeyOf(e.from, e.to)), self),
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
        file: filePath,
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
            : mine(nodeId) ||
              (edgeEnd && mineEnds.has(`${nodeId}#${w.port}`)) ||
              ((w.code === 'EDGE_JOB_MISSING' || w.code === 'EDGE_JOB_UNKNOWN') &&
                mineEdges.some((e) => e.from.node === w.from && e.to.node === w.to)));
      if (!keep) continue;
      all.push(
        integrityFinding(engineWarningId(w.code), 'warning', engineWarningMessage(w), {
          canvasId: name,
          file: filePath,
          nodeId,
          address: nodeId !== undefined ? formatAddress({ canvas: name, node: nodeId }) : undefined,
        }),
      );
    }
  }

  // 4. Integrity, already scoped to what self touched.
  all.push(...(await checkIntegrity(view, index, model.tree, opts.existsUnder)));

  // 5. replace-incompatible (spec rule 3).
  all.push(...replaceIncompatible(model, opts.registry));

  // 6. Installation-level, over the full view.
  all.push(...model.trustFindings);

  // 7. Files nobody reaches, and own files with YAML comments; they name their own file,
  //    so they skip the mapping below.
  placed.push(...(await unreferencedFileFindings(view)));
  placed.push(...(await yamlCommentFindings(view)));

  // 8. Links.
  const { links, findings: linkFindings } = await checkLinks(index, opts.links);
  all.push(...linkFindings);

  // 9. Symbolic links any step above met: each one is why a file it needed counted as missing.
  for (const link of opts.skippedLinks?.() ?? []) {
    placed.push(
      integrityFinding(
        'symlink-ignored',
        'warning',
        `'${link}' is a symbolic link. ArchCanvas does not follow links, so it counts as missing, as it does in the app`,
        {
          file: link,
          suggestion:
            "Replace the link with the real file or folder, or refer to the real path. To reuse another project's design, pin that project (guide section 7)",
        },
      ),
    );
  }

  // 10. The file to fix, decided in this one place.
  const findings = dedupeAndSort([...placed, ...all.map((f) => fileToFix(f, view))]);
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
function replaceIncompatible(model: ProjectModel, registry: NodeDefRegistry): ValidationFinding[] {
  const { view, index } = model;
  const out: ValidationFinding[] = [];
  for (const entry of index.canvases.values()) {
    const prov = view.provenance.get(entry.name);
    const canvas = entry.loaded.data;
    for (const node of canvas.nodes ?? []) {
      const touch = prov?.nodes.get(node.id);
      if (touch?.origin !== 'replaced' || touch.project !== view.self || touch.previousType === undefined) continue;
      if (!hasNodeType(node)) continue;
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
          const reached = reachedDef(node, end, registry);
          if (!reached) continue;
          if (accepts(oldDef, direction, edge.protocol) && !accepts(reached, direction, edge.protocol)) {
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
              file: entry.filePath,
              address: formatAddress({ canvas: entry.name, node: node.id }),
            },
          ),
        );
      }
    }
  }
  return out;
}
