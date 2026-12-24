// Which tests reach the website's session through the shell (SHELL_TESTS), and the shell entry points they
// call (SHELL_ENTRY). The session reach guard reads both. Every other test acts on a session it made or was given.

/**
 * Tests of shell code, which acts on the website's session: they reach that session the way the shell does,
 * through `currentSession()` at each use, or render under it with `renderInShell`, which follows each swap.
 */
export const SHELL_TESTS: readonly string[] = [
  'test/components/ProjectGate.test.tsx', // renders ProjectGate, whose opens and copies go through the open store
  'test/store/fileStore-onboarding.test.ts', // completes and cancels onboarding through the open store
  'test/store/fileStore-open.test.ts', // opens folders, recents and copies through the open store
  'test/store/fileStore-template.test.ts', // completes onboarding from a template through the open store
  'test/store/registryStore-viewOnly.test.ts', // starts the registry service
  'test/store/viewOnlyWriters.test.ts', // completes onboarding through the open store in one test
  'test/unit/shell/currentSession.test.ts', // replaces the website's session
  'test/unit/shell/openStore.test.tsx', // the open store itself
  'test/unit/shell/openStore-copies.test.tsx', // the open store's copies
  'test/unit/shell/openStore-freshSession.test.tsx', // each open through the open store swaps the website's session
  'test/unit/shell/windowHooks.test.ts', // replaces the website's session, to see the window hooks follow it
  'test/unit/shell/registryService.remoteStatus.test.ts', // starts the registry service; it names no session store
  'test/unit/shell/registryService.test.ts', // starts the registry service
  'test/unit/shell/registryService.swap.test.ts', // starts the registry service, and swaps the website's session under it
  'test/unit/store/fileStore-onboarding.test.ts', // opens and completes onboarding through the open store
  'test/unit/store/fileStore-typesGate.test.ts', // completes onboarding through the open store in one test
  'test/unit/store/fileStore.test.ts', // opens through the open store in some tests
  'test/unit/store/registryStore.test.ts', // starts the registry service in some tests
];

/** The real shell entry points a shell test calls or renders; importing `currentSession` alone is not one. */
export const SHELL_ENTRY =
  /useOpenStore\.getState\(\)\.(open|openPickedFolder|openRecent|reopenFolder|pickCopy|resolveReplace|openCopy|completeOnboarding|cancelOnboarding)\(|startRegistryService\(|replaceSession\(|renderInShell\(|<ProjectGate\b|<App\b/;
