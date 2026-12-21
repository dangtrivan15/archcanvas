import { yamlErrorsText } from './errorText';
import { PROJECT_API_VERSION } from '../core/projectFolder';
import { LineCounter, Parser, parseDocument, stringify } from 'yaml';
import type { z } from 'zod/v4';
import {
  Canvas,
  type Canvas as CanvasFileType,
  type PatchCanvas as PatchCanvasType,
} from '../types';

export interface ParsedCanvas<T = CanvasFileType> {
  data: T;
}

export type ParseErrorCode = 'file-unparseable' | 'file-invalid' | 'version-unsupported';

export class ParseError extends Error {
  readonly code: ParseErrorCode;
  constructor(message: string, code: ParseErrorCode = 'file-invalid') {
    super(message);
    this.name = 'ParseError';
    this.code = code;
  }
}

export const SUPPORTED_CANVAS_VERSIONS: readonly string[] = ['v1', PROJECT_API_VERSION];

/** A canvas with no `apiVersion` is v0 (the pre-versioning format). */
export function canvasVersionOf(raw: unknown): 'v0' | 'v1' | { unsupported: string } {
  if (typeof raw !== 'object' || raw === null) return 'v0';
  const v = (raw as Record<string, unknown>).apiVersion;
  if (v === undefined) return 'v0';
  if (typeof v === 'string' && SUPPORTED_CANVAS_VERSIONS.includes(v)) return 'v1';
  return { unsupported: String(v) };
}

const CONFLICT_MARKER = /^(<{7}|={7}|>{7})( |$)/;

/** True when any line starts with a git merge-conflict marker (LF or CRLF files). */
export function hasConflictMarkers(text: string): boolean {
  return text.split('\n').some((line) => CONFLICT_MARKER.test(line.replace(/\r$/, '')));
}

export class SerializeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SerializeError';
  }
}

function formatPath(path: PropertyKey[]): string {
  return path.reduce<string>((acc, segment) => {
    if (typeof segment === 'number') return `${acc}[${segment}]`;
    return acc ? `${acc}.${String(segment)}` : String(segment);
  }, '');
}

/**
 * Where the first `__proto__` key sits, or undefined. Schema parsing copies keys
 * by assignment, which would install that value as the object's prototype.
 * Each object is visited once: a recursive alias (`&x { self: *x }`) parses to a
 * circular object, which the schema check then rejects.
 */
function protoKeyPath(value: unknown, path: PropertyKey[] = [], seen = new WeakSet<object>()): string | undefined {
  if (typeof value !== 'object' || value === null || seen.has(value)) return undefined;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const at = protoKeyPath(item, [...path, i], seen);
      if (at !== undefined) return at;
    }
    return undefined;
  }
  if (Object.hasOwn(value, '__proto__')) return formatPath([...path, '__proto__']);
  for (const [key, item] of Object.entries(value)) {
    const at = protoKeyPath(item, [...path, key], seen);
    if (at !== undefined) return at;
  }
  return undefined;
}

/** Validates against `Canvas` unless another schema is given (e.g. `PatchCanvas` for patch files). */
export function parseCanvas(yamlContent: string): ParsedCanvas;
export function parseCanvas<T>(yamlContent: string, schema: z.ZodType<T>): ParsedCanvas<T>;
export function parseCanvas(yamlContent: string, schema: z.ZodType = Canvas): ParsedCanvas<unknown> {
  const text = yamlContent.charCodeAt(0) === 0xfeff ? yamlContent.slice(1) : yamlContent;

  if (hasConflictMarkers(text)) {
    throw new ParseError('File contains merge-conflict markers', 'file-unparseable');
  }

  const doc = parseDocument(text);

  if (doc.errors.length > 0) {
    throw new ParseError(
      `Invalid YAML: ${yamlErrorsText(doc.errors)}`,
      'file-unparseable',
    );
  }

  const raw = doc.toJSON();
  const version = canvasVersionOf(raw);
  if (typeof version === 'object') {
    throw new ParseError(
      `Unsupported apiVersion '${version.unsupported}' (supported: ${SUPPORTED_CANVAS_VERSIONS.join(', ')})`,
      'version-unsupported',
    );
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ParseError('Document is empty or not a mapping', 'file-invalid');
  }

  const proto = protoKeyPath(raw);
  if (proto !== undefined) {
    throw new ParseError(`Key '__proto__' is not allowed (at ${proto})`, 'file-invalid');
  }

  const result = schema.safeParse(raw);

  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${formatPath(i.path)}: ${i.message}`)
      .join(', ');
    throw new ParseError(`Schema validation failed: ${issues}`, 'file-invalid');
  }

  return { data: result.data };
}

/** Validates against `Canvas` unless another schema is given (e.g. `PatchCanvas` for patch files). */
export function serializeCanvas(data: CanvasFileType | PatchCanvasType, schema: z.ZodType = Canvas): string {
  const result = schema.safeParse(data) as z.ZodSafeParseResult<Record<string, unknown>>;

  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${formatPath(i.path)}: ${i.message}`)
      .join(', ');
    throw new SerializeError(`Schema validation failed: ${issues}`);
  }

  return stringify(result.data, {
    indent: 2,
    lineWidth: 0,
    defaultKeyType: 'PLAIN',
    defaultStringType: 'PLAIN',
  });
}

/**
 * The 1-based line of every YAML comment in `text`, in order. Read from the syntax
 * tree, so a `#` inside a plain, quoted or block scalar is not a comment.
 */
export function commentLines(text: string): number[] {
  const lineCounter = new LineCounter();
  const tokens = [...new Parser(lineCounter.addNewLine).parse(text)];
  const lines = new Set<number>();
  const visit = (token: unknown): void => {
    if (typeof token !== 'object' || token === null) return;
    const { type, offset } = token as { type?: unknown; offset?: unknown };
    if (type === 'comment' && typeof offset === 'number') lines.add(lineCounter.linePos(offset).line);
    for (const child of Object.values(token)) visit(child);
  };
  visit(tokens);
  return [...lines].sort((a, b) => a - b);
}
