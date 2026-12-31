"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { reportClientError } from "@/lib/sentry-lazy";
import { reportErrorShown, sendErrorRead } from "@/lib/client-events";
import { useQuietRetry } from "@/lib/quiet-retry";

const WHERE = "boundary.global";
const TITLE = "This page didn’t load";

/** The two things to press, side by side, each tall enough for a finger. */
const PRESSABLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  minHeight: 44,
  boxSizing: "border-box",
  padding: "10px 16px",
  color: "inherit",
};

/**
 * Replaces the root layout when IT throws. Must carry its own <html>/<body> and cannot
 * use the app's fonts or Tailwind classes, so the styling is inline and deliberately plain.
 *
 * The same words as `ErrorFallback`, without Tell Jason: nothing here knows who is signed in.
 */
export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  // The browser's own flag, because the connectivity store is more than this page should load.
  // An outage can't end up here: the root layout reads no database.
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  const { waiting, tried, repeat, late } = useQuietRetry(error, retry, {
    key: usePathname(),
    // With a digest the server answered, so the connection was there a moment ago. Without one it
    // may be the connection that went, and a retry would end in the browser's own error page.
    skip: offline || !error?.digest,
  });
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Kept while it waits: the layout takes its title with it, and the tab would show the address.
  const [titleBefore] = useState(() => (typeof document === "undefined" ? "" : document.title) || "Orbit");

  useEffect(() => {
    // Through the lazy loader: the server render must not load the SDK (see `sentry-lazy.ts`).
    if (!repeat) reportClientError(error);
    // Once per error, whatever else changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);

  useEffect(() => {
    if (waiting) return;
    if (!late) {
      reportErrorShown(WHERE, error);
      if (error?.digest) sendErrorRead({ code: error.digest, words: TITLE });
    }
    // A late answer swaps this same screen for a new one, which is no news to who is on it.
    if (late && document.activeElement !== document.body) return;
    headingRef.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error, waiting]);

  if (waiting) {
    // No colours, so it looks like the blank page a browser shows before anything has loaded.
    return (
      <html lang="en">
        <head>
          <title>{titleBefore}</title>
        </head>
        <body aria-busy="true" />
      </html>
    );
  }

  return (
    <html lang="en">
      <head>
        <title>{`${TITLE} · Orbit`}</title>
      </head>
      <body
        style={{
          margin: 0,
          // dvh, not vh: on mobile `100vh` is taller than the visible area, so the message sat
          // below the fold behind the browser toolbar.
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif",
          background: "#0b1020",
          color: "#e6e9f2",
        }}
      >
        <main style={{ maxWidth: 480, padding: 24, textAlign: "center" }}>
          <h1 ref={headingRef} tabIndex={-1} style={{ fontSize: 28, margin: "0 0 12px", outline: "none" }}>
            {TITLE}
          </h1>
          <p style={{ opacity: 0.8, margin: "0 0 16px" }}>
            {tried ? "Orbit already tried twice. " : ""}You can try again or head back.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
            <button
              type="button"
              onClick={() => retry()}
              style={{
                ...PRESSABLE,
                font: "inherit",
                fontSize: 14,
                borderRadius: 8,
                border: "1px solid #3a4468",
                background: "#1a2340",
                cursor: "pointer",
              }}
            >
              Try again
            </button>
            {/* A plain link: the layout is what broke, so home has to load from scratch. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/" style={{ ...PRESSABLE, fontSize: 14 }}>
              Back to the homepage
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
