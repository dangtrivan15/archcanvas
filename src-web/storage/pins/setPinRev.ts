import { isMap, isNode, isScalar, parseDocument, Scalar, type Pair, type YAMLMap } from 'yaml';

/** Whether two parsed YAML values hold the same data; key order does not matter. */
function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameData(x, b[i]));
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every((k) => Object.hasOwn(b, k) && sameData((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}

type Parsed = { projects?: Record<string, Record<string, unknown> | undefined> };

/**
 * `data` without `projects.<name>.rev`. Only the objects on that path are copied, so a value
 * shared with another place through an alias is still compared there.
 */
function withoutRev(data: unknown, name: string): unknown {
  const projects = (data as Parsed | null)?.projects;
  const entry = projects?.[name];
  if (typeof entry !== 'object' || entry === null) return data;
  const { rev: _rev, ...rest } = entry;
  return { ...(data as object), projects: { ...projects, [name]: rest } };
}

/** The line break `text` uses at `eol` (the index of a `\n`). */
const breakAt = (text: string, eol: number) => (eol > 0 && text[eol - 1] === '\r' ? '\r\n' : '\n');

/** `rev:` with a null value (empty, `~`, `null`): becomes `rev: <rev>`, a same-line comment kept apart by a space. */
function fillNull(text: string, key: Scalar, value: Scalar, rev: string): string {
  const keyEnd = key.range?.[1];
  const range = value.range;
  if (keyEnd === undefined || !range) throw new Error('rev has no position in the file');
  const colon = text.indexOf(':', keyEnd);
  if (colon < 0 || colon > range[0]) throw new Error('rev has no position in the file');
  if (range[1] > range[0]) return `${text.slice(0, colon + 1)} ${rev}${text.slice(range[1])}`;
  let end = colon + 1;
  while (text[end] === ' ' || text[end] === '\t') end++;
  const next = text[end];
  const gap = next === undefined || next === '\n' || next === '\r' ? '' : ' ';
  return `${text.slice(0, colon + 1)} ${rev}${gap}${text.slice(end)}`;
}

/** Whether `pair`'s value is a scalar written on one line, so a line can follow it. */
function oneLineScalar(text: string, pair: Pair | undefined): pair is Pair<unknown, Scalar> {
  if (!pair || !isScalar(pair.value) || !pair.value.range) return false;
  if (pair.value.type === Scalar.BLOCK_FOLDED || pair.value.type === Scalar.BLOCK_LITERAL) return false;
  const [start, end] = pair.value.range;
  return !text.slice(start, end).includes('\n');
}

/**
 * A new `rev:` line in a block entry: right after the `git:` line when that value is a one-line
 * scalar, otherwise above the entry's first key. Never after the entry's last value, which may
 * run over several lines.
 */
function insertBlock(text: string, entry: YAMLMap, name: string, rev: string): string {
  const firstKey = entry.items[0]?.key;
  const keyStart = isNode(firstKey) ? firstKey.range?.[0] : undefined;
  if (keyStart === undefined) throw new Error(`projects.${name} has no key position`);
  const lineStart = text.lastIndexOf('\n', keyStart - 1) + 1;
  const indent = text.slice(lineStart, keyStart);

  const git = entry.items.find((p) => isScalar(p.key) && p.key.value === 'git');
  if (oneLineScalar(text, git)) {
    const eol = text.indexOf('\n', git.value!.range![1]);
    if (eol < 0) return `${text}\n${indent}rev: ${rev}`;
    return `${text.slice(0, eol + 1)}${indent}rev: ${rev}${breakAt(text, eol)}${text.slice(eol + 1)}`;
  }
  const eol = text.indexOf('\n', keyStart);
  const nl = eol < 0 ? '\n' : breakAt(text, eol);
  return `${text.slice(0, lineStart)}${indent}rev: ${rev}${nl}${text.slice(lineStart)}`;
}

function splice(text: string, entry: YAMLMap, name: string, rev: string): string {
  const existing = entry.items.find((p) => isScalar(p.key) && p.key.value === 'rev');
  if (existing) {
    const value = existing.value;
    if (!isScalar(value) || !value.range) throw new Error(`projects.${name}.rev is not a scalar`);
    if (value.value === null) return fillNull(text, existing.key as Scalar, value, rev);
    return text.slice(0, value.range[0]) + rev + text.slice(value.range[1]);
  }
  if (!entry.flow) return insertBlock(text, entry, name, rev);

  const last = entry.items[entry.items.length - 1];
  const lastValue = last?.value;
  const valueRange = isNode(lastValue) ? lastValue.range : null;
  if (!last || !valueRange) throw new Error(`projects.${name} is empty`);
  // Right after the last value, ahead of any space before the closing brace.
  return `${text.slice(0, valueRange[1])}, rev: ${rev}${text.slice(valueRange[1])}`;
}

/**
 * Sets `projects.<name>.rev` by splicing the source text, so comments, key order
 * and formatting elsewhere stay byte-for-byte. Throws when `projects:` or the
 * entry is missing, or the entry is not a mapping, and when the spliced text
 * would not parse to the same data with only that `rev` set.
 */
export function setPinRev(text: string, name: string, rev: string): string {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error(`cannot parse the file: ${doc.errors[0].message}`);
  const projects = doc.get('projects', true);
  if (!isMap(projects)) throw new Error('no projects: mapping in the file');
  const entry = projects.get(name, true);
  if (entry === undefined) throw new Error(`projects.${name} is not declared`);
  if (!isMap(entry)) throw new Error(`projects.${name} is not a mapping`);

  const out = splice(text, entry, name, rev);

  const after = parseDocument(out);
  const got: unknown = after.errors.length === 0 ? after.toJS() : null;
  const entryOf = (data: unknown) => (data as Parsed | null)?.projects?.[name];
  if (entryOf(got)?.rev !== rev || !sameData(withoutRev(got, name), withoutRev(doc.toJS(), name))) {
    throw new Error('the new rev could not be written without changing anything else in the file; set rev by hand');
  }
  return out;
}
