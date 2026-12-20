// Files as `<input type="file" webkitdirectory>` hands them over: each carries its path from the picked folder.

export function fileAt(path: string, content: string | Uint8Array = ''): File {
  const file = new File([content as BlobPart], path.slice(path.lastIndexOf('/') + 1));
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}

export function pick(files: Record<string, string | Uint8Array>): File[] {
  return Object.entries(files).map(([path, content]) => fileAt(path, content));
}

/** A file whose every read is counted; `size` is reported without holding that many bytes. */
export function watchedFile(path: string, reads: { count: number }, size = 10): File {
  const file = fileAt(path);
  const read = () => {
    reads.count += 1;
    return Promise.reject(new Error(`${path} must not be read`));
  };
  for (const method of ['text', 'arrayBuffer', 'bytes', 'stream', 'slice'] as const) {
    Object.defineProperty(file, method, { value: read });
  }
  Object.defineProperty(file, 'size', { value: size });
  return file;
}
