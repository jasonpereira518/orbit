import { useSyncExternalStore } from "react";
import { createExternalStore } from "@/lib/create-external-store";

type Details = typeof import("@/components/admin/error-details").ErrorDetails;

/**
 * The Details line, for `lazy`. Only an admin downloads it. If it doesn't come, the error is what
 * everyone else sees.
 */
export const loadErrorDetails = () =>
  import("@/components/admin/error-details").then(
    (m) => ({ default: m.ErrorDetails }),
    () => ({ default: (() => null) as unknown as Details })
  );

let viewer = false;
const store = createExternalStore({ getSnapshot: () => viewer, getServerSnapshot: () => false });

/**
 * Whether this browser belongs to an admin who isn't viewing the app as a user, as the server last
 * said. It only decides whether the Details line is drawn: the server asks again before it tells
 * anything.
 */
export function setAdminViewer(on: boolean): void {
  if (on === viewer) return;
  viewer = on;
  // Ahead of the first error: a card that gets the line late grows under the pointer, and with the
  // connection gone it would never get it.
  if (on) void loadErrorDetails();
  store.emit();
}

export function useAdminViewer(): boolean {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
}
