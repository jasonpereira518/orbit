/**
 * Should the panel follow the tab?
 *
 * Once something is typed the panel is bound to it, not to the tab: a note
 * about one person must never be thrown away, or end up under the next one,
 * because the page beside it changed.
 */
export type FollowDecision =
  /** Still beside the page on screen. */
  | "stay"
  /** Beside another page, but something typed here isn't saved yet: ask. */
  | "hold"
  | "read";

export function decideFollow({
  servedKey,
  nextKey,
  dirty,
  forced,
}: {
  /** What the panel last read (see `targetKey`). */
  servedKey: string | null;
  /** What it is beside now. */
  nextKey: string | null;
  /** Something typed isn't saved yet. */
  dirty: boolean;
  /** Read even if nothing moved: the icon was clicked, or the page has only now finished loading. */
  forced: boolean;
}): FollowDecision {
  const moved = servedKey !== nextKey;
  if (dirty) return moved ? "hold" : "stay";
  return moved || forced ? "read" : "stay";
}
