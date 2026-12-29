import { useState, useMemo, useRef, useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { isAppend, listEntries, withEntries, type Edge } from '@/types';
import { endLabelOf } from '@/core/overlay/address';
import { useSession } from '@/session';
import type { EdgeRef } from '@/core/graph/engine';
import { useFileStore } from '@/store/fileStore';
import { isPatchCanvas } from '@/storage/patchCanvases';
import type { Origin3 } from '@/core/graph/combined';
import { useCombined } from '@/store/combinedCanvas';
import { OriginLine } from './OriginLine';
import { ReadOnlyValue } from './ReadOnlyValue';
import { useProjectWritable } from '@/store/editGate';
import { NotesTab } from './NotesTab';
import { AppendCaption } from './AppendCaption';
import { useDraft, type Draft } from './useDraft';
import { duration, ease } from '@/lib/motion';

interface Props {
  edge: Edge;
  canvasId: string;
  /** Where the edge comes from, on a combined canvas. */
  origin?: Origin3;
}

export function EdgeDetailPanel({ edge, canvasId, origin }: Props) {
  const session = useSession();
  const prefersReduced = useReducedMotion();
  const writable = useProjectWritable();
  const from = edge.from.node;
  const to = edge.to.node;
  const edgeRef: EdgeRef = { from: edge.from, to: edge.to };

  const label = useDraft(edge.label ?? '');
  const protocol = useDraft(edge.protocol ?? '');
  const [showEntityInput, setShowEntityInput] = useState(false);
  const [entityQuery, setEntityQuery] = useState('');
  const [highlightIndex, setHighlightIndex] = useState(0);
  const comboboxRef = useRef<HTMLDivElement>(null);

  const entities = listEntries(edge.entities);

  // Get all canvas entities for autocomplete
  const combined = useCombined(canvasId);
  const ownEntities = useFileStore((s) => s.getCanvas(canvasId)?.data.entities);
  const shownEntities = combined ? combined.canvas.entities : ownEntities;
  const canvasEntities = useMemo(() => shownEntities ?? [], [shownEntities]);

  // Filter entities for dropdown
  const filteredEntities = useMemo(() => {
    if (!entityQuery.trim()) return [];
    const q = entityQuery.toLowerCase();
    return canvasEntities
      .filter((e) => e.name.toLowerCase().includes(q))
      .filter((e) => !entities.includes(e.name));
  }, [entityQuery, canvasEntities, entities]);

  // A patch file can't see the base's entities, so a new name may already be defined
  // there: the edge only references it. Define it in the Entities panel if the base doesn't.
  const inPatch = useMemo(() => {
    const project = session.file.getState().project;
    return !!project && isPatchCanvas(project, canvasId);
  }, [canvasId, session]);

  // Show "Create" option only when no case-insensitive match exists
  const showCreateOption = useMemo(() => {
    const trimmed = entityQuery.trim();
    if (!trimmed) return false;
    const q = trimmed.toLowerCase();
    return !canvasEntities.some((e) => e.name.toLowerCase() === q);
  }, [entityQuery, canvasEntities]);

  const dropdownItems = useMemo(() => {
    const items: { type: 'existing' | 'create'; name: string }[] =
      filteredEntities.map((e) => ({ type: 'existing' as const, name: e.name }));
    if (showCreateOption) {
      items.push({ type: 'create', name: entityQuery.trim() });
    }
    return items;
  }, [filteredEntities, showCreateOption, entityQuery]);

  // Reset highlight when the number of dropdown items changes (derived during render, not in an effect)
  const [itemCount, setItemCount] = useState(dropdownItems.length);
  if (itemCount !== dropdownItems.length) {
    setItemCount(dropdownItems.length);
    setHighlightIndex(0);
  }

  // Close on outside click
  useEffect(() => {
    if (!showEntityInput) return;
    const handler = (e: MouseEvent) => {
      if (comboboxRef.current && !e.composedPath().includes(comboboxRef.current)) {
        setShowEntityInput(false);
        setEntityQuery('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showEntityInput]);

  // Only what the user changed is written: an untouched field is not pinned into a patch.
  const saveField = (field: 'label' | 'protocol', draft: Draft) => {
    if (!draft.changed) return;
    session.graph.getState().updateEdge(canvasId, edgeRef, { [field]: draft.value || undefined });
  };

  const assignEntityToEdge = (name: string) => {
    session.graph.getState().updateEdge(canvasId, edgeRef, {
      entities: withEntries(edge.entities, [...entities, name]),
    });
    setEntityQuery('');
    setShowEntityInput(false);
  };

  const selectItem = (item: { type: 'existing' | 'create'; name: string }) => {
    if (item.type === 'existing' || inPatch) {
      assignEntityToEdge(item.name);
    } else {
      // Quick-create: add entity first, then assign
      const result = session.graph.getState().addEntity(canvasId, { name: item.name });
      if (!result.ok && result.error.code !== 'DUPLICATE_ENTITY') {
        return; // Unexpected error — don't assign
      }
      // DUPLICATE_ENTITY is a race condition — entity already exists, still assign
      assignEntityToEdge(item.name);
    }
  };

  const handleEntityKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setShowEntityInput(false);
      setEntityQuery('');
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIndex((i) => Math.min(i + 1, dropdownItems.length - 1));
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIndex((i) => Math.max(i - 1, 0));
    }
    if (e.key === 'Enter' && dropdownItems.length > 0) {
      e.preventDefault();
      selectItem(dropdownItems[highlightIndex]);
    }
  };

  const removeEntity = (name: string) => {
    session.graph.getState().updateEdge(canvasId, edgeRef, {
      entities: withEntries(edge.entities, entities.filter((e) => e !== name)),
    });
  };

  const inputClass = 'w-full border rounded px-1 py-0.5 text-xs';

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="p-3 border-b">
        <h3 className="font-medium text-sm">
          <span className="font-mono">{endLabelOf({ ...edge.from, node: from })}</span>
          <span className="text-muted-foreground mx-1">&rarr;</span>
          <span className="font-mono">{endLabelOf({ ...edge.to, node: to })}</span>
        </h3>
        <OriginLine origin={origin} />
        {edge.protocol && (
          <p className="text-xs text-muted-foreground mt-0.5">{edge.protocol}</p>
        )}
      </div>

      <div className="flex-1 overflow-auto p-3 space-y-4">
        {/* Label */}
        <div className="text-xs">
          <label className="block font-medium text-foreground mb-0.5">Label</label>
          {writable ? (
            <input
              className={inputClass}
              value={label.value}
              placeholder="Optional label"
              onChange={(e) => label.set(e.target.value)}
              onBlur={() => saveField('label', label)}
              onKeyDown={(e) => e.key === 'Enter' && saveField('label', label)}
            />
          ) : (
            <ReadOnlyValue value={edge.label} empty="No label" />
          )}
        </div>

        {/* Protocol */}
        <div className="text-xs">
          <label className="block font-medium text-foreground mb-0.5">Protocol</label>
          {writable ? (
            <input
              className={inputClass}
              value={protocol.value}
              placeholder="e.g. HTTP, gRPC, Kafka"
              onChange={(e) => protocol.set(e.target.value)}
              onBlur={() => saveField('protocol', protocol)}
              onKeyDown={(e) => e.key === 'Enter' && saveField('protocol', protocol)}
            />
          ) : (
            <ReadOnlyValue value={edge.protocol} empty="No protocol" />
          )}
        </div>

        {/* Callback */}
        <div className="text-xs">
          {writable ? (
          <label className="flex items-center gap-1.5 font-medium text-foreground">
            <input
              type="checkbox"
              checked={edge.callback === true}
              onChange={(e) =>
                session.graph.getState().updateEdge(canvasId, edgeRef, { callback: e.target.checked ? true : undefined })
              }
            />
            Callback (reply to a request going the other way)
          </label>
          ) : (
            <p className="font-medium text-foreground">
              Callback (reply to a request going the other way): {edge.callback === true ? 'Yes' : 'No'}
            </p>
          )}
        </div>

        {/* Entities */}
        <div className="text-xs">
          <label className="block font-medium text-foreground mb-1">Entities</label>
          {isAppend(edge.entities) && <AppendCaption />}
          {entities.length === 0 && !showEntityInput && (
            <p className="text-muted-foreground mb-1">No entities.</p>
          )}
          <div className="flex flex-wrap gap-1 mb-1">
            <AnimatePresence initial={false}>
              {entities.map((name) => (
                <motion.span
                  key={name}
                  layout={!prefersReduced}
                  initial={prefersReduced ? false : { scale: 0.95, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={prefersReduced ? undefined : { scale: 0.95, opacity: 0 }}
                  transition={{ duration: duration.normal, ease: ease.out }}
                  className="inline-flex items-center gap-0.5 bg-accent text-accent-foreground rounded px-1.5 py-0.5 text-[10px]"
                >
                  {name}
                  {writable && (
                    <button
                      onClick={() => removeEntity(name)}
                      className="text-muted-foreground hover:text-foreground ml-0.5 leading-none"
                      title="Remove entity"
                    >
                      &times;
                    </button>
                  )}
                </motion.span>
              ))}
            </AnimatePresence>
          </div>

          {!writable ? null : showEntityInput ? (
            <div ref={comboboxRef} className="relative">
              <input
                autoFocus
                className="w-full border rounded px-1.5 py-0.5 text-xs"
                placeholder="Search or create entity..."
                value={entityQuery}
                onChange={(e) => setEntityQuery(e.target.value)}
                onKeyDown={handleEntityKeyDown}
              />
              {entityQuery.trim() && dropdownItems.length > 0 && (
                <ul
                  role="listbox"
                  className="absolute z-10 mt-0.5 w-full bg-popover text-popover-foreground border rounded shadow-md max-h-40 overflow-auto"
                >
                  {dropdownItems.map((item, i) => (
                    <li
                      key={item.type === 'create' ? `create-${item.name}` : item.name}
                      role="option"
                      aria-selected={i === highlightIndex}
                      className={`px-2 py-1 cursor-pointer text-xs ${
                        i === highlightIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent'
                      }`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => selectItem(item)}
                    >
                      {item.type === 'create' ? (
                        <span className="text-primary">
                          {inPatch ? 'Use' : 'Create'} "{item.name}"
                        </span>
                      ) : (
                        item.name
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <button
              onClick={() => setShowEntityInput(true)}
              className="text-primary hover:underline"
            >
              + Add Entity
            </button>
          )}
        </div>

        {/* Notes */}
        <div className="text-xs">
          <label className="block font-medium text-foreground mb-1">Notes</label>
          <NotesTab notes={edge.notes} canvasId={canvasId} from={edge.from} to={edge.to} />
        </div>
      </div>
    </div>
  );
}
