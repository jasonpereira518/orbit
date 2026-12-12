"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Check, Minus } from "lucide-react";
import { getGmailConnectionStatus } from "@/actions/gmail";
import { getOutlookConnectionStatus } from "@/actions/outlook";
import { getTourRecap } from "@/actions/tour";
import { SoonTag } from "@/components/onboarding/onboarding-ui";
import { Button } from "@/components/ui/button";
import { EXTENSION_PUBLISHED } from "@/lib/plan-copy";
import type { TourStopId } from "@/lib/tour/tour-stops";
import { cn } from "@/lib/utils";

export type TourFinishFacts = {
  /** AI can run (the gate's reason is null), on a key or on Orbit's credits. */
  hasApiKey: boolean;
  completed: ReadonlySet<TourStopId>;
};

/**
 * The last stop. What the stage set up, what the tour did, and one card for what is still
 * in dry dock. Finishing removes the example people: that is said plainly, along with the
 * fact that anything logged on them goes too.
 *
 * The ticks are this tab's stops OR the saved rows (`getTourRecap`): someone who logged on
 * Monday and finished on Tuesday did both. "What's ahead" names only pages the sidebar
 * itself tags Soon.
 */
export function TourFinishCard({
  facts,
  pending,
  onFinish,
}: {
  facts: TourFinishFacts;
  pending: boolean;
  onFinish: () => void;
}) {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [recap, setRecap] = useState<Awaited<ReturnType<typeof getTourRecap>> | null>(null);
  useEffect(() => {
    let cancelled = false;
    Promise.all([getGmailConnectionStatus(), getOutlookConnectionStatus()])
      .then(([g, o]) => {
        if (!cancelled) setConnected(g.connected || o.connected);
      })
      .catch(() => {
        if (!cancelled) setConnected(false);
      });
    // A failed read leaves the ticks this tab saw, which is what the card showed before.
    getTourRecap()
      .then((r) => {
        if (!cancelled) setRecap(r);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const rows: Array<{ label: string; done: boolean | null }> = [
    { label: "AI ready", done: facts.hasApiKey },
    { label: "Google or Microsoft connected", done: connected },
    { label: "Logged an interaction", done: facts.completed.has("contact.log") || Boolean(recap?.logged) },
    { label: "Cleared a reminder", done: facts.completed.has("reminders.done") || Boolean(recap?.cleared) },
    // Only a tour with a key has the ask stop; without one this row could never tick.
    ...(facts.hasApiKey
      ? [{ label: "Asked your network", done: facts.completed.has("chat.ask") || Boolean(recap?.asked) }]
      : []),
  ];
  const ahead = [...(recap?.ahead ?? []), ...(EXTENSION_PUBLISHED ? [] : ["a Chrome extension"])];

  return (
    <div className="flex flex-col gap-3">
      <h2 className="font-[family-name:var(--font-display)] text-xl leading-tight text-ink">
        You’re in orbit
      </h2>
      <p className="text-sm text-muted-foreground">
        That’s every page. The six example people go when you finish, along with anything you
        logged on them. Your own entries stay.
      </p>
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li key={r.label} className="flex items-center gap-2 text-sm">
            <span
              className={cn(
                "flex size-5 shrink-0 items-center justify-center rounded-full border",
                r.done
                  ? "border-tier-lifetime/50 bg-tier-lifetime/10 text-tier-lifetime"
                  : "border-border/80 text-muted-foreground",
              )}
              aria-hidden
            >
              {r.done ? <Check className="size-3" strokeWidth={3} /> : <Minus className="size-3" />}
            </span>
            <span className={r.done ? "text-foreground" : "text-muted-foreground"}>{r.label}</span>
            <span className="sr-only">{r.done ? "done" : "not yet"}</span>
          </li>
        ))}
      </ul>
      {/* Only what the sidebar also tags Soon; a page that is live is not "ahead". Waits for
          the recap so a live page never flashes in the list. */}
      {recap && ahead.length > 0 && (
        <div className="rounded-xl border border-border/70 bg-card/70 p-3 text-xs text-muted-foreground">
          <p className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
            What’s ahead <SoonTag />
          </p>
          <p className="mt-1">{listJoin(ahead)}.</p>
        </div>
      )}
      <Button type="button" disabled={pending} onClick={onFinish}>
        {pending ? "Finishing…" : "Go to your dashboard"}
        {!pending && <ArrowRight className="size-4" aria-hidden />}
      </Button>
      <p className="text-2xs text-muted-foreground">
        Anything you skipped waits on your dashboard under Finish setting up.
      </p>
    </div>
  );
}

/** "A", "A and B", "A, B and C". */
function listJoin(items: string[]): string {
  const text = items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
