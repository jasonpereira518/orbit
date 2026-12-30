"use client";

import { useState } from "react";
import { ContactFollowUpSection } from "@/components/contacts/contact-follow-up-section";
import { useComposeLive } from "@/components/email/use-compose-live";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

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
  const composeLive = useComposeLive();

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-8 shrink-0"
        onClick={() => setOpen(true)}
      >
        Reach out
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          className="overflow-y-auto sm:max-w-lg"
        >
          <SheetHeader>
            <SheetTitle>Reach out to {contactName}</SheetTitle>
            <SheetDescription>
              {composeLive
                ? "Schedule a reminder, or pick a channel to draft a message from your history."
                : "Schedule a reminder."}
            </SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6">
            <ContactFollowUpSection
              contactId={contactId}
              details={{
                email: Boolean(email?.trim()),
                linkedin: Boolean(linkedinUrl?.trim()),
                sms: Boolean(phone?.trim()),
              }}
              onOpenComposer={() => setOpen(false)}
              initialIntent={`Ask ${contactName} for an intro or insight related to ${subjectName}`}
              bare
            />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
