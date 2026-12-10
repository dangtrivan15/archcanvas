import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { isAppend, listEntries, withEntries, type Appendable, type EdgeEndpoint, type Note } from '@/types';
import { useGraphStore } from '@/store/graphStore';
import { duration, ease, entrance, withReducedMotion } from '@/lib/motion';
import { AppendCaption } from './AppendCaption';

/** `notes` is the field as the file holds it; in a patch file it may be `{ append: [...] }`. */
interface NodeNotesTabProps {
  notes: Appendable<Note> | null | undefined;
  canvasId: string;
  nodeId: string;
}

interface EdgeNotesTabProps {
  notes: Appendable<Note> | null | undefined;
  canvasId: string;
  from: EdgeEndpoint;
  to: EdgeEndpoint;
}

type Props = NodeNotesTabProps | EdgeNotesTabProps;

function isNodeProps(p: Props): p is NodeNotesTabProps {
  return 'nodeId' in p;
}

function saveNotes(props: Props, updatedNotes: Note[]) {
  const notes = withEntries(props.notes, updatedNotes);
  if (isNodeProps(props)) {
    useGraphStore.getState().updateNode(props.canvasId, props.nodeId, { notes });
  } else {
    useGraphStore.getState().updateEdge(props.canvasId, { from: props.from, to: props.to }, { notes });
  }
}

const emptyForm = { author: '', content: '', tags: '' };

/** What a save of the form would write, so an untouched form writes nothing. */
const formKey = (f: typeof emptyForm) =>
  JSON.stringify([f.author.trim() || 'anonymous', f.content.trim(), f.tags.split(',').map((t) => t.trim()).filter(Boolean)]);

export function NotesTab(props: Props) {
  const prefersReduced = useReducedMotion();
  const notes = listEntries(props.notes);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editIndex, setEditIndex] = useState<number | null>(null);
  /** The note being edited, as the form was loaded from it. */
  const [editing, setEditing] = useState<{ id?: string; form: typeof emptyForm } | null>(null);

  const commitAdd = () => {
    if (!form.content.trim()) return;
    const newNote: Note = {
      id: crypto.randomUUID(),
      author: form.author.trim() || 'anonymous',
      content: form.content.trim(),
      tags: form.tags.trim() ? form.tags.split(',').map((t) => t.trim()).filter(Boolean) : undefined,
      createdAt: new Date().toISOString(),
    };
    saveNotes(props, [...notes, newNote]);
    setForm(emptyForm);
    setShowForm(false);
  };

  // The list can change under an open form (the base reloads): the note is found again by its id.
  const editAt = editing?.id !== undefined ? notes.findIndex((n) => n.id === editing.id) : editIndex;
  const isEditing = editAt !== null && editAt !== -1;

  const commitEdit = () => {
    if (!form.content.trim()) return;
    const unchanged = editing !== null && formKey(form) === formKey(editing.form);
    if (!isEditing || unchanged) {
      cancelForm();
      return;
    }
    const updated = notes.map((n, i) => {
      if (i !== editAt) return n;
      return {
        ...n, // preserves id, createdAt, and any other existing fields
        author: form.author.trim() || 'anonymous',
        content: form.content.trim(),
        tags: form.tags.trim() ? form.tags.split(',').map((t) => t.trim()).filter(Boolean) : undefined,
      };
    });
    saveNotes(props, updated);
    cancelForm();
  };

  const startEdit = (index: number) => {
    const n = notes[index];
    const loaded = { author: n.author, content: n.content, tags: (n.tags ?? []).join(', ') };
    setForm(loaded);
    setEditing({ id: n.id, form: loaded });
    setEditIndex(index);
    setShowForm(false);
  };

  const deleteNote = (index: number) => {
    saveNotes(props, notes.filter((_, i) => i !== index));
  };

  const cancelForm = () => {
    setShowForm(false);
    setEditIndex(null);
    setEditing(null);
    setForm(emptyForm);
  };

  return (
    <div className="space-y-2">
      {isAppend(props.notes) && <AppendCaption />}
      {notes.length === 0 && !showForm && !isEditing && (
        <motion.p
          className="text-xs text-gray-400"
          {...withReducedMotion(prefersReduced, entrance.fadeUp)}
        >
          No notes yet.
        </motion.p>
      )}

      <AnimatePresence>
        {notes.map((note, i) => (
          <motion.div
            key={note.id ?? `legacy-${i}`}
            layout={!prefersReduced}
            initial={prefersReduced ? false : { opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReduced ? undefined : { opacity: 0, x: -20 }}
            transition={{ duration: duration.normal, ease: ease.out }}
            className="group rounded border p-2 text-xs space-y-1"
          >
            {editAt === i ? (
              <NoteForm
                form={form}
                onChange={setForm}
                onSave={commitEdit}
                onCancel={cancelForm}
              />
            ) : (
              <>
                <div className="flex items-center justify-between">
                  <span className="font-medium text-gray-700">{note.author}</span>
                  <span className="hidden group-hover:flex gap-1">
                    <button
                      onClick={() => startEdit(i)}
                      className="text-gray-400 hover:text-blue-600 px-1"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => deleteNote(i)}
                      className="text-gray-400 hover:text-red-600 px-1"
                    >
                      Delete
                    </button>
                  </span>
                </div>
                <p className="text-gray-700 whitespace-pre-wrap">{note.content}</p>
                {(note.tags ?? []).length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-1">
                    {(note.tags ?? []).map((tag) => (
                      <motion.span
                        key={tag}
                        initial={prefersReduced ? false : { scale: 0.8, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{ duration: duration.normal, ease: ease.out }}
                        className="bg-blue-50 text-blue-700 rounded px-1.5 py-0.5 text-[10px]"
                      >
                        {tag}
                      </motion.span>
                    ))}
                  </div>
                )}
              </>
            )}
          </motion.div>
        ))}
      </AnimatePresence>

      <AnimatePresence>
        {showForm && !isEditing && (
          <motion.div
            key="add-note-form"
            initial={prefersReduced ? false : { opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReduced ? undefined : { opacity: 0, y: -10 }}
            transition={{ duration: duration.normal, ease: ease.out }}
            className="rounded border p-2 text-xs"
          >
            <NoteForm
              form={form}
              onChange={setForm}
              onSave={commitAdd}
              onCancel={cancelForm}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {!showForm && !isEditing && (
        <button
          onClick={() => setShowForm(true)}
          className="text-xs text-blue-600 hover:underline mt-1"
        >
          + Add Note
        </button>
      )}
    </div>
  );
}

interface NoteFormProps {
  form: typeof emptyForm;
  onChange: (f: typeof emptyForm) => void;
  onSave: () => void;
  onCancel: () => void;
}

function NoteForm({ form, onChange, onSave, onCancel }: NoteFormProps) {
  const inputClass = 'w-full border rounded px-1 py-0.5 text-xs mt-0.5';
  return (
    <div className="space-y-1.5">
      <div>
        <label className="text-gray-500">Author</label>
        <input
          className={inputClass}
          placeholder="anonymous"
          value={form.author}
          onChange={(e) => onChange({ ...form, author: e.target.value })}
        />
      </div>
      <div>
        <label className="text-gray-500">Content</label>
        <textarea
          className={`${inputClass} resize-none h-16`}
          placeholder="Note content..."
          value={form.content}
          onChange={(e) => onChange({ ...form, content: e.target.value })}
        />
      </div>
      <div>
        <label className="text-gray-500">Tags (comma-separated)</label>
        <input
          className={inputClass}
          placeholder="e.g. todo, revisit"
          value={form.tags}
          onChange={(e) => onChange({ ...form, tags: e.target.value })}
        />
      </div>
      <div className="flex gap-2 pt-0.5">
        <button
          onClick={onSave}
          className="text-xs bg-blue-600 text-white rounded px-2 py-0.5 hover:bg-blue-700"
        >
          Save
        </button>
        <button
          onClick={onCancel}
          className="text-xs text-gray-500 hover:text-gray-700 px-2 py-0.5"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
