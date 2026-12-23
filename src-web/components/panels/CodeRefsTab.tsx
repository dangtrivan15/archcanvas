import { useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import { FileIcon } from 'lucide-react';
import { useSession } from '@/session';
import { CopyButton } from '@/components/ui/copy-button';
import { duration, ease } from '@/lib/motion';
import { isAppend, listEntries, withEntries, type Appendable } from '@/types';
import { AppendCaption } from './AppendCaption';
import { useProjectWritable } from '@/store/editGate';

interface Props {
  /** The field as the file holds it; in a patch file it may be `{ append: [...] }`. */
  codeRefs: Appendable<string> | null | undefined;
  canvasId: string;
  nodeId: string;
}

export function CodeRefsTab({ codeRefs: field, canvasId, nodeId }: Props) {
  const session = useSession();
  const prefersReduced = useReducedMotion();
  const writable = useProjectWritable();
  const [showInput, setShowInput] = useState(false);
  const [value, setValue] = useState('');
  const codeRefs = listEntries(field);

  const save = (updated: string[]) => {
    session.graph.getState().updateNode(canvasId, nodeId, { codeRefs: withEntries(field, updated) });
  };

  const addRef = () => {
    const trimmed = value.trim();
    if (!trimmed || codeRefs.includes(trimmed)) return;
    save([...codeRefs, trimmed]);
    setValue('');
    setShowInput(false);
  };

  const deleteRef = (index: number) => {
    save(codeRefs.filter((_, i) => i !== index));
  };

  return (
    <div className="space-y-1.5">
      {isAppend(field) && <AppendCaption />}
      {codeRefs.length === 0 && !showInput && (
        <p className="text-xs text-muted-foreground">No code refs yet.</p>
      )}

      <AnimatePresence initial={false}>
        {codeRefs.map((ref, i) => (
          <motion.div
            key={ref}
            layout={!prefersReduced}
            initial={prefersReduced ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReduced ? undefined : { opacity: 0, x: -20 }}
            transition={{ duration: duration.normal, ease: ease.out }}
            className="group flex items-center gap-1.5 rounded border px-2 py-1 text-xs hover:bg-accent"
          >
            <FileIcon className="shrink-0 text-muted-foreground" size={12} />

            <span className="flex-1 font-mono text-foreground truncate">
              {ref}
            </span>

            <CopyButton
              content={ref}
              iconSize={10}
              className="shrink-0 text-muted-foreground hover:text-primary"
              title="Copy path"
            />

            {writable && (
              <button
                onClick={() => deleteRef(i)}
                className="hidden group-hover:inline text-muted-foreground hover:text-destructive px-0.5"
                title="Remove"
              >
                &times;
              </button>
            )}
          </motion.div>
        ))}
      </AnimatePresence>

      <AnimatePresence>
        {writable && showInput && (
          <motion.div
            key="add-ref-input"
            initial={prefersReduced ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReduced ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: duration.normal, ease: ease.out }}
            className="flex gap-1 items-center"
          >
            <input
              autoFocus
              className="flex-1 border rounded px-1.5 py-0.5 text-xs font-mono"
              placeholder="src/path/to/file.ts"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addRef();
                if (e.key === 'Escape') { setShowInput(false); setValue(''); }
              }}
            />
            <button
              onClick={addRef}
              className="text-xs bg-primary text-primary-foreground rounded px-2 py-0.5 hover:bg-primary-hover"
            >
              Add
            </button>
            <button
              onClick={() => { setShowInput(false); setValue(''); }}
              className="text-xs text-muted-foreground hover:text-foreground px-1"
            >
              Cancel
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {writable && !showInput && (
        <button
          onClick={() => setShowInput(true)}
          className="text-xs text-primary hover:underline mt-1"
        >
          + Add Code Ref
        </button>
      )}
    </div>
  );
}
