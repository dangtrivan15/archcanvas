/**
 * Git baseline reader — reads canvas YAML files at a git ref via a GitProvider.
 * Platform-agnostic: the provider hides all git/platform details.
 */

import { Canvas, PatchCanvas } from '@/types';
import { parseCanvas } from '@/storage/yamlCodec';
import type { FileSystem } from '@/platform/fileSystem';
import type { GitProvider } from '@/platform/git';
import { PROJECT_FOLDER, projectPath } from '@/core/projectFolder';

export interface GitBaselineResult {
  yamls: Map<string, string>;
  canvases: Map<string, Canvas>;
  errors: Array<{ canvasId: string; error: string }>;
  ref: string;
}

async function listCanvasFiles(fs: FileSystem): Promise<string[]> {
  try {
    const files = await fs.listFiles(PROJECT_FOLDER);
    return files.filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'));
  } catch {
    return [];
  }
}

/** Whether the root canvas at this ref extends another project. */
function extendsAt(root: string | undefined): boolean {
  if (root === undefined) return false;
  try {
    return !!parseCanvas(root, PatchCanvas).data.extends;
  } catch {
    return false;
  }
}

export async function readGitBaseline(
  ref: string,
  git: GitProvider,
  fs: FileSystem,
): Promise<GitBaselineResult> {
  const canvasFiles = await listCanvasFiles(fs);

  const yamls = new Map<string, string>();
  const canvases = new Map<string, Canvas>();
  const errors: Array<{ canvasId: string; error: string }> = [];

  const read = new Map<string, string>();
  for (const file of canvasFiles) {
    const yaml = await git.readFileAtRef(ref, projectPath(file));
    if (yaml !== null) read.set(file, yaml); // else: not present in this ref
  }
  // A project that extends another holds patch files, whose entries may have no type.
  const schema = extendsAt(read.get('main.yaml')) ? PatchCanvas : Canvas;

  for (const [file, yaml] of read) {
    const canvasId = file === 'main.yaml' ? '__root__' : file.replace(/\.(yaml|yml)$/, '');
    yamls.set(canvasId, yaml);

    try {
      const parsed = parseCanvas(yaml, schema);
      canvases.set(canvasId, parsed.data as Canvas);
    } catch (err) {
      errors.push({ canvasId, error: err instanceof Error ? err.message : String(err) });
      canvases.set(canvasId, { nodes: [], edges: [], entities: [] });
    }
  }

  return { yamls, canvases, errors, ref };
}
