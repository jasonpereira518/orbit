"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";

type Outcome = { ok: boolean; error?: string; ref?: string | null };

/**
 * The rebuild in flight for each person, shared by every instance of this component, so a
 * person clicked twice in a row is one call.
 */
const inFlight = new Map<string, Promise<Outcome>>();

function rebuild(contactId: string): Promise<Outcome> {
  const existing = inFlight.get(contactId);
  if (existing) return existing;
  const request = fetch("/api/knowledge/refresh", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contactId, force: true }),
  })
    .then(async (res): Promise<Outcome> => {
      if (res.ok) return { ok: true };
      const detail = (await res.json().catch(() => null)) as { error?: string; ref?: string | null } | null;
      return { ok: false, error: detail?.error, ref: detail?.ref };
    })
    .catch((): Outcome => ({ ok: false }))
    .finally(() => inFlight.delete(contactId));
  inFlight.set(contactId, request);
  return request;
}

/**
 * The dossier's "Updated 2 days ago · Refresh" line, and the rebuild behind it.
 *
 * Opening a person never rebuilds their brief: reading is free, and a model call happens only
 * when Refresh is pressed (KNOW-1). An out-of-date brief says so in `updatedLabel`.
 *
 * The rebuild is a route handler, not a server action, so it neither queues other actions
 * in the tab nor snaps the router back if the person has already clicked someone else.
 * When it finishes it refreshes the page only if this person is still the one selected.
 */
export function DossierRefresh({
  contactId,
  updatedLabel,
}: {
  contactId: string;
  /** "Updated 2 days ago", or null when there is no brief yet. */
  updatedLabel: string | null;
}) {
  const router = useRouter();
  const [working, setWorking] = useState(false);
  // After a Refresh here, the new "Updated …" stamp fades in rather than swapping.
  const [refreshed, setRefreshed] = useState(false);

  async function refresh() {
    setWorking(true);
    const outcome = await rebuild(contactId);
    setWorking(false);
    if (!outcome.ok) {
      toast.failure({ error: outcome.error ?? "Couldn’t refresh that — try again?", ref: outcome.ref });
      return;
    }
    toast.success("Brief updated");
    setRefreshed(true);
    if (new URL(window.location.href).searchParams.get("p") === contactId) router.refresh();
  }

  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      {/* `data-refreshing` dims the brief beside it (`.fresh-scope`, motion/fresh-text.tsx). */}
      <span
        key={updatedLabel ?? ""}
        aria-live="polite"
        data-refreshing={working || undefined}
        className={refreshed && !working ? "action-done-in" : undefined}
      >
        {working ? "Updating…" : updatedLabel}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
        disabled={working}
        onClick={() => void refresh()}
      >
        <RefreshCw className={working ? "size-3.5 motion-safe:animate-spin" : "size-3.5"} aria-hidden />
        Refresh
      </Button>
    </div>
  );
}
