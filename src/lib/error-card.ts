/**
 * What an error card says, which button it has, and what a press does. No React, so the
 * pop-up, the bell, the whole-page screen and checkout all decide the same way.
 *
 * It ships with every page, so it imports nothing heavy and nothing from the server.
 *
 * The rule: if the person can fix it, the button is the fix; if it may work next time, Try
 * again; otherwise Tell Jason.
 */
import { downloaded } from "@/lib/async";
import { isOffline } from "@/lib/connectivity-store";
import { takeRef, takeThrown } from "@/lib/error-ref";
import {
  DATABASE_OUTAGE_MESSAGE,
  OFFLINE_MESSAGE,
  TIMEOUT_MESSAGE,
  aiFixFor,
  friendlyError,
  splitReference,
  splitWords,
} from "@/lib/errors";
import type { tellJason } from "@/lib/tell-jason";

export type Problem = {
  words: string;
  /** The same words without the name, file or address in them: what is saved of an error like that. */
  record?: string;
  /** The caller's own second line. When given, `words` is not split. */
  detail?: string;
  ref?: string | null;
  /**
   * What was thrown, for an admin's Details, null for nothing. Left out, it is what `friendlyError`
   * held for these words, if anything. Never sent.
   */
  thrown?: string | null;
  /** The caller's own button. */
  fix?: { label: string; onPress: (event?: unknown) => void };
  /** Do it again: resolves when it worked, rejects when it didn't. */
  retry?: () => Promise<void>;
  /** false: never offer Tell Jason. */
  report?: boolean;
};

export type CardButton =
  | { kind: "fix"; label: string; href?: string }
  | { kind: "retry"; label: string }
  | { kind: "tell"; label: string };

export type CardView = {
  phase: "shown" | "trying" | "still" | "sending" | "sent" | "unsent" | "done";
  title: string;
  detail: string | null;
  button: CardButton | null;
};

export type ErrorCard = {
  /** What the card is about now, with any code off its words: a retry can change it. */
  readonly problem: Problem;
  /** The same object until something changes, so `useSyncExternalStore` can read it. */
  view(): CardView;
  subscribe(listener: () => void): () => void;
  /** Ignored while trying or sending. */
  press(event?: unknown): Promise<void>;
  /**
   * Send it to Jason whatever button is up. For a card made because Tell Jason was pressed
   * somewhere else: made with no connection, it has no button of its own.
   */
  tell(): Promise<void>;
};

const TRY_AGAIN: CardButton = { kind: "retry", label: "Try again" };
const TELL_JASON: CardButton = { kind: "tell", label: "Tell Jason" };
const AI_FIXES = {
  "ai-settings": { kind: "fix", label: "Open AI settings", href: "/settings#settings-ai" },
  plan: { kind: "fix", label: "See plans and credits", href: "/settings#settings-plan" },
} as const satisfies Record<string, CardButton>;

/** A second line that adds nothing beside a button saying the same. */
const ONLY_TRY_AGAIN = /^(please )?try (that |it )?again( in a (moment|minute|little while))?\??$/i;
/** Beside any other button, or none, this is a question with nothing to press for it. */
const BARE_TRY_AGAIN = /^(please )?try (that |it )?again\??$/i;
const MAY_WORK = "It may work if you try again";

/** Takes a stored "(ref …)" off both lines, so it is never shown or sent as text. */
function withoutCode(problem: Problem): Problem {
  const words = splitReference(problem.words);
  const detail = problem.detail === undefined ? undefined : splitReference(problem.detail);
  return {
    ...problem,
    words: words.message,
    detail: detail?.message,
    ref: problem.ref || words.ref || detail?.ref || null,
  };
}

/** Decided as the button would come up. One that is up already stays, and says it didn't send. */
const tellButton = ({ report }: Problem) => (report === false || isOffline() ? null : TELL_JASON);

function firstButton(problem: Problem): CardButton | null {
  const { words, fix, retry } = problem;
  if (fix) return { kind: "fix", label: fix.label };
  // Nothing could be sent or saved, so there is nothing to press.
  if (words === OFFLINE_MESSAGE || words === DATABASE_OUTAGE_MESSAGE) return null;
  const aiFix = aiFixFor(words);
  if (aiFix) return AI_FIXES[aiFix];
  if (retry) return TRY_AGAIN;
  return tellButton(problem);
}

/**
 * Whether a failure kept with a capture is drawn as a card: it has a fix of its own, or a code for
 * Tell Jason. What the person can fix is kept without its code, so the code alone doesn't tell.
 */
export const isCard = (words: string, ref: string | null) => Boolean(ref || aiFixFor(words));

/** The two lines as the caller wrote them. */
function writtenLines({ words, detail }: Problem): Pick<CardView, "title" | "detail"> {
  const lines = detail === undefined ? splitWords(words) : { title: words, detail };
  return { title: lines.title, detail: lines.detail || null };
}

const asShown = (detail: string | null) => (detail && BARE_TRY_AGAIN.test(detail) ? MAY_WORK : detail);

/**
 * What went wrong in two lines, whatever the card is saying by now. For a place with no Try
 * again button. What is sent to Jason stays as written.
 */
export function ownLines(problem: Problem): Pick<CardView, "title" | "detail"> {
  const { title, detail } = writtenLines(problem);
  return { title, detail: asShown(detail) };
}

function firstView(problem: Problem): CardView {
  const lines = writtenLines(problem);
  const button = firstButton(problem);
  const repeatsButton = button?.kind === "retry" && ONLY_TRY_AGAIN.test(lines.detail ?? "");
  const detail = repeatsButton ? null : button?.kind === "retry" ? lines.detail : asShown(lines.detail);
  return { phase: "shown", title: lines.title, detail, button };
}

function stillTitle(title: string): string {
  if (title.startsWith("Couldn’t ")) return `Still couldn’t ${title.slice("Couldn’t ".length)}`;
  const unsaved = title.match(/^(That\b.*) didn’t save$/);
  return unsaved ? `${unsaved[1]} still didn’t save` : "That still didn’t work";
}

/** As a throwing click handler would be: seen by Sentry's global handler, not by the caller. */
function surface(err: unknown) {
  if (typeof globalThis.reportError === "function") globalThis.reportError(err);
  // An error, not a warning, where there is no handler to hand it to.
  // eslint-disable-next-line no-console
  else console.error(err);
}

/** The words with the caller's own second line, for whoever reads them without the card. */
export const allWords = ({ words, detail }: Problem) => (detail ? `${words} — ${detail}` : words);

/** Its code is downloaded at the press, because most cards never need it. No download, no send. */
const sendToJason: typeof tellJason = async (problem) => {
  try {
    const { tellJason } = await downloaded(import("@/lib/tell-jason"));
    return await tellJason(problem);
  } catch {
    return { sent: false, message: null };
  }
};

export function createErrorCard(problem: Problem, send: typeof tellJason = sendToJason): ErrorCard {
  // What the card is about now. A retry can fail a different way, which replaces it.
  let subject = withoutCode({
    ...problem,
    thrown: problem.thrown === undefined ? takeThrown(problem.words) : problem.thrown,
  });
  let view = firstView(subject);
  const listeners = new Set<() => void>();

  function show(next: CardView) {
    view = next;
    for (const listener of listeners) listener();
  }

  async function tryAgain(retry: () => Promise<void>) {
    show({ ...view, phase: "trying" });
    try {
      await retry();
    } catch (err) {
      showSecondFailure(err);
      return;
    }
    show({ ...view, phase: "done", button: null });
  }

  function showSecondFailure(err: unknown) {
    const said = friendlyError(err, subject.words);
    // Off before comparing, or the same failure with a code on it reads as a new one.
    const { message: words, ref: stored } = splitReference(said);
    const ref = takeRef(said) || stored;
    const thrown = takeThrown(said);

    if (words !== subject.words && words !== TIMEOUT_MESSAGE) {
      // No retry and none of the first failure's own lines: this is news of its own.
      subject = { words, ref, thrown, report: subject.report };
      show(firstView(subject));
      return;
    }

    // With no new code the first one stays: it still points at the same action.
    subject = { ...subject, ref: ref || subject.ref, thrown };
    const button = tellButton(subject);
    show({
      phase: "still",
      title: stillTitle(view.title),
      // Only promised when there is a button to tell him with.
      detail: button ? "Jason can look into it" : null,
      button,
    });
  }

  async function tell() {
    show({ ...view, phase: "sending" });
    const { ref = null } = subject;
    const result = await send({ words: allWords(subject), ref });
    show(
      result.sent
        ? {
            phase: "sent",
            title: "Jason knows",
            // Without a code all he gets is what the person saw.
            detail: ref
              ? "He’ll see what went wrong, so there’s nothing to explain"
              : "He’ll see this message and the page you were on",
            button: null,
          }
        : {
            phase: "unsent",
            title: "That didn’t send",
            detail: result.message ?? "Try again in a moment",
            button: TELL_JASON,
          }
    );
  }

  return {
    get problem() {
      return subject;
    },
    view: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async press(event) {
      if (view.phase === "trying" || view.phase === "sending") return;
      // A card with nothing left to do (sent, done, offline) has no button to press.
      const kind = view.button?.kind;
      if (kind === "fix") {
        try {
          subject.fix?.onPress(event);
        } catch (err) {
          surface(err);
        }
      } else if (kind === "retry" && subject.retry) await tryAgain(subject.retry);
      else if (kind === "tell") await tell();
    },
    tell,
  };
}
