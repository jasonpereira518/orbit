/**
 * Whether the Constellation shows the sky or the Earth, and where the Earth was left.
 *
 * The page always opens on the sky. The exception is Back from a person opened on the Earth,
 * which returns to the city they were under. That is kept here rather than in the address: a
 * `replaceState` on this page can drop a server action that is still waiting its turn.
 *
 * Leaving the page while it shows the sky forgets all that: Back from someone opened on the sky
 * is the sky.
 *
 * The header's switch and the stage are different corners of the page, so this is a small store
 * read with `useSyncExternalStore`, like `lib/graph/scope-signal.ts`.
 */
import type { View } from "@/lib/earth/camera";
import type { EarthPerson } from "@/lib/earth/earth-types";

export type ConstellationView = "sky" | "earth";
/** What is open beside the Earth: a city, or (null) the people with no city. */
export type EarthPanel = {
  place: number | null;
  /** Someone search found, who leads the list wherever they would have come in it. */
  found?: EarthPerson;
};
export type EarthSpot = {
  /** null when the browser can't draw the Earth, so there is a list and no camera. */
  camera: View | null;
  panel: EarthPanel | null;
};

let view: ConstellationView = "sky";
let start: EarthSpot | null = null;
let left: EarthSpot | null = null;
/** Whose visit this is. What was left open names people, so it is never shown to anyone else. */
let account: string | null = null;
let pages = 0;
let tours = 0;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((fn) => fn());

export function subscribeView(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
/** The guided tour points at the sky, so while it runs there is only the sky. */
export const getView = (): ConstellationView => (tours > 0 ? "sky" : view);
/** The server, and hydration, always draw the sky. */
export const getServerView = (): ConstellationView => "sky";
/** Where the Earth should open instead of its usual spot. */
export const earthStart = () => start;
export const isTourRunning = () => tours > 0;

export function showView(next: ConstellationView) {
  if (tours > 0 || next === view) return;
  view = next;
  if (next === "sky") start = null;
  tell();
}

function onBack() {
  if (!left || window.location.pathname !== "/graph") return;
  view = "earth";
  start = left;
  tell();
}

/** Someone's profile is being opened from the Earth. */
export function leaveForPerson(spot: EarthSpot) {
  window.addEventListener("popstate", onBack, { capture: true }); // before the router's own; adding it twice is adding it once
  left = spot;
}

/** The page is on screen, for this account. Returns what to call when it goes. */
export function arrive(who: string) {
  pages++;
  if (account !== who) {
    if (account !== null) {
      view = "sky";
      start = left = null;
      tell();
    }
    account = who;
  }
  // Still on the Earth: a Back so quick that the last page hasn't finished leaving, and the
  // browser hasn't said it was Back. The Earth is about to open and has to know where.
  if (view === "earth" && left) start = left;
  return () => {
    pages--;
    // Not at once: a remount (React does one while developing) is not someone leaving.
    setTimeout(() => {
      if (pages > 0) return;
      if (view === "sky") left = null;
      view = "sky";
      start = null;
    });
  };
}

export function setTourRunning() {
  tours++;
  view = "sky";
  start = null;
  tell();
  return () => {
    tours--;
    tell();
  };
}
