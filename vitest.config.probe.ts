// The unit suite with the default session made to throw: `npm run test:unit:probe [-- paths]`.
// The store hooks' statics, a hook read outside any provider, and the shell's currentSession() all go through
// defaultSession(), so a test that passes here never reached it. A test still on the default session fails
// with "probe: default session reached". The files that keep the default session (TEST_EXEMPT) or reach it
// through the shell (SHELL_TESTS) are left out. Phase 6 deletes this config, with the default session.
import { configDefaults, defineConfig, type ViteUserConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import base from './vitest.config';
import { SHELL_TESTS, TEST_EXEMPT } from './test/helpers/sessionExemptions';

const BRIDGE = /\/src-web\/session\/bridge\.ts$/;
const DEFAULT_SESSION = 'export function defaultSession(): Session {\n  return (fallback ??= createSession());\n}';
const THROWING = "export function defaultSession(): Session {\n  throw new Error('probe: default session reached');\n}";

/** Rewrites defaultSession()'s body to throw. Fails the run if the body isn't there, so the probe can't silently test nothing. */
function defaultSessionThrows(): Plugin {
  return {
    name: 'probe-default-session-throws',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0].split('\\').join('/');
      if (!BRIDGE.test(file) && !code.includes('export function defaultSession(')) return null;
      if (!code.includes(DEFAULT_SESSION)) {
        throw new Error(`probe: defaultSession()'s body in ${file} no longer reads as vitest.config.probe.ts expects; update the probe`);
      }
      return { code: code.replace(DEFAULT_SESSION, THROWING), map: null };
    },
  };
}

const config = base as ViteUserConfig;
const projects = (config.test?.projects ?? []) as Array<{ test?: { name?: string; exclude?: string[] } }>;
if (!projects.some((p) => p.test?.name === 'unit')) throw new Error('probe: vitest.config.ts has no "unit" project');

export default defineConfig({
  ...config,
  plugins: [...(config.plugins ?? []), defaultSessionThrows()],
  test: {
    ...config.test,
    projects: projects.map((p) =>
      p.test?.name === 'unit'
        ? { ...p, test: { ...p.test, exclude: [...(p.test.exclude ?? configDefaults.exclude), ...TEST_EXEMPT, ...SHELL_TESTS] } }
        : p,
    ) as NonNullable<ViteUserConfig['test']>['projects'],
  },
});
