"use client";

import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { ChatPanel } from "@/components/chat/cards/chat-card";
import { PersonRow, opens, personKey, type AnswerPerson } from "@/components/chat/cards/contact-card";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { createRowHover } from "@/lib/row-hover";

/**
 * The pieces of an answer both `/chat` and the ask bar draw, in the same order: the prose's
 * people (three, then the rest behind one line), confirm cards, at most three follow-ups, a quiet toolbar.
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

/**
 * Everyone an answer names, in one panel with one person open at a time: the best one to begin
 * with, then whoever the pointer rests on, the keyboard reaches or a finger taps. Someone is
 * always open, so the panel keeps its height and the row being pointed at does not slide away.
 * Three people, then the rest behind one line, so a long shortlist doesn't bury the answer.
 */
export function PeopleFold({ people, limit = PEOPLE_SHOWN }: { people: readonly AnswerPerson[]; limit?: number }) {
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const hover = useRef<ReturnType<typeof createRowHover> | null>(null);
  useEffect(() => {
    hover.current = createRowHover({
      isBusy: () => Boolean(panel.current?.querySelector("[data-open][data-busy]")),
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
  const shown = all ? people : people.slice(0, limit);
  const rest = people.slice(shown.length);
  const openable = shown.filter(opens).map(personKey);
  const openKey = picked && openable.includes(picked) ? picked : openable[0];
  const several = openable.length > 1;

  return (
    <ChatPanel ref={panel} className="@container">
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
      {rest.length > 0 && (
        <button
          type="button"
          onClick={() => setAll(true)}
          aria-expanded={false}
          className="flex min-h-12 w-full items-center gap-2.5 px-4 py-2 text-left text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none focus-visible:ring-inset"
        >
          <span className="flex shrink-0" aria-hidden>
            {rest.slice(0, 2).map((p, i) => (
              <ContactAvatar
                key={personKey(p)}
                contactId={p.rec.contact_id}
                fullName={p.rec.name}
                profileImageUrl={p.photoUrl}
                size="sm"
                className={i ? "-ml-2 size-6.5 ring-2 ring-card dark:ring-muted" : "size-6.5 ring-2 ring-card dark:ring-muted"}
              />
            ))}
          </span>
          <span className="min-w-0">See {namesOf(rest)} too</span>
          <ChevronDown className="size-4 shrink-0" aria-hidden />
        </button>
      )}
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

/**
 * The answer's toolbar (copy, rate, retry, versions): quiet until the answer is hovered or
 * focused, so it doesn't compete with the answer. Always full strength on touch, where there
 * is no hover to reveal it. The answer's root carries `group/answer`.
 */
export function AnswerToolbar({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 transition-opacity pointer-fine:opacity-60 pointer-fine:group-hover/answer:opacity-100 pointer-fine:group-focus-within/answer:opacity-100">
      {children}
    </div>
  );
}
