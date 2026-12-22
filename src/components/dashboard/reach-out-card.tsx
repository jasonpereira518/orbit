"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { acceptScoreBump, dismissSuggestion, restoreSuggestion, scheduleFromSuggestion } from "@/actions/reminders";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { CardHead, DashCard, MORE_LINK } from "@/components/dashboard/section";
import { WriteSheet } from "@/components/dashboard/today-actions";
import { preloadFollowUpDraftSheet } from "@/components/follow-up/follow-up-draft-sheet-lazy";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IntentLink } from "@/components/ui/intent-link";
import { companyBrandText } from "@/lib/company-brand";
import type { DayPerson } from "@/lib/dashboard-day";
import { friendlyError } from "@/lib/errors";
import { countWord } from "@/lib/page-headline";
import { runToastAction, toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

const SHOWN = 3;

export type ReachOutItem = {
  id: string;
  /** Orbit thinks this person has grown closer: the button accepts the new score. */
  scoreBump: boolean;
  person: DayPerson;
  title: string | null;
  company: string | null;
  reason: string;
};

export function ReachOutCard({ items, dueFollowUps, replyRate }: { items: ReachOutItem[]; dueFollowUps: number; replyRate?: ReactNode }) {
  const [all, setAll] = useState(false);
  const [writing, setWriting] = useState<{ item: ReachOutItem; open: boolean } | null>(null);
  const more = items.length > SHOWN;

  return (
    <DashCard className="@container/reach pb-1.5 sm:pb-1.5" id="suggestions">
      <CardHead title="Worth reaching out to">
        <span className="ml-auto flex items-center gap-4">
          {replyRate}
          {more && (
            <button type="button" className={MORE_LINK} aria-expanded={all} aria-controls="suggestions-list" onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `All ${countWord(items.length).toLowerCase()}`}
            </button>
          )}
        </span>
      </CardHead>
      {items.length === 0 ? (
        <p className="type-support border-t border-border/70 py-4">
          {/* People already due are left out of this card, so say where they went. */}
          {dueFollowUps > 0
            ? "Nobody else to suggest. The people already due come first."
            : "Nobody has gone quiet. Log a conversation and Orbit will keep watching."}
        </p>
      ) : (
        <ul id="suggestions-list" className="grid @3xl/reach:grid-cols-3">
          {(all ? items : items.slice(0, SHOWN)).map((item) => (
            <Suggestion key={item.id} item={item} onWrite={() => setWriting({ item, open: true })} />
          ))}
        </ul>
      )}
      {writing && (
        <WriteSheet
          key={writing.item.id}
          person={writing.item.person}
          intent={writing.item.reason}
          open={writing.open}
          onOpenChange={(open) => setWriting({ ...writing, open })}
        />
      )}
    </DashCard>
  );
}

function Suggestion({ item, onWrite }: { item: ReachOutItem; onWrite: () => void }) {
  const { id, person, scoreBump, title, company, reason } = item;
  const router = useRouter();
  const [pending, start] = useTransition();
  const brand = companyBrandText(company);

  const act = (run: () => Promise<unknown>, done: string, failed: string) =>
    start(async () => {
      try {
        await run();
        toast.success(done);
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, failed));
      }
    });
  const dismiss = () =>
    start(async () => {
      await runToastAction({
        run: () => dismissSuggestion(id),
        success: "Dismissed",
        failure: "Couldn’t dismiss that — try again?",
        refresh: () => router.refresh(),
        undo: () => () => restoreSuggestion(id),
      });
    });

  return (
    // Narrow: a row with its button at the end. Wide: three across, a line between them.
    <li className="grid min-w-0 grid-cols-[2.5rem_minmax(0,1fr)_auto_auto] items-center gap-x-3 border-t border-border/70 py-3 @3xl/reach:my-0 @3xl/reach:grid-cols-[2.75rem_minmax(0,1fr)_auto] @3xl/reach:grid-rows-[1fr_auto] @3xl/reach:items-start @3xl/reach:gap-x-3.5 @3xl/reach:py-4.5 @3xl/reach:not-[:nth-child(3n+1)]:pl-6 @3xl/reach:not-[:nth-child(3n)]:border-r @3xl/reach:not-[:nth-child(3n)]:pr-4">
      <ContactAvatar contactId={person.id} fullName={person.name} profileImageUrl={person.photo} className="@3xl/reach:size-11" />
      <div className="min-w-0">
        <IntentLink
          href={`/contacts/${person.id}`}
          className="type-row -my-px block truncate rounded-md py-px underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {person.name}
        </IntentLink>
        {(title || company) && (
          <p className="type-support hidden truncate @3xl/reach:block">
            {title}
            {title && company ? ", " : ""}
            {company && (
              <span className={cn("font-medium", brand?.className)} style={brand?.style}>
                {company}
              </span>
            )}
          </p>
        )}
        <p className="type-support line-clamp-2">{reason}</p>
      </div>
      <div className="@3xl/reach:col-start-2 @3xl/reach:row-start-2 @3xl/reach:pt-2.5">
        {scoreBump ? (
          <Button
            type="button"
            variant="outline"
            className="h-9 px-3 @3xl/reach:h-8"
            disabled={pending}
            onClick={() => act(() => acceptScoreBump(id), "Relationship score updated", "Couldn’t accept that — try again?")}
          >
            Accept
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            className="h-9 px-3 @3xl/reach:h-8"
            aria-label={`Write to ${person.name}`}
            onPointerEnter={preloadFollowUpDraftSheet}
            onFocus={preloadFollowUpDraftSheet}
            onClick={onWrite}
          >
            Write
          </Button>
        )}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`More for ${person.name}`}
          className={cn(
            buttonVariants({ variant: "ghost", size: "icon-lg" }),
            "tap-target relative -mr-2 text-muted-foreground @3xl/reach:col-start-3 @3xl/reach:row-start-1 @3xl/reach:-mt-1.5"
          )}
        >
          <Ellipsis aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {scoreBump && <DropdownMenuItem onClick={onWrite}>Write to {person.first}</DropdownMenuItem>}
          <DropdownMenuItem
            disabled={pending}
            onClick={() => act(() => scheduleFromSuggestion(id, 7), "Follow-up set for a week from now", "Couldn’t set that follow-up — try again?")}
          >
            Remind me in a week
          </DropdownMenuItem>
          <DropdownMenuItem disabled={pending} onClick={dismiss}>
            Dismiss
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
