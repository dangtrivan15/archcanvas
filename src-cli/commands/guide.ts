import { GUIDE_MARKDOWN } from '../guide';
import type { CommandSpec } from '../run';

export const guideCommand: CommandSpec = {
  name: 'guide',
  summary: 'Print the format guide for AI agents that write .archcanvas/ YAML',
  flags: [],
  positionals: { min: 0, max: 0 },
  async run() {
    return {
      result: { format: 'markdown', content: GUIDE_MARKDOWN },
      text: GUIDE_MARKDOWN,
      exitCode: 0,
    };
  },
};
