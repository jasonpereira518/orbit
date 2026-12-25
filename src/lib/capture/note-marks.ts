/**
 * Which parts of a note are about one person, for the notes shown beside their card.
 *
 * The parse hands each card its own slice of the note (`item.notes`). The slice is usually the
 * note's own words, so each of its lines and sentences is looked up in the full text and marked
 * where it is found. A piece the model reworded is not found and is simply not marked: a missing
 * mark is honest, a mark on the wrong sentence is not.
 */
export type NotePart = { text: string; marked: boolean };

/** Shorter pieces ("Yes.", "- AI") would match anywhere. */
const MIN_PIECE = 12;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function markNote(full: string, slice: string): NotePart[] {
  const whole = [{ text: full, marked: false }];
  const spans: Array<[number, number]> = [];
  for (const raw of slice.split(/\n+|(?<=[.!?])\s+/)) {
    const piece = raw.replace(/^[\s\-*•>#]+/, "").trim();
    if (piece.length < MIN_PIECE) continue;
    // Whitespace may have been re-wrapped on the way through the model.
    const hit = new RegExp(piece.split(/\s+/).map(escape).join("\\s+"), "i").exec(full);
    if (hit) spans.push([hit.index, hit.index + hit[0].length]);
  }
  if (!spans.length) return whole;

  spans.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [from, to] of spans) {
    const last = merged.at(-1);
    // Neighbouring sentences read as one mark when only spaces sit between them.
    if (last && (from <= last[1] || !full.slice(last[1], from).trim().length && !full.slice(last[1], from).includes("\n"))) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  const marked = merged.reduce((n, [from, to]) => n + to - from, 0);
  // Everything is about them: marking all of it says nothing.
  if (marked >= full.trim().length * 0.95) return whole;

  const parts: NotePart[] = [];
  let at = 0;
  for (const [from, to] of merged) {
    if (from > at) parts.push({ text: full.slice(at, from), marked: false });
    parts.push({ text: full.slice(from, to), marked: true });
    at = to;
  }
  if (at < full.length) parts.push({ text: full.slice(at), marked: false });
  return parts;
}

/** Whether a field's value is written in the note, so "From your notes" is only said when true. */
export function inNote(note: string, value: string): boolean {
  const v = value.trim().toLowerCase();
  return v.length > 1 && note.toLowerCase().replace(/\s+/g, " ").includes(v.replace(/\s+/g, " "));
}
