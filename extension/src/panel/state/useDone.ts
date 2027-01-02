import { useEffect, useRef, useState } from "react";
import type { ReminderCompletion } from "@contract";
import { ApiError, tick, type OrbitApi } from "@/lib/api";

/** What just happened, in words, and whether it is what was asked for. */
export type Said = { text: string; worked: boolean };

/** Marking reminders done. App holds it, for Home and the known-contact view alike. */
export type Done = {
  complete: (reminderId: string) => Promise<void>;
  /** One is being marked done, or taken back. */
  busy: boolean;
  /** Marked done here since `askedAt`, so an answer asked for then may still list it. */
  finishedSince: (reminderId: string, askedAt: number) => boolean;
  said: Said | null;
  undo: (() => void) | null;
  /** Goes up whenever a reminder changed, so a list on screen knows to load again. */
  changes: number;
};

/** The server explains what a plan doesn't include better than we can. */
export const why = (error: unknown, otherwise: string) =>
  error instanceof ApiError && error.code === "payment_required" ? error.message : otherwise;

/** How long "Marked done" and its Undo stay up. */
const UNDO_MS = 5000;

/**
 * Marking a reminder done, on Home or beside the person, and taking that back.
 *
 * It lives above both views because reading the page again takes them off the
 * screen for a moment. The Undo must not go with them, nor must the block on a
 * second press: that one's answer can lack what the first one's Undo needs.
 *
 * `where` is who is signed in and the contact on screen, or Home. What is said about a
 * Done is said only where it was pressed: beside anyone else it would read as theirs.
 */
export function useDone(api: OrbitApi, where: string, onChanged: () => void): Done {
  const [busy, setBusy] = useState(false);
  const [changes, setChanges] = useState(0);
  // When each one was marked done, for as long as the panel is open: reading back can be slow,
  // or fail. It hides a reminder only from answers asked for before that. A later one that
  // lists it is right, since a reminder reopened in the app keeps its id.
  const [finished, setFinished] = useState<ReadonlyMap<string, number>>(new Map());
  const [last, setLast] = useState<
    (Said & { where: string; completion?: ReminderCompletion | null }) | null
  >(null);

  useEffect(() => {
    if (!last) return;
    const timer = window.setTimeout(() => setLast(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [last]);

  // The panel can move on before an answer comes, and what needs reading again is what it shows then.
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const changed = () => {
    setChanges((n) => n + 1);
    onChangedRef.current();
  };

  const complete = async (id: string) => {
    // The buttons only say so (`aria-disabled`): Chrome takes the focus off a disabled one for
    // good, and one that failed is there to be pressed again.
    if (busy) return;
    setBusy(true);
    try {
      const { completion } = await api.reminder({ action: "complete", reminderId: id });
      const at = tick(); // before anything below asks again
      setFinished((ids) => new Map(ids).set(id, at));
      setLast({ text: "Marked done", worked: true, where, completion });
      changed();
    } catch (error) {
      setLast({ text: why(error, "Couldn't mark that done"), worked: false, where });
      // It was removed in Orbit since, so what is on screen is out of date.
      if (error instanceof ApiError && error.code === "not_found") changed();
    } finally {
      setBusy(false);
    }
  };

  const undo = async (completion: ReminderCompletion) => {
    setBusy(true);
    setLast(null);
    try {
      const { restored } = await api.reminder({ action: "reopen", completion });
      if (restored) setFinished((ids) => new Map([...ids].filter(([id]) => id !== completion.reminderId)));
      else setLast({ text: "That reminder has changed since, so it stays done", worked: false, where });
      changed();
    } catch (error) {
      // Still done, so the Undo is offered again.
      setLast({ text: why(error, "Couldn't undo that"), worked: false, where, completion });
    } finally {
      setBusy(false);
    }
  };

  const here = last?.where === where ? last : null;
  const completion = here?.completion;
  return {
    complete,
    busy,
    finishedSince: (id, askedAt) => (finished.get(id) ?? 0) > askedAt,
    said: here,
    undo: completion ? () => void undo(completion) : null,
    changes,
  };
}
