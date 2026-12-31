import type { FileSystem } from '@/platform/fileSystem';
import { ProjectLoadError } from '@/storage/fileResolver';
import { loadResolvedProject, type ProjectOpener } from '@/storage/extendsResolver';
import { toCliFinding, type CliFinding } from '@/core/validation/cliFinding';
import type { Summary } from '@/core/validation/types';
import { buildProjectModel, validateProject } from './validateProject';
import { buildProjectRegistry, loadOwnTypes } from './projectRegistry';

export interface ProjectIssues {
  findings: CliFinding[];
  summary: Summary;
}

function failure(id: string, message: string): ProjectIssues {
  return {
    findings: [{ id, severity: 'error', message }],
    summary: { error: 1, critical: 0, warning: 0, info: 0, total: 1 },
  };
}

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The CLI's error code for a project that cannot load: a base's own reason, else `project-unloadable`. */
export function loadErrorCode(e: ProjectLoadError): string {
  const base = e.reason === 'base-unreachable' || e.reason === 'base-unloadable' || e.reason === 'extends-cycle';
  return base ? e.reason : 'project-unloadable';
}

/**
 * The findings `archcanvas validate --json` prints for the project in `fs`, with `open` opening its
 * `projects:` pins. With `existsUnder`, a code or decision path outside that folder is not checked
 * for existence (see `validateProject`). A project that cannot load gives one error finding whose id is the CLI's error code.
 */
export async function projectIssues(
  fs: FileSystem,
  open: ProjectOpener,
  opts: { existsUnder?: string } = {},
): Promise<ProjectIssues> {
  let view;
  try {
    view = await loadResolvedProject(fs, open);
  } catch (e) {
    if (!(e instanceof ProjectLoadError)) throw e;
    return failure(loadErrorCode(e), e.message);
  }
  let own;
  try {
    own = await loadOwnTypes(fs);
  } catch (e) {
    return failure('project-unloadable', text(e));
  }
  const { registry, nodeDefIssues, nodeDefWarnings, baseNodeDefProblems } = await buildProjectRegistry(view, own);
  const { findings, summary } = await validateProject(buildProjectModel(view, registry), {
    registry,
    links: { requireProjects: false, chain: view.chain, openProject: open },
    nodeDefIssues,
    nodeDefWarnings,
    baseNodeDefProblems,
    existsUnder: opts.existsUnder,
  });
  return { findings: findings.map(toCliFinding), summary };
}
