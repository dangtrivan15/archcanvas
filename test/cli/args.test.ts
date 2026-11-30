import { describe, it, expect } from 'vitest';
import { findCommand, parseArgs } from '../../src-cli/args';
import { COMMANDS } from '../../src-cli/run';
import { CliError } from '../../src-cli/output';

function usageError(argv: string[]): CliError {
  try {
    parseArgs(argv, COMMANDS);
  } catch (e) {
    return e as CliError;
  }
  throw new Error('expected parseArgs to throw');
}

describe('parseArgs', () => {
  it('parses --json and --root before or after the command', () => {
    const a = parseArgs(['--json', '--root', '/p', 'validate'], COMMANDS);
    const b = parseArgs(['validate', '--root=/p', '--json'], COMMANDS);
    for (const r of [a, b]) {
      expect(r.command).toBe('validate');
      expect(r.global.json).toBe(true);
      expect(r.global.root).toBe('/p');
    }
  });

  it('collects repeatable --project name=path into a Map', () => {
    const r = parseArgs(['validate', '--project', 'a=../a', '--project', 'b=/b'], COMMANDS);
    expect(r.global.projects).toEqual(new Map([['a', '../a'], ['b', '/b']]));
  });

  it('rejects --project without "="', () => {
    const e = usageError(['validate', '--project', 'nope']);
    expect(e).toBeInstanceOf(CliError);
    expect(e.code).toBe('usage');
  });

  it('rejects an unknown flag', () => {
    expect(usageError(['validate', '--bogus']).code).toBe('usage');
  });

  it('rejects a value outside FlagSpec.values', () => {
    const cmds = [
      { name: 'x', summary: '', flags: [{ name: 'fmt', takesValue: true, values: ['a', 'b'] }], positionals: { min: 0, max: 0 }, run: async () => ({ result: null, text: '', exitCode: 0 as const }) },
    ];
    try {
      parseArgs(['x', '--fmt', 'c'], cmds);
      throw new Error('expected throw');
    } catch (e) {
      expect((e as CliError).code).toBe('usage');
    }
  });

  it('accepts a command flag and its value before the command', () => {
    const r = parseArgs(['--fail-on', 'warning', 'validate'], COMMANDS);
    expect(r.command).toBe('validate');
    expect(r.flags['fail-on']).toBe('warning');
    expect(r.positionals).toEqual([]);
    const c = parseArgs(['--deployment', 'cluster', 'crossings', '--json'], COMMANDS);
    expect(c.command).toBe('crossings');
    expect(c.flags.deployment).toBe('cluster');
  });

  it('findCommand skips the values of every valued flag', () => {
    expect(findCommand(['--fail-on', 'warning', 'validate'], COMMANDS)).toBe('validate');
    expect(findCommand(['--root', '/p', '--json', 'placement', 'main:a'], COMMANDS)).toBe('placement');
    expect(findCommand(['--json'], COMMANDS)).toBeUndefined();
  });
});
