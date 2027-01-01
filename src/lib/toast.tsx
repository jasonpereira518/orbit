"use client";

import { isFeedbackAvailable } from "@/lib/feedback-events";
import type { ReactNode } from "react";
import { Bell, PenLine } from "lucide-react";
import {
  toast as sonnerToast,
  type Action,
  type ExternalToast,
} from "sonner";
import { errorCardContent, maybeExpandable, maybeExpandableDescription } from "@/components/ui/toast-content";
import { keepNotification } from "@/lib/kept-notifications";
import { createErrorCard, ownLines, type CardView, type ErrorCard, type Problem } from "@/lib/error-card";
import { takeRef } from "@/lib/error-ref";
import { OFFLINE_MESSAGE, friendlyError, isUserFacingError } from "@/lib/errors";
import { isOffline, onReconnect, reportRequestError, reportRequestOk } from "@/lib/connectivity-store";
import { canQueueOffline, queueOfflineAction } from "@/lib/offline-queue-store";
import type { OfflineIntent } from "@/lib/offline-queue";

/** Said when a change is held for later instead of sent. */
export const QUEUED_OFFLINE_COPY = "You’re offline — this will sync when you reconnect";

type Send = (title: ReactNode, data?: ExternalToast) => string | number;

/**
 * The shortest a toast with a button stays up. Sonner's 4s default is enough to read a
 * confirmation, not to reach its Undo by keyboard (Alt+T, then Tab) or screen reader, and
 * hover-to-pause helps neither (WCAG 2.2.1). A caller's own `duration` still wins.
 */
const ACTION_TOAST_MS = 10_000;

/**
 * Show a toast whose expanders can grow it, and keep sonner's measurement honest.
 *
 * Sonner measures a toast's height once and re-measures only when its `title` or
 * `description` changes identity — it has no ResizeObserver. While the stack is hovered
 * it then locks every toast to that measurement (`height: var(--initial-height)`). And
 * you have to hover a toast to reach its See more. So clicking it expanded the text
 * inside a box that stayed the old height, and the text spilled out of the bottom.
 *
 * The fix is sonner's own supported way to change a live toast: call it again with the
 * same id. Fresh title and description elements are new identities, which is exactly
 * what triggers the re-measure — and the same component types in the same place, so
 * React keeps each expander's open/closed state across the re-issue. Sonner applies the
 * update in a `setTimeout`, after the expansion has already rendered, so the height it
 * measures is the expanded one, and the stack offsets update with it.
 */
function send(
  sendFn: Send,
  message: string | ReactNode,
  data: ExternalToast | undefined
): string | number {
  if (data?.action && data.duration === undefined) {
    data = { ...data, duration: ACTION_TOAST_MS };
  }
  // The id is only known once sonner returns it, but `remeasure` has to exist before
  // that — it is handed to the elements being sent. Hence a holder, not a `let`.
  const sent: { id?: string | number } = {};
  const remeasure = () => {
    if (sent.id === undefined) return;
    sendFn(maybeExpandable(message, remeasure), {
      ...maybeExpandableDescription(data, remeasure),
      id: sent.id,
    });
  };
  sent.id = sendFn(
    maybeExpandable(message, remeasure),
    maybeExpandableDescription(data, remeasure)
  );
  return sent.id;
}

/**
 * `keep: false` opts a toast out of the notification center.
 *
 * For toasts that are their own point — the variant previews behind Settings'
 * "Send test notification" — where being filed under Missed would be reporting
 * a failure that never happened. Everything else keeps the default, so a real
 * error is never dropped by forgetting a flag.
 */
export type OrbitToastData = ExternalToast & { keep?: boolean };

/** What an error can also say about itself. None of it reaches sonner. */
export type OrbitErrorData = OrbitToastData & {
  /** false: never offer Tell Jason. */
  report?: boolean;
  /**
   * The code behind the words, null for none. Left out, it is the one `friendlyError` held for
   * these words, if any.
   */
  ref?: string | null;
  /** What was thrown (`Problem.thrown`). Null and left out are as for `ref`. */
  thrown?: string | null;
  /** The words without the name, file or address in them, which is how they are saved. */
  record?: string;
  /**
   * Do it again: resolves when it worked, rejects when it didn't. Only for something that is
   * safe to do twice.
   */
  retry?: () => Promise<void>;
};

/** Sonner never sees `keep` — it is ours, and it is not a toast option. */
function stripKeep(data?: OrbitToastData): ExternalToast | undefined {
  if (!data) return data;
  const { keep: _keep, ...rest } = data;
  return rest;
}

/**
 * Toasts worth keeping after they leave the screen: anything that failed, and
 * anything that offered an action. See `lib/kept-notifications.ts` for why those
 * two and nothing else.
 *
 * Recorded when the toast goes away rather than when it appears, so the panel
 * holds what you did NOT deal with. An error counts only when it left by itself:
 * closing it says it was seen. One with an action counts either way, because a
 * swipe is easy to do by accident.
 */
function withKeep(
  /** What the bell would say, asked again as the toast leaves: null once it is dealt with. */
  kept: () => Kept | null,
  data: ExternalToast | undefined,
  fire: (data: ExternalToast) => string | number
): string | number {
  if (!kept()) return fire({ ...data });

  // The id comes from the toast sonner hands back to the callback rather than
  // from the `fire()` return value, so nothing has to be declared before it is
  // assigned just to be visible in here.
  const record = (toastId: string | number, byHand = false) => {
    const entry = kept();
    if (!entry || (byHand && entry.tone === "error")) return;
    keepNotification({ id: String(toastId), ...entry });
  };

  return fire({
    ...data,
    // `orbit-toast-kept` is what makes the exit fly toward the bell instead of
    // sliding straight out — see globals.css.
    className: [data?.className, "orbit-toast-kept"].filter(Boolean).join(" "),
    // Chained, never replaced: a caller's own handler has to keep working.
    onAutoClose: (t) => {
      record(t.id);
      data?.onAutoClose?.(t);
    },
    onDismiss: (t) => {
      record(t.id, true);
      data?.onDismiss?.(t);
    },
  });
}

type Kept = {
  /** The toast's own id, unless it can come up more than once under the same one. */
  id?: string;
  tone: "error" | "action";
  title: string;
  description?: string;
  actionLabel?: string;
  href?: string;
  onAction?: () => void;
};

function keptFrom(
  tone: Kept["tone"],
  message: string | ReactNode,
  data: ExternalToast | undefined
): Kept | null {
  // Only a plain string can be stored. Every current call site passes one; a
  // ReactNode message would have to be re-rendered from data we do not have.
  if (typeof message !== "string" || !message) return null;
  const action =
    data?.action && typeof data.action === "object" && "label" in data.action
      ? (data.action as { label: ReactNode; onClick: () => void })
      : null;
  return {
    tone,
    title: message,
    description: typeof data?.description === "string" ? data.description : undefined,
    actionLabel: action && typeof action.label === "string" ? action.label : undefined,
    onAction: action ? () => action.onClick() : undefined,
  };
}

/**
 * One toast per message, however many times it is asked for.
 *
 * Identical toasts stacking up is never what anyone meant: the same save fired from two
 * places (a child and the parent that handles its callback), a handler run twice by a double
 * click, or an effect React's dev StrictMode runs twice (the OAuth "X connected" toasts).
 * Rather than hunt each caller, the helpers below key a toast by its variant, title and
 * description; asking again while that toast is still on screen updates it in place (a
 * sonner call with the same `id`) instead of adding a second copy.
 *
 * Left alone, because their content is not the whole identity: a toast with its own action
 * (each Undo carries a different callback, and two "Marked done" rows are two undos), one
 * that already names its `id` (the import watcher updates its own), and a non-string
 * message, which has no stable key.
 */
const onScreen = new Map<string, string | number>();
const ONSCREEN_MAX = 50;

function deduped(
  variant: string,
  message: string | ReactNode,
  data: OrbitToastData | undefined,
  fire: (data: OrbitToastData | undefined) => string | number
): string | number {
  if (typeof message !== "string" || data?.action || data?.id !== undefined) return fire(data);
  const key = `${variant}\u0000${message}\u0000${typeof data?.description === "string" ? data.description : ""}`;
  const prev = onScreen.get(key);
  const live = prev !== undefined && sonnerToast.getToasts().some((t) => t.id === prev);
  const id = fire(live ? { ...data, id: prev } : data);
  onScreen.delete(key);
  onScreen.set(key, id);
  if (onScreen.size > ONSCREEN_MAX) onScreen.delete(onScreen.keys().next().value as string);
  return id;
}

/** The variants differ only in the sonner call they make, and in what the bell keeps. */
function plain(
  variant: "message" | "warning" | "success" | "info" | "error",
  message: string | ReactNode,
  data: OrbitToastData | undefined
): string | number {
  const fn = (t: ReactNode, d?: ExternalToast) => sonnerToast[variant](t, d);
  return deduped(variant, message, data, (d) => {
    const rest = d?.id !== undefined && liveCards.has(d.id) ? takeOver(d.id, stripKeep(d)) : stripKeep(d);
    const isError = variant === "error";
    if (d?.keep === false || !(isError || d?.action)) return send(fn, message, rest);
    return withKeep(() => keptFrom(isError ? "error" : "action", message, d), rest, (dd) =>
      send(fn, message, dd)
    );
  });
}

/** How long an error stays. */
const ERROR_MS = 10_000;
/** How long "Jason knows" stays: there is nothing in it to act on. */
const SENT_MS = 4_000;
/**
 * How long one with its Details open stays: as long as a timer can run. Without a timer, which is
 * what `Infinity` gets, sonner takes the time spent reading off the ten seconds that come after.
 */
const READING_MS = 2 ** 31 - 1;
/**
 * Sonner takes 200ms to let a closed toast go, and one sent again under its id before then goes
 * with it.
 */
const AFTER_EXIT_MS = 300;
/**
 * Only one card about the connection is ever up, so it has an id of its own. A new one each time
 * the last is taken down, or a card sent again too soon would go with it (`AFTER_EXIT_MS`).
 */
let offlineId = "orbit-offline";
let timesBack = 0;

/** The card that says Orbit can't be reached is no longer true. */
function backOnline() {
  const live = liveCards.get(offlineId);
  if (!live || live.reading) return;
  dismiss(offlineId);
  offlineId = `orbit-offline-${++timesBack}`;
}

/** Something was just saved, so Orbit can be reached. */
function gotThrough() {
  reportRequestOk();
  // One that was already on its way says nothing about a connection that has gone since.
  if (!isOffline()) backOnline();
}

const isBusy = (phase: CardView["phase"]) => phase === "trying" || phase === "sending";
/** There is something here the person has not dealt with. */
const isOpen = (phase: CardView["phase"]) => !isBusy(phase) && phase !== "sent" && phase !== "done";

type LiveCard = {
  card: ErrorCard;
  /** False once it was closed by hand, until what it was doing brings it back. */
  up: boolean;
  /** Replaced, or taken down by code. */
  calledOff: boolean;
  /** An admin has its Details open, so it doesn't leave by itself. */
  reading: boolean;
};

/** The cards on screen, and those closed while a press on them was still running. */
const liveCards = new Map<string | number, LiveCard>();

/** A press can outlast its card, so the card has to be told not to show what came of it. */
function callOff(id: string | number) {
  const live = liveCards.get(id);
  if (live) live.calledOff = true;
  liveCards.delete(id);
}

/**
 * Another kind of toast is taking a card's id. Sonner would lay it over the card and keep what
 * it doesn't name, down to a busy card's endless duration.
 */
function takeOver(id: string | number, data: ExternalToast | undefined): ExternalToast {
  callOff(id);
  return { duration: undefined, className: undefined, onAutoClose: undefined, onDismiss: undefined, ...data };
}

/**
 * Take a toast down from code. A card taken down this way is finished, unlike one the person
 * closed: sonner reports both the same way, and waits a frame first, so it is noted here.
 */
function dismiss(id?: string | number): string | number | undefined {
  for (const key of id === undefined ? [...liveCards.keys()] : [id]) callOff(key);
  return sonnerToast.dismiss(id);
}

const sameWords = (a: Problem, b: Problem) => a.words === b.words && a.detail === b.detail;

/**
 * Put an error card on screen, and keep the toast around it in step: sonner's timer restarts
 * only when the duration changes, and it measures again only when it is sent the card again.
 */
function showCard(problem: Problem, { keep, ...data }: OrbitToastData, made?: ErrorCard): string | number {
  if (problem.words === OFFLINE_MESSAGE && data.id !== offlineId) {
    onReconnect(backOnline); // Asking again changes nothing: it is the same listener.
    // It can't have the id it was given, so whatever that id was showing is cleared.
    if (data.id !== undefined) dismiss(data.id);
    // Nor the icon: this card is about the connection, and sonner would keep it for the next failure.
    return showCard(problem, { ...data, keep, id: offlineId, icon: undefined });
  }

  let card = made ?? createErrorCard(problem);
  let id = data.id;
  if (id !== undefined) {
    const before = liveCards.get(id);
    if (before?.up && sameWords(before.card.problem, card.problem)) {
      // Its answer is on the way, or is what the card says now, and a fresh card would lose it.
      // Once that has gone the next one is a new card. A repeat with a button of its own is a
      // newer failure.
      const { phase } = before.card.view();
      if ((isBusy(phase) || phase === "sent") && !problem.retry && !problem.fix) return id;
      // A parent may show the words its child already showed, without the code, what was thrown or
      // what to save. What was thrown now is with the card already: it is handed over only once.
      if (problem.ref === undefined && !card.problem.ref) {
        const { ref, record } = before.card.problem;
        const thrown = card.problem.thrown ?? before.card.problem.thrown;
        card = createErrorCard({ ...problem, ref, record: problem.record ?? record, thrown });
      }
    }
    callOff(id);
  }
  const live: LiveCard = { card, up: false, calledOff: false, reading: false };

  const close = () => {
    if (id !== undefined) dismiss(id);
  };
  const remeasure = () => {
    // Sonner lets go a frame after it is asked to, and a toast sent again in that frame stays.
    if (live.up && !live.calledOff) draw();
  };
  const onDetails = (open: boolean) => {
    live.reading = open;
    remeasure();
  };
  const left = (then: ExternalToast["onDismiss"]): ExternalToast["onDismiss"] => (t) => {
    live.up = live.reading = false;
    // Kept while something is running: it may yet bring the card back.
    if (!isBusy(card.view().phase)) liveCards.delete(t.id);
    then?.(t);
  };

  const kept = (): Kept | null => {
    const view = card.view();
    const { phase, button } = view;
    if (keep === false || !live.up || live.calledOff || !isOpen(phase)) return null;
    // "That didn’t send" is about the report, not about what went wrong.
    const { title, detail } = phase === "unsent" ? ownLines(card.problem) : view;
    const { words, record, detail: own, ref, thrown, fix, report } = card.problem;
    // Orbit's own fix is a page to go to, which the bell can still offer after a reload.
    const link = button?.kind === "fix" && button.href ? button : null;
    const canTell = button !== null && report !== false && isFeedbackAvailable();
    return {
      // Not the toast's id: the offline card always has the same one, and the bell keeps the
      // first entry it is given under an id.
      id: `${id}-${Date.now()}`,
      tone: "error",
      title,
      description: detail ?? undefined,
      actionLabel: fix?.label ?? link?.label ?? (canTell ? "Tell Jason" : undefined),
      href: link?.href,
      // The code stays in this closure: it is sent, never shown or stored. What was thrown isn't
      // even sent.
      onAction: fix
        ? () => fix.onPress()
        : canTell && !link
          ? () => void tellFromBell({ words, record, detail: own, ref, thrown })
          : undefined,
    };
  };

  function draw(): string | number {
    const { phase } = card.view();
    live.up = true;
    // Sonner lays this over what the id was last given, so what has to go is named: the class
    // that flies to the bell, and a description or action, which are in the card.
    const options = {
      ...data,
      className: data.className,
      onAutoClose: left(data.onAutoClose),
      onDismiss: left(data.onDismiss),
    };
    id = withKeep(kept, options, (d) =>
      sonnerToast.error(errorCardContent(card, remeasure, close, onDetails), {
        ...d,
        id,
        description: undefined,
        action: undefined,
        duration: live.reading
          ? READING_MS
          : isBusy(phase)
            ? Infinity
            : phase === "sent"
              ? SENT_MS
              : (data.duration ?? ERROR_MS),
      })
    );
    liveCards.set(id, live);
    return id;
  }

  card.subscribe(() => {
    if (live.calledOff) return;
    const { phase } = card.view();
    if (phase === "done") close();
    // Trying again found the connection gone, and that has one card for everything.
    else if (card.problem.words === OFFLINE_MESSAGE && id !== offlineId) showCard(card.problem, { ...data, keep, id });
    else if (live.up) draw();
    // They closed it while this ran. Bad news still has to reach them; good news can go unsaid.
    else if (isOpen(phase)) {
      setTimeout(() => {
        if (!live.calledOff) draw();
      }, AFTER_EXIT_MS);
    }
  });

  return draw();
}

/** The bell's Tell Jason: it sends, and only a report that didn't go puts a card back up. */
async function tellFromBell(problem: Problem) {
  const card = createErrorCard(problem);
  await card.tell();
  if (card.view().phase === "sent") toast.success("Jason knows");
  // Not kept: it came from the bell, and its row has already been dealt with.
  else showCard(problem, { keep: false }, card);
}

/** A caller's `{ label, onClick }`, or null for an action only sonner can draw. */
function ownButton(action: ExternalToast["action"]): Problem["fix"] | null {
  if (typeof action !== "object" || action === null || !("label" in action)) return null;
  const { label, onClick } = action;
  if (typeof label !== "string") return null;
  return { label, onPress: (event) => onClick(event as Parameters<Action["onClick"]>[0]) };
}

/**
 * An error is a card with one button: the caller's own `action`, or whatever `lib/error-card.ts`
 * picks. Words a card can't draw go to sonner as they are.
 */
function showError(
  message: string | ReactNode,
  { report, ref, thrown, record, retry, ...data }: OrbitErrorData = {}
): string | number {
  const { description, action } = data;
  const fix = action ? ownButton(action) : undefined;
  if (typeof message !== "string" || (description && typeof description !== "string") || fix === null) {
    return plain("error", message, { ...data, duration: data.duration ?? ERROR_MS });
  }
  const problem: Problem = {
    words: message,
    record,
    detail: description ? (description as string) : undefined,
    ref: ref === undefined ? (takeRef(message) ?? undefined) : ref,
    thrown,
    fix,
    retry,
    report,
  };
  // Two reminders can fail with the same words, and one card for both would lose a Try again.
  if (retry) return showCard(problem, data);
  return deduped("error", message, data, (d) => showCard(problem, { ...d }));
}

/** Drop-in toast helpers, with See more for long messages. */
export const toast = {
  ...sonnerToast,
  error: showError,
  /**
   * A failure an action returned. Its code is passed even when there is none, and that nothing was
   * thrown, or it would pick up what is held for a thrown error with the same words.
   */
  failure: (result: { error: string; ref?: string | null; record?: string }, data?: OrbitErrorData) =>
    showError(result.error, { record: result.record, ...data, ref: result.ref ?? null, thrown: null }),
  dismiss,
  message: (message: string | ReactNode, data?: OrbitToastData) => plain("message", message, data),
  warning: (message: string | ReactNode, data?: OrbitToastData) => plain("warning", message, data),
  success: (message: string | ReactNode, data?: OrbitToastData) => plain("success", message, data),
  info: (message: string | ReactNode, data?: OrbitToastData) => plain("info", message, data),
};

type Save = {
  /** What is being changed. None for a change that isn't safe to make twice: it gets no Try again. */
  key?: string;
  icon?: ReactNode;
  failure: string;
  /** `failure` without the name in it (`Problem.record`). */
  record?: string;
  /** Put back what `attempt` showed before it was saved. Not called once a newer save has taken over. */
  onFailure?: () => void;
};

type Running = {
  /** The card it put up, if it failed. */
  card?: string | number;
  /** Something newer may have changed the same thing, so Try again could write over it. */
  overtaken?: boolean;
};

/** The newest save under each key. */
const saves = new Map<string, Running>();

/** Take down the card of the save under this key, whose Try again must no longer write. */
function endSave(key: string) {
  const card = saves.get(key)?.card;
  // Not the offline card. It is every failure's, and sent again this soon it would be lost.
  if (card !== undefined && card !== offlineId) dismiss(card);
  saves.delete(key);
}

/** The reminders a change covers, or "any" when only the server knows which. */
type Reminders = readonly string[] | "any";

const reminderKey = (id: string) => `reminder:${id}`;

/**
 * Something is about to change these reminders, so a Try again left from before must not write
 * over it. `runToastAction` calls this for its own; call it before any other change to when a
 * reminder is due, or whether it is done. A change to a person's follow-up is one: it moves or
 * closes the reminders about them.
 */
export function endReminderSaves(ids: Reminders) {
  if (ids !== "any") return ids.forEach((id) => endSave(reminderKey(id)));
  for (const [key, save] of saves) {
    // A reminder's note has a key of its own, one part longer.
    if (!/^reminder:[^:]+$/.test(key)) continue;
    // One still running, the first time or by Try again, may be another reminder's. So it is still
    // heard from if it fails.
    const again = save.card !== undefined && liveCards.get(save.card)?.card.view().phase === "trying";
    if (save.card === undefined || again) save.overtaken = true;
    else endSave(key);
  }
}

/**
 * Do `attempt`, and put up a card if it fails, which gives null.
 *
 * There is one save per key. A newer one ends the older: its card goes, because Try again there
 * would write old values over new ones, and one still running says and undoes nothing if it fails.
 */
async function trySave<T>(
  { key, icon, failure, record, onFailure }: Save,
  attempt: (mayRepeat: () => boolean) => Promise<T>,
  /** Given what Try again came back with. */
  afterRetry?: (value: T) => void
): Promise<{ value: T } | null> {
  const save: Running = {};
  if (key !== undefined) {
    endSave(key);
    saves.set(key, save);
  }
  const isNewest = () => key === undefined || saves.get(key) === save;
  const mayRepeat = () => isNewest() && !save.overtaken;
  const run = async () => {
    try {
      return await attempt(mayRepeat);
    } catch (err) {
      if (isNewest()) onFailure?.();
      throw err;
    }
  };

  try {
    return { value: await run() };
  } catch (err) {
    if (isNewest()) {
      // Words written for the person would only come back the same.
      const again = key !== undefined && mayRepeat() && !isUserFacingError(err);
      const retry = async () => {
        // A card can still be pressed for the moment it takes to leave.
        if (!isNewest()) return;
        const value = await run();
        afterRetry?.(value);
      };
      const words = friendlyError(err, failure);
      save.card = toast.error(words, {
        icon,
        record: words === failure ? record : undefined,
        retry: again ? retry : undefined,
      });
    }
    return null;
  }
}

/**
 * Save an edit, or something new sent with a key (`lib/save-key.ts`), and offer Try again if it
 * fails. Only for a save that is safe to do twice. Says whether it worked the first time.
 *
 * `save` does everything a save that worked should: its pop-up, the refresh, closing the editor.
 * Try again runs all of it, perhaps long after the person has moved on, so it may only close an
 * editor that is `unchanged` (`lib/edit-draft.ts`).
 */
export async function runEdit(opts: {
  /** `contact:<id>:<what>`: see `trySave`. */
  key: string;
  /** A pencil, unless it is something else that is saved. */
  icon?: ReactNode;
  save: () => Promise<void>;
  /** Shown if `save` throws, as the fallback for `friendlyError`. */
  failure: string;
  /** `failure` without the name in it (`Problem.record`). */
  record?: string;
  /** Put back what `save` showed before it was saved. */
  onFailure?: () => void;
}): Promise<boolean> {
  const save = async () => {
    await opts.save();
    gotThrough();
  };
  return (await trySave({ icon: <PenLine className="size-4" />, ...opts }, save)) !== null;
}

/**
 * Whether an inverse reported that it could not restore — `{ restored: false }`, which
 * the inverses in this PR return when the row changed in the meantime. Anything else
 * (a plain row, nothing at all) counts as restored. `unknown` rather than a declared
 * shape, because some inverses are ordinary actions — moving a reminder back is just
 * `moveReminderToList` — and return whatever they return.
 */
function reportedNotRestored(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    "restored" in result &&
    (result).restored === false
  );
}

/**
 * Run a server action, confirm it with a toast, and offer Undo where the action has a
 * real inverse.
 *
 * This replaces three hand-rolled copies of the same try / toast / refresh helper —
 * `runAction` in the notifications panel, `run` in the suggested-reminders panel, and
 * a bare pair in `reminder-done-snooze` — so the Undo behaviour is decided once.
 *
 * Three things it gets right that the copies could not:
 *
 * - Failure copy goes through `friendlyError`, never `err.message`.
 * - An Undo toast is `keep: false`. Undo is a courtesy for the next few seconds, not
 *   something to file in the notification center — and after a reload its callback
 *   would be gone anyway, leaving a row with a dead button.
 * - When an inverse reports `restored: false` (the row changed in the meantime), it
 *   says so. Announcing "Undone" over a state that was not restored is worse than
 *   offering no Undo at all.
 */
export async function runToastAction<T>(opts: {
  run: () => Promise<T>;
  success: string | ((result: T) => string);
  /** Shown if `run` throws — passed to `friendlyError` as the fallback. */
  failure: string;
  /** `failure` without the name in it (`Problem.record`). */
  record?: string;
  /** Re-read whatever the action changed. Called after the action and after an Undo. */
  refresh?: () => unknown;
  /** Return the inverse for this result, or nothing to offer no Undo. */
  undo?: (result: T) => (() => Promise<unknown>) | null | undefined;
  undone?: string;
  /**
   * The same change as a replayable intent (see `offline-queue.ts`). When given, a click
   * made offline — or one whose request dies on the network — is queued and sent on
   * reconnect instead of failing. Only for changes that are safe to send twice, so any other
   * failure offers Try again.
   */
  offline?: OfflineIntent;
  /**
   * For a new reminder, sent with a key that keeps a second try from making another
   * (`lib/save-key.ts`): what `trySave` knows it by, so a failure offers Try again.
   */
  key?: string;
  /**
   * The reminders this changes, when `offline` doesn't name the one: a Try again left on any of
   * them goes as this starts, and as its Undo does.
   */
  replaces?: Reminders;
  /** Called when Try again works. By then the caller has long been told that it failed. */
  afterRetry?: (result: T) => void;
}): Promise<T | undefined> {
  const { offline, failure, record } = opts;
  const queue = () => {
    if (!offline || !queueOfflineAction(offline)) return false;
    // No Undo: the change has not happened yet, and there is nothing to invert.
    toast.message(QUEUED_OFFLINE_COPY, { keep: false });
    return true;
  };

  /** Null when it was queued: nothing has happened yet. */
  const attempt = async (mayRepeat: () => boolean): Promise<{ result: T } | null> => {
    if (offline && canQueueOffline() && isOffline()) {
      queue();
      return null;
    }
    try {
      const result = await opts.run();
      gotThrough();
      return { result };
    } catch (err) {
      // The queue keeps the last change it is given, which must not be one already replaced.
      if (reportRequestError(err) && mayRepeat() && queue()) return null;
      throw err;
    }
  };

  if (opts.replaces) endReminderSaves(opts.replaces);
  const key = offline ? reminderKey(offline.subject) : opts.key;
  // Only reminders can be queued, or are made here under a key, hence the bell.
  const save = key === undefined ? { failure, record } : { key, icon: <Bell className="size-4" />, failure, record };
  const done = await trySave(save, attempt, (again) => {
    if (!again) return;
    void announce(again.result, opts);
    opts.afterRetry?.(again.result);
  });
  if (!done?.value) return undefined;
  const { result } = done.value;
  await announce(result, opts);
  return result;
}

/** Say that it worked, offer Undo, and refresh. */
async function announce<T>(
  result: T,
  opts: Pick<Parameters<typeof runToastAction<T>>[0], "success" | "refresh" | "undo" | "undone" | "offline" | "replaces">
): Promise<void> {
  const message =
    typeof opts.success === "function" ? opts.success(result) : opts.success;
  const inverse = opts.undo?.(result);

  if (inverse) {
    toast.success(message, {
      keep: false,
      action: {
        label: "Undo",
        onClick: () => {
          endReminderSaves(opts.replaces ?? (opts.offline ? [opts.offline.subject] : []));
          void (async () => {
            try {
              const undone = await inverse();
              if (reportedNotRestored(undone)) {
                toast.message("That’s changed since — nothing to undo", { keep: false });
              } else {
                toast.success(opts.undone ?? "Undone", { keep: false });
              }
              await opts.refresh?.();
            } catch (err) {
              toast.error(friendlyError(err, "Couldn’t undo that — try again?"), {
                keep: false,
              });
            }
          })();
        },
      },
    });
  } else {
    toast.success(message);
  }

  await opts.refresh?.();
}
