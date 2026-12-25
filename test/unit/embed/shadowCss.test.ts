import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { customPropertyReads, toShadowCss, WALL_CSS } from '@/embed/shadowCss';
import { FONT_FAMILY } from '@/lib/fonts';
import sheet from '@/index.css?shadow';

// Tailwind's gate on its fallback block, byte for byte: as `npm run build` prints it (dist/assets/index-*.css), and as
// the dev server serves it. The build wraps the first feature in one more pair of parentheses.
const BUILD_GATE =
  '@supports (((-webkit-hyphens:none)) and (not (margin-trim:inline))) or ((-moz-orient:inline) and (not (color:rgb(from red r g b))))';
const DEV_GATE =
  '@supports ((-webkit-hyphens: none) and (not (margin-trim: inline))) or ((-moz-orient: inline) and (not (color:rgb(from red r g b))))';

const fallback = (body = '*,:before,:after,::backdrop{--tw-border-style:solid}') => `@layer properties{${BUILD_GATE}{${body}}}`;
/** `css` with a fallback block, which every sheet must have. */
const shadow = (css: string) => toShadowCss(css + fallback());
/** Whitespace and a rule's last `;` don't matter. */
const squash = (css: string) => css.replace(/\s+/g, '').replace(/;}/g, '}');

/** The custom properties the reset rule resets, after checking it is the one rule after WALL_CSS. */
function resets(out: string): string[] {
  const tail = out.slice(out.indexOf(WALL_CSS) + WALL_CSS.length);
  expect(out).toContain(WALL_CSS);
  expect(tail).toMatch(/^\s*\.ac-root\s*\{[^{}]*\}\s*$/);
  return [...tail.matchAll(/(--[\w-]+)\s*:\s*initial/g)].map((m) => m[1]);
}

describe('toShadowCss', () => {
  it('(a) drops @property and @font-face, keeping an initial value the fallback does not set on *', () => {
    const out = toShadowCss(
      "@font-face{font-family:'ArchCanvas Inter';src:url(/fonts/inter/InterVariable.woff2) format('woff2')}" +
        ".a{color:red}@property --_name-fade{syntax:'<length>';inherits:false;initial-value:0px}" +
        '@property --tw-border-style{syntax:"*";inherits:false;initial-value:solid}' +
        '@property --tw-gradient-position{syntax:"*";inherits:false}' +
        '.b{width:var(--_name-fade);border-style:var(--tw-border-style);background:var(--tw-gradient-position)}' +
        fallback(),
    );
    expect(out).not.toMatch(/@property|@font-face/);
    expect(squash(out)).toContain('*,::before,::after,::backdrop{--_name-fade:0px}');
    // The fallback already sets it: declared once, there.
    expect(out.match(/--tw-border-style\s*:/g)).toHaveLength(1);
    expect(squash(out)).toContain('*,:before,:after,::backdrop{--tw-border-style:solid}');
    // No initial value, nothing to keep: it is only reset.
    expect(out.slice(0, out.indexOf(WALL_CSS))).not.toMatch(/--tw-gradient-position\s*:/);
    expect(resets(out)).toContain('--tw-gradient-position');
  });

  it('(b) reads :root as :host and as .ac-root, each selector of a list on its own', () => {
    const out = shadow(
      ':root,:host{--color-background:#fff}:root{--y:2}:root, :host {\n  --z: 3;\n}' +
        '@media (prefers-reduced-motion:reduce){:root{--animate-accordion-up:none}}' +
        ':root .a, .b{color:red}:root[data-x]{--w:1}',
    );
    expect(out).not.toContain(':root');
    expect(squash(out)).toContain(':host,.ac-root{--color-background:#fff}:host,.ac-root{--y:2}:host,.ac-root{--z:3}');
    expect(squash(out)).toContain('@media(prefers-reduced-motion:reduce){:host,.ac-root{--animate-accordion-up:none}}');
    expect(out).toContain(':host .a,.ac-root .a,.b{color:red;}:host[data-x],.ac-root[data-x]{--w:1;}');
  });

  describe('(c) un-gates Tailwind’s fallback', () => {
    it('in the build’s minified form', () => {
      const out = toShadowCss('.a{color:red}@supports (color:color-mix(in lab,red,red)){.a{color:blue}}' + fallback());
      expect(out).not.toContain('-webkit-hyphens');
      expect(squash(out)).toContain('@layerproperties{@supports(display:block){*,:before,:after,::backdrop{--tw-border-style:solid}}}');
      expect(squash(out)).toContain('@supports(color:color-mix(inlab,red,red)){.a{color:blue}}');
    });

    it('in the dev server’s spaced form', () => {
      const out = toShadowCss(
        `.a {\n  color: red;\n}\n@layer properties {\n  ${DEV_GATE} {\n    *, ::before, ::after, ::backdrop {\n      --tw-border-style: solid;\n    }\n  }\n}\n`,
      );
      expect(out).not.toContain('-webkit-hyphens');
      expect(squash(out)).toContain('@layerproperties{@supports(display:block){*,::before,::after,::backdrop{--tw-border-style:solid}}}');
    });

    it('throws, naming the count, unless it finds exactly one gate', () => {
      expect(() => toShadowCss('.a{color:red}')).toThrow('found 0');
      expect(() => toShadowCss(fallback() + fallback())).toThrow('found 2');
    });
  });

  it('(d) turns rem into px at 16px, and only numbers directly followed by rem', () => {
    const out = shadow(
      ':host{--spacing:.25rem;--text-2xl--line-height:calc(2/1.5)}' +
        '.a{margin:-1.5rem;padding:1rem;width:calc(var(--spacing)*4);font-size:0.875rem;height:var(--h-1rem)}' +
        '.max-w-\\[28rem\\]{max-width:28rem}.c{content:"2rem"}',
    );
    const s = squash(out);
    expect(s).toContain(':host{--spacing:4px;--text-2xl--line-height:calc(2/1.5)}');
    expect(s).toContain('.a{margin:-24px;padding:16px;width:calc(var(--spacing)*4);font-size:14px;height:var(--h-1rem)}');
    // A class name is the class's own text.
    expect(s).toContain('.max-w-\\[28rem\\]{max-width:448px}');
    expect(s).toContain('.c{content:"2rem"}');
  });

  it('(e) turns viewport units into container units', () => {
    const out = shadow(
      '#root{height:100vh;width:100vw}.pt-\\[15vh\\]{padding-top:15vh}.max-h-\\[50dvh\\]{max-height:50dvh}' +
        '.d{min-height:10svh;max-height:5lvh;width:2dvw;min-width:3svw;max-width:4lvw;inline-size:5vi;block-size:6vb;top:7vmin;left:8vmax}' +
        '.max-w-\\[80vw\\]{max-width:80vw}.e{width:var(--w-2vh)}',
    );
    const s = squash(out);
    expect(s).toContain('#root{height:100cqh;width:100cqw}');
    expect(s).toContain('.pt-\\[15vh\\]{padding-top:15cqh}');
    expect(s).toContain('.max-h-\\[50dvh\\]{max-height:50cqh}');
    expect(s).toContain(
      '.d{min-height:10cqh;max-height:5cqh;width:2cqw;min-width:3cqw;max-width:4cqw;inline-size:5cqi;block-size:6cqb;top:7cqmin;left:8cqmax}',
    );
    expect(s).toContain('.max-w-\\[80vw\\]{max-width:80cqw}');
    expect(s).toContain('.e{width:var(--w-2vh)}');
  });

  it('(f) turns size media queries into container queries, and leaves every other media query', () => {
    const out = shadow(
      '@media (min-width:40rem){.a{color:red}}@media (width >= 48rem){.b{color:red}}@media(max-height:64rem){.c{color:red}}' +
        '@media (min-width:40rem) and (max-width:80rem){.d{color:red}}.g{@media (width >= 40rem){color:blue}}' +
        '@media (hover:hover){.h{color:red}}@media (pointer:coarse){.i{color:red}}@media (prefers-reduced-motion:reduce){.j{color:red}}' +
        '@media screen and (min-width:40rem){.k{color:red}}@media (min-width:40rem) and (hover:hover){.l{color:red}}',
    );
    const s = squash(out);
    expect(s).toContain('@container(min-width:640px){.a{color:red}}');
    expect(s).toContain('@container(width>=768px){.b{color:red}}');
    expect(s).toContain('@container(max-height:1024px){.c{color:red}}');
    expect(s).toContain('@container(min-width:640px)and(max-width:1280px){.d{color:red}}');
    expect(s).toContain('.g{@container(width>=640px){color:blue}}');
    expect(s).toContain('@media(hover:hover){.h{color:red}}');
    expect(s).toContain('@media(pointer:coarse){.i{color:red}}');
    expect(s).toContain('@media(prefers-reduced-motion:reduce){.j{color:red}}');
    // A media type, or a feature other than size, keeps the whole query a media query.
    expect(s).toContain('@mediascreenand(min-width:640px){.k{color:red}}');
    expect(s).toContain('@media(min-width:640px)and(hover:hover){.l{color:red}}');
  });

  it('(g) resets what the sheet reads but never sets on .ac-root or *, after WALL_CSS', () => {
    const out = shadow(
      '.react-flow{--xy-edge-stroke-default:#b1b1b7}.react-flow .selected{--xy-edge-stroke:red}' +
        '.react-flow__edge-path{stroke:var(--xy-edge-stroke,var(--xy-edge-stroke-default))}' +
        '.arch-node{--_node-bg:var(--node-instance-bg, var(--color-node-bg));background-color:var(--_node-bg)}' +
        ':root,:host{--color-background:#fff;--color-node-bg:#fff;--animate-accordion-down:accordion-down 200ms ease-out}' +
        '.acc{animation:var(--animate-accordion-down);background:var(--color-background)}' +
        '@media (prefers-reduced-motion:reduce){:root{--animate-collapsible-up:none}}.col{animation:var(--animate-collapsible-up)}' +
        ':root{@media (prefers-reduced-motion:reduce){--animate-collapsible-down:none}}.cd{animation:var(--animate-collapsible-down)}' +
        '.b{border-style:var(--tw-border-style)}' +
        '.x{&:hover{@media (hover:hover){color:var(--hovered)}}}',
    );
    const names = resets(out);
    expect(names).toEqual([...names].sort());
    expect(names).toEqual(
      expect.arrayContaining(['--xy-edge-stroke', '--xy-edge-stroke-default', '--node-instance-bg', '--_node-bg', '--hovered']),
    );
    // On :root (read as .ac-root), on :root under a condition (outside or nested inside it), and on * (the fallback): never reset.
    for (const kept of [
      '--color-background',
      '--color-node-bg',
      '--animate-accordion-down',
      '--animate-collapsible-up',
      '--animate-collapsible-down',
      '--tw-border-style',
    ]) {
      expect(names, kept).not.toContain(kept);
    }
  });

  it('(g) resets a name read only in a container style query, unless :root declares it', () => {
    const out = shadow(
      '@container style(--x: 1){.a{color:red}}@container style(--y:1) and (not style(--z)){.b{color:red}}' +
        '.n{@container style(--w: 2){color:red}}:root{--h:1}@container style(--h: 1){.c{color:red}}',
    );
    const names = resets(out);
    expect(names).toEqual(expect.arrayContaining(['--x', '--y', '--z', '--w']));
    expect(names).not.toContain('--h');
  });

  it('(g) resets a name declared only on :host, which a host page\'s rule for the box\'s element would win over', () => {
    const out = shadow(':host{--h:1}:host,.ac-root{--b:1}.ac-root{--r:1}.ac-root:hover{--v:1}.x{color:var(--h) var(--b) var(--r) var(--v)}');
    const names = resets(out);
    expect(names).toEqual(expect.arrayContaining(['--h', '--v']));
    expect(names).not.toContain('--b');
    expect(names).not.toContain('--r');
  });

  it('(g) counts the rule it adds on * as a declaration', () => {
    const out = toShadowCss(
      "@property --_name-fade{syntax:'<length>';inherits:false;initial-value:0px}.n{mask-size:var(--_name-fade)}" + fallback(),
    );
    expect(resets(out)).not.toContain('--_name-fade');
  });

  it('(h) WALL_CSS holds the box defaults and the wall, in the workbench font', () => {
    expect(squash(WALL_CSS)).toContain(':host{display:block;position:relative;width:100%;height:100%}');
    expect(WALL_CSS).toMatch(/\.ac-root\s*\{[^}]*all: initial;[^}]*container-type: size;/);
    expect(WALL_CSS).toContain("font-family: 'ArchCanvas Inter', system-ui, -apple-system, sans-serif;");
    expect(WALL_CSS).toContain(`'${FONT_FAMILY.sans}'`);
    // The family comes from lib/fonts, not a copy.
    const source = readFileSync(join(__dirname, '../../../src-web/embed/shadowCss.ts'), 'utf8');
    expect(source).toContain('FONT_FAMILY.sans');
    expect(source).not.toContain(FONT_FAMILY.sans);
  });

  it('(i) WALL_CSS makes .ac-root the containing block of its fixed pop-ups, which a size container is not', () => {
    // A dialog's `fixed inset-0` dim then covers the box, not the window; floating-ui reads `contain` the same way.
    expect(WALL_CSS).toMatch(/\.ac-root\s*\{[^}]*contain: layout;/);
  });
});

describe('customPropertyReads', () => {
  it('lists each name read through var() in a declaration or style() in a condition, once, sorted', () => {
    const css =
      '.n{@container style(--_open: 1){.badges{opacity:1}}}@container style(--y:1) and (not style(--z)){.b{color:red}}' +
      ':root{--declared:1;--a:var(--b, var(--c))}.d{color:var( --b )}' +
      '.s{content:"style(--in-text)"}';
    expect(customPropertyReads(css)).toEqual(['--_open', '--b', '--c', '--y', '--z']);
  });
});

describe('?shadow under vitest', () => {
  it('is an empty sheet: vitest runs no Tailwind', () => {
    expect(sheet).toBe('');
  });
});
