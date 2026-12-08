import { useMemo } from 'react';
import type { LoadIssue } from '../storage/fileResolver';
import { useFileStore } from './fileStore';
import { useBaseStore } from './baseStore';
import { useNavigationStore } from './navigationStore';
import { getCombined, useCombined } from './combinedCanvas';

/** An issue with the project it belongs to: the base's alias, or this project's own name. */
export type ProjectIssue = LoadIssue & { project: string };

/**
 * What an extending project shows besides its architecture findings: the composition issues of
 * the canvas on screen, every base issue, and this project's own load issues.
 */
export function combinedIssuesOf(canvasId: string): ProjectIssue[] {
  const { project } = useFileStore.getState();
  if (!project?.extends) return [];
  const own = project.root.data.project?.name ?? 'This project';
  const tag = (i: LoadIssue): ProjectIssue => ({ ...i, project: i.project ?? own });
  return [
    ...(getCombined(canvasId)?.issues ?? []).map(tag),
    ...useBaseStore.getState().issues.map(tag),
    ...project.errors.map(tag),
  ];
}

/** `combinedIssuesOf` for the canvas on screen, re-rendering when any of its inputs change. */
export function useCombinedIssues(): ProjectIssue[] {
  const canvasId = useNavigationStore((s) => s.currentCanvasId);
  const project = useFileStore((s) => s.project);
  const baseIssues = useBaseStore((s) => s.issues);
  const composed = useCombined(canvasId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => combinedIssuesOf(canvasId), [canvasId, project, baseIssues, composed]);
}

/** How an issue reads as something to act on. */
export function issueAction(issue: LoadIssue): string {
  if (issue.code === 'ref-load-failed') {
    return `Fix or restore ${issue.target ?? 'the referenced file'}, then reload.`;
  }
  if (issue.code === 'ref-invalid') {
    return 'Rename the ref to a .yaml file directly inside .archcanvas/ (no folders).';
  }
  if (issue.code === 'patch-target-missing' || issue.code === 'patch-edge-missing') {
    return 'The base no longer has this; update or remove the entry in this project’s file.';
  }
  return 'Fix it in the file named above.';
}
