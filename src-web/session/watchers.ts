import { watchProjectFiles, watchProjectTypes } from '../store/diskSyncWatch';
import { subscribeValidationAutoRun } from '../store/validationStore';
import type { Session } from './session';

const started = new WeakSet<Session>();

/**
 * Starts what a session does on its own while a project is open: watching the project's files
 * and its own node types for outside edits, and re-running validation as the project changes.
 * Once per session, and all of it stops when the session is disposed. A shell calls this for each
 * session it creates, so a session never depends on which page effects happen to be mounted.
 */
export function startSessionWatchers(session: Session): void {
  if (session.disposed || started.has(session)) return;
  started.add(session);
  // One entry per stop, so a stop that throws on dispose never keeps the others from running.
  session.own(watchProjectFiles(session));
  // Opening a project loads its own types (fileStore.loadProject); once it is open, watch them.
  session.own(watchProjectTypes(session));
  session.own(subscribeValidationAutoRun(session));
}
