// The GitHub token the CLI sends with every request of a run, when one can be found.
import { spawn } from 'node:child_process';

/** How long `gh auth token` may take before the CLI goes on without it. */
const GH_TIMEOUT_MS = 5000;

const TOKEN_VARIABLES = ['GH_TOKEN', 'GITHUB_TOKEN'] as const;

/** `GH_TOKEN`, then `GITHUB_TOKEN`, then what `ghAuthToken` gives; blank values count as unset. */
export async function cliToken(
  env: Record<string, string | undefined>,
  ghAuthToken: () => Promise<string | undefined>,
): Promise<string | undefined> {
  for (const name of TOKEN_VARIABLES) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return ghAuthToken();
}

/**
 * The token of the GitHub CLI's logged-in account (`gh auth token`). Never rejects: no `gh`,
 * not logged in, any other failure or no answer within 5 s gives undefined.
 */
export function ghAuthTokenFromCli(): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (token: string | undefined) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(token);
    };
    try {
      const child = spawn('gh', ['auth', 'token', '--hostname', 'github.com'], { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        out += chunk;
      });
      child.on('error', () => finish(undefined));
      child.on('close', (code) => finish(code === 0 ? out.trim() || undefined : undefined));
      timer = setTimeout(() => {
        child.kill();
        child.stdout?.destroy();
        child.unref();
        finish(undefined);
      }, GH_TIMEOUT_MS);
    } catch {
      finish(undefined);
    }
  });
}
