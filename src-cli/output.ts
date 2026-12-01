export const EXIT = { OK: 0, FINDINGS: 1, CANNOT_EVALUATE: 2 } as const;

/** An error that maps to exit code 2 and an error envelope under `--json`. */
export class CliError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'CliError';
  }
}

/** `root` is omitted when no project root was resolved; JSON keys are omitted, never null. */
export function envelope(
  command: string,
  root: string | undefined,
  body: { result: unknown } | { error: { code: string; message: string } },
): string {
  return JSON.stringify({ apiVersion: 'v1', command, ...(root !== undefined ? { root } : {}), ...body }, null, 2);
}
