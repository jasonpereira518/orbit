"use client";

import { isFeedbackAvailable, reportProblem } from "@/lib/feedback-events";
import type { ReactNode } from "react";
import {
  toast as sonnerToast,
  type Action,
  type ExternalToast,
} from "sonner";
import { ErrorCardBody } from "@/components/ui/error-card";
import { ExpandableMessage, needsSeeMore } from "@/components/ui/expandable-message";
import { ExpandableText } from "@/components/ui/expandable-text";
import { keepNotification } from "@/lib/kept-notifications";
import { createErrorCard, type CardView, type Problem } from "@/lib/error-card";
import { takeRef } from "@/lib/error-ref";
import { OFFLINE_MESSAGE, friendlyError } from "@/lib/errors";
import { isOffline, reportRequestError, reportRequestOk } from "@/lib/connectivity-store";
import { canQueueOffline, queueOfflineAction } from "@/lib/offline-queue-store";
import type { OfflineIntent } from "@/lib/offline-queue";

/** Said when a change is held for later instead of sent. */
export const QUEUED_OFFLINE_COPY = "You’re offline — this will sync when you reconnect";

function maybeExpandable(message: ReactNode, onLayoutChange?: () => void) {
  if (typeof message !== "string" || !needsSeeMore(message)) return message;
  return <ExpandableMessage message={message} onLayoutChange={onLayoutChange} />;
}

/**
 * Give a long description a "See more" instead of just cutting it off.
 *
 * The title has had an expander for a while; the description was clamped at
 * three lines with an ellipsis and no way past it, so anything a caller put
 * beyond that was simply unreadable. `ExpandableText` measures rather than
 * counting characters, so the control only appears when the text genuinely
 * overflows — a three-line description shows no button at all.
 *
 * Expanded it is still capped: the content column in `ui/sonner.tsx` has a
 * max height and scrolls, which is what stops a stack trace turning the toast
 * into a full-height panel. The clamp lives here rather than on
 * `classNames.description`, because a clamp on the wrapper would keep cutting
 * at three lines no matter what this expanded to.
 */
function maybeExpandableDescription(
  data?: ExternalToast,
  onLayoutChange?: () => void
): ExternalToast | undefined {
  if (!data || typeof data.description !== "string") return data;
  return {
    ...data,
    description: (
      <ExpandableText
        text={data.description}
        lines={3}
        // `classNames.description` sizes the wrapper; this matches it on the
        // paragraph, which `ExpandableText` otherwise renders at `text-sm`.
        className="text-[13px] leading-5 text-muted-foreground"
        buttonClassName="orbit-toast-expander"
        onLayoutChange={onLayoutChange}
      />
    ),
  };
}

type Send = (title: ReactNode, data?: ExternalToast) => string | number;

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
/**
 * The shortest a toast with a button stays up. Sonner's 4s default is enough to read a
 * confirmation, not to reach its Undo by keyboard (Alt+T, then Tab) or screen reader, and
 * hover-to-pause helps neither (WCAG 2.2.1). A caller's own `duration` still wins.
 */
const ACTION_TOAST_MS = 10_000;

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
 * holds what you did NOT deal with. Both exits count: a timeout is the case the
 * user asked for, and a deliberate dismiss still deserves the safety net,
 * because a swipe is easy to do by accident and an error has nowhere else to go.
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
  const record = (toastId: string | number) => {
    const entry = kept();
    if (entry) keepNotification({ id: String(toastId), ...entry });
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
      record(t.id);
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
    const rest = d?.id !== undefined && callOff.has(d.id) ? takeOver(d.id, stripKeep(d)) : stripKeep(d);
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
 * Sonner takes 200ms to let a closed toast go, and one sent again under its id before then goes
 * with it.
 */
const AFTER_EXIT_MS = 300;
/** Only one card about the connection is ever up, so it has an id of its own. */
const OFFLINE_ID = "orbit-offline";

const isBusy = (phase: CardView["phase"]) => phase === "trying" || phase === "sending";
/** There is something here the person has not dealt with. */
const isOpen = (phase: CardView["phase"]) => !isBusy(phase) && phase !== "sent" && phase !== "done";

/**
 * Calls off the card under each id. A press can outlast its card, so a card that was replaced,
 * or taken down by code, has to be told not to show what came of it.
 */
const callOff = new Map<string | number, () => void>();

/**
 * Another kind of toast is taking a card's id. Sonner would lay it over the card and keep what
 * it doesn't name, down to a busy card's endless duration.
 */
function takeOver(id: string | number, data: ExternalToast | undefined): ExternalToast {
  callOff.get(id)?.();
  callOff.delete(id);
  return { duration: undefined, className: undefined, onAutoClose: undefined, onDismiss: undefined, ...data };
}

/**
 * Take a toast down from code. A card taken down this way is finished, unlike one the person
 * closed: sonner reports both the same way, and waits a frame first, so it is noted here.
 */
function dismiss(id?: string | number): string | number | undefined {
  for (const [key, off] of callOff) {
    if (id !== undefined && key !== id) continue;
    off();
    callOff.delete(key);
  }
  return sonnerToast.dismiss(id);
}

/**
 * Put an error card on screen, and keep the toast around it in step: sonner's timer restarts
 * only when the duration changes, and it measures again only when it is sent the card again.
 */
function showCard(problem: Problem, { keep, ...data }: OrbitToastData): string | number {
  if (problem.words === OFFLINE_MESSAGE && data.id !== OFFLINE_ID) {
    // It can't have the id it was given, so whatever that id was showing is cleared.
    if (data.id !== undefined) dismiss(data.id);
    return showCard(problem, { ...data, keep, id: OFFLINE_ID });
  }

  const card = createErrorCard(problem);
  let id = data.id;
  let up = false;
  let calledOff = false;
  const off = () => {
    calledOff = true;
  };
  if (id !== undefined) callOff.get(id)?.();

  const close = () => {
    if (id !== undefined) dismiss(id);
  };
  const remeasure = () => {
    // Sonner lets go a frame after it is asked to, and a toast sent again in that frame stays.
    if (up && !calledOff) draw();
  };
  const left = (then: ExternalToast["onDismiss"]): ExternalToast["onDismiss"] => (t) => {
    up = false;
    // Kept while something is running: it may yet bring the card back.
    if (!isBusy(card.view().phase)) callOff.delete(t.id);
    then?.(t);
  };

  const kept = (): Kept | null => {
    const { phase, title, detail, button } = card.view();
    if (keep === false || !up || calledOff || !isOpen(phase)) return null;
    const { words, fix, report } = card.problem;
    const canTell = button !== null && report !== false && isFeedbackAvailable();
    return {
      // Not the toast's id: the offline card always has the same one, and the bell keeps the
      // first entry it is given under an id.
      id: `${id}-${Date.now()}`,
      tone: "error",
      title,
      description: detail ?? undefined,
      actionLabel: fix ? fix.label : canTell ? "Tell Jason" : undefined,
      onAction: fix ? () => fix.onPress() : canTell ? () => reportProblem(words) : undefined,
    };
  };

  function draw(): string | number {
    const { phase } = card.view();
    up = true;
    // Sonner lays this over what the id was last given, so what has to go is named: the class
    // that flies to the bell, and a description or action, which are in the card.
    const options = {
      ...data,
      className: data.className,
      onAutoClose: left(data.onAutoClose),
      onDismiss: left(data.onDismiss),
    };
    id = withKeep(kept, options, (d) =>
      sonnerToast.error(<ErrorCardBody card={card} onLayoutChange={remeasure} onClose={close} />, {
        ...d,
        id,
        description: undefined,
        action: undefined,
        duration: isBusy(phase) ? Infinity : phase === "sent" ? SENT_MS : (data.duration ?? ERROR_MS),
      })
    );
    callOff.set(id, off);
    return id;
  }

  card.subscribe(() => {
    if (calledOff) return;
    const { phase } = card.view();
    if (phase === "done") close();
    // Trying again found the connection gone, and that has one card for everything.
    else if (card.problem.words === OFFLINE_MESSAGE && id !== OFFLINE_ID) showCard(card.problem, { ...data, keep, id });
    else if (up) draw();
    // They closed it while this ran. Bad news still has to reach them; good news can go unsaid.
    else if (isOpen(phase)) {
      setTimeout(() => {
        if (!calledOff) draw();
      }, AFTER_EXIT_MS);
    }
  });

  return draw();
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
  { report, ref, retry, ...data }: OrbitErrorData = {}
): string | number {
  const { description, action } = data;
  const fix = action ? ownButton(action) : undefined;
  if (typeof message !== "string" || (description && typeof description !== "string") || fix === null) {
    return plain("error", message, { ...data, duration: data.duration ?? ERROR_MS });
  }
  const problem: Problem = {
    words: message,
    detail: description ? (description as string) : undefined,
    ref: ref === undefined ? takeRef(message) : ref,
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
   * A failure an action returned. Its code is passed even when there is none, or it would pick
   * up one held for a thrown error with the same words.
   */
  failure: (result: { error: string; ref?: string | null }, data?: OrbitErrorData) =>
    showError(result.error, { ...data, ref: result.ref ?? null }),
  dismiss,
  message: (message: string | ReactNode, data?: OrbitToastData) => plain("message", message, data),
  warning: (message: string | ReactNode, data?: OrbitToastData) => plain("warning", message, data),
  success: (message: string | ReactNode, data?: OrbitToastData) => plain("success", message, data),
  info: (message: string | ReactNode, data?: OrbitToastData) => plain("info", message, data),
};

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
  /** Re-read whatever the action changed. Called after the action and after an Undo. */
  refresh?: () => unknown;
  /** Return the inverse for this result, or nothing to offer no Undo. */
  undo?: (result: T) => (() => Promise<unknown>) | null | undefined;
  undone?: string;
  /**
   * The same change as a replayable intent (see `offline-queue.ts`). When given, a click
   * made offline — or one whose request dies on the network — is queued and sent on
   * reconnect instead of failing. Only for changes that are safe to send twice.
   */
  offline?: OfflineIntent;
}): Promise<T | undefined> {
  const queue = () => {
    if (!opts.offline || !queueOfflineAction(opts.offline)) return false;
    // No Undo: the change has not happened yet, and there is nothing to invert.
    toast.message(QUEUED_OFFLINE_COPY, { keep: false });
    return true;
  };

  if (opts.offline && canQueueOffline() && isOffline()) {
    queue();
    return undefined;
  }

  let result: T;
  try {
    result = await opts.run();
    reportRequestOk();
  } catch (err) {
    if (reportRequestError(err) && queue()) return undefined;
    toast.error(friendlyError(err, opts.failure));
    return undefined;
  }

  const message =
    typeof opts.success === "function" ? opts.success(result) : opts.success;
  const inverse = opts.undo?.(result);

  if (inverse) {
    toast.success(message, {
      keep: false,
      action: {
        label: "Undo",
        onClick: () => {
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
  return result;
}
