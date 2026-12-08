"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  FollowUpDraftSheetLazy,
  preloadFollowUpDraftSheet,
} from "@/components/follow-up/follow-up-draft-sheet-lazy";

/** The Today list's "Draft": the same follow-up draft sheet the contact page opens. */
export function TodayDraftButton({ contactId, contactName }: { contactId: string; contactName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="shrink-0"
        onPointerEnter={preloadFollowUpDraftSheet}
        onFocus={preloadFollowUpDraftSheet}
        onClick={() => setOpen(true)}
      >
        Draft
      </Button>
      <FollowUpDraftSheetLazy open={open} onOpenChange={setOpen} contactId={contactId} contactName={contactName} />
    </>
  );
}
