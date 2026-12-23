"use client";

import { Mail } from "lucide-react";
import { preloadComposer } from "@/components/email/compose-host";
import { useComposeLive } from "@/components/email/use-compose-live";
import { Button } from "@/components/ui/button";
import { openCompose } from "@/lib/compose-events";
import { tourAnchor } from "@/lib/tour/tour-anchors";

/** "Message" on a contact's page. Renders nothing while Compose is hidden or unreleased. */
export function ComposeButton({ contactId }: { contactId: string }) {
  if (!useComposeLive()) return null;
  return (
    <Button
      {...tourAnchor("compose.email")}
      type="button"
      variant="outline"
      size="sm"
      onPointerEnter={preloadComposer}
      onClick={() => openCompose({ contactId })}
    >
      <Mail className="size-3.5" /> Message
    </Button>
  );
}
