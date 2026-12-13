import type { Page } from '@playwright/test';
import { test as base } from './offlineRegistry';
import { fakeGitHub, filesFromFolder, type FakeGitHub, type FakeGitHubOptions } from '../../helpers/fakeGitHub';

export const REV = '0123456789abcdef0123456789abcdef01234567';
export const OWNER = 'fixtures';

const GITHUB_HOSTS = /^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-expose-headers': '*',
};

export interface GitHubRoutes {
  /** Answers every GitHub request of the page from `fake`. */
  serve(fake: FakeGitHub): void;
  /** Requests that arrived while no fake was served; they were refused, and the test fails. */
  unrouted: string[];
}

/** Routes GitHub for the page: requests are answered from a fake, never from the network. */
async function routeGitHub(page: Page): Promise<GitHubRoutes> {
  let current: FakeGitHub | undefined;
  const unrouted: string[] = [];
  await page.route(GITHUB_HOSTS, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    if (!current) {
      unrouted.push(`${request.method()} ${request.url()}`);
      await route.abort();
      return;
    }
    const response = await current.handle(
      new Request(request.url(), { method: request.method(), headers: request.headers() }),
    );
    await route.fulfill({
      status: response.status,
      headers: { ...Object.fromEntries(response.headers), ...CORS },
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  return {
    unrouted,
    serve(fake) {
      current = fake;
    },
  };
}

/**
 * `test` with the GitHub hosts routed in every spec: no fake is served until a spec calls
 * `github.serve`, and a request before that fails the test instead of reaching the network.
 */
export const test = base.extend<{ github: GitHubRoutes }>({
  github: [
    async ({ page }, use) => {
      const routes = await routeGitHub(page);
      await use(routes);
      if (routes.unrouted.length > 0) {
        throw new Error(`Unrouted GitHub requests:\n${routes.unrouted.join('\n')}`);
      }
    },
    { auto: true },
  ],
});

/** The checked-in fixture folders as repositories `fixtures/<repo>` at REV. */
export function fixtureRepos(folders: Record<string, string>, opts: FakeGitHubOptions & { private?: boolean } = {}): FakeGitHub {
  const { private: isPrivate, ...options } = opts;
  return fakeGitHub(
    Object.entries(folders).map(([repo, dir]) => ({
      owner: OWNER,
      repo,
      private: isPrivate,
      commits: { [REV]: filesFromFolder(dir) },
    })),
    options,
  );
}
