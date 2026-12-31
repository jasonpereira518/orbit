"use client";

import { useDeferredValue, useEffect, useSyncExternalStore } from "react";

/**
 * A lazily loaded module read through a store instead of a Suspense boundary.
 *
 * `next/dynamic` (and `React.lazy`) suspend on their first render even when the chunk is already
 * in memory, and once a boundary has shown its fallback React holds the content back until
 * ~300 ms after that. So code that was preloaded on hover still opened on a skeleton. Here the
 * placeholder is ordinary output: the component appears the moment its module is there, and at
 * once when it already is.
 *
 * The server and hydration both see `null`, so whatever is drawn for `null` is what a hard load
 * paints first. `graph/constellation-modules.ts` is the same idea with retries on top.
 */
export function lazyModule<M>(load: () => Promise<M>) {
  let loaded: M | null = null;
  let loading = false;
  let error: unknown = null;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());

  /** Start the download. Safe to call any number of times, from anywhere in the browser. */
  function preload(): void {
    if (typeof window === "undefined" || loaded || loading) return;
    loading = true;
    error = null;
    load().then(
      (m) => {
        loaded = m;
        loading = false;
        notify();
      },
      (err: unknown) => {
        loading = false;
        // Nobody is waiting for a preload that failed: the visit itself asks again.
        if (listeners.size) error = err;
        notify();
      }
    );
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      // The error boundary has taken over. Forget the failure, so its "Try again" really does.
      if (!listeners.size) error = null;
    };
  }

  /** The module, or null until it has loaded. A failed download is thrown to the error boundary. */
  function useModule(): M | null {
    const current = useSyncExternalStore(
      subscribe,
      () => loaded,
      () => null
    );
    const failed = useSyncExternalStore(
      subscribe,
      () => error,
      () => null
    );
    useEffect(preload, []);
    // A store update renders in one go, which on a phone held the page for the whole of a heavy
    // component. Deferred, React can pause that render for a tap. A first render is not delayed.
    const shown = useDeferredValue(current);
    if (!current && failed) throw failed;
    return shown;
  }

  return { preload, useModule, peek: () => loaded };
}

const noSubscription = () => () => {};

/** True while the server's HTML is being drawn or hydrated, false for a mount after that. */
export function useHydrating(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => false,
    () => true
  );
}
