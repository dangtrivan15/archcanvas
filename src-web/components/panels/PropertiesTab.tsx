import type { InlineNode } from '@/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import type { PropertyValue } from '@/types/schema';
import { useState } from 'react';
import { refusalText } from './refusalText';
import { useSession } from '@/session';
import { useProjectWritable } from '@/store/editGate';
import { ReadOnlyValue } from './ReadOnlyValue';
import { ArgsForm, controlClass } from './ArgsForm';
import { JobActions, JobsSection } from './JobsSection';


interface Props {
  node: InlineNode;
  nodeDef: NodeDef | undefined;
  canvasId: string;
}

export function PropertiesTab({ node, nodeDef, canvasId }: Props) {
  const session = useSession();
  const args = node.args ?? {};
  const writable = useProjectWritable();

  const [refusal, setRefusal] = useState<string | undefined>();

  // `args` is the node as drawn (on a combined canvas: the base's args with this
  // project's changes), so only the key the user changed differs from what is there.
  const updateArg = (name: string, value: PropertyValue) => {
    const result = session.graph.getState().updateNode(canvasId, node.id, {
      args: { ...args, [name]: value },
    });
    setRefusal(refusalText(result));
  };

  // A node's jobs resolve their own types, so they show whether or not the node's type does.
  const jobs = (node.jobs?.length ?? 0) > 0 && <JobsSection node={node} canvasId={canvasId} />;

  // If no NodeDef, show raw key-value editor
  if (!nodeDef) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-warning-foreground">Unknown node type — raw args editor</p>
        {refusal && (
          <p role="alert" className="text-xs text-destructive">
            {refusal}
          </p>
        )}
        {Object.entries(args).map(([key, val]) => (
          <div key={key} className="flex items-center gap-2 text-xs">
            <span className="font-mono text-muted-foreground w-24 truncate">{key}</span>
            {writable ? (
              <input
                value={String(val ?? '')}
                onChange={(e) => updateArg(key, e.target.value)}
                className={`flex-1 ${controlClass}`}
              />
            ) : (
              <ReadOnlyValue value={val} />
            )}
          </div>
        ))}
        {jobs}
      </div>
    );
  }

  // Dynamic form from NodeDef args
  const specArgs = nodeDef.spec?.args ?? [];

  return (
    <div className="space-y-3">
      {refusal && (
        <p role="alert" className="text-xs text-destructive">
          {refusal}
        </p>
      )}
      {writable && !jobs && <JobActions node={node} canvasId={canvasId} />}
      <ArgsForm specArgs={specArgs} args={args} writable={writable} onChange={updateArg} />
      {specArgs.length === 0 && (
        <p className="text-xs text-muted-foreground">No configurable properties</p>
      )}
      {jobs}
    </div>
  );
}
