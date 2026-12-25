/**
 * One of the person's own past messages, made fit to show a model as an example of how they
 * write. Pure: which messages are used is `@/lib/draft-examples-store`.
 */
import type { ComposeChannel } from "@/lib/compose-text";
import { nameTokens } from "@/lib/names/key";
import { sameGivenName } from "@/lib/names/nicknames";
import { formatPersonName, HONORIFICS } from "@/lib/names/parse";
import { ownText, plainWords } from "@/lib/own-words";

export type VoiceExample = {
  id: string;
  contactId: string;
  /** Null for anything but an email or a LinkedIn message. */
  channel: ComposeChannel | null;
  /** It went to someone in their inner or middle ring. */
  close: boolean;
  text: string;
  /** In the whole message, before the cut. */
  words: number;
  signOff: string | null;
};

/** Shorter than this shows nothing of how they write. */
const MIN_WORDS = 8;
const MAX_CHARS = 600;
/** A name within this many words is a greeting. */
const OPENING_WORDS = 3;

/** Chinese, Japanese, Korean and Thai run a name into the letters around it. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
/** `\b` knows ASCII letters only. */
const LETTER = "[\\p{L}\\p{M}\\p{N}]";

/**
 * A pattern for one name as a whole word, accents typed or not. Null under two letters: "A" is also a word.
 * Not so in the scripts above, where a mark makes another letter (か, が), and so does a last
 * consonant (수지, 수집): there nothing may be left over at the end.
 */
function spelling(name: string): string | null {
  const bare = name.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "");
  if ((bare.normalize("NFC").match(/\p{L}/gu) ?? []).length < 2) return null;
  const unspaced = UNSPACED.test(bare);
  const stored = bare.normalize("NFD").replace(/\s+/g, " ");
  const pattern = Array.from(unspaced ? stored : stored.replace(/\p{M}/gu, ""), (ch) => {
    if (ch === " ") return unspaced ? "\\s*" : "\\s+";
    if (/['’‘]/.test(ch)) return "['’‘]";
    return !unspaced && /\p{L}/u.test(ch) ? `${ch}\\p{M}*` : ch.replace(/[.*+?^${}()|[\]\\]/, "\\$&");
  }).join("");
  return unspaced ? `${pattern}(?![\\p{M}\\u11A8-\\u11FF])` : `(?<!${LETTER})${pattern}(?!${LETTER})`;
}

const isLower = (name: string) => /^\p{Ll}/u.test(name);

/**
 * The recipient's names as `{name}`: the full name in any case, a part of it or a nickname only
 * with a capital, because "will" and "long" are words too. Somebody who opens with it in lower
 * case ("hey priya,") writes names that way, so then that part goes throughout.
 * ponytail: "hi will, i will be in town", all in lower case, loses both; telling them apart takes
 * grammar.
 */
function withoutName(text: string, { fullName, preferredName }: { fullName: string; preferredName: string | null }): string {
  // Full-width brackets, as in "王小明（Kevin）", become plain ones, which tidying knows.
  const typed = fullName.replace(/[（）［］]/g, (bracket) => bracket.normalize("NFKC")).trim();
  // Without "Dr.", "PhD" or a company, which are no part of a name.
  const person = formatPersonName(typed);
  const parts = person?.fullName.split(" ") ?? [];
  // First, last and any between, but not the "de la" in one: those are everyday words.
  const own = parts.filter((part, i) => i === 0 || i === parts.length - 1 || !isLower(part));
  // Tidying drops what is in brackets, which can be what they are called: "Wei Zhang (Victor)".
  const bracketed = [...typed.matchAll(/[([{]([^)\]}]*)/g)].flatMap(([, inside]) => inside.split(/\s+/))
    // Lower case is "she / her" and the like, unless the whole name is stored that way.
    .filter((word) => !isLower(word) || !/\p{Lu}/u.test(typed));
  // The first word as typed too: "Robert Hale, Stanford" is tidied to start with the school. Not a
  // title, or "Dr." goes from every other doctor's name.
  const first = typed.split(/\s+/).find((word) => !HONORIFICS.has(word.toLowerCase().replace(/\./g, "")));
  const given = [person?.firstName ?? "", first ?? "", preferredName ?? ""];
  const nicknames = [...new Set(text.match(/[\p{L}\p{M}]+/gu))].filter((word) => given.some((name) => sameGivenName(word, name)));
  // Group 1 is the full name, as stored or tidied, which one word alone can't be; (?!) matches nothing.
  const full = [fullName, person?.fullName ?? ""].flatMap((whole) => (/\S\s+\S/.test(whole) && spelling(whole)) || []);
  const name = [`(${full.join("|") || "(?!)"})`, ...[preferredName ?? "", ...own, ...bracketed, ...nicknames].flatMap((part) => spelling(part) ?? [])].join("|");
  const sent = text.normalize("NFD");
  // Only the first name found can open a message, with any part right beside it: in "hey tom, long
  // time no see" to Tom Long, "long" is the third word.
  const found = new RegExp(`(?:${name})(?:[ \\t]+(?:${name}))*`, "iu").exec(sent);
  const opening = found && plainWords(sent.slice(0, found.index)).length < OPENING_WORDS ? found[0] : "";
  const opened = new Set(opening.split(/\s+/).filter(isLower).flatMap((part) => nameTokens(part)));
  return sent
    .replace(new RegExp(name, "giu"), (part: string, whole?: string) =>
      whole || !isLower(part) || nameTokens(part).every((token) => opened.has(token)) ? "{name}" : part
    )
    .replace(/\{name\}(?:[ \t]*\{name\})+/g, "{name}")
    .normalize("NFC");
}

const CLOSING = /^(?:(?:\w+ )?(?:regards|wishes)|(?:many )?thanks|thank you|(?:all the )?best|cheers|sincerely|warmly|yours|take care|(?:talk|speak|see you) soon)\b/;
const isClosing = (line: string) => CLOSING.test(plainWords(line).join(" "));
const isNameLike = (line: string) => line.split(" ").every((word) => /^[\p{Lu}&]/u.test(word));
/** Only a closing may be excited: "Thanks!" signs a message, "Congrats!" doesn't. */
const canSignOff = (line: string) =>
  /^[\p{L}\p{M} ,.'’&-]+$/u.test(isClosing(line) ? line.replace(/!+$/, "") : line) && plainWords(line).length <= 4;

/** How a message is signed: its last one to three short lines, from the closing ("Thanks,") or else a name. */
function signOffOf(text: string): string | null {
  const lines = text.split("\n").filter(Boolean).slice(-3);
  const end = lines.slice(lines.findLastIndex((line) => !canSignOff(line)) + 1);
  const closing = end.findIndex(isClosing);
  const from = closing >= 0 ? closing : end.findIndex(isNameLike);
  return from >= 0 ? end.slice(from).join("\n") : null;
}

/** One sent message as an example: only what they wrote, without the recipient's name or any contact detail. Null when too little is left. */
export function cleanExample(
  raw: string,
  person: { fullName: string; preferredName: string | null }
): Pick<VoiceExample, "text" | "words" | "signOff"> | null {
  const whole = withoutName(ownText(raw), person);
  const words = plainWords(whole).length;
  if (words < MIN_WORDS) return null;
  const chars = Array.from(whole);
  // The cut takes the word it lands in with it. With no space near, as in Japanese, only a placeholder.
  const text = chars.length > MAX_CHARS ? chars.slice(0, MAX_CHARS).join("").replace(/\s+\S{0,30}$|\{\w*$/, "") : whole;
  return { text, words, signOff: signOffOf(whole) };
}
