"use client";

import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { ChatPanel } from "@/components/chat/cards/chat-card";
import { PersonCard, PersonRow, opens, personKey, type AnswerPerson } from "@/components/chat/cards/contact-card";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { createRowHover } from "@/lib/row-hover";
import { cn } from "@/lib/utils";

/**
 * The pieces of an answer both `/chat` and the ask bar draw, in the same order: the prose's
 * people (three, then the rest behind one line), confirm cards, at most three follow-ups.
 */

/** People shown before the fold: enough to act on, few enough that the answer stays first. */
export const PEOPLE_SHOWN = 3;
/** Follow-up questions offered under an answer. */
export const FOLLOW_UPS_SHOWN = 3;

/** "Tom and Amara", "Tom, Amara and 2 more". */
function namesOf(people: readonly AnswerPerson[]) {
  const [a, b] = people.map((p) => p.rec.name.trim().split(/\s+/)[0]);
  if (people.length === 1) return a;
  return people.length === 2 ? `${a} and ${b}` : `${a}, ${b} and ${people.length - 2} more`;
}

/** The people past the first three, behind one line. */
function MorePeople({ rest, onShow, className }: { rest: readonly AnswerPerson[]; onShow: () => void; className?: string }) {
  if (rest.length === 0) return null;
  return (
    <button
      type="button"
      onClick={onShow}
      aria-expanded={false}
      className={cn(
        "flex min-h-12 items-center gap-2.5 py-2 text-left text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none focus-visible:ring-inset",
        className
      )}
    >
      <span className="flex shrink-0" aria-hidden>
        {rest.slice(0, 2).map((p, i) => (
          <ContactAvatar
            key={personKey(p)}
            contactId={p.rec.contact_id}
            fullName={p.rec.name}
            profileImageUrl={p.photoUrl}
            size="sm"
            className={cn("size-6.5 ring-2 ring-card", i > 0 && "-ml-2")}
          />
        ))}
      </span>
      <span className="min-w-0">See {namesOf(rest)} too</span>
      <ChevronDown className="size-4 shrink-0" aria-hidden />
    </button>
  );
}

/**
 * Everyone an answer on `/chat` names, as cards side by side (one column where there is no room
 * for two). Buttons line up along the foot of a row; an open draft grows its own card only.
 */
export function PeopleCards({ people }: { people: readonly AnswerPerson[] }) {
  const [all, setAll] = useState(false);
  if (people.length === 0) return null;
  const shown = all ? people : people.slice(0, PEOPLE_SHOWN);
  return (
    <div className="@container py-0.5">
      <div className="grid gap-3.5 has-[[data-draft]]:items-start @xl:grid-cols-2">
        {shown.map((p) => (
          <PersonCard key={personKey(p)} {...p} />
        ))}
      </div>
      <MorePeople rest={people.slice(shown.length)} onShow={() => setAll(true)} className="mt-1 rounded-lg px-1" />
    </div>
  );
}

/**
 * The ask bar's version, where there is no room for cards.
 * Everyone an answer names, in one panel with one person open at a time: the best one to begin
 * with, then whoever the pointer rests on, the keyboard reaches or a finger taps. Someone is
 * always open, so the panel keeps its height and the row being pointed at does not slide away.
 * Three people, then the rest behind one line, so a long shortlist doesn't bury the answer.
 */
export function PeopleFold({ people }: { people: readonly AnswerPerson[] }) {
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const hover = useRef<ReturnType<typeof createRowHover> | null>(null);
  useEffect(() => {
    hover.current = createRowHover({
      isBusy: () => Boolean(panel.current?.querySelector("[data-open] [data-busy]")),
      open: setPicked,
    });
    return () => hover.current?.cancel();
  }, []);
  const onHover = useCallback((key: string) => hover.current?.over(key), []);
  const onLeave = useCallback(() => hover.current?.cancel(), []);
  const onOpen = useCallback((key: string) => {
    hover.current?.cancel();
    setPicked(key);
  }, []);

  if (people.length === 0) return null;
  const shown = all ? people : people.slice(0, PEOPLE_SHOWN);
  const openable = shown.filter(opens).map(personKey);
  const openKey = picked && openable.includes(picked) ? picked : openable[0];
  const several = openable.length > 1;

  return (
    <ChatPanel ref={panel}>
      {shown.map((p) => {
        const key = personKey(p);
        return (
          <PersonRow
            key={key}
            {...p}
            open={key === openKey}
            onOpen={several ? onOpen : undefined}
            onHover={several ? onHover : undefined}
            onLeave={several ? onLeave : undefined}
          />
        );
      })}
      <MorePeople rest={people.slice(shown.length)} onShow={() => setAll(true)} className="w-full px-4" />
    </ChatPanel>
  );
}

/** The answer's next questions, as chips. Rule-derived, at most three. */
export function FollowUps({ questions, onPick }: { questions?: readonly string[]; onPick?: (q: string) => void }) {
  if (!questions?.length || !onPick) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {questions.slice(0, FOLLOW_UPS_SHOWN).map((q) => (
        <button
          key={q}
          type="button"
          onClick={() => onPick(q)}
          className="min-h-8.5 rounded-[1.0625rem] border bg-card px-3.5 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none pointer-coarse:min-h-11 dark:bg-transparent dark:hover:bg-foreground/5"
        >
          {q}
        </button>
      ))}
    </div>
  );
}

