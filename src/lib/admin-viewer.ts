import { useSyncExternalStore } from "react";
import { createExternalStore } from "@/lib/create-external-store";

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
  if (on) void import("@/components/admin/error-details").catch(() => {});
  store.emit();
}

export function useAdminViewer(): boolean {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
}
