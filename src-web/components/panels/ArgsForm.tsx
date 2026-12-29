import type { ArgDef } from '@/types/nodeDefSchema';
import type { PropertyMap, PropertyValue } from '@/types/schema';
import { ChevronDown } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { ReadOnlyValue } from './ReadOnlyValue';

// Border, placeholder and focus ring come from the form-control base style in index.css.
export const controlClass = 'rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground';

interface Props {
  specArgs: ArgDef[];
  args: PropertyMap;
  writable: boolean;
  onChange(name: string, value: PropertyValue): void;
}

/** One control per arg a NodeDef declares; plain values when the project can't be edited. */
export function ArgsForm({ specArgs, args, writable, onChange }: Props) {
  return (
    <>
      {specArgs.map((arg) => (
        <div key={arg.name} className="text-xs">
          <label className="block font-medium text-foreground mb-0.5">
            {arg.name}
            {arg.required ? <span className="text-destructive ml-0.5">*</span> : ''}
          </label>
          {writable ? (
            renderArgInput(arg, args[arg.name], (val) => onChange(arg.name, val))
          ) : (
            <ReadOnlyValue value={args[arg.name] ?? arg.default} />
          )}
          {arg.description && <p className="text-muted-foreground mt-0.5">{arg.description}</p>}
        </div>
      ))}
    </>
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
