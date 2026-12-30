/**
 * One quiet retry for a page that didn't load. After a second Orbit asks for it again by itself,
 * and the error screen shows only if that doesn't work.
 *
 * One try a minute for each page, and an error that answers a try never starts another, however
 * long it took. All of it is kept in memory, so a reload starts fresh. The exception is a reload
 * that the retry itself caused: when the answer to the boundary's `retry` isn't the page's data
 * (an error page from in front of Orbit, a dropped connection), Next loads the document again.
 * Starting fresh there would reload the page every second or two for as long as that went on, so
 * a retry leaves a note in the tab until it is answered, and a document that finds one makes no
 * quiet retry at all.
 *
 * It ships with every page through the error boundaries, so it imports nothing heavy.
 */
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import { errorKindOf } from "@/lib/client-events";

type Failure = Error & { digest?: string };
/** Enough of a failure to know it again. A new object comes each time, with the same digest. */
type Mark = { digest?: string; name?: string; message?: string };

type Retry = {
  at: number;
  /** What it was for. */
  failure?: Mark;
  /** Until when an error can be said to be its answer: for good while the screen that asked is up. */
  until: number;
  answered: boolean;
  /** That screen, if it came up before the answer did, and what it says. */
  shown?: { showing: object; says: string };
};

const RETRY_AFTER_MS = 1_000;
/** The longest a page stays empty, and how long a retry's answer is told from a later failure. */
const GIVE_UP_AFTER_MS = 10_000;
const TURN_EVERY_MS = 60_000;
/** No answer takes longer: a page may run for five minutes (`maxDuration`). */
const SLOWEST_ANSWER_MS = 6 * 60_000;

const NOTE = "orbit:quiet-retry";

/** The last retry of each page. */
const retries = new Map<string, Retry>();

function markOf(error: unknown): Mark {
  // Code can throw anything, null and plain words included.
  const { digest, name, message = error } = (error ?? {}) as Partial<Failure>;
  // In development a message can hold anything, and the digest says enough.
  return digest ? { digest } : { name, message: typeof message === "string" ? message.slice(0, 200) : undefined };
}

function isSame(a: Mark | undefined, b: Mark): boolean {
  return a !== undefined && a.digest === b.digest && a.name === b.name && a.message === b.message;
}

/** Whether the note could be left. Without one the retry must not be made. */
function leaveNote(key: string, error: Failure): boolean {
  try {
    window.sessionStorage.setItem(NOTE, JSON.stringify({ key, at: Date.now(), failure: markOf(error) }));
    return true;
  } catch {
    return false; // Storage is blocked or full.
  }
}

function takeNote(): { key: string; at: number; failure: Mark } | null {
  try {
    const note = window.sessionStorage.getItem(NOTE);
    window.sessionStorage.removeItem(NOTE);
    return note ? JSON.parse(note) : null;
  } catch {
    return null;
  }
}

// Read as this document loads: a note found now is from the one before it, whose retry this is.
const found = typeof window === "undefined" ? null : takeNote();
// Unless it is older than any answer: then nobody waited for that one, and this is a new visit.
const unanswered = found && Date.now() - found.at < SLOWEST_ANSWER_MS ? found : null;
if (unanswered) {
  const { key, at, failure } = unanswered;
  retries.set(key, { at, failure, until: Date.now() + GIVE_UP_AFTER_MS, answered: false });
}

export function quietRetryDue(key: string, now = Date.now()): boolean {
  const last = retries.get(key);
  return last === undefined || now - last.at >= TURN_EVERY_MS;
}

export function markQuietRetry(key: string, now = Date.now(), error?: Failure): void {
  for (const [page, { at }] of retries) if (now - at >= SLOWEST_ANSWER_MS) retries.delete(page);
  retries.set(key, { at: now, failure: error && markOf(error), until: Infinity, answered: false });
}

/** Whether an error on the page may still be the retry's answer. */
function isOut(last: Retry): boolean {
  return !last.answered && (last.until === Infinity || Date.now() - last.at < SLOWEST_ANSWER_MS);
}

/**
 * Whether this is the failure the last quiet retry was for, come back as its answer or within the
 * minute, which Sentry has already been sent.
 */
export function isRepeatFailure(key: string, error: Failure): boolean {
  const last = retries.get(key);
  return last !== undefined && (isOut(last) || !quietRetryDue(key)) && isSame(last.failure, markOf(error));
}

/** The screen that asked has gone, or has its answer. */
function close(last: Retry) {
  if (last.until !== Infinity) return;
  last.until = Date.now() + GIVE_UP_AFTER_MS;
  takeNote();
}

/** What a screen makes of its error, decided once, so one being read neither changes nor goes blank. */
function decide(key: string, error: Failure, skip: boolean) {
  const last = retries.get(key);
  // Once the screen that asked has gone, the page may have come back and failed again since. So
  // any error may be the answer and starts no retry, but only the same failure, soon, is sure to be.
  const answers = last !== undefined && isOut(last);
  const tried =
    last !== undefined &&
    (last.until === Infinity || (Date.now() < last.until && isSame(last.failure, markOf(error))));
  const before = answers && tried ? last.shown : undefined;
  // A failed load has a digest (the server's) or is code that didn't download. Anything else broke
  // while drawing, and would again.
  const failedLoad = Boolean(error?.digest) || errorKindOf(error) === "chunk_load";
  return {
    error,
    // Not once this failure has been tried: no retry would be made, and the page would stay empty.
    waiting: !skip && !unanswered && !answers && !tried && failedLoad && quietRetryDue(key),
    tried,
    answers,
    repeat: isRepeatFailure(key, error),
    showing: before?.showing ?? {},
    said: before?.says,
  };
}

/**
 * `waiting`: show an empty page, because a retry is about to be made or hasn't answered.
 * `tried`: the screen may say that Orbit tried twice.
 * `repeat`: the failure has been sent to Sentry already.
 * `late`: the answer came after the screen, which already says this, so it is no news.
 * `showing`: the same object for as long as it is that one screen, late answer included.
 *
 * `key` is the page's path, without the boundary's name: a retry's answer can come up in another
 * boundary. `skip` is for a failure that trying again in a second can't help (offline, an outage),
 * and for when a reload would end something. `says` is what the screen says. `connected` is asked
 * just before the retry, which without a connection would end in the browser's own error page.
 */
export function useQuietRetry(
  error: Failure,
  retry: () => void,
  {
    key,
    skip,
    says = "",
    connected,
  }: { key: string; skip: boolean; says?: string; connected?: () => Promise<boolean> }
): { waiting: boolean; tried: boolean; repeat: boolean; late: boolean; showing: object } {
  const [seen, setSeen] = useState(() => decide(key, error, skip));
  let now = seen;
  if (seen.error !== error) now = decide(key, error, skip);
  else if (seen.waiting && skip) now = { ...seen, waiting: false };
  if (now !== seen) setSeen(now);
  const { waiting, tried, answers, repeat, showing, said } = now;

  const giveUp = useEffectEvent(() => setSeen((s) => ({ ...s, waiting: false })));
  const isConnected = useEffectEvent(async () => !connected || (await connected()));
  const tryAgain = useEffectEvent(() => {
    // React stops the effects of a page it hides and starts them again when it is shown.
    if (tried) return;
    if (skip || !leaveNote(key, error)) return giveUp();
    // Marked now and not when the timer is set: React runs effects twice in development, and the
    // first run would use up the turn.
    markQuietRetry(key, Date.now(), error);
    setSeen((s) => ({ ...s, tried: true }));
    retry();
  });

  // A layout effect, so that leaving the page stops it at once and not a moment later.
  useLayoutEffect(() => {
    if (!waiting) return;
    let over = false;
    const soon = setTimeout(() => {
      void isConnected().then((there) => {
        if (over) return;
        if (there) tryAgain();
        else giveUp();
      });
    }, RETRY_AFTER_MS);
    const late = setTimeout(() => {
      over = true;
      giveUp();
    }, GIVE_UP_AFTER_MS);
    return () => {
      over = true;
      clearTimeout(soon);
      clearTimeout(late);
    };
  }, [waiting, error]);

  // Next takes this screen down for the retry's result, which can be a loading skeleton with the
  // error still to come.
  useEffect(
    () => () => {
      const last = retries.get(key);
      if (last) close(last);
    },
    [key]
  );

  useEffect(() => {
    const last = retries.get(key);
    if (waiting || !last || last.answered) return;
    if (answers) {
      close(last);
      last.answered = true;
    } else if (last.until === Infinity) last.shown = { showing, says };
  }, [waiting, answers, showing, says, key]);

  return { waiting, tried, repeat, late: said !== undefined && said === says, showing };
}
