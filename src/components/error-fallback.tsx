"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { onReconnect, useConnectivity } from "@/lib/connectivity-store";
import { DATABASE_OUTAGE_SCREEN, isDatabaseOutage, isNetworkError } from "@/lib/errors";
import { reportProblem, useFeedbackAvailable } from "@/lib/feedback-events";
import { isRepeatFailure, useQuietRetry } from "@/lib/quiet-retry";
import { cn } from "@/lib/utils";
import { reportClientError } from "@/lib/sentry-lazy";
import { reportErrorShown } from "@/lib/client-events";
import type { CardView } from "@/lib/error-card";

// Loaded only when an error screen shows: this boundary is in every page's first load. If the
// chunk can't be fetched (offline is one of the two screens here) the screen does without it.
const OrbitArt = lazy(() =>
  import("@/components/brand/orbit-art").then(
    (m) => ({ default: m.OrbitArt }),
    () => ({ default: (() => null) as unknown as typeof import("@/components/brand/orbit-art").OrbitArt }),
  ),
);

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
}: {
  error: Error & { digest?: string };
  retry: () => void;
  home: { href: string; label: string };
  /** A fixed name for the boundary (`boundary.app`), the only thing `error_shown` says about where. */
  where: string;
  /** Say that their contacts and notes are safe. Only for pages of someone signed in. */
  reassure?: boolean;
}) {
  const { status } = useConnectivity();
  // The page failed because the connection did, not because Orbit is broken. Said as such,
  // not reported as a fault (a train tunnel is not a Sentry event), and retried by itself
  // the moment the connection is back.
  const offline = status !== "online" || isNetworkError(error);
  // Orbit's own database is refusing queries: every page is down, so "this page didn’t load"
  // would be wrong.
  const outage = !offline && isDatabaseOutage(error) ? DATABASE_OUTAGE_SCREEN : null;
  const headingRef = useRef<HTMLHeadingElement>(null);

  // The router's path, not the address bar's: that still says the page before while this one is
  // first drawn.
  const retryKey = `${where}:${usePathname()}`;
  const { waiting, tried } = useQuietRetry(error, retry, { key: retryKey, skip: offline || outage !== null });

  // The page under the pointer just vanished: put keyboard and screen-reader focus on the
  // explanation rather than leaving it on <body> (or on a control that no longer exists).
  useEffect(() => {
    if (!waiting) headingRef.current?.focus({ preventScroll: true });
  }, [error, waiting]);

  // Decided once per error, both of them: a report must not fire later just because the
  // connection came back while this screen was up.
  useEffect(() => {
    console.error(error);
    if (!offline && !isRepeatFailure(retryKey, error)) reportClientError(error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);
  useEffect(() => {
    // The product event: a fixed boundary name and a coarse kind, never the message or stack.
    if (!waiting) reportErrorShown(where, error, offline);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error, waiting]);

  useEffect(() => {
    if (!offline) return;
    return onReconnect(retry);
  }, [offline, retry]);

  const canReport = useFeedbackAvailable();

  // Keyed, so the screen is a new element when it comes: that is what gets an alert read out.
  if (waiting) return <div key="waiting" aria-busy="true" className="min-h-[50dvh]" />;

  return (
    <div
      role="alert"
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
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="font-[family-name:var(--font-display)] text-3xl tracking-tight text-ink outline-none"
      >
        {offline
          ? status === "unreachable"
            ? "Can’t reach Orbit"
            : "You’re offline"
          : outage
            ? outage.title
            : "This page didn’t load"}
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
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        <button type="button" onClick={retry} className={cn(buttonVariants({ variant: "default" }))}>
          Try again
        </button>
        <Link href={home.href} className={cn(buttonVariants({ variant: "outline" }))}>
          {home.label}
        </Link>
        {/* Only inside the app, where someone is signed in to send it. */}
        {canReport && <TellJason digest={error.digest} />}
      </div>
    </div>
  );
}

type Outcome = Pick<CardView, "phase" | "title">;

/** Loaded when pressed, as this file is in every page's first load. No download, no send. */
async function sendToJason(words: string, digest?: string): Promise<Outcome> {
  try {
    const { createErrorCard } = await import("@/lib/error-card");
    const card = createErrorCard({ words, ref: digest });
    await card.press();
    return card.view();
  } catch {
    return { phase: "unsent", title: "That didn’t send" };
  }
}

/** One press sends it. The digest goes beside the words, for Jason alone. */
function TellJason({ digest }: { digest?: string }) {
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  async function press() {
    if (sending) return;
    const words = `Error screen on ${window.location.pathname}`;
    // It didn't send, so what a press opens now is the feedback panel, as on the pop-ups.
    if (outcome) return reportProblem(words);
    setSending(true);
    setOutcome(await sendToJason(words, digest));
    setSending(false);
  }

  if (outcome?.phase === "sent") {
    return (
      <p role="status" className="flex h-8 items-center px-2.5 text-sm font-medium">
        {outcome.title}
      </p>
    );
  }
  return (
    <>
      {/* The screen is an alert, which is read out again in full when anything in it changes. */}
      <span aria-live="off" className="flex">
        <button
          type="button"
          onClick={press}
          // Not `disabled`: that would drop the focus of whoever pressed it.
          aria-disabled={sending || undefined}
          className={cn(buttonVariants({ variant: "ghost" }), "aria-disabled:cursor-default aria-disabled:opacity-70")}
        >
          {sending ? "Sending…" : outcome ? "Write to Jason" : "Tell Jason"}
        </button>
      </span>
      {outcome && (
        <p role="status" className="basis-full text-sm text-muted-foreground">
          {outcome.title}
        </p>
      )}
    </>
  );
}
