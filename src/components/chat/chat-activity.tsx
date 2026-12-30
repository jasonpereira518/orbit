"use client";

import { useEffect, useMemo, useState } from "react";
import { IntentLink } from "@/components/ui/intent-link";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, CircleDashed } from "lucide-react";
import { cn } from "@/lib/utils";
import { DUR, EASE_HOUSE } from "@/lib/motion";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";
import { ChatOrbit } from "@/components/chat/chat-orbit";
import { OrbitMark } from "@/components/chat/orbit-mark";
import { collectOrbitPeople, ORBIT_CAPACITY } from "@/lib/chat-orbit-people";
import type { ChatStep } from "@/lib/chat-stream-protocol";

/**
 * What the answer actually did, while it does it.
 *
 * The chat used to show one hardcoded "Searching your network…" for the whole five to nine
 * seconds of query understanding, hybrid search, reranking and generation. This narrates
 * the real stages instead: every line here was written by the server from a stage that ran,
 * so the counts, durations and names are facts rather than a scripted sequence. A stage
 * that was skipped sends nothing, and this renders nothing for it.
 *
 * Live, it is a card: the stage running now as its header, and beneath it the whole trail —
 * every stage, finished ones ticked with what they found, running ones marked as running.
 * Once the answer's words start arriving the card folds to its header (it can be opened
 * again), so the trail never pushes the answer down. Finished, it collapses to a one-line
 * summary you can open again. The ask bar (`compact`) has no room for either, so it gets a
 * single line.
 */

export type ChatActivityProps = {
  steps: ChatStep[];
  /** `live` while the answer is still streaming; `final` once it has landed. */
  state: "live" | "final";
  /** `compact` is the ask bar: one line, no expansion. */
  variant?: "full" | "compact";
  /** The answer's first words have arrived: the live trail folds away unless opened by hand. */
  answerStarted?: boolean;
  className?: string;
};

/** The orbit scene is secondary to the trail, so it sits at this fraction of its size. */
const ORBIT_ZOOM = 0.7;

export function ChatActivity({ steps, state, variant = "full", answerStarted = false, className }: ChatActivityProps) {
  // Two separate flags: whether the live card is folded and whether the finished summary is
  // open are different questions, and sharing one would make the summary spring open (or
  // shut) the instant the answer lands. The live one is null until the person toggles it, and
  // until then it follows the answer: open while working, folded once words arrive.
  const [liveToggled, setLiveOpen] = useState<boolean | null>(null);
  const liveOpen = liveToggled ?? !answerStarted;
  const [finalOpen, setFinalOpen] = useState(false);
  const reduceMotion = usePrefersReducedMotion();

  /**
   * What the header says right now.
   *
   * The most recently started stage that is still running — and when nothing is running,
   * the last stage that did, rather than a generic "working on it". The stages fan out in
   * parallel, so there are real gaps between one finishing and the next starting; filling
   * them with the last true statement keeps the line honest without inventing a stage.
   */
  const current = useMemo(() => {
    const running = [...steps].reverse().find((step) => step.status === "active");
    return running ?? steps[steps.length - 1] ?? null;
  }, [steps]);
  const summary = useMemo(() => summarise(steps), [steps]);
  // Uncapped, so the caption can give the real count; the scene itself takes the first few.
  const people = useMemo(() => collectOrbitPeople(steps, Infinity), [steps]);
  const doneCount = steps.filter((step) => step.status === "done").length;

  if (steps.length === 0) return null;

  if (state === "live") {
    const label = current?.label ?? "Starting";

    const header = (
      <>
        <OrbitMark reduceMotion={reduceMotion} />
        {/*
          One plain line, swapped in place. An animated swap needs `mode="wait"` to keep this
          aria-live region to exactly one label — overlapping enter/exit left every stage
          mounted, and a screen reader read the whole history aloud on each change. The trail
          below now carries the history, so the header has no reason to animate at all.
        */}
        <span className="min-w-0 flex-1 truncate text-left" aria-live="polite" aria-atomic="true">
          {/* Shimmer on the stage name only — the detail beside it is a fact, not the "still
              working" signal. `data-text` must mirror the label. */}
          <span className="t-shimmer t-shimmer-brand max-w-full truncate align-bottom" data-text={label}>
            {label}
          </span>
          {current?.detail ? <span className="text-muted-foreground-subtle"> · {current.detail}</span> : null}
        </span>
      </>
    );

    if (variant === "compact") {
      return (
        <div className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)}>
          {header}
        </div>
      );
    }

    return (
      <div className={cn("rounded-xl border border-primary/30 bg-muted/30", className)}>
        <button
          type="button"
          onClick={() => setLiveOpen(!liveOpen)}
          aria-expanded={liveOpen}
          className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-foreground"
        >
          {header}
          {/* How far along, in facts: stages finished and real time spent. Outside the
              aria-live line on purpose — a ticking clock in it would be read out constantly,
              and the trail already tells a screen reader what is done and what is running. */}
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground" aria-hidden="true">
            {doneCount > 0 ? `${doneCount} done · ` : null}
            <LiveElapsed />
          </span>
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              liveOpen && "rotate-180"
            )}
            aria-hidden="true"
          />
        </button>

        <AnimatePresence initial={false}>
          {liveOpen && (
            <motion.div
              initial={reduceMotion ? false : { height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
              transition={{ duration: DUR.base, ease: EASE_HOUSE }}
              className="overflow-hidden"
            >
              {/* The trail is the record of what ran, in the order it started; the scene beside
                  it (above it where there is no room) shows who is in play, smaller, because
                  it decorates the trail rather than explaining anything on its own. */}
              <div className="flex flex-col items-center gap-2 px-3 pb-3 sm:flex-row sm:items-start sm:gap-4">
                <ol className="w-full min-w-0 flex-1 space-y-1.5 pl-[1.4rem]">
                  {steps.map((step) => (
                    <li key={step.id} className="relative text-xs leading-snug text-muted-foreground">
                      {step.status === "done" ? (
                        <Check className="absolute -left-[1.15rem] top-px size-3.5 text-primary" aria-hidden="true" />
                      ) : (
                        <CircleDashed
                          className={cn(
                            "absolute -left-[1.15rem] top-px size-3.5 text-muted-foreground",
                            !reduceMotion && "animate-spin [animation-duration:2.5s]"
                          )}
                          aria-hidden="true"
                        />
                      )}
                      <span className="text-foreground/80">{step.label}</span>
                      {step.detail && <span> · {step.detail}</span>}
                      <span className="sr-only">{step.status === "done" ? " (done)" : " (running)"}</span>
                    </li>
                  ))}
                </ol>
                <div style={{ zoom: ORBIT_ZOOM }}>
                  <ChatOrbit
                    people={people.slice(0, ORBIT_CAPACITY)}
                    total={people.length}
                    reduceMotion={reduceMotion}
                  />
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  }

  if (variant === "compact") {
    return (
      <p className={cn("flex items-center gap-1.5 text-xs text-muted-foreground", className)}>
        <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
        <span className="truncate">{summary}</span>
      </p>
    );
  }

  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => setFinalOpen((v) => !v)}
        aria-expanded={finalOpen}
        // One quiet line once the work is done: the answer comes first, the how is a click away.
        className="group relative -mx-1 inline-flex max-w-full tap-target items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none"
      >
        <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
        <span className="truncate">{summary}</span>
        <ChevronDown
          className={cn("size-3.5 shrink-0 transition-transform", finalOpen && "rotate-180")}
          aria-hidden="true"
        />
      </button>

      <AnimatePresence initial={false}>
        {finalOpen && (
          <motion.div
            initial={reduceMotion ? false : { height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={{ duration: DUR.slow, ease: EASE_HOUSE }}
            className="overflow-hidden"
          >
            <ol className="mt-2 space-y-2 border-l border-border/70 pl-3">
              {steps.map((step) => (
                <li key={step.id} className="text-xs text-muted-foreground">
                  <span className="text-foreground/80">{step.label}</span>
                  {typeof step.ms === "number" && (
                    <span className="text-muted-foreground-subtle"> · {formatMs(step.ms)}</span>
                  )}
                  {step.detail && (
                    <span className="block text-muted-foreground-subtle">{step.detail}</span>
                  )}
                  {(step.kind !== "search" || !steps.some((s) => s.kind === "rank")) &&
                    step.refs &&
                    step.refs.length > 0 && (
                    <span className="mt-1 flex flex-wrap gap-1">
                      {step.refs.map((ref) =>
                        ref.kind === "contact" ? (
                          <IntentLink
                            key={`${step.id}-${ref.id}`}
                            href={`/contacts/${ref.id}`}
                            className="rounded-full bg-muted/60 px-2 py-0.5 text-2xs text-foreground/80 transition-colors hover:bg-muted hover:text-foreground"
                          >
                            {ref.name}
                          </IntentLink>
                        ) : (
                          <span
                            key={`${step.id}-${ref.id}`}
                            className="rounded-full bg-muted/60 px-2 py-0.5 text-2xs text-foreground/80"
                          >
                            {ref.name}
                          </span>
                        )
                      )}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}


/** "Looked at 9 contacts · 4.2s" — built only from steps that reported real numbers. */
function summarise(steps: ChatStep[]): string {
  const ranked = steps.some((step) => step.kind === "rank");
  const people = new Set<string>();
  for (const step of steps) {
    // The search step's refs are a live preview of candidates, most of whom the rerank then
    // dropped. Counting them would claim the answer "looked at" people it discarded — unless
    // no rerank ran, and then the candidates are the answer's people.
    if (step.kind === "search" && ranked) continue;
    for (const ref of step.refs ?? []) {
      if (ref.kind === "contact") people.add(ref.id);
    }
  }
  // Real elapsed time: the latest finish. Stages overlap, so summing them overstated it.
  // Rows saved before steps carried `at` show no time rather than that sum.
  const total = steps.reduce(
    (latest, step) =>
      step.at === undefined || step.ms === undefined ? latest : Math.max(latest, step.at + step.ms),
    0
  );

  const parts: string[] = [];
  if (people.size > 0) {
    parts.push(`Looked at ${people.size} ${people.size === 1 ? "contact" : "contacts"}`);
  } else {
    parts.push(`${steps.length} ${steps.length === 1 ? "step" : "steps"}`);
  }
  if (total > 0) parts.push(formatMs(total));
  return parts.join(" · ");
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Seconds since the live card appeared — which is when the first step arrived, since the card
 * renders nothing without one. Real wall-clock, ticking until the card goes final and unmounts.
 */
function LiveElapsed() {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  return <>{((now - start) / 1000).toFixed(1)}s</>;
}
