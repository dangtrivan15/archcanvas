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
  'test/store/registryStore-viewOnly.shell.test.ts', // starts the registry service, then opens a view-only and a writable project under it
  'test/store/viewOnlyWriters.shell.test.ts', // completes onboarding on a view-only source through the open store
  'test/unit/shell/currentSession.test.ts', // replaces the website's session
  'test/unit/shell/openStore.test.tsx', // the open store itself
  'test/unit/shell/openStore-copies.test.tsx', // the open store's copies
  'test/unit/shell/openStore-freshSession.test.tsx', // each open through the open store swaps the website's session
  'test/unit/shell/windowHooks.test.ts', // replaces the website's session, to see the window hooks follow it
  'test/unit/shell/registryService.remoteStatus.test.ts', // starts the registry service; it names no session store
  'test/unit/shell/registryService.test.ts', // starts the registry service
  'test/unit/shell/registryService.swap.test.ts', // starts the registry service, and swaps the website's session under it
  'test/unit/store/fileStore-onboarding.test.ts', // opens and completes onboarding through the open store
  'test/unit/store/fileStore-typesGate.shell.test.ts', // completes onboarding through the open store, which loads the types
  'test/unit/store/fileStore.shell.test.ts', // opens, saves and lists recents through the open store
  'test/unit/store/registryStore.shell.test.ts', // starts the registry service, whose follow-up work a types load starts
];

/** The real shell entry points a shell test calls or renders; importing `currentSession` alone is not one. */
export const SHELL_ENTRY =
  /useOpenStore\.getState\(\)\.(open|openPickedFolder|openRecent|reopenFolder|pickCopy|resolveReplace|openCopy|completeOnboarding|cancelOnboarding)\(|startRegistryService\(|replaceSession\(|renderInShell\(|<ProjectGate\b|<App\b/;
