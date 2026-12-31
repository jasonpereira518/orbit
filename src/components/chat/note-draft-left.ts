import { recordDraftOutcome } from "@/actions/settings";
import { USED_TEXT_MAX } from "@/lib/compose-text";

/**
 * Text Orbit wrote, in chat or as an opener on a Radar card, was copied or opened somewhere else,
 * where what it was drafted as is no longer known: remembered as not the person's own words, with
 * nothing to learn from.
 */
export function noteDraftLeft(text: string) {
  void recordDraftOutcome({ surface: "chat", kind: "other", aiText: null, finalText: text.slice(0, USED_TEXT_MAX) }).catch(() => {});
}
