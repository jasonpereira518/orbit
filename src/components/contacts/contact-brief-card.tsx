"use client";

import { format } from "date-fns";
import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "@/lib/toast";
import { regenerateContactSummary } from "@/actions/contacts";
import { Button } from "@/components/ui/button";
import { ContinueInAssistant } from "@/components/assistant/continue-in-assistant";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ContactNextSteps, type OpenActionItem } from "@/components/contacts/contact-next-steps";
import { flashSection } from "@/components/layout/section-flash";
import { requestInteractionReveal } from "@/components/contacts/reveal-interaction";
import type { RecentDiscussion } from "@/lib/contact-brief";
import { friendlyError } from "@/lib/errors";

/**
 * Scrolls the timeline to the interaction a "recent discussion" line came from and glows it.
 *
 * This used to be a bare `#interaction-<id>` anchor, which did nothing useful: the row lives
 * inside the timeline's own scroll container, and a same-page fragment click changes neither
 * the pathname nor fires `hashchange` under Next's router, so the global flash never armed.
 *
 * The reveal request goes first, because the timeline can now hide the target behind a family
 * filter or outside its "show older" window — it clears both and scrolls once the row exists.
 * The direct scroll stays as the cheap path for the common case where the row is already there.
 */
function revealInteraction(interactionId: string) {
  requestInteractionReveal(interactionId);
  const el = document.getElementById(`interaction-${interactionId}`);
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
  flashSection(`interaction-${interactionId}`);
}

export function ContactBriefCard({ contactId, standing, nextStep, recentDiscussions, nextSteps, stale }: {
  contactId: string; standing: string | null; nextStep: string | null; recentDiscussions: RecentDiscussion[]; nextSteps: OpenActionItem[]; stale: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="border-b border-border/50">
        <CardTitle as="h2">Where things stand</CardTitle>
        <CardAction className="flex items-center gap-1">
          <ContinueInAssistant
            size="xs"
            variant="ghost"
            compact
            className="text-muted-foreground"
            input={{ kind: "contact", contactId, intent: "brief" }}
          />
          <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 text-xs text-muted-foreground" disabled={pending}
            onClick={() => start(async () => {
              try {
                const res = await regenerateContactSummary(contactId);
                if (res.aiError) toast.error(res.aiError);
                router.refresh();
              }
              catch (err) { toast.error(friendlyError(err, "Couldn’t refresh that — try again?")); }
            })}>
            <RefreshCw className="size-3.5" /> {stale ? "Updating…" : "Refresh"}
          </Button>
        </CardAction>
      </CardHeader>
      {/* `minmax(0, …)` tracks, `min-w-0` columns and `wrap-anywhere`: the brief quotes names,
          companies and pasted URLs verbatim, and one long unbroken word otherwise sets the
          column's minimum width and pushes the card past a phone's edge. */}
      <CardContent className="grid grid-cols-1 gap-5 pt-4 wrap-anywhere lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <p className="text-sm leading-relaxed text-ink">
            {standing ?? "Log an interaction below and the brief will write itself from your notes."}
          </p>
          {/* The one thing to do next, written with this contact's open commitments and
              opportunities in front of the model. Null when nothing is open — which is a real
              answer, and better than a generic nudge. */}
          {nextStep && (
            <p className="rounded-xl border border-primary/25 bg-primary/5 px-3 py-2 text-sm font-medium text-ink">
              <span className="mr-1.5 text-xs font-semibold uppercase tracking-wide text-primary">
                Next
              </span>
              {nextStep}
            </p>
          )}
          {recentDiscussions.length > 0 && (
            <div>
              <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">Recent discussions</p>
              <ul className="space-y-1 text-sm">
                {recentDiscussions.map((d) => (
                  <li key={d.interactionId} className="flex gap-2">
                    <button
                      type="button"
                      className="shrink-0 cursor-pointer tabular-nums text-muted-foreground hover:text-primary"
                      onClick={() => revealInteraction(d.interactionId)}
                    >
                      {/* local noon: a date-time string without a zone parses as local time */}
                      {format(new Date(`${d.dateIso}T12:00:00`), "MMM d")}
                    </button>
                    <span className="min-w-0 text-ink">{d.line}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div className="min-w-0">
          <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">Open next steps</p>
          <ContactNextSteps items={nextSteps} />
        </div>
      </CardContent>
    </Card>
  );
}
