import type { ClientEventName, EventProps } from "@/lib/product-event-schemas";
import { readPageviewSessionId } from "@/lib/pageview-session";

/**
 * Posts to `/api/p/v`. Browser-only and fire-and-forget: never throws, never awaits, sends nothing
 * outside a browser. What it sends is made by a function, so that reading the browser can't throw
 * either.
 */
function beacon(make: () => object): void {
  try {
    if (typeof window === "undefined") return;
    const body = JSON.stringify({ id: crypto.randomUUID(), ...make() });
    // sendBeacon first: an error screen or a notification click can be followed at once by
    // a navigation, and a fetch started just before it may be cancelled.
    if (typeof navigator.sendBeacon === "function" && navigator.sendBeacon("/api/p/v", new Blob([body], { type: "application/json" }))) {
      return;
    }
    void fetch("/api/p/v", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
  } catch {
    // Blocked, offline, storage disabled. Telemetry never surfaces.
  }
}

/**
 * Report a client-only product event (`CLIENT_EVENTS`) through the `event` kind of `/api/p/v`.
 *
 * The server allow-lists the name, validates the properties against the schema and takes the user
 * from the session, so nothing here is trusted. Imports nothing that reaches `@/db` (the schema
 * import is type-only), because error boundaries and the notification helper ship to every page.
 */
export function sendClientEvent<N extends ClientEventName>(name: N, props: EventProps<N>): void {
  beacon(() => ({
    kind: "event",
    sessionId: readPageviewSessionId(),
    name,
    props,
    automated: navigator.webdriver === true,
  }));
}

/**
 * Say that the person read the error with this code, on this page, in these words, which hold no
 * one's name and no file's (`Problem.record`). The server saved what went wrong under the code, and
 * often can't tell whether anyone saw it. Call it once each time an error is shown.
 */
export function sendErrorRead({ code, words }: { code: string; words: string }): void {
  // The path alone: a query can hold what someone searched for.
  beacon(() => ({ kind: "read", code, words, path: window.location.pathname }));
}

/**
 * The coarse kind of an error a boundary caught. Reads the error's name and message ONLY to
 * classify; neither is ever sent.
 *   chunk_load — a code chunk failed to load (usually a deploy while the tab was open)
 *   network    — the connection failed, not Orbit
 *   server     — a Server Component render failed (Next attaches a digest)
 *   render     — anything else thrown while rendering
 */
export function errorKindOf(error: unknown, offline = false): "chunk_load" | "network" | "server" | "render" | "unknown" {
  if (!(error instanceof Error)) return "unknown";
  if (error.name === "ChunkLoadError" || /loading (css )?chunk|dynamically imported module|importing a module script failed/i.test(error.message)) {
    return "chunk_load";
  }
  if (offline) return "network";
  if ((error as Error & { digest?: string }).digest) return "server";
  return "render";
}

/** Errors already reported, so a re-render or StrictMode's double effect never reports one twice. */
const reported = new WeakSet<object>();

/** Fire `error_shown` once per error instance, from an error boundary. */
export function reportErrorShown(where: string, error: unknown, offline = false): void {
  if (error && typeof error === "object") {
    if (reported.has(error)) return;
    reported.add(error);
  }
  sendClientEvent("error_shown", { where, error_kind: errorKindOf(error, offline) });
}
