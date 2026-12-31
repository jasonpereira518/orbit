/**
 * Whether an editor still holds exactly what was saved from it, so that closing it loses nothing.
 *
 * An editor stays open after a failed save, and Try again can work long after, when the person
 * has typed more or opened another item. Ask with what the editor holds now (`setDraft((now) => …)`),
 * not with what it held when the save began.
 */
export function unchanged<T>(now: T, saved: T): boolean {
  return JSON.stringify(now) === JSON.stringify(saved);
}
