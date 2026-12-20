import type { FileSystem } from '../../platform/fileSystem';
import { LinkNotFollowedError } from '../../platform/pathGuard';
import { asSentence } from '../errorText';
import { MAIN_PATH, PROJECT_API_VERSION, isProjectManifest } from '../../core/projectFolder';
import { downloadFile, listProjectFiles } from './github';
import { gitBlobSha } from './blobHash';
import { PinError, copyDir, describePin, type Pin } from './pin';
import { readOnlyView } from './readOnlyView';
import { PROJECT_FOLDER, projectPath } from '../../core/projectFolder';

export interface EnsureDeps {
  fetch: typeof fetch;
  tokenFor(owner: string): Promise<string | undefined>;
  /** Called once before a download starts, not on a verified copy. */
  onDownload?(pin: Pin): void;
  /** An edited or damaged copy is being replaced. */
  onNotice?(message: string): void;
  /** False: only a verified copy is used; a missing or damaged one throws `not-saved` with no request and no write. Default true. */
  mayDownload?: boolean;
}

/** Inside the copy: written last, so a copy that has it was fully downloaded. JSON `{ git, rev, path, files }`. */
export const MARKER = projectPath('complete.json');

const GITIGNORE = projectPath('.gitignore');

interface Marker {
  git: string;
  rev: string;
  path: string;
  /** Copy-relative path -> git blob id. */
  files: Record<string, string>;
}

type Verdict = 'verified' | 'absent' | 'damaged';

function parseMarker(text: string): Marker | null {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null) return null;
    const files = (data as { files?: unknown }).files;
    if (typeof files !== 'object' || files === null || Array.isArray(files)) return null;
    if (!Object.values(files).every((v) => typeof v === 'string')) return null;
    return data as Marker;
  } catch {
    return null;
  }
}

async function verify(rootFs: FileSystem, pin: Pin, dir: string): Promise<Verdict> {
  if (!(await rootFs.exists(`${dir}/${MARKER}`))) return 'absent';
  try {
    const marker = parseMarker(await rootFs.readFile(`${dir}/${MARKER}`));
    if (!marker) return 'damaged';
    // The copy's folder lowercases owner and repo, so the marker's `git` is compared the same way.
    const sameRepo = typeof marker.git === 'string' && marker.git.toLowerCase() === pin.git.toLowerCase();
    if (!sameRepo || marker.rev !== pin.rev.toLowerCase() || marker.path !== pin.path) {
      return 'damaged';
    }
    const present = (await rootFs.listFilesRecursive(`${dir}/${PROJECT_FOLDER}`)).map((f) =>
      f.slice(dir.length + 1),
    );
    const expected = new Set([...Object.keys(marker.files), MARKER]);
    if (present.length !== expected.size || !present.every((f) => expected.has(f))) return 'damaged';
    for (const [path, sha] of Object.entries(marker.files)) {
      if ((await gitBlobSha(await rootFs.readFileBytes(`${dir}/${path}`))) !== sha) return 'damaged';
    }
    return 'verified';
  } catch {
    return 'damaged';
  }
}

async function fetchCopy(pin: Pin, deps: EnsureDeps): Promise<Map<string, { text: string; sha: string }>> {
  const label = describePin(pin);
  const gh = { fetch: deps.fetch, token: await deps.tokenFor(pin.owner) };
  const listed = await listProjectFiles(pin, gh);
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const copy = new Map<string, { text: string; sha: string }>();
  for (const file of listed) {
    const bytes = await downloadFile(pin, file, gh);
    if ((await gitBlobSha(bytes)) !== file.sha) {
      throw new PinError('integrity', `${label}: ${file.path} does not match the commit's content`);
    }
    let text: string;
    try {
      text = decoder.decode(bytes);
    } catch {
      throw new PinError('unsupported-entry', `${label}: ${file.path} is not UTF-8 text`);
    }
    if (file.path === MAIN_PATH && !isProjectManifest(text)) {
      throw new PinError(
        'path-not-found',
        `${label}: no ArchCanvas project at ${pin.path || '/'} (its ${MAIN_PATH} has no "apiVersion: ${PROJECT_API_VERSION}" line)`,
      );
    }
    copy.set(file.path, { text, sha: file.sha });
  }
  return copy;
}

/** Deletes a file; one that is already gone (another run removed it) is not an error. */
async function removeIfPresent(rootFs: FileSystem, path: string): Promise<void> {
  try {
    await rootFs.deleteFile(path);
  } catch (err) {
    if (await rootFs.exists(path)) throw err;
  }
}

async function gitignoreWithVendor(rootFs: FileSystem): Promise<string | null> {
  const current = (await rootFs.exists(GITIGNORE)) ? await rootFs.readFile(GITIGNORE) : '';
  if (current.split(/\r?\n/).some((line) => line.trim() === 'vendor/')) return null;
  return `${current}${current === '' || current.endsWith('\n') ? '' : '\n'}vendor/\n`;
}

/**
 * Makes the pin's copy exist under the opened project and returns a read-only view of it.
 * A copy is reused only when its marker is there and every file still hashes to what was
 * downloaded; anything else is downloaded again, with a notice when files were edited.
 */
export async function ensurePin(rootFs: FileSystem, pin: Pin, deps: EnsureDeps): Promise<FileSystem> {
  const dir = copyDir(pin);
  const view = () => readOnlyView(rootFs, dir, pin.repo);
  const label = describePin(pin);

  const verdict = await verify(rootFs, pin, dir);
  if (verdict === 'verified') return view();
  if (deps.mayDownload === false) {
    throw new PinError('not-saved', `${label}: the base project is not saved with this copy`);
  }
  if (verdict === 'damaged') {
    deps.onNotice?.(`${label}: the downloaded copy was changed or incomplete, so it was downloaded again`);
  }

  deps.onDownload?.(pin);
  const copy = await fetchCopy(pin, deps);

  try {
    // The marker goes first, so a copy being rewritten is never taken for a complete one.
    await removeIfPresent(rootFs, `${dir}/${MARKER}`);
    const ignore = await gitignoreWithVendor(rootFs);
    if (ignore !== null) await rootFs.writeFile(GITIGNORE, ignore);
    for (const [path, { text }] of copy) await rootFs.writeFile(`${dir}/${path}`, text);
    // Files of an earlier copy that the commit does not have.
    if (await rootFs.exists(`${dir}/${PROJECT_FOLDER}`)) {
      for (const file of await rootFs.listFilesRecursive(`${dir}/${PROJECT_FOLDER}`)) {
        if (!copy.has(file.slice(dir.length + 1))) await removeIfPresent(rootFs, file);
      }
    }
    const marker: Marker = {
      git: pin.git,
      rev: pin.rev.toLowerCase(),
      path: pin.path,
      files: Object.fromEntries([...copy].map(([path, { sha }]) => [path, sha])),
    };
    await rootFs.writeFile(`${dir}/${MARKER}`, JSON.stringify(marker, null, 2) + '\n');
  } catch (err) {
    const reason = asSentence(err instanceof Error ? err.message : String(err));
    // Write access can't help with a link in the way: nothing is ever written through one.
    const advice = err instanceof LinkNotFollowedError ? '' : ' Open the folder with write access.';
    throw new PinError('write-failed', `${label}: could not write the downloaded copy to ${dir}: ${reason}${advice}`);
  }
  return view();
}
