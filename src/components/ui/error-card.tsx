"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { AdminDetails } from "@/components/ui/admin-details";
import { buttonVariants } from "@/components/ui/button";
import { ExpandableMessage } from "@/components/ui/expandable-message";
import { ExpandableText } from "@/components/ui/expandable-text";
import { sendErrorRead } from "@/lib/client-events";
import { allWords, createErrorCard, type ErrorCard, type Problem } from "@/lib/error-card";
import { reportProblem, useFeedbackAvailable } from "@/lib/feedback-events";
import { cn } from "@/lib/utils";

const BUSY_LABELS: Partial<Record<ReturnType<ErrorCard["view"]>["phase"], string>> = {
  trying: "Trying…",
  sending: "Sending…",
};

/**
 * How the words and the button sit together.
 * - `row`: side by side on one center line. When the button doesn't fit beside the words, it
 *   takes the full width under them.
 * - `stack`: the button under the words, at the left edge.
 * - `center`: under a full-width button, centered on it, with a button as wide to match.
 */
type ErrorCardLayout = "row" | "stack" | "center";

const LAYOUTS: Record<ErrorCardLayout, { card: string; words: string; action: string; button: string; spinner?: string }> = {
  row: {
    card: "flex-wrap items-center gap-x-3 gap-y-2.5",
    // The words take the spare room. Only a button that has wrapped finds any left to grow into.
    words: "grow-999 basis-34",
    // As wide as "Try again", so the shorter "Trying…" doesn't move it back beside the words.
    action: "min-w-20 grow basis-auto",
    button: "w-full",
    // On a phone the spinner's room would push the title onto another line, and the card would jump.
    spinner: "max-sm:hidden",
  },
  stack: { card: "flex-col items-start gap-2.5", words: "w-full", action: "", button: "" },
  center: {
    card: "flex-col gap-3 pt-2 text-center",
    words: "w-full",
    action: "w-full",
    button: "h-11 w-full rounded-xl",
  },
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
  layout = "row",
  role,
  signedIn = false,
  admin,
  onLayoutChange,
  onClose,
  onDetails,
}: {
  card: ErrorCard;
  layout?: ErrorCardLayout;
  /** Of the card without its Details, which are never read out with it. */
  role?: "alert";
  /** Tell Jason works for anyone signed in, but this can only see that inside the app. */
  signedIn?: boolean;
  /** Details are for an admin, but this too can only see that inside the app. */
  admin?: boolean;
  /** Called when the card grows or shrinks by itself, for a pop-up that is measured once. */
  onLayoutChange?: () => void;
  /** Called once the person has pressed something that leaves the card with nothing to say. */
  onClose?: () => void;
  /** `onToggle` of the Details. Always the same function, as it is called again for a new one. */
  onDetails?: (open: boolean) => void;
}) {
  const view = useSyncExternalStore(card.subscribe, card.view, card.view);
  const inApp = useFeedbackAvailable();
  const canTell = inApp || signedIn;
  const button = view.button?.kind === "tell" && !canTell ? null : view.button;
  // "Jason can look into it" is only true with a button to tell him with.
  const detail = view.phase === "still" && !button ? null : view.detail;

  // Read as soon as it is drawn. A second failure that brings a code of its own is another one.
  const { ref = null, thrown = null, words, record = words } = card.problem;
  useEffect(() => {
    if (ref) sendErrorRead({ code: ref, words: record });
  }, [ref, record]);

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

  const look = LAYOUTS[layout];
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
    <>
      <div role={role} data-slot="error-card" data-phase={view.phase} className={cn("flex w-full min-w-0", look.card)}>
        <div
          ref={wordsRef}
          tabIndex={sent ? -1 : undefined}
          data-slot="error-card-words"
          className={cn("flex min-w-0 flex-col gap-0.5 outline-none", look.words)}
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
          <div aria-live="off" className={look.action}>
            {button.kind === "fix" && button.href ? (
              <Link href={button.href} className={cn(buttonVariants(), look.button)} onClick={onClose}>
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
                  "aria-disabled:cursor-default aria-disabled:opacity-70",
                  // The usual outline all but disappears on a white card.
                  button.kind === "tell" && "border-foreground/20",
                  look.button
                )}
                onClick={press}
              >
                {busyLabel && <Loader2 className={cn("animate-spin", look.spinner)} aria-hidden />}
                {busyLabel ?? (writeInstead ? "Write to Jason" : button.label)}
              </button>
            )}
          </div>
        )}
      </div>
      <AdminDetails
        code={ref}
        words={allWords(card.problem)}
        thrown={thrown}
        admin={admin}
        onToggle={onDetails}
        className={layout === "center" ? "items-center pt-2.5 text-center" : "items-start pt-2.5"}
      />
    </>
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
  /** The server said with the failure that this is an admin. */
  admin?: boolean;
  /** `stack` unless the card has a box of its own to spread out in. */
  layout?: ErrorCardLayout;
  className?: string;
};

function InlineErrorCard({ problem, layout = "stack", className, ...rest }: InlineErrorProps) {
  const [card] = useState(() => createErrorCard(problem));
  return (
    <div className={className}>
      <ErrorCardBody role="alert" card={card} layout={layout} {...rest} />
    </div>
  );
}
