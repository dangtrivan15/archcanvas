import { isMap, isNode, isScalar, parseDocument } from 'yaml';

/**
 * Sets `projects.<name>.rev` by splicing the source text, so comments, key order
 * and formatting elsewhere stay byte-for-byte. Throws when `projects:` or the
 * entry is missing, or the entry is not a mapping.
 */
export function setPinRev(text: string, name: string, rev: string): string {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error(`cannot parse the file: ${doc.errors[0].message}`);
  const projects = doc.get('projects', true);
  if (!isMap(projects)) throw new Error('no projects: mapping in the file');
  const entry = projects.get(name, true);
  if (entry === undefined) throw new Error(`projects.${name} is not declared`);
  if (!isMap(entry)) throw new Error(`projects.${name} is not a mapping`);

  const existing = entry.items.find((p) => isScalar(p.key) && p.key.value === 'rev');
  if (existing) {
    const range = isScalar(existing.value) ? existing.value.range : null;
    if (!range) throw new Error(`projects.${name}.rev is not a scalar`);
    return text.slice(0, range[0]) + rev + text.slice(range[1]);
  }

  const last = entry.items[entry.items.length - 1];
  const lastValue = last?.value;
  const valueRange = isNode(lastValue) ? lastValue.range : null;
  if (!last || !valueRange) throw new Error(`projects.${name} is empty`);

  if (entry.flow) {
    // Right after the last value, ahead of any space before the closing brace.
    return `${text.slice(0, valueRange[1])}, rev: ${rev}${text.slice(valueRange[1])}`;
  }

  const firstKey = entry.items[0].key;
  const keyStart = isNode(firstKey) ? firstKey.range?.[0] : undefined;
  if (keyStart === undefined) throw new Error(`projects.${name} has no key position`);
  const lineStart = text.lastIndexOf('\n', keyStart - 1) + 1;
  const indent = text.slice(lineStart, keyStart);
  // After the end of the last value's line, so a trailing comment stays on that line.
  const eol = text.indexOf('\n', valueRange[1]);
  let insertAt = eol < 0 ? text.length : eol;
  if (insertAt > 0 && text[insertAt - 1] === '\r') insertAt -= 1;
  return `${text.slice(0, insertAt)}\n${indent}rev: ${rev}${text.slice(insertAt)}`;
}
