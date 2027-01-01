import { sendErrorRead } from "@/lib/client-events";
import { takeRef } from "@/lib/error-ref";

/**
 * Say that the person read an error shown as plain words. An error card does this by itself. Takes
 * what the action returned; for a thrown error, the words `friendlyError` gave are enough, as it
 * held the code for them.
 */
export function plainErrorRead({
  error,
  ref = takeRef(error),
  record = error,
}: {
  error: string;
  ref?: string | null;
  /** `error` without the name or file in it (`Problem.record`). */
  record?: string;
}): void {
  if (ref) sendErrorRead({ code: ref, words: record });
}
