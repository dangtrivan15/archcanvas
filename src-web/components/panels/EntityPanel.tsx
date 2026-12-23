import { useState, useMemo } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useFileStore } from '../../store/fileStore';
import { useNavigationStore } from '../../store/navigationStore';
import { useSession } from '@/session';
import { useCombined } from '../../store/combinedCanvas';
import { edgeRefKey, type EntityUpdates } from '../../core/graph/engine';
import { entityOrigin, type Origin3 } from '../../core/graph/combined';
import { OriginLine } from './OriginLine';
import { getEntitiesForCanvas, findEntityUsages } from '../../core/entity/resolver';
import type { ResolvedProject } from '../../storage/fileResolver';
import { isAppend, listEntries, withEntries, type Entity } from '../../types/schema';
import { AppendCaption } from './AppendCaption';
import { useDraft } from './useDraft';
import { ReadOnlyValue } from './ReadOnlyValue';
import { useProjectWritable } from '../../store/editGate';
import type { EntityUsage } from '../../core/entity/resolver';
import { duration, ease, entrance, withReducedMotion } from '@/lib/motion';

function CreateEntityForm({
  canvasId,
  onClose,
}: {
  canvasId: string;
  onClose: () => void;
}) {
  const session = useSession();
  const prefersReduced = useReducedMotion();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [codeRefsInput, setCodeRefsInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleCreate = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const entity: { name: string; description?: string; codeRefs?: string[] } = { name: trimmed };
    const desc = description.trim();
    if (desc) entity.description = desc;
    const refs = codeRefsInput.split(',').map((s) => s.trim()).filter(Boolean);
    if (refs.length > 0) entity.codeRefs = refs;

    const result = session.graph.getState().addEntity(canvasId, entity);
    if (!result.ok) {
      if (result.error.code === 'DUPLICATE_ENTITY') {
        setError(`Entity "${trimmed}" already exists`);
      } else {
        setError(result.error.code);
      }
      return;
    }
    onClose();
  };

  return (
    <motion.div
      initial={prefersReduced ? false : { height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      transition={{ duration: duration.moderate, ease: ease.out }}
      className="overflow-hidden border-b border-border"
    >
      <div
        className="p-3 space-y-2"
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
      >
        <input
          type="text"
          value={name}
          onChange={(e) => { setName(e.target.value); setError(null); }}
          placeholder="Entity name"
          className="w-full px-2 py-1 text-sm border border-input rounded bg-background"
          autoFocus
        />
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Description (optional)"
          className="w-full px-2 py-1 text-sm border border-input rounded bg-background resize-none"
          rows={2}
        />
        <input
          type="text"
          value={codeRefsInput}
          onChange={(e) => setCodeRefsInput(e.target.value)}
          placeholder="Code refs (comma-separated, optional)"
          className="w-full px-2 py-1 text-sm border border-input rounded bg-background"
        />
        {error && (
          <p className="text-xs text-destructive">{error}</p>
        )}
        <div className="flex gap-2">
          <button
            onClick={handleCreate}
            className="text-xs bg-primary text-primary-foreground rounded px-3 py-1 hover:bg-primary-hover"
          >
            Create
          </button>
          <button
            onClick={onClose}
            className="text-xs text-muted-foreground hover:text-foreground px-2 py-1"
          >
            Cancel
          </button>
        </div>
      </div>
    </motion.div>
  );
}

function EntityRow({
  entity,
  project,
  canvasId,
  origin,
  expanded,
  onToggle,
}: {
  entity: Entity;
  project: ResolvedProject;
  canvasId: string;
  origin?: Origin3;
  expanded: boolean;
  onToggle: () => void;
}) {
  const session = useSession();
  const prefersReduced = useReducedMotion();
  const writable = useProjectWritable();
  const [isEditing, setIsEditing] = useState(false);
  const editDescription = useDraft(entity.description ?? '');
  const codeRefs = listEntries(entity.codeRefs);
  const editCodeRefs = useDraft(codeRefs.join(', '));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const usages = useMemo(() => {
    if (!expanded) return [];
    return findEntityUsages(project, entity.name);
  }, [expanded, project, entity.name]);

  const handleEdit = () => {
    editDescription.reset();
    editCodeRefs.reset();
    setIsEditing(true);
  };

  const handleSave = () => {
    const refsOf = (text: string) => text.split(',').map((s) => s.trim()).filter(Boolean);
    const refs = refsOf(editCodeRefs.value);
    // Only what the user changed is written: an untouched field is not pinned into a patch.
    const updates: EntityUpdates = {};
    const description = editDescription.value.trim();
    if (description !== editDescription.loaded.trim()) updates.description = description;
    if (refs.join('\n') !== refsOf(editCodeRefs.loaded).join('\n')) updates.codeRefs = withEntries(entity.codeRefs, refs);
    if (Object.keys(updates).length > 0) {
      session.graph.getState().updateEntity(canvasId, entity.name, updates);
    }
    setIsEditing(false);
  };

  const handleDelete = () => {
    const result = session.graph.getState().removeEntity(canvasId, entity.name);
    if (!result.ok && result.error.code === 'ENTITY_IN_USE') {
      setDeleteError(`Entity "${entity.name}" is referenced by edges. Remove edge references first.`);
      setConfirmDelete(false);
      return;
    }
    setConfirmDelete(false);
  };

  return (
    <div className="border-b border-border">
      <button
        onClick={onToggle}
        className="w-full px-3 py-2 text-left hover:bg-accent flex items-center justify-between"
      >
        <div className="min-w-0">
          <span className="text-sm font-medium">{entity.name}</span>
          <OriginLine origin={origin} />
          {entity.description && (
            <p className="text-xs text-muted-foreground truncate">{entity.description}</p>
          )}
        </div>
        <motion.span
          className="text-xs text-muted-foreground ml-2 inline-block"
          animate={{ rotate: expanded ? 90 : 0 }}
          transition={prefersReduced ? { duration: 0 } : { duration: duration.moderate, ease: ease.inOut }}
        >
          {'\u25B8'}
        </motion.span>
      </button>
      {expanded && (
        <motion.div
          initial={prefersReduced ? false : { height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          transition={{ duration: duration.moderate, ease: ease.out }}
          className="overflow-hidden"
        >
          <div className="px-3 pb-2 space-y-2">
            {/* Action buttons */}
            {writable && <div className="flex gap-1 justify-end">
              <button
                onClick={handleEdit}
                className="text-xs text-muted-foreground hover:text-primary px-1"
                title="Edit entity"
              >
                Edit
              </button>
              <button
                onClick={() => setConfirmDelete(true)}
                className="text-xs text-muted-foreground hover:text-destructive px-1"
                title="Delete entity"
              >
                Delete
              </button>
            </div>}

            {/* Delete confirmation */}
            {writable && confirmDelete && (
              <div className="bg-destructive/10 rounded p-2 space-y-1">
                <p className="text-xs text-destructive">Delete &ldquo;{entity.name}&rdquo;?</p>
                <div className="flex gap-2">
                  <button
                    onClick={handleDelete}
                    className="text-xs bg-destructive text-destructive-foreground rounded px-2 py-0.5 hover:bg-destructive/90"
                  >
                    Confirm
                  </button>
                  <button
                    onClick={() => setConfirmDelete(false)}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Delete error */}
            {deleteError && (
              <p className="text-xs text-destructive">{deleteError}</p>
            )}

            {/* Edit mode */}
            {writable && isEditing ? (
              <div className="space-y-2">
                <div>
                  <span className="text-xs font-medium text-muted-foreground">Name</span>
                  <p className="text-xs text-foreground font-medium">{entity.name}</p>
                </div>
                <div>
                  <span className="text-xs font-medium text-muted-foreground">Description</span>
                  <textarea
                    value={editDescription.value}
                    onChange={(e) => editDescription.set(e.target.value)}
                    className="w-full px-2 py-1 text-xs border border-input rounded bg-background resize-none"
                    rows={2}
                  />
                </div>
                <div>
                  <span className="text-xs font-medium text-muted-foreground">Code refs</span>
                  {isAppend(entity.codeRefs) && <AppendCaption />}
                  <input
                    type="text"
                    value={editCodeRefs.value}
                    onChange={(e) => editCodeRefs.set(e.target.value)}
                    className="w-full px-2 py-1 text-xs border border-input rounded bg-background"
                    placeholder="Comma-separated paths"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={handleSave}
                    className="text-xs bg-primary text-primary-foreground rounded px-2 py-0.5 hover:bg-primary-hover"
                  >
                    Save
                  </button>
                  <button
                    onClick={() => setIsEditing(false)}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                {writable && entity.description && (
                  <motion.p
                    initial={prefersReduced ? false : { opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: duration.normal, delay: 0.1, ease: ease.out }}
                    className="text-xs text-muted-foreground"
                  >
                    {entity.description}
                  </motion.p>
                )}
                {!writable && (
                  <div>
                    <span className="text-xs font-medium text-muted-foreground">Description</span>
                    <ReadOnlyValue value={entity.description} multiline empty="No description" />
                  </div>
                )}
                {codeRefs.length > 0 && (
                  <div>
                    <span className="text-xs font-medium text-muted-foreground">Code refs:</span>
                    {isAppend(entity.codeRefs) && <AppendCaption />}
                    <ul className="ml-2">
                      {codeRefs.map((ref) => (
                        <li key={ref} className="text-xs text-muted-foreground font-mono">{ref}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {usages.length > 0 && (
                  <div>
                    <span className="text-xs font-medium text-muted-foreground">Used in:</span>
                    <ul className="ml-2">
                      {usages.map((usage: EntityUsage) => (
                        <li key={usage.canvasId} className="text-xs text-muted-foreground">
                          {usage.canvasDisplayName} ({usage.edges.length} edge{usage.edges.length !== 1 ? 's' : ''})
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {usages.length === 0 && (
                  <p className="text-xs text-muted-foreground italic">Not referenced on any edges</p>
                )}
              </>
            )}
          </div>
        </motion.div>
      )}
    </div>
  );
}

export function EntityPanel() {
  const session = useSession();
  const [filter, setFilter] = useState('');
  const [expandedEntity, setExpandedEntity] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const project = useFileStore((s) => s.project);
  const currentCanvasId = useNavigationStore((s) => s.currentCanvasId);

  const combined = useCombined(currentCanvasId);
  const entities = useMemo(() => {
    if (combined) return (combined.canvas.entities ?? []) as Entity[];
    if (!project) return [];
    return getEntitiesForCanvas(project, currentCanvasId);
  }, [project, currentCanvasId, combined]);

  const filtered = useMemo(() => {
    if (!filter) return entities;
    const q = filter.toLowerCase();
    return entities.filter((e) => e.name.toLowerCase().includes(q));
  }, [entities, filter]);

  const prefersReduced = useReducedMotion();
  const writable = useProjectWritable();

  if (!project) {
    return <div className="p-4 text-sm text-muted-foreground">No project loaded</div>;
  }

  return (
    <div className="flex flex-col h-full">
      <div className="p-3 border-b border-border">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-semibold">Entities</h3>
          {writable && (
            <button
              onClick={() => setShowCreateForm(true)}
              className="text-xs text-primary hover:underline"
            >
              + New Entity
            </button>
          )}
        </div>
        <input
          type="text"
          data-role="entity-filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter entities..."
          className="w-full px-2 py-1 text-sm border border-input rounded bg-background"
        />
      </div>
      {writable && showCreateForm && (
        <CreateEntityForm
          canvasId={currentCanvasId}
          onClose={() => setShowCreateForm(false)}
        />
      )}
      <div className="flex-1 overflow-auto">
        {filtered.length === 0 ? (
          <motion.div
            className="p-4 text-sm text-muted-foreground"
            {...withReducedMotion(prefersReduced, entrance.fadeUp)}
          >
            No entities in this scope
          </motion.div>
        ) : (
          filtered.map((entity) => (
            <EntityRow
              // A row remounts when the view switches between the combined canvas and this project's own file.
              key={`${combined ? 'c' : 'o'}:${entity.name}`}
              entity={entity}
              project={project}
              canvasId={currentCanvasId}
              origin={combined ? entityOrigin(combined, entity.name) : undefined}
              expanded={expandedEntity === entity.name}
              onToggle={() => {
                const expanding = expandedEntity !== entity.name;
                setExpandedEntity(expanding ? entity.name : null);
                if (expanding) {
                  // Highlight edges referencing this entity in the current canvas
                  const edgeIds = ((combined?.canvas ?? project?.canvases.get(currentCanvasId)?.data)?.edges ?? [])
                    .filter((e) => listEntries(e.entities).includes(entity.name))
                    .map((e) => edgeRefKey(e));
                  session.canvas.getState().highlightEdges(edgeIds);
                } else {
                  session.canvas.getState().clearHighlight();
                }
              }}
            />
          ))
        )}
      </div>
    </div>
  );
}
