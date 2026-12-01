import { stringify } from 'yaml';
import { isAppend, type Node } from '@/types';
import { useFileStore } from '@/store/fileStore';
import { AppendCaption } from './AppendCaption';

interface Props {
  node: Node;
}

function formatValue(value: unknown): string {
  return typeof value === 'string' ? value : stringify(value).trimEnd();
}

/**
 * A patch entry that only enriches a node of the base project. Its type lives in
 * the base, which the app does not load yet, so there is no type-driven form:
 * the panel lists the fields this project sets on the node.
 */
export function PatchEntryPanel({ node }: Props) {
  const base = useFileStore((s) => s.extendsBase);
  const fields = Object.entries(node).filter(([key]) => key !== 'id');

  return (
    <div className="p-4" data-testid="patch-entry-panel">
      <h3 className="text-sm font-medium">{node.id}</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Changes to a node of the base project{base ? ` (${base})` : ''}. Its type comes from the base.
      </p>
      {fields.length === 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">This entry sets no fields.</p>
      ) : (
        <dl className="mt-3 space-y-2 text-xs">
          {fields.map(([key, value]) => (
            <div key={key}>
              <dt className="font-medium text-muted-foreground">{key}</dt>
              <dd className="mt-0.5 whitespace-pre-wrap break-all font-mono">
                {isAppend(value) && <AppendCaption />}
                {formatValue(isAppend(value) ? value.append : value)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
