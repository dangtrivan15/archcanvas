import type { FileSystem } from '@/platform/fileSystem';
import { parse as parseYaml } from 'yaml';
import { ParseError, parseCanvas } from '@/storage/yamlCodec';
import { ProjectLoadError } from '@/storage/fileResolver';
import { loadResolvedProject, type ProjectHandle, type ProjectOpener } from '@/storage/extendsResolver';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import type { ProjectIndex } from './projectIndex';

export interface LinkCheckOptions {
  /**
   * Opens a FileSystem rooted at a project folder, or returns null when this
   * platform can't reach it (the web app). `declaredPath` is the `projects:` value,
   * relative to `from`, the project that declared it; `override` is a `--project`
   * value when given. Path arithmetic is the caller's job; core never touches node:path.
   */
  openProject: ProjectOpener | null;
  /** The linking project's chain, outermost base first, the opened project last (one handle without `extends`). */
  chain: ProjectHandle[];
  overrides: Map<string, string>;
  requireProjects: boolean;
}

export type LinkStatus =
  | 'ok'
  | 'unchecked'
  | 'link-project-undeclared'
  | 'link-project-unreachable'
  | 'link-project-unsupported-version'
  | 'link-target-missing';

export interface LinkResult {
  address: string;
  project: string;
  node: string;
  status: LinkStatus;
  resolvedPath?: string;
}

type ProjectState =
  | { kind: 'ok'; ids: Set<string> }
  | { kind: 'unreachable'; reason: string }
  | { kind: 'unsupported-version'; reason: string };

const MAIN_FILE = '.archcanvas/main.yaml';

/** The `extends` value of a root, read without choosing a schema; undefined when it has none or won't parse. */
function extendsOf(text: string): string | undefined {
  try {
    const raw: unknown = parseYaml(text);
    const v = typeof raw === 'object' && raw !== null ? (raw as { extends?: unknown }).extends : undefined;
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

async function readLinkedProject(
  open: () => Promise<FileSystem | null>,
  resolveOpen: ProjectOpener,
  overrides: Map<string, string>,
): Promise<ProjectState> {
  try {
    const fs = await open();
    if (!fs) return { kind: 'unreachable', reason: 'project could not be opened' };
    if (!(await fs.exists(MAIN_FILE))) return { kind: 'unreachable', reason: `no ${MAIN_FILE}` };
    const text = await fs.readFile(MAIN_FILE);
    if (extendsOf(text) !== undefined) {
      try {
        const view = await loadResolvedProject(fs, resolveOpen, overrides);
        return { kind: 'ok', ids: new Set((view.project.root.data.nodes ?? []).map((n) => n.id)) };
      } catch (e) {
        if (e instanceof ProjectLoadError) {
          return e.reason === 'version-unsupported'
            ? { kind: 'unsupported-version', reason: e.message }
            : { kind: 'unreachable', reason: e.message };
        }
        throw e;
      }
    }
    const { data } = parseCanvas(text);
    return { kind: 'ok', ids: new Set((data.nodes ?? []).map((n) => n.id)) };
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (e instanceof ParseError && e.code === 'version-unsupported') {
      return { kind: 'unsupported-version', reason };
    }
    return { kind: 'unreachable', reason };
  }
}

/** Checks every `link` on an inline node against the projects declared in `main.yaml`. */
export async function checkLinks(
  index: ProjectIndex,
  opts: LinkCheckOptions,
): Promise<{ links: LinkResult[]; findings: ValidationFinding[] }> {
  const declared = index.canvases.get('main')?.loaded.data.projects ?? {};
  const cache = new Map<string, Promise<ProjectState>>();
  const links: LinkResult[] = [];
  const findings: ValidationFinding[] = [];
  const escalate = opts.requireProjects;

  const stateOf = (name: string, declaredPath: string, from: FileSystem, override?: string) => {
    let p = cache.get(name);
    if (!p) {
      const open = opts.openProject!;
      p = readLinkedProject(
        async () => open({ name, declaredPath, from, ...(override !== undefined ? { override } : {}) }),
        open,
        opts.overrides,
      );
      cache.set(name, p);
    }
    return p;
  };

  /**
   * The project that declared `projects.<name>`, innermost first (the resolved root merges the maps).
   * Falls back to the merged entry anchored to the opened project.
   */
  const selfHandle = opts.chain[opts.chain.length - 1];
  const declarers = new Map<string, Promise<{ path: string; from: FileSystem } | undefined>>();
  const declarerOf = (name: string, merged: { path: string }) => {
    let p = declarers.get(name);
    if (!p) {
      p = (async () => {
        if (opts.chain.length > 1) {
          for (const h of [...opts.chain].reverse()) {
            try {
              const raw: unknown = parseYaml(await h.fs.readFile(MAIN_FILE));
              const map = typeof raw === 'object' && raw !== null ? (raw as { projects?: unknown }).projects : undefined;
              if (typeof map === 'object' && map !== null && Object.hasOwn(map, name)) {
                const path = (map as Record<string, { path?: unknown }>)[name]?.path;
                if (typeof path === 'string') return { path, from: h.fs };
              }
            } catch {
              // An unreadable root has already been reported by the loader.
            }
          }
        }
        return { path: merged.path, from: selfHandle.fs };
      })();
      declarers.set(name, p);
    }
    return p;
  };

  const entries = [...index.nodes.values()].sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
  for (const entry of entries) {
    const link = 'link' in entry.node ? entry.node.link : undefined;
    if (!link) continue;
    const file = index.canvases.get(entry.canvas)?.filePath;
    const loc = { address: entry.address, ...(file !== undefined ? { file } : {}) };
    const base = { address: entry.address, project: link.project, node: link.node };
    // Own keys only: a project named like an Object.prototype member is not declared.
    const decl = Object.hasOwn(declared, link.project) ? declared[link.project] : undefined;

    if (!decl) {
      links.push({ ...base, status: 'link-project-undeclared' });
      findings.push(
        integrityFinding(
          'link-project-undeclared',
          'error',
          `${entry.address} links to project '${link.project}', which is not declared under projects:`,
          loc,
        ),
      );
      continue;
    }

    const override = opts.overrides.get(link.project);
    const anchored = await declarerOf(link.project, decl);
    const declaredPath = anchored?.path ?? decl.path;
    const resolvedPath = override ?? declaredPath;

    if (!opts.openProject) {
      links.push({ ...base, status: 'unchecked', resolvedPath });
      continue;
    }

    const state = await stateOf(link.project, declaredPath, anchored?.from ?? selfHandle.fs, override);
    if (state.kind === 'unreachable') {
      links.push({ ...base, status: 'link-project-unreachable', resolvedPath });
      findings.push(
        integrityFinding(
          'link-project-unreachable',
          escalate ? 'error' : 'info',
          `${entry.address} links to project '${link.project}' at '${resolvedPath}', which is unreachable: ${state.reason}`,
          loc,
        ),
      );
    } else if (state.kind === 'unsupported-version') {
      links.push({ ...base, status: 'link-project-unsupported-version', resolvedPath });
      findings.push(
        integrityFinding(
          'link-project-unsupported-version',
          escalate ? 'error' : 'warning',
          `${entry.address} links to project '${link.project}' at '${resolvedPath}': ${state.reason}`,
          loc,
        ),
      );
    } else if (!state.ids.has(link.node)) {
      links.push({ ...base, status: 'link-target-missing', resolvedPath });
      findings.push(
        integrityFinding(
          'link-target-missing',
          'error',
          `${entry.address} links to '${link.node}' in project '${link.project}', which has no such top-level node`,
          loc,
        ),
      );
    } else {
      links.push({ ...base, status: 'ok', resolvedPath });
    }
  }

  for (const [name, path] of [...opts.overrides].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (Object.hasOwn(declared, name)) continue;
    findings.push(
      integrityFinding(
        'link-override-unused',
        'warning',
        `--project ${name}=${path} names no project declared under projects: in main.yaml, so it is ignored`,
        { suggestion: `Declare '${name}' under projects: in main.yaml, or drop the --project flag.` },
      ),
    );
  }

  return { links, findings };
}
