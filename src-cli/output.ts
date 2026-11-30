export const EXIT = { OK: 0, FINDINGS: 1, CANNOT_EVALUATE: 2 } as const;

/** An error that maps to exit code 2 and an error envelope under `--json`. */
export class CliError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'CliError';
  }
}

export function envelope(
  command: string,
  root: string | null,
  body: { result: unknown } | { error: { code: string; message: string } },
): string {
  return JSON.stringify({ apiVersion: 'v1', command, root, ...body }, null, 2);
}
