"use client";

import { useState } from "react";
import { Mail } from "lucide-react";
import {
  FollowUpDraftSheetLazy,
  preloadFollowUpDraftSheet,
} from "@/components/follow-up/follow-up-draft-sheet-lazy";
import { useHiddenSurfaces } from "@/components/layout/hidden-surfaces";
import { Button } from "@/components/ui/button";
import { openCompose } from "@/lib/compose-events";
import { firstNameOf } from "@/lib/names/parse";
import { COMPOSE_SURFACE_KEY } from "@/lib/surfaces";
import { tourAnchor } from "@/lib/tour/tour-anchors";

/**
 * "Write to Sarah" on her page. Opens the email composer, or while Compose is hidden or
 * unreleased, the draft sheet, which writes for whichever way she can be reached.
 */
export function ComposeButton({
  contactId,
  name,
  className,
}: {
  contactId: string;
  name: string;
  className?: string;
}) {
  const hidden = useHiddenSurfaces();
  const [drafting, setDrafting] = useState<boolean | null>(null);
  const label = (
    <>
      <Mail aria-hidden /> <span className="truncate">Write to {firstNameOf(name)}</span>
    </>
  );
  if (!hidden.has(COMPOSE_SURFACE_KEY)) {
    return (
      <Button {...tourAnchor("compose.email")} type="button" className={className} onClick={() => openCompose({ contactId })}>
        {label}
      </Button>
    );
  }
  return (
    <>
      <Button
        type="button"
        className={className}
        onPointerEnter={preloadFollowUpDraftSheet}
        onFocus={preloadFollowUpDraftSheet}
        onClick={() => setDrafting(true)}
      >
        {label}
      </Button>
      {drafting !== null && (
        <FollowUpDraftSheetLazy
          open={drafting}
          onOpenChange={setDrafting}
          contactId={contactId}
          contactName={name}
          title={`Write to ${firstNameOf(name)}`}
          description="Draft a message from your history, then send it or mark it sent."
        />
      )}
    </>
  );
}
