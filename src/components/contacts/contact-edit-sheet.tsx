"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useDiscardGuard } from "@/components/ui/confirm-dialog";
import { ContactForm } from "@/components/contacts/contact-form";
import { DeleteContactButton } from "@/components/contacts/delete-contact-button";
import { MergeContactButton } from "@/components/contacts/merge-contact-button";
import type { ContactInput } from "@/actions/contacts";

export function ContactEditSheet({
  contactId,
  name,
  initial,
  className,
}: {
  contactId: string;
  name: string;
  initial: Partial<ContactInput> & { tags?: string[]; tagNames?: string[] };
  /** The pencil that opens it. */
  className?: string;
}) {
  const [open, setOpenState] = useState(false);
  const [dirty, setDirty] = useState(false);
  const { guard, discardDialog } = useDiscardGuard(dirty);
  // The form is rebuilt from the saved contact each time the sheet opens, so it starts clean.
  const setOpen = (next: boolean) => {
    setOpenState(next);
    setDirty(false);
  };
  const markDirty = () => setDirty(true);

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-lg"
        className={className}
        aria-label={`Edit ${name}`}
        title="Edit"
        {...tourAnchor("contact.edit")}
        onClick={() => setOpen(true)}
      >
        <Pencil aria-hidden />
      </Button>
      <Sheet open={open} onOpenChange={guard(setOpen)}>
        <SheetContent
          side="right"
          className="w-full overflow-y-auto sm:max-w-lg"
        >
          <SheetHeader>
            <SheetTitle>Edit {name}</SheetTitle>
            <SheetDescription>
              Update profile details, strength, tags, and notes.
            </SheetDescription>
          </SheetHeader>
          <div className="flex flex-col gap-6 px-4 pb-6">
            {/* Every typed character and native select reaches this wrapper as a change. A
                Location or School suggestion picked with a click or Enter sets the field
                without one, so those count as edits too. These must be the bubbling handlers:
                see useDiscardGuard. */}
            <div
              onChange={markDirty}
              onClick={(e) => {
                if ((e.target as Element).closest('[role="option"]')) markDirty();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.target as Element).getAttribute("aria-expanded") === "true") {
                  markDirty();
                }
              }}
            >
              <ContactForm
                contactId={contactId}
                initial={initial}
                className="rounded-none border-0 bg-transparent p-0 shadow-none"
                // Saved, so close without asking.
                onSuccess={() => setOpen(false)}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
              <MergeContactButton id={contactId} name={name} />
              <DeleteContactButton id={contactId} name={name} />
            </div>
          </div>
          {discardDialog}
        </SheetContent>
      </Sheet>
    </>
  );
}
