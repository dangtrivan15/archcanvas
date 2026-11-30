import type { FileSystem } from '@/platform/fileSystem';
import type { NodeDefRegistry } from '@/core/registry/core';
import type { ResolvedProject, LoadIssue } from '@/storage/fileResolver';
import { loadProject } from '@/storage/fileResolver';
import { loadDeployments, type LoadedDeployment } from '@/storage/deploymentLoader';
import { firstLine } from '@/storage/errorText';
import { validateCanvas } from '@/core/graph/validation';
import type { EngineWarning } from '@/core/graph/types';
import { validateArchitecture, SEVERITY_ORDER, emptySummary } from '@/core/validation/engine';
import { trustCrossingFindings } from '@/core/validation/trustCrossingRule';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { Severity, Summary, ValidationFinding } from '@/core/validation/types';
import { formatAddress } from './address';
import { buildProjectIndex, type ProjectIndex } from './projectIndex';
import { buildDeploymentZoneTree, type DeploymentZoneTree } from './zones';
import { resolveDeploymentPlacements, type Placement } from './placement';
import { deriveCrossings, type Crossing } from './crossings';
import { checkAccessRules } from './accessRules';
import { checkLinks, type LinkCheckOptions, type LinkResult } from './links';
import { checkIntegrity } from './integrity';

export interface DeploymentAnalysis {
  loaded: LoadedDeployment;
  tree: DeploymentZoneTree;
  placements: Map<string, Placement>;
  crossings: Crossing[];
  /** Zone, placement, crossing, trust-crossing and access-rule findings. */
  findings: ValidationFinding[];
}

export interface ProjectModel {
  project: ResolvedProject;
  index: ProjectIndex;
  /** Loaded deployments only, sorted by name. */
  deployments: DeploymentAnalysis[];
  /** Canvas and deployment load issues. */
  loadIssues: LoadIssue[];
}

export interface ProjectValidation {
  findings: ValidationFinding[];
  summary: Summary;
  links: LinkResult[];
}

/** Throws ProjectLoadError when `main.yaml` cannot be loaded. */
export async function loadProjectModel(fs: FileSystem, registry: NodeDefRegistry): Promise<ProjectModel> {
  const project = await loadProject(fs);
  const index = buildProjectIndex(project);
  const { deployments: loadedDeployments, issues } = await loadDeployments(fs);

  const deployments: DeploymentAnalysis[] = [...loadedDeployments]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((loaded) => {
      const { tree, findings: zoneFindings } = buildDeploymentZoneTree(loaded);
      const { placements, findings: placementFindings } = resolveDeploymentPlacements(index, tree, loaded);
      const { crossings, findings: crossingFindings } = deriveCrossings(index, tree, placements, loaded, registry);
      const findings = [
        ...zoneFindings,
        ...placementFindings,
        ...crossingFindings,
        ...trustCrossingFindings(loaded, crossings),
        ...checkAccessRules(index, tree, placements, loaded),
      ];
      return { loaded, tree, placements, crossings, findings };
    });

  return { project, index, deployments, loadIssues: [...project.errors, ...issues] };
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
    const key = [f.ruleId, f.file ?? '', f.address ?? '', f.deployment ?? '', f.edgeKey ?? '', f.message].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  // Array.prototype.sort is stable, so same-severity findings keep collection order.
  return out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

export async function validateProject(
  model: ProjectModel,
  opts: {
    registry: NodeDefRegistry;
    fs: FileSystem;
    /** The chain is the opened project alone until Task 10 passes a resolved view. */
    links: Omit<LinkCheckOptions, 'chain'>;
    nodeDefIssues?: { file: string; message: string }[];
  },
): Promise<ProjectValidation> {
  const all: ValidationFinding[] = [];

  // 1. Load issues.
  for (const issue of model.loadIssues) {
    const m = CANVAS_FILE.exec(issue.file);
    all.push(
      integrityFinding(issue.code, 'error', issue.message, {
        canvasId: m ? m[1] : undefined,
        file: issue.file,
        address: issue.address,
        deployment: issue.deployment,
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

  // 3. Per canvas.
  for (const entry of model.index.canvases.values()) {
    const { name, filePath } = entry;
    const canvas = entry.loaded.data;
    const report = validateArchitecture(canvas, opts.registry, { canvasId: name });
    for (const f of report.findings) {
      all.push({
        ...f,
        file: filePath,
        ...(f.nodeId !== undefined ? { address: formatAddress({ canvas: name, node: f.nodeId }) } : {}),
      });
    }
    for (const w of validateCanvas(canvas, opts.registry)) {
      const nodeId = nodeIdOf(w);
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

  // 4. Project-wide integrity.
  all.push(
    ...(await checkIntegrity({
      index: model.index,
      deployments: model.deployments.map((d) => ({ loaded: d.loaded, tree: d.tree })),
      registry: opts.registry,
      fs: opts.fs,
    })),
  );

  // 5. Per deployment.
  for (const d of model.deployments) all.push(...d.findings);

  // 6. Links.
  const { links, findings: linkFindings } = await checkLinks(model.index, {
    ...opts.links,
    chain: [{ name: 'self', fs: opts.fs }],
  });
  all.push(...linkFindings);

  const findings = dedupeAndSort(all);
  const summary = emptySummary();
  for (const f of findings) {
    summary[f.severity as Severity]++;
    summary.total++;
  }
  return { findings, summary, links };
}
