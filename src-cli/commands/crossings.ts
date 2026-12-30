import type { EnforcementSource } from '@/core/overlay';
import { edgeKeyOf } from '@/core/overlay';
import { ownerAt } from '@/storage/patch';
import { openProject } from '../project';
import type { CommandSpec } from '../run';

/** An enforcement entry as printed; `project` names a base project that wrote it (spec rule 7). */
type PrintedEnforcement = EnforcementSource & { project?: string };

export const crossingsCommand: CommandSpec = {
  name: 'crossings',
  summary: 'List the trust-zone crossings and what enforces them',
  flags: [{ name: 'unenforced', takesValue: false }],
  positionals: { min: 0, max: 0 },
  async run(ctx) {
    const unenforcedOnly = ctx.args.flags.unenforced === true;
    const project = await openProject(ctx.root(), ctx.args.global, ctx.io);
    const model = project.loadModel();
    const { view, tree, index } = model;

    /** The base project that wrote the entry, or undefined when the opened project wrote it. */
    const fromBase = (owner: string | undefined) => (owner !== undefined && owner !== view.self ? owner : undefined);

    const tagged = (c: (typeof model.crossings)[number]): PrintedEnforcement[] => {
      const edge = index.edges.find(
        (e) =>
          e.canvas === c.canvas &&
          e.from === c.from &&
          e.to === c.to &&
          e.edge.from.port === c.fromPort &&
          e.edge.to.port === c.toPort &&
          e.edge.from.job === c.fromJob &&
          e.edge.to.job === c.toJob,
      );
      const edgeOwner = edge
        ? view.provenance.get(c.canvas)?.edgePathFields.get(edgeKeyOf(edge.edge.from, edge.edge.to))
        : undefined;
      // Each zone's entries, then the edge's, arrive in list order, so counting per list gives each entry's index.
      const counts = new Map<string, number>();
      const nextIndex = (list: string) => {
        const i = counts.get(list) ?? 0;
        counts.set(list, i + 1);
        return i;
      };
      return c.enforcedBy.map((e): PrintedEnforcement => {
        let owner: string | undefined;
        if (e.source === 'edge') owner = ownerAt(edgeOwner, nextIndex('edge'));
        else if (e.source === 'zone') {
          const i = nextIndex(`zone:${e.zone}`);
          const z = tree.byPath.get(e.zone);
          owner = z ? ownerAt(view.provenance.get(z.canvas)?.pathFields.get(z.id)?.get('enforcedBy'), i) : undefined;
        }
        const p = fromBase(owner);
        return p === undefined ? e : { ...e, project: p };
      });
    };

    const crossings = model.crossings
      .filter((c) => !unenforcedOnly || !c.enforced)
      .map((c) => ({
        from: c.from,
        to: c.to,
        ...(c.fromPort !== undefined ? { fromPort: c.fromPort } : {}),
        ...(c.toPort !== undefined ? { toPort: c.toPort } : {}),
        ...(c.fromJob !== undefined ? { fromJob: c.fromJob } : {}),
        ...(c.toJob !== undefined ? { toJob: c.toJob } : {}),
        ...(c.protocol !== undefined ? { protocol: c.protocol } : {}),
        ...(c.callback ? { callback: true } : {}),
        ...(c.fromZone !== undefined ? { fromZone: c.fromZone } : {}),
        ...(c.toZone !== undefined ? { toZone: c.toZone } : {}),
        ...(c.fromTrustZone !== undefined ? { fromTrustZone: c.fromTrustZone } : {}),
        ...(c.toTrustZone !== undefined ? { toTrustZone: c.toTrustZone } : {}),
        direction: c.direction,
        enforcedBy: tagged(c),
        enforced: c.enforced,
      }))
      .sort(
        (a, b) =>
          cmp(a.from, b.from) ||
          cmp(a.to, b.to) ||
          cmp(a.fromPort, b.fromPort) ||
          cmp(a.toPort, b.toPort) ||
          cmp(a.fromJob, b.fromJob) ||
          cmp(a.toJob, b.toJob),
      );

    const lines = crossings.map(
      (c) =>
        `${c.from} -> ${c.to}  ${c.direction}  ${c.enforced ? 'enforced' : 'UNENFORCED'}` +
        (c.enforcedBy.length > 0 ? `  by ${c.enforcedBy.map((e) => e.kind).join(', ')}` : ''),
    );
    return { result: { crossings }, text: lines.join('\n') || 'No crossings', exitCode: 0 };
  },
};

function cmp(a: string | undefined, b: string | undefined): number {
  return (a ?? '') < (b ?? '') ? -1 : (a ?? '') > (b ?? '') ? 1 : 0;
}
