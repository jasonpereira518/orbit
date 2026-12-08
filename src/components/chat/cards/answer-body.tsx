"use client";

import { useState, type ReactNode } from "react";

import { ChatChip } from "@/components/chat/cards/chat-card";

/**
 * The pieces of an answer both `/chat` and the ask bar draw, in the same order: the prose's
 * people (three, then "+N more"), confirm cards, at most three follow-ups, a quiet toolbar.
 */

/** People shown before the fold: enough to act on, few enough that the answer stays first. */
export const PEOPLE_SHOWN = 3;
/** Follow-up questions offered under an answer. */
export const FOLLOW_UPS_SHOWN = 3;

/**
 * Cards for people, three at a time. The rest wait behind "+N more" so a long shortlist
 * doesn't push the answer's own words off screen. Two columns once the answer is wide enough
 * (a container query, so the ask bar's narrow panel stays one column).
 */
export function PeopleFold({ cards, limit = PEOPLE_SHOWN }: { cards: ReactNode[]; limit?: number }) {
  const [open, setOpen] = useState(false);
  if (cards.length === 0) return null;
  const hidden = open ? 0 : Math.max(0, cards.length - limit);
  return (
    <div className="@container">
      <div className="grid gap-2 @md:grid-cols-2">
        {hidden ? cards.slice(0, limit) : cards}
        {hidden > 0 && (
          <ChatChip onClick={() => setOpen(true)} aria-expanded={false} className="w-fit self-center text-muted-foreground">
            +{hidden} more
          </ChatChip>
        )}
      </div>
    </div>
  );
}

/** The answer's next questions, as chips. Rule-derived, at most three. */
export function FollowUps({ questions, onPick }: { questions?: readonly string[]; onPick?: (q: string) => void }) {
  if (!questions?.length || !onPick) return null;
  return (
    <div className="flex flex-wrap gap-1.5 pointer-coarse:gap-3">
      {questions.slice(0, FOLLOW_UPS_SHOWN).map((q) => (
        <ChatChip key={q} onClick={() => onPick(q)} className="font-normal text-muted-foreground">
          {q}
        </ChatChip>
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
