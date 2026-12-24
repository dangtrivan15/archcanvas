// Which tests may reach the default session (TEST_EXEMPT), and which reach the website's session through
// the shell (SHELL_TESTS). The session reach guard reads both lists. The codemod
// (scripts/codemods/tests-to-sessions.ts) reads TEST_EXEMPT only. The probe config (vitest.config.probe.ts)
// excludes TEST_EXEMPT only, because under the probe the website's session is its own and SHELL_TESTS files
// run there. Phase 6 empties TEST_EXEMPT along with the statics; SHELL_TESTS outlives Phase 6, since shell
// code still acts on the website's session.

/**
 * Tests that keep the default session until Phase 6, because the default session, or text that names
 * it, is what they test. Each entry must still reach it, so a converted file leaves the list.
 */
export const TEST_EXEMPT: readonly string[] = [
  'test/unit/sessionReachGuard.test.ts', // the guard: its patterns are string literals
  'test/unit/codemods/testsToSessions.test.ts', // the codemod's fixtures are test source that holds the patterns
  'test/unit/session/bridge.test.tsx', // tests the bridge that defines the default session
  'test/unit/session/importOrder-storeFirst.test.ts', // the import order of a store module and the session modules is the test
  'test/unit/session/importOrder-sessionFirst.test.ts', // the same, the other way round
  'test/unit/session/writability.test.tsx', // sets the default view-only to prove a session asks itself
  // Two-session tests whose session A is the default on purpose: a write that falls back lands in A.
  'test/components/canvas/UnavailableCanvas.session.test.tsx', // A is the default
  'test/components/panels/panels.session.test.tsx', // A is the default
  'test/unit/components/canvas/useCanvasInteractions.session.test.tsx', // A is the default
  'test/unit/components/canvas/useCanvasKeyboard.session.test.tsx', // A is the default
  'test/unit/components/canvas/useCanvasNavigation.session.test.tsx', // A is the default
  'test/unit/components/canvas/useCanvasRenderer.session.test.tsx', // A is the default
  'test/unit/components/canvas/useLateTypesRefit.session.test.tsx', // A is the default
  'test/unit/components/canvas/ZoneMoveDialog.session.test.tsx', // A is the default
  'test/unit/components/layout/checkForUpdatesFromMenu.session.test.ts', // A is the default
  'test/unit/components/layout/FileErrorBanner.session.test.tsx', // A is the default
  'test/unit/components/layout/NodeTypeOverlay.session.test.tsx', // A is the default
  'test/unit/components/layout/TopMenubar.session.test.tsx', // A is the default
  'test/unit/components/shared/CommandPalette.session.test.tsx', // A is the default
  'test/unit/hooks/useAppKeyboard.session.test.tsx', // A is the default
];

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
