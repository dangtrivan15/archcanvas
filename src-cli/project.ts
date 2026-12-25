import { lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { FileSystem } from '@/platform/fileSystem';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { ProjectLoadError } from '@/storage/fileResolver';
import { loadResolvedProject, type ProjectOpener, type ResolvedView } from '@/storage/extendsResolver';
import { PinError } from '@/storage/pins/pin';
import type { EnsureDeps } from '@/storage/pins/ensurePin';
import { createPinOpener } from '@/storage/pins/opener';
import {
  buildProjectModel,
  buildProjectRegistry,
  loadOwnTypes,
  type LinkCheckOptions,
  type ProjectModel,
  type RegistrySource,
} from '@/core/overlay';
import type { NodeDefRegistry } from '@/core/registry/core';
import { CliError } from './output';
import type { GlobalOptions } from './args';
import type { CliIo } from './run';
import { cliToken, ghAuthTokenFromCli } from './token';
import { MAIN_PATH, PROJECT_API_VERSION, PROJECT_FOLDER, isProjectManifest } from '@/core/projectFolder';

type FileState = 'absent' | 'link' | 'unmarked' | 'project';

/** A file's state by `lstat`, never following a link: absent (or not a regular file), a link, or with/without the identity line. */
function fileState(file: string): FileState {
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) return 'link';
    if (!stat.isFile()) return 'absent';
    return isProjectManifest(readFileSync(file, 'utf8')) ? 'project' : 'unmarked';
  } catch {
    return 'absent';
  }
}

/** The state of `<dir>/archcanvas/main.yaml`, and the path it is about: a linked `archcanvas/` folder is the link. */
function manifestAt(dir: string): { state: FileState; path: string } {
  const folder = join(dir, PROJECT_FOLDER);
  try {
    if (lstatSync(folder).isSymbolicLink()) return { state: 'link', path: folder };
  } catch {
    return { state: 'absent', path: folder };
  }
  const main = join(dir, MAIN_PATH);
  return { state: fileState(main), path: main };
}

const noMarker = (what: string, dir: string) =>
  `${what} at ${dir} has no "apiVersion: ${PROJECT_API_VERSION}" line`;

/**
 * Why a walk for a project passed over `dir`, as text to append to its not-found message, or '' when
 * `dir` holds no link and no unmarked `archcanvas/main.yaml`.
 */
export function passedOverHint(dir: string): string {
  const { state, path } = manifestAt(dir);
  if (state === 'link') return `; passed over ${path}: a symbolic link`;
  if (state === 'unmarked') return `; passed over ${path}: it has no "apiVersion: ${PROJECT_API_VERSION}" line`;
  return '';
}

/**
 * Nearest folder upward from `cwd` whose `archcanvas/main.yaml` carries the identity line, or the explicit `--root`.
 * A link is never followed. Named by `--root`, it is accepted so the loader can say it is a link; in the walk it is passed over.
 */
export function findRoot(cwd: string, explicit?: string): string {
  if (explicit !== undefined) {
    const dir = resolve(cwd, explicit);
    const { state } = manifestAt(dir);
    if (state === 'project' || state === 'link') return dir;
    if (basename(dir) === PROJECT_FOLDER && state === 'absent') {
      const inside = fileState(join(dir, 'main.yaml'));
      if (inside === 'project') return dirname(dir);
      if (inside === 'unmarked') throw new CliError('project-not-found', noMarker('main.yaml', dir));
      if (inside === 'link') {
        throw new CliError('project-not-found', `main.yaml at ${dir} is a symbolic link, which ArchCanvas does not follow`);
      }
    }
    throw new CliError(
      'project-not-found',
      state === 'unmarked' ? noMarker(MAIN_PATH, dir) : `No ArchCanvas project found at ${dir}`,
    );
  }
  let dir = resolve(cwd);
  let hints = '';
  for (;;) {
    if (manifestAt(dir).state === 'project') return dir;
    hints += passedOverHint(dir);
    const parent = dirname(dir);
    if (parent === dir) {
      throw new CliError('project-not-found', `No ArchCanvas project found in ${resolve(cwd)} or any parent${hints}`);
    }
    dir = parent;
  }
}

export interface CliProject {
  root: string;
  fs: FileSystem;
  /** The project resolved over its whole `extends` chain; resolved once, when the project opens. */
  view: ResolvedView;
  /** Built-ins, then each base's type definitions (outermost first), then this project's own. */
  registry: NodeDefRegistry;
  /** This project's own type-definition problems; a base's belong to the base (spec rule 5). */
  nodeDefIssues: { file: string; message: string }[];
  nodeDefWarnings: { file: string; message: string }[];
  /** Bases whose type definitions had problems, by the name the chain gives them, with how many. */
  baseNodeDefProblems: { project: string; count: number }[];
  /** Where each node type key comes from; the highest tier wins, as in the registry. */
  registrySources: Map<string, RegistrySource>;
  /** The model over the resolved view. */
  loadModel(): ProjectModel;
  /** The symbolic links met so far, which were treated as missing (paths from the root). */
  skippedLinks(): string[];
  linkOptions(requireProjects: boolean): LinkCheckOptions;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * What downloading a pin needs from one CLI run: GitHub through `io.fetch`, one token for every
 * owner, looked up the first time a download needs it, and notices on stderr, one line each.
 */
export function pinDeps(io: CliIo): EnsureDeps {
  let token: Promise<string | undefined> | undefined;
  return {
    fetch: io.fetch ?? ((input, init) => fetch(input, init)),
    tokenFor: () => (token ??= cliToken(io.env ?? process.env, io.ghAuthToken ?? ghAuthTokenFromCli)),
    onNotice: (notice) => io.stderr(`${notice}\n`),
  };
}

const TOKEN_SOURCES = 'the CLI reads a token from GH_TOKEN, GITHUB_TOKEN or `gh auth token`';

/** A missing or refused token, or a rate limit, gets the CLI's advice; any other error is returned as it is. */
export function withTokenHint(e: unknown): unknown {
  if (!(e instanceof PinError)) return e;
  switch (e.kind) {
    case 'needs-token':
      return new PinError(e.kind, `${e.message}; if it is private, add a token for ${e.owner} (${TOKEN_SOURCES})`, e.owner);
    case 'token-refused':
      return new PinError(e.kind, `${e.message} (${TOKEN_SOURCES})`, e.owner);
    case 'rate-limited':
      return new PinError(e.kind, `${e.message}, or add a token (${TOKEN_SOURCES})`, e.owner);
    default:
      return e;
  }
}

/** Opens `projects:` pins into the project at `root`, with the token hint on the errors that need one. */
function cliPinOpener(root: FileSystem, io: CliIo): ProjectOpener {
  const open = createPinOpener(root, pinDeps(io));
  return async (p) => {
    try {
      return await open(p);
    } catch (e) {
      throw withTokenHint(e);
    }
  };
}

/**
 * Resolves the project and its `extends` chain once, then builds the registry from that chain (no store).
 * Pinned projects are read from their copies under `archcanvas/vendor/`, downloaded first when a copy
 * is missing or changed. A `main.yaml` that cannot load becomes `project-unloadable`; a base that cannot
 * be downloaded, is declared wrongly or cannot load, or loops becomes `base-unreachable`,
 * `base-unloadable` or `extends-cycle`.
 */
export async function openProject(root: string, _global: GlobalOptions, io: CliIo): Promise<CliProject> {
  const fs = new NodeFileSystem(root);
  const open = cliPinOpener(fs, io);

  let view: ResolvedView;
  try {
    view = await loadResolvedProject(fs, open);
  } catch (e) {
    if (e instanceof ProjectLoadError) {
      const base = e.reason === 'base-unreachable' || e.reason === 'base-unloadable' || e.reason === 'extends-cycle';
      throw new CliError(base ? e.reason : 'project-unloadable', e.message);
    }
    throw e;
  }

  let own: Awaited<ReturnType<typeof loadOwnTypes>>;
  try {
    own = await loadOwnTypes(fs);
  } catch (e) {
    throw new CliError('project-unloadable', message(e));
  }

  const { registry, nodeDefIssues, nodeDefWarnings, baseNodeDefProblems, registrySources } = await buildProjectRegistry(view, own);

  return {
    root,
    fs,
    view,
    registry,
    nodeDefIssues,
    nodeDefWarnings,
    baseNodeDefProblems,
    registrySources,
    loadModel: () => buildProjectModel(view, registry),
    linkOptions: (requireProjects) => ({ requireProjects, chain: view.chain, openProject: open }),
    skippedLinks: () => fs.skippedLinks(),
  };
}
