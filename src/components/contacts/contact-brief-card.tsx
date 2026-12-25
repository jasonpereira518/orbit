"use client";

import { useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { regenerateContactSummary } from "@/actions/contacts";
import { ProfileSection } from "@/components/contacts/profile-section";
import { revealInteraction } from "@/components/contacts/reveal-interaction";
import { FreshText } from "@/components/motion/fresh-text";
import { Button } from "@/components/ui/button";
import type { RecentDiscussion } from "@/lib/contact-brief";
import { formatDay } from "@/lib/dates";
import { friendlyError } from "@/lib/errors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/**
 * Rewrites what Orbit has written about someone. One request writes both the summary at the
 * top of their page and the paragraph about them, so either one's button brings both up to date.
 */
export function RefreshBrief({ contactId, label, done, failed }: { contactId: string; label: string; done: string; failed: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="-mr-1.5 text-muted-foreground"
      disabled={pending}
      aria-label={pending ? "Updating…" : label}
      title={label}
      data-refreshing={pending || undefined}
      onClick={() =>
        start(async () => {
          try {
            // Revalidates this page, so its own response already carries the new text.
            const { aiError } = await regenerateContactSummary(contactId);
            if (aiError) toast.error(aiError);
            else toast.success(done);
          } catch (err) {
            toast.error(friendlyError(err, failed));
          }
        })
      }
    >
      <RefreshCw aria-hidden className={cn("size-4.5", pending && "motion-safe:animate-spin")} />
    </Button>
  );
}

/** Where things stand with someone: one sentence, set large, as the first thing on their page. */
export function ContactBriefCard({ contactId, standing, nextStep, recentDiscussions, stale }: {
  contactId: string; standing: string | null; nextStep: string | null; recentDiscussions: RecentDiscussion[]; stale: boolean;
}) {
  return (
    <ProfileSection
      title={<span className="block font-sans text-[0.9375rem]/5 font-semibold text-foreground">Where things stand</span>}
      action={
        <RefreshBrief contactId={contactId} label="Refresh where things stand" done="Brief updated" failed="Couldn’t refresh that — try again?" />
      }
      className="fresh-scope"
    >
      {standing ? (
        <FreshText
          text={standing}
          className={cn(
            "font-heading text-[1.375rem]/[1.8125rem] text-ink",
            // The drawn size is for the sentence or two it nearly always is.
            standing.length <= 220 && "sm:text-[1.75rem]/9 sm:tracking-[-0.008em]"
          )}
        />
      ) : (
        <p className="max-w-prose text-base text-muted-foreground">
          Log an interaction below, then Refresh, and Orbit will write this from your notes.
        </p>
      )}
      {/* Opening the page never rebuilds the brief (AI only on request), so an out-of-date
          one says so and leaves the rebuild to Refresh. */}
      {stale && standing ? (
        <p className="type-support mt-2.5">
          Written before your latest conversation. Refresh to bring it up to date.
        </p>
      ) : null}
      {/* The one thing to do next, written with this contact's open commitments and
          opportunities in front of the model. Null when nothing is open. */}
      {nextStep ? (
        <p className="mt-3 text-base">
          <span className="font-medium">Next:</span> {nextStep}
        </p>
      ) : null}
      {recentDiscussions.length > 0 && (
        <details className="group/recent mt-3">
          <summary className="type-support w-fit cursor-pointer rounded-md py-1 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
            Recent discussions
          </summary>
          <ul className="mt-2 space-y-2 text-sm">
            {recentDiscussions.map((d) => (
              <li key={d.interactionId} className="flex gap-3">
                <button
                  type="button"
                  className="shrink-0 cursor-pointer self-start text-muted-foreground tabular-nums underline-offset-4 hover:text-primary hover:underline"
                  onClick={() => revealInteraction(d.interactionId)}
                >
                  {/* local noon: a date-time string without a zone parses as local time */}
                  {formatDay(`${d.dateIso}T12:00:00`)}
                </button>
                <span className="min-w-0">{d.line}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </ProfileSection>
  );
}
