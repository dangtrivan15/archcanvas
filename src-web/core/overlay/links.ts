import type { FileSystem } from '@/platform/fileSystem';
import { parse as parseYaml } from 'yaml';
import { ParseError, parseCanvas } from '@/storage/yamlCodec';
import { ProjectLoadError } from '@/storage/fileResolver';
import {
  isDeclarationError,
  loadResolvedProject,
  type ProjectHandle,
  type ProjectOpener,
} from '@/storage/extendsResolver';
import { describePin, parsePin } from '@/storage/pins/pin';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import type { ProjectIndex } from './projectIndex';
import { MAIN_PATH } from '@/core/projectFolder';

export interface LinkCheckOptions {
  /**
   * Opens the project a `projects:` entry declares; null when this platform can't open other
   * projects, which leaves every declared link `unchecked`. It gets the whole entry from the
   * innermost project in `chain` that declares the name, and that project as `from`.
   */
  openProject: ProjectOpener | null;
  /** The linking project's chain, outermost base first, the opened project last (one handle without `extends`). */
  chain: ProjectHandle[];
  requireProjects: boolean;
}

export type LinkStatus =
  | 'ok'
  | 'unchecked'
  | 'link-project-undeclared'
  | 'link-project-invalid'
  | 'link-project-unreachable'
  | 'link-project-unsupported-version'
  | 'link-target-missing';

export interface LinkResult {
  address: string;
  project: string;
  node: string;
  status: LinkStatus;
  /** The linked project's pin as `describePin` writes it; absent when its entry doesn't parse as a pin. */
  source?: string;
}

type ProjectState =
  | { kind: 'ok'; ids: Set<string> }
  | { kind: 'invalid'; reason: string }
  | { kind: 'unreachable'; reason: string }
  | { kind: 'unsupported-version'; reason: string };

const MAIN_FILE = MAIN_PATH;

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

/** The entry's pin, described; undefined when the entry doesn't parse as one. */
function sourceOf(name: string, entry: unknown): string | undefined {
  try {
    return describePin(parsePin(name, entry));
  } catch {
    return undefined;
  }
}

async function readLinkedProject(open: () => Promise<FileSystem>, resolveOpen: ProjectOpener): Promise<ProjectState> {
  let fs: FileSystem;
  try {
    fs = await open();
  } catch (e) {
    if (isDeclarationError(e)) return { kind: 'invalid', reason: e.message };
    return { kind: 'unreachable', reason: e instanceof Error ? e.message : String(e) };
  }
  try {
    if (!(await fs.exists(MAIN_FILE))) return { kind: 'unreachable', reason: `no ${MAIN_FILE}` };
    const text = await fs.readFile(MAIN_FILE);
    if (extendsOf(text) !== undefined) {
      try {
        const view = await loadResolvedProject(fs, resolveOpen);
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

  const stateOf = (name: string, entry: unknown, from: FileSystem) => {
    let p = cache.get(name);
    if (!p) {
      const open = opts.openProject!;
      p = readLinkedProject(() => open({ name, entry, from }), open);
      cache.set(name, p);
    }
    return p;
  };

  /**
   * The whole `projects.<name>` entry from the innermost project in the chain that declares it,
   * and that project. The resolved root merges entries field by field, which can pair one repo's
   * `path` with another's `git`, so its entry is only the fallback, anchored to the opened project.
   */
  const selfHandle = opts.chain[opts.chain.length - 1];
  const declarers = new Map<string, Promise<{ entry: unknown; from: FileSystem }>>();
  const declarerOf = (name: string, merged: unknown) => {
    let p = declarers.get(name);
    if (!p) {
      p = (async () => {
        if (opts.chain.length > 1) {
          for (const h of [...opts.chain].reverse()) {
            try {
              const raw: unknown = parseYaml(await h.fs.readFile(MAIN_FILE));
              const map = typeof raw === 'object' && raw !== null ? (raw as { projects?: unknown }).projects : undefined;
              if (typeof map === 'object' && map !== null && Object.hasOwn(map, name)) {
                return { entry: (map as Record<string, unknown>)[name], from: h.fs };
              }
            } catch {
              // An unreadable root has already been reported by the loader.
            }
          }
        }
        return { entry: merged, from: selfHandle.fs };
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

    const declarer = await declarerOf(link.project, decl);
    const source = sourceOf(link.project, declarer.entry);
    const result = source !== undefined ? { ...base, source } : base;
    const linksTo = `${entry.address} links to project '${link.project}'${source !== undefined ? ` (${source})` : ''}`;

    if (!opts.openProject) {
      links.push({ ...result, status: 'unchecked' });
      continue;
    }

    const state = await stateOf(link.project, declarer.entry, declarer.from);
    if (state.kind === 'invalid') {
      links.push({ ...result, status: 'link-project-invalid' });
      findings.push(
        integrityFinding(
          'link-project-invalid',
          'error',
          `${entry.address} links to project '${link.project}', whose projects: entry is invalid: ${state.reason}`,
          loc,
        ),
      );
    } else if (state.kind === 'unreachable') {
      links.push({ ...result, status: 'link-project-unreachable' });
      findings.push(
        integrityFinding(
          'link-project-unreachable',
          escalate ? 'error' : 'info',
          `${linksTo}, which could not be opened: ${state.reason}`,
          loc,
        ),
      );
    } else if (state.kind === 'unsupported-version') {
      links.push({ ...result, status: 'link-project-unsupported-version' });
      findings.push(
        integrityFinding(
          'link-project-unsupported-version',
          escalate ? 'error' : 'warning',
          `${linksTo}: ${state.reason}`,
          loc,
        ),
      );
    } else if (!state.ids.has(link.node)) {
      links.push({ ...result, status: 'link-target-missing' });
      findings.push(
        integrityFinding(
          'link-target-missing',
          'error',
          `${entry.address} links to '${link.node}' in project '${link.project}', which has no such top-level node`,
          loc,
        ),
      );
    } else {
      links.push({ ...result, status: 'ok' });
    }
  }

  return { links, findings };
}
