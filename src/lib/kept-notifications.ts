"use client";

import { useSyncExternalStore } from "react";
import { createExternalStore, listen } from "@/lib/create-external-store";
import { ownLines } from "@/lib/error-card";
import { splitReference } from "@/lib/errors";
import { safeReturnPath } from "@/lib/safe-return-path";

/**
 * Toasts that outlive their four seconds.
 *
 * A toast is the only place most of this app reports a failure, and it is gone
 * whether or not anyone was looking at the screen. Two kinds are worth keeping:
 * something that failed, and something that offered an action you did not take
 * in time. Everything else — the ~136 plain "Saved" confirmations — is noise the
 * moment it has been read once, and keeping it would bury the two that matter.
 *
 * Mirrored to localStorage so a failure you missed is still there after a
 * reload. Per-device by design: this never syncs, and is not a substitute for
 * anything the server records.
 *
 * Shape deliberately mirrors `background-jobs.ts` — module Map + listener set +
 * `useSyncExternalStore` — because the notifications panel already renders that
 * store alongside its server data, and a second pattern there would be a third
 * thing to reason about.
 */

export type KeptNotificationTone = "error" | "action";

export type KeptNotification = {
  id: string;
  tone: KeptNotificationTone;
  title: string;
  description?: string;
  /** Epoch ms the toast left the screen. */
  at: number;
  read?: boolean;
  /** Label of the toast's action button, when it had one. */
  actionLabel?: string;
  /** Where that button goes, for one that is a page of Orbit's: it still works after a reload. */
  href?: string;
};

const STORAGE_KEY = "orbit:kept-notifications:v1";
/** Beyond this the panel is a log, not a to-do list. Oldest are evicted first. */
const MAX_ENTRIES = 30;
/** A week-old failure is history; the app has moved on and so has the user. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const entries = new Map<string, KeptNotification>();

/**
 * Action callbacks, held separately because they are closures and cannot be
 * serialized. An entry restored from localStorage therefore has its label but
 * no button — the item still says what happened, which is the point, and an
 * Undo offered hours after a reload would be a surprise rather than a courtesy.
 */
const liveActions = new Map<string, () => void>();

let cachedList: KeptNotification[] = [];
let hydrated = false;
let stopStorage: (() => void) | null = null;

const EMPTY: KeptNotification[] = [];

function recompute() {
  cachedList = Array.from(entries.values()).sort((a, b) => b.at - a.at);
}

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cachedList));
  } catch {
    // Private mode, quota, or site data blocked. The in-memory store still
    // works for this session; losing the mirror is not worth breaking a toast.
  }
}

function emit() {
  recompute();
  persist();
  store.emit();
}

function prune() {
  const cutoff = Date.now() - MAX_AGE_MS;
  for (const [id, entry] of entries) {
    if (entry.at < cutoff) {
      entries.delete(id);
      liveActions.delete(id);
    }
  }
  if (entries.size > MAX_ENTRIES) {
    // Map preserves insertion order, but entries can be restored out of order,
    // so evict by age rather than by position.
    const byNewest = Array.from(entries.values()).sort((a, b) => b.at - a.at);
    for (const entry of byNewest.slice(MAX_ENTRIES)) {
      entries.delete(entry.id);
      liveActions.delete(entry.id);
    }
  }
}

/**
 * Two entries that say the same thing are one problem, not two: a flaky network
 * fires the same "Couldn’t save" toast every retry, and a list of identical rows
 * buries whatever else went wrong. Ids are unique per toast, so repeats are
 * matched on what the row would show.
 */
function sameThing(a: KeptNotification, b: KeptNotification) {
  return (
    a.tone === b.tone &&
    a.title === b.title &&
    (a.description ?? "") === (b.description ?? "")
  );
}

/** Drop every entry that repeats another, keeping the newest of each. */
function collapseRepeats() {
  const byNewest = Array.from(entries.values()).sort((a, b) => b.at - a.at);
  const kept: KeptNotification[] = [];
  for (const entry of byNewest) {
    if (kept.some((k) => sameThing(k, entry))) {
      entries.delete(entry.id);
      liveActions.delete(entry.id);
    } else {
      kept.push(entry);
    }
  }
}

/**
 * An error row says two clean lines, however it was stored: older ones hold the whole sentence,
 * code and all. A link is followed only within Orbit, because localStorage is only as
 * trustworthy as whatever last wrote to it.
 */
function tidy(entry: KeptNotification): KeptNotification {
  const next = { ...entry, href: safeReturnPath(entry.href) ?? undefined };
  if (entry.tone !== "error") return next;
  const title = splitReference(entry.title).message;
  const description =
    typeof entry.description === "string" ? splitReference(entry.description).message : "";
  if (description) return { ...next, title, description };
  const lines = ownLines({ words: title });
  return { ...next, title: lines.title, description: lines.detail ?? undefined };
}

/**
 * Read the mirror once, on the first client subscription rather than at module
 * scope: touching localStorage during render would make the server and client
 * snapshots disagree and trip hydration.
 */
function hydrate() {
  if (hydrated) return;
  hydrated = true;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as KeptNotification).id === "string" &&
        typeof (item as KeptNotification).title === "string" &&
        typeof (item as KeptNotification).at === "number"
      ) {
        const entry = tidy(item as KeptNotification);
        entries.set(entry.id, entry);
      }
    }
    collapseRepeats();
    prune();
    recompute();
  } catch {
    // Corrupt or unreadable mirror: start empty rather than throw on boot.
  }
}

/** Record a toast that has just left the screen. Idempotent per id. */
export function keepNotification(
  entry: Omit<KeptNotification, "at" | "read"> & {
    at?: number;
    onAction?: () => void;
  }
) {
  hydrate();
  if (entries.has(entry.id)) return;
  const { onAction, ...rest } = entry;
  const next = tidy({
    ...rest,
    at: entry.at ?? Date.now(),
    read: false,
  });
  // A repeat replaces the earlier row (fresh time, fresh action) instead of stacking.
  for (const [id, existing] of entries) {
    if (sameThing(existing, next)) {
      entries.delete(id);
      liveActions.delete(id);
    }
  }
  entries.set(entry.id, next);
  if (onAction) liveActions.set(entry.id, onAction);
  prune();
  emit();
}

export function dismissKeptNotification(id: string) {
  if (!entries.delete(id)) return;
  liveActions.delete(id);
  emit();
}

export function clearKeptNotifications() {
  if (entries.size === 0) return;
  entries.clear();
  liveActions.clear();
  emit();
}

/** Called when the panel opens: the badge is about unseen items, not unread ones. */
export function markKeptNotificationsRead() {
  let changed = false;
  for (const [id, entry] of entries) {
    if (!entry.read) {
      entries.set(id, { ...entry, read: true });
      changed = true;
    }
  }
  if (changed) emit();
}

/** Whether this entry's action still works — false once restored from storage. */
export function hasLiveAction(id: string) {
  return liveActions.has(id);
}

export function runKeptAction(id: string) {
  liveActions.get(id)?.();
}

/**
 * A second tab writing the mirror should not silently diverge from this one. One listener
 * for the store, not one per subscriber: each would re-read the mirror and notify every
 * subscriber, so N mounted readers did N² work per write.
 */
function onStorage(event: StorageEvent) {
  if (event.key !== STORAGE_KEY) return;
  hydrated = false;
  entries.clear();
  hydrate();
  // Undo closures for entries the other tab removed would otherwise be held forever:
  // `prune` only walks `entries`, so it can never find them.
  for (const id of liveActions.keys()) {
    if (!entries.has(id)) liveActions.delete(id);
  }
  // `hydrate` returns early when the other tab removed the key outright.
  recompute();
  store.emit();
}

const store = createExternalStore<KeptNotification[]>({
  getSnapshot: () => cachedList,
  getServerSnapshot: () => EMPTY,
  beforeSubscribe: hydrate,
  onSubscribe(count) {
    if (count === 1) stopStorage = listen<StorageEvent>(window, "storage", onStorage);
  },
  onUnsubscribe(count) {
    if (count === 0) {
      stopStorage?.();
      stopStorage = null;
    }
  },
});

export function useKeptNotifications() {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
}
