"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { withTimeout } from "@/lib/async";
import { copyText } from "@/lib/clipboard";
import { howOften } from "@/lib/user-errors/how-often";
import type { ErrorDetails as SavedError } from "@/lib/user-errors/read";
import { cn } from "@/lib/utils";

/** What the server has on an error, or why there is nothing to show. */
type Answer = SavedError | "no record" | "no answer";

async function ask(code: string): Promise<Answer> {
  const url = `/api/admin/error-details?code=${encodeURIComponent(code)}`;
  const body = async () => {
    const res = await fetch(url, { cache: "no-store" });
    return res.ok ? await res.json() : null;
  };
  // A 404 is also what a database that is down gives, so it says nothing about who is asking.
  const answer = await withTimeout(body(), 15_000).catch(() => null);
  if (answer?.found === true) return answer.details;
  return answer?.found === false ? "no record" : "no answer";
}

/** "3 other people, 12 times in 30 days". `people` counts accounts, and `yours` is how often it was the viewer's. */
export function whoAndHowOften({ people, yours, times }: Pick<SavedError, "people" | "yours" | "times">): string {
  const others = people - (yours > 0 ? 1 : 0);
  const them = `${others} other ${others === 1 ? "person" : "people"}`;
  let who = yours > 0 ? `You and ${them}` : them;
  // An error can be saved without its account, so what isn't the viewer's may be anyone's.
  if (others === 0) who = yours === 0 ? "Not known who" : yours === times ? "Only you" : "You and maybe others";
  return `${who}, ${howOften(times)}${times === 1 ? "" : " in 30 days"}`;
}

/**
 * What a production build gives the browser in place of any error on the server: React's error 441,
 * or its text where the text is there. One part of the wording is enough, as the rest may change.
 */
const STAND_IN = /React error #441\b|Server Components render|omitted in production|digest property/i;

export function linesFor(answer: Answer, thrown: string | null): string[] {
  if (typeof answer === "string") {
    const start = answer === "no record" ? "No record of this one" : "Couldn’t load the details";
    return [thrown && !STAND_IN.test(thrown) ? `${start}. The browser says: ${thrown}` : start];
  }
  const { cause, place, page } = answer;
  return [cause, page ? `${place} on ${page}` : place, whoAndHowOften(answer)];
}

/**
 * What really happened behind an error, for an admin: one quiet line that opens. The server is
 * asked when it is opened, and checks who is asking (`/api/admin/error-details`).
 */
export function ErrorDetails({
  code,
  words,
  thrown,
  onToggle,
}: {
  code: string | null;
  words: string;
  /** What the browser was given. It stays here: it is shown and copied, never sent. */
  thrown: string | null;
  /**
   * Called when it opens or closes, and again when it is drawn or grows: a pop-up is measured only
   * when told. Also when it goes away, as closed.
   */
  onToggle?: (open: boolean) => void;
}) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [heard, setHeard] = useState<{ code: string; answer: Answer } | null>(null);
  // Trying again can fail under another code, which is another question.
  const answer = code === null ? "no record" : heard?.code === code ? heard.answer : null;

  useEffect(() => {
    if (!open || code === null || answer !== null) return;
    let stale = false;
    void ask(code).then((answer) => {
      if (!stale) setHeard({ code, answer });
    });
    return () => {
      stale = true;
    };
  }, [open, code, answer]);

  useEffect(() => onToggle?.(open), [onToggle, open, answer]);
  // A pop-up can outlast its line, when the admin leaves the app or views it as a user.
  useEffect(() => () => onToggle?.(false), [onToggle]);

  function toggle() {
    setOpen(!open);
    // Forgotten, so that opening it again asks again. An error is saved after the browser has its
    // answer, so a quick press can come before there is a record.
    if (typeof answer === "string") setHeard(null);
  }

  const lines = answer && linesFor(answer, thrown);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={toggle}
        className="tap-target relative -mx-1 flex shrink-0 items-center gap-1.5 rounded-md px-1 text-xs font-normal text-muted-foreground outline-none transition-colors duration-fast hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ChevronDown
          className={cn("-ml-1 size-3.5 transition-transform duration-fast motion-reduce:transition-none", open && "rotate-180")}
          aria-hidden
        />
        <span className="font-medium">Details</span>
        <span>Only admins see this</span>
      </button>
      {open && (
        // Read out as it comes: whoever opened it asked for it.
        <div id={panelId} aria-live="polite" className="flex min-h-0 cursor-auto flex-col gap-2 self-stretch pt-2 font-normal">
          <div className="flex max-h-[50dvh] min-h-0 touch-pan-y flex-col gap-1 overflow-y-auto overscroll-contain text-xs leading-[18px] wrap-anywhere text-muted-foreground select-text">
            {lines ? lines.map((line, i) => <p key={i} className={i === 0 ? "text-foreground" : undefined}>{line}</p>) : <p>Loading…</p>}
          </div>
          {lines && (
            <div data-slot="error-details-actions" className="flex shrink-0 flex-wrap gap-2 in-[.text-center]:justify-center">
              <Copy text={[words, ...lines, ...(code ? [`Code ${code}`] : [])].join("\n")} />
              {typeof answer === "object" && code && (
                <Link
                  href={`/admin/health/errors?code=${encodeURIComponent(code)}`}
                  prefetch={false}
                  className={cn(buttonVariants({ variant: "outline", size: "xs" }))}
                >
                  Open in Errors
                </Link>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** Copies what is on screen and the code, which isn't: a report needs it. */
function Copy({ text }: { text: string }) {
  const [label, setLabel] = useState("Copy");
  useEffect(() => {
    if (label === "Copy") return;
    const timer = setTimeout(() => setLabel("Copy"), 2_000);
    return () => clearTimeout(timer);
  }, [label]);
  return (
    <button
      type="button"
      onClick={async () => setLabel((await copyText(text)) ? "Copied" : "Couldn’t copy")}
      className={cn(buttonVariants({ variant: "outline", size: "xs" }), "min-w-14")}
    >
      {label}
    </button>
  );
}
