"use client";

import { Mail } from "lucide-react";
import { preloadComposer } from "@/components/email/compose-host";
import { useHiddenSurfaces } from "@/components/layout/hidden-surfaces";
import { Button } from "@/components/ui/button";
import { openCompose } from "@/lib/compose-events";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { COMPOSE_SURFACE_KEY } from "@/lib/surfaces";

/** "Message" on a contact's page. Renders nothing while Compose is hidden or unreleased. */
export function ComposeButton({ contactId }: { contactId: string }) {
  const hidden = useHiddenSurfaces();
  if (hidden.has(COMPOSE_SURFACE_KEY)) return null;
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
