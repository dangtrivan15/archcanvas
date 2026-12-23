export interface FileSystem {
  /** Set on file systems that reject writes; see `isWritable`. */
  readonly readOnly?: true;
  getName(): string;
  /** Return the absolute filesystem path to the project root, or null if unavailable (Web/InMemory). */
  getPath(): string | null;
  readFile(path: string): Promise<string>;
  /** Read raw bytes at `path` (binary content, e.g. git objects). */
  readFileBytes(path: string): Promise<Uint8Array>;
  /** Metadata for `path`. Throws an ENOENT-coded error when the path does not exist. */
  stat(path: string): Promise<{ type: 'file' | 'directory'; size: number; mtimeMs: number }>;
  writeFile(path: string, content: string): Promise<void>;
  listFiles(path: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  /** List direct entries (files and directories) under `path`. */
  listEntries(path: string): Promise<{ name: string; type: 'file' | 'directory' }[]>;
  /** List all file paths under `path` recursively, relative to project root. */
  listFilesRecursive(path: string, ignore?: string[]): Promise<string[]>;
  /** Delete a file at `path`. Throws if the file does not exist. */
  deleteFile(path: string): Promise<void>;
}

/**
 * False for a file system that refuses every write whatever anyone asks (a copy's files, a pinned base). Whether a
 * project may be written is the session's answer (`Session.canEdit`, and the write gate it puts over the files).
 */
export function isWritable(fs: FileSystem): boolean {
  return fs.readOnly !== true;
}
