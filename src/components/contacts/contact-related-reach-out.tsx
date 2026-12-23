"use client";

import { useState } from "react";
import { Mail } from "lucide-react";
import { ContactFollowUpSection } from "@/components/contacts/contact-follow-up-section";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { ContactFollowUpSendOptions } from "@/actions/contacts";

export function ContactRelatedReachOut({
  contactId,
  contactName,
  subjectName,
  email,
  linkedinUrl,
  phone,
}: {
  contactId: string;
  contactName: string;
  subjectName: string;
  email?: string | null;
  linkedinUrl?: string | null;
  phone?: string | null;
}) {
  const [open, setOpen] = useState(false);

  const sendOptions: ContactFollowUpSendOptions = {
    hasEmail: Boolean(email?.trim()),
    hasLinkedIn: Boolean(linkedinUrl?.trim()),
    email: email?.trim() || null,
    linkedinUrl: linkedinUrl?.trim() || null,
    canSendEmail: false,
    sendBlock: null,
    sendBlockProvider: null,
    outlookAvailable: false,
  };

  return (
    <>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        // Quiet until its row is pointed at or tabbed to. Always there on a touch screen.
        className="text-muted-foreground opacity-0 group-focus-within/person:opacity-100 group-hover/person:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        aria-label={`Reach out to ${contactName}`}
        title="Reach out"
        onClick={() => setOpen(true)}
      >
        <Mail aria-hidden />
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          className="overflow-y-auto sm:max-w-lg"
        >
          <SheetHeader>
            <SheetTitle>Reach out to {contactName}</SheetTitle>
            <SheetDescription>
              Schedule a reminder, or pick a channel to draft a message from
              your history.
            </SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6">
            <ContactFollowUpSection
              contactId={contactId}
              contactName={contactName}
              sendOptions={sendOptions}
              phone={phone}
              initialIntent={`Ask ${contactName} for an intro or insight related to ${subjectName}`}
              bare
            />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
