"use client";

import { memo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: ReactNode;
  cancelLabel?: ReactNode;
  destructive?: boolean;
  onConfirm: () => void;
};

/**
 * One question, two buttons: Cancel on the left, the answer on the right. Pressing confirm
 * closes the dialog and then calls `onConfirm`; Esc, the backdrop and the cancel button only
 * close it. `destructive` gives the confirm button the red, pulsing treatment.
 *
 * The delete rule (docs/brand.md): anything that cannot be brought back asks here first. A
 * single row that can be restored deletes at once and offers Undo in its toast
 * (`runToastAction`). Nothing does neither, and nothing asks any other way.
 *
 * To confirm from inside another sheet or dialog, render this inside that one's content, so
 * the two nest: the inner one then takes Esc and outside clicks, and the outer one stays put.
 */
export function ConfirmDialog(props: ConfirmDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={(next) => props.onOpenChange(next)}>
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <ConfirmBody {...props} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * Not re-rendered while closed. Callers word the question from state that is already null
 * by the time the dialog fades out ("Delete {contact?.name}?"), and without this the words
 * change under the reader during the exit.
 */
const ConfirmBody = memo(
  function ConfirmBody({
    onOpenChange,
    title,
    description,
    confirmLabel,
    cancelLabel = "Cancel",
    destructive = false,
    onConfirm,
  }: ConfirmDialogProps) {
    return (
      <>
        <DialogHeader>
          {/* Clamped: callers put a name straight into the title, and a 10,000-character
              one once pushed the buttons off screen, so the record could not be deleted. */}
          <DialogTitle className="line-clamp-2 break-words">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            className={destructive ? "delete-confirm-btn" : undefined}
            onClick={() => {
              onOpenChange(false);
              onConfirm();
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </>
    );
  },
  (_prev, next) => !next.open
);

/**
 * Stops a sheet or dialog from closing over unsaved edits. Closing while `dirty` asks
 * "Discard changes?" first; a clean form closes as before.
 *
 *   const [dirty, setDirty] = useState(false);
 *   const { guard, discardDialog } = useDiscardGuard(dirty);
 *   <Sheet open={open} onOpenChange={guard(setOpen)}>
 *     <SheetContent>
 *       <div onChange={() => setDirty(true)}>…the form…</div>
 *       {discardDialog}
 *     </SheetContent>
 *   </Sheet>
 *
 * Set `dirty` from a bubbling handler (`onChange`), never `onChangeCapture` or
 * `onInputCapture`: state set during capture re-renders a controlled input back to its old
 * value before the input's own `onChange` runs, and the keystroke is lost.
 *
 * `guard` only covers the closes the sheet itself reports (Close, Esc, backdrop). After a
 * save, call your own setter directly so nothing is asked, and clear `dirty` whenever the
 * sheet closes.
 */
export function useDiscardGuard(dirty: boolean) {
  // The close that is waiting on the answer, or null when nothing is being asked.
  const [pendingClose, setPendingClose] = useState<(() => void) | null>(null);

  const guard =
    (onOpenChange: (open: boolean) => void) => (open: boolean) => {
      if (!open && dirty) setPendingClose(() => () => onOpenChange(false));
      else onOpenChange(open);
    };

  const discardDialog = (
    <ConfirmDialog
      open={pendingClose !== null}
      onOpenChange={(next) => {
        if (!next) setPendingClose(null);
      }}
      title="Discard changes?"
      description="Your edits haven’t been saved. Closing now will lose them."
      confirmLabel="Discard"
      cancelLabel="Keep editing"
      destructive
      onConfirm={() => pendingClose?.()}
    />
  );

  return { guard, discardDialog };
}
