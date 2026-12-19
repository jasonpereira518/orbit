/** A device's setup-checklist progress: "open" once it has shown items, "done" once it has played the finish. */
export type SetupProgress = "open" | "done";

/**
 * What to record when the checklist shows items. "done" sticks: items can come back later (a
 * provider disconnected, then reconnected) and that must never replay "You're set up".
 */
export function progressWhenShown(current: string | null): SetupProgress {
  return current === "done" ? "done" : "open";
}
