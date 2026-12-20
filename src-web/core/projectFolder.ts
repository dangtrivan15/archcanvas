// The one place that names the project folder. Every path inside it is built from here.
export const PROJECT_FOLDER = '.archcanvas';

export const MAIN_PATH = `${PROJECT_FOLDER}/main.yaml`;

/** A path inside the project folder; `projectPath('')` is the folder with a trailing slash. */
export function projectPath(rel: string): string {
  return `${PROJECT_FOLDER}/${rel}`;
}
