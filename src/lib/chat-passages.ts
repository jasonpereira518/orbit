/**
 * The exact words behind a citation: where they sit in the source, and how to open them later.
 *
 * An answer stores positions and fingerprints, never the words, so a deleted note still leaves
 * nothing behind and what a chip shows is always read from the live record. `pinPassages` runs
 * once, when the answer is saved; `readPassages` runs each time a chip is opened.
 *
 * Both work on text flattened the way the prompt flattens it (`sanitizeProfileLine`), because
 * that is the form the model was shown.
 *
 * Pure: the database half is `@/lib/chat-evidence-snippet`.
 */
import { createHash } from "node:crypto";
import type { PinnedPassage, PinnedSpan } from "@/lib/chat-evidence";
import { sanitizeProfileLine } from "@/lib/contact-profile-format";
import { pickNoteWindow } from "@/lib/note-window";
import { contentTokens } from "@/lib/search-tokens";

/** A source's text by field, as it reads now. */
export type SourceParts = Readonly<Record<string, string | null | undefined>>;

/** What fits on the card a chip opens. */
export const CARD_CHARS = 600;

/** How far an excerpt may grow on each side to reach the edge of a sentence. */
const SENTENCE_REACH = 120;

/** Past this a moved passage is not looked for: it takes one hash per character. */
const MAX_SEARCH_CHARS = 50_000;

type Range = { part: string; start: number; end: number };

const flat = (text: string | null | undefined) => sanitizeProfileLine(text ?? "");
const fingerprint = (text: string) => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);

/**
 * Where an excerpt sits. It can carry things the source does not: the date line a search passage
 * opens with (`chunkHeader`), the "…" of a trimmed window, and the " ... " that `ts_headline`
 * puts between two fragments. Each is dropped only when the words are not found with it.
 */
function locate(parts: ReadonlyMap<string, string>, shown: string): Range[] {
  for (const candidate of [shown, shown.slice(shown.indexOf("\n") + 1)]) {
    const words = flat(candidate).replace(/^…|…$/g, "").trim();
    if (!words) continue;
    for (const [part, text] of parts) {
      const start = text.indexOf(words);
      if (start >= 0) return [{ part, start, end: start + words.length }];
    }
  }
  const fragments = shown.split(" ... ");
  return fragments.length > 1 ? fragments.flatMap((fragment) => locate(parts, fragment)) : [];
}

const size = (range: Range) => range.end - range.start;

/** Ranges in reading order, with the ones that touch or overlap joined. */
function merge(ranges: Range[], order: string[]): Range[] {
  const sorted = [...ranges].sort((a, b) => order.indexOf(a.part) - order.indexOf(b.part) || a.start - b.start);
  const out: Range[] = [];
  for (const range of sorted) {
    const last = out.at(-1);
    if (last?.part === range.part && range.start <= last.end + 1) last.end = Math.max(last.end, range.end);
    else out.push({ ...range });
  }
  return out;
}

/**
 * Rounded out to whole sentences where one ends nearby. Search cuts a passage at a word count,
 * and "she'll introduce me to Priya once…" hides the very condition a reader needs.
 */
function toSentences({ part, start, end }: Range, text: string): Range {
  const before = text.slice(Math.max(0, start - SENTENCE_REACH), start);
  const lastEnd = [...before.matchAll(/[.!?]["”’)]*\s+/g)].at(-1);
  if (lastEnd) start += lastEnd.index + lastEnd[0].length - before.length;
  else if (before.length === start) start = 0;

  if (!/[.!?]["”’)]*$/.test(text.slice(start, end))) {
    const after = text.slice(end, end + SENTENCE_REACH);
    const nextEnd = /[.!?]["”’)]*(?=\s|$)/.exec(after);
    if (nextEnd) end += nextEnd.index + nextEnd[0].length;
    else if (end + after.length === text.length) end = text.length;
  }
  return { part, start, end };
}

/** The part of a long range that shares the most words with the claim, no larger than the card. */
function closestWindow({ part, start: from, end: to }: Range, text: string, claim: string): Range {
  const long = text.slice(from, to);
  const { text: window, offset } = pickNoteWindow(long, claim, CARD_CHARS - 2 * SENTENCE_REACH);
  const words = window.replace(/^…/, "");
  const start = from + Math.max(0, long.indexOf(words, offset));
  return toSentences({ part, start, end: start + words.length }, text);
}

/**
 * Everything that was shown, when it fits on the card. Otherwise the parts that share the most
 * words with the sentence the citation backs: the model does not say which words it used, so
 * this is the closest match among the words it really saw, never something it did not see.
 */
function fitCard(ranges: Range[], texts: ReadonlyMap<string, string>, claim: string): Range[] {
  if (ranges.reduce((total, range) => total + size(range), 0) <= CARD_CHARS) return ranges;

  const terms = contentTokens(claim);
  const scored = ranges
    .map((range) => {
      const text = texts.get(range.part)!;
      const cut = size(range) <= CARD_CHARS ? range : closestWindow(range, text, claim);
      const lower = text.slice(cut.start, cut.end).toLowerCase();
      return { ...cut, score: terms.filter((t) => lower.includes(t)).length };
    })
    .sort((a, b) => b.score - a.score);

  const kept: Range[] = [];
  let room = CARD_CHARS;
  for (const range of scored) {
    if (kept.length && (range.score === 0 || size(range) > room)) continue;
    kept.push(range);
    room -= size(range);
  }
  return kept;
}

/** Place the words an answer was shown in their source. Empty when none of them are there. */
export function pinPassages(parts: SourceParts, shown: readonly string[], claim: string): PinnedPassage[] {
  const texts = new Map(Object.entries(parts).map(([part, text]) => [part, flat(text)] as const));
  const order = [...texts.keys()];
  const found = shown.flatMap((text) => locate(texts, text)).map((range) => toSentences(range, texts.get(range.part)!));

  const pinned = new Map<string, PinnedPassage>();
  for (const { part, start, end } of merge(fitCard(merge(found, order), texts, claim), order)) {
    const text = texts.get(part)!;
    const passage = pinned.get(part) ?? { part, version: fingerprint(text), spans: [] };
    passage.spans.push({ start, length: end - start, hash: fingerprint(text.slice(start, end)) });
    pinned.set(part, passage);
  }
  return [...pinned.values()];
}

/** A span's place in text that was edited since, or -1 when its words are no longer there. */
function findMoved(text: string, span: PinnedSpan): number {
  if (text.length > MAX_SEARCH_CHARS) return -1;
  for (let start = 0; start + span.length <= text.length; start++) {
    if (fingerprint(text.slice(start, start + span.length)) === span.hash) return start;
  }
  return -1;
}

/** What became of the words an answer used: `edited` around them, or `gone` from the source. */
export type PassageChange = "edited" | "gone" | null;

/**
 * What a chip shows. The cited words when they are still there; otherwise what the same field
 * says now, marked so the reader is told it is not what the answer was based on. `live` is the
 * source at a glance: it stands in for an emptied field, and is all that an answer saved before
 * passages were pinned can show, with no claim either way.
 */
export function openPassages(
  parts: SourceParts,
  passages: readonly PinnedPassage[] | undefined,
  live: string
): { snippet: string; change: PassageChange } {
  if (!passages?.length) return { snippet: live, change: null };
  const read = readPassages(parts, passages);
  if (read) return { snippet: read.text, change: read.changed ? "edited" : null };
  return { snippet: flat(parts[passages[0].part]).slice(0, CARD_CHARS) || live, change: "gone" };
}

/**
 * The pinned words as the source has them now, and whether the source was edited since. Null
 * when none of them are left: the caller says so, and never passes other words off as cited.
 */
export function readPassages(
  parts: SourceParts,
  passages: readonly PinnedPassage[]
): { text: string; changed: boolean } | null {
  let changed = false;
  const excerpts: { words: string; opens: boolean; closes: boolean }[] = [];
  for (const { part, version, spans } of passages) {
    const text = flat(parts[part]);
    const same = fingerprint(text) === version;
    if (!same) changed = true;
    for (const span of spans) {
      const start = same ? span.start : findMoved(text, span);
      if (start < 0) continue;
      const end = start + span.length;
      excerpts.push({ words: text.slice(start, end).trim(), opens: start === 0, closes: end >= text.length });
    }
  }
  if (!excerpts.length) return null;
  const text = `${excerpts[0].opens ? "" : "…"}${excerpts.map((e) => e.words).join(" … ")}${excerpts.at(-1)!.closes ? "" : "…"}`;
  return { text, changed };
}
