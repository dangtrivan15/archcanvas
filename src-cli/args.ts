import { CliError } from './output';
import type { CommandSpec } from './run';

export interface FlagSpec {
  name: string;
  takesValue: boolean;
  repeatable?: boolean;
  values?: readonly string[];
}

export interface GlobalOptions {
  root?: string;
  json: boolean;
  projects: Map<string, string>;
  help: boolean;
}

export interface ParsedArgs {
  command?: string;
  global: GlobalOptions;
  flags: Record<string, string | string[] | true>;
  positionals: string[];
}

const GLOBAL_FLAGS: FlagSpec[] = [
  { name: 'root', takesValue: true },
  { name: 'json', takesValue: false },
  { name: 'project', takesValue: true, repeatable: true },
  { name: 'help', takesValue: false },
];

function usage(message: string): never {
  throw new CliError('usage', message);
}

/**
 * The command is the first token that is neither a flag nor a flag's value.
 * Valued flags of every command count, since one may come before its command.
 */
export function findCommand(argv: string[], commands: readonly CommandSpec[]): string | undefined {
  const valued = new Set(
    [...GLOBAL_FLAGS, ...commands.flatMap((c) => c.flags)].filter((f) => f.takesValue).map((f) => `--${f.name}`),
  );
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (valued.has(tok)) {
      i++;
      continue;
    }
    if (!tok.startsWith('-')) return tok;
  }
  return undefined;
}

export function parseArgs(argv: string[], commands: readonly CommandSpec[]): ParsedArgs {
  const command = findCommand(argv, commands);
  const spec = commands.find((c) => c.name === command);
  const specs = new Map<string, FlagSpec>();
  for (const f of [...GLOBAL_FLAGS, ...(spec?.flags ?? [])]) specs.set(f.name, f);

  const global: GlobalOptions = { json: false, projects: new Map(), help: false };
  const flags: Record<string, string | string[] | true> = {};
  const positionals: string[] = [];
  let commandSeen = false;

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (!tok.startsWith('--')) {
      if (!commandSeen && tok === command) commandSeen = true;
      else positionals.push(tok);
      continue;
    }
    const eq = tok.indexOf('=');
    const name = eq === -1 ? tok.slice(2) : tok.slice(2, eq);
    const flag = specs.get(name);
    if (!flag) usage(`Unknown flag: --${name}`);

    let value: string | undefined;
    if (flag.takesValue) {
      if (eq !== -1) value = tok.slice(eq + 1);
      else if (i + 1 < argv.length) value = argv[++i];
      else usage(`Flag --${name} requires a value`);
      if (flag.values && !flag.values.includes(value)) {
        usage(`Invalid value '${value}' for --${name} (expected one of: ${flag.values.join(', ')})`);
      }
    } else if (eq !== -1) {
      usage(`Flag --${name} does not take a value`);
    }

    if (name === 'json') global.json = true;
    else if (name === 'help') global.help = true;
    else if (name === 'root') global.root = value;
    else if (name === 'project') {
      const sep = value!.indexOf('=');
      if (sep <= 0) usage(`--project expects name=path, got '${value}'`);
      global.projects.set(value!.slice(0, sep), value!.slice(sep + 1));
    } else if (!flag.takesValue) {
      flags[name] = true;
    } else if (flag.repeatable) {
      const prev = flags[name];
      flags[name] = [...(Array.isArray(prev) ? prev : []), value!];
    } else {
      flags[name] = value!;
    }
  }

  if (spec && !global.help) {
    const { min, max } = spec.positionals;
    if (positionals.length < min || positionals.length > max) {
      usage(`'${spec.name}' expects ${min === max ? min : `${min}-${max}`} argument(s), got ${positionals.length}`);
    }
  }

  return { command, global, flags, positionals };
}
