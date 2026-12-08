/**
 * Abstraction for file save dialogs.
 * Mirrors the FilePicker pattern — the web implementation uses the File System
 * Access API with an `<a>` fallback.
 */

export interface FileSaveOptions {
  /** Suggested file name (e.g. "architecture.png") */
  defaultName: string;
  /** MIME type of the data being saved */
  mimeType: string;
  /** File extension filters for save dialogs */
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface FileSaver {
  /** Save a Blob to a user-chosen location. Returns true if saved, false if cancelled. */
  saveBlob(blob: Blob, options: FileSaveOptions): Promise<boolean>;
  /** Save a UTF-8 string to a user-chosen location. Returns true if saved, false if cancelled. */
  saveText(text: string, options: FileSaveOptions): Promise<boolean>;
}

/**
 * Web implementation — uses the File System Access API's showSaveFilePicker(),
 * with an `<a download>` fallback for browsers that don't support it (e.g. Firefox).
 */
class WebFileSaver implements FileSaver {
  async saveBlob(blob: Blob, options: FileSaveOptions): Promise<boolean> {
    // Try File System Access API first
    if ('showSaveFilePicker' in window) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const handle = await (window as any).showSaveFilePicker({
          suggestedName: options.defaultName,
          types: options.filters?.map((f) => ({
            description: f.name,
            accept: { [options.mimeType]: f.extensions.map((e) => `.${e}`) },
          })),
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return true;
      } catch (err) {
        // User cancelled → return false; actual errors → fall through to anchor
        if (err instanceof DOMException && err.name === 'AbortError') {
          return false;
        }
        // Fall through to anchor download fallback
      }
    }

    // Fallback: <a download> trick
    return this.downloadViaAnchor(blob, options.defaultName);
  }

  async saveText(text: string, options: FileSaveOptions): Promise<boolean> {
    const blob = new Blob([text], { type: options.mimeType });
    return this.saveBlob(blob, options);
  }

  private downloadViaAnchor(blob: Blob, filename: string): boolean {
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      // Clean up asynchronously to allow the download to start
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 100);
      return true;
    } catch {
      URL.revokeObjectURL(url);
      return false;
    }
  }
}

/**
 * Return the FileSaver implementation.
 * Accepts an override for testability (dependency injection).
 */
export function createFileSaver(override?: FileSaver): FileSaver {
  if (override) return override;

  return new WebFileSaver();
}
