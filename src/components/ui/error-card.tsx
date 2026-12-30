"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { ExpandableMessage } from "@/components/ui/expandable-message";
import { ExpandableText } from "@/components/ui/expandable-text";
import { createErrorCard, type ErrorCard, type Problem } from "@/lib/error-card";
import { reportProblem, useFeedbackAvailable } from "@/lib/feedback-events";
import { cn } from "@/lib/utils";

const BUSY_LABELS: Partial<Record<ReturnType<ErrorCard["view"]>["phase"], string>> = {
  trying: "Trying…",
  sending: "Sending…",
};

/**
 * Draws an error card: two lines and one button. `lib/error-card.ts` decides what they say
 * and what a press does.
 *
 * It ships with every page through the pop-up, so nothing heavy is imported here.
 *
 * Tell Jason has one other home, `TellJason` in `components/error-fallback.tsx`: on a whole page
 * it is one of three buttons in a row, and what came of it outlasts the screen being swapped.
 * What a press does and says is shared, but the button's own behavior has to change in both.
 */
export function ErrorCardBody({
  card,
  signedIn = false,
  onLayoutChange,
  onClose,
}: {
  card: ErrorCard;
  /** Tell Jason works for anyone signed in, but this can only see that inside the app. */
  signedIn?: boolean;
  /** Called when the card grows or shrinks by itself, for a pop-up that is measured once. */
  onLayoutChange?: () => void;
  /** Called once the person has pressed something that leaves the card with nothing to say. */
  onClose?: () => void;
}) {
  const view = useSyncExternalStore(card.subscribe, card.view, card.view);
  const inApp = useFeedbackAvailable();
  const canTell = inApp || signedIn;
  const button = view.button?.kind === "tell" && !canTell ? null : view.button;
  // "Jason can look into it" is only true with a button to tell him with.
  const detail = view.phase === "still" && !button ? null : view.detail;

  // The panel can land on the page after the card does, and the button comes with it.
  const measuredWith = useRef(canTell);
  useEffect(() => {
    if (measuredWith.current === canTell) return;
    measuredWith.current = canTell;
    onLayoutChange?.();
  }, [canTell, onLayoutChange]);

  // The button goes once the report has sent, and would take the focus of whoever is on it.
  const sent = view.phase === "sent";
  const wordsRef = useRef<HTMLDivElement>(null);
  const hadFocus = useRef(false);
  useEffect(() => {
    if (sent && hadFocus.current) wordsRef.current?.focus({ preventScroll: true });
  }, [sent]);

  const busyLabel = BUSY_LABELS[view.phase];
  const writeInstead = view.phase === "unsent" && inApp;

  function press(event: MouseEvent) {
    if (writeInstead) {
      reportProblem(card.problem.words);
      onClose?.();
      return;
    }
    // Never rejects, and a fix has run by the time this line is over.
    void card.press(event);
    // A caller can keep its card up by cancelling the press, as sonner's own action could.
    if (button?.kind === "fix" && !event.defaultPrevented) onClose?.();
  }

  return (
    <div data-slot="error-card" className="flex min-w-0 flex-col items-start">
      <div
        ref={wordsRef}
        tabIndex={sent ? -1 : undefined}
        data-slot="error-card-words"
        className="flex w-full min-w-0 flex-col gap-0.5 outline-none"
      >
        <div className="text-sm leading-5 font-medium">
          <ExpandableMessage key={view.title} message={view.title} onLayoutChange={onLayoutChange} />
        </div>
        {detail && (
          // Keyed, so a line that was opened doesn't leave its "See less" on the next one.
          <ExpandableText
            key={detail}
            text={detail}
            lines={3}
            className="text-[13px] leading-[19px] font-normal"
            onLayoutChange={onLayoutChange}
          />
        )}
      </div>
      {button && (
        // Pop-ups sit in a live region that reads out whatever changes, and "Trying…" isn't news.
        <div aria-live="off" className="mt-2.5">
          {button.kind === "fix" && button.href ? (
            <Link href={button.href} className={cn(buttonVariants())} onClick={onClose}>
              {button.label}
            </Link>
          ) : (
            <button
              // Undone while the button is still on the page, so it can tell.
              ref={(node) => () => {
                hadFocus.current = document.activeElement === node;
              }}
              type="button"
              // Not `disabled`: that would drop the focus of whoever pressed it.
              aria-disabled={busyLabel ? true : undefined}
              // `cn` drops the base's transparent border, which otherwise hides the outline.
              className={cn(
                buttonVariants({ variant: button.kind === "tell" ? "outline" : "default" }),
                "aria-disabled:cursor-default aria-disabled:opacity-70"
              )}
              onClick={press}
            >
              {busyLabel && <Loader2 className="animate-spin" aria-hidden />}
              {busyLabel ?? (writeInstead ? "Write to Jason" : button.label)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** The same two lines and button on the page itself, beside what went wrong. */
export function InlineError({ problem, ...rest }: InlineErrorProps) {
  // Keyed by what went wrong, so a parent can build `problem` as it renders without starting
  // the card over, and a different problem gets a card of its own. The words, second line and
  // code are all it compares, so a new `retry` or `fix` for the same three is not picked up.
  return <InlineErrorCard key={JSON.stringify([problem.words, problem.detail, problem.ref])} problem={problem} {...rest} />;
}

type InlineErrorProps = {
  problem: Problem;
  /** Whether the person is signed in, which is what Tell Jason needs. */
  signedIn?: boolean;
  className?: string;
};

function InlineErrorCard({ problem, signedIn, className }: InlineErrorProps) {
  const [card] = useState(() => createErrorCard(problem));
  return (
    <div role="alert" className={className}>
      <ErrorCardBody card={card} signedIn={signedIn} />
    </div>
  );
}
