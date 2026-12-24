/**
 * Alert Dialog with motion enter/exit animations.
 * Built on @radix-ui/react-alert-dialog, following the same pattern
 * as the existing dialog.tsx in this project. In an embed it is built on
 * Dialog's parts instead, since Radix's AlertDialog is always modal to the page.
 */

import * as React from 'react';
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

import { cn } from '@/lib/utils';
import { useGuest } from '@/guest';
import { BoxModalHold } from '@/guest/BoxModalHold';
import { modalMotion } from '@/lib/motion';

const AlertDialogContext = React.createContext({ open: false });
/** In an embed, the Cancel button that takes focus when the dialog opens, as it does in Radix's AlertDialog. */
const CancelContext = React.createContext<React.RefObject<HTMLButtonElement | null> | null>(null);

function AlertDialog({
  open: controlledOpen,
  defaultOpen,
  onOpenChange,
  ...props
}: AlertDialogPrimitive.AlertDialogProps) {
  const { modal } = useGuest();
  const [internalOpen, setInternalOpen] = React.useState(defaultOpen ?? false);
  const open = controlledOpen ?? internalOpen;
  const handleOpenChange = (value: boolean) => {
    setInternalOpen(value);
    onOpenChange?.(value);
  };

  return (
    <AlertDialogContext.Provider value={{ open }}>
      {modal === 'page' ? (
        <AlertDialogPrimitive.Root open={open} onOpenChange={handleOpenChange} {...props} />
      ) : (
        <DialogPrimitive.Root open={open} onOpenChange={handleOpenChange} {...props} modal={false} />
      )}
    </AlertDialogContext.Provider>
  );
}

function AlertDialogContent({
  className,
  children,
  ...props
}: AlertDialogPrimitive.AlertDialogContentProps) {
  const { open } = React.useContext(AlertDialogContext);
  const { popupContainer, modal } = useGuest();
  const cancelRef = React.useRef<HTMLButtonElement>(null);
  const prefersReduced = useReducedMotion();
  const m = modalMotion(prefersReduced);
  const contentClassName = cn(
    'fixed top-1/2 left-1/2 z-50 grid w-full max-w-md -translate-x-1/2 -translate-y-1/2 gap-4 rounded-lg border border-border bg-background p-6 shadow-lg',
    className,
  );

  if (modal === 'page') {
    return (
      <AnimatePresence>
        {open && (
          <AlertDialogPrimitive.Portal forceMount container={popupContainer}>
            <AlertDialogPrimitive.Overlay forceMount asChild>
              <motion.div
                {...m.overlay}
                className="fixed inset-0 z-50 bg-black/50"
              />
            </AlertDialogPrimitive.Overlay>
            <AlertDialogPrimitive.Content forceMount asChild {...props}>
              <motion.div {...m.content} className={contentClassName}>
                {children}
              </motion.div>
            </AlertDialogPrimitive.Content>
          </AlertDialogPrimitive.Portal>
        )}
      </AnimatePresence>
    );
  }

  // What Radix's AlertDialogContent adds to a Dialog's content, on a non-modal Dialog with the box's own dim.
  return (
    <DialogPrimitive.WarningProvider contentName="AlertDialogContent" titleName="AlertDialogTitle" docsSlug="alert-dialog">
      <AnimatePresence>
        {open && (
          <DialogPrimitive.Portal forceMount container={popupContainer}>
            <motion.div {...m.overlay} className="fixed inset-0 z-50 bg-black/50" />
            <DialogPrimitive.Content
              forceMount
              asChild
              role="alertdialog"
              {...props}
              onOpenAutoFocus={(event) => {
                props.onOpenAutoFocus?.(event);
                if (event.defaultPrevented) return;
                event.preventDefault();
                cancelRef.current?.focus({ preventScroll: true });
              }}
              onPointerDownOutside={(event) => event.preventDefault()}
              onInteractOutside={(event) => event.preventDefault()}
            >
              <motion.div {...m.content} className={contentClassName}>
                <CancelContext.Provider value={cancelRef}>{children}</CancelContext.Provider>
                <BoxModalHold />
              </motion.div>
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        )}
      </AnimatePresence>
    </DialogPrimitive.WarningProvider>
  );
}

function AlertDialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-2 text-center sm:text-left', className)} {...props} />;
}

function AlertDialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)} {...props} />;
}

function AlertDialogTitle({ className, ...props }: AlertDialogPrimitive.AlertDialogTitleProps) {
  const Title = useGuest().modal === 'page' ? AlertDialogPrimitive.Title : DialogPrimitive.Title;
  return <Title className={cn('text-sm font-semibold text-card-foreground', className)} {...props} />;
}

function AlertDialogDescription({ className, ...props }: AlertDialogPrimitive.AlertDialogDescriptionProps) {
  const Description = useGuest().modal === 'page' ? AlertDialogPrimitive.Description : DialogPrimitive.Description;
  return <Description className={cn('text-sm text-muted-foreground', className)} {...props} />;
}

function AlertDialogAction({ className, ...props }: AlertDialogPrimitive.AlertDialogActionProps) {
  const Action = useGuest().modal === 'page' ? AlertDialogPrimitive.Action : DialogPrimitive.Close;
  return (
    <Action
      className={cn(
        'inline-flex items-center justify-center rounded-md bg-destructive px-4 py-2 text-sm font-medium text-destructive-foreground pressable hover:bg-destructive/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogCancel({ className, ...props }: AlertDialogPrimitive.AlertDialogCancelProps) {
  const { modal } = useGuest();
  const cancelRef = React.useContext(CancelContext);
  const cancelClassName = cn(
    'inline-flex items-center justify-center rounded-md border border-border bg-background px-4 py-2 text-sm font-medium text-foreground pressable hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    className,
  );
  return modal === 'page' ? (
    <AlertDialogPrimitive.Cancel className={cancelClassName} {...props} />
  ) : (
    <DialogPrimitive.Close ref={cancelRef} className={cancelClassName} {...props} />
  );
}

export {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
};
