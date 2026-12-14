"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * One question, two buttons. Pressing confirm closes the dialog and then calls `onConfirm`;
 * Esc, the backdrop and the cancel button only close it. `destructive` gives the confirm
 * button the red, pulsing treatment every delete confirmation uses.
 *
 * To confirm from inside another sheet or dialog, render this inside that one's content, so
 * the two nest: the inner one then takes Esc and outside clicks, and the outer one stays put.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  destructive = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: ReactNode;
  cancelLabel?: ReactNode;
  destructive?: boolean;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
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
      </DialogContent>
    </Dialog>
  );
}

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
