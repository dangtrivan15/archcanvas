import { useState } from 'react';
import { hasNodeType, type InlineNode, type NodeJob, type PropertyValue } from '@/types';
import { useCombined } from '@/store/combinedCanvas';
import { useFileStore } from '@/store/fileStore';
import { mergeAsk } from '@/store/mergeDrop';
import { confirmJobEdit, moveAsk, panelSplitAsk } from '@/store/jobDrop';
import { mergeRefusal } from '@/core/graph/jobEdits';
import { parseTypeRef } from '@/core/registry/version';
import { useSession } from '@/session';
import { useRegistryStore } from '@/store/registryStore';
import { useProjectWritable } from '@/store/editGate';
import { baseJobsRefusal } from '@/store/graphStore';
import { implementsOf, jobLabel, jobsOf, NO_TYPES } from '@/core/graph/jobs';
import { ArgsForm, controlClass } from './ArgsForm';
import { ReadOnlyValue } from './ReadOnlyValue';
import { refusalText } from './refusalText';

interface Props {
  node: InlineNode;
  canvasId: string;
}

/** One block per job the node does: its name, text and args. Notes and code references are edited in the file. */
export function JobsSection({ node, canvasId }: Props) {
  const session = useSession();
  const jobs = jobsOf(node);
  const registry = useRegistryStore((s) => s.registry);
  if (jobs.length === 0) return null;
  // A base node's jobs are the base's to rename: the check the job gestures make before they ask for a
  // name. `node` is read from the project and the base, so this renders again whenever the answer can change.
  const namesFixed = baseJobsRefusal(session, canvasId, [node.id]) !== undefined;
  return (
    <div className="space-y-3 border-t border-border pt-3">
      {jobs.map((job) => (
        <JobBlock
          key={job.name}
          node={node}
          job={job}
          canvasId={canvasId}
          label={jobLabel(job, registry ?? NO_TYPES)}
          nameFixed={namesFixed}
        />
      ))}
    </div>
  );
}

interface BlockProps {
  node: InlineNode;
  job: NodeJob;
  canvasId: string;
  label: string;
  /** The job's name can't be changed here (the base owns the node), though its other fields can. */
  nameFixed: boolean;
}

function JobBlock({ node, job, canvasId, label, nameFixed }: BlockProps) {
  const session = useSession();
  const registry = useRegistryStore((s) => s.registry);
  const writable = useProjectWritable();
  const [refusal, setRefusal] = useState<string | undefined>();
  const [name, setName] = useState(job.name);
  const [prev, setPrev] = useState(job.name);
  if (prev !== job.name) {
    setPrev(job.name);
    setName(job.name);
  }

  const jobDef = registry?.resolve(job.type);
  const args = job.args ?? {};

  // The whole list goes in, with only this job changed.
  const change = (patch: Partial<NodeJob>) => {
    const jobs = jobsOf(node).map((j) => (j.name === job.name ? { ...j, ...patch } : j));
    setRefusal(refusalText(session.graph.getState().updateNode(canvasId, node.id, { jobs })));
  };

  const commitName = () => {
    if (name === job.name) return;
    const result = session.graph.getState().editJobs(canvasId, { kind: 'rename', nodeId: node.id, job: job.name, name });
    setRefusal(refusalText(result));
  };

  return (
    <section data-testid="job-block" className="space-y-2">
      <h4 className="text-xs font-semibold text-foreground">{label}</h4>
      {writable && !nameFixed && <JobActions node={node} job={job} canvasId={canvasId} />}
      {refusal && (
        <p role="alert" className="text-xs text-destructive">
          {refusal}
        </p>
      )}
      <Field label="name">
        {writable && !nameFixed ? (
          <input
            aria-label={`${job.name} name`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitName();
            }}
            className={`w-full ${controlClass}`}
          />
        ) : (
          <ReadOnlyValue value={job.name} />
        )}
      </Field>
      <Field label="displayName">
        {writable ? (
          <input
            aria-label={`${job.name} displayName`}
            value={job.displayName ?? ''}
            onChange={(e) => change({ displayName: e.target.value || undefined })}
            className={`w-full ${controlClass}`}
          />
        ) : (
          <ReadOnlyValue value={job.displayName} />
        )}
      </Field>
      <Field label="description">
        {writable ? (
          <textarea
            aria-label={`${job.name} description`}
            value={job.description ?? ''}
            onChange={(e) => change({ description: e.target.value || undefined })}
            rows={2}
            className={`w-full ${controlClass}`}
          />
        ) : (
          <ReadOnlyValue value={job.description} multiline />
        )}
      </Field>
      {jobDef && (
        <ArgsForm
          specArgs={jobDef.spec?.args ?? []}
          args={args}
          writable={writable}
          onChange={(argName: string, value: PropertyValue) => change({ args: { ...args, [argName]: value } })}
        />
      )}
      {(job.notes?.length ?? 0) > 0 && (
        <Field label="notes">
          {job.notes!.map((n, i) => (
            <p key={n.id ?? i} className="text-xs text-foreground break-words">
              {n.content}
            </p>
          ))}
        </Field>
      )}
      {(job.codeRefs?.length ?? 0) > 0 && (
        <Field label="codeRefs">
          {job.codeRefs!.map((ref) => (
            <p key={ref} className="font-mono text-xs text-foreground break-all">
              {ref}
            </p>
          ))}
        </Field>
      )}
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="text-xs">
      <span className="block font-medium text-foreground mb-0.5">{label}</span>
      {children}
    </div>
  );
}

/** Native selection keeps every eligible destination reachable by keyboard, even with one job. */
export function JobActions({ node, canvasId, job }: Props & { job?: NodeJob }) {
  const session = useSession();
  const registry = useRegistryStore((s) => s.registry);
  const own = useFileStore((s) => s.getCanvas(canvasId)?.data);
  const canvas = useCombined(canvasId)?.canvas ?? own;
  if (!registry || !canvas || !session.canEdit(canvasId).ok || baseJobsRefusal(session, canvasId, [node.id])) return null;

  const type = parseTypeRef(job?.type ?? node.type).typeKey;
  const targets = (canvas.nodes ?? []).filter((n) =>
    n.id !== node.id && hasNodeType(n) && implementsOf(registry.resolve(n.type)).includes(type) &&
    !baseJobsRefusal(session, canvasId, [n.id]) && (job || !mergeRefusal(canvas, node.id, n.id, registry)));
  if (!job && !targets.length) return null;

  const move = (id: string) => {
    const ask = job
      ? moveAsk(session, canvasId, node.id, job.name, id)
      : mergeAsk(session, canvasId, { boxId: node.id, stackId: id });
    if (ask) void confirmJobEdit(session, canvasId, ask);
  };
  const split = () => {
    if (!job) return;
    const ask = panelSplitAsk(session, canvasId, node.id, job.name);
    if (ask) void confirmJobEdit(session, canvasId, ask);
  };
  const label = job ? 'Move to…' : 'Make it a job of…';
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {job && <button type="button" className="rounded border px-2 py-1 hover:bg-accent" onClick={split}>Make its own node</button>}
      <select
        className="max-w-full rounded border bg-background px-2 py-1 disabled:opacity-50"
        aria-label={job ? `${label} (${job.name})` : label}
        value=""
        disabled={!targets.length}
        onChange={(e) => move(e.target.value)}
      >
        <option value="" disabled>{label}</option>
        {targets.map((target) => (
          <option key={target.id} value={target.id}>
            {'displayName' in target && target.displayName ? `${target.displayName} (${target.id})` : target.id}
          </option>
        ))}
      </select>
    </div>
  );
}
