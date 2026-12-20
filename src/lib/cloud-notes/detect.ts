import { triageName, type NameTier } from "@/lib/imports/drive-triage";

/**
 * Is a doc about people the user has met? Rules on the name and the first lines, free and
 * instant. They say `yes` only on unmistakable evidence and `no` only for a ruled-out name, a
 * tiny doc, or an auto-generated name with nothing strong in the text. Everything else is an
 * `ask`: the scan puts it to the decision engine, and `fallbackOffer` says what to do when no
 * engine can answer.
 */

export type NoteVerdict = {
  verdict: "yes" | "no" | "ask";
  reason: string;
  /** For an ask: offer it when no engine can answer (a person signal or a notes-like name). Never auto-extracted. */
  fallbackOffer: boolean;
};

/** How much of the doc the rules (and the decision engine) read. */
export const HEAD_CHARS = 1_500;

/** Fewer words than this is a tiny doc: a "no" under a neutral or auto-generated name. */
export const TINY_DOC_WORDS = 5;

/** A letter-word. Bullets, digits and whitespace count zero. */
const WORD = /\p{L}[\p{L}\p{M}'’-]*/gu;

/**
 * Scripts written without spaces between words. A whole Chinese or Thai sentence would be one
 * `WORD`, so each of their characters counts as a word instead (generous, never a silent drop).
 */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;

function countWords(text: string): number {
  const unspaced = text.match(UNSPACED)?.length ?? 0;
  return unspaced + (text.replace(UNSPACED, " ").match(WORD)?.length ?? 0);
}

// ---------------------------------------------------------------------------------------------
// Strong content: any one of these is a rules yes.

/** Marks a meeting tool or a minute-taker leaves in the text, and transcript headings. */
const MEETING_MARKERS: [RegExp, string][] = [
  // Gemini, Otter, Fireflies and friends sign their output.
  [/\bnotes by (gemini|otter|fireflies|fathom|read\.ai|tactiq|copilot)\b/i, "Made by a meeting notetaker"],
  // Teams writes "<name> started transcription" at the top of a transcript.
  [/\b(started|stopped) transcription\b/i, "Reads like a call transcript"],
  // A heading line: "Meeting notes", "Call summary: Oct 3", "Meeting recap - Ana". Not prose
  // that merely mentions meeting notes.
  [/^\s*(meeting|call)\s+(notes|minutes|summary|recap)\s*([:|–—-].*)?$/im, "Reads like meeting notes"],
  [/^\s*minutes(\s+of\s+(the\s+)?meeting)?\s*:?\s*$/im, "Reads like meeting minutes"],
  [/^\s*((meeting|call|interview|chat)\s+)?transcript\s*:?\s*$/im, "Reads like a call transcript"],
];

/**
 * A who-was-there label. "People:" is not one: it is as often a staffing need as a list of
 * names. A few non-English labels, so a Spanish or German doc is not held to English.
 */
const ATTENDEE_LABEL = /^\s*(attendees|participants|present|invitees|asistentes|participantes|presentes|teilnehmer(?:innen)?|anwesend|présents)\s*:\s*(.*)$/iu;

/**
 * Labels that study write-ups use for their sample ("Participants: Undergraduates (N=40)").
 * Under these, one first name is not enough: it takes two names, or one full name.
 */
const SAMPLE_LABELS = new Set(["participants", "present"]);

/** One name-like entry: "Ana", "Helen Ortiz", "Prof. Marlowe", "Carolina de la Rosa". */
const NAME_ENTRY =
  /^(?:(?:Dr|Prof|Mr|Mrs|Ms|Mx)\.?\s+)?\p{Lu}[\p{L}\p{M}'’.-]*(?:\s+(?:\p{Lu}[\p{L}\p{M}'’.-]*|de|da|do|dos|del|la|le|van|von|der|den|di|du|bin|al|el)){0,3}$/u;

/**
 * Name-shaped words that hold a place, name a group or mean the writer, not someone they met: a
 * blank template, a study design, "Attendees: Me". Any word of an entry rules it out.
 */
const NOT_A_NAME = new Set([
  "me", "myself", "i",
  "name", "names", "tbd", "tbc", "none", "all", "everyone", "attendee", "attendees", "person", "people",
  "team", "staff", "students", "users", "adults", "children", "participants", "guests", "someone",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
]);

/** A line that is only a label, like "Agenda:" in a blank template. */
const EMPTY_LABEL = /^\s*[-*•]?\s*\p{L}[\p{L}\p{M} /&'’-]{0,30}:\s*$/u;

/**
 * A speaker turn: `Name: words`, optionally after a timestamp or a `[date, time]` stamp, as in
 * chat exports and transcripts. The label is up to three capitalized words ("Speaker 2" too).
 */
const SPEAKER_TURN =
  /^\s*(?:\[[^\]\n]{1,40}\]\s*|(?:\d{1,2}[/.]\d{1,2}[/.]\d{2,4},?\s+)?\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\s*(?:[AaPp]\.?[Mm]\.?)?\s*[-–]?\s*)?(\p{Lu}[\p{L}\p{M}.'’-]*(?:\s+(?:\p{Lu}[\p{L}\p{M}.'’-]*|\d{1,2})){0,2})\s*:\s+\S/u;

/**
 * One-word labels that head `Label: text` lines but are never a person speaking: Q&A, study,
 * recipe, plan, form, email-header and money labels, weekdays and months. Months and weekday
 * abbreviations sit here and not in the any-position list, since "May Chen" and "Sun Li" are people.
 */
const NOT_A_SPEAKER = new Set([
  // weekdays and months
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
  "today", "tomorrow", "yesterday", "morning", "afternoon", "evening", "night", "weekend",
  // Q&A, study and how-to
  "q", "a", "question", "answer", "note", "notes", "step", "definition", "example", "examples", "term", "meaning",
  "translation", "tip", "hint", "solution", "problem", "exercise", "theorem", "proof", "lemma", "remark",
  "summary", "reading", "chapter", "page", "topic", "source", "quote", "input", "output", "result", "formula", "key", "value",
  "pros", "cons", "pro", "con", "takeaway", "takeaways",
  // recipes
  "serves", "servings", "yield", "prep", "cook", "total", "time", "ingredients", "directions", "method", "oven", "temp", "calories",
  // plans, trackers and forms
  "date", "deadline", "due", "goal", "goals", "objective", "task", "tasks", "todo", "status", "owner", "priority", "progress",
  "blocker", "blockers", "agenda", "attendees", "decisions", "company", "role", "position", "stage", "salary", "location",
  "link", "url", "title", "author", "book", "name", "email", "phone", "address", "where", "when", "who", "what", "why", "how",
  "breakfast", "lunch", "dinner", "snack", "warning", "important", "reminder",
  // email headers
  "from", "to", "cc", "bcc", "subject", "sent", "re", "fwd",
  // money
  "subtotal", "price", "cost", "amount", "rent", "budget",
]);

/** The last word of a multi-word label that makes it a field, not a person: "Prep time", "Action items". */
const LABEL_TAIL = new Set([
  "time", "date", "items", "steps", "points", "question", "answer", "example", "note", "notes", "name", "number",
  "morning", "afternoon", "evening", "night",
]);

/** A number in a label is only a speaker after one of these: "Speaker 2", "Guest 1". */
const NUMBERED_SPEAKER = new Set(["speaker", "person", "participant", "guest", "user", "caller", "interviewer"]);

// ---------------------------------------------------------------------------------------------
// Person signals: for an ask, what makes it worth offering when no engine can answer.

/**
 * Verbs of meeting someone; a capitalized name must follow. Lowercase-only "intro to", so a
 * course title like "Intro to Psychology" is not a person.
 */
const MET_VERB =
  /\b(?:[Mm]et(?: with)?|[Mm]eeting with|[Tt]alked (?:to|with)|[Ss]poke (?:to|with)|[Cc]hatted with|[Cc]aught up with|[Cc]offee with|[Ll]unch with|[Dd]inner with|[Dd]rinks with|[Cc]all with|[Ii]nterviewed(?: with)?|[Ii]ntroduced (?:to|by)|intro to|[Rr]an into)\s+/gu;
const NAME_NEXT = /^(?:(?:Dr|Prof|Mr|Mrs|Ms|Mx)\.?\s+)?\p{Lu}\p{Ll}/u;

/** A role at a company: "recruiter at Halcyon", "works on ML infra at Vertex". Any case; a capitalized company must follow. */
const AT_COMPANY: RegExp[] = [
  /\b(?:recruiter|engineer|manager|founder|co-?founder|ceo|cto|coo|pm|designer|director|vp|lead|intern|analyst|partner|investor|researcher|professor|scientist|consultant|associate)\s+(?:at|@)\s+/giu,
  /\b(?:works?|working|worked|interning)\b[^.\n]{0,30}?\bat\s+/giu,
];
const COMPANY_NEXT = /^\p{Lu}/u;

const PERSON_SIGNALS: RegExp[] = [
  // An email address, a LinkedIn profile, a phone number.
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/,
  /linkedin\.com\/in\//i,
  /(?<!\d)(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/,
  // "Alicia (Figma)", "Greg (Atlassian, SRE)". Not a sample size: "Undergraduates (N=40)".
  /(?<!\p{L})\p{Lu}\p{Ll}+\s+\(\p{Lu}[^)\n=]{0,40}\)/u,
  // "Dan from Ramp".
  /(?<!\p{L})\p{Lu}\p{Ll}+\s+from\s+\p{Lu}\p{L}/u,
  // Following up with one person: "introduce me to", "email her".
  /\b(?:introduce|intro|connect)\s+(?:me|us)\s+(?:to|with)\b/i,
  /\b(?:email|e-mail|text|ping|message)\s+(?:him|her|them)\b/i,
];

// ---------------------------------------------------------------------------------------------

export function classifyNoteDoc(input: { name: string; head: string }): NoteVerdict {
  const name = triageName(input.name);
  if (name.tier === "negative") return { verdict: "no", reason: name.why, fallbackOffer: false };

  const head = input.head.slice(0, HEAD_CHARS);
  const words = countWords(head);
  if (words === 0) return { verdict: "no", reason: "The doc is empty", fallbackOffer: false };

  // A tiny doc is judged on its name alone: a strong name keeps it, a notes-like name asks
  // (offered without AI), and anything else has too little to go on.
  if (words < TINY_DOC_WORDS) {
    if (name.tier === "strong") return { verdict: "yes", reason: name.why, fallbackOffer: false };
    if (name.tier === "weak") return askVerdict(name, head);
    return { verdict: "no", reason: "Too short to be notes", fallbackOffer: false };
  }

  const strong = strongContent(head);
  if (strong) return { verdict: "yes", reason: strong, fallbackOffer: false };
  if (name.tier === "strong") return { verdict: "yes", reason: name.why, fallbackOffer: false };
  if (name.tier === "bot") return { verdict: "no", reason: "The name looks auto-generated", fallbackOffer: false };
  return askVerdict(name, head);
}

/** An ask, offered without AI on a person signal or a notes-like name. */
function askVerdict(name: { tier: NameTier; why: string }, head: string): NoteVerdict {
  const person = hasPersonSignal(head);
  const reason = person ? "Mentions someone you met" : name.tier === "weak" ? name.why : "Nothing clear either way";
  return { verdict: "ask", reason, fallbackOffer: person || name.tier === "weak" };
}

/** Why the text alone makes this a note, or null. A blank form never counts, whatever its headings. */
function strongContent(head: string): string | null {
  const raw = head.split(/\r?\n/);
  const lines = raw.filter((l) => l.trim());
  const emptyLabels = lines.filter((l) => EMPTY_LABEL.test(l)).length;
  if (emptyLabels >= 3 && emptyLabels * 2 >= lines.length) return null;

  for (const [re, reason] of MEETING_MARKERS) if (re.test(head)) return reason;
  if (listsAttendees(raw)) return "Lists who was there";
  if (hasSpeakerTurns(lines)) return "Reads like a chat or transcript";
  return null;
}

/**
 * An attendee label with a name-like entry, on its own line or the lines under it. A sample
 * label ("Participants", "Present") needs two names or one full name.
 */
function listsAttendees(raw: string[]): boolean {
  for (let i = 0; i < raw.length; i++) {
    const m = ATTENDEE_LABEL.exec(raw[i]);
    if (!m) continue;
    const names = (m[2].trim() ? [m[2]] : linesUnder(raw, i)).flatMap(nameEntries);
    const enough = SAMPLE_LABELS.has(m[1].toLowerCase())
      ? names.length >= 2 || names.some((n) => n.split(/\s+/).length >= 2)
      : names.length >= 1;
    if (enough) return true;
  }
  return false;
}

/** The lines under a bare label, up to a blank line, the next label, or eight lines. */
function linesUnder(raw: string[], at: number): string[] {
  const out: string[] = [];
  for (let j = at + 1; j < raw.length && out.length < 8; j++) {
    const line = raw[j];
    if (!line.trim() || /^\s*\p{L}[\p{L}\p{M} /&'’-]{0,30}:/u.test(line)) break;
    out.push(line);
  }
  return out;
}

/** The name-like entries in a list: "Ana, Raj and Helen Ortiz (PM)" gives three. */
function nameEntries(text: string): string[] {
  return text
    .split(/[,;&]|\s+(?:and|y|et|und|e)\s+/)
    .map((part) => part.replace(/\([^)]*\)/g, "").replace(/^[\s\-*•·–◦▪]+/, "").replace(/[\s.,;:!]+$/, "").trim())
    .filter((entry) => NAME_ENTRY.test(entry) && !entry.toLowerCase().split(/\s+/).some((w) => NOT_A_NAME.has(w)));
}

/** At least 3 turns from at least 2 distinct speakers, with one speaking more than once. */
function hasSpeakerTurns(lines: string[]): boolean {
  const turns = new Map<string, number>();
  let total = 0;
  for (const line of lines) {
    const m = SPEAKER_TURN.exec(line);
    if (!m || !isSpeakerLabel(m[1])) continue;
    total++;
    const key = m[1].toLowerCase();
    turns.set(key, (turns.get(key) ?? 0) + 1);
  }
  return total >= 3 && turns.size >= 2 && Math.max(...turns.values()) >= 2;
}

function isSpeakerLabel(label: string): boolean {
  const words = label.toLowerCase().split(/\s+/).map((w) => w.replace(/\.$/, ""));
  if (words.length === 1) return words[0].length > 1 && !NOT_A_SPEAKER.has(words[0]);
  if (LABEL_TAIL.has(words[words.length - 1])) return false;
  if (words.some((w) => /^\d+$/.test(w))) return NUMBERED_SPEAKER.has(words[0]);
  return true;
}

function hasPersonSignal(head: string): boolean {
  if (followedBy(head, MET_VERB, NAME_NEXT)) return true;
  if (AT_COMPANY.some((lead) => followedBy(head, lead, COMPANY_NEXT))) return true;
  return PERSON_SIGNALS.some((re) => re.test(head));
}

/** Some match of the global `lead` is directly followed by text that `next` accepts. */
function followedBy(text: string, lead: RegExp, next: RegExp): boolean {
  for (const m of text.matchAll(lead)) if (next.test(text.slice(m.index + m[0].length))) return true;
  return false;
}
