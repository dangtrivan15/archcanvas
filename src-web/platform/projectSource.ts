import { isWritable, type FileSystem } from './fileSystem';
import { readOnlyFileSystem } from './readOnlyFileSystem';

export { VIEW_ONLY_TEXT } from './readOnlyFileSystem';

export const NO_PROJECT_TEXT = 'This folder has no ArchCanvas project.';

export const NOT_A_PROJECT_TEXT =
  'This folder\'s archcanvas/main.yaml isn\'t an ArchCanvas project file: it has no "apiVersion: archcanvas/v1" line.';

export const PROJECT_FOLDER_PICKED_TEXT = "This is the project's archcanvas folder; open the folder that contains it.";

export type SourceKind = 'local-folder' | 'snapshot' | 'memory';

export interface Capabilities {
  write: boolean;
  watch: boolean;
}

/** Where a project's files come from, and what the session may do with them. Read capabilities at the moment of use. */
export interface ProjectSource {
  kind: SourceKind;
  fs: FileSystem;
  capabilities: Capabilities;
  name: string;
  /** Display text, for example "copied 2 h ago". */
  detail?: string;
}

export function localFolderSource(fs: FileSystem): ProjectSource {
  return { kind: 'local-folder', fs, capabilities: { write: isWritable(fs), watch: true }, name: fs.getName() };
}

/** A copy is never written and never watched; an already read-only file system is not wrapped twice. */
export function snapshotSource(fs: FileSystem, name: string, detail: string): ProjectSource {
  const readOnly = isWritable(fs) ? readOnlyFileSystem(fs) : fs;
  return { kind: 'snapshot', fs: readOnly, capabilities: { write: false, watch: false }, name, detail };
}

export function memorySource(fs: FileSystem, name?: string): ProjectSource {
  return { kind: 'memory', fs, capabilities: { write: isWritable(fs), watch: true }, name: name ?? fs.getName() };
}
