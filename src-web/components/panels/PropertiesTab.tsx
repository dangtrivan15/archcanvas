import type { InlineNode } from '@/types';
import type { ArgDef, NodeDef } from '@/types/nodeDefSchema';
import type { PropertyValue } from '@/types/schema';
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { refusalText } from './refusalText';
import { useGraphStore } from '@/store/graphStore';
import { Checkbox } from '@/components/ui/checkbox';
import { useProjectWritable } from '@/store/editGate';
import { ReadOnlyValue } from './ReadOnlyValue';

// Border, placeholder and focus ring come from the form-control base style in index.css.
const controlClass = 'rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground';

interface Props {
  node: InlineNode;
  nodeDef: NodeDef | undefined;
  canvasId: string;
}

export function PropertiesTab({ node, nodeDef, canvasId }: Props) {
  const args = node.args ?? {};
  const writable = useProjectWritable();

  const [refusal, setRefusal] = useState<string | undefined>();

  // `args` is the node as drawn (on a combined canvas: the base's args with this
  // project's changes), so only the key the user changed differs from what is there.
  const updateArg = (name: string, value: PropertyValue) => {
    const result = useGraphStore.getState().updateNode(canvasId, node.id, {
      args: { ...args, [name]: value },
    });
    setRefusal(refusalText(result));
  };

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
              <ReadOnlyValue value={val as PropertyValue} />
            )}
          </div>
        ))}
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
      {specArgs.map((arg) => (
        <div key={arg.name} className="text-xs">
          <label className="block font-medium text-foreground mb-0.5">
            {arg.name}
            {arg.required ? <span className="text-destructive ml-0.5">*</span> : ''}
          </label>
          {writable ? (
            renderArgInput(arg, args[arg.name], (val) => updateArg(arg.name, val))
          ) : (
            <ReadOnlyValue value={(args[arg.name] ?? arg.default) as PropertyValue | undefined} />
          )}
          {arg.description && (
            <p className="text-muted-foreground mt-0.5">{arg.description}</p>
          )}
        </div>
      ))}
      {specArgs.length === 0 && (
        <p className="text-xs text-muted-foreground">No configurable properties</p>
      )}
    </div>
  );
}

function renderArgInput(
  arg: ArgDef,
  value: PropertyValue | undefined,
  onChange: (val: PropertyValue) => void,
) {
  const inputClass = `w-full ${controlClass}`;

  switch (arg.type) {
    case 'boolean':
      return (
        <Checkbox
          checked={Boolean(value ?? arg.default ?? false)}
          onCheckedChange={(checked) => onChange(Boolean(checked))}
          className="mt-0.5"
        />
      );

    case 'number':
      return (
        <input
          type="number"
          value={String(value ?? arg.default ?? '')}
          onChange={(e) => onChange(Number(e.target.value))}
          className={inputClass}
        />
      );

    case 'enum':
      return (
        <div className="relative">
          <select
            value={String(value ?? arg.default ?? '')}
            onChange={(e) => onChange(e.target.value)}
            className={`${inputClass} appearance-none pr-6`}
          >
            {(arg.options ?? []).map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
          <ChevronDown
            aria-hidden
            className="pointer-events-none absolute right-1.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
        </div>
      );

    case 'duration':
      return (
        <input
          type="text"
          value={String(value ?? arg.default ?? '')}
          onChange={(e) => onChange(e.target.value)}
          placeholder="e.g. 30s, 5m, 1h"
          className={inputClass}
        />
      );

    case 'string':
    default:
      return (
        <input
          type="text"
          value={String(value ?? arg.default ?? '')}
          onChange={(e) => onChange(e.target.value)}
          className={inputClass}
        />
      );
  }
}
