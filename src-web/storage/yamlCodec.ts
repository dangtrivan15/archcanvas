import { yamlErrorsText } from './errorText';
import { Document, isMap, isScalar, parseDocument, stringify } from 'yaml';
import type { z } from 'zod/v4';
import {
  Canvas,
  type Canvas as CanvasFileType,
  type PatchCanvas as PatchCanvasType,
} from '../types';

export interface ParsedCanvas<T = CanvasFileType> {
  data: T;
  doc: Document;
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

export const SUPPORTED_CANVAS_VERSIONS: readonly string[] = ['v1'];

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

  return { data: result.data, doc };
}

/** Validates against `Canvas` unless another schema is given (e.g. `PatchCanvas` for patch files). */
export function serializeCanvas(
  data: CanvasFileType | PatchCanvasType,
  doc?: Document,
  schema: z.ZodType = Canvas,
): string {
  const result = schema.safeParse(data) as z.ZodSafeParseResult<Record<string, unknown>>;

  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${formatPath(i.path)}: ${i.message}`)
      .join(', ');
    throw new SerializeError(`Schema validation failed: ${issues}`);
  }

  if (doc) {
    // Field-level merge: update each top-level key individually
    // to preserve comments, key ordering, and formatting on unchanged sections
    const root = doc.contents;
    if (isMap(root)) {
      for (const key of Object.keys(result.data)) {
        const value = result.data[key as keyof typeof result.data];
        if (value !== undefined) {
          doc.set(key, doc.createNode(value));
        }
      }
      // Remove keys that are no longer in data
      // Collect first, then delete to avoid mutating during iteration
      const dataKeys = new Set(Object.keys(result.data));
      const keysToDelete = root.items
        .map((item) => (isScalar(item.key) ? item.key.value : item.key))
        .filter((k): k is string => typeof k === 'string' && !dataKeys.has(k));
      for (const k of keysToDelete) {
        doc.delete(k);
      }
    } else {
      doc.contents = doc.createNode(result.data);
    }
    return doc.toString();
  }

  return stringify(result.data, {
    indent: 2,
    lineWidth: 0,
    defaultKeyType: 'PLAIN',
    defaultStringType: 'PLAIN',
  });
}
