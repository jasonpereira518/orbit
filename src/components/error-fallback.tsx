"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { AdminDetails } from "@/components/ui/admin-details";
import { buttonVariants } from "@/components/ui/button";
import { downloaded } from "@/lib/async";
import { getConnectivity, onReconnect, retryConnectionNow, useConnectivity } from "@/lib/connectivity-store";
import { createExternalStore, type ExternalStore } from "@/lib/create-external-store";
import { DATABASE_OUTAGE_SCREEN, isDatabaseOutage, isNetworkError, thrownText } from "@/lib/errors";
import { reportProblem, useFeedbackAvailable } from "@/lib/feedback-events";
import { useQuietRetry } from "@/lib/quiet-retry";
import { cn } from "@/lib/utils";
import { reportClientError } from "@/lib/sentry-lazy";
import { reportErrorShown, sendErrorRead } from "@/lib/client-events";
import type { CardView } from "@/lib/error-card";

// Loaded only when an error screen shows: this boundary is in every page's first load. If the
// chunk can't be fetched (offline is one of the two screens here) the screen does without it.
const OrbitArt = lazy(() =>
  import("@/components/brand/orbit-art").then(
    (m) => ({ default: m.OrbitArt }),
    () => ({ default: (() => null) as unknown as typeof import("@/components/brand/orbit-art").OrbitArt }),
  ),
);
/** The app's one sign of loading (docs/brand.md), fetched the same way. */
const PlanetMark = lazy(() =>
  import("@/components/brand/planet-mark-sprite").then(
    (m) => ({ default: m.PlanetMarkSprite }),
    () => ({ default: (() => null) as unknown as typeof import("@/components/brand/planet-mark-sprite").PlanetMarkSprite }),
  ),
);

/** Asks, because a connection that has just gone still counts as there until a request fails. */
async function isConnected(): Promise<boolean> {
  await retryConnectionNow();
  return getConnectivity().status === "online";
}

/**
 * The one error boundary body, shared by every route group's `error.tsx`.
 *
 * Reports the error to Sentry from the browser (a render error inside a boundary never
 * reaches `onRequestError` on the server), lets the page try once more by itself
 * (`quiet-retry.ts`), then offers a retry and a way home.
 *
 * Sentry is reached through `sentry-lazy.ts`, never imported at the top. This boundary is on
 * every page, and its server render would resolve `@sentry/nextjs` to the whole Node SDK
 * (~1.7 MB) — loaded on every cold start for an effect that only ever runs in the browser.
 * In the browser the loader reuses the SDK if it has loaded, or loads it to report this.
 */
export function ErrorFallback({
  error,
  retry,
  home,
  where,
  reassure = false,
  busy = false,
}: {
  error: Error & { digest?: string };
  retry: () => void;
  home: { href: string; label: string };
  /** A fixed name for the boundary (`boundary.app`), the only thing `error_shown` says about where. */
  where: string;
  /** Say that their contacts and notes are safe. Only for pages of someone signed in. */
  reassure?: boolean;
  /** Something is on that loading the page anew would end (a meeting, a call): no quiet retry. */
  busy?: boolean;
}) {
  const { status, failedProbes } = useConnectivity();
  // Kept once the connection is back: the page is asked for again then, and the answer comes with
  // a new screen or none. Until it does, "This page didn’t load" would only flash by, and so would
  // "Can’t reach Orbit" while a network that has just come back is being tried.
  const [lost, setLost] = useState(status);
  const trying = status === "unreachable" && failedProbes === 0 && lost !== "online";
  if (status !== "online" && status !== lost && !trying) setLost(status);
  // The page failed because the connection did, not because Orbit is broken. Said as such,
  // not reported as a fault (a train tunnel is not a Sentry event), and retried by itself
  // the moment the connection is back.
  const offline = lost !== "online" || isNetworkError(error);
  // Orbit's own database is refusing queries: every page is down, so "this page didn’t load"
  // would be wrong.
  const outage = !offline && isDatabaseOutage(error) ? DATABASE_OUTAGE_SCREEN : null;
  const title = offline
    ? lost === "unreachable"
      ? "Can’t reach Orbit"
      : "You’re offline"
    : outage
      ? outage.title
      : "This page didn’t load";
  const headingRef = useRef<HTMLHeadingElement>(null);

  const { waiting, tried, repeat, late, showing } = useQuietRetry(error, retry, {
    // The router's path, not the address bar's: that still says the page before while this one is
    // first drawn.
    key: usePathname(),
    skip: offline || outage !== null || busy,
    says: title,
    connected: isConnected,
  });

  // The page under the pointer just vanished: put keyboard and screen-reader focus on the
  // explanation rather than leaving it on <body> (or on a control that no longer exists).
  // A late answer swaps this same screen for a new one, under someone who may be typing by now.
  useEffect(() => {
    if (waiting || (late && document.activeElement !== document.body)) return;
    headingRef.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error, waiting]);

  // Decided once per error, both of them: a report must not fire later just because the
  // connection came back while this screen was up.
  useEffect(() => {
    console.error(error);
    if (!offline && !repeat) reportClientError(error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);
  useEffect(() => {
    // The product event: a fixed boundary name and a coarse kind, never the message or stack.
    if (waiting || late) return;
    reportErrorShown(where, error, offline);
    // Which of the errors the server saved this was. The other two screens are about the connection.
    if (error?.digest && !offline && !outage) sendErrorRead({ code: error.digest, words: title });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error, waiting]);

  useEffect(() => {
    if (!offline) return;
    return onReconnect(retry);
  }, [offline, retry]);

  const canReport = useFeedbackAvailable();
  // Only inside the app, where someone is signed in to send it. Not offline or in an outage, as a
  // report could neither arrive nor be saved, but one already pressed says what came of it.
  const pressed = useReport(showing) !== NOT_SENT;
  const canTell = canReport && !outage && (!offline || pressed);
  const tellHadFocus = useRef(false);
  useEffect(() => {
    if (!canTell && tellHadFocus.current) headingRef.current?.focus({ preventScroll: true });
  }, [canTell]);

  // A component of its own, so the screen is a new element when it comes: that is what gets an
  // alert read out.
  if (waiting) return <Waiting />;

  return (
    <div
      // Quiet page: the "How was …?" prompt stays away (`meeting-note-card.tsx`).
      data-page-fault
      className="mx-auto flex min-h-[50dvh] max-w-lg flex-col items-center justify-center gap-4 px-6 py-16 text-center"
    >
      <Suspense fallback={<span className="mb-1 size-24" />}>
        <OrbitArt name={offline ? "satellite" : "asteroid"} size={96} className="mb-1" />
      </Suspense>
      {offline || outage ? (
        <p className="text-sm font-medium text-ink">{offline ? "No connection" : outage?.label}</p>
      ) : null}
      {/* Without the buttons: an alert is read out again in full when anything in it changes. */}
      <div role={late ? undefined : "alert"} className="flex flex-col items-center gap-4">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="font-[family-name:var(--font-display)] text-3xl tracking-tight text-ink outline-none"
        >
          {title}
        </h1>
        <p className="text-muted-foreground">
          {offline
            ? "This page needs a connection to load. It’ll try again on its own as soon as you’re back."
            : outage
              ? outage.body
              : `${tried ? "Orbit already tried twice. " : ""}${
                  reassure ? "Your contacts and notes are safe." : "You can try again or head back."
                }`}
        </p>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        <button type="button" onClick={retry} className={cn(buttonVariants({ variant: "default" }))}>
          Try again
        </button>
        <Link href={home.href} className={cn(buttonVariants({ variant: "outline" }))}>
          {home.label}
        </Link>
        {canTell && <TellJason showing={showing} digest={error?.digest} hadFocus={tellHadFocus} />}
      </div>
      {/* No height of its own, or opening it would move the centered screen under the pointer. So
          it brings the room that a page leaves for the bar at the bottom. */}
      <AdminDetails
        // Nothing is saved while the database is down, so there is nothing to ask for.
        code={(!outage && error?.digest) || null}
        words={title}
        thrown={thrownText(error)}
        className="relative top-4 -mt-4 h-0 items-center self-stretch *:shrink-0 after:h-[calc(var(--orbit-bottom-nav)+5rem)] after:w-px after:shrink-0"
      />
    </div>
  );
}

/** How long a page is empty before it says that something is going on. Most retries are over by then. */
const SLOW_AFTER_MS = 2_000;

/** The page while Orbit tries again by itself. */
function Waiting() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    // Not busy once it says so, or a screen reader may hold the words back.
    <div aria-busy={slow ? undefined : true} className="flex min-h-[50dvh] items-center justify-center">
      {/* There from the start: only words that come into it later are read out. */}
      <div role="status">
        {slow && (
          <>
            <Suspense>
              <PlanetMark variant="sm" lapSeconds={1.6} className="size-7" />
            </Suspense>
            <span className="sr-only">Still loading…</span>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Draws nothing. The root layout has it so that this file and what it imports are part of the
 * layout's code, which every page under it shares. A page's first load holds the error boundary of
 * each level above it, and each comes with its own copy of whatever the layouts don't have: without
 * this an app page downloaded this screen twice, and the words for every error with it.
 */
export function SharedErrorScreen() {
  return null;
}

type Report = {
  sending: boolean;
  outcome: (Pick<CardView, "phase" | "title"> & { reason?: string | null }) | null;
};
const NOT_SENT: Report = { sending: false, outcome: null };

/**
 * What came of Tell Jason on each showing of the screen. Kept here because a late answer to the
 * quiet retry swaps the screen for a new one, which would forget that Jason knows.
 */
const reports = new WeakMap<object, ExternalStore<Report> & { set: (next: Report) => void }>();

function reportOn(showing: object) {
  const known = reports.get(showing);
  if (known) return known;
  let report = NOT_SENT;
  const store = createExternalStore({ getSnapshot: () => report, getServerSnapshot: () => NOT_SENT });
  const made = {
    ...store,
    set(next: Report) {
      report = next;
      store.emit();
    },
  };
  reports.set(showing, made);
  return made;
}

function useReport(showing: object): Report {
  const { subscribe, getSnapshot, getServerSnapshot } = reportOn(showing);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** Loaded when pressed, as this file is in every page's first load. No download, no send. */
async function sendToJason(words: string, digest?: string): Promise<Report["outcome"]> {
  try {
    const [{ createErrorCard }, { tellJason }] = await downloaded(
      Promise.all([import("@/lib/error-card"), import("@/lib/tell-jason")])
    );
    // The route's own reason ("You’ve told Jason a few times just now"). When it gives none, the
    // card says to try again in a moment, but here the button that is left writes to Jason.
    let reason: string | null = null;
    const card = createErrorCard({ words, ref: digest }, async (problem) => {
      const result = await tellJason(problem);
      if (!result.sent) reason = result.message;
      return result;
    });
    await card.tell();
    const { phase, title } = card.view();
    return { phase, title, reason };
  } catch {
    return { phase: "unsent", title: "That didn’t send" };
  }
}

/**
 * One press sends it. The digest goes beside the words, for Jason alone.
 *
 * Its other home is `ErrorCardBody` in `components/ui/error-card.tsx`, for pop-ups and errors
 * beside a form. That one is two lines over a button, forgets what came of it with its card, and
 * is more than the error boundary of every page should carry. How the button behaves has to
 * change in both.
 */
function TellJason({
  showing,
  digest,
  hadFocus,
}: {
  showing: object;
  digest?: string;
  /** Whether its button had the focus when it went. */
  hadFocus: RefObject<boolean>;
}) {
  const { sending, outcome } = useReport(showing);
  // Read out when it comes, and not again when the screen around it is swapped.
  const [already] = useState(outcome);
  const role = outcome === already ? undefined : "status";
  const sentRef = useRef<HTMLParagraphElement>(null);

  async function press() {
    if (sending) return;
    const words = `Error screen on ${window.location.pathname}`;
    // It didn't send, so what a press opens now is the feedback panel, as on the pop-ups.
    if (outcome) return reportProblem(words);
    const report = reportOn(showing);
    report.set({ sending: true, outcome: null });
    report.set({ sending: false, outcome: await sendToJason(words, digest) });
  }

  const sent = outcome?.phase === "sent";
  // The button goes, and would take the focus of whoever is on it.
  useEffect(() => {
    if (sent && hadFocus.current) sentRef.current?.focus({ preventScroll: true });
  }, [sent, hadFocus]);

  if (sent) {
    return (
      <p ref={sentRef} role={role} tabIndex={-1} className="flex h-8 items-center px-2.5 text-sm font-medium outline-none">
        {outcome.title}
      </p>
    );
  }
  return (
    <>
      <button
        // Undone while the button is still on the page, so it can tell.
        ref={(button) => () => {
          hadFocus.current = document.activeElement === button;
        }}
        type="button"
        onClick={press}
        // Not `disabled`: that would drop the focus of whoever pressed it.
        aria-disabled={sending || undefined}
        className={cn(buttonVariants({ variant: "outline" }), "aria-disabled:cursor-default aria-disabled:opacity-70")}
      >
        {sending ? "Sending…" : outcome ? "Write to Jason" : "Tell Jason"}
      </button>
      {outcome && (
        <div role={role} className="basis-full text-sm text-muted-foreground">
          <p>{outcome.title}</p>
          {outcome.reason && <p>{outcome.reason}</p>}
        </div>
      )}
    </>
  );
}
