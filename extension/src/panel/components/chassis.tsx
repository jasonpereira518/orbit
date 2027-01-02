/**
 * The panel shell.
 *
 * Content arrives in three staged commits (local DOM ~40ms, /resolve ~400ms,
 * AI starters 1–3s) and the panel persists across navigation. Height stability
 * therefore has to be a property of the shell, not a discipline applied per
 * component — so the band has one of two fixed heights, the headline's place is
 * held while it loads, and everything else network-dependent lands inside the
 * scroll region below them.
 *
 *   SKY BAND   fixed   painted at t≈40ms: the person, or Orbit
 *   strips     0–4     thin lines: not saved yet, signed out, a read that failed, a newer version
 *   HEADLINE   auto    the one large line: what matters most right now
 *   scroll     flex-1  everything else
 *   status     0↔auto  what just happened, and its Undo
 *   COMPOSER   0↔auto  only on user action
 *   ACTIONS    fixed   nothing covers it
 */
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/cn";
import type { Said } from "../state/useDone";

/** Something about the panel itself, under the band. The headline stays about whoever is on screen. */
export function Strip({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-[30px] shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--accent)] px-4 py-1.5 text-[11px] leading-snug">
      {children}
    </div>
  );
}

/** Pressing Done, or Undo, takes away the button that had the focus. */
function Undo({ onClick }: { onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ref.current;
    // Only when nothing else has it: they may have gone on to type.
    if (document.activeElement === document.body) button?.focus();
    return () => {
      if (document.activeElement === button) document.querySelector("h1")?.focus();
    };
  }, []);
  return (
    <button
      ref={ref}
      onClick={onClick}
      className="ml-2 rounded-sm text-[var(--muted-foreground)] underline-offset-2 hover:text-[var(--foreground)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)]"
    >
      Undo
    </button>
  );
}

/**
 * What just happened, above whatever is fixed at the bottom. Always there, if
 * only as an empty line of no height: a screen reader reads out what is put in a
 * `status`, not one that arrives with its words. Each result is put in afresh,
 * for the same reason: the same words twice would be no change at all.
 */
export function StatusLine({ said, undo }: { said: Said | null; undo: (() => void) | null }) {
  const [last, setLast] = useState({ said, count: 0 });
  if (last.said !== said) setLast({ said, count: last.count + 1 });
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center text-[12px] text-[var(--primary)]",
        said && "border-t border-[var(--border)] px-4 py-2.5"
      )}
    >
      <span role="status" className="flex items-center gap-1.5">
        <Fragment key={last.count}>
          {said?.worked ? <Check size={13} className="shrink-0" aria-hidden /> : null}
          {said?.text}
        </Fragment>
      </span>
      {said && undo ? <Undo key={last.count} onClick={undo} /> : null}
    </div>
  );
}
