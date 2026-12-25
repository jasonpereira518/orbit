/**
 * Telling a person's own words from Orbit's drafts. Pure: what is stored, and when, is
 * `@/lib/own-words-store`.
 *
 * Their past messages become style examples, and one of those may really be an Orbit draft. The
 * two mistakes are not equal: taking their words for Orbit's loses one example, taking Orbit's
 * for theirs teaches Orbit its own voice. So every doubt here is settled as "not theirs".
 */
import { createHmac } from "node:crypto";
import { deriveKey, encryptionSecrets, KEY_PURPOSES } from "@/lib/secrets";

export const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
/**
 * With a scheme or "www.", or a host with a path ("linkedin.com/in/sam"). The lookbehind starts a
 * host only where one can start, or a long "a.a.a." is tried from every letter of it.
 */
export const URL = /(?:\b(?:https?:\/\/|www\.)\S+|(?<![a-z0-9.-])(?:[a-z0-9-]{1,63}\.)+[a-z]{2,}\/\S*)/gi;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;

/** Words in a row that make one run of a fingerprint. */
const RUN_WORDS = 4;
/** The share of a text's runs that must be known for it to be the same message, lightly edited. */
const MATCH_SHARE = 0.25;

/**
 * Just what the sender wrote in one message: cut at the first quoted reply, forward or
 * signature, without "> " lines, and with addresses, links and phone numbers blanked (contact
 * detail, not style).
 */
export function ownText(body: string): string {
  let t = `\n${body.replace(/\r\n?/g, "\n")}`;
  t = t.split(/\n[ \t]*On [^\n]{4,240}\n?[^\n]{0,120}wrote:[ \t]*\n/)[0]!;
  t = t.split(/\n-{2,}[ \t]*(?:Original|Forwarded) Message[ \t]*-{2,}/i)[0]!;
  t = t.split(/\nFrom: [^\n]+\n(?:Sent|Date): /)[0]!;
  t = t.split(/\n-- ?\n/)[0]!;
  t = t.split(/\nSent from my /)[0]!;
  return t
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .replace(EMAIL, " ")
    .replace(URL, " ")
    .replace(PHONE, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** One fixed locale, so every machine splits a text the same way. */
const WORDS = new Intl.Segmenter("en", { granularity: "word" });

/**
 * Lowercase, no punctuation. Apostrophes close up, because mail apps swap straight for curly.
 * Chinese, Japanese and Thai put no spaces between words, so a stretch of letters there is a
 * whole clause, and one changed character would make all of it new: each stretch is split again
 * by the segmenter. Never the whole text, where it would join "3.5" or "good.Let" into one word.
 */
export const plainWords = (text: string): string[] =>
  (text.normalize("NFKC").toLowerCase().replace(/['’‘]/g, "").match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).flatMap((stretch) =>
    Array.from(WORDS.segment(stretch), (word) => word.segment)
  );

/**
 * Whether at least half of a message's words, repeats included, are not in Orbit's last draft
 * of it. No draft: every word is theirs. A pasted link or quoted reply counts for nothing.
 */
export function isOwnWords(finalText: string, draft: string | null): boolean {
  const words = plainWords(ownText(finalText));
  const drafted = new Map<string, number>();
  for (const w of plainWords(draft ?? "")) drafted.set(w, (drafted.get(w) ?? 0) + 1);
  let own = 0;
  for (const w of words) {
    const left = drafted.get(w) ?? 0;
    if (left) drafted.set(w, left - 1);
    else own++;
  }
  return words.length > 0 && own * 2 >= words.length;
}

/** Every `size` words in a row, so a text still matches after a few of its words change. */
export function textRuns(text: string, size: number): string[] {
  const words = plainWords(text);
  return words.slice(size - 1).map((_, i) => words.slice(i, i + size).join(" "));
}

/** A message as its word runs, each once. Empty when it is too short to have one. */
export const messageRuns = (text: string): string[] => [...new Set(textRuns(ownText(text), RUN_WORDS))];

/**
 * `runs` hashed, one for one, with every key a kept hash may have been made with: the current one
 * first, then the one before it while `ENCRYPTION_SECRET_PREVIOUS` is set. Keyed, because four
 * ordinary words are quickly guessed, and salted with the person: the same words never match
 * across two people.
 * ponytail: once a rotation is over, what the old key made matches nothing, so a draft from before
 * it can pass for their own words if it is imported later. The text is gone, so it can't be hashed
 * again; keep the old key for this purpose alone if that ever matters.
 */
export const hashesOf = (userId: string, runs: string[]): string[][] =>
  encryptionSecrets().map((secret) => {
    const key = deriveKey(secret, KEY_PURPOSES.ownWords);
    return runs.map((run) => createHmac("sha256", key).update(`${userId}\0${run}`).digest("hex").slice(0, 16));
  });

/** `runs` as they are kept. Sorted, since overlapping runs in their order would spell out the message's shape. */
export const hashRuns = (userId: string, runs: string[]): string[] => hashesOf(userId, runs)[0].sort();

/** A message as it is kept: hashes of its word runs. */
export const fingerprint = (userId: string, text: string): string[] => hashRuns(userId, messageRuns(text));

/** Whether `shared` of a text's `all` runs make it the same message. */
export const isSameMessage = (shared: number, all: number): boolean => all > 0 && shared >= all * MATCH_SHARE;

export const matchesRuns = (runs: string[], known: ReadonlySet<string>): boolean =>
  isSameMessage(runs.filter((r) => known.has(r)).length, runs.length);
