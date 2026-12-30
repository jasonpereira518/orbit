/**
 * The constellation's scope, shared between the chart and a control that lives outside it.
 *
 * The toggle sits in the page header — above the Suspense boundary, and therefore above the
 * component that owns the payload, the cache and the fetch. Neither can see the other through
 * props, so they meet here: a module-scope bus of plain functions, in the same shape as
 * `intro-signal.ts` next door and for the same reason.
 *
 * The division of labour is deliberate. The button knows nothing about scopes beyond which one
 * it is asking for; `NetworkGraph` remains the only thing that fetches, caches or decides what
 * is on screen. So the header cannot get the chart into a state the chart did not choose, and
 * "we never load everyone until you ask" stays a property of one file.
 */

import { GRAPH_DRAW_MAX } from "@/lib/graph/draw-cap";

export type GraphScopeName = "engaged" | "all";

export type GraphScopeState = {
  /**
   * Whether there is anything to toggle. False until a chart reports that the constellation
   * filter is enabled at all — with the filter off, every contact is already drawn and a
   * control that switches between two identical views would be a lie.
   */
  available: boolean;
  scope: GraphScopeName;
  /** A fetch of the wider set is in flight. */
  loading: boolean;
  /** How many stars the current engaged-only payload draws. */
  shown: number;
  /** How many contacts exist in total. */
  total: number;
  /** The most stars one view draws (`GRAPH_DRAW_MAX`, or what the loader reported). */
  limit: number;
};

const IDLE: GraphScopeState = {
  available: false,
  scope: "engaged",
  loading: false,
  shown: 0,
  total: 0,
  limit: GRAPH_DRAW_MAX,
};

let state: GraphScopeState = IDLE;
let controller: ((next: GraphScopeName) => void) | null = null;

const listeners = new Set<(next: GraphScopeState) => void>();

export function getGraphScopeState(): GraphScopeState {
  return state;
}

export function subscribeGraphScope(fn: (next: GraphScopeState) => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Called by the chart whenever any of this changes. Publishes only on a real change. */
export function publishGraphScope(patch: Partial<GraphScopeState>) {
  const next = { ...state, ...patch };
  if (
    next.available === state.available &&
    next.scope === state.scope &&
    next.loading === state.loading &&
    next.shown === state.shown &&
    next.total === state.total &&
    next.limit === state.limit
  ) {
    return;
  }
  state = next;
  for (const fn of listeners) fn(state);
}

/**
 * The chart claims the right to act on requests, and gives it up on unmount.
 *
 * Releasing resets the state, so navigating away and back starts from the default rather than
 * leaving the header advertising the last visit's counts over a chart that no longer exists.
 * The dashboard's compact preview deliberately never registers: it renders the same module but
 * has no header control, and letting it publish would make the toggle describe the wrong chart.
 */
export function registerGraphScopeController(fn: (next: GraphScopeName) => void) {
  controller = fn;
  return () => {
    if (controller === fn) controller = null;
    state = IDLE;
    for (const l of listeners) l(state);
  };
}

/** Ask for a scope. A no-op when no chart is mounted, which is the honest answer. */
export function requestGraphScope(next: GraphScopeName) {
  controller?.(next);
}

/** Test seam — the module keeps process-wide state. */
export function __resetGraphScopeForTests() {
  controller = null;
  state = IDLE;
  listeners.clear();
}

/**
 * What the switch says, counts first. Either view can be capped at `limit` stars (the chart
 * then draws the closest people), and saying "all 20,000" over a chart of 5,000 would be
 * the kind of small lie that makes the rest of the numbers untrustworthy.
 */
export function scopeToggleLabel(state: Pick<GraphScopeState, "scope" | "loading" | "shown" | "total" | "limit">): string {
  const fmt = (n: number) => n.toLocaleString();
  const total = fmt(state.total);
  const allCapped = state.total > state.limit;
  const everyone = allCapped ? `your closest ${fmt(state.limit)} of all ${total} connections` : `all ${total} connections`;
  if (state.loading) {
    return allCapped ? `Loading your closest ${fmt(state.limit)} of ${total} connections…` : `Loading all ${total} connections…`;
  }
  if (state.scope === "all") return `Showing ${everyone}. Show only the people you have engaged with.`;
  if (state.shown > state.limit) {
    return `Showing your closest ${fmt(state.limit)} of the ${fmt(state.shown)} people you have engaged with. Show ${everyone}.`;
  }
  return `Showing ${fmt(state.shown)} of ${total} — the people you have engaged with. Show ${everyone}.`;
}
