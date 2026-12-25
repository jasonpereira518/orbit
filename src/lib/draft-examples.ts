/**
 * One of the person's own past messages, made fit to show a model as an example of how they
 * write. Pure: which messages are used is `@/lib/draft-examples-store`.
 */
import type { ClosenessTier } from "@/db/schema";
import { fenceUntrusted } from "@/lib/ai-security";
import type { ComposeChannel } from "@/lib/compose-text";
import { EVERYDAY_WORDS } from "@/lib/everyday-words";
import type { Habits } from "@/lib/message-format";
import { nameTokens } from "@/lib/names/key";
import { sameGivenName } from "@/lib/names/nicknames";
import { formatPersonName, HONORIFICS } from "@/lib/names/parse";
import { hashesOf, hashRuns, ownText, plainWords, textRuns } from "@/lib/own-words";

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
 * The recipient's names as `{name}` where one stood in lower case and `{Name}` anywhere else, so
 * that how this person types a name still shows. The full name goes in any case, a part of it or a
 * nickname only with a capital, because "will" and "long" are words too. Somebody who opens with it
 * in lower case ("hey priya,") writes names that way, so then that part goes throughout.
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
      whole || !isLower(part) || nameTokens(part).every((token) => opened.has(token))
        ? isLower(part) ? "{name}" : "{Name}"
        : part
    )
    .replace(/(\{name\})(?:[ \t]*\{name\})+/gi, "$1")
    .normalize("NFC");
}

const CLOSING = /^(?:(?:\w+ )?(?:regards|wishes)|(?:many )?thanks|thank you|(?:all the )?best|cheers|sincerely|warmly|yours|take care|(?:talk|speak|see you) soon)\b/;
const isClosing = (line: string) => CLOSING.test(plainWords(line).join(" "));
const isNameLike = (line: string) => line.split(" ").every((word) => /^[\p{Lu}&]/u.test(word));
/** Only a closing may be excited: "Thanks!" signs a message, "Congrats!" doesn't. */
const canSignOff = (line: string) =>
  /^[\p{L}\p{M} ,.'’&-]+$/u.test(isClosing(line) ? line.replace(/!+$/, "") : line) && plainWords(line).length <= 4;

/**
 * Where the sign-off starts: among the last three lines that fit, at the closing ("Thanks,") or
 * else a name. -1 for none. Right above a name in the last line, one or two words and a comma are
 * a closing no list knows ("later,"), but not in the first line: that greets.
 */
function signOffAt(lines: string[], fits: (line: string) => boolean): number {
  const tail = Math.max(0, lines.length - 3);
  const from = tail + lines.slice(tail).findLastIndex((line) => !fits(line)) + 1;
  const closing = lines.findIndex((line, i) => i >= from && isClosing(line));
  if (closing >= 0) return closing;
  const above = lines.length - 2;
  const unlisted = above > 0 && /^\S+(?: \S+)?,$/.test(lines[above]) && isNameLike(lines[above + 1]) ? above : -1;
  return lines.findIndex((line, i) => i >= from && (i === unlisted || isNameLike(line)));
}

/** How a message is signed: its last one to three short lines. */
function signOffOf(text: string): string | null {
  const lines = text.split("\n").filter(Boolean);
  const at = signOffAt(lines, canSignOff);
  return at >= 0 ? lines.slice(at).join("\n") : null;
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

/* ------------------------------------------------------------------- the prompt ---- */

/** `EXAMPLES_RULE` has this too, but with chat messages right above it a model runs an email together like one. */
const EMAIL_LAYOUT =
  "Some of these messages were not emails: take their words, never their layout. This message is an email. Its greeting stands alone on the first line, the text starts below it, and a closing and a name, if it has them, stand on lines of their own at the end.";

/**
 * One or two words and the name at the very start: "yo {name}, " or "Hey {Name} ". Not "loved
 * {name}'s photos" or "you around {name}?", and two people are left to `GREETING`.
 */
const OPENING =
  /^[\p{L}\p{M}'’]+(?:,?[^\S\n]+[\p{L}\p{M}'’]+)?,?[^\S\n]+\{name\}(?:[^\S\n]*[,.!:;…–—-]+(?=[\s\p{L}]|$)|(?=\s|$)(?![^\S\n]+(?:and|&)\s))/iu;

/** A chat message with its greeting on its own line, as an email has it: told only in words, a model still ran the two together. */
function greetingApart(text: string): string {
  const greeting = (OPENING.exec(text) ?? GREETING.exec(text))?.[0] ?? "";
  const rest = text.slice(greeting.length);
  return greeting && /^[^\S\n]*\S/.test(rest) ? `${greeting}\n\n${rest.trimStart()}` : text;
}

/** The examples as the model sees them. Only here are they laid out for the draft: what is checked and counted is `text`. */
export function examplesBlock(examples: VoiceExample[], channel: ComposeChannel | null): string {
  const foreign = (example: VoiceExample) => channel === "email" && example.channel !== "email";
  const blocks = examples.map((example) => fenceUntrusted("EXAMPLE", foreign(example) ? greetingApart(example.text) : example.text));
  if (examples.some(foreign)) blocks.push(EMAIL_LAYOUT);
  return blocks.join("\n\n");
}

/** The people who get the person's own format: everyone else keeps the house's. */
export const isClose = (tier: ClosenessTier | null): boolean => tier === "inner" || tier === "mid";

const LAYOUT_RULE =
  "- Layout stays with the rules above too: the line breaks, and in an email the greeting and the sign-off on lines of their own, even where the examples run everything together.";
const NO_REUSE_RULE = "- Never reuse a sentence, fact or name from an example: none of it has to do with this message.";
const WRITTEN_RULE = "- When a message is already written, the examples only guide words that you add to it.";

/** Goes with `examplesBlock`, after the house rules. It quotes no sentence of ours, which a model would copy. */
export const EXAMPLES_RULE = `- Between the EXAMPLE markers are messages this person wrote to other people. They show how this person writes: match how they greet, whether they start sentences with a capital letter, how long their sentences are, how direct they are and which words they reach for.
- The examples decide the greeting, capital letters, tone and wording only, and win over the rules above on those: where a rule above gives the words of the greeting, use this person's instead. Length, sign-off, the ask and the bans stay with the rules above.
${LAYOUT_RULE}
${NO_REUSE_RULE} {name} and {Name} stand for whoever they wrote to: {name} where this person typed the name in lower case, {Name} where they typed it with a capital. Never write either: use the name of the person this message is to, in lower case if the examples have {name} and with its capital if they have {Name}.
${WRITTEN_RULE}`;

/** The same for somebody they don't know well: a "yo" to a friend is no greeting for a near stranger. */
const DISTANT_RULE = `- Between the EXAMPLE markers are messages this person wrote to other people. They show how this person writes: match how long their sentences are, how direct they are and which words they reach for.
- The examples decide tone and wording only, and win over the rules above on those. The greeting, capital letters, length, sign-off, the ask and the bans stay with the rules above. This person's own greeting and lower case are for people they know well, and this message is not to one of them: start every sentence with a capital.
${LAYOUT_RULE}
${NO_REUSE_RULE} {name} and {Name} stand for whoever they wrote to. Never write either: use the name of the person this message is to, with its capital.
${WRITTEN_RULE}`;

export const examplesRule = (tier: ClosenessTier | null): string => (isClose(tier) ? EXAMPLES_RULE : DISTANT_RULE);

/* ---------------------------------------------------------------------- habits ---- */

/** The usual length, as a range around the median; null from fewer than two messages. */
function usualWords(examples: VoiceExample[], channel: ComposeChannel): [number, number] | null {
  if (examples.length < 2) return null;
  const sorted = examples.map((example) => example.words).sort((a, b) => a - b);
  const median = (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
  const [floor, ceiling] = channel === "email" ? [15, 150] : [0, 100];
  const end = (share: number) => Math.min(ceiling, Math.max(floor, Math.round((median * share) / 5) * 5));
  return [end(0.75), end(1.25)];
}

/** The sign-off on two or more of them, as the first has it. Case and punctuation don't set two apart. */
function usualSignOff(examples: VoiceExample[]): string | null {
  const keys = examples.map((example) => (example.signOff ? plainWords(example.signOff).join(" ") : ""));
  const at = keys.findIndex((key, i) => key && keys.indexOf(key, i + 1) >= 0);
  // No draft has an exclamation mark, theirs included.
  return at >= 0 ? examples[at].signOff!.replace(/!+/g, "") : null;
}

/**
 * What a draft to someone they know takes from how they write. Null for anyone further out, and
 * when the examples show no habit: the house format stands.
 */
export function habitsOf(examples: VoiceExample[], to: { channel: ComposeChannel | null; tier: ClosenessTier | null }): Habits | null {
  const { channel, tier } = to;
  if (!channel || !isClose(tier)) return null;
  const own = examples.filter((example) => example.channel === channel);
  const words = usualWords(own, channel);
  const signOff = channel === "email" ? usualSignOff(own) : null;
  return words || signOff ? { words, signOff } : null;
}

/* ------------------------------------------------------------------ no copying ---- */

/**
 * What a draft must not repeat from the examples it was shown: a fact about one person has no
 * place in a message to another. Hashes only, because an overnight batch stores it.
 */
export type Avoid = { runs: string[]; names: string[] };

/** Words in a row that make a draft a copy. */
const COPY_WORDS = 6;
/** The most words a name can stand as, where an example has `{name}` or `{Name}`. */
const NAME_WORDS = 3;

/** "Hi Sam," at the start, whether the message goes on after it or not. */
const GREETING = /^(?:hi|hey|hello|dear|good (?:morning|afternoon|evening))(?![\p{L}\p{N}])(?:[ \t]+(?:(?:dr|mrs?|ms|mx|prof)\.|[^\s,.!?:]+)){0,3}[ \t]*(?:[,!:]|(?=\n|$))/iu;

/**
 * A message and, apart from it, the line its sign-off starts with. A closing longer than a
 * sign-off's four words counts only when it ends in a comma and names nobody: "Thanks for
 * introducing me to the team at Lark." says something. So does "Ask Marcus.": a name that signs
 * has no full stop.
 */
function splitSignOff(message: string): { body: string; first: string } {
  const lines = message.trim().split("\n").map((line) => line.trim()).filter(Boolean);
  const at = signOffAt(lines, (line) =>
    isClosing(line)
      ? canSignOff(line) || (line.endsWith(",") && plainWords(line).length <= 8 && !namesIn(line).length)
      : canSignOff(line) && !line.endsWith(".")
  );
  // Never the first line: a message is not all sign-off.
  return at > 0 ? { body: lines.slice(0, at).join("\n"), first: lines[at] } : { body: lines.join("\n"), first: "" };
}

/** What the word runs are read from: everybody's greetings and sign-offs are alike. */
const bodyOf = (message: string) => splitSignOff(message.trim().replace(GREETING, "")).body;

/**
 * Where an example can name somebody else: its greeting, its body, and a closing up to its last
 * comma ("Best to Marcus,"). What follows that, and every line below, is the sender's signature.
 * Not a first word right before `{name}`: that greets, in whatever language ("Yo {name}", "Yo, {name}").
 */
function namingPartOf(message: string): string {
  const { body, first } = splitSignOff(message.trim().replace(/^[\p{L}\p{M}'’]+,?[^\S\n]+(?=\{name\})/iu, ""));
  // Not like a name either: a closing no list knows.
  return isClosing(first) || !isNameLike(first) ? `${body}\n${first.replace(/,[^,]*$/, "")}` : body;
}

const NAME = /\{name\}(?:['’]s)?/i;

/**
 * An example's runs of words. The name is cut out, and a run that went over it says after how
 * many words: a draft may have any words there, up to three, or none.
 */
function exampleRuns(body: string): string[] {
  const words: string[] = [];
  const cuts: number[] = [];
  // The name's possessive goes with it, or its "s" stands where a draft writes "Sam's".
  for (const [i, part] of body.split(NAME).entries()) {
    if (i) cuts.push(words.length);
    words.push(...plainWords(part));
  }
  return words.slice(COPY_WORDS - 1).flatMap((_, i) => {
    const six = words.slice(i, i + COPY_WORDS);
    if (six.every((word) => EVERYDAY_WORDS.has(word))) return [];
    const run = six.join(" ");
    // ponytail: a run over two names keeps the first only, so it matches nothing; its neighbours do.
    const cut = cuts.find((at) => at > i && at < i + COPY_WORDS);
    return [cut === undefined ? run : `${cut - i}~${run}`];
  });
}

/** Every run a text can match: its own, and those with up to three words left out where a name may stand. */
function textKeys(text: string): string[] {
  const words = plainWords(text);
  const keys = textRuns(text, COPY_WORDS);
  for (let i = 0; i < words.length; i++) {
    for (let before = 1; before < COPY_WORDS; before++) {
      for (let skip = 0; skip <= NAME_WORDS; skip++) {
        const run = [...words.slice(i, i + before), ...words.slice(i + before + skip, i + COPY_WORDS + skip)];
        if (run.length === COPY_WORDS) keys.push(`${before}~${run.join(" ")}`);
      }
    }
  }
  return keys;
}

const WORD = /\p{L}[\p{L}\p{M}]*(?:['’]\p{L}[\p{L}\p{M}]*)*/gu;
/** "Marcus’s" is Marcus, and "O’Brien" is O'Brien. */
const nameOf = (word: string) => word.replace(/['’]s$/i, "").replace(/['’]/g, "").toLowerCase();
const wordsOf = (text: string) => Array.from(text.normalize("NFC").matchAll(WORD));

/** ponytail: written with a capital and nobody's name, on top of the everyday words; add one when it costs drafts their examples. */
const NEVER_NAMES = new Set([
  ...HONORIFICS,
  ..."linkedin zoom google gmail slack teams iphone ai ceo cto vp head mba phd ok ps fyi christmas new year team there".split(" "),
  // Not everyday words, so that "we had to let her go" counts.
  ..."he him his she her hers they them their theirs hes hed hell shes shed shell theyre theyve theyll theyd".split(" "),
]);
/** Given names that are everyday words too. May is left to the calendar. */
const EVERYDAY_NAMES = new Set("will mark grace hope bill frank rich chase drew chance".split(" "));
const GREETING_WORD = /^(?:hi|hey|hello|dear)$/i;

/**
 * The names in a text: every capitalised word that isn't an everyday one, wherever it stands. A
 * given name that is also a word counts only right after a greeting or a word in lower case
 * ("Hi Will", "I met Will"), where its capital says something.
 * ponytail: somebody who writes names in lower case gets no name check, nor do scripts without
 * capitals (the word runs still cover them). German capitalises every noun, so German drafts are
 * often refused: the safe side.
 */
function namesIn(text: string): string[] {
  const source = text.normalize("NFC");
  const found: string[] = [];
  let end = 0;
  let previous = "";
  for (const { 0: word, index } of wordsOf(source)) {
    const afterWord = /^[^\S\n]+$/.test(source.slice(end, index)) && (/^\p{Ll}/u.test(previous) || GREETING_WORD.test(previous));
    end = index + word.length;
    previous = word;
    const name = nameOf(word);
    if (name.length < 2 || !/\p{Lu}/u.test(word)) continue;
    if (EVERYDAY_NAMES.has(name) ? afterWord : !EVERYDAY_WORDS.has(name) && !NEVER_NAMES.has(name)) found.push(name);
  }
  return found;
}

/**
 * What the examples say that `context` (the whole prompt without them) doesn't: a run or a name
 * the person typed, or that this recipient's own history holds, is fine to write. `said` is the
 * part of it that is on their screen or asked for now.
 */
export function avoidFrom(userId: string, examples: VoiceExample[], context: string, said = ""): Avoid {
  if (!examples.length) return { runs: [], names: [] };
  const typed = new Set(textKeys(context));
  // "She will send it" is no mention of a friend called Will: those names need their capital.
  const known = new Set(
    wordsOf(context)
      .filter(([word]) => /\p{Lu}/u.test(word) || !EVERYDAY_NAMES.has(nameOf(word)))
      .map(([word]) => nameOf(word))
  );
  const runs = examples.flatMap((example) => exampleRuns(bodyOf(example.text))).filter((run) => !typed.has(run));
  const names = examples
    .flatMap((example) => namesIn(namingPartOf(example.text).split(NAME).join(" ")))
    .filter((name) => !known.has(name));
  // What stands for a name in the examples is nobody's either, unless they have a {name} of their
  // own. Not from the rest of the context: the learned description writes its greetings that way.
  if (!NAME.test(said)) names.push("{name}");
  const hashed = (all: string[]) => hashRuns(userId, [...new Set(all)]);
  return { runs: hashed(runs), names: hashed(names) };
}

/** Whether a draft repeats a past message's words, or a name from one. */
export function copies(userId: string, draft: string, avoid: Avoid): "words" | "name" | null {
  // With either key while the secret is changed: an overnight batch may have been made before.
  const anyIn = (avoided: string[], used: string[]) => {
    const all = new Set(avoided);
    return all.size > 0 && hashesOf(userId, used).some((hashes) => hashes.some((hash) => all.has(hash)));
  };
  if (anyIn(avoid.runs, textKeys(bodyOf(draft)))) return "words";
  // All of the draft: a wrong name greets or signs too.
  const used = NAME.test(draft) ? [...namesIn(draft), "{name}"] : namesIn(draft);
  return anyIn(avoid.names, used) ? "name" : null;
}

/** The note for the second attempt. It quotes nothing: that attempt has no examples, and a quote would bring them back. */
export const copyNote = (found: "words" | "name"): string =>
  `Your previous draft used ${found === "words" ? "wording" : "a name"} that has nothing to do with this message. Write it again from what this message’s context says, and reply in exactly the same JSON shape as before.`;
