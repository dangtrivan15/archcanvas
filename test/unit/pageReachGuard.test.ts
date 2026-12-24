import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// The workbench is a guest in a page: the whole website, or a box a host page gave it. A call that reaches the whole
// page (its focus, its window, its `<body>`, its key and event buses, its tabs) is right on the website and wrong in a
// box. Those calls live in `src-web/guest/`, which holds the website defaults and the box's, and in `src-web/shell/`,
// which is the website's page. Everything else asks the guest. This guard keeps the calls from coming back.
const ROOT = join(__dirname, '..', '..');
// This file: its pattern controls are string literals that match, so the walk over the tests skips it, and only it.
const GUARD = 'test/unit/pageReachGuard.test.ts';
const MAY_REACH = (f: string) => f.startsWith('src-web/guest/') || f.startsWith('src-web/shell/');

const Q = `['"\`]`;
const RULES = {
  focus: /\bdocument\s*\??\.\s*activeElement\b/,
  point: /\bdocument\s*\??\.\s*elementFromPoint\b/,
  keyListener: new RegExp(`\\b(?:window|document|globalThis|self)\\s*\\??\\.\\s*addEventListener\\(\\s*${Q}key(?:down|up|press)${Q}`),
  bus: new RegExp(`\\b(?:add|remove)EventListener\\(\\s*${Q}archcanvas:|\\bnew\\s+(?:Custom)?Event\\(\\s*${Q}archcanvas:`),
  bodyAppend: /\bdocument\s*\??\.\s*body\s*\??\.\s*(?:appendChild|append|prepend|insertAdjacentElement)\s*\(/,
  opener: /\bwindow\s*\??\.\s*open\s*\(/,
  windowSize: /\bwindow\s*\??\.\s*inner(?:Width|Height)\b/,
};
type Rule = keyof typeof RULES | 'portal';

// A Radix `<X.Portal …>` or cmdk `<Command.Dialog …>` tag must say where it draws, with `container=`; a React portal
// into `document.body` is the same reach. A tag's text runs to its first `>` that isn't an arrow's.
const PORTAL_TAG = /<[A-Za-z]+\.(?:Portal|Dialog)\b(?:=>|[^>])*>/g;
const BODY_PORTAL = /,\s*document\s*\??\.\s*body\s*\)/;
const portalReach = (source: string): boolean =>
  BODY_PORTAL.test(source) ||
  [...source.matchAll(PORTAL_TAG)].some(([tag]) => /^<(?:[A-Za-z]+\.Portal|Command\.Dialog)\b/.test(tag) && !/\bcontainer\s*=/.test(tag));

const reaches = (rule: Rule, source: string): boolean => (rule === 'portal' ? portalReach(source) : RULES[rule].test(source));

// Files outside `guest/` and `shell/` that may break a rule, each for a stated reason. Self-pruning: each must exist and
// still match its rule, so an entry that stops being true is removed.
const ALLOW: Partial<Record<Rule, string[]>> = {
  // A download link is clicked in the page's body, whichever box asked for the file.
  bodyAppend: ['src-web/platform/fileSaver.ts'],
  // The sign-in popup and the sign-in profile link: window-level, on the website only.
  opener: ['src-web/core/auth/oauthFlow.ts', 'src-web/platform/urlLauncher.ts'],
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}
const rel = (f: string) => relative(ROOT, f).split('\\').join('/');
const isSource = (f: string) => /\.tsx?$/.test(f);

const seen = files(join(ROOT, 'src-web')).map(rel).filter(isSource);
const testFiles = files(join(ROOT, 'test')).map(rel).filter(isSource);
const text = (f: string) => readFileSync(join(ROOT, f), 'utf8');

const RULE_NAMES: Rule[] = ['focus', 'point', 'keyListener', 'bus', 'bodyAppend', 'opener', 'windowSize', 'portal'];

/** The files in `src-web` outside `guest/` and `shell/` and `ALLOW` that break `rule`. */
const offenders = (rule: Rule) =>
  seen.filter((f) => !MAY_REACH(f) && !(ALLOW[rule] ?? []).includes(f) && reaches(rule, text(f)));

describe('page reach', () => {
  it('the walk sees the files the rules are about', () => {
    expect(seen).toContain('src-web/components/canvas/Canvas.tsx');
    expect(seen).toContain('src-web/lib/pointerDrag.ts');
    expect(seen).toContain('src-web/store/uiStore.ts');
    expect(seen).toContain('src-web/components/ui/dialog.tsx');
    expect(seen).toContain('src-web/guest/guest.ts');
    expect(seen).toContain('src-web/guest/dom.ts');
  });

  it('every rule matches a fixture of the call it bans', () => {
    expect(reaches('focus', 'const el = document.activeElement;')).toBe(true);
    expect(reaches('focus', 'document\n  .activeElement')).toBe(true);
    expect(reaches('point', 'document.elementFromPoint(x, y)')).toBe(true);
    expect(reaches('keyListener', "window.addEventListener('keydown', onKey);")).toBe(true);
    expect(reaches('keyListener', 'document.addEventListener("keyup", onKey);')).toBe(true);
    expect(reaches('keyListener', "globalThis.addEventListener(`keypress`, onKey)")).toBe(true);
    expect(reaches('bus', "window.addEventListener('archcanvas:fit-view', h);")).toBe(true);
    expect(reaches('bus', "window.removeEventListener('archcanvas:auto-layout', h);")).toBe(true);
    expect(reaches('bus', "window.dispatchEvent(new CustomEvent('archcanvas:open-palette', { detail }));")).toBe(true);
    expect(reaches('bus', "new Event('archcanvas:fit-view')")).toBe(true);
    expect(reaches('portal', '<Dialog.Portal forceMount>')).toBe(true);
    expect(reaches('portal', '<PopoverPrimitive.Portal>')).toBe(true);
    expect(reaches('portal', '<Command.Dialog\n  open={open}\n  onOpenChange={(o) => set(o)}\n>')).toBe(true);
    expect(reaches('portal', 'createPortal(<div />, document.body)')).toBe(true);
    expect(reaches('bodyAppend', 'document.body.appendChild(a);')).toBe(true);
    expect(reaches('bodyAppend', 'document.body.prepend(el)')).toBe(true);
    expect(reaches('bodyAppend', 'document.body.append(el)')).toBe(true);
    expect(reaches('bodyAppend', 'document.body.insertAdjacentElement("beforeend", el)')).toBe(true);
    expect(reaches('opener', "window.open(url, '_blank');")).toBe(true);
    expect(reaches('windowSize', 'const w = window.innerWidth;')).toBe(true);
    expect(reaches('windowSize', 'window.innerHeight')).toBe(true);
  });

  it('the converted forms do not match', () => {
    const converted = [
      'guest.keys.listen(h)',
      'guest.keys.pushEscape(rank, h)',
      '<Dialog.Portal forceMount container={popupContainer}>',
      '<Command.Dialog open={open} onOpenChange={(o) => set(o)} container={guest.popupContainer}>',
      '<Command.Dialog\n  open={open}\n  onOpenChange={() => close()}\n  container={guest.popupContainer}\n>',
      'createPortal(node, popupParent(guest))',
      "sendToCanvas(session, { type: 'fit-view' })",
      'guest.openExternal(url)',
      'guest.rect().width',
      'deepActiveElement()',
      'window.addEventListener("resize", onResize)',
      'el === document.body',
      '<DialogPortal forceMount>',
    ];
    for (const source of converted) {
      for (const rule of RULE_NAMES) expect(reaches(rule, source), `${rule}: ${source}`).toBe(false);
    }
  });

  it('guest/ matches the rules it is allowed to break', () => {
    expect(reaches('opener', text('src-web/guest/guest.ts'))).toBe(true);
    expect(reaches('windowSize', text('src-web/guest/guest.ts'))).toBe(true);
    expect(reaches('focus', text('src-web/guest/dom.ts'))).toBe(true);
    // And it is allowed: a violation fixture under a guest path is not an offender, one under a component is.
    expect(MAY_REACH('src-web/guest/guest.ts')).toBe(true);
    expect(MAY_REACH('src-web/shell/openStore.ts')).toBe(true);
    expect(MAY_REACH('src-web/components/x.tsx')).toBe(false);
    expect(MAY_REACH('src-web/guestly/x.ts')).toBe(false);
  });

  it('each ALLOW file exists and still breaks its rule', () => {
    for (const [rule, list] of Object.entries(ALLOW) as [Rule, string[]][]) {
      for (const f of list) {
        expect(seen, f).toContain(f);
        expect(reaches(rule, text(f)), `${f} still matches ${rule}`).toBe(true);
      }
    }
  });

  it('a fixture violation under a component path is flagged by every rule', () => {
    const fake = 'src-web/components/x.tsx';
    const fixtures: Record<Rule, string> = {
      focus: 'document.activeElement',
      point: 'document.elementFromPoint(1, 2)',
      keyListener: "window.addEventListener('keydown', h)",
      bus: "window.addEventListener('archcanvas:fit-view', h)",
      bodyAppend: 'document.body.appendChild(a)',
      opener: 'window.open(url)',
      windowSize: 'window.innerWidth',
      portal: '<Dialog.Portal>',
    };
    for (const rule of RULE_NAMES) {
      const flagged = !MAY_REACH(fake) && !(ALLOW[rule] ?? []).includes(fake) && reaches(rule, fixtures[rule]);
      expect(flagged, rule).toBe(true);
    }
  });

  describe.each(RULE_NAMES.filter((r) => r !== 'bus'))('%s', (rule) => {
    it('is broken only inside guest/, shell/ and ALLOW', () => {
      expect(offenders(rule)).toEqual([]);
    });
  });

  it('bus: no module in src-web and no test listens on or sends the window events the canvas commands replaced', () => {
    // The bus rule has no allowed folder: canvas commands go through `session.view`, and the guest never used the bus.
    expect(seen.filter((f) => reaches('bus', text(f)))).toEqual([]);
    const checked = testFiles.filter((f) => f !== GUARD);
    expect(checked).toContain('test/unit/components/shared/ContextMenu.test.tsx');
    expect(testFiles).toContain(GUARD);
    expect(reaches('bus', text(GUARD))).toBe(true);
    expect(checked.filter((f) => reaches('bus', text(f)))).toEqual([]);
  });
});
