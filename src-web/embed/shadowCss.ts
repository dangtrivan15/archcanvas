// The workbench stylesheet as the sheet a shadow root adopts. Inside a shadow root, `@property` and `@font-face` do
// nothing, `rem` follows the host page's root font size, viewport units follow the window rather than the box, and
// custom properties inherit from the host page through `all: initial`. toShadowCss rewrites the one compiled sheet
// for all of that, and adds the wall.
//
// Vite loads this from a config file (through shadowCssPlugin.ts), where the `@` alias doesn't exist: imports are
// relative.
import { FONT_FAMILY } from '../lib/fonts';

/**
 * The condition Tailwind 4.2 puts on its fallback block for browsers without `@property`, as `npm run build` prints
 * it. The dev server serves it spaced and with one pair of parentheses fewer, so it is compared ignoring both.
 */
const TAILWIND_GATE =
  '(((-webkit-hyphens:none)) and (not (margin-trim:inline))) or ((-moz-orient:inline) and (not (color:rgb(from red r g b))))';
const UNGATED = '@supports (display: block)';

/** The selector of the rule that keeps a dropped `@property`'s initial value, when the fallback doesn't. */
const EVERY_ELEMENT = '*, ::before, ::after, ::backdrop';

const ROOT_FONT_PX = 16;

const ROOT = /:root(?![\w-])/i;
const ROOTS = new RegExp(ROOT.source, 'gi');

const VIEWPORT_UNITS: Record<string, string> = {
  vh: 'cqh', dvh: 'cqh', svh: 'cqh', lvh: 'cqh',
  vw: 'cqw', dvw: 'cqw', svw: 'cqw', lvw: 'cqw',
  vi: 'cqi', vb: 'cqb', vmin: 'cqmin', vmax: 'cqmax',
};

// A number that starts a token: not part of a name (`--w-1rem`), not the tail of another number.
const NUMBER = String.raw`(?<![\w.\\-])(-?)(\d+(?:\.\d+)?|\.\d+)`;
const REM = new RegExp(`${NUMBER}rem(?![\\w-])`, 'gi');
const VIEWPORT = new RegExp(`${NUMBER}(${Object.keys(VIEWPORT_UNITS).join('|')})(?![\\w-])`, 'gi');

/**
 * Two rules. The box's defaults sit on `:host`, so a host's own rules for the element (its `className` or `style`)
 * win over them. The wall starts the workbench from initial values, so nothing the host page sets is inherited, then
 * sets what `index.css` sets on `body` and Tailwind's preflight on `html`.
 *
 * A size container is no containing block for `position: fixed`; layout containment makes `.ac-root` one, so a
 * dialog's `fixed inset-0` dim covers the box rather than the window. Radix's positioning reads `contain` the same way.
 */
export const WALL_CSS =
  ':host { display: block; position: relative; width: 100%; height: 100%; }\n' +
  '.ac-root { all: initial; box-sizing: border-box; display: block; position: relative; width: 100%; height: 100%; ' +
  'overflow: hidden; container-type: size; contain: layout; background-color: var(--color-background); ' +
  'color: var(--color-foreground); ' +
  `font-family: '${FONT_FAMILY.sans}', system-ui, -apple-system, sans-serif; font-size: ${ROOT_FONT_PX}px; ` +
  'line-height: 1.5; -webkit-text-size-adjust: 100%; tab-size: 4; }\n';

/**
 * The compiled workbench stylesheet, rewritten for a shadow root:
 * 1. `@property` and `@font-face` are dropped. A registered initial value Tailwind's fallback doesn't set is set on
 *    every element, in the fallback block.
 * 2. `:root` is read as `:host` and as `.ac-root`. A host page's rule for the box's own element (`*`, `div`, its
 *    `className`) wins over `:host`, and `.ac-root` would inherit what it sets.
 * 3. Tailwind's fallback block applies unconditionally. Throws unless its gate is found exactly once.
 * 4. `rem` becomes px at 16px.
 * 5. Viewport units become container units.
 * 6. A media query on width and height only becomes a container query.
 * 7. WALL_CSS is appended, then a rule that resets on `.ac-root` every custom property the sheet reads but declares
 *    on no `.ac-root` or `*` rule, so a host page's value for it doesn't reach in.
 *
 * Units change in declarations and at-rule conditions, never in selectors (a class name is the class's own text),
 * strings or `url()`.
 */
export function toShadowCss(css: string): string {
  const registered = new Map<string, string>();
  const tree = dropDocumentOnly(parse(css), registered);

  for (const block of blocks(tree)) {
    if (!isAtRule(block.prelude) && ROOT.test(block.prelude)) {
      const selectors = selectorList(block.prelude).flatMap((s) =>
        ROOT.test(s) ? [s.replace(ROOTS, ':host'), s.replace(ROOTS, '.ac-root')] : [s],
      );
      block.prelude = [...new Set(selectors)].join(',');
    }
  }

  const gates = [...blocks(tree)].filter((b) => isGate(b.prelude));
  if (gates.length !== 1) {
    throw new Error(`toShadowCss: the sheet must hold Tailwind's @supports gate on its fallback exactly once, found ${gates.length}`);
  }
  const fallback = gates[0];
  fallback.prelude = UNGATED;
  const set = declaredNames(fallback.children);
  const kept = [...registered].filter(([name]) => !set.has(name));
  if (kept.length > 0) {
    fallback.children.push({ kind: 'block', prelude: EVERY_ELEMENT, children: kept.map(([name, value]) => decl(`${name}: ${value}`)) });
  }

  toBoxUnits(tree);

  const body = `${print(tree)}\n${WALL_CSS}`;
  const reset = resetNames(body);
  return reset.length > 0 ? `${body}.ac-root { ${reset.map((name) => `${name}: initial;`).join(' ')} }\n` : body;
}

// ---------------------------------------------------------------------------------------------------------------
// A small rule tree: a block is `prelude { children }`, anything else up to a `;` is a declaration (or a statement
// such as `@layer a, b`). Nested rules and at-rules in a rule's body (the dev server's form) are blocks too.

interface Decl { kind: 'decl'; text: string }
interface Block { kind: 'block'; prelude: string; children: Item[] }
type Item = Decl | Block;

const decl = (text: string): Decl => ({ kind: 'decl', text });

/** The index just past the string that opens at `i`. An unclosed string ends with its line, as in CSS. */
function stringEnd(css: string, i: number): number {
  for (let j = i + 1; j < css.length; j++) {
    if (css[j] === '\\') j++;
    else if (css[j] === css[i] || css[j] === '\n') return j + 1;
  }
  return css.length;
}

function stripComments(css: string): string {
  let out = '';
  let from = 0;
  for (let i = 0; i < css.length; ) {
    const c = css[i];
    if (c === '\\') i += 2;
    else if (c === '"' || c === "'") i = stringEnd(css, i);
    else if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      out += css.slice(from, i);
      i = from = end < 0 ? css.length : end + 2;
    } else i++;
  }
  return out + css.slice(from);
}

function parse(css: string): Item[] {
  const src = stripComments(css);
  let i = 0;
  const list = (): Item[] => {
    const nodes: Item[] = [];
    let from = i;
    let parens = 0;
    const flush = () => {
      const text = src.slice(from, i).trim();
      if (text) nodes.push(decl(text));
    };
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '"' || c === "'") { i = stringEnd(src, i); continue; }
      if (c === '(') parens++;
      else if (c === ')') parens = Math.max(0, parens - 1);
      else if (c === ';' && parens === 0) {
        flush();
        from = ++i;
        continue;
      } else if (c === '{') {
        const prelude = src.slice(from, i).trim();
        i++;
        nodes.push({ kind: 'block', prelude, children: list() });
        from = i;
        parens = 0;
        continue;
      } else if (c === '}') {
        flush();
        i++;
        return nodes;
      }
      i++;
    }
    flush();
    return nodes;
  };
  // A stray `}` ends a list early; the top level carries on after it.
  const top: Item[] = [];
  while (i < src.length) top.push(...list());
  return top;
}

const print = (nodes: Item[]): string =>
  nodes.map((n) => (n.kind === 'decl' ? `${n.text};` : `${n.prelude}{${print(n.children)}}`)).join('');

function* blocks(nodes: Item[]): Generator<Block> {
  for (const n of nodes) {
    if (n.kind === 'block') {
      yield n;
      yield* blocks(n.children);
    }
  }
}

const isAtRule = (prelude: string) => prelude.startsWith('@');
const atName = (prelude: string) => /^@[\w-]+/.exec(prelude)?.[0].toLowerCase() ?? '';

/** A declaration's property, or '' for a statement. */
function declName(text: string): string {
  const colon = text.indexOf(':');
  return colon < 0 || isAtRule(text) ? '' : text.slice(0, colon).trim();
}
const declValue = (text: string) => text.slice(text.indexOf(':') + 1).trim();

/** A selector list's selectors, split at its top-level commas. */
function selectorList(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '\\') i++;
    else if (c === '"' || c === "'") i = stringEnd(selector, i) - 1;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      out.push(selector.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(selector.slice(from).trim());
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The steps.

function dropDocumentOnly(nodes: Item[], registered: Map<string, string>): Item[] {
  return nodes.flatMap((n): Item[] => {
    if (n.kind === 'decl') return [n];
    const at = atName(n.prelude);
    if (at === '@font-face') return [];
    if (at === '@property') {
      const initial = n.children.find((c): c is Decl => c.kind === 'decl' && declName(c.text) === 'initial-value');
      if (initial) registered.set(n.prelude.slice(at.length).trim(), declValue(initial.text));
      return [];
    }
    n.children = dropDocumentOnly(n.children, registered);
    return [n];
  });
}

const gateKey = (condition: string) => condition.replace(/[\s()]/g, '');
const isGate = (prelude: string) =>
  atName(prelude) === '@supports' && gateKey(prelude.slice('@supports'.length)) === gateKey(TAILWIND_GATE);

/** The custom properties declared anywhere in `nodes`. */
function declaredNames(nodes: Item[]): Set<string> {
  const names = new Set<string>();
  const visit = (list: Item[]) => {
    for (const n of list) {
      if (n.kind === 'block') visit(n.children);
      else if (declName(n.text).startsWith('--')) names.add(declName(n.text));
    }
  };
  visit(nodes);
  return names;
}

/** Applies `fn` to the parts of `text` outside strings and `url(…)`. */
function outsideStrings(text: string, fn: (part: string) => string): string {
  let out = '';
  let from = 0;
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    let end = -1;
    if (c === '\\') { i += 2; continue; }
    if (c === '"' || c === "'") end = stringEnd(text, i);
    else if (/^url\(/i.test(text.slice(i, i + 4)) && !/[\w-]/.test(text[i - 1] ?? '')) {
      const close = text.indexOf(')', i);
      end = close < 0 ? text.length : close + 1;
    }
    if (end < 0) { i++; continue; }
    out += fn(text.slice(from, i)) + text.slice(i, end);
    i = from = end;
  }
  return out + fn(text.slice(from));
}

const boxUnits = (text: string) =>
  outsideStrings(text, (part) =>
    part
      .replace(REM, (_, sign: string, n: string) => `${sign}${Number(n) * ROOT_FONT_PX}px`)
      .replace(VIEWPORT, (_, sign: string, n: string, unit: string) => `${sign}${n}${VIEWPORT_UNITS[unit.toLowerCase()]}`),
  );

/** Steps 4–6: units in declarations and at-rule conditions, then size media queries. */
function toBoxUnits(nodes: Item[]): void {
  for (const n of nodes) {
    if (n.kind === 'decl') {
      n.text = boxUnits(n.text);
      continue;
    }
    if (isAtRule(n.prelude)) {
      n.prelude = boxUnits(n.prelude);
      if (atName(n.prelude) === '@media') {
        const query = n.prelude.slice('@media'.length).trim();
        if (isSizeQuery(query)) n.prelude = `@container ${query}`;
      }
    }
    toBoxUnits(n.children);
  }
}

const SIZE_FEATURE = /^(?:(?:min|max)-)?(?:width|height)$/i;
const RANGE_FEATURE = /^(?:width|height)$/i;
/** Stands for a group already known to hold only size features. */
const SIZE = '\u0000';
const SIZE_COMBINATION = new RegExp(`^(?:not\\s+)?${SIZE}(?:\\s*(?:and|or)\\s+(?:not\\s+)?${SIZE})*$`, 'i');

/** `min-width: 40rem`, `width >= 48rem`, `40rem <= width < 80rem`, and the same for height. */
function isSizeFeature(feature: string): boolean {
  const colon = feature.indexOf(':');
  if (colon >= 0) return SIZE_FEATURE.test(feature.slice(0, colon).trim()) && feature.slice(colon + 1).trim() !== '';
  const parts = feature.split(/<=|>=|<|>|=/).map((p) => p.trim());
  if (parts.some((p) => p === '')) return false;
  if (parts.length === 2) return parts.filter((p) => RANGE_FEATURE.test(p)).length === 1;
  return parts.length === 3 && RANGE_FEATURE.test(parts[1]) && !RANGE_FEATURE.test(parts[0]) && !RANGE_FEATURE.test(parts[2]);
}

/** True when the media query is built only from size features, joined by `and`, `or` and `not`. */
function isSizeQuery(query: string): boolean {
  let q = query;
  for (;;) {
    let other = false;
    const next = q.replace(/\(([^()]*)\)/g, (group, inner: string) => {
      const s = inner.trim();
      if (SIZE_COMBINATION.test(s) || isSizeFeature(s)) return SIZE;
      other = true;
      return group;
    });
    if (other) return false;
    if (next === q) return SIZE_COMBINATION.test(q.trim());
    q = next;
  }
}

const VAR_READ = /var\(\s*(--[^\s,()]+)/g;
/** A name a container style query reads: `@container style(--open: 1)`, `… and (not style(--x))`. */
const STYLE_READ = /(?<![\w-])style\(\s*(--[^\s:,()]+)/gi;
/** A selector that matches `.ac-root` itself, whatever the host page sets on the box's element. */
const BOX_SELECTOR = /^(?:\*|\.ac-root)$/;

/** Every custom property `css` reads, through `var(` in a declaration or `style(` in an at-rule's condition, sorted. */
export function customPropertyReads(css: string): string[] {
  const read = new Set<string>();
  const visit = (list: Item[]) => {
    for (const n of list) {
      if (n.kind === 'block') {
        if (isAtRule(n.prelude)) for (const m of n.prelude.matchAll(STYLE_READ)) read.add(m[1]);
        visit(n.children);
      } else {
        for (const m of n.text.matchAll(VAR_READ)) read.add(m[1]);
      }
    }
  };
  visit(parse(css));
  return [...read].sort();
}

/**
 * Every custom property `css` reads (customPropertyReads) but declares in no rule whose selector list holds `.ac-root`
 * or `*`, under any condition. A declaration belongs to its nearest enclosing rule, so one inside
 * `@media … { .ac-root { … } }` counts as declared on `.ac-root`, and one in a rule nested in `.ac-root` does not.
 * One declared only on `:host` is reset too: a host page's rule for the box's element wins over `:host`.
 */
function resetNames(css: string): string[] {
  const rooted = new Set<string>();
  const visit = (list: Item[], selector: string | null) => {
    for (const n of list) {
      if (n.kind === 'block') {
        visit(n.children, isAtRule(n.prelude) ? selector : n.prelude);
        continue;
      }
      const name = declName(n.text);
      if (name.startsWith('--') && selector !== null && selectorList(selector).some((s) => BOX_SELECTOR.test(s))) rooted.add(name);
    }
  };
  visit(parse(css), null);
  return customPropertyReads(css).filter((name) => !rooted.has(name));
}
