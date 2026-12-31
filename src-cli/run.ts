import { findCommand, parseArgs, type FlagSpec, type ParsedArgs } from './args';
import { CliError, EXIT, envelope } from './output';
import { findRoot } from './project';
import { validateCommand } from './commands/validate';
import { installCommand, searchCommand } from './commands/registry';
import { catalogCommand } from './commands/catalog';
import { guideCommand } from './commands/guide';
import { zonesCommand } from './commands/zones';
import { crossingsCommand } from './commands/crossings';
import { placementCommand } from './commands/placement';
import { resolveCommand } from './commands/resolve';
import { updateCommand } from './commands/update';
import { fmtCommand } from './commands/fmt';
import { migrateCommand } from './commands/migrate';
import pkg from '../package.json';

export interface CliIo {
  stdout(s: string): void;
  stderr(s: string): void;
  cwd: string;
  /** Registry requests and GitHub requests for pinned projects; the global `fetch` when absent. */
  fetch?: typeof fetch;
  /** Where `GH_TOKEN` and `GITHUB_TOKEN` are read; `process.env` when absent. */
  env?: Record<string, string | undefined>;
  /** The last place a token comes from; `gh auth token` when absent. */
  ghAuthToken?: () => Promise<string | undefined>;
}

export interface CommandContext {
  args: ParsedArgs;
  io: CliIo;
  root(): string;
}

export interface CommandOutcome {
  result: unknown;
  text: string;
  exitCode: 0 | 1;
}

export interface CommandSpec {
  name: string;
  summary: string;
  flags: FlagSpec[];
  positionals: { min: number; max: number };
  run(ctx: CommandContext): Promise<CommandOutcome>;
}

const versionCommand: CommandSpec = {
  name: 'version',
  summary: 'Print the CLI version and supported formats',
  flags: [],
  positionals: { min: 0, max: 0 },
  async run() {
    const result = {
      cli: pkg.version,
      json: 'v1',
      formats: { canvas: ['v0', 'v1'], layout: ['v1'] },
    };
    return { result, text: `archcanvas ${pkg.version}`, exitCode: 0 };
  },
};

export const COMMANDS: CommandSpec[] = [
  versionCommand,
  validateCommand,
  catalogCommand,
  searchCommand,
  installCommand,
  guideCommand,
  zonesCommand,
  crossingsCommand,
  placementCommand,
  resolveCommand,
  updateCommand,
  fmtCommand,
  migrateCommand,
];

function helpText(commands: readonly CommandSpec[]): string {
  const width = Math.max(...commands.map((c) => c.name.length));
  const lines = commands.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`);
  return [
    'Usage: archcanvas <command> [options]',
    '',
    'Commands:',
    ...lines,
    '',
    'Global options:',
    '  --root <dir>           Project root (default: nearest folder upward with an ArchCanvas project)',
    '  --json                 Emit a single JSON document on stdout',
    '  --help                 Show this help',
    '',
    'Environment:',
    '  GH_TOKEN, GITHUB_TOKEN GitHub token for pinned projects (else the output of gh auth token)',
  ].join('\n');
}

const CONSOLE_METHODS = ['log', 'info', 'warn', 'debug'] as const;

export async function run(
  argv: string[],
  io: CliIo,
  commands: readonly CommandSpec[] = COMMANDS,
): Promise<number> {
  const saved = CONSOLE_METHODS.map((m) => console[m]);
  const toStderr = (...parts: unknown[]) => io.stderr(parts.map(String).join(' ') + '\n');
  for (const m of CONSOLE_METHODS) console[m] = toStderr;

  let json = argv.includes('--json');
  // Named before flags are parsed, so a usage error still reports its command.
  const command = findCommand(argv, commands) ?? 'help';
  let memo: string | undefined;
  try {
    const args = parseArgs(argv, commands);
    json = args.global.json;

    if (args.global.help) {
      const usage = helpText(commands);
      io.stdout((json ? envelope(command, undefined, { result: { usage } }) : usage) + '\n');
      return EXIT.OK;
    }
    if (!args.command) {
      if (json) throw new CliError('usage', 'No command given; run archcanvas --help for the list');
      io.stdout(helpText(commands) + '\n');
      return EXIT.CANNOT_EVALUATE;
    }
    const spec = commands.find((c) => c.name === args.command);
    if (!spec) throw new CliError('usage', `Unknown command: ${args.command}`);

    const ctx: CommandContext = {
      args,
      io,
      root: () => (memo ??= findRoot(io.cwd, args.global.root)),
    };
    const outcome = await spec.run(ctx);
    io.stdout((json ? envelope(command, memo, { result: outcome.result }) : outcome.text) + '\n');
    return outcome.exitCode;
  } catch (e) {
    const err = e instanceof CliError ? e : new CliError('internal', e instanceof Error ? e.message : String(e));
    if (json) io.stdout(envelope(command, memo, { error: { code: err.code, message: err.message } }) + '\n');
    else io.stderr(`error (${err.code}): ${err.message}\n`);
    return EXIT.CANNOT_EVALUATE;
  } finally {
    CONSOLE_METHODS.forEach((m, i) => {
      console[m] = saved[i] as never;
    });
  }
}
