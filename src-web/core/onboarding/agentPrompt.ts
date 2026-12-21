import { GUIDE_MARKDOWN } from '@/core/agentGuide';

/** The prompt a user pastes into their coding agent to map the open project into `archcanvas/`. */
export function agentSetupPrompt(projectName: string, projectPath: string | null): string {
  const lines = [
    'Map the architecture of the codebase in this folder into ArchCanvas files.',
    '',
    `Project: ${projectName}`,
    ...(projectPath ? [`The project is at \`${projectPath}\`.`] : []),
    '',
    "ArchCanvas keeps the architecture as YAML files under `archcanvas/` at the project root. The ArchCanvas app is open on this project and reloads the files as you write them.",
    '',
    "1. Explore the project's structure, configuration and entry points.",
    '2. Edit `archcanvas/main.yaml` if it exists; otherwise create it. Its first line must be `apiVersion: archcanvas/v1`: that line is how ArchCanvas recognizes the project.',
    '3. Add a node for each major service, data store, queue and external system, and an edge for each way they communicate, with its protocol.',
    '4. Give a complex component its own canvas file and reference it from its parent.',
    '5. Do not write node positions; keep any that exist.',
    '6. If the `archcanvas` CLI is installed, run `archcanvas validate` and fix every finding.',
    '',
    'The file format is described below.',
  ];
  return `${lines.join('\n')}\n\n${GUIDE_MARKDOWN}`;
}
