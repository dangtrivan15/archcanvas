import { writeFileSync } from 'node:fs';

/** `text` with the project identity line: a column-0 `apiVersion: v1` becomes it, else it goes first. */
export function marked(text: string): string {
  if (/^apiVersion:[ \t]*archcanvas\/v1[ \t]*$/m.test(text)) return text;
  if (/^apiVersion: v1[ \t]*$/m.test(text)) return text.replace(/^apiVersion: v1[ \t]*$/m, 'apiVersion: archcanvas/v1');
  return `apiVersion: archcanvas/v1\n${text}`;
}

/** writeFileSync that marks a project's `archcanvas/main.yaml` as it writes it. */
export function writeProjectFile(path: string, data: string): void {
  writeFileSync(path, /archcanvas[\\/]main\.yaml$/.test(path) ? marked(data) : data);
}
