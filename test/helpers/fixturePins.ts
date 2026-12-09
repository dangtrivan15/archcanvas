// The format-v1 fixture groups as pinned GitHub repositories, served without a network.
// Each group folder is the repository `fixtures/<group>` at FIXTURE_REV; a pin's `path` is a folder inside it.
import { cpSync, existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CliIo } from '../../src-cli/run';
import type { FileSystem } from '@/platform/fileSystem';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import type { ProjectOpener } from '@/storage/extendsResolver';
import { PinError, describePin, parsePin } from '@/storage/pins/pin';
import { fakeGitHub, filesFromFolder, type FakeGitHub, type FakeGitHubOptions } from './fakeGitHub';

export const FIXTURE_REV = '0123456789abcdef0123456789abcdef01234567';
export const FIXTURE_OWNER = 'fixtures';

const FIXTURES = resolve(__dirname, '../fixtures/format-v1');
const GROUPS = ['extends', 'extends-append', 'extends-chain', 'linked'];

/** A `projects:` entry as inline YAML: the folder `path` inside the repository `fixtures/<repo>`. */
export function pinYaml(repo: string, path: string): string {
  return `{ git: https://github.com/${FIXTURE_OWNER}/${repo}, rev: ${FIXTURE_REV}, path: ${path} }`;
}

/**
 * A fake GitHub serving each folder as the repository `fixtures/<name>` at FIXTURE_REV. The
 * folders are read when it is made, so later writes to them (a CLI run's `vendor/`) are not served.
 */
export function folderGitHub(
  folders: Record<string, string>,
  opts: FakeGitHubOptions & { private?: boolean } = {},
): FakeGitHub {
  const { private: isPrivate, ...options } = opts;
  return fakeGitHub(
    Object.entries(folders).map(([repo, dir]) => ({
      owner: FIXTURE_OWNER,
      repo,
      private: isPrivate,
      commits: { [FIXTURE_REV]: filesFromFolder(dir) },
    })),
    options,
  );
}

/** The repositories fixtures/{extends,extends-append,extends-chain,linked}, from the checked-in groups. */
export function fixtureGitHub(): FakeGitHub {
  return folderGitHub(Object.fromEntries(GROUPS.map((group) => [group, join(FIXTURES, group)])));
}

const opened = new Map<string, FileSystem>();

/**
 * Opens a pin into a fixture repository straight from the checked-in folder, with no download.
 * One folder is one filesystem instance, as the pin opener gives one per copy.
 */
export const fixtureOpener: ProjectOpener = async ({ name, entry }) => {
  const pin = parsePin(name, entry);
  const label = describePin(pin);
  if (pin.owner !== FIXTURE_OWNER || !GROUPS.includes(pin.repo) || pin.rev.toLowerCase() !== FIXTURE_REV) {
    throw new PinError('not-found', `${label}: not a fixture repository at the fixture commit`);
  }
  const dir = join(FIXTURES, pin.repo, pin.path);
  if (!existsSync(join(dir, '.archcanvas', 'main.yaml'))) {
    throw new PinError('path-not-found', `${label}: no ArchCanvas project at ${pin.path || '/'} (it has no .archcanvas/main.yaml)`);
  }
  let fs = opened.get(dir);
  if (!fs) {
    fs = new NodeFileSystem(dir);
    opened.set(dir, fs);
  }
  return fs;
};

/** Copies a fixture group folder into a fresh temp folder and returns it; the caller removes it. */
export function copyFixtureGroup(group: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `archcanvas-${group}-`)));
  cpSync(join(FIXTURES, group), dir, { recursive: true });
  return dir;
}

/**
 * A CLI io that records what is printed and reaches GitHub only through `fake`, with no
 * token in the environment and none from the GitHub CLI.
 */
export function cliIo(cwd: string, fake: FakeGitHub = fixtureGitHub()): CliIo & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    cwd,
    stdout: (s) => void out.push(s),
    stderr: (s) => void err.push(s),
    fetch: fake.fetch,
    env: {},
    ghAuthToken: async () => undefined,
  };
}
