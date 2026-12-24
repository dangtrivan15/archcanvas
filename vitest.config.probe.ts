// The unit suite with the default session made to throw: `npm run test:unit:probe [-- paths]`.
// The store hooks' statics and a hook read outside any provider go through defaultSession(), so a test that
// passes here never reached it. A test still on the default session fails with "probe: default session reached".
// The shell's currentSession() is the website's session, a session of its own here (as in Phase 6, where the
// shell owns it and there is no default), so shell code runs. Only the files that keep the default session
// (TEST_EXEMPT) are left out. Phase 6 deletes this config, with the default session.
import { configDefaults, defineConfig, type ViteUserConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import base from './vitest.config';
import { TEST_EXEMPT } from './test/helpers/sessionExemptions';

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

const CURRENT_SESSION = /\/src-web\/shell\/currentSession\.ts$/;
const WEBSITE_IMPORT = "import { defaultSession, type Session } from '@/session';";
const WEBSITE_OWN_IMPORT = "import { createSession, type Session } from '@/session';";
const WEBSITE_BODY = 'export function currentSession(): Session {\n  return defaultSession();\n}';
const WEBSITE_OWN = 'let website: Session | undefined;\nexport function currentSession(): Session {\n  return (website ??= createSession());\n}';

/** Gives currentSession() a session of its own instead of the default one. Fails the run if the import line or the body isn't there. */
function websiteSessionIsItsOwn(): Plugin {
  return {
    name: 'probe-website-session-is-its-own',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0].split('\\').join('/');
      if (!CURRENT_SESSION.test(file)) return null;
      if (!code.includes(WEBSITE_IMPORT) || !code.includes(WEBSITE_BODY)) {
        throw new Error(`probe: currentSession()'s import or body in ${file} no longer reads as vitest.config.probe.ts expects; update the probe`);
      }
      return {
        code: code.replace(WEBSITE_IMPORT, WEBSITE_OWN_IMPORT).replace(WEBSITE_BODY, WEBSITE_OWN),
        map: null,
      };
    },
  };
}

const config = base as ViteUserConfig;
const projects = (config.test?.projects ?? []) as Array<{ test?: { name?: string; exclude?: string[] } }>;
if (!projects.some((p) => p.test?.name === 'unit')) throw new Error('probe: vitest.config.ts has no "unit" project');

export default defineConfig({
  ...config,
  plugins: [...(config.plugins ?? []), defaultSessionThrows(), websiteSessionIsItsOwn()],
  test: {
    ...config.test,
    projects: projects.map((p) =>
      p.test?.name === 'unit'
        ? { ...p, test: { ...p.test, exclude: [...(p.test.exclude ?? configDefaults.exclude), ...TEST_EXEMPT] } }
        : p,
    ) as NonNullable<ViteUserConfig['test']>['projects'],
  },
});
