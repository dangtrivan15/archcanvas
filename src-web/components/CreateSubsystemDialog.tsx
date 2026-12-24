import { useState, useCallback, useMemo } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as VisuallyHidden from '@radix-ui/react-visually-hidden';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { deriveId } from '@/lib/deriveId';
import { duration, ease, modalMotion } from '@/lib/motion';
import { isFlatYamlName } from '@/core/refName';
import { useSession } from '@/session';
import { useGuest } from '@/guest';
import { BoxModalHold } from '@/guest/BoxModalHold';
import { projectPath } from '@/core/projectFolder';

interface CreateSubsystemDialogProps {
  open: boolean;
  type: string;
  onClose: () => void;
}

export function CreateSubsystemDialog({ open, type, onClose }: CreateSubsystemDialogProps) {
  const session = useSession();
  const { popupContainer, modal } = useGuest();
  const [name, setName] = useState('');
  const [idValue, setIdValue] = useState('');
  const [fileName, setFileName] = useState('');
  const [idOverride, setIdOverride] = useState(false);
  const [fileOverride, setFileOverride] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const prefersReduced = useReducedMotion();
  const m = modalMotion(prefersReduced);

  // Auto-derive ID and filename from name (unless user has overridden)
  const derivedId = useMemo(() => deriveId(name), [name]);
  const effectiveId = idOverride ? idValue : derivedId;
  const effectiveFile = fileOverride ? fileName : `${effectiveId}.yaml`;

  const handleNameChange = useCallback((value: string) => {
    setName(value);
    setError(null);
  }, []);

  const handleIdChange = useCallback((value: string) => {
    setIdValue(value);
    setIdOverride(true);
    setError(null);
  }, []);

  const handleFileChange = useCallback((value: string) => {
    setFileName(value);
    setFileOverride(true);
    setError(null);
  }, []);

  const validate = useCallback((): string | null => {
    if (!name.trim()) return 'Subsystem name is required.';
    if (!effectiveId) return 'ID cannot be empty.';
    if (!effectiveFile) return 'File name cannot be empty.';
    if (!isFlatYamlName(effectiveFile)) return "File name must end in .yaml and can't contain folders.";

    const project = session.file.getState().project;
    if (!project) return 'No project loaded.';

    // ID collision check
    const canvasId = session.navigation.getState().currentCanvasId;
    const parentCanvas = session.file.getState().getCanvas(canvasId);
    if (parentCanvas) {
      const nodes = parentCanvas.data.nodes ?? [];
      if (nodes.some((n) => n.id === effectiveId)) {
        return `ID "${effectiveId}" already exists in this canvas. Choose a different ID.`;
      }
    }

    // Filename collision check
    const filePath = projectPath(effectiveFile);
    for (const canvas of project.canvases.values()) {
      if (canvas.filePath === filePath) {
        return `File "${effectiveFile}" already exists. Choose a different file name.`;
      }
    }

    return null;
  }, [session, name, effectiveId, effectiveFile]);

  const handleSubmit = useCallback(() => {
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }

    const canvasId = session.navigation.getState().currentCanvasId;
    const result = session.graph.getState().createSubsystem(canvasId, {
      id: effectiveId,
      type,
      displayName: name.trim(),
      fileName: effectiveFile,
    });

    if (!result.ok) {
      setError(
        result.error.code === 'FILE_NAME_TAKEN'
          ? `File "${effectiveFile}" already exists. Choose a different file name.`
          : `Failed: ${result.error.code}`,
      );
      return;
    }

    // Reset and close
    setName('');
    setIdValue('');
    setFileName('');
    setIdOverride(false);
    setFileOverride(false);
    setError(null);
    onClose();
  }, [session, validate, effectiveId, effectiveFile, type, name, onClose]);

  const handleOpenChange = useCallback((isOpen: boolean) => {
    if (!isOpen) {
      setName('');
      setIdValue('');
      setFileName('');
      setIdOverride(false);
      setFileOverride(false);
      setError(null);
      onClose();
    }
  }, [onClose]);

  const dim = (
    <motion.div
      className="fixed inset-0 z-50 bg-black/40"
      {...m.overlay}
    />
  );

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange} modal={modal === 'page'}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount container={popupContainer}>
            {/* A non-modal Radix Dialog draws no Overlay, so the box draws its dim itself. */}
            {modal === 'page' ? (
              <Dialog.Overlay forceMount asChild>
                {dim}
              </Dialog.Overlay>
            ) : (
              dim
            )}
            <Dialog.Content
              forceMount
              asChild
              data-testid="create-subsystem-dialog"
            >
              <motion.div
                className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-popover p-6 shadow-2xl"
                {...m.content}
              >
                <Dialog.Title className="text-lg font-semibold text-popover-foreground">
                  Create Subsystem
                </Dialog.Title>
                <VisuallyHidden.Root asChild>
                  <Dialog.Description>Create a new subsystem canvas</Dialog.Description>
                </VisuallyHidden.Root>

                <div className="mt-4 space-y-3">
                  <div>
                    <label className="block text-sm font-medium text-popover-foreground mb-1">
                      Subsystem name
                    </label>
                    <input
                      data-testid="subsystem-name-input"
                      type="text"
                      value={name}
                      onChange={(e) => handleNameChange(e.target.value)}
                      placeholder="e.g., Order Service"
                      className="w-full rounded border border-input bg-background px-3 py-2 text-sm text-foreground"
                      autoFocus
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-popover-foreground mb-1">
                      ID
                    </label>
                    <input
                      data-testid="subsystem-id-input"
                      type="text"
                      value={effectiveId}
                      onChange={(e) => handleIdChange(e.target.value)}
                      placeholder="auto-derived from name"
                      className="w-full rounded border border-input bg-background px-3 py-2 text-sm text-muted-foreground"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-popover-foreground mb-1">
                      File name
                    </label>
                    <input
                      data-testid="subsystem-filename-input"
                      type="text"
                      value={effectiveFile}
                      onChange={(e) => handleFileChange(e.target.value)}
                      placeholder="auto-derived from name"
                      className="w-full rounded border border-input bg-background px-3 py-2 text-sm text-muted-foreground"
                    />
                  </div>

                  <AnimatePresence>
                    {error && (
                      <motion.p
                        key="error"
                        data-testid="subsystem-error"
                        className="text-sm text-destructive-foreground"
                        initial={prefersReduced ? false : { opacity: 0, y: -8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={prefersReduced ? undefined : { opacity: 0, y: -8 }}
                        transition={{ duration: duration.normal, ease: ease.out }}
                      >
                        {error}
                      </motion.p>
                    )}
                  </AnimatePresence>
                </div>

                <div className="mt-6 flex justify-end gap-2">
                  <button
                    className="pressable rounded px-4 py-2 text-sm text-muted-foreground hover:bg-accent"
                    onClick={() => handleOpenChange(false)}
                  >
                    Cancel
                  </button>
                  <button
                    data-testid="subsystem-create-btn"
                    className="pressable rounded bg-primary px-4 py-2 text-sm text-primary-foreground hover:bg-primary-hover"
                    onClick={handleSubmit}
                  >
                    Create
                  </button>
                </div>
                <BoxModalHold />
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
