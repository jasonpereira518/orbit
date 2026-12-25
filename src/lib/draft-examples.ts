/**
 * One of the person's own past messages, made fit to show a model as an example of how they
 * write. Pure: which messages are used is `@/lib/draft-examples-store`.
 */
import type { ComposeChannel } from "@/lib/compose-text";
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

/** Chinese, Japanese, Korean and Thai run a name into the letters around it. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
/** `\b` knows ASCII letters only. */
const LETTER = "[\\p{L}\\p{M}\\p{N}]";

/** A pattern for one name as a whole word, accents typed or not. Null under two letters: "A" is also a word. */
function spelling(name: string): string | null {
  const bare = name.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "");
  if ((bare.normalize("NFC").match(/\p{L}/gu) ?? []).length < 2) return null;
  const unspaced = UNSPACED.test(bare);
  const pattern = Array.from(bare.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " "), (ch) => {
    if (ch === " ") return unspaced ? "\\s*" : "\\s+";
    if (/['’‘]/.test(ch)) return "['’‘]";
    return /\p{L}/u.test(ch) ? `${ch}\\p{M}*` : ch.replace(/[.*+?^${}()|[\]\\]/, "\\$&");
  }).join("");
  return unspaced ? pattern : `(?<!${LETTER})${pattern}(?!${LETTER})`;
}

function withoutName(text: string, { fullName, preferredName }: { fullName: string; preferredName: string | null }): string {
  const parts = fullName.trim().split(/\s+/);
  // First, last and any between, but not the "de la" in one: those are everyday words.
  const own = parts.filter((part, i) => i === 0 || i === parts.length - 1 || !/^\p{Ll}/u.test(part));
  const spellings = [fullName, preferredName ?? "", ...own].flatMap((name) => spelling(name) ?? []);
  if (!spellings.length) return text;
  const name = `(?:${spellings.join("|")})`;
  return text
    .normalize("NFD")
    .replace(new RegExp(`${name}(?:[ \\t]*${name})*`, "giu"), "{name}")
    .normalize("NFC");
}

const CLOSING = /^(?:(?:\w+ )?(?:regards|wishes)|(?:many )?thanks|thank you|(?:all the )?best|cheers|sincerely|warmly|yours|take care|(?:talk|speak|see you) soon)\b/;
const isClosing = (line: string) => CLOSING.test(plainWords(line).join(" "));
const isNameLike = (line: string) => line.split(" ").every((word) => /^[\p{Lu}&]/u.test(word));
const canSignOff = (line: string) => /^[\p{L}\p{M} ,.'’&-]+$/u.test(line) && plainWords(line).length <= 4;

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
  // The cut takes the word it lands in with it, unless there is no space near, as in Japanese.
  const text = chars.length > MAX_CHARS ? chars.slice(0, MAX_CHARS).join("").replace(/\s+\S{0,30}$/, "") : whole;
  return { text, words, signOff: signOffOf(whole) };
}
