/**
 * "Start in Granola" was clicked: remembered in this browser so /meetings can wait for that
 * note to sync back, across reloads and tab switches. Client only — localStorage.
 */

const KEY = "orbit:granola-watch";
const EVENT = "orbit:granola-watch";
/** Past this the row stops checking and says why the note may never come. */
export const GRANOLA_WATCH_MS = 3 * 60 * 60_000;

/** The click's time, or null. The raw string is the snapshot, so `useSyncExternalStore` stays stable. */
export function granolaWatchSince(raw: string | null): string | null {
  return raw && !Number.isNaN(Date.parse(raw)) ? raw : null;
}

export function readGranolaWatch(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function write(value: string | null): void {
  try {
    if (value) localStorage.setItem(KEY, value);
    else localStorage.removeItem(KEY);
  } catch {
    // Private mode: the row just won't show.
  }
  window.dispatchEvent(new Event(EVENT));
}

export const startGranolaWatch = () => write(new Date().toISOString());
export const clearGranolaWatch = () => write(null);

export function subscribeGranolaWatch(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}
