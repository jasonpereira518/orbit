/**
 * The exact words behind a citation: where they sit in the source, and how to open them later.
 *
 * An answer stores positions and fingerprints, never the words, so a deleted note still leaves
 * nothing behind and what a chip shows is always read from the live record. `pinPassages` runs
 * once, when the answer is saved; `openPassages` runs each time a chip is opened.
 *
 * Everything is by sentence. Search cuts a passage at a word count, and "she'll introduce me to
 * Priya once…" hides the very condition a reader needs; and an edit to one sentence of a note
 * says nothing about the others.
 *
 * Both halves work on text flattened the way the prompt flattens it (`sanitizeProfileLine`),
 * because that is the form the model was shown, with any other white space made one space too.
 *
 * Pure: the database half is `@/lib/chat-evidence-snippet`.
 */
import { createHash } from "node:crypto";
import type { PinnedPassage, PinnedSpan } from "@/lib/chat-evidence";
import { sanitizeProfileLine } from "@/lib/contact-profile-format";
import { FTS_STOPWORDS } from "@/lib/search-tokens";

/** A source's text by field, as it reads now. */
export type SourceParts = Readonly<Record<string, string | null | undefined>>;

/** What fits on the card a chip opens. */
const CARD_CHARS = 600;

/** A sentence longer than this is taken in pieces: notes and transcripts can go on with no full stop. */
const PIECE_CHARS = 240;

type Range = { start: number; end: number };
type Piece = Range & { part: string };

const sentences = new Intl.Segmenter("und", { granularity: "sentence" });
const words = new Intl.Segmenter("und", { granularity: "word" });
const flat = (text: string | null | undefined) => sanitizeProfileLine(text ?? "").replace(/\s+/g, " ").trim();
const fingerprint = (text: string) => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
const size = ({ start, end }: Range) => end - start;

/** Where each line of the source begins once flattened: a list has no full stops to break at. */
function lineStarts(source: string, text: string): number[] {
  const starts = [0];
  let from = 0;
  for (const line of source.split(/[\r\n]+/)) {
    const at = text.indexOf(flat(line), from);
    if (at > from) starts.push(at);
    if (at >= 0) from = at + flat(line).length;
  }
  return starts;
}

function splitSentences(part: string, text: string, source: string): Piece[] {
  const starts = lineStarts(source, text);
  const lines = starts.map((at, i) => ({ at, line: text.slice(at, starts[i + 1]) }));
  const found = lines.flatMap(({ at, line }) => [...sentences.segment(line)].map((s) => ({ index: at + s.index, segment: s.segment })));
  const out: Piece[] = [];
  for (const { index, segment } of found) {
    let start = index;
    const end = index + segment.trimEnd().length;
    while (end - start > PIECE_CHARS) {
      const space = text.lastIndexOf(" ", start + PIECE_CHARS);
      const cut = space > start ? space : start + PIECE_CHARS;
      out.push({ part, start, end: cut });
      start = cut === space ? cut + 1 : cut;
    }
    if (end > start) out.push({ part, start, end });
  }
  return out;
}

/** Between two fragments of a search excerpt (`ts_headline`), and in what people type. */
const GAP = " ... ";

/**
 * Each fragment where it comes after the one before it, or null when one is not there. Taken in
 * the longest runs the text really has, so dots the writer typed stay part of their sentence:
 * by itself, the "yes" of "about it ... yes ... she is in" is also in "yesterday".
 */
function findInOrder(text: string, fragments: string[]): Range[] | null {
  const out: Range[] = [];
  let from = 0;
  for (let i = 0; i < fragments.length; ) {
    let next = fragments.length;
    let start = -1;
    let run = "";
    for (; next > i; next--) {
      run = fragments.slice(i, next).join(GAP);
      start = text.indexOf(run, from);
      if (start >= 0) break;
    }
    if (start < 0) return null;
    from = start + run.length;
    out.push({ start, end: from });
    i = next;
  }
  return out.length ? out : null;
}

/**
 * Where an excerpt sits. It can carry things the source does not: the date line a search passage
 * opens with (`chunkHeader`), the "…" of a trimmed window, and the gap between two fragments.
 * All of it is found or none: half an excerpt could be the half that says something else.
 */
function locate(texts: ReadonlyMap<string, string>, shown: string): Piece[] {
  for (const cut of [shown, shown.slice(shown.indexOf("\n") + 1)]) {
    const fragments = flat(cut)
      .replace(/^…|…$/g, "")
      .split(GAP)
      .map((fragment) => fragment.trim())
      .filter(Boolean);
    for (const [part, text] of texts) {
      const found = findInOrder(text, fragments);
      if (found) return found.map((range) => ({ part, ...range }));
    }
  }
  return [];
}

/** The words that say something, by how they start: "offered" meets "offer", in any script. */
const wordStarts = (text: string) =>
  new Set(
    [...words.segment(text.toLowerCase())]
      .map(({ segment, isWordLike }) => (isWordLike ? segment.replace(/['’].*/, "") : ""))
      .filter((word) => (word.length > 1 || /\d/.test(word)) && !FTS_STOPWORDS.has(word))
      .map((word) => word.slice(0, 5))
  );

/**
 * Everything that was shown, when it fits on the card. Otherwise the sentences that share the
 * most with the ones the citation backs, a rare word counting for more: the model does not say
 * which words it used, so this is the closest match among those it really saw. Each claim takes
 * one in turn, so the first of three does not use up the card, and what room is left goes to
 * the sentences around them.
 */
function fitCard(shown: Piece[], texts: ReadonlyMap<string, string>, claims: readonly string[]): Piece[] {
  if (shown.reduce((total, piece) => total + size(piece), 0) <= CARD_CHARS) return shown;

  const said = shown.map(({ part, start, end }) => wordStarts(texts.get(part)!.slice(start, end)));
  const seenIn = new Map<string, number>();
  for (const set of said) for (const word of set) seenIn.set(word, (seenIn.get(word) ?? 0) + 1);

  const kept = new Set<number>();
  let room = CARD_CHARS;
  const fits = (i: number) => kept.has(i) || size(shown[i]) <= room;
  const keep = (i: number) => {
    if (kept.has(i) || !fits(i)) return;
    kept.add(i);
    room -= size(shown[i]);
  };

  let open = claims.map((claim) => ({ left: wordStarts(claim), picked: false }));
  while (open.length) {
    open = open.filter((claim) => {
      let best = -1;
      let bestScore = 0;
      said.forEach((set, i) => {
        if (!fits(i)) return;
        const hits = [...claim.left].filter((word) => set.has(word));
        // One shared word can be chance: it is enough for a claim's first sentence only.
        if (hits.length < (claim.picked ? 2 : 1)) return;
        const score = hits.reduce((total, word) => total + 1 / seenIn.get(word)!, 0);
        if (score > bestScore) [best, bestScore] = [i, score];
      });
      if (best < 0) return false;
      keep(best);
      for (const word of said[best]) claim.left.delete(word);
      claim.picked = true;
      return true;
    });
  }

  if (!kept.size) for (let i = 0; i < shown.length && fits(i); i++) keep(i);
  const touch = (a?: Piece, b?: Piece) => Boolean(a && b && a.part === b.part && b.start <= a.end + 1);
  for (const i of [...kept]) {
    if (touch(shown[i], shown[i + 1])) keep(i + 1);
    if (touch(shown[i - 1], shown[i])) keep(i - 1);
  }
  return shown.filter((_, i) => kept.has(i));
}

/**
 * Place the words an answer was shown in their source, by the sentences they fall in. `claims`
 * are the answer's own sentences that cite it. Empty when none of the words are there.
 */
export function pinPassages(parts: SourceParts, shown: readonly string[], claims: readonly string[]): PinnedPassage[] {
  const texts = new Map(Object.entries(parts).map(([part, text]) => [part, flat(text)] as const));
  const found = shown.flatMap((text) => locate(texts, text));
  const pieces = [...texts].flatMap(([part, text]) => {
    const ranges = found.filter((range) => range.part === part);
    if (!ranges.length) return [];
    return splitSentences(part, text, parts[part] ?? "").filter((piece) => ranges.some((r) => r.start < piece.end && piece.start < r.end));
  });

  const pinned = new Map<string, PinnedPassage>();
  for (const { part, start, end } of fitCard(pieces, texts, claims)) {
    const text = texts.get(part)!;
    const sentence = text.slice(start, end);
    const passage = pinned.get(part) ?? { part, version: fingerprint(text), spans: [] };
    passage.spans.push({ start, length: end - start, sum: checksum(sentence), hash: fingerprint(sentence) });
    pinned.set(part, passage);
  }
  return [...pinned.values()];
}

/** A prime under 2^26 and a base over any character code, so every step below stays exact. */
const MOD = 67_108_859;
const BASE = 65_537;

function checksum(text: string): number {
  let sum = 0;
  for (let i = 0; i < text.length; i++) sum = (sum * BASE + text.charCodeAt(i)) % MOD;
  return sum;
}

/** A letter or digit, in the scripts where two side by side are one word or number. */
const RUNS_ON = /[\p{Lu}\p{Ll}\p{Nd}]/u;
const insideWord = (text: string, at: number) => RUNS_ON.test(text.charAt(at - 1)) && RUNS_ON.test(text.charAt(at));

/**
 * A sentence's place in text that was edited since, or null when it is no longer there. The
 * checksum moves along one character at a time, so a long note takes milliseconds; the real
 * fingerprint is worked out only where it agrees. "The budget is 9" is not in "the budget is 90k".
 */
function findMoved(text: string, { length, sum, hash }: PinnedSpan): Range | null {
  if (length > text.length) return null;
  let lead = 1;
  for (let i = 1; i < length; i++) lead = (lead * BASE) % MOD;
  let here = checksum(text.slice(0, length));
  for (let start = 0; ; start++) {
    const end = start + length;
    if (here === sum && !insideWord(text, start) && !insideWord(text, end) && fingerprint(text.slice(start, end)) === hash) {
      return { start, end };
    }
    if (end >= text.length) return null;
    const without = here + MOD - ((text.charCodeAt(start) * lead) % MOD);
    here = (without * BASE + text.charCodeAt(end)) % MOD;
  }
}

/**
 * What became of the words an answer was shown: `edited` around them, only `partly` there, or
 * `gone` from the source.
 */
export type PassageChange = "edited" | "partly" | "gone" | null;

/**
 * The pinned words as the source has them now. Null when none of them are left: the caller says
 * so, and never passes other words off as cited.
 */
export function readPassages(
  parts: SourceParts,
  passages: readonly PinnedPassage[]
): { text: string; change: Exclude<PassageChange, "gone"> } | null {
  let change: Exclude<PassageChange, "gone"> = null;
  const excerpts: { words: string; opens: boolean; closes: boolean }[] = [];
  for (const { part, version, spans } of passages) {
    const text = flat(parts[part]);
    const same = fingerprint(text) === version;
    const found = spans
      .map((span) => (same ? { start: span.start, end: span.start + span.length } : findMoved(text, span)))
      .filter((range) => range !== null)
      .sort((a, b) => a.start - b.start);
    if (found.length < spans.length) change = "partly";
    else if (!same) change ??= "edited";

    // Sentences that still follow one another read on; a gap between two is marked.
    const runs: Range[] = [];
    for (const { start, end } of found) {
      const last = runs.at(-1);
      if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
      else runs.push({ start, end });
    }
    for (const { start, end } of runs) {
      excerpts.push({ words: text.slice(start, end), opens: start === 0, closes: end >= text.length });
    }
  }
  if (!excerpts.length) return null;
  const text = `${excerpts[0].opens ? "" : "… "}${excerpts.map((e) => e.words).join(" … ")}${excerpts.at(-1)!.closes ? "" : " …"}`;
  return { text, change };
}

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
  if (read) return { snippet: read.text, change: read.change };
  return { snippet: flat(parts[passages[0].part]).slice(0, CARD_CHARS) || live, change: "gone" };
}
