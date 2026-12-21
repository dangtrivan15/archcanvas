// The one place that names the project folder. Every path inside it is built from here.
export const PROJECT_FOLDER = 'archcanvas';

export const MAIN_PATH = `${PROJECT_FOLDER}/main.yaml`;

/** A path inside the project folder; `projectPath('')` is the folder with a trailing slash. */
export function projectPath(rel: string): string {
  return `${PROJECT_FOLDER}/${rel}`;
}

/** The identity line a project's `main.yaml` carries; without it the folder is someone else's. */
export const PROJECT_API_VERSION = 'archcanvas/v1';

// YAML's `key: value`: a space after the colon, and a comment only after a space.
const MANIFEST_LINE = /^apiVersion:[ \t]+(['"]?)archcanvas\/v1\1(?:[ \t]+#.*)?[ \t]*$/;

/** True when a line at column 0 says `apiVersion: archcanvas/v1`. It does not parse YAML. */
export function isProjectManifest(text: string): boolean {
  const body = text.startsWith('\uFEFF') ? text.slice(1) : text;
  return body.split('\n').some((line) => MANIFEST_LINE.test(line.replace(/\r$/, '')));
}
