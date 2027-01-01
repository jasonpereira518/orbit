/**
 * How `reportError` hands an error over to be saved in `user_errors`.
 *
 * No imports: nearly every page loads `report-error.ts`, and the tsx scripts do too, so neither
 * the database nor `next/server` may come with it. `install.ts` brings both when the server
 * starts. It is in another bundle, with its own copy of this module, which is why the saver is
 * kept on `globalThis`.
 */

export type ErrorToSave = {
  err: unknown;
  /** The short reference that travels beside the words. */
  code: string;
  place: string;
  userId: string | null;
  /** What the person read; null when only the browser knows. */
  words: string | null;
  /** The person can fix it themselves. */
  fixable: boolean;
  /** The person reads the words where no browser of ours reports it. Left out, one may still say so. */
  seen?: true;
};

/** The shape of a code: Orbit's own, or a digest of Next's. */
export const isErrorCode = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,64}$/.test(value);

type Saver = (e: ErrorToSave) => void;

const KEY = Symbol.for("orbit.user-errors");
const shared = globalThis as { [KEY]?: Saver | null };

export function setErrorSaver(save: Saver | null): void {
  shared[KEY] = save;
}

/** Does nothing when no saver is set, for a `job.` place, or when the saver throws. */
export function saveError(e: ErrorToSave): void {
  if (e.place.startsWith("job.")) return;
  try {
    shared[KEY]?.(e);
  } catch {
    // The person's answer doesn't wait for this, and doesn't fail with it.
  }
}

/**
 * Save what refused a person who can fix it themselves. It is no fault of Orbit's, so nothing else
 * hears of it. Returns the code for beside their words, or null for a `job.` place, which saves none.
 */
export function saveRefusal(e: Omit<ErrorToSave, "code" | "fixable">): string | null {
  if (e.place.startsWith("job.")) return null;
  // `reportError`'s codes look the same: eight hex characters, all before a UUID's first dash.
  const code = crypto.randomUUID().slice(0, 8);
  saveError({ ...e, code, fixable: true });
  return code;
}
