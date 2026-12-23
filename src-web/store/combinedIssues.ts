import { useMemo } from 'react';
import type { LoadIssue } from '../storage/fileResolver';
import { useFileStore } from './fileStore';
import { useBaseStore } from './baseStore';
import { useNavigationStore } from './navigationStore';
import type { Session } from '../session';
import { combinedOf, useCombined, type BaseInputs } from './combinedCanvas';
import type { ResolvedProject } from '../storage/fileResolver';

/** An issue with the project it belongs to: the base's alias, or this project's own name. */
export type ProjectIssue = LoadIssue & { project: string };

/**
 * What an extending project shows besides its architecture findings: the composition issues of
 * the canvas on screen, every base issue, and this project's own load issues.
 */
export function combinedIssuesOf(session: Session, canvasId: string): ProjectIssue[] {
  return issuesOf(session.file.getState().project, session.base.getState(), canvasId);
}

function issuesOf(
  project: ResolvedProject | null | undefined,
  base: BaseInputs & { issues: LoadIssue[] },
  canvasId: string,
): ProjectIssue[] {
  if (!project?.extends) return [];
  const own = project.root.data.project?.name ?? 'This project';
  const tag = (i: LoadIssue): ProjectIssue => ({ ...i, project: i.project ?? own });
  return [
    ...(combinedOf(project, base, canvasId)?.issues ?? []).map(tag),
    ...base.issues.map(tag),
    ...project.errors.map(tag),
  ];
}

/** `combinedIssuesOf` for the canvas on screen, re-rendering when any of its inputs change. */
export function useCombinedIssues(): ProjectIssue[] {
  const canvasId = useNavigationStore((s) => s.currentCanvasId);
  const project = useFileStore((s) => s.project);
  const baseIssues = useBaseStore((s) => s.issues);
  const status = useBaseStore((s) => s.status);
  const baseName = useBaseStore((s) => s.baseName);
  const canvases = useBaseStore((s) => s.canvases);
  const version = useBaseStore((s) => s.version);
  const composed = useCombined(canvasId);
  return useMemo(
    () => issuesOf(project, { status, baseName, canvases, version, issues: baseIssues }, canvasId),
    // `composed` re-runs it when the combined view changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canvasId, project, baseIssues, status, baseName, canvases, version, composed],
  );
}

/** How an issue reads as something to act on. */
export function issueAction(issue: LoadIssue): string {
  if (issue.code === 'ref-load-failed') {
    return `Fix or restore ${issue.target ?? 'the referenced file'}, then reload.`;
  }
  if (issue.code === 'ref-invalid') {
    return 'Rename the ref to a .yaml file directly inside archcanvas/ (no folders).';
  }
  if (issue.code === 'patch-target-missing' || issue.code === 'patch-edge-missing') {
    return 'The base no longer has this; update or remove the entry in this project’s file.';
  }
  return 'Fix it in the file named above.';
}
