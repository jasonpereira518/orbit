"use client";

/**
 * A sent question, with its `@Name` mentions still marked.
 *
 * The mark has to survive the send or it reads as a composer decoration rather than
 * what it means: those people's records were put in front of the model.
 */

import { findMentions } from "@/lib/chat-mentions";
import { cn } from "@/lib/utils";

export function MentionText({
  text,
  names,
  className,
}: {
  text: string;
  /**
   * Who was actually attached, when that is known.
   *
   * Known for anything sent in this session. A thread loaded back from the database has
   * only the text — the attachment list is not persisted — so this is undefined there and
   * `findMentions` falls back to its shape heuristic. The cost of that fallback is at most
   * one word too much marked on `@Marcus Webb Who else`; it can never mark the wrong person,
   * because nothing downstream reads these spans.
   */
  names?: readonly string[];
  className?: string;
}) {
  const mentions = findMentions(text, names);
  if (!mentions.length) return <span className={className}>{text}</span>;

  const parts: React.ReactNode[] = [];
  let cursor = 0;
  mentions.forEach((m, i) => {
    if (m.start > cursor) parts.push(text.slice(cursor, m.start));
    parts.push(
      <span
        key={`${m.start}-${i}`}
        className="rounded-[4px] bg-primary/12 px-[3px] py-[1px] font-medium text-ink dark:bg-primary/20"
      >
        {text.slice(m.start, m.end)}
      </span>,
    );
    cursor = m.end;
  });
  parts.push(text.slice(cursor));

  return <span className={cn(className)}>{parts}</span>;
}
