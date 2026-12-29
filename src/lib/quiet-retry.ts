/**
 * One quiet retry for a page that didn't load. After a second Orbit asks for it again by itself,
 * and the error screen shows only if that doesn't work.
 *
 * One try a minute for each boundary and path, kept in memory, so a reload starts fresh. The
 * exception is a reload that the retry itself caused: when the answer to the boundary's `retry`
 * isn't the page's data (an error page from in front of Orbit, a dropped connection), Next loads
 * the document again. Starting fresh there would reload the page every second or two for as long
 * as that went on, so a retry leaves a note in the tab until it is answered.
 *
 * It ships with every page through the error boundaries, so it imports nothing heavy.
 */
import { useEffect, useEffectEvent, useState } from "react";
import { errorKindOf } from "@/lib/client-events";

type Failure = Error & { digest?: string };

const RETRY_AFTER_MS = 1_000;
/** The longest a page stays empty, and how long a retry's answer is waited for. */
const GIVE_UP_AFTER_MS = 10_000;
const TURN_EVERY_MS = 60_000;

const NOTE = "orbit:quiet-retry";

/** When each boundary and path last had its retry. */
const turns = new Map<string, number>();
/** What each of those retries was for, and until when a new error counts as its answer. */
const asked = new Map<string, { failure: Partial<Failure>; until: number }>();

/** Whether the note could be left. Without one the retry must not be made. */
function leaveNote(key: string, error: Failure): boolean {
  try {
    window.sessionStorage.setItem(NOTE, JSON.stringify({ key, at: Date.now(), digest: error.digest }));
    return true;
  } catch {
    return false; // Storage is blocked or full.
  }
}

function takeNote(): { key: string; at: number; digest?: string } | null {
  try {
    const note = window.sessionStorage.getItem(NOTE);
    window.sessionStorage.removeItem(NOTE);
    return note ? JSON.parse(note) : null;
  } catch {
    return null;
  }
}

// Read as this document loads: a note found now is from the one before it, whose retry this is.
const unanswered = typeof window === "undefined" ? null : takeNote();
if (unanswered) {
  turns.set(unanswered.key, unanswered.at);
  asked.set(unanswered.key, { failure: { digest: unanswered.digest }, until: Date.now() + GIVE_UP_AFTER_MS });
}

export function quietRetryDue(key: string, now = Date.now()): boolean {
  const last = turns.get(key);
  return last === undefined || now - last >= TURN_EVERY_MS;
}

export function markQuietRetry(key: string, now = Date.now()): void {
  turns.set(key, now);
}

/**
 * Whether this is the failure the last quiet retry was for, come back within the minute, which
 * Sentry has already been sent. Next hands over a new object with the same digest.
 */
export function isRepeatFailure(key: string, error: Failure): boolean {
  const before = quietRetryDue(key) ? undefined : asked.get(key)?.failure;
  if (!before) return false;
  if (before === error) return true;
  if (before.digest || error.digest) return before.digest === error.digest;
  return before.name === error.name && before.message === error.message;
}

/** Whether Orbit has tried twice: the retry was for this error, or this is what it came back with. */
function triedTwice(key: string, error: Failure): boolean {
  const last = asked.get(key);
  return last !== undefined && (last.failure === error || Date.now() < last.until);
}

/**
 * `waiting`: show an empty page, because a retry is about to be made or hasn't answered.
 * `tried`: the screen may say that Orbit tried twice.
 *
 * `skip` is for a failure that trying again in a second can't help (offline, an outage).
 */
export function useQuietRetry(
  error: Failure,
  retry: () => void,
  { key, skip }: { key: string; skip: boolean }
): { waiting: boolean; tried: boolean } {
  // A failed load has a digest (the server's) or is code that didn't download. Anything else broke
  // while drawing, and would again.
  const starts = () => !skip && Boolean(error.digest || errorKindOf(error) === "chunk_load") && quietRetryDue(key);
  // Decided once per error, so a screen being read neither changes its words nor goes blank.
  const [seen, setSeen] = useState(() => ({ error, waiting: starts(), tried: triedTwice(key, error) }));
  let now = seen;
  if (seen.error !== error) now = { error, waiting: starts(), tried: triedTwice(key, error) };
  else if (seen.waiting && skip) now = { error, waiting: false, tried: triedTwice(key, error) };
  if (now !== seen) setSeen(now);

  const giveUp = useEffectEvent(() => setSeen({ error, waiting: false, tried: triedTwice(key, error) }));
  const tryAgain = useEffectEvent(() => {
    if (!leaveNote(key, error)) return giveUp();
    markQuietRetry(key);
    asked.set(key, { failure: error, until: Infinity });
    retry();
  });

  const { waiting, tried } = now;
  useEffect(() => {
    if (!waiting) return;
    // Marked when it fires, not here: React runs effects twice in development, and the first
    // run would use up the turn.
    const soon = setTimeout(() => tryAgain(), RETRY_AFTER_MS);
    const late = setTimeout(() => giveUp(), GIVE_UP_AFTER_MS);
    return () => {
      clearTimeout(soon);
      clearTimeout(late);
    };
  }, [waiting, error]);

  // Next takes this screen down for the retry's result, which can be a loading skeleton with the
  // error still to come. After a while with none, the retry worked, and a later error is a new one.
  useEffect(
    () => () => {
      const last = asked.get(key);
      if (last?.until !== Infinity) return;
      last.until = Date.now() + GIVE_UP_AFTER_MS;
      takeNote();
    },
    [key]
  );

  return { waiting, tried };
}
