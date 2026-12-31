/**
 * The house format for every message Orbit drafts for someone to send: one strict shape per
 * channel, one voice, one list of habits that are never allowed through.
 *
 * Every draft generator (outreach, follow-ups, recruiter emails, chat drafts) takes its
 * channel, length and sign-off rules from `formatRules` and runs its output through
 * `scrubDraft`, so they cannot drift apart again. They had: three LinkedIn limits, follow-up
 * emails with no subject, three different sign-off rules, five wordings of "no slop".
 *
 * Hard bans are enforced here in code, not only asked for in a prompt: em and en dashes and
 * exclamation marks are rewritten (`scrubPunctuation`); flattery/hype words are flagged so the
 * generator retries once (`draftWithFormat`). Stock openers and filler asks are only
 * discouraged (`SOFT_RULES`): the user's own voice may use them.
 *
 * Pure, no DB, no React: the chat editor imports `LINKEDIN_NOTE_MAX` from here.
 */

export type MessageKind =
  | "email_cold"
  | "email_warm"
  | "email_followup"
  | "linkedin_note"
  | "linkedin_dm"
  | "sms";

/**
 * LinkedIn's connection-note limit for a FREE account (Premium gets 300). One limit for
 * everyone, so a note never gets cut off for the people who have the smaller one.
 */
export const LINKEDIN_NOTE_MAX = 200;
export const LINKEDIN_DM_MAX = 600;
export const SMS_MAX = 160;

/** The most a draft of each kind may be, in code points; email has no hard cap. */
export const HARD_LIMIT: Record<MessageKind, number | null> = {
  email_cold: null,
  email_warm: null,
  email_followup: null,
  linkedin_note: LINKEDIN_NOTE_MAX,
  linkedin_dm: LINKEDIN_DM_MAX,
  sms: SMS_MAX,
};

/** The voice used until Orbit knows how the user writes. */
export const FALLBACK_VOICE =
  "Default voice, when the sender's writing preferences say nothing else: warm and professional. Friendly and polite, a little context, plain words, contractions are fine, no fluff. It should read like a thoughtful person wrote it, not a template.";

/** Prompt-only: discouraged, never stripped. */
export const SOFT_RULES =
  'Avoid stock openers ("I hope this finds you well", "I wanted to reach out", "I came across your profile") and filler asks ("just checking in", "circling back", "pick your brain", "hop on a quick call").';

/** The hard bans as the model is told them; the code enforces them either way. */
export const HARD_BANS =
  'Never use em dashes or en dashes (use a comma, a period or parentheses). No exclamation marks. No flattery or hype ("amazing", "incredible", "thrilled", "really impressed", "huge fan", "passionate").';

/**
 * Phrases that read as flattery or hype. A hit means one regeneration with a note naming it,
 * never a silent edit: deleting a word mid-sentence breaks the sentence.
 */
export const HYPE_WORDS = [
  "amazing",
  "incredible",
  "incredibly",
  "awesome",
  "thrilled",
  "super excited",
  "so excited",
  "really excited",
  "passionate",
  "game-changer",
  "game changer",
  "groundbreaking",
  "revolutionary",
  "world-class",
  "really impressed",
  "so impressed",
  "deeply impressed",
  "huge fan",
  "big fan",
  "truly inspiring",
  "blown away",
  "rockstar",
  "visionary",
];

const HYPE_RE = new RegExp(`\\b(${HYPE_WORDS.join("|")})\\b`, "gi");

export type ChannelCue = "email" | "linkedin";

const EMAIL_CUE = /\b(e-?mails?|e-?mailing|inbox|subject line)\b/gi;
const LINKEDIN_CUE = /\b(linked ?in|inmail|dms?|connection (?:note|request)|connect on)\b/gi;

/**
 * The channel the user's own words ask for, or null when they name none. `texts` come newest
 * first (the intent they just typed, then the reminder they wrote earlier); inside one text the
 * LAST mention wins, so "not on LinkedIn, email her" is an email.
 *
 * ponytail: a word match, not a parse. "my email is in my signature" reads as email; that only
 * picks the format, and the draft shows which one it used so the person can switch.
 */
export function channelFromWords(texts: Array<string | null | undefined>): ChannelCue | null {
  for (const text of texts) {
    if (!text) continue;
    let best: { at: number; cue: ChannelCue } | null = null;
    for (const [re, cue] of [[EMAIL_CUE, "email"], [LINKEDIN_CUE, "linkedin"]] as const) {
      for (const m of text.matchAll(re)) {
        if (!best || m.index > best.at) best = { at: m.index, cue };
      }
    }
    if (best) return best.cue;
  }
  return null;
}

/**
 * The channel the person and the user last wrote to each other on, from interaction types
 * newest first (`@/lib/interaction-types`): an email exchange means email, a LinkedIn message
 * means LinkedIn. Meetings, calls and notes say nothing about where to write, so they are skipped.
 */
export function channelFromHistory(types: Array<string | null | undefined>): ChannelCue | null {
  for (const type of types) {
    if (type === "email") return "email";
    if (type === "linkedin_message") return "linkedin";
  }
  return null;
}

/** A tone picked for one campaign: a nudge on the user's voice, not a costume. */
export function toneNudge(tone: string | null | undefined): string | null {
  const t = tone?.trim().toLowerCase();
  return t ? `Tone: shift the voice slightly toward ${t} for this message; the format does not change.` : null;
}

export type FormatOptions = {
  /** The sender's full name for an email sign-off; without it there is no sign-off at all. */
  senderFullName?: string | null;
  /** Last step of a sequence: offer an easy out. */
  lastStep?: boolean;
  /** Two real free times from the user's calendar (`@/lib/calendar-free-windows`). */
  windows?: string[] | null;
  /** How they write to people they know (`habitsOf` in `@/lib/draft-examples`). */
  habits?: Habits | null;
};

/** Usual length in words and usual email sign-off; null where they have neither. */
export type Habits = { words: [number, number] | null; signOff: string | null };

const wordRange = ([low, high]: [number, number]) => (low === high ? `about ${low} words` : `${low} to ${high} words`);

function signOff(name: string | null | undefined, usual?: string | null): string {
  if (usual) return `Sign off exactly like this, on its own line or lines, and put nothing after it:\n${usual}`;
  const n = name?.trim();
  return n
    ? `Sign off with "Best," or "Thanks," ("Thanks," when the email asks for something) on its own line, then "${n}" on the next line.`
    : "End on the final sentence: no sign-off, no signature, no placeholder name.";
}

/**
 * Described, not quoted: with an example sentence in the prompt, every email in the eval
 * ended on that exact sentence, which reads as a template and, across a campaign, is the
 * same line to everyone.
 */
const MEETING_ASK =
  "When the ask is a meeting or call, offer two time windows (two weekdays and a part of the day, how long it takes) in your own words. Never invent a specific date.";

/** The ask with the user's real free times, when the calendar gave two. */
function meetingAsk(windows: string[] | null | undefined): string {
  if (!windows || windows.length < 2) return MEETING_ASK;
  return `When the ask is a meeting or call, offer exactly these two times from the user's calendar, in your own words, and say how long it takes: ${windows[0]}, or ${windows[1]}. Offer no other time.`;
}

const SUBJECT_BANNED = 'Never "Following up", "Quick question", "Hello", "Introduction" or "Checking in".';

const NO_ATTACHMENTS = "Never say something is attached, enclosed or linked unless the context says the user added it.";

/**
 * Every kind. The eval caught "I sent you my resume" and "I'm sending along my resume" from a
 * history that only said Grace offered an intro IF the resume was sent: the model read an
 * offer as a thing done. Separate from the no-invented-facts rules each prompt has, because
 * those are about the other person; this is about what the user has done.
 */
const NO_INVENTED_ACTIONS =
  "Never say the user has done, or is doing right now, anything the history does not record them doing (sent, attached, applied, introduced, followed up). An offer, request or plan in the history is still to do: ask about it or offer to do it.";

/**
 * The format lines for one kind of message, as prompt bullets. Each generator keeps its own
 * job context (who, why, history) and takes these instead of its own channel, length and
 * sign-off rules.
 */
export function formatRules(kind: MessageKind, opts: FormatOptions = {}): string {
  const lines: string[] = [];
  switch (kind) {
    case "email_cold":
      lines.push(
        "Format: an email with a subject line.",
        `Subject: 3 to 7 words, specific to this person, sentence case. ${SUBJECT_BANNED}`,
        'Greeting: "Hi <their first name>," on its own line.',
        "First sentence: who the sender is, in one line, tied to why it matters to the reader.",
        "Then one short paragraph: why this person (one concrete detail from the context) and what the sender wants.",
        `End with one easy ask. ${meetingAsk(opts.windows)}`,
        signOff(opts.senderFullName),
        "60 to 120 words in the body, at most three short paragraphs. No links unless the context gives one.",
        NO_ATTACHMENTS
      );
      break;
    case "email_warm":
      lines.push(
        "Format: an email with a subject line.",
        `Subject: 3 to 7 words, specific to what you share, sentence case. ${SUBJECT_BANNED}`,
        'Greeting: "Hi <their first name>," on its own line.',
        "They already know the sender, so no self-introduction: open with the shared context (where you last talked, what they said or did).",
        `One purpose, one ask. ${meetingAsk(opts.windows)}`,
        signOff(opts.senderFullName, opts.habits?.signOff),
        `${opts.habits?.words ? wordRange(opts.habits.words) : "40 to 90 words"} in the body. No links unless the context gives one.`,
        NO_ATTACHMENTS
      );
      break;
    case "email_followup":
      lines.push(
        "Format: a reply in the same email thread as the earlier message; the subject stays the earlier one.",
        'Greeting: "Hi <their first name>," on its own line.',
        "2 to 4 sentences. Add one new reason or detail; do not recap the earlier email.",
        opts.lastStep
          ? "This is the last message: close with an easy out (\"If now isn't the right time, no worries\")."
          : "End with the same ask, lighter.",
        signOff(opts.senderFullName)
      );
      break;
    case "linkedin_note":
      lines.push(
        `Format: a LinkedIn connection note, at most ${LINKEDIN_NOTE_MAX} characters including spaces. Count them.`,
        "No subject line, no sign-off, no signature.",
        'Start with "Hi <their first name>,", then who the sender is in a few words, then why connecting (one concrete detail), then a light question.',
        `Drop the greeting only if the note would not fit in ${LINKEDIN_NOTE_MAX} characters with it.`
      );
      break;
    case "linkedin_dm":
      lines.push(
        `Format: a direct message (LinkedIn DM or text) to someone already connected: ${opts.habits?.words ? wordRange(opts.habits.words) : "2 to 4 short lines"}, at most ${LINKEDIN_DM_MAX} characters.`,
        "No subject line, no sign-off, no signature.",
        "If there is shared history, open with it instead of introducing the sender.",
        "End with one question."
      );
      break;
    case "sms":
      lines.push(`Format: a text message under ${SMS_MAX} characters.`, "No subject line, no sign-off. One clear ask.");
      break;
  }
  lines.push(NO_INVENTED_ACTIONS, HARD_BANS, SOFT_RULES);
  return lines.map((l) => `- ${l}`).join("\n");
}

/* ------------------------------------------------------------------- the scrub ---- */

/**
 * A range's dash: an en dash, or an em dash with no spaces. A spaced em dash is an aside, and so
 * is any but the plain en dash before something with a verb: "Monday—Tuesday is full".
 */
const RANGE_DASH =
  "(?:–(?![ \\t])|(?:[ \\t]*–[ \\t]*|—)(?!\\w+(?:[ \\t]+\\d+)?[ \\t]+(?:is|was|works|would|will|looks)\\b))";
const DAY = "(?:Mon|Tues?|Wed(?:nes)?|Thu(?:rs?)?|Fri|Sat(?:ur)?|Sun)(?:day)?s?";
const MONTH =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const CLOCK = "\\d{1,2}(?::\\d\\d)?(?:[ \\t]?[ap]\\.?m\\b\\.?)?";
const DATE = `(?:${MONTH}(?:[ \\t]+\\d{1,2}(?:st|nd|rd|th)?)?|\\d{1,2}(?:st|nd|rd|th)?[ \\t]+${MONTH})`;
const UNIT = "(?:[ \\t]?[ap]\\.?m\\b\\.?|[a-z]{1,3}\\b|%)";
/** Both ends have to be the same kind of thing: "2pm–4pm", "$5k–$10k", "Jan 5 – Feb 2", "Mon–Wed". */
const RANGES = [
  new RegExp(`(\\d)${RANGE_DASH}(?=[$€£]?\\d)`, "g"),
  new RegExp(`(\\d${UNIT}|\\b(?:noon|midnight))${RANGE_DASH}(?=[$€£]?\\d[\\d,.:]*${UNIT}|(?:noon|midnight)\\b)`, "gi"),
  new RegExp(`\\b(${DATE})${RANGE_DASH}(?=${DATE}\\b)`, "g"),
  new RegExp(`\\b(${DAY}(?:[ \\t]+(?:${CLOCK}|noon))?)${RANGE_DASH}(?=${DAY}\\b)`, "g"),
];

/**
 * Dashes and exclamation marks out, deterministically.
 *
 * - A dash between digits, times, days, dates or amounts is a range: "9–5" becomes "9-5".
 * - A dash that starts a line is dropped ("— Jason" becomes "Jason").
 * - A dash that ends a line becomes a period.
 * - Any other em or en dash becomes ", " (an aside, the commonest model use).
 * - "!" becomes "." and "?!" becomes "?".
 *
 * ponytail: a comma is the safe replacement, not always the best one. If the format eval
 * shows it reading badly, retry with a note instead of rewriting.
 */
export function scrubPunctuation(text: string): string {
  return RANGES.reduce((t, range) => t.replace(range, "$1-"), text)
    .replace(/(\d)[ \t]*[–—][ \t]*(\d)/g, "$1-$2")
    .replace(/^([ \t]*)[–—]+[ \t]*/gm, "$1")
    .replace(/[ \t]*[–—]+[ \t]*(?=\n|$)/g, ".")
    .replace(/[ \t]*[–—]+[ \t]*/g, ", ")
    .replace(/,[ \t]*([,.;:?])/g, "$1")
    .replace(/\?!+/g, "?")
    .replace(/!+\?/g, "?")
    .replace(/!+/g, ".")
    .replace(/(?<!\.)\.\.(?!\.)/g, ".");
}

/** Every flattery/hype phrase in the text, lowercased, once each. */
export function hypeHits(text: string): string[] {
  return [...new Set((text.match(HYPE_RE) ?? []).map((h) => h.toLowerCase()))];
}

/** Code points, as LinkedIn and SMS count them. */
export function charLength(text: string): number {
  return Array.from(text.trim()).length;
}

/**
 * "I've attached my resume" when nothing is: a draft is text, the person adds files in the
 * send dialog. The model invents it when the history mentions sending something (about 1 in 3
 * drafts in the eval), and a prompt rule alone did not stop it.
 */
const ATTACHMENT_CLAIM = /\b(attached|enclosed|attaching)\b/i;

export function claimsAttachment(text: string): boolean {
  return ATTACHMENT_CLAIM.test(text);
}

export type ScrubResult = {
  text: string;
  /** Hype phrases still in the text: worth one regeneration. */
  hype: string[];
  /** An email that says something is attached: worth one regeneration. */
  attachment: boolean;
  /** Characters past the kind's hard limit, 0 when within it. */
  over: number;
};

/** The hard bans applied, and what is left that only the model can fix. */
export function scrubDraft(text: string, kind: MessageKind): ScrubResult {
  const clean = scrubPunctuation(text).trim();
  const limit = HARD_LIMIT[kind];
  return {
    text: clean,
    hype: hypeHits(clean),
    attachment: kind.startsWith("email") && claimsAttachment(clean),
    over: limit === null ? 0 : Math.max(0, charLength(clean) - limit),
  };
}

/** What to tell the model on its one retry, or null when the draft passes. */
export function retryNote(result: ScrubResult, kind: MessageKind): string | null {
  const notes: string[] = [];
  if (result.hype.length) notes.push(`remove these flattery/hype words: ${result.hype.join(", ")}`);
  if (result.attachment) notes.push("it says something is attached, but nothing is; drop that and offer to send it instead");
  if (result.over > 0) notes.push(`it is ${result.over} characters over the ${HARD_LIMIT[kind]}-character limit, so cut it`);
  return notes.length
    ? `Your previous draft broke the format: ${notes.join("; ")}. Write it again, and reply in exactly the same JSON shape as before.`
    : null;
}

/**
 * Draft, scrub, and when the draft still breaks a rule only the model can fix, or `reject`
 * refuses it, draft ONCE more with a note saying why. The second draft is kept whatever it holds
 * (the quality check flags what is left): a third call costs more than a stray hype word does.
 */
export async function draftWithFormat<T extends { body: string; subject?: string | null }>(
  kind: MessageKind,
  run: (retry: string | null) => Promise<T>,
  opts: {
    senderFullName?: string | null;
    /** The person said something is attached, so the draft may say it too. */
    attachmentClaimed?: boolean;
    /**
     * Why the first draft must not be shown at all, as the note for the second attempt, or null.
     * The second isn't asked about: it is written without what the first could have copied.
     */
    reject?: (draft: T) => string | null;
  } = {}
): Promise<T> {
  const finish = (draft: T, body: string) => finishDraft(draft, body, kind, opts.senderFullName);
  const first = await run(null);
  const scrubbed = scrubDraft(first.body, kind);
  if (opts.attachmentClaimed) scrubbed.attachment = false;
  const refused = opts.reject?.(first) ?? null;
  const note = [retryNote(scrubbed, kind), refused].filter(Boolean).join(" ");
  if (!note) return finish(first, scrubbed.text);
  try {
    const second = await run(note);
    return finish(second, scrubDraft(second.body, kind).text);
  } catch (error) {
    if (refused) throw error;
    // Fixing the format is an improvement, never a requirement: a failed retry keeps the first draft.
    return finish(first, scrubbed.text);
  }
}

/**
 * An email signed with the sender's bare first name gets the full name: the house sign-off.
 * The user's learned style ("signs off with just first name") won over the prompt in 2 of 5
 * eval drafts, so it is settled here rather than argued in the prompt.
 */
export function fullNameSignOff(body: string, fullName: string | null | undefined): string {
  const full = fullName?.trim();
  const first = full?.split(/\s+/)[0];
  if (!full || !first || first === full) return body;
  const lines = body.trimEnd().split("\n");
  const last = lines[lines.length - 1].trim().replace(/^[-–—]\s*/, "");
  if (last.toLowerCase() !== first.toLowerCase()) return body;
  lines[lines.length - 1] = full;
  return lines.join("\n");
}

/** A sentence end, then one to four words and a comma, closing the line. */
const RUN_ON_CLOSING = /^(.*[.?!]["'”’)]?)[ \t]+((?:[^\s.?!,:;]+[ \t]+){0,3}[^\s.?!,:;]+,)[ \t]*$/;

const nameWords = (text: string): string[] =>
  text.normalize("NFC").toLowerCase().split(/\s+/).map((w) => w.replace(/\.$/, "")).filter(Boolean);

/** Whether a line is the sender signing: nothing but words of their name, or initials of them. */
function signsAs(line: string, fullName: string): boolean {
  const own = nameWords(fullName);
  const words = nameWords(line.trim().replace(/^[-–—]\s*/, ""));
  return words.length > 0 && words.every((w) => own.some((o) => w === o || w === Array.from(o)[0]));
}

/**
 * "…talk details. thanks," above the sender's name: the closing gets its own line, as the house
 * layout has it. The prompt already asks, but examples that are LinkedIn messages won over it.
 * The place decides, not the word, so there is no list of closings; the name below must be the
 * sender's own, so a list or a hand-wrapped sentence is never taken for a signature.
 */
function closingOnOwnLine(body: string, fullName: string | null | undefined): string {
  const lines = body.trimEnd().split(/\r?\n/);
  const name = lines[lines.length - 1].trim();
  if (!fullName || !signsAs(name, fullName)) return body;
  let above = lines.length - 2;
  while (above >= 0 && !lines[above].trim()) above--;
  // The first line is the greeting: "Hi Dr. Lee," is never split.
  if (above <= lines.findIndex((l) => l.trim())) return body;
  const match = RUN_ON_CLOSING.exec(lines[above]);
  if (!match) return body;
  lines.splice(above, lines.length, match[1], "", match[2], name);
  return lines.join(body.includes("\r\n") ? "\r\n" : "\n");
}

/** A scrubbed body put back on its draft: an email's closing and sign-off made whole, the subject tidied. */
export function finishDraft<T extends { body: string; subject?: string | null }>(
  draft: T,
  scrubbed: string,
  kind: MessageKind,
  senderFullName: string | null | undefined
): T {
  const body = kind.startsWith("email") ? fullNameSignOff(closingOnOwnLine(scrubbed, senderFullName), senderFullName) : scrubbed;
  return typeof draft.subject === "string"
    ? { ...draft, body, subject: scrubPunctuation(draft.subject).replace(/\.+$/, "").trim() }
    : { ...draft, body };
}

/* ---------------------------------------------------- live chat stream scrubbing ---- */

const DRAFT_OPEN = /^[ \t]*```[ \t]*draft[ \t:]+(email|linkedin)\b/i;
const FENCE = /^[ \t]*```/;

/**
 * `scrubPunctuation` applied to the draft blocks of a chat answer WHILE it streams, so the text
 * the editor starts from (and copies or sends) is already clean, not only the stored copy.
 * Prose outside a draft block passes through untouched: the bans are for messages the user
 * sends, not for Orbit's own answers.
 *
 * Line by line. Prose streams as it arrives, except a line that starts with a backtick, which
 * is held until its newline because it may be a fence. Inside a draft block each line is held
 * until it is whole and scrubbed as one.
 *
 * ponytail: a draft line streams in one piece rather than word by word; a LinkedIn note is
 * one line, so it appears all at once. Hold at the last word instead if that feels slow.
 */
export function createDraftStreamScrubber() {
  let line = "";
  /** How much of `line` already went out (prose only; a held line has 0). */
  let sent = 0;
  let inDraft = false;

  const finish = (whole: string): string => {
    if (inDraft) {
      if (FENCE.test(whole)) {
        inDraft = false;
        return whole;
      }
      return scrubPunctuation(whole);
    }
    if (DRAFT_OPEN.test(whole)) inDraft = true;
    return whole;
  };

  return {
    /** Feed a delta; returns what may be shown now (possibly empty). */
    push(delta: string): string {
      line += delta;
      let out = "";
      let nl: number;
      while ((nl = line.indexOf("\n")) !== -1) {
        out += finish(line.slice(0, nl + 1)).slice(sent);
        line = line.slice(nl + 1);
        sent = 0;
      }
      const lead = line.trimStart();
      if (!inDraft && lead && !lead.startsWith("`")) {
        out += line.slice(sent);
        sent = line.length;
      }
      return out;
    },
    /** The held tail, once the stream has ended. */
    flush(): string {
      const out = line ? finish(line).slice(sent) : "";
      line = "";
      sent = 0;
      return out;
    },
  };
}
