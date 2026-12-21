import { writeProjectFile } from '../helpers/marked';
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../src-cli/run';
import { GUIDE_MARKDOWN } from '../../src-cli/guide';
import { cliIo } from '../helpers/fixturePins';

// Pins section 6 of the agent guide (direction, severity, enforcement) against `crossings` and
// `validate`. Each test checks the CLI output and that the guide still says the same thing, so
// a change to either one fails here.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A throwaway project: main.yaml plus any extra canvas files, all under archcanvas/. */
function project(main: string, extra: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-crossings-guide-')));
  dirs.push(root);
  mkdirSync(join(root, 'archcanvas'));
  writeProjectFile(join(root, 'archcanvas', 'main.yaml'), `apiVersion: v1\n${main}`);
  for (const [name, text] of Object.entries(extra)) writeProjectFile(join(root, 'archcanvas', name), `apiVersion: v1\n${text}`);
  return root;
}

async function json(command: 'crossings' | 'validate', root: string) {
  const io = cliIo(root);
  await run([command, '--root', root, '--json'], io);
  return JSON.parse(io.out.join('')).result;
}
type Crossing = { from: string; to: string; direction: string; enforced: boolean; enforcedBy: { source: string; kind?: string }[] };
const crossings = async (root: string): Promise<Crossing[]> => (await json('crossings', root)).crossings;
const finding = async (root: string, id: string) =>
  (await json('validate', root)).findings.filter((f: { id: string }) => f.id === id) as { severity: string }[];

const guideHas = (text: string) => expect(GUIDE_MARKDOWN).toContain(text);

const svc = (id: string, type = 'compute/service') => `  - id: ${id}\n    type: ${type}\n`;
const zone = (id: string, fields: string) => `  - id: ${id}\n    type: zone/namespace\n${fields}`;
const edge = (from: string, to: string, extra = '') => `  - from: { node: ${from} }\n    to: { node: ${to} }\n${extra}`;
const LEVELS = 'trustLevels: [low, high]\n';

/** low-zone `a`, high-zone `b`; edge direction chosen by the caller. */
const twoZones = (zoneExtra: { low?: string; high?: string } = {}, edges = '', nodes = '') =>
  `${LEVELS}nodes:\n${svc('a')}${svc('b')}${nodes}${zone('lo', `    trust: low\n    contains: [a]\n${zoneExtra.low ?? ''}`)}${zone(
    'hi',
    `    trust: high\n    contains: [b]\n${zoneExtra.high ?? ''}`,
  )}edges:\n${edges}`;

describe('guide section 6: crossing direction and severity', () => {
  it('up, down and lateral directions and their severities', async () => {
    guideHas('`up` (into higher trust), `down`, or `lateral` (same level)');
    guideHas('critical for `up`, warning for `lateral` and `unknown`, info for `down`');
    const root = project(
      `${LEVELS}nodes:\n${svc('a')}${svc('b')}${svc('c')}${zone('lo', '    trust: low\n    contains: [a]\n')}${zone('hi', '    trust: high\n    contains: [b]\n')}${zone('lo2', '    trust: low\n    contains: [c]\n')}edges:\n${edge('a', 'b')}${edge('b', 'a')}${edge('a', 'c')}`,
    );
    const byPair = Object.fromEntries((await crossings(root)).map((c) => [`${c.from}>${c.to}`, c]));
    expect(byPair['main:a>main:b'].direction).toBe('up');
    expect(byPair['main:b>main:a'].direction).toBe('down');
    // lo and lo2 are two zones with the same level: different trust zones, so it still crosses.
    expect(byPair['main:a>main:c'].direction).toBe('lateral');
    expect(Object.values(byPair).every((c) => !c.enforced)).toBe(true);

    const found = await finding(root, 'trust-crossing-unenforced');
    expect(found.map((f) => f.severity).sort()).toEqual(['critical', 'info', 'warning']);
  });

  it('one end without a trust zone is unknown, with trust-unassigned on the other end', async () => {
    guideHas('If only one end has a trust zone, the direction is `unknown` and the other end gets `trust-unassigned` (warning)');
    const root = project(`${LEVELS}nodes:\n${svc('a')}${svc('free')}${zone('lo', '    trust: low\n    contains: [a]\n')}edges:\n${edge('a', 'free')}`);
    expect((await crossings(root)).map((c) => c.direction)).toEqual(['unknown']);
    const un = await finding(root, 'trust-unassigned');
    expect(un.map((f) => f.severity)).toEqual(['warning']);
    expect((await finding(root, 'trust-crossing-unenforced')).map((f) => f.severity)).toEqual(['warning']);
  });
});

describe('guide section 6: enforcement', () => {
  it('a zone the edge enters, with enforcedBy, enforces (source: zone)', async () => {
    guideHas('a zone the edge enters has `enforcedBy` (`source: zone`)');
    const root = project(twoZones({ high: '    enforcedBy:\n      - { kind: gate }\n' }, edge('a', 'b')));
    const [c] = await crossings(root);
    expect(c).toMatchObject({ direction: 'up', enforced: true });
    expect(c.enforcedBy.map((e) => e.source)).toEqual(['zone']);
    expect(await finding(root, 'trust-crossing-unenforced')).toEqual([]);
  });

  it('a zone holding the source is not entered', async () => {
    guideHas('A zone is entered when it is at or above the target but does not hold the source.');
    // The guard is on the source's own zone, not the target's: not entered, so unenforced.
    const root = project(twoZones({ low: '    enforcedBy:\n      - { kind: gate }\n' }, edge('a', 'b')));
    const [c] = await crossings(root);
    expect(c).toMatchObject({ enforced: false, enforcedBy: [] });
  });

  it('an edge enforcedBy enforces (source: edge)', async () => {
    guideHas('the edge itself has `enforcedBy` (`source: edge`)');
    const root = project(twoZones({}, edge('a', 'b', '    enforcedBy:\n      - { kind: mtls }\n')));
    const [c] = await crossings(root);
    expect(c.enforced).toBe(true);
    expect(c.enforcedBy.map((e) => e.source)).toEqual(['edge']);
  });

  it('a target with the trust-enforcer tag enforces (source: node)', async () => {
    guideHas('the target node\'s type carries the `trust-enforcer` tag, such as `security/waf` or `security/auth-provider` (`source: node`)');
    const root = project(
      `${LEVELS}nodes:\n${svc('a')}${svc('waf', 'security/waf')}${svc('auth', 'security/auth-provider')}${zone('lo', '    trust: low\n    contains: [a]\n')}${zone('hi', '    trust: high\n    contains: [waf, auth]\n')}edges:\n${edge('a', 'waf')}${edge('a', 'auth')}`,
    );
    const found = await crossings(root);
    expect(found).toHaveLength(2);
    for (const c of found) {
      expect(c.enforced).toBe(true);
      expect(c.enforcedBy.map((e) => e.source)).toEqual(['node']);
    }
  });

  it('an acceptsFrom rejection counts as entered, even for a zone holding the source', async () => {
    guideHas('A zone at or above the target whose `acceptsFrom` rejects the source counts too');
    // `outer` holds both ends, so it is not "entered". Its `acceptsFrom: []` rejects `inner`
    // (a nested trust zone), so its guard still applies. Without `acceptsFrom` it would not.
    const build = (acceptsFrom: string) =>
      project(
        `${LEVELS}nodes:\n${svc('a')}${svc('b')}${zone('inner', '    trust: low\n    contains: [a]\n')}${zone(
          'outer',
          `    trust: high\n${acceptsFrom}    enforcedBy:\n      - { kind: gate }\n    contains: [inner, b]\n`,
        )}edges:\n${edge('a', 'b')}`,
      );
    const [guarded] = await crossings(build('    acceptsFrom: []\n'));
    expect(guarded).toMatchObject({ direction: 'up', enforced: true });
    expect(guarded.enforcedBy.map((e) => e.source)).toEqual(['zone']);
    const [plain] = await crossings(build(''));
    expect(plain).toMatchObject({ direction: 'up', enforced: false });
  });

  it('enforcedBy: [] on a zone or an edge stays unenforced, and an empty edge list is not "unused"', async () => {
    guideHas('An empty `enforcedBy: []` means no enforcement, on a zone and on an edge.');
    guideHas('an empty list on an edge gives no `edge-enforcement-unused`');
    const onZone = project(twoZones({ high: '    enforcedBy: []\n' }, edge('a', 'b')));
    expect((await crossings(onZone))[0]).toMatchObject({ enforced: false, enforcedBy: [] });
    expect((await finding(onZone, 'trust-crossing-unenforced')).map((f) => f.severity)).toEqual(['critical']);

    const onEdge = project(twoZones({}, edge('a', 'b', '    enforcedBy: []\n')));
    expect((await crossings(onEdge))[0]).toMatchObject({ enforced: false, enforcedBy: [] });
    expect(await finding(onEdge, 'edge-enforcement-unused')).toEqual([]);

    // Also on an edge that crosses nothing: an empty list is not "unused enforcement".
    const inside = project(`${LEVELS}nodes:\n${svc('a')}${svc('a2')}${zone('lo', '    trust: low\n    contains: [a, a2]\n')}edges:\n${edge('a', 'a2', '    enforcedBy: []\n')}`);
    expect(await finding(inside, 'edge-enforcement-unused')).toEqual([]);
  });

  it('a non-empty enforcedBy on an edge that crosses nothing is edge-enforcement-unused (warning)', async () => {
    guideHas('a non-empty list on an edge that crosses nothing gives `edge-enforcement-unused` (warning)');
    const root = project(`${LEVELS}nodes:\n${svc('a')}${svc('a2')}${zone('lo', '    trust: low\n    contains: [a, a2]\n')}edges:\n${edge('a', 'a2', '    enforcedBy:\n      - { kind: mtls }\n')}`);
    expect((await finding(root, 'edge-enforcement-unused')).map((f) => f.severity)).toEqual(['warning']);
  });
});

describe('guide section 6: vendor zones and coarse/fine edges', () => {
  const vendor = (id: string, fields: string) => `  - id: ${id}\n    type: zone/vendor\n${fields}`;

  it('sibling vendor zones at the lowest level are lateral crossings', async () => {
    guideHas('Sibling vendor zones at the same lowest level are separate trust zones.');
    guideHas('is a `lateral` crossing');
    const root = project(
      `trustLevels: [internet, app]\nnodes:\n${svc('s1')}${svc('s2')}${vendor('v1', '    trust: internet\n    contains: [s1]\n')}${vendor('v2', '    trust: internet\n    contains: [s2]\n')}edges:\n${edge('s1', 's2')}`,
    );
    expect((await crossings(root)).map((c) => c.direction)).toEqual(['lateral']);
    expect((await finding(root, 'trust-crossing-unenforced')).map((f) => f.severity)).toEqual(['warning']);
  });

  it('a vendor zone without trust nested in internet adds no crossings', async () => {
    guideHas('so its edges to other members of `internet` add no crossings');
    const root = project(
      `trustLevels: [internet, app]\nnodes:\n${svc('s1')}${svc('n')}${vendor('v1', '    contains: [s1]\n')}${zone('internet', '    trust: internet\n    contains: [v1, n]\n')}edges:\n${edge('s1', 'n')}`,
    );
    expect(await crossings(root)).toEqual([]);
  });

  it('a coarse and a fine edge to a subsystem are two crossings', async () => {
    guideHas('Every drawn edge is its own crossing.');
    const root = project(
      `${LEVELS}nodes:\n${svc('a')}  - id: rt\n    ref: rt.yaml\n${zone('lo', '    trust: low\n    contains: [a]\n')}${zone('hi', '    trust: high\n    contains: [rt]\n')}edges:\n${edge('a', 'rt')}${edge('a', "'@rt/worker'")}`,
      { 'rt.yaml': 'id: rt\ntype: compute/service\nnodes:\n  - id: worker\n    type: compute/worker\n' },
    );
    const found = await crossings(root);
    expect(found).toHaveLength(2);
    expect(found.every((c) => c.direction === 'up')).toBe(true);
  });
});
